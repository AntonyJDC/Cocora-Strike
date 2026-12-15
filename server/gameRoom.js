// server/gameRoom.js
// Servidor autoritativo (20 Hz) en escala métrica (1.80m):
// - Avión a ~198m sobre el valle con caída libre de ~10s (apertura automática a 25m)
// - Soporte multinivel completo (getGroundHeightAt con cota de referencia para pisos 2/3, puentes y cuevas)
// - Oso de Anteojos letal (42 dmg, persecución veloz y triple drop de alto nivel) + Arsenal de 5 armas + Bots configurables
//
// La lógica está repartida en server/room/*.js y se mezcla en GameRoom.prototype.

import {
  DEFAULT_MAP_SEED,
  PLAYER_RADIUS,
  LOOT_TYPES,
  STORM_PHASES,
  PARACHUTE_CONFIG,
  CABIN_DISEMBARK_MS,
  SWIM_CONFIG,
  BOT_AI_CONFIG,
  generateCocoraMap,
  applyEntitySeparation,
  GAME_PHASE,
  MOVE_MODE,
  PLAYER_STATE,
  attachPhysicsWorld,
  STORM_STATE
} from '../shared/mapData.js';
import { createWeaponInventory, serializeUnlockedWeapons } from '../shared/weapons.js';
import { TICK_RATE, TICK_DT } from './room/constants.js';
import { dueTicks, delayUntil, createTickStats } from './room/tickScheduler.js';

const TICK_MS = 1000 / TICK_RATE;
/** Más lejos que esto (m, al cuadrado) ningún botín se recoge solo: el mayor pickupRadius del catálogo, con margen. */
const AUTO_LOOT_RADIUS2 = (Math.max(1.7, ...Object.values(LOOT_TYPES).map((t) => t.pickupRadius || 0)) + 0.1) ** 2;
const TICK_EARLY_TOLERANCE_MS = 4;
const MAX_CATCHUP_TICKS = 4;
import { WorldTickEncoder, PLAYER_PRIVATE_FIELDS } from '../shared/snapshotCodec.js';
import { DEFAULT_WEAPON_SKINS, WEAPON_VARIANTS, WEAPON_VARIANT_SLOTS } from '../shared/weaponVariants.js';
import { DEFAULT_LOADOUT, randomCharacter, randomParachute } from '../shared/loadout.js';

/** Tras el fin de partida, vuelta automática al lobby si el anfitrión no la pide. */
export const GAME_OVER_AUTO_LOBBY_MS = 30_000;

/** Apuntando con la mira tal como lo ven los demás: vivo, en el suelo, con arma y sin recargar ni curarse. */
function isAimingForOthers(p) {
  if (!p.adsHeld || !p.alive || p.state !== PLAYER_STATE.GROUND || p.isSwimming || p.equipped === 'fists') return false;
  const now = Date.now();
  return !(p.reloadingUntil > now) && !(p.healingUntil > now);
}

function randomWeaponSkins() {
  const out = {};
  for (const slot of WEAPON_VARIANT_SLOTS) {
    const list = WEAPON_VARIANTS[slot];
    out[slot] = list[Math.floor(Math.random() * list.length)].id;
  }
  return out;
}
import { lobbyMethods } from './room/lobby.js';
import { interactablesMethods } from './room/interactables.js';
import { lootMethods } from './room/loot.js';
import { playerActionsMethods } from './room/playerActions.js';
import { combatMethods } from './room/combat.js';
import { botsMethods } from './room/bots.js';
import { wildlifeMethods } from './room/wildlife.js';
import { stormMethods } from './room/storm.js';
import { airdropMethods } from './room/airdrops.js';
import { lagCompensationMethods } from './room/lagCompensation.js';
import { swimmingMethods } from './room/swimming.js';
import { dummiesMethods } from './room/dummies.js';
import { teamsMethods } from './room/teams.js';
import { vehiclesMethods } from './room/vehicles.js';
import { vehicleWeaponsMethods } from './room/vehicleWeapons.js';
import { DEFAULT_TEAM_CONFIG } from '../shared/teamMode.js';
import { explosivesMethods } from './room/explosives.js';
import { placedExplosivesMethods } from './room/placedExplosives.js';
import { dronesMethods } from './room/drones.js';
import { bridgesMethods } from './room/bridges.js';
import { pingsMethods } from './room/pings.js';
import { botTacticsMethods } from './room/botTactics.js';
import { S2C, quantize } from '../shared/protocol.js';

export class GameRoom {
  constructor(io) {
    this.io = io;
    this.phase = GAME_PHASE.LOBBY;
    this.seed = DEFAULT_MAP_SEED;
    // Semilla de la PRÓXIMA partida: se anuncia en la sala para que el cliente arme ese mapa mientras espera
    // (al iniciar ya no tiene que reconstruirlo: eran 2-4 s con la página congelada)
    this.pickNextSeed();
    this.map = generateCocoraMap(this.seed);
    attachPhysicsWorld(this.map);

    this.botDifficulty = 'easy';
    this.desiredBotCount = 6;
    /** Últimos mensajes del chat de la sala (los recibe quien entra). */
    this.lobbyChat = [];
    this.aircraftPreference = 'auto';
    this.matchCounter = 0;
    // Modo Equipos: opciones elegidas en la sala y estado de la partida por rondas (null fuera de ella)
    this.teamConfig = { ...DEFAULT_TEAM_CONFIG };
    this.teamMatch = null;

    this.players = new Map();
    this.loot = new Map();
    this.wildlife = new Map();
    this.doorsById = new Map();
    this.windowsById = new Map();
    this.syncMapInteractiveIndex();
    this.nextLootId = 1;
    this.nextAnimalId = 1;
    this.nextColorIdx = 0;
    this.nextBotStaggerIdx = 0;
    this._participantsBuf = [];

    this.plane = null;
    this.hostId = null; // anfitrión: primer humano de la sala; solo él inicia y configura la partida
    this.awayHostId = null; // anfitrión que perdió la red: si vuelve a tiempo, recupera el mando (coverAwayHost)
    this.gameOverAt = 0;
    this.storm = this.createInitialStorm();
    // Códec compacto de world_tick (presupuesto de red < 30 KB/s por cliente)
    this.tickEncoder = new WorldTickEncoder();
    /** Jugadores que reciben un fotograma clave en el próximo tick (requestKeyframe). */
    this.pendingKeyframes = new Set();
    this._interestBuf = [];
    this.lobbyCountdown = null;
    this.matchStartTime = 0;
    this.stormDamageAccum = 0;

    // Programador del tick con hora fija por tick (server/room/tickScheduler.js): cada tick tiene su hora (inicio +
    // n·TICK_MS) y el temporizador se arma hasta la del siguiente. Con setInterval el retraso de cada vuelta se sumaba y
    // tocaba dar dos ticks (dos instantáneas) seguidos cada pocas vueltas. tickInterval es el temporizador vigente
    // (clearInterval(room.tickInterval) lo para, como antes).
    this._tickNextAt = performance.now() + TICK_MS;
    this._tickClockMs = Date.now();
    this._tickErrorLoggedAt = 0;
    this._emitWorldTick = true;
    this.tickStats = createTickStats();
    this._onTickTimer = () => {
      try {
        this.runScheduledTicks();
      } catch (err) {
        // Un error fuera de tick() (programador, estadísticas) no puede salir del temporizador: tumbaría el proceso
        this.logTickError(err);
      } finally {
        // Pase lo que pase en la vuelta, el siguiente tick queda armado (la sala no se congela)
        this.tickInterval = setTimeout(this._onTickTimer, delayUntil(performance.now(), this._tickNextAt));
      }
    };
    this.tickInterval = setTimeout(this._onTickTimer, TICK_MS);
  }

  /**
   * Ejecuta los ticks que tocan a esta hora (máx. MAX_CATCHUP_TICKS seguidos tras un bloqueo del proceso; más es una
   * pausa larga y se retoma desde ahora). Si tocan varios, solo el último manda instantánea (las demás saldrían juntas,
   * a ráfaga). Un error en un tick ya no tumba el servidor ni deja la sala congelada: se registra (como mucho una vez
   * cada 5 s) y la partida sigue en el tick siguiente.
   */
  runScheduledTicks() {
    const t = performance.now();
    const due = dueTicks(t, this._tickNextAt, TICK_MS, TICK_EARLY_TOLERANCE_MS, MAX_CATCHUP_TICKS);
    if (due.resync) this._tickClockMs = Date.now() - TICK_MS; // pausa larga (GC, disco, depurador): sin avalancha
    const late = t - (due.resync ? t : this._tickNextAt);
    this._tickNextAt = due.nextAt;
    if (due.ticks > 0) this.tickStats.noteCatchup(due.ticks, due.resync);
    for (let i = 0; i < due.ticks; i++) {
      this._tickClockMs += TICK_MS;
      this._emitWorldTick = i === due.ticks - 1;
      const start = performance.now();
      try {
        this.tick();
      } catch (err) {
        this.logTickError(err);
      } finally {
        this._emitWorldTick = true;
      }
      if (i === 0) this.tickStats.record(performance.now() - start, Math.max(0, late));
    }
  }

  /** Registra un error del tick (como mucho uno cada 5 s): la partida sigue en el tick siguiente. */
  logTickError(err) {
    const nowWall = Date.now();
    if (nowWall - this._tickErrorLoggedAt > 5000) {
      this._tickErrorLoggedAt = nowWall;
      console.error('[GameRoom] error en tick (la partida continúa):', err);
    }
  }

  /**
   * Hora del tick para snapshots y compensación de latencia: avanza exactamente TICK_MS por tick, así el
   * cliente interpola sobre intervalos regulares (sin el jitter de setInterval). Si se separa del reloj real
   * más de 100 ms (tick llamado a mano en tests, pausa larga) se usa el reloj real.
   * @param {number} now Date.now()
   */
  tickTimeMs(now) {
    const c = this._tickClockMs;
    return c !== undefined && Math.abs(now - c) <= 100 ? c : now;
  }

  /**
   * Activa las rutas de los bots por malla de navegación (server/nav). La malla de cada mapa se construye en otro
   * hilo apenas se conoce su semilla; mientras tanto los bots usan su esquiva local.
   * @param {import('./nav/navService.js').NavService} service
   */
  enableNavigation(service) {
    this.navService = service;
    service.request(this.nextSeed ?? this.seed);
  }

  /**
   * Arma el mapa de la próxima partida por adelantado, en la sala y por pasos (prepareNextMap). Sin esto, empezar una
   * partida dejaba el servidor quieto 2-3 s: nadie recibía nada y las conexiones de los teléfonos peligraban.
   */
  enableMapAhead() {
    this.mapAhead = true;
    this.prepareNextMap();
  }

  createFreshWeaponsMap() {
    return createWeaponInventory();
  }

  createFreshParticipant(id, name, isBot = false) {
    const cleanName = String(name || 'Jugador').trim().slice(0, 16) || 'Cafetero';
    const colorIdx = this.nextColorIdx++ % 8;
    return {
      id,
      name: cleanName,
      isBot,
      colorIdx,
      // Apariencia de armas: los humanos la eligen en la armería del lobby; los bots varían al azar
      weaponSkins: isBot ? randomWeaponSkins() : { ...DEFAULT_WEAPON_SKINS },
      // Personaje, paracaídas y arma inicial (selector de la sala); los bots eligen uniforme y paracaídas al azar
      loadout: isBot
        ? { character: randomCharacter(), weapon: 'fists', parachute: randomParachute() }
        : { ...DEFAULT_LOADOUT },
      seatIndex: 0,
      cabinDisembarkStartAt: 0,
      cabinProgress: 0,
      alive: true,
      spectating: false,
      hp: 100,
      maxHp: 100,
      shield: 0, // escudo antidisturbios (0..SHIELD_MAX, shared/shield.js)
      armor: 0, // blindaje (0..ARMOR_MAX, shared/armor.js): absorbe balas al cuerpo
      breath: SWIM_CONFIG.maxBreath, // aliento para nadar; a 0 empieza a ahogarse
      throwables: {}, // explosivos lanzables que lleva: { idDeVariante: cantidad }
      team: null, // bando en una partida del modo Equipos ('A' | 'B'); null en Battle Royale
      teamPref: null, // bando elegido en la sala para el modo Equipos (null = que lo reparta el servidor)
      stunnedUntil: 0,
      isSwimming: false,
      drownDamageAccum: 0,
      kills: 0,
      placement: 0,
      state: PLAYER_STATE.LOBBY,
      x: 0,
      y: 20,
      z: 0,
      vx: 0,
      vz: 0,
      vy: 0,
      yaw: 0,
      pitch: 0,
      onGround: false,
      isSliding: false,
      isCrouching: false,
      isProne: false,
      proneLockTimer: 0,
      prevProneHeld: false,
      isVaulting: false,
      animWalk: 0,
      walkPhase: 0,
      moveMode: MOVE_MODE.IDLE,
      jumpAltitude: PARACHUTE_CONFIG.planeHeightAboveValley,
      jumpStartAltitude: PARACHUTE_CONFIG.planeHeightAboveValley,
      currentDescentSpeed: 0,
      airMomentumX: 0,
      airMomentumZ: 0,
      fallPeakY: 20,
      airPeakY: 20,
      lastProcessedSeq: 0,
      // Pasos de entrada pendientes y crédito de simulación (ver runQueuedInputSteps en room/playerActions.js)
      inputQueue: [],
      stepCredit: 0,
      stepBank: 0,
      // Ticks sin mensajes de entrada (null: aún ninguno en esta partida) y los que faltan para ponerse al día al volver
      silentTicks: null,
      resyncTicks: 0,
      lastAlertedById: null,
      alertedUntil: 0,
      equipped: 'fists',
      weapons: this.createFreshWeaponsMap(),
      reserveAmmo: 24,
      medkits: 0,
      bandages: 0,
      healingUntil: 0,
      healingItem: null,
      reloadingUntil: 0,
      reloadWeapon: null,
      lastShotAt: 0,
      ai: isBot
        ? (() => {
            const staggerOffsetMs = (this.nextBotStaggerIdx++ % 8) * BOT_AI_CONFIG.staggerStepMs;
            return {
              jumpDelay: 1.5 + Math.random() * 9.5,
              wanderAngle: Math.random() * Math.PI * 2,
              nextDecisionAt: 0,
              strafeDir: Math.random() < 0.5 ? -1 : 1,
              targetPoint: null,
              spottedTargetId: null,
              spottedSince: 0,
              staggerOffsetMs,
              nextVisionCheckAt: staggerOffsetMs,
              cachedTargetId: null,
              nextBurstAllowedAt: 0,
              stuckRefX: 0,
              stuckRefZ: 0,
              stuckTimer: 0,
              evadeUntil: 0,
              evadeYaw: 0,
              slideUntil: 0,
              nextSlideAllowedAt: 0
            };
          })()
        : null
    };
  }

  tick() {
    const now = Date.now();
    this.tickCount = (this.tickCount || 0) + 1;

    if (this.phase === GAME_PHASE.LOBBY) {
      this.expireLobbyEmotes(now);
      if (this.lobbyCountdown !== null) {
        const prevCeil = Math.ceil(this.lobbyCountdown);
        this.lobbyCountdown -= TICK_DT;
        if (this.lobbyCountdown <= 0) {
          this.startGame({ autoFillBots: false });
          return;
        } else if (Math.ceil(this.lobbyCountdown) !== prevCeil) {
          this.broadcastLobbyState();
        }
      }
      return;
    }

    // Fin de partida: si nadie (el anfitrión) vuelve al lobby, se vuelve solo para no dejar a nadie atascado
    if (this.phase === GAME_PHASE.ENDED && this.gameOverAt && now - this.gameOverAt > GAME_OVER_AUTO_LOBBY_MS) {
      this.gameOverAt = 0;
      this.resetToLobby(false);
      return;
    }

    if (this.phase !== GAME_PHASE.PLAYING) return;
    this.expireLobbyEmotes(now); // quien ya salió a la sala baila allí (playerActions.js emotesAsLobby)

    if (this.plane && this.plane.active) {
      this.plane.elapsed += TICK_DT;
      this.plane.x += this.plane.vx * TICK_DT;
      this.plane.z += this.plane.vz * TICK_DT;

      for (const p of this.players.values()) {
        if (p.alive && p.state === PLAYER_STATE.PLANE) {
          p.x = this.plane.x;
          p.y = this.plane.y;
          p.z = this.plane.z;
          p.fallPeakY = this.plane.y;
          if (p.cabinDisembarkStartAt > 0) {
            const prog = Math.min(1, (now - p.cabinDisembarkStartAt) / CABIN_DISEMBARK_MS);
            p.cabinProgress = prog;
            p.moveMode = prog < 0.24 ? MOVE_MODE.STAND : prog < 0.82 ? MOVE_MODE.WALK_CABIN : MOVE_MODE.RAMP_JUMP;
            if (prog >= 1) {
              this.completePlaneExit(p);
            }
          }
        }
      }

      if (this.plane.elapsed >= this.plane.maxDuration) {
        for (const p of this.players.values()) {
          if (p.alive && p.state === PLAYER_STATE.PLANE) {
            this.completePlaneExit(p);
          }
        }
        this.plane.active = false;
      }
    }

    const allParticipants = this._participantsBuf;
    let partCount = 0;
    for (const p of this.players.values()) {
      allParticipants[partCount++] = p;
    }
    allParticipants.length = partCount;

    for (const p of allParticipants) {
      if (!p.alive || p.spectating) continue;
      if (p.isDummy) continue; // muñecos de práctica: quietos, sin IA ni botín
      if (this.practice) this.maybeSpawnPracticeDummies(p);

      if (p.healingUntil > 0 && now >= p.healingUntil) {
        const itemType = p.healingItem;
        p.healingUntil = 0;
        p.healingItem = null;
        // Práctica (campo de entrenamiento): las curas no se gastan, como la munición y los explosivos
        const keepItems = this.practice && !p.isBot;
        if (itemType === 'bandage' && p.bandages > 0 && p.hp < p.maxHp) {
          if (!keepItems) p.bandages -= 1;
          p.hp = Math.min(p.maxHp, p.hp + LOOT_TYPES.bandage.heal);
          this.noteHealEnd(p, 'done');
          if (!p.isBot) {
            this.io.to(p.id).emit(S2C.PLAYER_HEALED, { hp: p.hp, medkits: p.medkits, bandages: p.bandages, itemType: 'bandage' });
          }
        } else if (itemType === 'medkit' && p.medkits > 0 && p.hp < p.maxHp) {
          if (!keepItems) p.medkits -= 1;
          p.hp = Math.min(p.maxHp, p.hp + LOOT_TYPES.medkit.heal);
          this.noteHealEnd(p, 'done');
          if (!p.isBot) {
            this.io.to(p.id).emit(S2C.PLAYER_HEALED, { hp: p.hp, medkits: p.medkits, bandages: p.bandages, itemType: 'medkit' });
          }
        } else {
          // Terminó sin efecto (vida ya llena o sin el objeto): se avisa como cancelada para que el cliente
          // deje de curarse (animación, barra y paso lento) en vez de quedarse esperando
          this.noteHealEnd(p, 'cancel');
          if (!p.isBot) this.io.to(p.id).emit(S2C.HEAL_CANCELLED, { playerId: p.id });
        }
      }

      // Recarga en curso: la munición entra en su momento (cargador dentro, cada cartucho) y al final se cierra
      if (p.reloadingUntil > 0) this.advanceReload(p, now);

      if (p.state === PLAYER_STATE.GROUND && !p.downed) {
        for (const item of this.loot.values()) {
          // Antes que nada, la distancia: cada jugador mira todo el botín del mapa en cada tick
          const lx = item.x - p.x;
          const lz = item.z - p.z;
          if (lx * lx + lz * lz > AUTO_LOOT_RADIUS2) continue;
          const spec = LOOT_TYPES[item.type] || LOOT_TYPES.ammo;
          // Auto-recolección de munición y consumibles al pasar cerca (y armas para Bots o si el jugador solo lleva machete)
          // Un arma que el jugador acaba de soltar no se le vuelve a pegar sola (la puede recoger a mano)
          if (item.droppedBy === p.id) continue;
          const shouldAuto =
            Boolean(spec.autoPickup) || p.isBot || (p.equipped === 'fists' && item.type !== 'melee' && item.type !== 'crate' && item.type !== 'gift');
          if (shouldAuto && this.canPlayerReachLoot(p, item, false)) {
            this.applyLootToPlayer(p, item);
          }
        }
      }

      if (p.isBot) {
        // Un fallo en la IA de un bot no corta el tick: si no, nadie más se mueve ni sale la instantánea (todo congelado)
        try {
          this.updateBot(p, TICK_DT, now, allParticipants);
        } catch (err) {
          this.logTickError(err);
        }
      } else {
        // Movimiento de los humanos a ritmo fijo: 3 pasos de 1/60 s por tick (ver handlePlayerInput)
        this.runQueuedInputSteps(p);
        this.updateEmote(p, now);
        if (p.alive && p.state === PLAYER_STATE.GROUND) {
          applyEntitySeparation(p, allParticipants, PLAYER_RADIUS, TICK_DT, this.map);
        }
      }

      if (p.state !== PLAYER_STATE.PLANE) {
        const minGround = this.map.getTerrainHeightAt
          ? this.map.getTerrainHeightAt(p.x, p.z)
          : this.map.getGroundHeightAt(p.x, p.z, p.y);
        if (p.y < minGround) {
          p.y = minGround;
          if (p.vy < 0) p.vy = 0;
          p.onGround = true;
        }
      }

      if (p.alive) this.updateSwimmingAndBreath(p, TICK_DT);
    }

    // Bots: la multitud de Detour avanza una vez por tick, tras moverlos a todos (server/nav/botCrowd.js)
    this.updateBotCrowd(TICK_DT, now);
    this.updateWildlife(TICK_DT, now);
    if (this.teamMatch) this.updateTeamMatch(TICK_DT, now);
    else this.updateStorm(TICK_DT);
    if (this.phase !== GAME_PHASE.PLAYING) return; // la ronda o la partida terminó en este tick
    this.updateAirdrops(TICK_DT, now);
    this.updateVehicles(TICK_DT, now);
    this.updateVehicleMounts(TICK_DT, now);
    this.updateExplosives(TICK_DT, now);
    this.updateDrones(TICK_DT, now);

    const tickTime = this.tickTimeMs(now);
    this.recordPositionHistory(tickTime);

    // Interés de la fauna: posiciones de los humanos (los bots no necesitan recibir snapshots)
    const interest = this._interestBuf;
    interest.length = 0;
    for (const p of this.players.values()) {
      if (!p.isBot) interest.push(p);
    }

    // Ticks de recuperación tras un atasco: solo el último manda instantánea (runScheduledTicks)
    if (!this._emitWorldTick) return;
    this.sendSelfStates();
    this.emitWorldTick({
      t: tickTime, // hora del tick (ms, pasos regulares de 50 ms): el cliente interpola las entidades remotas con ella
      interest,
      players: this.serializePlayers(),
      wildlife: this.serializeWildlife(),
      vehicles: this.serializeVehicles(),
      plane: this.plane,
      storm: {
        centerX: quantize(this.storm.centerX, 1),
        centerZ: quantize(this.storm.centerZ, 1),
        radius: quantize(this.storm.radius, 2),
        targetRadius: this.storm.targetRadius,
        // Dónde va a quedar mientras se cierra (círculo blanco y línea del minimapa); en Equipos el centro no se mueve
        ...(this.storm.state === STORM_STATE.SHRINKING && this.storm.targetCenterX !== undefined
          ? { targetCenterX: quantize(this.storm.targetCenterX, 1), targetCenterZ: quantize(this.storm.targetCenterZ, 1) }
          : {}),
        state: this.storm.state,
        timer: Math.ceil(this.storm.timer),
        phaseIndex: Math.min(STORM_PHASES.length, this.storm.phaseIndex + 1),
        dps: this.storm.dps
      },
      aliveCount: this.getAliveCount(),
      projectiles: this.serializeProjectiles(),
      // Claymores plantadas y C4 pegados (el códec solo reenvía la lista al cambiar o en el fotograma clave)
      placed: this.serializePlaced(),
      drones: this.drones ? this.serializeDrones() : null
    });
  }

  /** world_tick: el diferencial a toda la sala y un fotograma clave solo a quien lo necesita (requestKeyframe). */
  emitWorldTick(full) {
    const msg = this.tickEncoder.encode(full);
    const pending = this.pendingKeyframes;
    if (pending.size === 0) {
      this.io.emit(S2C.WORLD_TICK, msg);
      return;
    }
    const ids = [...pending];
    pending.clear();
    this.io.except(ids).emit(S2C.WORLD_TICK, msg);
    this.io.to(ids).emit(S2C.WORLD_TICK, msg.k ? msg : this.tickEncoder.encodeKeyframe(full));
  }

  /** Fotograma clave para un jugador en el próximo tick (entró a mitad, volvió de un corte o perdió la cuenta). */
  requestKeyframe(playerId) {
    if (typeof this.io.except === 'function') this.pendingKeyframes.add(playerId);
    else this.tickEncoder.reset(); // sin envíos a uno solo (pruebas con un io mínimo): a todos, como antes
  }

  /** Lo privado de un jugador (shared/snapshotCodec.js PLAYER_PRIVATE_FIELDS). */
  selfStateOf(p) {
    const out = {};
    for (const k of PLAYER_PRIVATE_FIELDS) out[k] = p[k] ?? {}; // sin explosivos o sin accesorios: vacío
    return out;
  }

  /**
   * Lo privado de cada humano (PLAYER_PRIVATE_FIELDS), solo a él y solo al cambiar: los demás no reciben su munición de
   * reserva, sus curas ni sus explosivos. Va justo antes del mensaje que lo usa (world_tick o game_started).
   */
  sendSelfStates({ force = false } = {}) {
    for (const p of this.players.values()) {
      if (p.isBot || p.spectating) continue;
      const state = this.selfStateOf(p);
      const sig = JSON.stringify(state);
      if (!force && p.selfSig === sig) continue;
      p.selfSig = sig;
      this.io.to(p.id).emit(S2C.SELF_STATE, state);
    }
  }

  serializePlayers() {
    const out = {};
    for (const [id, p] of this.players.entries()) {
      if (p.spectating) continue;
      out[id] = {
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        isDummy: p.isDummy || undefined,
        emote: p.emote || '',
        colorIdx: p.colorIdx,
        seatIndex: p.seatIndex || 0,
        cabinProgress: quantize(p.cabinProgress || 0, 3),
        alive: p.alive,
        hp: p.hp,
        maxHp: p.maxHp,
        armor: p.armor || 0,
        shield: p.shield || 0,
        kills: p.kills,
        state: p.state,
        x: quantize(p.x, 3),
        y: quantize(p.y, 3),
        z: quantize(p.z, 3),
        vx: quantize(p.vx || 0, 3),
        vz: quantize(p.vz || 0, 3),
        vy: quantize(p.vy || 0, 3),
        lastSeq: p.lastProcessedSeq || 0,
        yaw: quantize(p.yaw, 3),
        pitch: quantize(p.pitch, 3),
        onGround: Boolean(p.onGround),
        animWalk: quantize(p.animWalk, 2),
        moveMode: p.moveMode || MOVE_MODE.IDLE,
        isSliding: Boolean(p.isSliding),
        isCrouching: Boolean(p.isCrouching),
        jumpAltitude: quantize(p.jumpAltitude || PARACHUTE_CONFIG.planeHeightAboveValley, 1),
        equipped: p.equipped,
        mag: p.weapons[p.equipped] ? p.weapons[p.equipped].mag : 0,
        isSwimming: Boolean(p.isSwimming),
        breath: Math.round(p.breath ?? SWIM_CONFIG.maxBreath),
        isHealing: p.healingUntil > Date.now(),
        healingItem: p.healingUntil > Date.now() ? p.healingItem : null,
        // Resultado de la última curación ("done#n" | "cancel#n" | ''): ver playerActions.noteHealEnd
        healEnd: p.healEnd || '',
        weaponSkins: p.weaponSkins,
        character: p.loadout?.character || 'auto',
        team: p.team || null,
        // Modo Equipos: id del compañero que reanima (o null): sus manos van a su pecho (client reviveTarget.js)
        reviving: p.reviving?.targetId ?? null,
        // Abatido: segundos que le quedan (0 = no lo está)
        downed: p.downed ? Math.max(1, Math.ceil((p.downedUntil - Date.now()) / 1000)) : 0,
        parachute: p.loadout?.parachute || 'auto',
        vehicleId: p.vehicleId || null,
        seat: p.vehicleId ? p.seat : -1,
        // Maneja un dron (server/room/drones.js): su cuerpo sostiene el mando (client tpInteract.js)
        drone: Boolean(p.droneControl),
        reloading: p.reloadingUntil > Date.now(),
        // Apuntando con la mira (botón ADS del último paso simulado; un bot, con un enemigo a la vista): los demás lo ven
        // con el arma a la cara (client soldierAvatar.setAds)
        ads: isAimingForOthers(p),
        unlockedWeapons: serializeUnlockedWeapons(p.weapons)
        // (munición de reserva, curas, explosivos y accesorios: solo a su dueño, sendSelfStates)
      };
    }
    return out;
  }
}

Object.assign(
  GameRoom.prototype,
  lobbyMethods,
  interactablesMethods,
  lootMethods,
  playerActionsMethods,
  combatMethods,
  botsMethods,
  botTacticsMethods,
  wildlifeMethods,
  stormMethods,
  airdropMethods,
  lagCompensationMethods,
  swimmingMethods,
  explosivesMethods,
  placedExplosivesMethods,
  dronesMethods,
  bridgesMethods,
  dummiesMethods,
  teamsMethods,
  vehiclesMethods,
  vehicleWeaponsMethods,
  pingsMethods
);
