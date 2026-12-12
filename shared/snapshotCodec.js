// shared/snapshotCodec.js
// Códec compacto del mensaje world_tick (servidor 20 Hz -> clientes) para cumplir el presupuesto de red LAN
// (< 30 KB/s por cliente con 2 humanos + bots). Antes cada tick enviaba objetos JSON completos (~8 KB/tick):
//   - jugadores: ~660 B cada uno, repitiendo nombre, color, inventario y armas desbloqueadas en cada tick;
//   - fauna: todo el mapa (~5 KB/tick) aunque nadie estuviera cerca.
// Ahora:
//   - jugadores: campos "calientes" como array posicional en cada tick (booleanos como 0/1) y campos "fríos"
//     solo cuando cambian, más un fotograma clave cada KEYFRAME_TICKS;
//   - fauna: a WILDLIFE_EVERY_TICKS y solo la que está cerca de algún humano (interés);
//   - avión y tormenta: la parte que cambia en cada tick y el resto en fotogramas clave.
// El decodificador del cliente reconstruye EXACTAMENTE los mismos objetos de antes ({ t, players, wildlife,
// plane, storm, aliveCount }), así que el resto del cliente no cambia.
// Las listas calientes de jugadores y fauna viajan en binario (snapshotBinary.js), sin convertir números a texto
// en cada tick. Los ids de jugador van en una tabla (`pid`) que solo se reenvía al cambiar o en el fotograma
// clave, y cada jugador manda solo los campos que cambiaron (máscara de bits; filas completas en el fotograma
// clave). `n` numera los ticks: si el cliente ve un salto (reconexión), espera al fotograma clave.
// @ts-check

import {
  PLAYER_HOT_COLUMNS,
  WILDLIFE_COLUMNS,
  VEHICLE_COLUMNS,
  StringTable,
  packRows,
  unpackRows,
  packDeltaRows,
  unpackDeltaRows,
  escapeMap,
  columnsFor
} from './snapshotBinary.js';

/** Fotograma clave: reenvía todo lo frío cada segundo (clientes recién llegados, paquetes perdidos). */
export const KEYFRAME_TICKS = 20;
/** Fauna a 5 Hz (el cliente la interpola con su propio reloj de snapshots, que adapta el retardo). */
export const WILDLIFE_EVERY_TICKS = 4;
/** Tormenta a 4 Hz (cambia despacio). */
export const STORM_EVERY_TICKS = 5;
/** Radio horizontal (m) de interés de la fauna alrededor de cada humano. */
export const WILDLIFE_INTEREST_RADIUS = 140;

/** Campos que cambian casi en cada tick. */
export const PLAYER_HOT_FIELDS = Object.freeze([
  'x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch', 'state', 'moveMode', 'alive', 'hp', 'onGround', 'animWalk',
  'isSliding', 'isCrouching', 'isSwimming', 'equipped', 'mag', 'lastSeq', 'cabinProgress', 'reloading',
  'isHealing', 'breath', 'kills', 'ads'
]);
/** Campos que cambian rara vez (se envían al cambiar o en fotograma clave). */
export const PLAYER_COLD_FIELDS = Object.freeze([
  'name', 'isBot', 'colorIdx', 'seatIndex', 'maxHp', 'jumpAltitude', 'reserveAmmo', 'medkits', 'bandages',
  'healingItem', 'unlockedWeapons', 'weaponSkins', 'throwables', 'character', 'team', 'parachute', 'reviving',
  'vehicleId', 'seat', 'armor', 'shield', 'emote', 'drone', 'healEnd'
]);
const PLAYER_BOOL_FIELDS = new Set([
  'alive', 'onGround', 'isSliding', 'isCrouching', 'isSwimming', 'reloading', 'isHealing', 'isBot', 'drone', 'ads'
]);

/**
 * Vehículos (server/room/vehicles.js). occupants: ids por asiento unidos con ',' ('' = vacío);
 * flags: bit0 motor, bit1 volcado, bit2 destruido, bit3 en el suelo; rotor: régimen del rotor del helicóptero en
 * un byte (0..250); tyaw/tpitch: hacia dónde apunta la torreta (shared/vehicleWeapons.js, primer puesto); tammo y
 * tammo2: la munición de sus dos armas; treload y treload2: lo que les falta de recarga (vehicleWeapons.reloadByte).
 */
export const VEHICLE_FIELDS = Object.freeze([
  'id', 'type', 'x', 'y', 'z', 'heading', 'pitch', 'roll', 'vx', 'vy', 'vz', 'speed', 'steer', 'hp', 'occupants', 'flags', 'rotor',
  'tyaw', 'tpitch', 'tammo', 'tammo2', 'treload', 'treload2'
]);
/** Radio de interés de los vehículos alrededor de cada humano (m). */
export const VEHICLE_INTEREST_RADIUS = 180;

export const WILDLIFE_FIELDS = Object.freeze([
  'id', 'species', 'x', 'y', 'z', 'yaw', 'hp', 'maxHp', 'aiState', 'pose', 'animPhase'
]);

/** Parte del avión que cambia en cada tick. */
export const PLANE_HOT_FIELDS = Object.freeze(['x', 'y', 'z', 'elapsed', 'active']);

const PLAYER_COLUMNS = columnsFor(PLAYER_HOT_FIELDS, PLAYER_HOT_COLUMNS);
const WILDLIFE_COLUMN_LIST = columnsFor(WILDLIFE_FIELDS, WILDLIFE_COLUMNS);
const VEHICLE_COLUMN_LIST = columnsFor(VEHICLE_FIELDS, VEHICLE_COLUMNS);

/** ¿El vehículo cambia de un tick a otro? (en marcha, en el aire, ocupado o recargando: los misiles nuevos se ven llegar) */
function vehicleIsLive(v) {
  return v.occupants !== '' || Math.abs(v.speed) > 0.01 || Math.abs(v.vx) + Math.abs(v.vz) + Math.abs(v.vy) > 0.01 || !(v.flags & 8) || v.rotor > 0 ||
    v.treload > 0 || v.treload2 > 0;
}

function packFields(obj, fields) {
  const out = new Array(fields.length);
  for (let i = 0; i < fields.length; i++) {
    const k = fields[i];
    const v = obj[k];
    out[i] = PLAYER_BOOL_FIELDS.has(k) ? (v ? 1 : 0) : v === undefined ? null : v;
  }
  return out;
}

function unpackFields(arr, fields, into) {
  for (let i = 0; i < fields.length; i++) {
    const k = fields[i];
    into[k] = PLAYER_BOOL_FIELDS.has(k) ? arr[i] === 1 : arr[i];
  }
  return into;
}

/** Codificador del servidor (uno por sala): recuerda lo último enviado para mandar solo cambios. */
export class WorldTickEncoder {
  /** @param {{ binary?: boolean }} [options] binary=false: todo en JSON (como antes) */
  constructor({ binary = true } = {}) {
    this.binary = binary;
    /** firma de la última tabla de ids enviada */
    this.pidSig = null;
    /** @type {Map<string, number>} */
    this.pidIndex = new Map();
    /** @type {Map<string, any[]>} última fila caliente enviada por jugador (base del envío diferencial) */
    this.lastRows = new Map();
    this.tickCount = 0;
    /** @type {Map<string, string>} firma JSON de los campos fríos enviados por jugador */
    this.coldSig = new Map();
    this.planeRef = null;
    this.planeActive = null;
    this.placedSig = null;
  }

  /** Fuerza fotograma clave en el próximo tick (nueva ronda, alguien se une). */
  reset() {
    this.pidSig = null;
    this.pidIndex = new Map();
    this.lastRows.clear();
    this.tickCount = 0;
    this.coldSig.clear();
    this.planeRef = null;
    this.planeActive = null;
  }

  /**
   * @param {{ t: number, players: Record<string, any>, wildlife: any[] | null, plane: any, storm: any,
   *           aliveCount: number, interest?: Array<{ x: number, z: number }>, projectiles?: any[], vehicles?: any[] | null,
   *           placed?: any[] }} full
   * @returns {Record<string, any>} mensaje compacto para el cable
   */
  encode(full) {
    const keyframe = this.tickCount % KEYFRAME_TICKS === 0;
    const msg = /** @type {Record<string, any>} */ ({ t: full.t, a: full.aliveCount });

    const hot = {};
    let cold = null;
    for (const id in full.players) {
      const p = full.players[id];
      hot[id] = packFields(p, PLAYER_HOT_FIELDS);
      const c = packFields(p, PLAYER_COLD_FIELDS);
      const sig = JSON.stringify(c);
      if (keyframe || this.coldSig.get(id) !== sig) {
        this.coldSig.set(id, sig);
        (cold ??= {})[id] = c;
      }
    }
    msg.p = hot;
    if (cold) msg.pc = cold;

    if (full.wildlife && (keyframe || this.tickCount % WILDLIFE_EVERY_TICKS === 0)) {
      const r2 = WILDLIFE_INTEREST_RADIUS * WILDLIFE_INTEREST_RADIUS;
      const interest = full.interest || [];
      const w = [];
      for (const a of full.wildlife) {
        let near = interest.length === 0;
        for (let i = 0; i < interest.length && !near; i++) {
          const dx = a.x - interest[i].x;
          const dz = a.z - interest[i].z;
          near = dx * dx + dz * dz <= r2;
        }
        if (near) w.push(packFields(a, WILDLIFE_FIELDS));
      }
      msg.w = w;
    }

    const plane = full.plane;
    if (!plane) {
      msg.pl = null;
      this.planeRef = null;
    } else if (!plane.active && !keyframe && this.planeActive === false && this.planeRef === plane) {
      // Avión ya inactivo y el cliente lo sabe: no se repite en cada tick (el decodificador lo conserva)
    } else {
      msg.pl = packFields(plane, PLANE_HOT_FIELDS);
      msg.pl[4] = plane.active ? 1 : 0;
      if (keyframe || this.planeRef !== plane || this.planeActive !== Boolean(plane.active)) {
        msg.plc = plane;
        this.planeRef = plane;
        this.planeActive = Boolean(plane.active);
      }
    }

    // Vehículos cercanos a algún humano (o con ocupante): en marcha u ocupados en cada tick, los parados en el
    // fotograma clave (el cliente conserva su último estado)
    if (full.vehicles && full.vehicles.length > 0) {
      const r2 = VEHICLE_INTEREST_RADIUS * VEHICLE_INTEREST_RADIUS;
      const interest = full.interest || [];
      const v = [];
      for (const veh of full.vehicles) {
        if (!keyframe && !vehicleIsLive(veh)) continue;
        let near = interest.length === 0 || veh.occupants !== '';
        for (let i = 0; i < interest.length && !near; i++) {
          const dx = veh.x - interest[i].x;
          const dz = veh.z - interest[i].z;
          near = dx * dx + dz * dz <= r2;
        }
        if (near) v.push(packFields(veh, VEHICLE_FIELDS));
      }
      if (v.length > 0) msg.v = v;
    }

    if (full.storm && (keyframe || this.tickCount % STORM_EVERY_TICKS === 0)) msg.s = full.storm;
    // Proyectiles en vuelo: [id, tipo, x, y, z] (pocos y cortos; solo si hay alguno)
    if (full.projectiles && full.projectiles.length > 0) msg.x = full.projectiles;
    // Explosivos colocados (Claymore, C4: shared/placedExplosives.packPlaced): casi siempre quietos, así que solo al
    // cambiar algo (también vacía) y en el fotograma clave (quien llega a mitad de partida los recibe en él)
    if (full.placed) {
      const sig = full.placed.length === 0 ? '' : JSON.stringify(full.placed);
      if (keyframe || sig !== this.placedSig) {
        msg.xp = full.placed;
        this.placedSig = sig;
      }
    }

    if (this.binary) this.packBinary(msg, keyframe);

    this.tickCount++;
    return msg;
  }

  /** Pasa msg.p (y msg.w) a binario: msg.pb / msg.wb + tabla de cadenas msg.st (+ escapes msg.bx). */
  packBinary(msg, keyframe) {
    const ids = Object.keys(msg.p);
    const sig = ids.join('\n');
    if (keyframe || sig !== this.pidSig) {
      msg.pid = ids;
      this.pidSig = sig;
      this.pidIndex = new Map(ids.map((id, i) => [id, i]));
    }
    const strings = new StringTable();
    /** @type {Array<[number, number, number, any]>} */
    const escapes = [];
    const rows = ids.map((id) => msg.p[id]);
    const prev = ids.map((id) => (keyframe ? null : this.lastRows.get(id) ?? null));
    msg.pb = packDeltaRows(rows, prev, ids.map((id) => /** @type {number} */ (this.pidIndex.get(id))), PLAYER_COLUMNS, strings, escapes, 0);
    if (keyframe) this.lastRows.clear();
    ids.forEach((id, i) => this.lastRows.set(id, rows[i]));
    delete msg.p;
    msg.n = this.tickCount;
    if (msg.w) {
      msg.wb = packRows(msg.w, WILDLIFE_COLUMN_LIST, strings, escapes, 1);
      delete msg.w;
    }
    if (msg.v) {
      msg.vb = packRows(msg.v, VEHICLE_COLUMN_LIST, strings, escapes, 2);
      delete msg.v;
    }
    msg.st = strings.list;
    if (escapes.length > 0) msg.bx = escapes;
  }
}

/** Decodificador del cliente: reconstruye el snapshot completo con la caché de lo frío. */
export class WorldTickDecoder {
  constructor() {
    /** @type {string[] | null} tabla de ids de jugador de la parte binaria */
    this.pid = null;
    /** @type {Map<string, any[]>} última fila caliente por jugador (base del envío diferencial) */
    this.lastRows = new Map();
    /** número del último tick binario decodificado */
    this.lastN = -1;
    /** @type {Map<string, Record<string, any>>} */
    this.cold = new Map();
    this.planeCold = null;
    this.lastPlane = null;
    this.storm = null;
    /** @type {any[] | null} última lista de colocados (null = aún sin recibir) */
    this.placed = null;
  }

  /** Siembra la caché con la lista completa de jugadores de game_started / joined_midgame. */
  seedPlayers(players) {
    if (!players) return;
    for (const id in players) {
      const p = players[id];
      const c = {};
      for (const k of PLAYER_COLD_FIELDS) c[k] = p[k];
      this.cold.set(id, c);
    }
  }

  seedWorld({ plane, storm } = /** @type {any} */ ({})) {
    if (plane !== undefined) this.planeCold = plane;
    if (storm !== undefined) this.storm = storm;
  }

  /**
   * @param {Record<string, any>} msg
   * @returns {{ t: number, players: Record<string, any>, wildlife?: any[], plane: any, storm: any, aliveCount: number,
   *   placed?: any[] | null }}
   */
  decode(msg) {
    if (msg.pb || msg.wb || msg.vb) msg = this.unpackBinary(msg);
    if (msg.pc) {
      for (const id in msg.pc) {
        this.cold.set(id, unpackFields(msg.pc[id], PLAYER_COLD_FIELDS, {}));
      }
    }
    const players = {};
    for (const id in msg.p) {
      const c = this.cold.get(id);
      if (!c) continue; // aún sin datos fríos (llega como mucho en el próximo fotograma clave)
      const p = Object.assign({ id }, c);
      players[id] = unpackFields(msg.p[id], PLAYER_HOT_FIELDS, p);
    }

    if (msg.plc !== undefined) this.planeCold = msg.plc;
    let plane = null;
    if (msg.pl === undefined) {
      // Avión inactivo omitido por el servidor: se conserva el último estado conocido
      plane = this.lastPlane;
    } else if (msg.pl && this.planeCold) {
      // Objeto nuevo en cada tick: el cliente detecta "dato fresco del servidor" por identidad
      plane = Object.assign({}, this.planeCold);
      for (let i = 0; i < PLANE_HOT_FIELDS.length; i++) plane[PLANE_HOT_FIELDS[i]] = msg.pl[i];
      plane.active = msg.pl[4] === 1;
    }
    this.lastPlane = plane;

    if (msg.s) this.storm = msg.s;
    if (msg.xp) this.placed = msg.xp;

    const out = /** @type {any} */ ({ t: msg.t, players, plane, storm: this.storm, aliveCount: msg.a, projectiles: msg.x || [], placed: this.placed });
    // (msg.p/msg.w pueden venir de la parte binaria: mismas listas que en JSON)
    if (msg.v) {
      out.vehicles = msg.v.map((arr) => {
        const v = {};
        for (let i = 0; i < VEHICLE_FIELDS.length; i++) v[VEHICLE_FIELDS[i]] = arr[i];
        return v;
      });
    }
    if (msg.w) {
      out.wildlife = msg.w.map((arr) => {
        const a = {};
        for (let i = 0; i < WILDLIFE_FIELDS.length; i++) a[WILDLIFE_FIELDS[i]] = arr[i];
        return a;
      });
    }
    return out;
  }

  /** Reconstruye msg.p / msg.w (las mismas listas que en JSON) desde la parte binaria. */
  unpackBinary(msg) {
    const out = Object.assign({}, msg);
    if (msg.pid) this.pid = msg.pid;
    const esc = escapeMap(msg.bx);
    if (msg.pb) {
      // Un salto en la numeración (reconexión, mensaje perdido): las bases ya no sirven
      if (typeof msg.n === 'number' && msg.n !== this.lastN + 1) this.lastRows.clear();
      if (typeof msg.n === 'number') this.lastN = msg.n;
      const pid = this.pid;
      const { rows, rowIds } = unpackDeltaRows(msg.pb, PLAYER_COLUMNS, msg.st, esc, 0, (rowId) => (pid ? this.lastRows.get(pid[rowId]) : null));
      const p = {};
      for (let i = 0; i < rows.length; i++) {
        const id = pid ? pid[rowIds[i]] : undefined;
        // Sin tabla de ids o sin base todavía: llega completa en el próximo fotograma clave
        if (id === undefined || !rows[i]) continue;
        this.lastRows.set(id, /** @type {any[]} */ (rows[i]));
        p[id] = rows[i];
      }
      out.p = p;
    }
    if (msg.wb) out.w = unpackRows(msg.wb, WILDLIFE_COLUMN_LIST, msg.st, esc, 1);
    if (msg.vb) out.v = unpackRows(msg.vb, VEHICLE_COLUMN_LIST, msg.st, esc, 2);
    return out;
  }
}
