// client/js/player/fpMount.js
// Manos en las empuñaduras de pala de la M2 emplazada en primera persona (tarea 18), con los brazos del pack (fpArms.js,
// arms.glb con la ropa del personaje). Mismo mecanismo que las manos en los mandos de los vehículos (fpDrive.js, tarea
// 16): los agarres son objetos del arma del mundo (deployProps: hands.right / hands.left, que la recarga mueve), la
// cámara del viewmodel usa el campo de visión de la del juego y el rig de brazos se coloca con los hombros del artillero
// detrás del arma (orientados con el trípode): las manos quedan clavadas a las empuñaduras sin temblar al apuntar.
// Métodos mezclados en FirstPersonWeaponRig (viewmodel.js). Sin asignaciones por fotograma.

import * as THREE from 'three';
import { solveTwoBoneIK, swingElbowToPole, extendReach } from './boneIK.js';
import { DRIVE_ELBOW_POLE, seatPackArms } from './fpDrive.js';

/** Lo que puede adelantarse un hombro si la mano no llega (m). */
const MOUNT_MAX_REACH = 0.3;
/** Al entrar, las manos suben desde aquí (m, abajo y hacia el pecho desde la empuñadura, marco del arma). */
const ENTER_DROP = 0.3;
const ENTER_BACK = 0.15;

const _camQ = new THREE.Quaternion();
const _bodyQ = new THREE.Quaternion();
const _flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const _m = new THREE.Matrix4();
const _gp = new THREE.Vector3();
const _gq = new THREE.Quaternion();
const _gs = new THREE.Vector3();
const _hq = new THREE.Quaternion();
const _wrist = new THREE.Vector3();
const _low = new THREE.Vector3();
const _a = new THREE.Vector3();
const SIDE = Object.freeze(['Left', 'Right']);
const SIDE_P = Object.freeze(['L', 'R']);
const SIDE_KEY = Object.freeze(['left', 'right']);

export const fpMountMethods = {
  /**
   * Brazos del pack en las empuñaduras de la M2 emplazada. false si no se puede (sin arma plantada o sin arms.glb).
   * @param {number} dt
   * @param {{ mount: { prop: THREE.Object3D, blend: number }, driveCamera: THREE.PerspectiveCamera }} info
   */
  solvePackMount(dt, info) {
    const arms = this.packArms;
    const prop = info.mount?.prop;
    const hands = prop?.userData.hands;
    const cam = info.driveCamera;
    if (!hands || !cam) return false;
    if (!arms) {
      if (this.armsStatus() === 'failed') return false;
      if (!this._packArmsReady && performance.now() >= this._packArmsRetryAt) this.ensurePackArms();
      this.hideDrive();
      return true;
    }
    if (this.arms) this.arms.root.visible = false;
    this.hideHealProps?.();
    // Al salir lo recoge endDrive (viewmodel.update): fuera los brazos y el arma de la mano sube desde abajo
    this._driveArmsShown = true;
    const reach = Math.max(0, Math.min(1, info.mount.blend));
    if (this.camera.fov !== cam.fov) {
      this.camera.fov = cam.fov;
      this.camera.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    prop.updateWorldMatrix(true, true);
    // Marco del cuerpo: el del trípode (gira con el artillero), en el espacio de la cámara; el rig mira a −Z
    cam.getWorldQuaternion(_camQ).invert();
    prop.getWorldQuaternion(_bodyQ).premultiply(_camQ).multiply(_flip);
    seatPackArms(this.camera, arms, _bodyQ, this);
    const b = arms.bones;
    for (let i = 0; i < 2; i++) {
      const side = SIDE[i];
      const hand = i === 0 ? arms.leftHand : arms.rightHand;
      // Agarre de la empuñadura en el espacio de la cámara (sigue a la cuna al apuntar y a la recarga)
      _m.multiplyMatrices(cam.matrixWorldInverse, hands[SIDE_KEY[i]].matrixWorld).decompose(_gp, _gq, _gs);
      arms.handFromGrip(side, _gq, _hq);
      arms.wristFor(SIDE_P[i], _gp, _hq, _wrist);
      if (reach < 1) {
        _low.copy(_wrist).add(_a.set(0, -ENTER_DROP, ENTER_BACK).applyQuaternion(_bodyQ));
        _wrist.lerpVectors(_low, _wrist, reach);
      }
      extendReach(b, side, hand, _wrist, MOUNT_MAX_REACH);
      solveTwoBoneIK(b.get(side + 'Arm'), b.get(side + 'ForeArm'), hand, _wrist, 1);
      _a.fromArray(DRIVE_ELBOW_POLE[side]).applyQuaternion(_bodyQ);
      swingElbowToPole(b.get(side + 'Arm'), b.get(side + 'ForeArm'), hand, _a, 1);
      arms.setHandWorldQuat(hand, _hq);
    }
    // Puños cerrados en las palas (los pulgares sobre la mariposa); recargando, las manos abiertas
    arms.setGrip('grip', info.mount.reloading ? 'open' : 'grip', dt);
    this.updateDriveOccluders(null, cam);
    return true;
  }
};
