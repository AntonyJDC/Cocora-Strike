// client/js/player/shieldProp.js
// Escudo antidisturbios (shared/shield.js) a la vista:
//   - createShieldModel(): el escudo (panel negro azulado con visor transparente, borde y asa), para el suelo, el
//     cuerpo y la primera persona. Cada copia lleva su geometría (el avatar libera la suya al desaparecer).
//   - syncShieldProp(avatar, ...): en el cuerpo de cualquier jugador según shieldPoseOf (shared/shield.js): levantado, con
//     la mano izquierda en el asa y el antebrazo por la correa (shieldCarry.js, soldierAvatar.applyShieldHold), o colgado
//     a la espalda del hueso del pecho, apoyado en lo que sobresale de cada cuerpo (tpHolster.js): así sigue al tronco al
//     agacharse y queda tendido sobre la espalda cuerpo a tierra. El arma larga de la espalda va por fuera de él.
//   - En primera persona lo sostienen los brazos del pack: fpShield.js.

import * as THREE from 'three';
import { SHIELD_MAX, shieldPoseOf } from '/shared/shield.js';
import { MOVE_MODE, isProneMoveMode } from '/shared/mapData.js';
import { SHIELD_W as W, SHIELD_H as H, SHIELD_BACK_SCALE, addShieldGrip, fitShieldStrap } from './shieldCarry.js';

/** Escudo de pie, mirando a +Z (la cara de fuera), con la base en y = 0. */
export function createShieldModel() {
  const g = new THREE.Group();
  g.name = 'riot-shield';
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.45, metalness: 0.35 });
  const rimMat = new THREE.MeshStandardMaterial({ color: '#0b0f17', roughness: 0.7, metalness: 0.2 });
  const visorMat = new THREE.MeshStandardMaterial({
    color: '#9cc7f5',
    roughness: 0.08,
    metalness: 0.1,
    transparent: true,
    opacity: 0.42,
    depthWrite: false
  });
  const stripeMat = new THREE.MeshStandardMaterial({ color: '#facc15', roughness: 0.6, emissive: '#3a2f00', emissiveIntensity: 0.4 });
  // Panel principal (abajo) y visor (arriba)
  const lower = new THREE.Mesh(new THREE.BoxGeometry(W, H * 0.68, 0.028), bodyMat);
  lower.position.y = H * 0.34;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(W - 0.06, H * 0.28, 0.018), visorMat);
  visor.position.y = H * 0.68 + H * 0.14;
  const visorFrame = new THREE.Mesh(new THREE.BoxGeometry(W, 0.035, 0.034), rimMat);
  visorFrame.position.y = H * 0.68;
  const top = new THREE.Mesh(new THREE.BoxGeometry(W, 0.035, 0.034), rimMat);
  top.position.y = H - 0.017;
  const sides = [-1, 1].map((s) => {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.03, H, 0.036), rimMat);
    side.position.set(s * (W / 2 - 0.015), H / 2, 0);
    return side;
  });
  // Franja amarilla y el asa por detrás
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(W - 0.08, 0.05, 0.004), stripeMat);
  stripe.position.set(0, H * 0.42, 0.017);
  g.add(lower, visor, visorFrame, top, ...sides, stripe);
  const strapMat = new THREE.MeshStandardMaterial({ color: '#23262b', roughness: 0.95, side: THREE.DoubleSide });
  addShieldGrip(g, rimMat, strapMat);
  g.traverse((m) => { if (m.isMesh) m.castShadow = true; });
  return g;
}

/** Oscurece el escudo según el aguante que le queda (gastado, más gris y opaco). */
export function tintShieldByWear(model, hp) {
  const wear = 1 - Math.max(0, Math.min(1, hp / SHIELD_MAX));
  if (model.userData.wear !== undefined && Math.abs(model.userData.wear - wear) < 0.04) return;
  model.userData.wear = wear;
  model.traverse((o) => {
    if (o.isMesh && o.material?.color && o.material.transparent) o.material.opacity = 0.42 + wear * 0.35;
  });
}

const _elbow = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const _in = { equipped: 'fists', state: undefined, prone: false, swimming: false, healing: false, reviving: false, emote: false, drone: false };

/**
 * Dónde lleva el escudo alguien tal como lo ve este cliente (shieldPoseOf con el modo de movimiento del snapshot).
 * @param {{ equipped: string, state: string, moveMode?: string, healing?: boolean, emote?: unknown, drone?: boolean }} s
 */
export function shieldPoseFor(s) {
  _in.equipped = s.equipped;
  _in.state = s.state;
  _in.prone = isProneMoveMode(s.moveMode) || s.moveMode === MOVE_MODE.DIVE;
  _in.swimming = s.moveMode === MOVE_MODE.SWIM || s.moveMode === MOVE_MODE.SWIM_FAST || s.moveMode === MOVE_MODE.SWIM_IDLE;
  _in.healing = Boolean(s.healing);
  _in.reviving = s.moveMode === MOVE_MODE.REVIVING;
  _in.emote = Boolean(s.emote);
  _in.drone = Boolean(s.drone);
  return shieldPoseOf(_in);
}

/**
 * Pone (o quita) el escudo en el cuerpo de un avatar, después de animarlo.
 * @param {any} avatar { root, _shieldProp?, setShieldPose?, shieldMount?, shieldHold? } (soldierAvatar.js)
 * @param {{ hp: number, equipped: string, state: string, alive: boolean, healing?: boolean, moveMode?: string, emote?: unknown, drone?: boolean }} s
 */
export function syncShieldProp(avatar, s) {
  if (!avatar?.root) return;
  const pose = s.alive && s.hp > 0 ? shieldPoseFor(s) : 'none';
  // La mano izquierda lo sostiene y el arma de la espalda va por fuera de él (desde el fotograma siguiente)
  avatar.setShieldPose?.(pose);
  let prop = avatar._shieldProp;
  if (pose === 'none') {
    if (prop) prop.visible = false;
    return;
  }
  if (!prop) {
    prop = avatar._shieldProp = createShieldModel();
    avatar.root.add(prop);
  }
  prop.visible = true;
  tintShieldByWear(prop, s.hp);
  const front = pose === 'front' ? avatar.shieldHold?.() : null;
  const mount = pose === 'back' ? avatar.shieldMount?.() : null;
  const parent = mount || avatar.root;
  if (prop.parent !== parent) parent.add(prop);
  prop.userData.handle.visible = pose === 'front';
  if (pose !== 'front') prop.userData.strap.visible = false;
  if (front) {
    prop.position.copy(front.pos);
    prop.quaternion.copy(front.quat);
    prop.scale.setScalar(1);
    // El antebrazo por la correa, tal como quedó este fotograma
    prop.updateMatrix();
    _inv.copy(prop.matrix).invert();
    fitShieldStrap(prop, _elbow.copy(front.elbow).applyMatrix4(_inv), _wrist.copy(front.wrist).applyMatrix4(_inv));
  } else if (mount) {
    prop.position.set(0, (-H * SHIELD_BACK_SCALE) / 2, 0);
    prop.quaternion.identity();
    prop.scale.setScalar(SHIELD_BACK_SCALE);
  } else if (pose === 'front') {
    prop.position.set(0.3, 0.55, 0.42); // avatar sin huesos (respaldo): fijo delante a la izquierda
    prop.rotation.set(-0.04, 0.3, 0);
    prop.scale.setScalar(1);
  } else {
    prop.position.set(0, 0.5, -0.25);
    prop.rotation.set(0.1, Math.PI, 0);
    prop.scale.setScalar(SHIELD_BACK_SCALE);
  }
}
const _inv = new THREE.Matrix4();
