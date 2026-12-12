// client/js/player/fpShield.js
// Escudo antidisturbios levantado en primera persona (métodos mezclados en FirstPersonWeaponRig de viewmodel.js): con la
// pistola, el revólver o el machete en la derecha, el escudo a la izquierda de la vista, sostenido de verdad: la mano
// izquierda de los brazos del pack (arms.glb, con la ropa del personaje) cerrada en su asa y el antebrazo por la correa
// (shieldCarry.js, la misma postura que ven los demás).
//
// - La izquierda del pack del arma (a dos manos en la pistola) baja fuera de la vista mientras el escudo está arriba: su
//   brazo cuelga de un grupo nuestro que se traslada (el clip no se toca).
// - Al recargar, curarse o usar la tecla E el escudo baja, la mano izquierda hace lo suyo y después vuelve a subir.
// - Esprintando baja un poco; apuntando se aparta hacia la izquierda: la mira queda libre. El visor deja ver a través.
// - Un golpe que para lo empuja hacia atrás (kickShield, main.js); cada disparo lo mueve apenas.
// Sin asignaciones por fotograma.
import * as THREE from 'three';
import { PLAYER_STATE } from '/shared/mapData.js';
import { solveTwoBoneIK, swingElbowToPole, extendReach } from './boneIK.js';
import { createShieldModel, tintShieldByWear } from './shieldProp.js';
import { SHIELD_HANDLE, shieldFistFrame, fitShieldStrap } from './shieldCarry.js';

/** Asa en la vista (m: x a la derecha, y arriba, z hacia atrás): en guardia, y lo que se mueve al apuntar y al esprintar. */
const HANDLE_AT = Object.freeze([-0.29, -0.235, -0.47]);
const ADS_SHIFT = Object.freeze([-0.1, -0.06, 0.02]);
const SPRINT_SHIFT = Object.freeze([-0.03, -0.14, 0.03]);
/** Giro del panel (marco del cuerpo: +Z al frente, +X a la izquierda): algo inclinado y abierto hacia la izquierda. */
const ROT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.06, 0.34, 0.03));
/** Cuánto baja guardado (m) y la rapidez con que sube y baja (1/s). */
const LOWER_M = 0.85;
const RATE = 13;
/** La mano izquierda del pack: cuánto baja con el escudo arriba (m). */
const PACK_LEFT_DROP = 0.55;
/** El codo, hacia abajo y fuera (cámara). */
const POLE = Object.freeze([-0.8, -0.75, 0.05]);
/** Lo que puede adelantarse el hombro (m, fuera de la vista). */
const MAX_REACH = 0.2;

const _flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const _camQ = new THREE.Quaternion();
const _q = new THREE.Quaternion();
const _hq = new THREE.Quaternion();
const _h = new THREE.Vector3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _e = new THREE.Vector3();
const _m = new THREE.Matrix4();

/** Grupo entre el padre y el brazo izquierdo del pack (una vez por rig): bajarlo no toca el clip. */
function packLeftShoulder(pack) {
  if (pack._shieldLeft !== undefined) return pack._shieldLeft;
  let arm = null;
  pack.root.traverse((o) => {
    if (!arm && o.isBone && /^L_arm/i.test(o.name)) arm = o;
  });
  let g = null;
  if (arm) {
    g = new THREE.Group();
    g.name = 'shield_left_shoulder';
    arm.parent.add(g);
    g.add(arm);
  }
  pack._shieldLeft = g;
  return g;
}

export const fpShieldMethods = {
  /** Un golpe que paró el escudo: lo empuja hacia atrás y lo ladea. @param {number} [k] 0..1 según el daño */
  kickShield(k = 1) {
    this._shieldKick = Math.min(1, (this._shieldKick || 0) + 0.5 + 0.5 * k);
  },

  /**
   * Al empezar cada update: cuánto está arriba (shieldUp 0..1) y la izquierda del pack bajada.
   * @param {number} dt
   * @param {Record<string, any>} info shield = aguante del escudo levantado (0 = no lo lleva levantado: shieldPoseFor)
   */
  stepShield(dt, info) {
    const on = (info.shield || 0) > 0 && info.visible && info.state === PLAYER_STATE.GROUND && !info.reloading && !info.isHealing && !this.healHide && !this.interactHide;
    const want = on && this._fpView === 'pack' ? 1 : 0;
    let up = this.shieldUp || 0;
    up += (want - up) * (1 - Math.exp(-dt * RATE));
    if (Math.abs(want - up) < 2e-3) up = want;
    this.shieldUp = up;
    this._shieldKick = (this._shieldKick || 0) * Math.exp(-dt * 9);
    if (info.shield > 0) this._shieldHp = info.shield;
    const pack = this.activePack;
    if (pack && (up > 0 || pack._shieldLeft)) {
      const g = packLeftShoulder(pack);
      if (g) {
        // Abajo en la vista (m): al espacio de su padre
        const k = up * up * (3 - 2 * up);
        g.position.set(0, 0, 0);
        if (k > 0) {
          this.camera.updateMatrixWorld(true);
          g.parent.worldToLocal(this.camera.localToWorld(_v.set(-0.12 * k, -PACK_LEFT_DROP * k, 0.1 * k)));
          g.parent.worldToLocal(this.camera.localToWorld(_w.set(0, 0, 0)));
          g.position.copy(_v.sub(_w));
        }
      }
    }
    if (up <= 0) this.hideShield();
  },

  /** Escudo y su brazo fuera de la vista; el brazo derecho de arms.glb, de vuelta para quien lo use. */
  hideShield() {
    if (this._shieldModel) this._shieldModel.visible = false;
    if (this._shieldArms) {
      this._shieldArms.bones.get('RightShoulder').scale.setScalar(1);
      this._shieldArms = null;
    }
  },

  /**
   * Brazo izquierdo y escudo de este fotograma (solveArms, con el pack del arma en la derecha). Devuelve true si los brazos
   * de arms.glb los está usando él.
   * @param {Record<string, any>} info
   */
  solveShieldView(info) {
    const up = this.shieldUp || 0;
    if (up <= 0 || !this.pivot.visible) {
      this.hideShield();
      return false;
    }
    let model = this._shieldModel;
    if (!model) {
      model = this._shieldModel = createShieldModel();
      model.name = 'fp_shield';
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = false;
        o.frustumCulled = false;
        if (o.material.transparent) o.renderOrder = 5;
      });
      this.camera.add(model);
    }
    model.visible = true;
    tintShieldByWear(model, this._shieldHp || 0);
    const kick = this._shieldKick || 0;
    const ads = this.adsBlend || 0;
    const sprint = this.sprintBlend || 0;
    const walk = info.moving && info.onGround ? 1 : 0.12;
    const bx = Math.cos(this.bobTime * 0.5) * 0.009 * walk;
    const by = Math.abs(Math.sin(this.bobTime * 0.5)) * -0.011 * walk;
    const low = 1 - up;
    // Asa en la vista
    _h.set(
      HANDLE_AT[0] + ADS_SHIFT[0] * ads + SPRINT_SHIFT[0] * sprint + bx - 0.06 * low,
      HANDLE_AT[1] + ADS_SHIFT[1] * ads + SPRINT_SHIFT[1] * sprint + by - LOWER_M * low * (2 - up),
      HANDLE_AT[2] + ADS_SHIFT[2] * ads + SPRINT_SHIFT[2] * sprint + 0.05 * kick + 0.12 * low
    );
    // Panel en el marco del cuerpo (+Z al frente) llevado a la cámara
    _q.copy(_flip).multiply(ROT);
    if (kick > 0.01) _q.multiply(_hq.setFromAxisAngle(_v.set(1, 0, 0), -0.1 * kick));
    model.quaternion.copy(_q);
    model.position.copy(_h).sub(_v.fromArray(SHIELD_HANDLE).applyQuaternion(_q));
    const arms = this.packArms;
    if (!arms) {
      if (!this._packArmsReady && performance.now() >= this._packArmsRetryAt) this.ensurePackArms();
      model.userData.strap.visible = false;
      return false;
    }
    this._shieldArms = arms;
    if (arms.root.parent !== this.camera) this.camera.add(arms.root);
    arms.root.visible = true;
    arms.bones.get('RightShoulder').scale.setScalar(1);
    this.camera.updateMatrixWorld(true);
    this.placeInteractShoulders(arms, bx, by - 0.35 * low);
    // El derecho no se usa: encogido en su hombro, detrás de la cámara
    arms.bones.get('RightShoulder').scale.setScalar(1e-4);
    const b = arms.bones;
    const hand = arms.leftHand;
    this.camera.getWorldQuaternion(_camQ);
    // Del codo (abajo y fuera del hombro) al asa, en el marco del escudo en el mundo
    const shQ = _q.premultiply(_camQ);
    this.camera.localToWorld(_w.copy(_h));
    _e.set(-0.36, -0.5, -0.1);
    this.camera.localToWorld(_e);
    shieldFistFrame(shQ, _v.subVectors(_w, _e), _hq);
    const grip = _hq;
    arms.handFromGrip('Left', grip, _q);
    arms.wristFor('L', _w, _q, _e);
    extendReach(b, 'Left', hand, _e, MAX_REACH);
    solveTwoBoneIK(b.get('LeftArm'), b.get('LeftForeArm'), hand, _e, 1);
    swingElbowToPole(b.get('LeftArm'), b.get('LeftForeArm'), hand, this.camera.localToWorld(_v.fromArray(POLE)), 1);
    arms.setHandWorldQuat(hand, _q);
    arms.setGrip('relaxed', 'grip', this._dt || 1 / 60);
    // La correa alrededor del antebrazo
    arms.root.updateMatrixWorld(true);
    model.updateMatrixWorld(true);
    _m.copy(model.matrixWorld).invert();
    b.get('LeftForeArm').getWorldPosition(_v).applyMatrix4(_m);
    hand.getWorldPosition(_w).applyMatrix4(_m);
    fitShieldStrap(model, _v, _w, 0.045);
    return true;
  }
};
