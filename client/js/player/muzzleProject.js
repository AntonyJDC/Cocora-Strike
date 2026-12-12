// client/js/player/muzzleProject.js
// Matemática pura (sin imports de navegador) para llevar la boca del arma de primera persona al mundo.
// El arma se dibuja en su propia escena con su propia cámara (otro campo de visión que la del juego): el punto se
// pasa a pantalla (NDC) con la cámara del arma y se reproyecta con la del juego a una profundidad dada. Así el
// fogonazo y el inicio de la trazadora salen justo donde se ve la boca, en cadera y apuntando.

import * as THREE from 'three';

const _p = new THREE.Vector3();
const _axes = { rx: 0, ry: 0, rz: 0, ux: 0, uy: 0, uz: 0 };

/**
 * Ejes de la cámara: derecha (adelante × arriba, unitaria) y arriba ortogonal (derecha × adelante, por si `up` no lo
 * era del todo). Devuelve un objeto del módulo (sin asignar por llamada): leerlo enseguida.
 * @param {{x:number,y:number,z:number}} forward unitaria
 * @param {{x:number,y:number,z:number}} up
 */
function cameraAxes(forward, up) {
  let rx = forward.y * up.z - forward.z * up.y;
  let ry = forward.z * up.x - forward.x * up.z;
  let rz = forward.x * up.y - forward.y * up.x;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  _axes.rx = rx;
  _axes.ry = ry;
  _axes.rz = rz;
  _axes.ux = ry * forward.z - rz * forward.y;
  _axes.uy = rz * forward.x - rx * forward.z;
  _axes.uz = rx * forward.y - ry * forward.x;
  return _axes;
}

/**
 * ¿La boca proyectada queda delante del punto de impacto? Con una pared pegada al ojo la boca (a 0.3-1 m del ojo)
 * quedaría detrás del impacto y la trazadora correría hacia atrás: en ese caso se conserva el origen del servidor.
 * @param {{x:number,y:number,z:number}} eye ojo (origen del disparo)
 * @param {{x:number,y:number,z:number}} forward dirección de la cámara (unitaria)
 * @param {{x:number,y:number,z:number}} muzzle boca ya proyectada al mundo
 * @param {{x:number,y:number,z:number}} end punto de impacto
 * @param {number} [margin] holgura mínima (m) entre la boca y el impacto
 */
export function muzzleBeforeImpact(eye, forward, muzzle, end, margin = 0.05) {
  const along = (p) => (p.x - eye.x) * forward.x + (p.y - eye.y) * forward.y + (p.z - eye.z) * forward.z;
  return along(end) >= along(muzzle) + margin;
}

/**
 * @param {{x:number,y:number,z:number}} pointInVmCamera punto en el espacio de la cámara del arma (-Z = delante)
 * @param {THREE.PerspectiveCamera} vmCamera cámara del arma (fov vertical en grados y aspect)
 * @param {THREE.PerspectiveCamera} worldCamera cámara del juego (con matrixWorld al día)
 * @param {number} depth distancia delante de la cámara del juego a la que queda el punto
 * @param {THREE.Vector3} out resultado en el mundo
 * @returns {THREE.Vector3|null} out, o null si el punto está detrás de la cámara del arma
 */
export function projectViewmodelPoint(pointInVmCamera, vmCamera, worldCamera, depth, out) {
  const dz = -pointInVmCamera.z;
  if (!(dz > 1e-5)) return null;
  const tanV = Math.tan((vmCamera.fov * Math.PI) / 360);
  const ndcX = pointInVmCamera.x / (dz * tanV * vmCamera.aspect);
  const ndcY = pointInVmCamera.y / (dz * tanV);
  const tanW = Math.tan((worldCamera.fov * Math.PI) / 360);
  _p.set(ndcX * tanW * worldCamera.aspect * depth, ndcY * tanW * depth, -depth);
  return out.copy(worldCamera.localToWorld(_p));
}

/**
 * Humo de la boca propio en primera persona (world/gunFx.js, muzzleSmokeOrigin):
 *  - keepDrop: fracción de la caída de la boca bajo la línea de mira que conserva al apuntar (como la trazadora).
 *  - depth / drop: boca supuesta (m delante del ojo y bajo la línea de mira) cuando no hay boca dibujada (mira con
 *    máscara: x4, nocturna, cazador... no dibujan el arma, tarea 12).
 *  - adsScale: tamaño del humo apuntando del todo, dividido por los aumentos de la mira (en una mira de x4 el soplo a
 *    medio metro del ojo llenaba el círculo): un soplo tenue que sube desde debajo de la cruz.
 *  - hipDepth / hipRight / hipDrop: sin boca y en cadera (el arma aún carga o no tiene boca medida), el desfase de
 *    siempre delante, a la derecha y abajo de la cámara; al apuntar se lleva al punto centrado.
 */
export const MUZZLE_SMOKE_VIEW = Object.freeze({ keepDrop: 0.5, depth: 0.65, drop: 0.06, adsScale: 0.6, hipDepth: 0.8, hipRight: 0.13, hipDrop: 0.13 });

/**
 * Dónde nace el humo de un disparo propio en primera persona y a qué tamaño. En cadera, en la boca proyectada (la que se
 * ve). Al apuntar (adsBlend → 1) se lleva a la línea del cañón vista desde el ojo: sin desvío lateral, a la profundidad
 * de la boca y con parte de su caída (justo bajo la cruz, con cualquier mira), y más tenue cuanto más aumentos. Sin boca
 * (mira con máscara, el arma no se dibuja) el mismo punto centrado a la distancia de MUZZLE_SMOKE_VIEW; sin boca y en
 * cadera, el desfase fijo de siempre (a la derecha y abajo), que antes se usaba también apuntando: en las miras con
 * máscara el humo salía a un lado del círculo.
 * @param {{x:number,y:number,z:number}} eye ojo
 * @param {{x:number,y:number,z:number}} forward dirección de la cámara (unitaria)
 * @param {{x:number,y:number,z:number}} up arriba de la cámara (unitaria)
 * @param {{x:number,y:number,z:number} | null} muzzle boca ya proyectada al mundo (null = no se dibuja el arma)
 * @param {number} adsBlend 0 (cadera) .. 1 (apuntando)
 * @param {number} magnification aumentos de la mira (1 = hierro, punto rojo)
 * @param {{x:number,y:number,z:number}} out resultado
 * @param {typeof MUZZLE_SMOKE_VIEW} [view]
 * @returns {number} factor de tamaño del humo (1 = el de siempre)
 */
export function muzzleSmokeOrigin(eye, forward, up, muzzle, adsBlend, magnification, out, view = MUZZLE_SMOKE_VIEW) {
  const a = Math.min(1, Math.max(0, adsBlend || 0));
  let depth = view.depth;
  let drop = -view.drop;
  if (muzzle) {
    const mx = muzzle.x - eye.x;
    const my = muzzle.y - eye.y;
    const mz = muzzle.z - eye.z;
    depth = mx * forward.x + my * forward.y + mz * forward.z;
    drop = mx * up.x + my * up.y + mz * up.z;
  }
  const k = drop * view.keepDrop;
  const cx = eye.x + forward.x * depth + up.x * k;
  const cy = eye.y + forward.y * depth + up.y * k;
  const cz = eye.z + forward.z * depth + up.z * k;
  if (muzzle) {
    out.x = muzzle.x + (cx - muzzle.x) * a;
    out.y = muzzle.y + (cy - muzzle.y) * a;
    out.z = muzzle.z + (cz - muzzle.z) * a;
  } else {
    // Desfase de cadera: delante, a la derecha (adelante × arriba) y abajo
    const rx = forward.y * up.z - forward.z * up.y;
    const ry = forward.z * up.x - forward.x * up.z;
    const rz = forward.x * up.y - forward.y * up.x;
    const hx = eye.x + forward.x * view.hipDepth + rx * view.hipRight - up.x * view.hipDrop;
    const hy = eye.y + forward.y * view.hipDepth + ry * view.hipRight - up.y * view.hipDrop;
    const hz = eye.z + forward.z * view.hipDepth + rz * view.hipRight - up.z * view.hipDrop;
    out.x = hx + (cx - hx) * a;
    out.y = hy + (cy - hy) * a;
    out.z = hz + (cz - hz) * a;
  }
  const ads = view.adsScale / Math.max(1, magnification || 1);
  return 1 + (ads - 1) * a;
}

/**
 * Cómo se ve la trazadora propia en primera persona (tracerVisualStart):
 *  - adsKeepDrop: fracción de la caída de la boca bajo la línea de mira que conserva al apuntar del todo (0 = sale del
 *    ojo y se vería como un punto; 0.5 = una raya corta, ~10 px a 960x540, que sube recta a la cruz desde debajo).
 *  - skipHip / skipAds: metros del tramo boca→impacto que no se dibujan (en cadera / apuntando): en cadera solo lo que
 *    tapa el fogonazo (la raya sale de la boca); al apuntar, la raya arranca justo bajo la cruz y no sobre el arma. (El
 *    inicio además sigue cada fotograma a la cámara y a la boca, pinnedTracerStart: al moverse no se ladea.)
 *  - skipMaxFrac: tope del salto como fracción del tramo (disparos cortos contra una pared cercana).
 */
export const TRACER_VIEW = Object.freeze({ adsKeepDrop: 0.5, skipHip: 0.1, skipAds: 0.6, skipMaxFrac: 0.35 });

/**
 * Inicio visible de la trazadora propia en primera persona. En cadera sale de la boca (proyectada) y converge al
 * impacto; al apuntar (adsBlend → 1) se lleva hacia la línea de mira (el rayo ojo→impacto): sin desvío lateral y con
 * parte de la caída, así la raya sube recta a la cruz como en los shooters modernos. Después avanza unos metros sobre el
 * tramo hacia el impacto (TRACER_VIEW). Solo visual: el impacto sigue saliendo del ojo.
 * @param {{x:number,y:number,z:number}} eye ojo (origen del disparo)
 * @param {{x:number,y:number,z:number}} forward dirección de la cámara (unitaria)
 * @param {{x:number,y:number,z:number}} up arriba de la cámara (unitaria)
 * @param {{x:number,y:number,z:number}} muzzle boca ya proyectada al mundo
 * @param {{x:number,y:number,z:number}} end punto de impacto
 * @param {number} adsBlend 0 (cadera) .. 1 (apuntando)
 * @param {{x:number,y:number,z:number}} out resultado
 * @param {typeof TRACER_VIEW} [view]
 * @returns {{x:number,y:number,z:number}|null} out, o null si la boca no queda delante del impacto (pared pegada: se
 *   conserva el origen del servidor)
 */
export function tracerVisualStart(eye, forward, up, muzzle, end, adsBlend, out, view = TRACER_VIEW) {
  if (!muzzleBeforeImpact(eye, forward, muzzle, end)) return null;
  const a = Math.min(1, Math.max(0, adsBlend || 0));
  const ex = end.x - eye.x;
  const ey = end.y - eye.y;
  const ez = end.z - eye.z;
  // Punto de la línea de mira (ojo→impacto) a la profundidad de la boca
  const dM = (muzzle.x - eye.x) * forward.x + (muzzle.y - eye.y) * forward.y + (muzzle.z - eye.z) * forward.z;
  const dE = ex * forward.x + ey * forward.y + ez * forward.z;
  const k = dM / dE;
  const sx = eye.x + ex * k;
  const sy = eye.y + ey * k;
  const sz = eye.z + ez * k;
  // Desvío de la boca respecto a ese punto en los ejes de la cámara: lateral (derecha) y vertical (arriba)
  const { rx, ry, rz, ux, uy, uz } = cameraAxes(forward, up);
  const dx = muzzle.x - sx;
  const dy = muzzle.y - sy;
  const dz = muzzle.z - sz;
  const lat = (dx * rx + dy * ry + dz * rz) * a;
  const drop = (dx * ux + dy * uy + dz * uz) * a * (1 - view.adsKeepDrop);
  let ox = muzzle.x - rx * lat - ux * drop;
  let oy = muzzle.y - ry * lat - uy * drop;
  let oz = muzzle.z - rz * lat - uz * drop;
  // Unos metros más allá sobre el tramo hacia el impacto
  const tx = end.x - ox;
  const ty = end.y - oy;
  const tz = end.z - oz;
  const len = Math.hypot(tx, ty, tz);
  const skip = Math.min(view.skipHip + (view.skipAds - view.skipHip) * a, len * view.skipMaxFrac);
  if (len > 1e-6 && skip > 0) {
    ox += (tx / len) * skip;
    oy += (ty / len) * skip;
    oz += (tz / len) * skip;
  }
  out.x = ox;
  out.y = oy;
  out.z = oz;
  return out;
}

/** Antigüedad máxima (ms) de un disparo propio a la espera del eco del servidor (shotFired). */
export const SHOT_VISUAL_MAX_AGE_MS = 1500;

/**
 * Reclama el disparo propio guardado al disparar (boca, cámara y apuntado de ese instante) que corresponde a un eco
 * del servidor: mismo arma, mismo origen (el ojo que se mandó; a menos de 5 cm) y reciente; entre varios, el que
 * apuntaba hacia el impacto (el retroceso cambia la mira de un tiro al siguiente; empate: el más viejo, los ecos llegan en
 * orden). Lo libera y descarta los más viejos del mismo arma que siguen sin eco (el servidor no los aceptó): así un tiro
 * rechazado no desplaza el emparejamiento de los siguientes.
 * @param {{ t: number, weapon: string, ox: number, oy: number, oz: number, forward: {x:number,y:number,z:number} }[]} slots
 *   t < 0 = libre
 * @param {{x:number,y:number,z:number}} origin origen del eco
 * @param {{x:number,y:number,z:number}} end impacto del eco
 * @param {string} weapon
 * @param {number} nowMs
 * @returns {number} índice, o -1 si ninguno
 */
export function claimShotVisual(slots, origin, end, weapon, nowMs) {
  let dx = end.x - origin.x;
  let dy = end.y - origin.y;
  let dz = end.z - origin.z;
  const dl = Math.hypot(dx, dy, dz);
  if (dl > 1e-6) {
    dx /= dl;
    dy /= dl;
    dz /= dl;
  }
  let best = -1;
  let bestDot = -Infinity;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.t < 0 || s.weapon !== weapon || nowMs - s.t > SHOT_VISUAL_MAX_AGE_MS) continue;
    const ox = s.ox - origin.x;
    const oy = s.oy - origin.y;
    const oz = s.oz - origin.z;
    if (ox * ox + oy * oy + oz * oz > 0.05 * 0.05) continue;
    const dot = dl > 1e-6 ? s.forward.x * dx + s.forward.y * dy + s.forward.z * dz : 1;
    if (best < 0 || dot > bestDot + 1e-4 || (Math.abs(dot - bestDot) <= 1e-4 && s.t < slots[best].t)) {
      best = i;
      bestDot = dot;
    }
  }
  if (best < 0) return -1;
  const t = slots[best].t;
  for (let i = 0; i < slots.length; i++) if (slots[i].t >= 0 && slots[i].weapon === weapon && slots[i].t <= t) slots[i].t = -1;
  return best;
}

/**
 * Punto del mundo en coordenadas de una cámara dada por su ojo y sus ejes (+X derecha, +Y arriba, -Z adelante). La
 * trazadora propia guarda así su inicio respecto a la cámara del disparo y lo sigue con la cámara mientras dura: queda
 * pegada al arma en pantalla aunque uno se mueva o el retroceso gire la vista (el impacto sigue fijo en el mundo).
 * @param {{x:number,y:number,z:number}} eye
 * @param {{x:number,y:number,z:number}} forward unitaria
 * @param {{x:number,y:number,z:number}} up unitaria
 * @param {{x:number,y:number,z:number}} p
 * @param {{x:number,y:number,z:number}} out
 */
export function toViewLocal(eye, forward, up, p, out) {
  const { rx, ry, rz, ux, uy, uz } = cameraAxes(forward, up);
  const dx = p.x - eye.x;
  const dy = p.y - eye.y;
  const dz = p.z - eye.z;
  out.x = dx * rx + dy * ry + dz * rz;
  out.y = dx * ux + dy * uy + dz * uz;
  out.z = -(dx * forward.x + dy * forward.y + dz * forward.z);
  return out;
}

/**
 * Inverso de toViewLocal: punto en coordenadas de la cámara (ojo y ejes) llevado al mundo.
 * @param {{x:number,y:number,z:number}} eye
 * @param {{x:number,y:number,z:number}} forward unitaria
 * @param {{x:number,y:number,z:number}} up unitaria
 * @param {{x:number,y:number,z:number}} local
 * @param {{x:number,y:number,z:number}} out
 */
export function fromViewLocal(eye, forward, up, local, out) {
  const { rx, ry, rz, ux, uy, uz } = cameraAxes(forward, up);
  const lx = local.x;
  const ly = local.y;
  const lz = local.z;
  out.x = eye.x + rx * lx + ux * ly - forward.x * lz;
  out.y = eye.y + ry * lx + uy * ly - forward.y * lz;
  out.z = eye.z + rz * lx + uz * ly - forward.z * lz;
  return out;
}

/**
 * Inicio de la trazadora propia en un fotograma, con la cámara ya movida en ese fotograma: desde la boca de ahora
 * (sigue al arma con el clip de disparo y el retroceso; tracerVisualStart con el apuntado de ahora) o, si no se ve el
 * arma, desde el punto guardado en coordenadas de la cámara (`local`, toViewLocal). El impacto queda fijo en el mundo.
 * @param {{x:number,y:number,z:number}} eye ojo de este fotograma
 * @param {{x:number,y:number,z:number}} forward
 * @param {{x:number,y:number,z:number}} up
 * @param {{x:number,y:number,z:number}|null} liveMuzzle boca proyectada de este fotograma (null si no se ve)
 * @param {{x:number,y:number,z:number}} end impacto
 * @param {number} adsBlend
 * @param {{x:number,y:number,z:number}} local inicio guardado en coordenadas de la cámara
 * @param {{x:number,y:number,z:number}} out
 */
export function pinnedTracerStart(eye, forward, up, liveMuzzle, end, adsBlend, local, out) {
  if (liveMuzzle && tracerVisualStart(eye, forward, up, liveMuzzle, end, adsBlend, out)) return out;
  return fromViewLocal(eye, forward, up, local, out);
}
