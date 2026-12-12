// client/js/player/tpSupport.js
// Mano de apoyo de las armas largas en tercera persona (soldierAvatar.js, paso 5 de animate; también lo que ven los
// demás): punto bajo la panza real del guardamanos medido una vez por modelo en su geometría
// (weaponAnchors.measureWeapon) y, si el brazo estirado no llega, el mismo punto retrocedido por el cañón sin salir de
// la panza plana (boneIK.slideToReach). La medida se guarda como datos sueltos (la panza muestreada copiada, no el
// arma ni su avatar) en una caché por ranura y malla: los clones del mismo modelo la comparten.
import * as THREE from 'three';
import { measureWeapon } from './weaponAnchors.js';
import { slideToReach } from './boneIK.js';
import { withTempBoundsTrees } from '../world/raycastAccel.js';

/** Armas cuyo apoyo de tercera persona se mide en su geometría (las demás siguen con forendGripPos). */
export const TP_MEASURED_SUPPORT = new Set(['smg', 'shotgun', 'assault_rifle', 'rifle', 'sniper', 'lmg_m60']);
/** Fracción del brazo estirado que se usa para llegar al apoyo. */
export const SUPPORT_REACH = 0.97;
/** Centro de la palma bajo la panza del guardamanos (m; el mismo margen que el apoyo medido de weaponAnchors). */
export const SUPPORT_PALM_BELOW = 0.018;

/**
 * @typedef {{ y: number, z: number, backZ: number, rearZ: number, step: number, bot: Float32Array }} TpSupport
 *   y, z: punto de apoyo (espacio del arma); backZ: hasta dónde puede retroceder; bot: panza a cada paso desde rearZ
 */

/** @type {Map<string, TpSupport>} */
const cache = new Map();
/** Lo de cada arma (también null: sin medida). Fuera de userData, que clone() copia por JSON. @type {WeakMap<THREE.Object3D, TpSupport | null>} */
const perWeapon = new WeakMap();

/**
 * Clave de la caché: ranura + geometría de la primera malla (los clones del mismo modelo la comparten). null sin mallas.
 * @param {THREE.Object3D} weapon
 * @param {string} slot
 */
export function tpSupportKey(weapon, slot) {
  let key = null;
  weapon.traverse((o) => {
    if (!key && /** @type {any} */ (o).isMesh) key = `${slot}|${/** @type {any} */ (o).geometry.uuid}`;
  });
  return key;
}

/**
 * ¿Hay medida guardada para esta clave? (pruebas)
 * @param {string} key
 */
export function tpSupportCached(key) {
  return cache.has(key);
}

/**
 * Panza del guardamanos a la altura z (espacio del arma; NaN donde no hay arma).
 * @param {TpSupport} s
 * @param {number} z
 */
export function supportBotAt(s, z) {
  const n = s.bot.length;
  const i = Math.max(0, Math.min(n - 1, Math.round((z - s.rearZ) / s.step - 0.5)));
  return s.bot[i];
}

/**
 * Apoyo medido del arma (o null si no se pudo medir: sin mallas, o sin panza bajo el punto). Se mide una vez por
 * modelo; una medida mala no se guarda en la caché (solo esta instancia queda sin apoyo medido).
 * @param {THREE.Object3D} weapon
 * @param {string} slot
 * @returns {TpSupport | null}
 */
export function tpSupportOf(weapon, slot) {
  const own = perWeapon.get(weapon);
  if (own !== undefined) return own;
  const key = tpSupportKey(weapon, slot);
  let s = key ? cache.get(key) : undefined;
  if (key && s === undefined) {
    const a = withTempBoundsTrees(weapon, () => measureWeapon(weapon, slot));
    const ok = a && a.support.style === 'under' && Number.isFinite(a.botAt(a.support.z));
    s = ok ? { y: a.support.y, z: a.support.z, backZ: a.supportBackZ, rearZ: a.rearZ, step: a.step, bot: Float32Array.from(a.bot) } : undefined;
    if (s) cache.set(key, s);
  }
  perWeapon.set(weapon, s ?? null);
  return s ?? null;
}

/**
 * Medidas pendientes de las armas largas de un avatar, una función por arma (calentamiento en la sala, avatarWarmUp.js
 * y avatarWarmPlan.js: una por tramo libre), para que el primer dibujo con una de ellas en la mano no se pare a lanzar
 * rayos (10-30 ms cada una). Con todo ya medido (otro avatar del mismo modelo), ninguna. Cada una mide con las piezas
 * visibles u ocultas como estaban al pedirlas (el calentamiento hace visible todo después).
 * @param {Record<string, THREE.Object3D>} weapons
 * @returns {(() => void)[]}
 */
export function tpSupportWarmTasks(weapons) {
  const out = [];
  for (const slot of TP_MEASURED_SUPPORT) {
    const w = weapons[slot];
    if (!w || perWeapon.has(w)) continue;
    const key = tpSupportKey(w, slot);
    if (key && cache.has(key)) continue;
    /** @type {[THREE.Object3D, boolean][]} */
    const vis = [];
    w.traverse((o) => vis.push([o, o.visible]));
    out.push(() => {
      const now = vis.map(([o]) => o.visible);
      for (const [o, v] of vis) o.visible = v;
      try {
        tpSupportOf(w, slot);
        tpStockOf(w, slot); // (la culata, para llevarla al hombro: tpCarry.js)
      } finally {
        vis.forEach(([o], i) => (o.visible = now[i]));
      }
    });
  }
  return out;
}

/** Hondo (m) del tramo trasero de la culata cuya altura media es la del apoyo en el hombro. */
const STOCK_REAR_SPAN = 0.05;
/** @type {Map<string, { y: number, z: number } | null>} */
const stockCache = new Map();
/** @type {WeakMap<THREE.Object3D, { y: number, z: number } | null>} */
const stockPerWeapon = new WeakMap();

/**
 * Culata de un arma larga (espacio del arma): el final de atrás (z mínima de la malla visible, sin miras ni fogonazo) y
 * la altura media de sus últimos STOCK_REAR_SPAN m: el punto que se apoya en el hueco del hombro (tpCarry.js). Se mide
 * una vez por modelo (vértices, sin rayos) y se guarda por ranura y malla como el apoyo. null sin mallas.
 * @param {THREE.Object3D} weapon
 * @param {string} slot
 * @returns {{ y: number, z: number } | null}
 */
export function tpStockOf(weapon, slot) {
  const own = stockPerWeapon.get(weapon);
  if (own !== undefined) return own;
  const key = tpSupportKey(weapon, slot);
  let s = key ? stockCache.get(key) : undefined;
  if (s === undefined) {
    s = measureStock(weapon);
    if (key) stockCache.set(key, s);
  }
  stockPerWeapon.set(weapon, s);
  return s;
}

function measureStock(weapon) {
  weapon.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(weapon.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const skip = new Set([weapon.userData.muzzleFlash, weapon.userData.propMount].filter(Boolean));
  /** @type {THREE.Mesh[]} */
  const meshes = [];
  weapon.traverse((o) => {
    if (!(/** @type {any} */ (o).isMesh) || o.userData.isOptic) return;
    for (let p = o; p && p !== weapon; p = p.parent) if (!p.visible || skip.has(p)) return;
    meshes.push(/** @type {THREE.Mesh} */ (o));
  });
  let minZ = Infinity;
  const each = (fn) => {
    for (const o of meshes) {
      const pos = o.geometry.attributes.position;
      if (!pos) continue;
      m.multiplyMatrices(inv, o.matrixWorld);
      for (let i = 0; i < pos.count; i++) fn(v.fromBufferAttribute(pos, i).applyMatrix4(m));
    }
  };
  each((p) => (minZ = Math.min(minZ, p.z)));
  if (!Number.isFinite(minZ)) return null;
  let lo = Infinity;
  let hi = -Infinity;
  each((p) => {
    if (p.z > minZ + STOCK_REAR_SPAN) return;
    lo = Math.min(lo, p.y);
    hi = Math.max(hi, p.y);
  });
  return { y: (lo + hi) / 2, z: minZ };
}

const _axis = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _slid = new THREE.Vector3();

/**
 * Muñeca izquierda en el mundo para el apoyo `sup`: el punto medido menos `palm` (muñeca → centro de la palma, en el
 * mundo) y, si queda a más de `reach` de `shoulder`, retrocedido por el cañón hasta donde llega el brazo (como mucho
 * hasta sup.backZ, delante del cargador o de la bomba), a la altura de la panza en ese punto. `weapon` con su
 * matrixWorld al día y escala uniforme. Sin `shoulder` no se retrocede. Devuelve lo que retrocedió (m del arma, ≤ 0).
 * @param {TpSupport} sup
 * @param {THREE.Object3D} weapon
 * @param {THREE.Vector3} palm
 * @param {THREE.Vector3 | null} shoulder
 * @param {number} reach
 * @param {THREE.Vector3} out
 */
export function tpSupportTarget(sup, weapon, palm, shoulder, reach, out) {
  weapon.localToWorld(out.set(0, sup.y, sup.z)).sub(palm);
  if (!shoulder) return 0;
  _axis.set(0, 0, 1).transformDirection(weapon.matrixWorld);
  const sc = weapon.getWorldScale(_scale).z;
  const t = slideToReach(out, shoulder, _axis, reach, Math.max(0, sup.z - sup.backZ) * sc, _slid);
  if (t >= 0) return 0;
  const z = sup.z + t / sc;
  const b = supportBotAt(sup, z);
  weapon.localToWorld(out.set(0, Number.isFinite(b) ? b - SUPPORT_PALM_BELOW : sup.y, z)).sub(palm);
  return t / sc;
}

/**
 * Mezcla de la mano izquierda entre su apoyo de reposo y la coreografía de la recarga (soldierAvatar, paso 5): entra en el
 * primer RELOAD_HAND_BLEND del progreso y sale en el último (el apoyo medido no coincide con el forendGripPos del que
 * parte la coreografía: la mano saltaba al empezar y al acabar). Si la recarga se corta, sale en 1/RELOAD_HAND_OUT s.
 */
export const RELOAD_HAND_BLEND = 0.1;
export const RELOAD_HAND_OUT = 6;
const smooth01 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/**
 * Un paso de esa mezcla (0 = la mano en su apoyo, 1 = la de la coreografía).
 * @param {number} mix la de antes
 * @param {number} reloadP progreso de la recarga (0..1) o < 0 sin recargar
 * @param {number} dt
 * @param {boolean} sameWeapon la misma arma que en el paso anterior: con otra no se sale hacia el punto de la anterior
 *   (estaba en su espacio), se empieza de 0
 */
export function stepReloadHandMix(mix, reloadP, dt, sameWeapon) {
  if (reloadP >= 0) return smooth01(reloadP / RELOAD_HAND_BLEND) * (1 - smooth01((reloadP - (1 - RELOAD_HAND_BLEND)) / RELOAD_HAND_BLEND));
  return sameWeapon ? Math.max(0, mix - Math.max(0, dt) * RELOAD_HAND_OUT) : 0;
}

/** Dedos de la izquierda en el guardamanos (agarre 'forend') mientras la mano está sobre todo en su apoyo. */
export const reloadHandOnForend = (mix) => mix < 0.5;
