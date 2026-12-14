// shared/weaponStats.js
// Características de un arma en números que se entienden (tarjeta de comparar del suelo: client/js/ui/weaponCard.js), sacadas
// de las mismas tablas que usa la partida. Lógica pura.
// @ts-check
import { WEAPONS, EXPLOSIVES } from './config.js';
import { planReload } from './reloadPlan.js';

/**
 * @typedef {{ key: string, label: string, value: number, text: string, better: 1 | -1 }} WeaponStat
 *   better: 1 = más es mejor, -1 = menos es mejor
 */
const num = (v, d = 0) => (d ? v.toFixed(d).replace('.', ',') : String(Math.round(v)));

/**
 * @param {string} id
 * @returns {WeaponStat[]}
 */
export function weaponStats(id) {
  const w = /** @type {any} */ (WEAPONS)[id];
  if (!w || w.throwable) return [];
  const blast = w.projectile ? /** @type {any} */ (EXPLOSIVES)[w.projectile] : null;
  const damage = blast ? blast.damage : w.damage * (w.pellets || 1);
  /** @type {WeaponStat[]} */
  const out = [{ key: 'damage', label: 'Daño', value: damage, text: num(damage), better: 1 }];
  if (blast) {
    if (blast.vehicleDamage) out.push({ key: 'vehicle', label: 'A vehículos', value: blast.vehicleDamage, text: num(blast.vehicleDamage), better: 1 });
    out.push({ key: 'radius', label: 'Explosión', value: blast.radius, text: `${num(blast.radius, 1)} m`, better: 1 });
  } else {
    const rpm = 60000 / w.fireRateMs;
    out.push({ key: 'rate', label: 'Cadencia', value: rpm, text: num(rpm), better: 1 });
  }
  if (w.magSize > 0) {
    out.push({ key: 'mag', label: 'Cargador', value: w.magSize, text: num(w.magSize), better: 1 });
    const reload = planReload(id, 0, w.magSize).durationMs / 1000;
    out.push({ key: 'reload', label: 'Recarga', value: reload, text: `${num(reload, 1)} s`, better: -1 });
  }
  // Alcance: hasta donde conserva el daño; los lanzadores, hasta donde llegan
  const range = w.falloffEnd || w.range;
  out.push({ key: 'range', label: 'Alcance', value: range, text: `${num(range)} m`, better: 1 });
  if (w.recoilPattern) {
    const deg = (w.recoilPattern.vertical * 180) / Math.PI;
    out.push({ key: 'recoil', label: 'Retroceso', value: deg, text: `${num(deg, 1)}°`, better: -1 });
  }
  out.push({ key: 'mobility', label: 'Movilidad', value: w.moveSpeedMult * 100, text: `${num(w.moveSpeedMult * 100)} %`, better: 1 });
  return out;
}

/**
 * Las características de `id` frente a las de `heldId`: 1 mejora, -1 empeora, 0 igual (o no se puede comparar).
 * @param {string} id
 * @param {string | null} heldId
 * @returns {(WeaponStat & { held: WeaponStat | null, sign: -1 | 0 | 1 })[]}
 */
export function compareWeapons(id, heldId) {
  const held = new Map((heldId ? weaponStats(heldId) : []).map((s) => [s.key, s]));
  return weaponStats(id).map((s) => {
    const h = held.get(s.key) || null;
    // Iguales tal como se leen: sin flechas por diferencias que no se ven
    const sign = !h || h.text === s.text ? 0 : (s.value - h.value) * s.better > 0 ? 1 : -1;
    return { ...s, held: h, sign: /** @type {-1 | 0 | 1} */ (sign) };
  });
}
