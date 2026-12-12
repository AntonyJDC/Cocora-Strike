// shared/snapshotBinary.js
// Parte binaria del world_tick: las listas de campos "calientes" de jugadores y fauna (lo que más pesa) viajan
// en un ArrayBuffer con columnas tipadas en vez de JSON. Reconstruye EXACTAMENTE las mismas listas:
//   - números: entero de 32 bits escalado (el servidor ya los redondea a 2-3 decimales) o u8/u16;
//   - cadenas (estado, modo de movimiento, arma, especie...): índice a una tabla de cadenas del mensaje;
//   - todo valor que no quepa en su columna (null, un decimal de más, un entero enorme) se marca con un
//     valor centinela y viaja aparte en `escapes`, sin pérdida;
//   - jugadores en modo diferencial: una máscara de bits dice qué campos cambiaron desde la fila anterior.
// @ts-check

/** @typedef {{ type: 'i32', scale: number } | { type: 'u8' } | { type: 'u16' } | { type: 'str' } | { type: 'prefixed', prefix: string }} Column */

const I32_SENTINEL = -2147483648;
const U8_SENTINEL = 255;
const U16_SENTINEL = 65535;
const BYTES = { i32: 4, u8: 1, u16: 2, str: 1, prefixed: 2 };

const mm = /** @type {Column} */ ({ type: 'i32', scale: 1000 });
const cm = /** @type {Column} */ ({ type: 'i32', scale: 100 });
const int = /** @type {Column} */ ({ type: 'i32', scale: 1 });
const u8 = /** @type {Column} */ ({ type: 'u8' });
const u16 = /** @type {Column} */ ({ type: 'u16' });
const str = /** @type {Column} */ ({ type: 'str' });
/** Id 'animal_N' como u16 N (otro formato: escape) */
const animalId = /** @type {Column} */ ({ type: 'prefixed', prefix: 'animal_' });

/** Columnas en el orden de PLAYER_HOT_FIELDS (snapshotCodec.js). */
export const PLAYER_HOT_COLUMNS = Object.freeze({
  x: mm, y: mm, z: mm, vx: mm, vy: mm, vz: mm, yaw: mm, pitch: mm, state: str, moveMode: str, alive: u8, hp: int,
  onGround: u8, animWalk: cm, isSliding: u8, isCrouching: u8, isSwimming: u8, equipped: str, mag: u16, lastSeq: int,
  cabinProgress: mm, reloading: u8, isHealing: u8, breath: u8, kills: u16, ads: u8
});

/** Id 'veh_N' como u16 N */
const vehId = /** @type {Column} */ ({ type: 'prefixed', prefix: 'veh_' });

/** Columnas en el orden de VEHICLE_FIELDS (snapshotCodec.js). */
export const VEHICLE_COLUMNS = Object.freeze({
  id: vehId, type: str, x: mm, y: mm, z: mm, heading: mm, pitch: mm, roll: mm, vx: mm, vy: mm, vz: mm, speed: mm,
  steer: mm, hp: int, occupants: str, flags: u8, rotor: u8, tyaw: mm, tpitch: mm, tammo: u16,
  tammo2: u8, treload: u8, treload2: u8
});

/** Id 'drone_N' como u16 N */
const droneId = /** @type {Column} */ ({ type: 'prefixed', prefix: 'drone_' });

/** Columnas en el orden de DRONE_HOT_FIELDS (snapshotCodec.js). aimYaw: solo el Halcón (en el Atlas, escape null). */
export const DRONE_COLUMNS = Object.freeze({ id: droneId, x: cm, y: cm, z: cm, yaw: mm, pitch: mm, hp: u16, aimYaw: mm });

/** Columnas en el orden de WILDLIFE_FIELDS (snapshotCodec.js). */
export const WILDLIFE_COLUMNS = Object.freeze({
  id: animalId, species: str, x: cm, y: cm, z: cm, yaw: mm, hp: u16, maxHp: u16, aiState: str, pose: str, animPhase: cm
});

/** Tabla de cadenas compartida por las tablas de un mismo mensaje. */
export class StringTable {
  constructor(list = []) {
    /** @type {any[]} */
    this.list = list;
    /** @type {Map<any, number>} */
    this.index = new Map(list.map((s, i) => [s, i]));
  }

  /** @returns {number} índice, o -1 si la tabla está llena */
  add(value) {
    let i = this.index.get(value);
    if (i !== undefined) return i;
    if (this.list.length >= U8_SENTINEL) return -1;
    i = this.list.length;
    this.list.push(value);
    this.index.set(value, i);
    return i;
  }
}

/**
 * @param {Column[]} columns
 * @param {number} extraRowBytes bytes antes de cada fila (índice del jugador)
 */
function rowBytes(columns, extraRowBytes) {
  let n = extraRowBytes;
  for (const c of columns) n += BYTES[c.type];
  return n;
}

/** Escribe una celda; devuelve el nuevo offset. Lo que no cabe queda como centinela + escape. */
function writeCell(dv, o, col, v, strings, escapes, tableId, r, c) {
  if (col.type === 'i32') {
    const q = typeof v === 'number' ? Math.round(v * col.scale) : NaN;
    const ok = Number.isFinite(q) && q / col.scale === v && q > I32_SENTINEL && q <= 2147483647;
    dv.setInt32(o, ok ? q : I32_SENTINEL, true);
    if (!ok) escapes.push([tableId, r, c, v]);
    return o + 4;
  }
  if (col.type === 'u8' || col.type === 'u16') {
    const max = col.type === 'u8' ? U8_SENTINEL : U16_SENTINEL;
    const ok = Number.isInteger(v) && v >= 0 && v < max;
    if (col.type === 'u8') dv.setUint8(o, ok ? v : max);
    else dv.setUint16(o, ok ? v : max, true);
    if (!ok) escapes.push([tableId, r, c, v]);
    return o + BYTES[col.type];
  }
  if (col.type === 'prefixed') {
    const n = typeof v === 'string' && v.startsWith(col.prefix) ? Number(v.slice(col.prefix.length)) : NaN;
    const ok = Number.isInteger(n) && n >= 0 && n < U16_SENTINEL && `${col.prefix}${n}` === v;
    dv.setUint16(o, ok ? n : U16_SENTINEL, true);
    if (!ok) escapes.push([tableId, r, c, v]);
    return o + 2;
  }
  const i = strings.add(v);
  dv.setUint8(o, i < 0 ? U8_SENTINEL : i);
  if (i < 0) escapes.push([tableId, r, c, v]);
  return o + 1;
}

/** Lee una celda; devuelve [valor, nuevo offset]. */
function readCell(dv, o, col, strings, escapes, tableId, r, c) {
  const esc = () => escapes.get(`${tableId}:${r}:${c}`);
  if (col.type === 'i32') {
    const q = dv.getInt32(o, true);
    return [q === I32_SENTINEL ? esc() : q / col.scale, o + 4];
  }
  if (col.type === 'u8') {
    const q = dv.getUint8(o);
    return [q === U8_SENTINEL ? esc() : q, o + 1];
  }
  if (col.type === 'u16') {
    const q = dv.getUint16(o, true);
    return [q === U16_SENTINEL ? esc() : q, o + 2];
  }
  if (col.type === 'prefixed') {
    const q = dv.getUint16(o, true);
    return [q === U16_SENTINEL ? esc() : `${col.prefix}${q}`, o + 2];
  }
  const i = dv.getUint8(o);
  return [i === U8_SENTINEL ? esc() : strings[i], o + 1];
}

/**
 * Empaqueta filas (listas de valores en el orden de `columns`).
 * @param {any[][]} rows
 * @param {Column[]} columns
 * @param {StringTable} strings
 * @param {Array<[number, number, number, any]>} escapes [tabla, fila, columna, valor]
 * @param {number} tableId
 * @returns {ArrayBuffer}
 */
export function packRows(rows, columns, strings, escapes, tableId) {
  const buf = new ArrayBuffer(2 + rows.length * rowBytes(columns, 0));
  const dv = new DataView(buf);
  dv.setUint16(0, rows.length, true);
  let o = 2;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < columns.length; c++) o = writeCell(dv, o, columns[c], rows[r][c], strings, escapes, tableId, r, c);
  }
  return buf;
}

/**
 * Filas diferenciales: por fila, u16 índice + u32 máscara de columnas presentes + solo esas celdas.
 * `prev[r]` es la fila que el decodificador ya tiene (null = fila completa).
 * @param {any[][]} rows
 * @param {Array<any[] | null>} prev
 * @param {number[]} rowIds
 * @param {Column[]} columns (hasta 32)
 * @param {StringTable} strings
 * @param {Array<[number, number, number, any]>} escapes
 * @param {number} tableId
 * @returns {ArrayBuffer}
 */
export function packDeltaRows(rows, prev, rowIds, columns, strings, escapes, tableId) {
  const buf = new ArrayBuffer(2 + rows.length * rowBytes(columns, 6));
  const dv = new DataView(buf);
  dv.setUint16(0, rows.length, true);
  let o = 2;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const base = prev[r];
    let mask = 0;
    for (let c = 0; c < columns.length; c++) {
      if (!base || !Object.is(base[c], row[c])) mask |= 1 << c;
    }
    dv.setUint16(o, rowIds[r], true);
    dv.setUint32(o + 2, mask >>> 0, true);
    o += 6;
    for (let c = 0; c < columns.length; c++) {
      if (mask & (1 << c)) o = writeCell(dv, o, columns[c], row[c], strings, escapes, tableId, r, c);
    }
  }
  return buf.slice(0, o);
}

/**
 * @param {ArrayBuffer | ArrayBufferView} data
 * @param {Column[]} columns
 * @param {any[]} strings
 * @param {Map<string, any>} escapes
 * @param {number} tableId
 * @param {(rowId: number) => any[] | null | undefined} getBase fila previa de ese índice
 * @returns {{ rows: Array<any[] | null>, rowIds: number[] }} null = fila diferencial sin base (se descarta)
 */
export function unpackDeltaRows(data, columns, strings, escapes, tableId, getBase) {
  const dv = toDataView(data);
  const n = dv.getUint16(0, true);
  const full = columns.length >= 32 ? 0xffffffff : (2 ** columns.length) - 1;
  const rows = new Array(n);
  const rowIds = new Array(n);
  let o = 2;
  for (let r = 0; r < n; r++) {
    rowIds[r] = dv.getUint16(o, true);
    const mask = dv.getUint32(o + 2, true);
    o += 6;
    const base = mask === full ? null : getBase(rowIds[r]);
    const row = base ? base.slice() : new Array(columns.length);
    for (let c = 0; c < columns.length; c++) {
      if (mask & (1 << c)) {
        const [v, next] = readCell(dv, o, columns[c], strings, escapes, tableId, r, c);
        row[c] = v;
        o = next;
      }
    }
    rows[r] = mask === full || base ? row : null;
  }
  return { rows, rowIds };
}

function toDataView(data) {
  if (data instanceof ArrayBuffer) return new DataView(data);
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Desempaqueta lo que produjo packRows.
 * @param {ArrayBuffer | ArrayBufferView} data
 * @param {Column[]} columns
 * @param {any[]} strings lista de la tabla de cadenas del mensaje
 * @param {Map<string, any>} escapes clave `${tabla}:${fila}:${columna}`
 * @param {number} tableId
 * @returns {any[][]}
 */
export function unpackRows(data, columns, strings, escapes, tableId) {
  const dv = toDataView(data);
  const n = dv.getUint16(0, true);
  const rows = new Array(n);
  let o = 2;
  for (let r = 0; r < n; r++) {
    const row = new Array(columns.length);
    for (let c = 0; c < columns.length; c++) {
      const [v, next] = readCell(dv, o, columns[c], strings, escapes, tableId, r, c);
      row[c] = v;
      o = next;
    }
    rows[r] = row;
  }
  return rows;
}

/** @param {Array<[number, number, number, any]> | undefined} list */
export function escapeMap(list) {
  const m = new Map();
  if (list) for (const [t, r, c, v] of list) m.set(`${t}:${r}:${c}`, v);
  return m;
}

/** Columnas en el orden de una lista de nombres de campo. */
export function columnsFor(fields, spec) {
  return fields.map((f) => {
    const c = spec[f];
    if (!c) throw new Error(`snapshotBinary: campo sin columna: ${f}`);
    return c;
  });
}
