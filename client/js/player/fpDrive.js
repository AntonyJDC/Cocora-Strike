// client/js/player/fpDrive.js
// Manos en los mandos del vehículo en primera persona (tarea 16), con los brazos del pack (fpArms.js, arms.glb con la
// ropa del personaje) y métodos mezclados en FirstPersonWeaponRig de viewmodel.js.
//
// - Los brazos cuelgan del CUERPO sentado, no de la cámara: el rig entero se gira y se traslada para que sus hombros
//   queden donde estarían los del conductor (orientados con el vehículo), así al mirar a un lado o hacia abajo las manos
//   siguen en el volante y los brazos no se estiran desde la cara. Las dos manos van por IK de dos huesos al punto de
//   agarre del modelo (world/vehicleModels.js: centro del puño en el aro, los puños o las palancas), con el giro de
//   muñeca de su marco (gripFrame) y los codos abajo.
// - La cámara del viewmodel usa el mismo campo de visión que la del juego mientras se conduce: lo que está en el mundo
//   cae en pantalla justo donde se dibuja (sin la corrección de campo de visión de antes, que deformaba los brazos).
// - Las piezas que se agarran (parts.occluders: aro, puños, empuñaduras) se repiten en la escena del viewmodel solo en
//   profundidad: tapan los dedos que pasan por detrás y se ve el aro del mundo (los dedos lo rodean en vez de flotar
//   delante).
// - Dedos de fpGripPoses.js ('grip' y 'lever': índice y medio a la maneta al frenar), muñeca derecha que gira con el
//   puño del acelerador (el agarre está en la pieza que gira), subida suave al montarse (vehicleControls.stepDriveBlend).
// Sin asignaciones por fotograma: temporales del módulo y las mallas de profundidad creadas una vez.

import * as THREE from 'three';
import { solveTwoBoneIK, swingElbowToPole, extendReach } from './boneIK.js';
import { driveKindFor, handGrips, stepDriveBlend, driveReach, stepDriveExit, driveBlendAfterExit, driveFovOnReturn } from '../world/vehicleControls.js';

/**
 * Articulación del hombro de cada brazo en el marco del rig de brazos (los ojos en el origen, x a la derecha, y arriba,
 * z hacia atrás; m): la del conductor sentado, algo por detrás y debajo de los ojos.
 */
export const DRIVE_SHOULDER = Object.freeze({ Right: Object.freeze([0.19, -0.3, 0.1]), Left: Object.freeze([-0.19, -0.3, 0.1]) });
/**
 * Hacia dónde van los codos (punto en el mismo marco): abajo y algo fuera y atrás. arms.glb solo trae antebrazo y un
 * trozo de brazo cortado sobre el codo: con los codos abajo el corte queda fuera de la vista también al mirar a los lados.
 */
export const DRIVE_ELBOW_POLE = Object.freeze({ Right: Object.freeze([0.3, -1, 0.2]), Left: Object.freeze([-0.3, -1, 0.2]) });
/** Lo que puede adelantarse un hombro si la mano no llega (m; el mismo margen que con las armas). */
const DRIVE_MAX_REACH = 0.25;
/**
 * Moto y bici: los hombros giran con el manubrio esta fracción del giro (el piloto se mete en la curva): el brazo de
 * fuera se estira menos y el corte de la manga no entra en la vista.
 */
const BAR_BODY_TURN = 0.6;
/** Al montarse las manos suben desde aquí (m, abajo y hacia el pecho desde el agarre, marco del cuerpo). */
const ENTER_DROP = 0.35;
const ENTER_BACK = 0.12;
/** Al bajar, los brazos se sueltan y bajan esto (m, marco de la cámara: abajo y hacia atrás) hasta salir de la vista. */
const EXIT_DROP = 0.4;
const EXIT_BACK = 0.1;
const _exitFrom = new THREE.Vector3();

const _camQ = new THREE.Quaternion();
const _rootQ = new THREE.Quaternion();
const _bodyQ = new THREE.Quaternion();
const _mid = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
const _flip = new THREE.Quaternion().setFromAxisAngle(_Y, Math.PI);
const _turn = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _gp = new THREE.Vector3();
const _gq = new THREE.Quaternion();
const _gs = new THREE.Vector3();
const _hq = new THREE.Quaternion();
const _wrist = new THREE.Vector3();
const _low = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _grips = { right: 'grip', left: 'grip' };
/** Solo profundidad: la pieza del mundo se ve, los dedos de detrás no. */
const OCCLUDER_MAT = new THREE.MeshBasicMaterial({ colorWrite: false });
/** Lado de cada mano: nombre de los huesos, de fpArms y del agarre del modelo. */
const SIDE = Object.freeze(['Left', 'Right']);
const SIDE_P = Object.freeze(['L', 'R']);
const SIDE_KEY = Object.freeze(['left', 'right']);
const _noControls = Object.freeze({ throttle: 0, brake: 0, cyclicX: 0, cyclicZ: 0, collective: 0, pedal: 0 });

/**
 * Hombros de reposo del rig de brazos (su marco): el giro que lleva su línea (de izquierdo a derecho) a +X y su punto
 * medio. Una vez por rig.
 * @param {import('./fpArms.js').FpArms} arms
 */
export function measureDriveRest(arms) {
  arms.resetPose();
  arms.root.updateMatrixWorld(true);
  const r = arms.root.worldToLocal(arms.bones.get('RightArm').getWorldPosition(new THREE.Vector3()));
  const l = arms.root.worldToLocal(arms.bones.get('LeftArm').getWorldPosition(new THREE.Vector3()));
  const align = new THREE.Quaternion().setFromUnitVectors(r.clone().sub(l).normalize(), new THREE.Vector3(1, 0, 0));
  return { align, mid: r.add(l).multiplyScalar(0.5) };
}

/**
 * Coloca el rig de brazos del pack en el cuerpo sentado (conductor o artillero, fpMount.js): lo cuelga de la cámara del
 * viewmodel en la pose de reposo y lo gira y traslada para que sus hombros de reposo (el del subfusil: el derecho muy
 * atrás) queden en la línea de los del cuerpo; mover cada hombro por separado tan lejos estiraba la manga en picos. Lo
 * que falta (la anchura de hombros, un par de centímetros) se ajusta en cada grupo de hombro.
 * @param {THREE.Object3D} camera cámara del viewmodel
 * @param {import('./fpArms.js').FpArms} arms
 * @param {THREE.Quaternion} bodyQ marco del cuerpo en el espacio de la cámara (el rig mira a −Z)
 * @param {{ _driveRest?: { align: THREE.Quaternion, mid: THREE.Vector3 } }} holder guarda los hombros de reposo (una vez por rig)
 */
export function seatPackArms(camera, arms, bodyQ, holder) {
  if (arms.root.parent !== camera) camera.add(arms.root);
  arms.root.visible = true;
  arms.resetPose();
  const rest = holder._driveRest || (holder._driveRest = measureDriveRest(arms));
  _mid.set(0, DRIVE_SHOULDER.Right[1], DRIVE_SHOULDER.Right[2]);
  _rootQ.copy(bodyQ).multiply(rest.align);
  arms.root.quaternion.copy(_rootQ);
  arms.root.position.copy(_a.copy(rest.mid).applyQuaternion(rest.align).negate().add(_mid).applyQuaternion(bodyQ));
  arms.root.updateMatrixWorld(true);
  const b = arms.bones;
  for (let i = 0; i < 2; i++) {
    const side = SIDE[i];
    const sh = b.get(side + 'Shoulder');
    _a.fromArray(DRIVE_SHOULDER[side]).applyQuaternion(bodyQ);
    b.get(side + 'Arm').getWorldPosition(_b);
    sh.parent.worldToLocal(_a);
    sh.parent.worldToLocal(_b);
    sh.position.add(_a.sub(_b));
  }
  arms.root.updateMatrixWorld(true);
}

export const fpDriveMethods = {
  /**
   * Conduciendo con los brazos del pack. Devuelve false si hay que usar los brazos del soldado (arms.glb falló o el
   * vehículo no trae agarres): solveDriveArms de viewmodel.js.
   * @param {number} dt
   * @param {Record<string, any>} info del controlador: vehicle (entrada de world/vehicles.js), driveCamera (la del juego)
   */
  solvePackDrive(dt, info) {
    const arms = this.packArms;
    const veh = info.vehicle;
    const parts = veh?.root?.userData.parts;
    const cam = info.driveCamera;
    const kind = driveKindFor(veh?.type, 0);
    if (!kind || !parts?.grips?.left || !parts.grips.right || !cam) return false;
    if (!arms) {
      if (this.armsStatus() === 'failed') return false;
      if (!this._packArmsReady && performance.now() >= this._packArmsRetryAt) this.ensurePackArms();
      this.hideDrive(); // nada mientras cargan (como con las armas): ni los brazos del soldado
      return true;
    }
    if (this.arms) this.arms.root.visible = false;
    this.hideHealProps?.();
    // De vuelta a los mandos a media salida: las manos suben desde donde iban, no saltan al volante
    const back = driveBlendAfterExit(this._driveExit ?? -1);
    if (back !== null) {
      this._driveBlend = back;
      // y el campo de visión pasa del que llevaba la salida al de conducir mientras suben (driveFovOnReturn)
      this._driveFovFrom = this.camera.fov;
      this._driveReach0 = driveReach(back);
    }
    this._driveExit = -1;
    if (!this._driveArmsShown) {
      this._driveArmsShown = true;
      this._driveBlend = 0;
    }
    this._driveBlend = stepDriveBlend(this._driveBlend, dt, true);
    const reach = driveReach(this._driveBlend);
    // Misma proyección que la cámara del juego: lo que está en el mundo cae en pantalla donde se dibuja (al volver a
    // media salida, desde el campo de visión que llevaba, sin saltar)
    const fov = driveFovOnReturn(this._driveFovFrom ?? null, cam.fov, reach, this._driveReach0 ?? 1);
    if (reach >= 1) this._driveFovFrom = null;
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    // Marco del cuerpo sentado (el vehículo; el rig mira a −Z) en el espacio de la cámara (= escena del viewmodel)
    cam.getWorldQuaternion(_camQ).invert();
    veh.root.getWorldQuaternion(_bodyQ);
    // (moto y bici: los hombros acompañan al manubrio; + derecha = giro negativo sobre +Y del vehículo)
    if (kind === 'bar') _bodyQ.multiply(_turn.setFromAxisAngle(_Y, -(info.steer || 0) * BAR_BODY_TURN));
    _bodyQ.premultiply(_camQ).multiply(_flip);
    // Hombros del conductor (en moto y bici la vista va más atrás y abajo, driverEyeOffset: los hombros la acompañan,
    // así los brazos van estirados hacia el manubrio y el corte de la manga sobre el codo no entra en la vista)
    seatPackArms(this.camera, arms, _bodyQ, this);
    const b = arms.bones;
    for (let i = 0; i < 2; i++) {
      const side = SIDE[i];
      const hand = i === 0 ? arms.leftHand : arms.rightHand;
      // Agarre del modelo en el espacio de la cámara: posición y marco (sigue al volante, al puño del gas, al cíclico)
      _m.multiplyMatrices(cam.matrixWorldInverse, parts.grips[SIDE_KEY[i]].matrixWorld).decompose(_gp, _gq, _gs);
      arms.handFromGrip(side, _gq, _hq);
      arms.wristFor(SIDE_P[i], _gp, _hq, _wrist);
      if (reach < 1) {
        // Al montarse: desde abajo y hacia el pecho
        _low.copy(_wrist).add(_a.set(0, -ENTER_DROP, ENTER_BACK).applyQuaternion(_bodyQ));
        _wrist.lerpVectors(_low, _wrist, reach);
      }
      extendReach(b, side, hand, _wrist, DRIVE_MAX_REACH);
      solveTwoBoneIK(b.get(side + 'Arm'), b.get(side + 'ForeArm'), hand, _wrist, 1);
      _a.fromArray(DRIVE_ELBOW_POLE[side]).applyQuaternion(_bodyQ);
      swingElbowToPole(b.get(side + 'Arm'), b.get(side + 'ForeArm'), hand, _a, 1);
      arms.setHandWorldQuat(hand, _hq);
    }
    handGrips(kind, veh.controls || _noControls, _grips, veh.type);
    arms.setGrip(_grips.right, _grips.left, dt);
    this.updateDriveOccluders(parts.occluders, cam);
    return true;
  },

  /** Las piezas agarradas, solo en profundidad, donde se dibujan en el mundo (escena del viewmodel = cámara del juego). */
  updateDriveOccluders(src, cam) {
    const pool = (this._driveOcc ??= []);
    const n = src?.length || 0;
    for (let i = 0; i < n; i++) {
      let o = pool[i];
      if (!o) {
        o = new THREE.Mesh(src[i].geometry, OCCLUDER_MAT);
        o.name = 'fp_drive_occluder';
        o.matrixAutoUpdate = false;
        o.frustumCulled = false;
        o.renderOrder = -10; // antes que los brazos
        this.scene.add(o);
        pool.push(o);
      }
      o.geometry = src[i].geometry;
      o.matrix.multiplyMatrices(cam.matrixWorldInverse, src[i].matrixWorld);
      o.matrixWorldNeedsUpdate = true;
      o.visible = true;
    }
    for (let i = n; i < pool.length; i++) pool[i].visible = false;
  },

  /**
   * Al bajar (primera persona): los brazos del pack sueltan los mandos (dedos abiertos) y bajan fuera de la vista en
   * DRIVE_EXIT_S, con el campo de visión pasando al del arma; mientras, el arma no se ve. Devuelve false cuando acabó (o
   * si no hay nada que bajar): entonces endDrive y el arma sube desde abajo.
   * @param {number} dt
   * @param {number} fov campo de visión del arma en mano
   */
  stepDriveExit(dt, fov) {
    const arms = this.packArms;
    if (!arms?.root.visible || arms.root.parent !== this.camera) return false;
    if (!(this._driveExit >= 0)) {
      this._driveExit = 0;
      this._driveExitFov = this.camera.fov;
      _exitFrom.copy(arms.root.position);
      if (this._driveOcc) for (const o of this._driveOcc) o.visible = false;
    }
    this._driveExit = stepDriveExit(this._driveExit, dt);
    if (this._driveExit >= 1) return false;
    const e = driveReach(this._driveExit);
    arms.root.position.copy(_exitFrom).add(_a.set(0, -EXIT_DROP * e, EXIT_BACK * e));
    arms.root.updateMatrixWorld(true);
    arms.setGrip('relaxed', 'relaxed', dt);
    const f = this._driveExitFov + (fov - this._driveExitFov) * e;
    if (this.camera.fov !== f) {
      this.camera.fov = f;
      this.camera.updateProjectionMatrix();
    }
    return true;
  },

  /** Oculta los brazos de conducir (del pack) y las piezas de profundidad. */
  hideDrive() {
    if (this.packArms) this.packArms.root.visible = false;
    if (this._driveOcc) for (const o of this._driveOcc) o.visible = false;
  },

  /**
   * Se deja de conducir (o de verse en primera persona): fuera los brazos de los mandos, el campo de visión del arma de
   * vuelta y el arma sube desde abajo con su resorte de sacar (sin saltos).
   * @param {number} fov campo de visión del arma en mano
   */
  endDrive(fov) {
    this.hideDrive();
    if (this.arms) this.arms.root.visible = false;
    this._driveArmsShown = false;
    this._driveBlend = 0;
    this._driveExit = -1;
    this._driveFovFrom = null;
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this._equipS.value = 0;
    this._equipS.vel = 0;
    this.equipBlend = 0;
  }
};
