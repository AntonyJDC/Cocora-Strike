// client/js/player/reviveTarget.js
// Modo Equipos: a quién reanima cada jugador y dónde tiene el pecho, para que las manos de quien reanima (soldierAvatar
// setReviveTarget) caigan en el cuerpo de verdad y su cuerpo se gire hacia él. El servidor manda en el campo frío
// `reviving` del snapshot el id del compañero que se reanima (o null); los demás campos no cambian.
import * as THREE from 'three';

/**
 * Id del compañero que se reanima a partir del campo `reviving` del snapshot (id, o null / false / true de servidores
 * anteriores, que solo decían si se reanimaba).
 * @param {unknown} v
 * @returns {string | null}
 */
export function reviveTargetIdOf(v) {
  if (typeof v === 'string' && v) return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Pecho (mundo) del avatar tendido, en `out`: el suyo (getReviveChest) o, sin él, 0.3 m sobre su raíz.
 * @param {{ root: THREE.Object3D, getReviveChest?: (out: THREE.Vector3) => THREE.Vector3 } | null | undefined} avatar
 * @param {THREE.Vector3} out
 * @returns {THREE.Vector3 | null}
 */
export function reviveChestOf(avatar, out) {
  if (!avatar?.root) return null;
  if (typeof avatar.getReviveChest === 'function') return avatar.getReviveChest(out);
  avatar.root.getWorldPosition(out);
  out.y += 0.3;
  return out;
}

const _chest = new THREE.Vector3();

/**
 * Da (o quita) a quien reanima el pecho del compañero: solo mientras reanima y con el compañero aún caído; si no, null
 * (las manos vuelven a lo de siempre: delante de las rodillas, y el cuerpo deja de girarse). Devuelve si lo dio.
 * @param {{ setReviveTarget?: (p: THREE.Vector3 | null) => void } | null | undefined} reviver
 * @param {boolean} reviving
 * @param {{ avatar?: any, downed?: number } | null | undefined} target entrada del compañero (avatar y si está abatido)
 */
export function syncReviveTarget(reviver, reviving, target) {
  if (typeof reviver?.setReviveTarget !== 'function') return false;
  const chest = reviving && target && target.downed ? reviveChestOf(target.avatar, _chest) : null;
  reviver.setReviveTarget(chest);
  return Boolean(chest);
}

/**
 * Giro del cuerpo (rad, sobre +Y de la raíz del avatar) para que un punto (x, z) del marco de la raíz quede delante de
 * la cadera, que está hipSide m a la izquierda (+X) de la raíz: tras girar, el punto queda en x = hipSide del cuerpo. 0
 * si el punto está casi encima.
 * @param {number} x
 * @param {number} z
 * @param {number} hipSide
 */
export function reviveYawFor(x, z, hipSide) {
  const d = Math.hypot(x, z);
  if (d < 0.1) return 0;
  return Math.atan2(x, z) - Math.asin(Math.max(-1, Math.min(1, hipSide / d)));
}

/**
 * Inclinación del tronco al reanimar (rad) sobre la que ya pone la mirada (`lookLean`, rad hacia delante): la que falta
 * hasta `lean`, nunca hacia atrás. Así, mirando al suelo, la cabeza no se mete en el cuerpo.
 * @param {number} lean
 * @param {number} lookLean
 */
export function reviveLeanAfterLook(lean, lookLean) {
  return Math.max(0, lean - Math.max(0, lookLean));
}

// Reanimar desde lejos: cuánto se acerca a la vista el cuerpo de rodillas (la misma regla con la que el servidor mueve su
// caja de impacto): shared/revive.js
export { REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX, REVIVE_SHIFT_RATE, reviveShiftFor } from '../../../shared/revive.js';
