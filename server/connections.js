// server/connections.js
// Conexiones de Socket.IO con la sala: quién entra, qué mensajes atiende y qué pasa cuando se corta.
//
// - Un jugador NO es un socket. Su id es el del primer socket con el que entró y no cambia; al volver de un corte con otro
//   socket, ese socket pasa a ser el suyo (socket.data.playerId y la sala de Socket.IO con su id, que es a donde manda
//   room.io.to(id)). Así nada de la partida (vehículo, dron, revivir, bandos...) se entera del cambio.
// - Reanudar: cada conexión recibe una ficha (resumeToken en LOBBY_JOINED, 192 bits al azar, solo para su dueño) que se
//   cambia por otra al usarla. La usada aún vale hasta el primer mensaje de juego del socket nuevo (la otra llegó) o
//   TOKEN_OVERLAP_MS: si la respuesta se pierde con otro corte, el cliente solo tiene esa.
//   Si la red se cae (Wi-Fi, pantalla bloqueada, pestaña descartada por el teléfono) el cuerpo sigue en la partida durante
//   RESUME_GRACE_MS; quien vuelve con la ficha recupera su jugador. Vale también si el servidor todavía no notó el corte: el
//   socket viejo se cierra. Un cierre a propósito (cerrar la pestaña, expulsado) no reanuda.
// - Los mensajes de la sala (room.io.emit) van solo a quien entró (PLAYERS_ROOM), no a cualquier conexión abierta.

import { randomBytes } from 'node:crypto';
import { RateLimiter, sanitizers, guardedHandler } from './validation.js';
import { C2S, S2C } from '../shared/protocol.js';
import { GAME_PHASE } from '../shared/config.js';

/** Sala de Socket.IO con los jugadores que entraron. */
const PLAYERS_ROOM = 'jugadores';
/** Cuánto espera el jugador de quien perdió la red: en la partida y en la sala (ahí solo estorba a los demás). */
/** Lo que un abatido no puede hacer (shared/downed.js): solo arrastrarse, mirar, marcar y hablar. */
export const BLOCKED_WHILE_DOWNED = new Set([
  C2S.PLAYER_SHOOT, C2S.PLAYER_RELOAD, C2S.PLAYER_SWITCH_WEAPON, C2S.PLAYER_SELECT_THROWABLE, C2S.PLAYER_DETONATE,
  C2S.PLAYER_JUMP, C2S.PLAYER_SLIDE, C2S.PLAYER_HEAL, C2S.PLAYER_PICKUP, C2S.CRATE_TAKE, C2S.PLAYER_DROP_WEAPON,
  C2S.PLAYER_INTERACT_DOOR, C2S.PLAYER_BREAK_WINDOW, C2S.PLAYER_EMOTE, C2S.TEAM_REVIVE, C2S.VEHICLE_ENTER,
  C2S.VEHICLE_EXIT, C2S.VEHICLE_SEAT, C2S.VEHICLE_FLIP, C2S.VEHICLE_FIRE, C2S.DRONE_USE, C2S.DRONE_INPUT, C2S.DRONE_FIRE
]);

export const RESUME_GRACE_MS = 60_000;
export const RESUME_GRACE_LOBBY_MS = 30_000;
/** Cuánto vale aún la ficha con la que se volvió si el cliente no da señal de haber recibido la nueva. */
export const TOKEN_OVERLAP_MS = 10_000;
/** Humanos como máximo en la sala (MAX_PLAYERS lo cambia). */
export const DEFAULT_MAX_HUMANS = 24;
/** Conexiones abiertas de más sobre los jugadores (páginas cargando, reconexiones que aún no soltaron el socket viejo). */
const SPARE_CONNECTIONS = 16;

/** Motivos de desconexión que son un corte de la red (y no un cierre a propósito). */
const NETWORK_DROPS = new Set(['transport close', 'transport error', 'ping timeout']);

/**
 * Lo que la sala usa de Socket.IO (emit, to, except) limitado a quien entró en ella.
 * @param {import('socket.io').Server} io
 */
export function createRoomIo(io) {
  return {
    emit: (event, ...args) => io.to(PLAYERS_ROOM).emit(event, ...args),
    to: (target) => io.to(target),
    except: (target) => io.to(PLAYERS_ROOM).except(target)
  };
}

/** Fichas de reanudación: una vigente por jugador y, un momento, la que acaba de usar para volver. */
export class ResumeTokens {
  /** @param {{ overlapMs?: number, now?: () => number }} [opts] */
  constructor({ overlapMs = TOKEN_OVERLAP_MS, now = () => performance.now() } = {}) {
    this.overlapMs = overlapMs;
    this.now = now;
    /** @type {Map<string, { playerId: string, until: number }>} ficha → jugador y hasta cuándo vale */
    this.byToken = new Map();
    /** @type {Map<string, { token: string, used: string | null }>} id de jugador → su ficha y la usada sin confirmar */
    this.byPlayer = new Map();
  }

  /**
   * Ficha nueva. Las demás del jugador dejan de valer, salvo `used` (con la que acaba de volver): vale hasta confirm() o
   * overlapMs.
   * @param {string} playerId
   * @param {string} [used]
   * @returns {string}
   */
  issue(playerId, used) {
    const keep = used !== undefined && this.playerOf(used) === playerId ? used : null;
    this.revoke(playerId);
    const token = randomBytes(24).toString('base64url');
    this.byToken.set(token, { playerId, until: Infinity });
    if (keep) this.byToken.set(keep, { playerId, until: this.now() + this.overlapMs });
    this.byPlayer.set(playerId, { token, used: keep });
    return token;
  }

  /** @param {unknown} token @returns {string | null} id de su jugador, si la ficha vale */
  playerOf(token) {
    const entry = typeof token === 'string' ? this.byToken.get(token) : undefined;
    return entry && this.now() < entry.until ? entry.playerId : null;
  }

  /** El cliente recibió la ficha nueva: la usada ya no vale. @param {string} playerId */
  confirm(playerId) {
    const own = this.byPlayer.get(playerId);
    if (!own?.used) return;
    this.byToken.delete(own.used);
    own.used = null;
  }

  /** @param {string} playerId */
  revoke(playerId) {
    const own = this.byPlayer.get(playerId);
    if (!own) return;
    this.byPlayer.delete(playerId);
    this.byToken.delete(own.token);
    if (own.used) this.byToken.delete(own.used);
  }
}

/**
 * @param {import('socket.io').Server} io
 * @param {import('./gameRoom.js').GameRoom} room
 * @param {{ networkInfo?: () => any, maxHumans?: number, graceMs?: number, graceLobbyMs?: number, tokenOverlapMs?: number,
 *   onJoin?: (socket: import('socket.io').Socket, playerId: string, resumed: boolean) => void,
 *   onLeave?: (socket: import('socket.io').Socket, playerId: string, reason: string, waiting: boolean) => void }} [opts]
 *   onJoin/onLeave: avisos para el registro de entradas y salidas (server/index.js); waiting = corte de red, se le espera
 */
export function attachConnections(io, room, {
  networkInfo = () => ({}),
  onJoin = () => {},
  onLeave = () => {},
  maxHumans = DEFAULT_MAX_HUMANS,
  graceMs = RESUME_GRACE_MS,
  graceLobbyMs = RESUME_GRACE_LOBBY_MS,
  tokenOverlapMs = TOKEN_OVERLAP_MS
} = {}) {
  const tokens = new ResumeTokens({ overlapMs: tokenOverlapMs });
  /** @type {Map<string, import('socket.io').Socket>} id de jugador → su socket de ahora */
  const socketOf = new Map();
  /** @type {Map<string, ReturnType<typeof setTimeout>>} jugadores sin conexión, esperando a que vuelvan */
  const away = new Map();

  const removePlayer = (playerId) => {
    clearTimeout(away.get(playerId));
    away.delete(playerId);
    socketOf.delete(playerId);
    tokens.revoke(playerId);
    room.removePlayer(playerId);
  };

  /** El socket pasa a ser el de este jugador. */
  const bind = (socket, playerId) => {
    socket.data.playerId = playerId;
    socketOf.set(playerId, socket);
    if (socket.id !== playerId) socket.join(playerId);
    socket.join(PLAYERS_ROOM);
  };

  /** Vuelve a su jugador con la ficha. @returns {boolean} */
  const resume = (socket, token) => {
    const playerId = tokens.playerOf(token);
    if (!playerId || !room.players.has(playerId)) return false;
    clearTimeout(away.get(playerId));
    away.delete(playerId);
    const old = socketOf.get(playerId);
    bind(socket, playerId);
    if (old && old !== socket && old.connected) {
      // El servidor aún no había notado el corte (o es otra pestaña): manda el nuevo
      old.data.playerId = null;
      old.leave(PLAYERS_ROOM);
      old.leave(playerId);
      old.emit(S2C.KICKED, { reason: 'replaced' });
      old.disconnect(true);
    }
    socket.data.unconfirmed = true;
    room.resumeHumanPlayer(socket, playerId, { resumeToken: tokens.issue(playerId, token) });
    onJoin(socket, playerId, true);
    return true;
  };

  io.use((_socket, next) => {
    if (io.engine.clientsCount > maxHumans + SPARE_CONNECTIONS) next(new Error('lleno'));
    else next();
  });

  io.on('connection', (socket) => {
    socket.data.playerId = null;
    socket.emit(S2C.NETWORK_INFO, networkInfo());
    // El estado de la sala, solo a quien se conecta (los demás ya lo tienen: antes se repetía a todos en cada conexión)
    socket.emit(S2C.LOBBY_STATE, room.lobbyState());

    const limiter = new RateLimiter();
    // Registra un evento: aplica límite de frecuencia, sanitiza el payload y aísla errores
    // para que un mensaje malformado nunca tumbe el servidor.
    const on = (event, handler) => {
      socket.on(event, guardedHandler({
        event,
        limiter,
        sanitize: sanitizers[event],
        handler,
        onError: (err) => console.error(`[${event}] error procesando mensaje de ${socket.id}:`, err)
      }));
    };
    /** Mensajes de un jugador que ya entró: handler(id, datos). */
    const play = (event, handler) => on(event, (data) => {
      const id = socket.data.playerId;
      if (!id) return;
      if (socket.data.unconfirmed) {
        // El cliente no manda nada de juego hasta recibir su ficha (NetworkManager): la recibió
        socket.data.unconfirmed = false;
        tokens.confirm(id);
      }
      if (BLOCKED_WHILE_DOWNED.has(event) && room.players.get(id)?.downed) return;
      handler(id, data);
    });
    // Controles de sala: solo el anfitrión (primer humano). El resto se ignora en silencio.
    const host = (event, handler) => play(event, (id, data) => {
      if (room.isHost(id)) handler(data);
    });

    on(C2S.JOIN_LOBBY, ({ name, resume: token }) => {
      const id = socket.data.playerId;
      if (id && room.players.has(id)) {
        room.addHumanPlayer(socket, name, { playerId: id }); // apodo nuevo: mismo jugador
        return;
      }
      if (token && resume(socket, token)) return;
      let humans = 0;
      for (const p of room.players.values()) if (!p.isBot) humans++;
      if (humans >= maxHumans) {
        socket.emit(S2C.KICKED, { reason: 'full', max: maxHumans });
        socket.disconnect(true);
        return;
      }
      // addHumanPlayer confirma el id (LOBBY_JOINED) antes de difundir el estado de la sala
      bind(socket, socket.id);
      room.addHumanPlayer(socket, name, { resumeToken: tokens.issue(socket.id) });
      onJoin(socket, socket.id, false);
    });
    // ¿Sigue viva la conexión? (el teléfono al volver de la pantalla bloqueada): solo responde
    socket.on(C2S.ALIVE, (ack) => {
      if (typeof ack === 'function' && limiter.allow(C2S.ALIVE)) ack();
    });
    play(C2S.WORLD_RESYNC, (id) => room.requestKeyframe(id));

    host(C2S.CONFIGURE_BOTS, (cfg) => room.configureBots(cfg));
    host(C2S.ADD_BOT, () => room.addBot());
    host(C2S.CLEAR_BOTS, () => room.clearBots());
    host(C2S.START_GAME, (opts) => room.startGame(opts));
    host(C2S.RESET_LOBBY, () => room.resetToLobby(false));
    host(C2S.SET_TEAM_CONFIG, ({ config }) => room.setTeamConfig(config));
    play(C2S.SET_WEAPON_SKINS, (id, { skins }) => room.setWeaponSkins(id, skins));
    play(C2S.SET_LOADOUT, (id, { loadout, level }) => room.setLoadout(id, loadout, level));
    play(C2S.PLAYER_SELECT_THROWABLE, (id, { type }) => room.handleSelectThrowable(id, type));
    play(C2S.PLAYER_DETONATE, (id) => room.handleDetonate(id));
    play(C2S.PLAYER_JUMP, (id) => room.handlePlayerJump(id));
    play(C2S.PLAYER_INPUT, (id, data) => room.handlePlayerInput(id, data));
    play(C2S.PLAYER_SLIDE, (id, data) => room.handlePlayerSlide(id, data));
    play(C2S.PLAYER_SHOOT, (id, data) => room.handleShoot(id, data));
    play(C2S.PLAYER_RELOAD, (id) => room.handleReload(id));
    play(C2S.PLAYER_SWITCH_WEAPON, (id, { weapon }) => room.handleSwitchWeapon(id, weapon));
    play(C2S.PLAYER_HEAL, (id, { itemType }) => room.handleHeal(id, itemType));
    play(C2S.PLAYER_CANCEL_HEAL, (id) => room.handleCancelHeal(id));
    play(C2S.PLAYER_PICKUP, (id, { lootId }) => room.handlePickup(id, lootId));
    play(C2S.CRATE_TAKE, (id, { lootId, index }) => room.handleCrateTake(id, lootId, index));
    play(C2S.PLAYER_DROP_WEAPON, (id) => room.handleDropWeapon(id));
    play(C2S.LOBBY_CHAT, (id, { text }) => room.handleLobbyChat(id, text));
    play(C2S.PLAYER_INTERACT_DOOR, (id, { doorId }) => room.handleInteractDoor(id, doorId));
    play(C2S.PLAYER_BREAK_WINDOW, (id, { windowId }) => room.handleBreakWindow(id, windowId));
    // El anfitrión gestiona la sala: pasar el mando o expulsar a alguien
    play(C2S.TRANSFER_HOST, (id, { targetId }) => room.transferHost(id, targetId));
    play(C2S.KICK_PLAYER, (id, { targetId }) => {
      if (!room.canKick(id, targetId)) return;
      const target = socketOf.get(targetId);
      const byName = room.players.get(id)?.name || 'El anfitrión';
      removePlayer(targetId);
      if (!target?.connected) return;
      target.data.playerId = null;
      target.emit(S2C.KICKED, { by: byName });
      target.disconnect(true);
    });
    play(C2S.PLAYER_FORFEIT, (id) => room.handleForfeit(id));
    // Práctica: traer los muñecos de tiro delante del jugador
    play(C2S.PRACTICE_DUMMIES_HERE, (id) => room.handlePracticeDummiesHere(id));
    // Gestos (bailes): empezar uno o cortarlo
    play(C2S.PLAYER_PING, (id, data) => room.handlePing(id, data));
    play(C2S.PLAYER_EMOTE, (id, data) => room.handleEmote(id, data?.id ?? null, data?.seq));
    // Modo Equipos: elegir bando, el anfitrión mueve a otros y configura; mantener E junto a un aliado caído
    play(C2S.SET_TEAM, (id, { team }) => room.setPlayerTeam(id, team));
    play(C2S.MOVE_TEAM, (id, { targetId, team }) => room.moveToTeam(id, targetId, team));
    play(C2S.TEAM_REVIVE, (id, data) => room.handleTeamRevive(id, data));
    // Vehículos: subir, bajar, cambiar de asiento y enderezar (server/room/vehicles.js)
    play(C2S.VEHICLE_ENTER, (id, { vehicleId }) => room.handleVehicleEnter(id, vehicleId));
    play(C2S.VEHICLE_EXIT, (id) => room.handleVehicleExit(id));
    play(C2S.VEHICLE_SEAT, (id) => room.handleVehicleSeat(id));
    play(C2S.VEHICLE_FLIP, (id, { vehicleId }) => room.handleVehicleFlip(id, vehicleId));
    play(C2S.VEHICLE_FIRE, (id, data) => room.handleVehicleFire(id, data));
    // Drones (server/room/drones.js): J/K, mando y disparo del Halcón
    play(C2S.DRONE_USE, (id, { type }) => room.handleDroneUse(id, type));
    play(C2S.DRONE_INPUT, (id, data) => room.handleDroneInput(id, data));
    play(C2S.DRONE_FIRE, (id, data) => room.handleDroneFire(id, data));

    socket.on('disconnect', (reason) => {
      const id = socket.data.playerId;
      if (!id || socketOf.get(id) !== socket) return; // no llegó a entrar, o su jugador ya es de otro socket
      if (!NETWORK_DROPS.has(reason) || !room.players.has(id)) {
        if (room.players.has(id)) onLeave(socket, id, reason, false);
        removePlayer(id);
        return;
      }
      onLeave(socket, id, reason, true);
      // Corte de red: su jugador se queda (y si era el anfitrión en la sala, manda otro mientras tanto)
      socketOf.delete(id);
      room.setPlayerAway(id, true);
      away.set(id, setTimeout(() => removePlayer(id), room.phase === GAME_PHASE.LOBBY ? graceLobbyMs : graceMs));
    });
  });

  return {
    /** Jugadores sin conexión a los que se espera (para /health y las pruebas). */
    awayCount: () => away.size,
    /** Socket de ahora de un jugador (null si está sin conexión): IP y hora de entrada para el panel de administración. */
    socketOf: (playerId) => socketOf.get(playerId) || null,
    dispose() {
      for (const t of away.values()) clearTimeout(t);
      away.clear();
    }
  };
}
