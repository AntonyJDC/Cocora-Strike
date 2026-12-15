// client/js/player/downedPose.js
// Abatido (modo Equipos, shared/downed.js): herido sobre manos y rodillas, gateando. Pose procedural encima del clip de
// cuerpo a tierra (no hay clip de gateo): se sube la cadera y se apuntan los huesos hacia el suelo. En un remate no se
// aplica: el cuerpo queda aplastado boca abajo.
import * as THREE from 'three';
import { rotateBoneWorld } from './boneIK.js';

/** Altura de la cadera a gatas (m) y cuánto va por detrás de la raíz. */
const HIP_HEIGHT = 0.5;
const HIP_BACK = 0.12;
/** Balanceo de brazos y muslos al gatear y radianes de ciclo por metro avanzado. */
const SWING = 0.35;
const PHASE_PER_METER = 7;

const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _cur = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _q = new THREE.Quaternion();

/** Gira `bone` para que la línea hasta `child` apunte a (x, y, z) en el espacio del cuerpo (+Z = delante). */
function aim(bone, child, x, y, z) {
  if (!bone || !child) return;
  bone.getWorldPosition(_from);
  child.getWorldPosition(_to);
  _cur.subVectors(_to, _from).normalize();
  _dir.set(x, y, z).normalize().applyQuaternion(_q);
  _axis.crossVectors(_cur, _dir);
  const sin = _axis.length();
  if (sin < 1e-5) return;
  rotateBoneWorld(bone, _axis.multiplyScalar(1 / sin), Math.atan2(sin, _cur.dot(_dir)));
  bone.updateMatrixWorld(true);
}

/**
 * @param {Map<string, THREE.Object3D>} bones
 * @param {THREE.Object3D} root raíz del avatar
 * @param {{ x?: number, z?: number, phase: number }} gait estado del gateo (se actualiza con lo avanzado)
 */
export function applyDownedPose(bones, root, gait) {
  const hips = bones.get('Hips');
  if (!hips?.parent) return;
  root.updateMatrixWorld(true);
  root.getWorldQuaternion(_q);
  root.getWorldPosition(_hip);
  const moved = gait.x === undefined ? 0 : Math.hypot(_hip.x - gait.x, _hip.z - gait.z);
  gait.x = _hip.x;
  gait.z = _hip.z;
  if (moved < 1) gait.phase += moved * PHASE_PER_METER;
  const swing = Math.sin(gait.phase) * SWING;

  _hip.set(0, HIP_HEIGHT, -HIP_BACK);
  root.localToWorld(_hip);
  hips.parent.worldToLocal(_hip);
  hips.position.copy(_hip);
  hips.updateMatrixWorld(true);

  const b = (name) => bones.get(name);
  aim(hips, b('Spine'), 0, 0.2, 1);
  aim(b('Spine'), b('Neck'), 0, 0.12, 1);
  aim(b('Neck'), b('Head'), 0, 0.55, 1);
  // +X es la izquierda del cuerpo; brazo y pierna opuestos avanzan a la vez
  for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
    aim(b(`${side}Arm`), b(`${side}ForeArm`), sign * 0.12, -1, 0.08 + sign * swing);
    aim(b(`${side}ForeArm`), b(`${side}Hand`), 0, -1, 0.12 + sign * swing * 0.6);
    aim(b(`${side}Hand`), b(`${side}HandMiddle1`), 0, -0.15, 1);
    aim(b(`${side}UpLeg`), b(`${side}Leg`), sign * 0.1, -1, 0.05 - sign * swing);
    aim(b(`${side}Leg`), b(`${side}Foot`), 0, -0.1, -1);
    aim(b(`${side}Foot`), b(`${side}ToeBase`), 0, -0.2, -1);
  }
}
