// shared/snapshotCodec.js
// Códec compacto del mensaje world_tick (servidor 20 Hz -> clientes) para cumplir el presupuesto de red LAN
// (< 30 KB/s por cliente con 2 humanos + bots). Antes cada tick enviaba objetos JSON completos (~8 KB/tick):
//   - jugadores: ~660 B cada uno, repitiendo nombre, color, inventario y armas desbloqueadas en cada tick;
//   - fauna: todo el mapa (~5 KB/tick) aunque nadie estuviera cerca.
// Ahora:
//   - jugadores: campos "calientes" como array posicional en cada tick (booleanos como 0/1) y campos "fríos"
//     solo cuando cambian (máscara de bits por campo, como los calientes), más un fotograma clave cada KEYFRAME_TICKS;
//   - fauna: a WILDLIFE_EVERY_TICKS y solo la que está cerca de algún humano (interés);
//   - avión y tormenta: la parte que cambia en cada tick y el resto en fotogramas clave.
// El decodificador del cliente reconstruye EXACTAMENTE los mismos objetos de antes ({ t, players, wildlife,
// plane, storm, aliveCount }), así que el resto del cliente no cambia.
// Las listas calientes de jugadores y fauna viajan en binario (snapshotBinary.js), sin convertir números a texto
// en cada tick. Los ids de jugador van en una tabla (`pid`) que solo se reenvía al cambiar o en el fotograma
// clave, y cada jugador manda solo los campos que cambiaron (máscara de bits; filas completas en el fotograma
// clave). `n` numera los ticks: si el cliente ve un salto (reconexión), marca `needsKeyframe` y lo pide
// (C2S.WORLD_RESYNC); el servidor se lo manda solo a él (encodeKeyframe), sin reiniciar el diferencial de los demás.
// @ts-check

import {
  PLAYER_HOT_COLUMNS,
  WILDLIFE_COLUMNS,
  VEHICLE_COLUMNS,
  DRONE_COLUMNS,
  StringTable,
  packRows,
  unpackRows,
  packDeltaRows,
  unpackDeltaRows,
  escapeMap,
  columnsFor
} from './snapshotBinary.js';

/**
 * Fotograma clave: reenvía todo cada 10 s, solo como red de seguridad. WebSocket no pierde ni desordena mensajes, y quien
 * llega o vuelve recibe el suyo al momento (encodeKeyframe). Cada segundo eran dos tercios del ancho de banda.
 */
export const KEYFRAME_TICKS = 200;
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
  'vehicleId', 'seat', 'armor', 'shield', 'emote', 'drone', 'healEnd', 'downed'
]);
/** Campos fríos que son objetos: se comparan por su JSON y, si no cambian, el cliente conserva el mismo objeto. */
const COLD_ALL = 2 ** PLAYER_COLD_FIELDS.length - 1;
/**
 * Lo que solo le importa a su dueño (no viaja a los demás): va aparte en S2C.SELF_STATE, solo al cambiar, y el
 * decodificador lo junta con su fila (WorldTickDecoder.setSelf).
 */
export const PLAYER_PRIVATE_FIELDS = Object.freeze(['reserveAmmo', 'medkits', 'bandages', 'throwables', 'attachments']);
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

/**
 * Drones en el aire (server/room/drones.js): lo que cambia en cada tick, en binario; lo demás (tipo, dueño, vida máxima y,
 * en el Halcón, munición, armas ya lanzadas y si se va) en `dc`, solo al cambiar.
 */
export const DRONE_HOT_FIELDS = Object.freeze(['id', 'x', 'y', 'z', 'yaw', 'pitch', 'hp', 'aimYaw']);
export const DRONE_COLD_FIELDS = Object.freeze(['type', 'owner', 'maxHp', 'ammo', 'fired', 'leaving']);

/** Parte del avión que cambia en cada tick. */
export const PLANE_HOT_FIELDS = Object.freeze(['x', 'y', 'z', 'elapsed', 'active']);

const PLAYER_COLUMNS = columnsFor(PLAYER_HOT_FIELDS, PLAYER_HOT_COLUMNS);
const WILDLIFE_COLUMN_LIST = columnsFor(WILDLIFE_FIELDS, WILDLIFE_COLUMNS);
const VEHICLE_COLUMN_LIST = columnsFor(VEHICLE_FIELDS, VEHICLE_COLUMNS);
const DRONE_COLUMN_LIST = columnsFor(DRONE_HOT_FIELDS, DRONE_COLUMNS);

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

/** Firma de un campo frío: el valor si es simple, su JSON si es un objeto. */
const coldSigOf = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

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
    /** @type {Map<string, any[]>} firma de cada campo frío enviado por jugador */
    this.coldSig = new Map();
    /** @type {Map<string, string>} firma de la última fila enviada de cada vehículo */
    this.vehSig = new Map();
    /** @type {Map<string, string>} firma de lo frío de cada dron en el aire */
    this.droneSig = new Map();
    this.dronesSent = false;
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
    this.vehSig.clear();
    this.droneSig.clear();
    this.planeRef = null;
    this.planeActive = null;
  }

  /**
   * El mismo tick que el último encode(), completo, para un solo cliente (recién llegado, o que perdió la cuenta): sin
   * tocar lo que el diferencial da por enviado a los demás. Incluye la fauna y los vehículos de todo el mapa.
   * @param {Parameters<WorldTickEncoder['encode']>[0]} full
   */
  encodeKeyframe(full) {
    const one = new WorldTickEncoder({ binary: this.binary });
    one.dronesSent = true; // sin drones también lo dice: el cliente pudo quedarse con alguno que ya no está
    const msg = one.encode({ ...full, interest: [] });
    if (this.binary) msg.n = this.tickCount - 1;
    return msg;
  }

  /**
   * @param {{ t: number, players: Record<string, any>, wildlife: any[] | null, plane: any, storm: any,
   *           aliveCount: number, interest?: Array<{ x: number, z: number }>, projectiles?: any[], vehicles?: any[] | null,
   *           placed?: any[], drones?: any[] | null }} full
   * @returns {Record<string, any>} mensaje compacto para el cable
   */
  encode(full) {
    const keyframe = this.tickCount % KEYFRAME_TICKS === 0;
    const msg = /** @type {Record<string, any>} */ ({ t: full.t, a: full.aliveCount });
    if (keyframe) msg.k = 1;

    const hot = {};
    let cold = null;
    for (const id in full.players) {
      const p = full.players[id];
      hot[id] = packFields(p, PLAYER_HOT_FIELDS);
      const c = packFields(p, PLAYER_COLD_FIELDS);
      // [máscara de campos, ...solo esos valores]: un cambio de munición no reenvía nombre, armas y apariencias
      const sig = keyframe ? undefined : this.coldSig.get(id);
      if (!sig) {
        this.coldSig.set(id, c.map(coldSigOf));
        (cold ??= {})[id] = [COLD_ALL, ...c];
        continue;
      }
      let mask = 0;
      /** @type {any[] | null} */
      let changed = null;
      for (let i = 0; i < c.length; i++) {
        const v = coldSigOf(c[i]);
        if (sig[i] === v) continue;
        sig[i] = v;
        mask |= 1 << i;
        (changed ??= [0]).push(c[i]);
      }
      if (changed) {
        changed[0] = mask;
        (cold ??= {})[id] = changed;
      }
    }
    // Quien se fue: si vuelve con el mismo id, se manda completo
    if (this.coldSig.size > Object.keys(full.players).length) {
      for (const id of this.coldSig.keys()) if (!full.players[id]) this.coldSig.delete(id);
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

    // Vehículos cercanos a algún humano (o con ocupante): en marcha u ocupados en cada tick; los parados solo si cambiaron
    // desde la última vez que se mandaron o si nadie los tenía cerca (el cliente conserva su último estado)
    if (full.vehicles && full.vehicles.length > 0) {
      const r2 = VEHICLE_INTEREST_RADIUS * VEHICLE_INTEREST_RADIUS;
      const interest = full.interest || [];
      const v = [];
      for (const veh of full.vehicles) {
        let near = interest.length === 0 || veh.occupants !== '';
        for (let i = 0; i < interest.length && !near; i++) {
          const dx = veh.x - interest[i].x;
          const dz = veh.z - interest[i].z;
          near = dx * dx + dz * dz <= r2;
        }
        if (!near) continue;
        const row = packFields(veh, VEHICLE_FIELDS);
        const sig = row.join();
        if (!keyframe && !vehicleIsLive(veh) && this.vehSig.get(veh.id) === sig) continue;
        this.vehSig.set(veh.id, sig);
        v.push(row);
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

    // Drones en el aire (y una vez más al quedarse sin ninguno, para que el cliente quite el último)
    if (full.drones && (full.drones.length > 0 || this.dronesSent)) {
      msg.d = full.drones.map((d) => packFields({ ...d, aimYaw: d.aimYaw ?? null }, DRONE_HOT_FIELDS));
      let dc = null;
      for (const d of full.drones) {
        const c = packFields(d, DRONE_COLD_FIELDS);
        const sig = JSON.stringify(c);
        if (!keyframe && this.droneSig.get(d.id) === sig) continue;
        this.droneSig.set(d.id, sig);
        (dc ??= {})[d.id] = c;
      }
      if (dc) msg.dc = dc;
      this.dronesSent = full.drones.length > 0;
      if (!this.dronesSent) this.droneSig.clear();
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
    if (msg.d) {
      msg.db = packRows(msg.d, DRONE_COLUMN_LIST, strings, escapes, 3);
      delete msg.d;
    }
    msg.st = strings.list;
    if (escapes.length > 0) msg.bx = escapes;
  }
}

/** Dron completo desde su fila y lo frío: los mismos campos que serializeDrones (el Atlas no lleva los del Halcón). */
function droneFrom(row, c) {
  const [id, x, y, z, yaw, pitch, hp, aimYaw] = row;
  const [type, owner, maxHp, ammo, fired, leaving] = c;
  const d = /** @type {Record<string, any>} */ ({ id, type, owner, x, y, z, yaw, pitch, hp, maxHp });
  if (aimYaw !== null && aimYaw !== undefined) Object.assign(d, { aimYaw, ammo, fired, leaving });
  return d;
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
    /** @type {Map<string, any[]>} lo frío de cada dron en el aire */
    this.droneCold = new Map();
    /** Faltó algún mensaje (reconexión) o la base de algún jugador: hay que pedir un fotograma clave (WORLD_RESYNC). */
    this.needsKeyframe = false;
    /** @type {Record<string, any> | null} lo privado del jugador de esta página (S2C.SELF_STATE) */
    this.self = null;
    /** @type {string | null} */
    this.selfId = null;
  }

  /**
   * Lo privado del propio jugador (PLAYER_PRIVATE_FIELDS): se junta con su fila en cada snapshot.
   * @param {string | null} selfId
   * @param {Record<string, any> | null} state
   */
  setSelf(selfId, state) {
    this.selfId = selfId;
    this.self = state;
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
    if (msg.pb || msg.wb || msg.vb || msg.db) msg = this.unpackBinary(msg);
    if (msg.pc) for (const id in msg.pc) this.applyCold(id, msg.pc[id]);
    const players = {};
    for (const id in msg.p) {
      const c = this.cold.get(id);
      if (!c) {
        this.needsKeyframe = true; // aún sin datos fríos
        continue;
      }
      const p = Object.assign({ id }, c);
      if (id === this.selfId && this.self) Object.assign(p, this.self);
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
    if (msg.dc) for (const id in msg.dc) this.droneCold.set(id, msg.dc[id]);
    if (msg.d) {
      out.drones = [];
      for (const row of msg.d) {
        const c = this.droneCold.get(row[0]);
        if (!c) {
          this.needsKeyframe = true;
          continue;
        }
        out.drones.push(droneFrom(row, c));
      }
      if (this.droneCold.size > msg.d.length) {
        const alive = new Set(msg.d.map((r) => r[0]));
        for (const id of this.droneCold.keys()) if (!alive.has(id)) this.droneCold.delete(id);
      }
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

  /**
   * Lo frío de un jugador: [máscara, ...valores]. Un objeto que llega igual (fotograma clave) conserva el de antes: el
   * cliente detecta por identidad que cambió la apariencia o las armas que lleva.
   * @param {string} id
   * @param {any[]} arr
   */
  applyCold(id, arr) {
    const mask = arr[0];
    const prev = this.cold.get(id);
    if (!prev && mask !== COLD_ALL) {
      this.needsKeyframe = true;
      return;
    }
    const c = { ...prev };
    let k = 1;
    for (let i = 0; i < PLAYER_COLD_FIELDS.length; i++) {
      if (!(mask & (1 << i))) continue;
      const f = PLAYER_COLD_FIELDS[i];
      const v = arr[k++];
      if (PLAYER_BOOL_FIELDS.has(f)) c[f] = v === 1;
      else if (v !== null && typeof v === 'object' && c[f] && JSON.stringify(c[f]) === JSON.stringify(v)) continue;
      else c[f] = v;
    }
    this.cold.set(id, c);
  }

  /** Reconstruye msg.p / msg.w (las mismas listas que en JSON) desde la parte binaria. */
  unpackBinary(msg) {
    const out = Object.assign({}, msg);
    if (msg.pid) this.pid = msg.pid;
    const esc = escapeMap(msg.bx);
    if (msg.pb) {
      // Un salto en la numeración (reconexión, mensaje perdido): las bases ya no sirven
      if (typeof msg.n === 'number' && msg.n !== this.lastN + 1) {
        this.lastRows.clear();
        this.needsKeyframe = true;
      }
      if (typeof msg.n === 'number') this.lastN = msg.n;
      if (msg.k) this.needsKeyframe = false;
      const pid = this.pid;
      const { rows, rowIds } = unpackDeltaRows(msg.pb, PLAYER_COLUMNS, msg.st, esc, 0, (rowId) => (pid ? this.lastRows.get(pid[rowId]) : null));
      const p = {};
      for (let i = 0; i < rows.length; i++) {
        const id = pid ? pid[rowIds[i]] : undefined;
        // Sin tabla de ids o sin base todavía: llega completa en el próximo fotograma clave
        if (id === undefined || !rows[i]) {
          this.needsKeyframe = true;
          continue;
        }
        this.lastRows.set(id, /** @type {any[]} */ (rows[i]));
        p[id] = rows[i];
      }
      out.p = p;
    }
    if (msg.wb) out.w = unpackRows(msg.wb, WILDLIFE_COLUMN_LIST, msg.st, esc, 1);
    if (msg.vb) out.v = unpackRows(msg.vb, VEHICLE_COLUMN_LIST, msg.st, esc, 2);
    if (msg.db) out.d = unpackRows(msg.db, DRONE_COLUMN_LIST, msg.st, esc, 3);
    return out;
  }
}
