// shared/javelinLock.js
// Fijado del Javelin (como en CoD): apuntando con la mira, mantener el blanco en el centro ~1.4 s. Un vehículo (es
// un antitanque) o un jugador a la vista cerca del centro tiene prioridad sobre el terreno o un edificio. Si el blanco se sale del centro (o cambia),
// el fijado vuelve a empezar. Lógica pura: el cliente la usa cada fotograma y los tests la ejercitan sin navegador.

import { raycastVoxels, hasLineOfSight, WORLD_HALF } from './mapData.js';

export const JAVELIN_LOCK = Object.freeze({
  lockSec: 1.4,
  /** Tolerancia angular (rad) para mantener un jugador fijado; algo más amplia para adquirirlo */
  playerTol: 0.05,
  /** Los vehículos, más fáciles de fijar, y antes que quien esté al lado */
  vehicleTol: 0.09,
  /** Un punto del terreno se mantiene si el centro de la mira no se mueve más de esto: metros o, lejos, ángulo (rad) */
  pointSlack: 3.5,
  pointSlackAng: 0.04,
  /** Se pierde el fijado si el blanco sale del centro más de este tiempo */
  graceSec: 0.25
});

export function createJavelinLock() {
  return { progress: 0, locked: false, target: null, lockId: null, lostFor: 0 };
}

/**
 * Busca un blanco bajo la mira.
 * @param {{x,y,z}} eye ojos
 * @param {{x,y,z}} dir dirección de la cámara (unitaria)
 * @param {Array<{ id: any, x: any, y: any, z: any, vehicle?: boolean }>} candidates jugadores (posición de los pies) y
 *   vehículos (`vehicle: true`)
 * @returns {{x: number, y: number, z: number, lockId: string | null, dist?: number} | null}
 */
export function findLockCandidate(map, eye, dir, candidates, range, minRange) {
  /** @type {{ x: number, y: number, z: number, lockId: string | null, dist?: number } | null} */
  let best = null;
  /** @type {number} */
  let bestScore = 1;
  for (const c of candidates || []) {
    const tx = c.x;
    const ty = c.y + 1.0;
    const tz = c.z;
    const dx = tx - eye.x;
    const dy = ty - eye.y;
    const dz = tz - eye.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < minRange || d > range) continue;
    const cos = (dx * dir.x + dy * dir.y + dz * dir.z) / d;
    const ang = Math.acos(Math.max(-1, Math.min(1, cos)));
    const score = (ang / (c.vehicle ? JAVELIN_LOCK.vehicleTol : JAVELIN_LOCK.playerTol)) * (c.vehicle ? 0.5 : 1);
    if (ang > (c.vehicle ? JAVELIN_LOCK.vehicleTol : JAVELIN_LOCK.playerTol) || score > bestScore) continue;
    if (!hasLineOfSight(map, eye, { x: tx, y: ty, z: tz }, 0.05)) continue;
    bestScore = score;
    best = { x: tx, y: ty, z: tz, lockId: c.id };
  }
  if (best) return best;
  const hit = raycastVoxels(map, eye, dir, range);
  if (!hit.hit) return null;
  // El muro invisible del borde del mapa no es un blanco
  if (Math.abs(hit.point.x) > WORLD_HALF - 1 || Math.abs(hit.point.z) > WORLD_HALF - 1) return null;
  const d = Math.hypot(hit.point.x - eye.x, hit.point.y - eye.y, hit.point.z - eye.z);
  if (d < minRange) return null;
  return { x: hit.point.x, y: hit.point.y, z: hit.point.z, lockId: null, dist: d };
}

function sameTarget(a, b) {
  if (!a || !b) return false;
  if (a.lockId || b.lockId) return a.lockId === b.lockId;
  const slack = Math.max(JAVELIN_LOCK.pointSlack, (b.dist || 0) * JAVELIN_LOCK.pointSlackAng);
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= slack;
}

/**
 * Avanza el fijado un paso. `aiming` = mira puesta (clic derecho). Devuelve el estado (mutado).
 * Mientras está fijado a un punto del terreno, el punto se queda donde se fijó (no sigue a la mira).
 */
export function stepJavelinLock(st, dt, aiming, candidate) {
  if (!aiming) {
    st.progress = 0;
    st.locked = false;
    st.target = null;
    st.lockId = null;
    st.lostFor = 0;
    return st;
  }
  if (candidate && (sameTarget(st.target, candidate) || !st.target)) {
    st.lostFor = 0;
    if (!st.locked || candidate.lockId) st.target = { ...candidate };
    st.lockId = candidate.lockId || null;
    st.progress = Math.min(1, st.progress + dt / JAVELIN_LOCK.lockSec);
    if (st.progress > 0.999) st.progress = 1; // sin que el redondeo lo deje en 0.99999…
    st.locked = st.progress >= 1;
    return st;
  }
  st.lostFor += dt;
  if (st.lostFor > JAVELIN_LOCK.graceSec) {
    st.progress = 0;
    st.locked = false;
    st.target = candidate ? { ...candidate } : null;
    st.lockId = candidate?.lockId || null;
    st.lostFor = 0;
  }
  return st;
}
