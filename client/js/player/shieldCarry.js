// client/js/player/shieldCarry.js
// Cómo se lleva el escudo antidisturbios (shieldProp.js) levantado, en primera y en tercera persona: medidas del panel,
// dónde va su asa respecto al hombro, cómo agarra la mano (el puño cerrado sobre el asa vertical, el pulgar arriba, el
// dorso hacia el panel, como en un escudo de verdad) y la correa por la que pasa el antebrazo. Todo en un marco con +Y
// arriba, +Z al frente y +X a la izquierda del que lo lleva. Sin asignaciones por fotograma.
import * as THREE from 'three';

/** Panel (m): ancho, alto y grosor. */
export const SHIELD_W = 0.56;
export const SHIELD_H = 0.92;
/** Centro del asa en el escudo (origen: el centro de su borde de abajo; +Z la cara de fuera). */
export const SHIELD_HANDLE = Object.freeze([-0.13, 0.45, -0.085]);
/** Tamaño con que va a la espalda (más chico: no tapa la cabeza). */
export const SHIELD_BACK_SCALE = 0.82;
/** Giro del escudo levantado respecto al cuerpo: algo inclinado atrás y abierto hacia la izquierda. */
export const SHIELD_HOLD_ROT = Object.freeze([-0.05, 0.26, 0]);
/** El asa respecto al hombro izquierdo (m). */
export const SHIELD_HOLD_FROM_SHOULDER = Object.freeze([-0.05, -0.2, 0.28]);
/** Lo menos que queda su borde de abajo sobre el suelo (m). */
const GROUND_GAP = 0.05;
/** Dónde cruza la correa el antebrazo (0 = muñeca, 1 = codo): hacia la mitad, o más cerca de la mano si el codo se aleja. */
const STRAP_AT = [0.22, 0.5];
/** Lo más que se separa la correa del panel (m). */
const STRAP_MAX_Z = 0.14;

const _n = new THREE.Vector3();
const _t = new THREE.Vector3();
const _a = new THREE.Vector3();
const _p = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(...SHIELD_HOLD_ROT));
const _handle = new THREE.Vector3();

/**
 * Escudo levantado con la mano izquierda: posición y giro del panel y centro del asa, en el marco del cuerpo.
 * @param {THREE.Vector3} shoulder hombro izquierdo (marco del cuerpo: el suelo en y = 0)
 * @param {THREE.Vector3} posOut panel
 * @param {THREE.Quaternion} quatOut panel
 * @param {THREE.Vector3} handleOut centro del asa
 */
export function shieldHoldPose(shoulder, posOut, quatOut, handleOut) {
  quatOut.copy(_rot);
  handleOut.fromArray(SHIELD_HOLD_FROM_SHOULDER).add(shoulder);
  _handle.fromArray(SHIELD_HANDLE).applyQuaternion(quatOut);
  posOut.copy(handleOut).sub(_handle);
  const lift = GROUND_GAP - posOut.y;
  if (lift > 0) {
    posOut.y += lift;
    handleOut.y += lift;
  }
}

/**
 * Marco del puño izquierdo en el asa: +Z por el asa hacia el pulgar (arriba), +Y hacia los nudillos (siguiendo el
 * antebrazo, sin clavarse en el panel) y +X la palma (hacia el cuerpo): el de measureFistGrip (handGrip.js).
 * @param {THREE.Quaternion} shieldQuat
 * @param {THREE.Vector3} forearm del codo a la muñeca (mismo marco)
 * @param {THREE.Quaternion} out
 */
export function shieldFistFrame(shieldQuat, forearm, out) {
  _t.set(0, 1, 0).applyQuaternion(shieldQuat);
  _n.set(0, 0, 1).applyQuaternion(shieldQuat);
  _a.copy(forearm).addScaledVector(_t, -forearm.dot(_t)).normalize();
  const into = _a.dot(_n);
  if (into > 0.5) _a.addScaledVector(_n, 0.5 - into).normalize();
  _p.crossVectors(_a, _t).normalize();
  return out.setFromRotationMatrix(_m.makeBasis(_p, _a, _t));
}

/**
 * Correa del antebrazo: la coloca alrededor de él (a media altura entre la muñeca y el codo) y estira sus dos cintas
 * hasta el panel. `elbow` y `wrist` en el marco del escudo (sin su escala).
 * @param {THREE.Object3D} model createShieldModel
 * @param {THREE.Vector3} elbow
 * @param {THREE.Vector3} wrist
 * @param {number} [radius] del antebrazo con la manga (m)
 */
export function fitShieldStrap(model, elbow, wrist, radius = 0.052) {
  const strap = model.userData.strap;
  if (!strap) return;
  const far = wrist.z - elbow.z;
  const at = far > 1e-3 ? Math.max(STRAP_AT[0], Math.min(STRAP_AT[1], (wrist.z + STRAP_MAX_Z) / far)) : STRAP_AT[1];
  _p.lerpVectors(wrist, elbow, at);
  _a.subVectors(wrist, elbow);
  // Solo si el antebrazo pasa de verdad por detrás del panel
  const behind = _p.z < -0.02 && _p.z > -0.32 && Math.abs(_p.x) < SHIELD_W / 2 + 0.02 && _p.y > 0.02 && _p.y < SHIELD_H && _a.lengthSq() > 1e-6;
  strap.visible = behind;
  if (!behind) return;
  strap.position.copy(_p);
  // +X de la correa a lo largo del antebrazo; +Z hacia el panel
  _a.normalize();
  _n.set(0, 0, 1).addScaledVector(_a, -_a.z).normalize();
  _t.crossVectors(_n, _a);
  strap.quaternion.setFromRotationMatrix(_m.makeBasis(_a, _t, _n));
  const r = radius + 0.006;
  strap.userData.band.scale.set(1, r, r);
  // Las dos cintas van derechas al panel desde los lados del antebrazo
  _q.copy(strap.quaternion).invert();
  for (let i = 0; i < 2; i++) {
    const tie = strap.userData.ties[i];
    _a.copy(_t).multiplyScalar((i ? -1 : 1) * r);
    const reach = Math.max(0.005, -(_p.z + _a.z) - 0.012);
    tie.position.copy(_a.set(_a.x, _a.y, _a.z + reach / 2)).applyQuaternion(_q);
    tie.quaternion.copy(_q);
    tie.scale.z = reach;
  }
}

/** Asa y correa de un escudo (createShieldModel). @param {THREE.Material} mat @param {THREE.Material} strapMat */
export function addShieldGrip(g, mat, strapMat) {
  const handle = new THREE.Group();
  handle.name = 'shield-handle';
  handle.position.fromArray(SHIELD_HANDLE);
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 10), mat);
  handle.add(bar);
  const depth = -SHIELD_HANDLE[2];
  for (const s of [-1, 1]) {
    const mount = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.018, depth + 0.01), mat);
    mount.position.set(0, s * 0.072, depth / 2 - 0.005);
    handle.add(mount);
  }
  const strap = new THREE.Group();
  strap.name = 'shield-strap';
  // Media vuelta por detrás del antebrazo (radio 1: se escala a la manga) y dos cintas hasta el panel
  const band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.045, 14, 1, true, 0, Math.PI), strapMat);
  band.geometry.rotateZ(Math.PI / 2); // eje a lo largo de X
  const ties = [0, 1].map(() => new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.005, 1), strapMat));
  strap.add(band, ...ties);
  strap.userData.band = band;
  strap.userData.ties = ties;
  strap.visible = false;
  g.add(handle, strap);
  g.userData.handle = handle;
  g.userData.strap = strap;
}
