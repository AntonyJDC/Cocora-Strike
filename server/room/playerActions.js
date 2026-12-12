// server/room/playerActions.js
// Acciones del jugador: salto/paracaídas, slide, movimiento, armas, recarga y curación.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  SWIM_CONFIG,
  SIM_DT,
  PLAYER_HEIGHT,
  PLAYER_CROUCH_HEIGHT,
  PLAYER_PRONE_HEIGHT,
  PLAYER_PRONE_EYE_HEIGHT,
  PLAYER_SLIDE_HEIGHT,
  PLAYER_EYE_HEIGHT,
  PLAYER_CROUCH_EYE_HEIGHT,
  PLAYER_SLIDE_EYE_HEIGHT,
  WEAPONS,
  PARACHUTE_CONFIG,
  CABIN_DISEMBARK_MS,
  healDurationMs,
  computeFallDamage,
  computeTargetDescentSpeed,
  createStepEvents,
  stepPlayer,
  PLAYER_INPUT_BUTTONS,
  GAME_PHASE,
  MOVE_MODE,
  PLAYER_STATE
} from '../../shared/mapData.js';
import { S2C } from '../../shared/protocol.js';
import { getEmote, EMOTE_CANCEL_SPEED, EMOTE_START_GRACE_MS, EMOTE_PENDING_MAX_MS, emoteBlocker } from '../../shared/emotes.js';
import { planReload } from '../../shared/reloadPlan.js';
import { PRACTICE_RESERVE_AMMO, PRACTICE_OWN_RESERVE } from './explosives.js';
import { TICK_DT } from './constants.js';
import { SEATED_HEIGHT, SEATED_EYE_HEIGHT } from '../../shared/vehicles.js';

const _serverStepEvents = createStepEvents();
/** Opciones de stepPlayer reutilizadas (sin asignar por paso). */
const _serverStepOptions = { reloading: false, eventsOut: _serverStepEvents, vehicle: undefined };

/** Pasos de simulación (1/60 s) que caben en un tick del servidor (1/20 s). */
const STEPS_PER_TICK = Math.round(TICK_DT / SIM_DT);
/** Crédito máximo acumulado: un paquete que llega 2 ticks tarde se recupera sin perder pasos. */
const STEP_CREDIT_MAX = STEPS_PER_TICK * 3;
/** Por encima de este margen (~150 ms) se drena un paso extra por tick. */
const INPUT_QUEUE_CATCHUP = STEPS_PER_TICK * 3;
/**
 * Tamaño máximo de la cola (~1 s de pasos). A 4-5 FPS el cliente manda 15-16 pasos por fotograma (core/loop.js) y el
 * Wi-Fi puede juntar varios paquetes: con 30 se tiraban pasos buenos y el jugador rebotaba.
 */
export const INPUT_QUEUE_MAX = 60;
/**
 * Tiempo real (pasos) que el crédito no pudo guardar mientras no llegaban pasos (atasco del Wi-Fi): con la cola cargada
 * se gasta a BURST_EXTRA_PER_TICK pasos extra por tick, y así una ráfaga de 1 s se vacía en ~0.5 s en vez de ~2.5 s
 * (los demás veían al jugador con hasta 1 s de retraso). Solo se llena con tiempo en que el cliente NO mandó pasos:
 * enviando de más de forma sostenida nunca se llena y el consumo sigue en STEPS_PER_TICK + 1 por tick, como antes.
 */
export const STEP_BANK_MAX = INPUT_QUEUE_MAX - STEP_CREDIT_MAX;
export const BURST_EXTRA_PER_TICK = 3;
/** Vueltas que dura un baile en bucle en la sala de espera (allí no se puede cortar moviéndose). */
export const LOBBY_LOOP_EMOTE_CYCLES = 2;

/**
 * Paso de quien perdió la red (server/connections.js): sin teclas, como quien suelta el teclado. Agachado o cuerpo a tierra
 * se queda como estaba (cambia al pulsar).
 */
const AWAY_STEP = Object.freeze({ moveX: 0, moveZ: 0, buttons: 0 });
/**
 * Ticks (2 s) sin un mensaje de entrada para dar a un jugador por callado: el Wi-Fi murió o el teléfono se bloqueó sin cerrar
 * el socket, y hasta que el latido lo note (≤ 30 s) su vehículo o su caída no pueden quedarse congelados. En ticks y no en
 * hora: una pausa del servidor no calla a nadie.
 */
const SILENT_TICKS = Math.round(2 / TICK_DT);
/**
 * Al volver un callado llegan juntos los pasos que quedaron en el camino, de un rato que el servidor ya simuló: durante estos
 * ticks solo se atienden los más nuevos. El cliente se corrige con la reconciliación de siempre.
 */
const RESYNC_TICKS = 10;
const RESYNC_QUEUE = STEPS_PER_TICK * 2;
/** Botones pulsados en el último paso suyo: sobreviven a los neutros, o la tecla mantenida contaría como otra pulsación. */
const HELD_FIELDS = Object.freeze(['prevJumpHeld', 'prevCrouchHeld', 'prevSlideHeld', 'prevProneHeld', 'prevParachuteHeld']);

/** Crédito del tick (tiempo real): lo que pasa del tope del crédito se guarda en el banco de ráfagas. */
function tickCredit(p) {
  const c = (p.stepCredit || 0) + STEPS_PER_TICK;
  if (c <= STEP_CREDIT_MAX) return c;
  p.stepBank = Math.min(STEP_BANK_MAX, (p.stepBank || 0) + c - STEP_CREDIT_MAX);
  return STEP_CREDIT_MAX;
}

export const playerActionsMethods = {
  /**
   * Sale de la partida a la sala (menú Esc, «Salir al lobby»): es abandonarla. Vivo, queda eliminado ("Abandonó la
   * partida"); ya eliminado, deja de mirarla. En Equipos no vuelve en las rondas siguientes ni se le puede revivir.
   * Sin humanos en ella, la partida termina (endMatchIfNoHumans) y, si nadie la mira, la sala vuelve ya. Desde la
   * pantalla final (partida ya terminada) solo cuenta para eso último.
   */
  handleForfeit(socketId) {
    if (this.phase !== GAME_PHASE.PLAYING && this.phase !== GAME_PHASE.ENDED) return;
    const p = this.players.get(socketId);
    if (!p || p.isBot || p.spectating) return;
    if (this.phase === GAME_PHASE.ENDED) {
      p.leftMatch = true;
      this.returnToLobbyIfUnwatched();
      return;
    }
    // Antes de la baja: si con ella termina la partida, ya cuenta como fuera (la sala vuelve sin esperar)
    p.leftMatch = true;
    if (p.alive) this.damagePlayer(p, Math.max(1, p.hp), null, 'quit');
    this.endMatchIfNoHumans();
    this.returnToLobbyIfUnwatched();
  },

  handlePlayerJump(socketId) {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    const p = this.players.get(socketId);
    if (!p || !p.alive) return;

    const floorY = this.map.getFloorBelowY(p.x, p.y, p.z);
    const clearance = Math.max(0, p.y - floorY);

    if (p.state === PLAYER_STATE.PLANE && this.plane) {
      if (p.cabinDisembarkStartAt > 0) return;
      p.cabinDisembarkStartAt = Date.now();
      p.cabinProgress = 0.01;
      p.moveMode = MOVE_MODE.STAND;
      this.io.emit(S2C.PLAYER_CABIN_DISEMBARK, {
        playerId: p.id,
        seatIndex: p.seatIndex || 0,
        durationMs: CABIN_DISEMBARK_MS
      });
    } else if (p.state === PLAYER_STATE.SKYDIVING && clearance >= PARACHUTE_CONFIG.minClearanceToOpen) {
      p.state = PLAYER_STATE.PARACHUTING;
      // Este aviso llega antes que el paso de movimiento con la misma pulsación: sin la pausa, ese paso lo cerraba
      p.parachuteToggleCooldown = PARACHUTE_CONFIG.toggleCooldownSec;
      p.fallPeakY = p.y;
      p.vy = -computeTargetDescentSpeed(p.jumpAltitude, 'parachuting', p.pitch);
      this.io.emit(S2C.PLAYER_JUMPED, { playerId: p.id, state: PLAYER_STATE.PARACHUTING });
    } else if (p.state === PLAYER_STATE.GROUND && clearance >= PARACHUTE_CONFIG.minClearanceToOpen) {
      p.jumpAltitude = Math.max(PARACHUTE_CONFIG.minJumpHeightRef, clearance);
      p.state = PLAYER_STATE.PARACHUTING;
      p.parachuteToggleCooldown = PARACHUTE_CONFIG.toggleCooldownSec;
      p.isSliding = false;
      p.isCrouching = false;
      p.isProne = false;
      p.onGround = false;
      p.fallPeakY = p.y;
      p.vy = -computeTargetDescentSpeed(p.jumpAltitude, 'parachuting', p.pitch);
      this.io.emit(S2C.PLAYER_JUMPED, { playerId: p.id, state: PLAYER_STATE.PARACHUTING });
    }
  },

  completePlaneExit(p) {
    if (!p || !p.alive || p.state !== PLAYER_STATE.PLANE || !this.plane) return;
    const backDist = this.plane.aircraftType === 'ch47' ? 7.95 : 7.75;
    const backX = -Math.sin(this.plane.yaw) * backDist;
    const backZ = -Math.cos(this.plane.yaw) * backDist;
    p.cabinDisembarkStartAt = 0;
    p.cabinProgress = 1;
    p.state = PLAYER_STATE.SKYDIVING;
    p.moveMode = MOVE_MODE.FALL;
    p.isSliding = false;
    p.isCrouching = false;
    p.isProne = false;
    p.onGround = false;
    p.x = this.plane.x + backX + (Math.random() - 0.5) * 0.5;
    p.y = this.plane.y - 1.48;
    p.z = this.plane.z + backZ + (Math.random() - 0.5) * 0.5;
    const groundAtDrop = this.map.getFloorBelowY(p.x, p.y, p.z);
    p.jumpAltitude = Math.max(15, p.y - groundAtDrop);
    p.jumpStartAltitude = p.jumpAltitude;
    p.currentDescentSpeed = PARACHUTE_CONFIG.freefallInitialSpeed;
    p.airMomentumX = (this.plane.vx || 0) * 0.42;
    p.airMomentumZ = (this.plane.vz || 0) * 0.42;
    p.fallPeakY = p.y;
    p.airPeakY = p.y;
    p.vy = -PARACHUTE_CONFIG.freefallInitialSpeed;
    this.io.emit(S2C.PLAYER_JUMPED, {
      playerId: p.id,
      state: PLAYER_STATE.SKYDIVING,
      jumpAltitude: p.jumpAltitude,
      x: p.x,
      y: p.y,
      z: p.z
    });
  },

  handlePlayerSlide(socketId, payload = {}) {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND) return;
    // El slide lo decide SOLO la simulación compartida (botón SLIDE en los pasos de player_input), que además
    // emite PLAYER_SLID. Este aviso llega antes que el lote de pasos: si forzaba isSliding aquí, el servidor
    // deslizaba con la dirección/velocidad del slide anterior y el cliente era devuelto a ese punto en cada
    // snapshot. Se acepta por compatibilidad pero no toca el estado.
    void payload;
  },

  getParticipantHeight(p) {
    if (p.state === PLAYER_STATE.VEHICLE) return SEATED_HEIGHT;
    if (p.isProne || p.isDiving) return PLAYER_PRONE_HEIGHT; // hitbox baja: tumbado se cubre tras muros bajos y en el pasto
    if (p.isSliding) return PLAYER_SLIDE_HEIGHT;
    if (p.isCrouching) return PLAYER_CROUCH_HEIGHT;
    return PLAYER_HEIGHT;
  },

  getParticipantEyeHeight(p) {
    if (p.state === PLAYER_STATE.VEHICLE) return SEATED_EYE_HEIGHT;
    if (p.isProne || p.isDiving) return PLAYER_PRONE_EYE_HEIGHT;
    if (p.isSliding) return PLAYER_SLIDE_EYE_HEIGHT;
    if (p.isCrouching) return PLAYER_CROUCH_EYE_HEIGHT;
    return PLAYER_EYE_HEIGHT;
  },

  /**
   * Entrada del jugador: orientación + lote de pasos de simulación (stepPlayer idéntico en cliente y servidor).
   *
   * Los pasos NO se simulan al llegar: se encolan y el tick los consume a ritmo fijo (runQueuedInputSteps).
   * Antes cada mensaje avanzaba al jugador de golpe (0, 3 o 6 pasos según cómo llegaran los paquetes por Wi-Fi),
   * y como los snapshots salen a 20 Hz, los demás lo veían avanzar a tirones y "teletransportarse". Además la
   * cola limita la velocidad: el servidor nunca simula más tiempo del que ha pasado (sin speedhack enviando
   * más pasos por mensaje). La antigua ruta de posiciones (x/y/z del cliente) se elimina: el cliente actual no
   * la usa y permitía teletransportarse o atravesar paredes declarando isVaulting.
   */
  /**
   * Gesto (baile): de pie en el suelo y vivo; null lo corta. Se guarda como "id#n" para que repetir el mismo gesto
   * cambie el campo y los demás lo reinicien. `seq`: último paso de entrada del cliente al pedirlo (shared/emotes.js):
   * hasta simularlo, la petición espera (updateEmote) y entonces se decide una vez con el estado que tenía el cliente.
   */
  handleEmote(socketId, id, seq) {
    const p = this.players.get(socketId);
    if (!p) return;
    if (id === null) {
      this.stopEmote(p);
      return;
    }
    const emote = getEmote(id);
    if (!emote || p.isBot) return;
    // En la sala de espera se baila junto a los demás (lo ven todos en la vitrina del lobby); también quien ya salió de
    // la partida en curso y espera en la sala
    const inLobby = this.emotesAsLobby(p);
    const now = Date.now();
    if (!inLobby) {
      if (this.phase !== GAME_PHASE.PLAYING) return;
      // En partida, la misma regla que el cliente (shared/emotes.js emoteBlocker): ni curándose, ni reanimando, ni
      // recargando, ni con el arma emplazada... (la curación no se corta por empezar un baile). El cliente lo comprobó
      // con su estado, que va por delante: se decide cuando el servidor haya simulado hasta su paso `seq`
      if (Number.isFinite(seq) && seq > (p.lastProcessedSeq || 0)) {
        p.emotePending = { id: emote.id, seq, until: now + EMOTE_PENDING_MAX_MS };
        return;
      }
      if (this.emoteBlockerOf(p, now)) {
        // Ya simulado: se decide ahora (rechazado). Clientes sin `seq`: se espera EMOTE_START_GRACE_MS, como antes
        p.emotePending = Number.isFinite(seq) ? null : { id: emote.id, seq: null, until: now + EMOTE_START_GRACE_MS };
        return;
      }
      // Ya simulado pero aún frenando (soltó W corriendo): espera a que pare (updateEmote), no empieza para cortarse
      if (Number.isFinite(seq) && Math.hypot(p.vx || 0, p.vz || 0) > EMOTE_CANCEL_SPEED) {
        p.emotePending = { id: emote.id, seq, until: now + EMOTE_PENDING_MAX_MS };
        return;
      }
    }
    this.beginEmote(p, emote, now);
    if (inLobby) this.broadcastLobbyState();
  },

  /** Empieza el gesto `emote` (definición de shared/emotes.js) en el servidor. */
  beginEmote(p, emote, now) {
    p.emotePending = null;
    p.emoteSeq = ((p.emoteSeq || 0) + 1) % 1000;
    p.emote = `${emote.id}#${p.emoteSeq}`;
    // En partida un baile en bucle sigue hasta moverse; en la sala no hay cómo moverse: dura unas vueltas
    const inLobby = this.emotesAsLobby(p);
    p.emoteUntil = emote.loop && !inLobby ? Infinity : now + emote.seconds * 1000 * (emote.loop ? LOBBY_LOOP_EMOTE_CYCLES : 1);
  },

  /**
   * Sus gestos son de la sala (vitrina del lobby, sin reglas de partida): en la sala de espera, o eliminado y fuera de la
   * partida en curso (handleForfeit). Antes, desde la sala con la partida de los demás en marcha, el gesto se trataba
   * como de partida y se descartaba (muerto): parecía que no hacía nada.
   */
  emotesAsLobby(p) {
    return this.phase === GAME_PHASE.LOBBY || (this.phase === GAME_PHASE.PLAYING && Boolean(p.leftMatch) && !p.alive);
  },

  /**
   * Gestos de la sala (cada tick, también con una partida en curso para quien ya salió): terminan a su hora. Antes solo
   * los cortaba el tick de la partida, así que en la sala el servidor los guardaba para siempre y la vitrina los volvía a
   * empezar cada vez que se rehacía.
   */
  expireLobbyEmotes(now) {
    for (const p of this.players.values()) {
      if (p.emote && now >= p.emoteUntil && this.emotesAsLobby(p)) this.stopEmote(p);
    }
  },

  /** Corta el gesto en curso (moverse, disparar, recibir daño, morir, dejar el suelo) y el que estaba en espera. */
  stopEmote(p) {
    const had = Boolean(p.emote);
    p.emote = '';
    p.emoteUntil = 0;
    p.emotePending = null;
    if (had && this.emotesAsLobby(p)) this.broadcastLobbyState();
  },

  /**
   * Cada tick (tras simular los pasos de entrada): el gesto en espera se decide en cuanto el servidor ha simulado el paso
   * con que se pidió (una vez: empieza o se descarta; si aún frena de moverse, espera a que pare) y se descarta al pasar
   * su tope de seguridad; el gesto en curso termina solo (los que no se repiten) o se corta si el jugador ya no puede
   * hacerlo. El cliente ve la decisión en el snapshot (emoteServerVerdict, con lastSeq).
   */
  updateEmote(p, now) {
    const moving = Math.hypot(p.vx || 0, p.vz || 0) > EMOTE_CANCEL_SPEED;
    const pending = p.emotePending;
    if (pending) {
      if (now > pending.until) p.emotePending = null;
      else if (pending.seq === null) {
        // Cliente anterior (sin seq): espera corta a que deje de impedirlo algo
        if (moving) p.emotePending = null;
        else if (!this.emoteBlockerOf(p, now)) this.beginEmote(p, getEmote(pending.id), now);
      } else if ((p.lastProcessedSeq || 0) >= pending.seq && !moving) {
        if (this.emoteBlockerOf(p, now)) p.emotePending = null;
        else this.beginEmote(p, getEmote(pending.id), now);
      }
    }
    if (!p.emote) return;
    if (now >= p.emoteUntil || moving || this.emoteBlockerOf(p, now)) this.stopEmote(p);
  },

  /** Motivo por el que `p` no puede bailar ahora (shared/emotes.js emoteBlocker) o null. */
  emoteBlockerOf(p, now = Date.now()) {
    return emoteBlocker({
      alive: p.alive,
      ground: p.state === PLAYER_STATE.GROUND,
      swimming: p.isSwimming,
      sliding: p.isSliding,
      crouching: p.isCrouching,
      prone: p.isProne,
      healing: p.healingUntil > now,
      reloading: p.reloadingUntil > now,
      reviving: Boolean(p.reviving),
      deployed: p.moveMode === MOVE_MODE.DEPLOYED,
      drone: Boolean(p.droneControl)
    });
  },

  handlePlayerInput(socketId, data) {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.isBot) return;
    p.silentTicks = 0;

    if (typeof data.yaw === 'number' && Number.isFinite(data.yaw)) p.yaw = data.yaw;
    if (typeof data.pitch === 'number' && Number.isFinite(data.pitch)) {
      p.pitch = Math.max(-1.45, Math.min(1.45, data.pitch));
    }
    if (p.state === PLAYER_STATE.PLANE) return;
    if (!Array.isArray(data.steps) || data.steps.length === 0) return;

    const queue = p.inputQueue || (p.inputQueue = []);
    let lastSeq = queue.length > 0 ? queue[queue.length - 1].seq : p.lastProcessedSeq || 0;
    for (let i = 0; i < data.steps.length; i++) {
      const cmd = data.steps[i];
      if (cmd.seq <= lastSeq) continue; // repetido o fuera de orden
      lastSeq = cmd.seq;
      queue.push(cmd);
    }
    // Cola acotada (~0,5 s): si se llena es un cliente que envía de más; se descarta lo más viejo y la
    // reconciliación del cliente lo devuelve a la posición autoritativa
    if (queue.length > INPUT_QUEUE_MAX) queue.splice(0, queue.length - INPUT_QUEUE_MAX);
  },

  /**
   * Consume la cola de pasos del jugador a ritmo de tiempo real: STEPS_PER_TICK por tick (50 ms = 3 pasos de
   * 1/60 s) más un pequeño crédito para absorber el jitter. Si la cola crece (reloj del cliente algo más rápido
   * o ráfaga tras un corte de Wi-Fi) se drena 1 paso extra por tick hasta volver al margen normal.
   * @param {any} p jugador humano
   */
  runQueuedInputSteps(p) {
    const queue = p.inputQueue;
    if (p.away) {
      this.runAwaySteps(p);
      return;
    }
    if (!queue || queue.length === 0) {
      if (p.silentTicks !== null) p.silentTicks++;
      if (this.isUnattended(p) && this.needsNeutralSteps(p)) {
        this.runSilentSteps(p);
        return;
      }
      // Sin pasos: el crédito se guarda (máx. 2 ticks) para el siguiente paquete que llegue tarde
      p.stepCredit = tickCredit(p);
      return;
    }
    if (!p.alive || p.state === PLAYER_STATE.PLANE) {
      queue.length = 0;
      return;
    }
    if (p.resyncTicks > 0) {
      p.resyncTicks--;
      p.stepBank = 0;
      if (queue.length > RESYNC_QUEUE) queue.splice(0, queue.length - RESYNC_QUEUE);
    }
    let credit = tickCredit(p);
    if (queue.length > INPUT_QUEUE_CATCHUP) {
      credit += 1;
      // Ráfaga tras un atasco: se gasta el tiempo guardado (nunca más del que se dejó de usar)
      const extra = Math.min(BURST_EXTRA_PER_TICK, Math.floor(p.stepBank || 0), queue.length - Math.floor(credit));
      if (extra > 0) {
        credit += extra;
        p.stepBank -= extra;
      }
    }
    const n = Math.min(queue.length, Math.floor(credit));
    p.stepCredit = credit - n;

    const now = Date.now();
    let i = 0;
    for (; i < n; i++) {
      const cmd = queue[i];
      if (!p.alive || p.state === PLAYER_STATE.PLANE) break;
      p.lastProcessedSeq = cmd.seq;
      this.runPlayerStep(p, cmd, now);
    }
    queue.splice(0, i);
  },

  /**
   * ¿Nadie lo maneja? Perdió la red (se le espera) o calla desde hace SILENT_TICKS. silentTicks es null hasta el primer mensaje
   * de la partida: quien aún la está cargando no calla.
   */
  isUnattended(p) {
    return Boolean(p.away) || p.silentTicks >= SILENT_TICKS;
  },

  /** Callado: solo a quien conduce o está en el aire (y hasta quedar quieto al caer). De pie, se espera como siempre. */
  needsNeutralSteps(p) {
    if (p.state === PLAYER_STATE.VEHICLE) return p.seat === 0;
    if (p.state === PLAYER_STATE.SKYDIVING || p.state === PLAYER_STATE.PARACHUTING) return true;
    if (p.state !== PLAYER_STATE.GROUND) return false;
    return !p.onGround || (p.resyncTicks > 0 && (p.moveMode === MOVE_MODE.FALL || Math.hypot(p.vx, p.vz) > 0.1));
  },

  /** Un tick de un callado: pasos neutros (al vehículo lo lleva updateVehicles). Ese tiempo ya no se le debe. */
  runSilentSteps(p) {
    p.resyncTicks = RESYNC_TICKS;
    p.stepCredit = 0;
    p.stepBank = 0;
    const held = HELD_FIELDS.map((k) => p[k]);
    this.runAwaySteps(p);
    HELD_FIELDS.forEach((k, i) => { p[k] = held[i]; });
  },

  /** Empieza a contar el silencio: `null`, desde su primer mensaje; 0, desde ahora. */
  resetSilence(p, ticks = null) {
    p.silentTicks = ticks;
    p.resyncTicks = 0;
  },

  /**
   * Un tick de quien perdió la red y aún puede volver: pasos neutros para que caiga (con su paracaídas), frene o flote en vez
   * de quedarse congelado. No cuentan como pasos suyos (lastProcessedSeq). Sentado no hace falta: el vehículo lo lleva
   * updateVehicles.
   */
  runAwaySteps(p) {
    const now = Date.now();
    for (let i = 0; i < STEPS_PER_TICK; i++) {
      if (!p.alive || p.state === PLAYER_STATE.PLANE || p.state === PLAYER_STATE.VEHICLE) return;
      this.runPlayerStep(p, AWAY_STEP, now);
    }
  },

  /** Un paso de simulación del jugador y lo que provoca en la sala (avisos, daño de caída, choque del vehículo...). */
  runPlayerStep(p, cmd, now) {
    p.isHealing = p.healingUntil > now;

    _serverStepOptions.reloading = p.reloadingUntil > now;
    // En un vehículo: el conductor lo mueve con estos pasos (server/room/vehicles.js)
    _serverStepOptions.vehicle = p.state === PLAYER_STATE.VEHICLE ? this.vehicleOf(p) : undefined;
    const ev = stepPlayer(p, cmd, SIM_DT, this.map, _serverStepOptions);
    // Conduciendo: el choque contra una pared o un árbol daña el vehículo (server/room/vehicles.js)
    if (_serverStepOptions.vehicle && p.seat === 0) this.onVehicleStepEvents(_serverStepOptions.vehicle, ev.vehicle);
    p.animWalk = p.walkPhase || 0;
    p.adsHeld = Boolean(cmd.buttons & PLAYER_INPUT_BUTTONS.ADS); // apuntando: los demás lo ven (gameRoom.serializePlayers)
    p.fallPeakY = p.airPeakY ?? p.y;

    if (ev.cancelHeal && p.healingUntil > 0) {
      this.cancelHealForPlayer(p);
    }
    if (ev.slideStarted) {
      this.io.emit(S2C.PLAYER_SLID, { playerId: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw });
    }
    if (ev.parachuteOpened) {
      this.io.emit(S2C.PLAYER_JUMPED, { playerId: p.id, state: PLAYER_STATE.PARACHUTING });
    }
    if (ev.vaultBreakWindowId) {
      this.handleBreakWindow(p.id, ev.vaultBreakWindowId);
    }
    if (ev.landed && !ev.fromParachute && ev.fallDistance > 0 && !ev.landedInDeepWater) {
      const fallDmg =
        ev.waterDepth > SWIM_CONFIG.swimDepth
          ? 0
          : computeFallDamage(ev.waterDepth > 0.45 ? ev.fallDistance * 0.5 : ev.fallDistance);
      if (fallDmg > 0) this.damagePlayer(p, fallDmg, null, 'fall', false);
    }
  },

  handleSwitchWeapon(socketId, weaponId) {
    const p = this.players.get(socketId);
    if (!p || !p.alive) return;
    if (p.weapons[weaponId] && p.weapons[weaponId].unlocked) {
      if (p.equipped !== weaponId) p.equippedAt = Date.now(); // el detonador exige el C4 en mano un momento
      p.equipped = weaponId;
      p.reloadingUntil = 0;
      p.reloadWeapon = null;
    }
  },

  handleReload(socketId) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND) return;
    this.startReloadForPlayer(p);
  },

  startReloadForPlayer(p) {
    const wSpec = WEAPONS[p.equipped];
    const wState = p.weapons[p.equipped];
    if (!wSpec || !wState || wSpec.magSize === 0) return false;
    if (p.reloadingUntil > Date.now()) return false;
    const reserve = wSpec.ownReserve ? wState.reserve || 0 : p.reserveAmmo;
    if (wState.mag >= wSpec.magSize || reserve <= 0) return false;

    // Táctica o en vacío, revólver o cartucho a cartucho (shared/reloadPlan.js): cuánto dura y cuándo entra la munición
    const now = Date.now();
    const plan = planReload(p.equipped, wState.mag, Math.min(wSpec.magSize - wState.mag, reserve));
    if (p.emote || p.emotePending) this.stopEmote(p); // recargar corta el baile (como disparar; y el pedido)
    p.reloadingUntil = now + plan.durationMs;
    p.reloadWeapon = p.equipped;
    p.reloadKind = plan.kind;
    p.reloadInserts = plan.inserts.map((ins) => ({ t: now + ins.at * plan.durationMs, rounds: ins.rounds }));
    return true;
  },

  /**
   * Avanza la recarga de `p`: mete la munición cuyo momento ya pasó (avisa al jugador del nuevo cargador) y, al
   * terminar, la da por acabada. Si la recarga se corta (cambio de arma, curarse, disparar la escopeta), lo que ya
   * entró se queda.
   */
  advanceReload(p, now = Date.now()) {
    if (!(p.reloadingUntil > 0)) return;
    const wSpec = WEAPONS[p.reloadWeapon];
    const wState = p.weapons[p.reloadWeapon];
    const done = now >= p.reloadingUntil;
    let added = false;
    const inserts = p.reloadInserts || [{ t: p.reloadingUntil, rounds: wSpec ? wSpec.magSize : 0 }];
    while (inserts.length && (done || inserts[0].t <= now)) {
      const ins = inserts.shift();
      if (!wSpec || !wState) continue;
      const room = wSpec.magSize - wState.mag;
      if (wSpec.ownReserve) {
        // Lanzacohetes y morteros: su munición propia, no la reserva común
        const take = Math.min(room, ins.rounds, wState.reserve || 0);
        wState.mag += take;
        wState.reserve -= take;
        added ||= take > 0;
      } else {
        const take = Math.min(room, ins.rounds, p.reserveAmmo);
        wState.mag += take;
        p.reserveAmmo -= take;
        added ||= take > 0;
      }
    }
    p.reloadInserts = inserts;
    // Práctica: la munición no se acaba
    if (added && this.practice && !p.isBot) {
      p.reserveAmmo = PRACTICE_RESERVE_AMMO;
      if (wState && wSpec?.ownReserve) wState.reserve = PRACTICE_OWN_RESERVE;
    }
    if (done) {
      p.reloadingUntil = 0;
      p.reloadWeapon = null;
      p.reloadKind = null;
      p.reloadInserts = null;
    }
    if (!p.isBot && (done || added)) {
      this.io.to(p.id).emit(done ? S2C.RELOAD_COMPLETE : S2C.AMMO_UPDATE, {
        weapon: p.equipped,
        weapons: p.weapons,
        reserveAmmo: p.reserveAmmo
      });
    }
  },

  /** La escopeta deja de cargar cartuchos para disparar (si ya tiene alguno dentro). */
  interruptShellReload(p, weaponId, now = Date.now()) {
    this.advanceReload(p, now);
    if (!(p.reloadingUntil > now) || p.reloadKind !== 'shells' || p.reloadWeapon !== weaponId) return false;
    if (!(p.weapons[weaponId]?.mag > 0)) return false;
    p.reloadingUntil = 0;
    p.reloadWeapon = null;
    p.reloadKind = null;
    p.reloadInserts = null;
    return true;
  },

  /**
   * Resultado de la curación que acaba (campo frío healEnd del snapshot: "done#n" curó, "cancel#n" se cortó sin gastar
   * el objeto; n cambia en cada una). Los demás lo usan para la venda de su avatar (client healTimeline.remoteHealDone):
   * deducirlo de la vida y las curas fallaba si el objeto bajaba por otra causa o isHealing caía antes que el cambio.
   * @param {any} p
   * @param {'done' | 'cancel'} result
   */
  noteHealEnd(p, result) {
    p.healEndSeq = ((p.healEndSeq || 0) + 1) % 1000;
    p.healEnd = `${result}#${p.healEndSeq}`;
  },

  cancelHealForPlayer(p) {
    if (!p || p.healingUntil <= 0) return;
    p.healingUntil = 0;
    p.healingItem = null;
    this.noteHealEnd(p, 'cancel');
    if (!p.isBot) {
      this.io.to(p.id).emit(S2C.HEAL_CANCELLED, { playerId: p.id });
    }
  },

  handleCancelHeal(socketId) {
    const p = this.players.get(socketId);
    if (p) this.cancelHealForPlayer(p);
  },

  handleHeal(socketId, preferredItem = 'medkit') {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND || p.hp >= p.maxHp) return;
    if (p.isSwimming) return; // no se puede vendar nadando
    const now = Date.now();
    if (p.healingUntil > now) return;

    let chosen = null;
    if (preferredItem === 'bandage') {
      if (p.bandages > 0) chosen = 'bandage';
      else if (p.medkits > 0) chosen = 'medkit';
    } else {
      if (p.medkits > 0) chosen = 'medkit';
      else if (p.bandages > 0) chosen = 'bandage';
    }
    if (!chosen) return;

    if (p.emote || p.emotePending) this.stopEmote(p); // curarse corta el baile (como disparar; y el pedido)
    p.isSliding = false;
    p.reloadingUntil = 0;
    p.reloadWeapon = null;
    p.healingItem = chosen;
    p.healingUntil = now + healDurationMs(chosen);

    this.io.to(socketId).emit(S2C.HEAL_STARTED, {
      playerId: p.id,
      itemType: chosen,
      durationMs: healDurationMs(chosen)
    });
  }
};
