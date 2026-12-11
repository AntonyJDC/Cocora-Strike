// client/js/player/tpHolster.js
// Armas guardadas en el cuerpo en tercera persona (soldierAvatar.js; también lo que ven los demás): las que el jugador
// lleva y no tiene en la mano. Las largas y pesadas a la espalda en diagonal (la boca sobre el hombro izquierdo), la
// pistola o el revólver en la funda del muslo derecho y el machete o el cuchillo en el cinto, a la izquierda.
//
// Se usa el mismo modelo de la ranura (weapons[id] del avatar, sin copias): al guardarla pasa del puño a su sitio, un
// grupo fijo colgado de un hueso (espalda: Spine, el del pecho, que lleva la mochila; muslo: RightUpLeg; cinto: Hips). Dónde va cada sitio se mide UNA vez
// por cuerpo en su malla con piel (measureHolsterFit: la espalda con la mochila, el muslo con el vestido...), así no
// atraviesa a ningún personaje. Nada por fotograma: solo al cambiar de arma o lo que se lleva.
import * as THREE from 'three';

/** Sitio de cada arma en el cuerpo (null: no se ve guardada; los explosivos van en el chaleco). */
export const HOLSTER_SPOT_OF = Object.freeze({
  fists: 'belt',
  pistol: 'thigh',
  revolver: 'thigh',
  smg: 'back',
  assault_rifle: 'back',
  rifle: 'back',
  shotgun: 'back',
  sniper: 'back',
  lmg_m60: 'back',
  hmg_m2: 'back',
  rocket_launcher: 'back',
  javelin: 'back',
  mortar_60mm: 'back',
  tatuco: 'back',
  throwable: null
});
export const HOLSTER_SPOTS = Object.freeze(['back', 'thigh', 'belt']);
/** Orden de preferencia si se llevan varias para el mismo sitio (solo se ve una por sitio). */
export const HOLSTER_ORDER = Object.freeze(['assault_rifle', 'rifle', 'smg', 'shotgun', 'sniper', 'lmg_m60', 'rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco', 'hmg_m2', 'pistol', 'revolver', 'fists']);

/** @param {string} id */
export function holsterSpotOf(id) {
  return HOLSTER_SPOT_OF[id] ?? null;
}

/**
 * Qué arma va en cada sitio: la primera de HOLSTER_ORDER que se lleva y no está en la mano. El machete se lleva siempre.
 * Escribe en `out` (sin asignar) { back, thigh, belt } (id o null).
 * @param {(id: string) => boolean} owns
 * @param {string} active arma en la mano
 * @param {{ back: string | null, thigh: string | null, belt: string | null }} out
 */
export function pickHolstered(owns, active, out) {
  out.back = out.thigh = out.belt = null;
  for (let i = 0; i < HOLSTER_ORDER.length; i++) {
    const id = HOLSTER_ORDER[i];
    if (id === active || !(id === 'fists' || owns(id))) continue;
    const spot = HOLSTER_SPOT_OF[id];
    if (spot && out[spot] === null) out[spot] = id;
  }
  return out;
}

/**
 * Sitio guardado visible en este estado: la espalda no se dibuja sentado (atravesaría el respaldo) ni con el paracaídas
 * abierto (los tirantes y el arnés); lejos (animación a saltos: animLod.js) no se dibuja ninguno.
 * @param {string} spot
 * @param {{ seated: boolean, parachute: boolean, far: boolean, faded: boolean }} s
 */
export function holsterShown(spot, s) {
  if (s.far || s.faded) return false;
  if (spot === 'back') return !s.seated && !s.parachute;
  return true;
}

// --------------------------------------------------------------------------------------------------- medida del cuerpo
/** Margen (m) entre la superficie del cuerpo y el arma guardada. */
const GAP = 0.015;
/** Inclinación del arma a la espalda (rad desde la vertical, la boca hacia el hombro izquierdo). */
const BACK_TILT = 0.45;
/** Media anchura (m) de un arma larga de lado: su centro queda esto más afuera de la espalda. */
const BACK_HALF = 0.035;
/** Machete y cuchillo en el cinto: la hoja hacia abajo y algo atrás (rad desde la vertical). */
const BELT_TILT = 0.22;

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

/**
 * Sitios de las armas guardadas de un cuerpo con piel en su pose de reposo (la plantilla, antes de clonarla): para cada
 * sitio el hueso y la transformación local respecto a él (en sus unidades). La espalda va sobre la parte más saliente
 * de la espalda a la altura del pecho (mochila incluida), el muslo por fuera del muslo derecho (y del vestido o la
 * falda) y el cinto por fuera de la cadera izquierda. null si al cuerpo le faltan huesos.
 * @param {THREE.Object3D} scene plantilla (sin escalar: el avatar la escala con `scale`)
 * @param {number} scale metros por unidad de la plantilla
 * @returns {Record<string, { bone: string, pos: THREE.Vector3, quat: THREE.Quaternion }> | null}
 */
export function measureHolsterFit(scene, scale) {
  const bones = new Map();
  scene.traverse((o) => { if (/** @type {any} */ (o).isBone) bones.set(o.name, o); });
  const hips = bones.get('Hips');
  // (el arma va con el hueso del pecho, como la mochila: con Spine01 se separaba de ella cuerpo a tierra)
  const spine = bones.get('Spine') || bones.get('Spine01') || bones.get('Spine02');
  const mid = bones.get('Spine01') || spine;
  const thigh = bones.get('RightUpLeg');
  const thighL = bones.get('LeftUpLeg');
  if (!hips || !spine || !thigh || !thighL) return null;
  scene.updateMatrixWorld(true);
  const m = (x) => x / scale; // metros → unidades de la plantilla
  const yS = (spine.getWorldPosition(_v).y + mid.getWorldPosition(_v).y) / 2;
  const yH = hips.getWorldPosition(_v).y;
  const yT = thigh.getWorldPosition(_v).y;
  // (la mochila puede ir pesada en los hombros o el cuello: cuenta todo menos los brazos y las manos)
  const ARM = /Arm|Hand|Shoulder/;
  const backBand = [yS - m(0.12), yS + m(0.12)];
  const thighBand = [yT - m(0.3), yT - m(0.06)];
  const hipBand = [yH - m(0.07), yH + m(0.05)];
  let backZ = Infinity;
  let thighX = Infinity;
  let thighZ = 0;
  let thighN = 0;
  let hipX = -Infinity;
  let hipN = 0;
  let hipBackZ = Infinity;
  scene.traverse((o) => {
    const mesh = /** @type {any} */ (o);
    if (!mesh.isSkinnedMesh) return;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    if (!position || !skinIndex || !skinWeight) return;
    const names = mesh.skeleton.bones.map((b) => b.name);
    for (let i = 0; i < position.count; i++) {
      let best = -1;
      let bw = 0;
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (w > bw) { bw = w; best = skinIndex.getComponent(i, k); }
      }
      const name = names[best];
      _v.fromBufferAttribute(position, i);
      mesh.applyBoneTransform(i, _v);
      _v.applyMatrix4(_m.copy(mesh.matrixWorld));
      if (!ARM.test(name) && _v.y > backBand[0] && _v.y < backBand[1] && Math.abs(_v.x) < m(0.14)) backZ = Math.min(backZ, _v.z);
      if (name === 'RightUpLeg' && _v.y > thighBand[0] && _v.y < thighBand[1]) {
        thighX = Math.min(thighX, _v.x);
        thighZ += _v.z;
        thighN++;
      }
      if ((name === 'Hips' || name === 'LeftUpLeg') && _v.y > hipBand[0] && _v.y < hipBand[1] && _v.x > 0) {
        hipX = Math.max(hipX, _v.x);
        hipN++;
        hipBackZ = Math.min(hipBackZ, _v.z);
      }
    }
  });
  if (!Number.isFinite(backZ) || !thighN || !hipN) return null;
  thighZ /= thighN;
  const out = {};
  const place = (spot, bone, x, y, z, xAxis, yAxis, zAxis) => {
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis.normalize()));
    bone.updateMatrixWorld(true);
    const local = bone.worldToLocal(new THREE.Vector3(x, y, z));
    const qb = bone.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q);
    out[spot] = { bone: bone.name, pos: local, quat: qb };
  };
  // Espalda: el arma de lado contra la espalda, la boca arriba hacia el hombro izquierdo (+X), centrada en el pecho
  const s = Math.sin(BACK_TILT);
  const c = Math.cos(BACK_TILT);
  place('back', spine, m(0.02), yS, backZ - m(GAP + BACK_HALF), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-c, s, 0), new THREE.Vector3(s, c, 0));
  // Muslo derecho por fuera: la empuñadura arriba (a la altura de la cadera), la boca hacia abajo, el lomo al frente
  place('thigh', thigh, thighX - m(GAP + 0.02), yT - m(0.02), thighZ - m(0.01), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0));
  // Cinto a la izquierda y atrás (fuera del paso de la mano izquierda): el mango arriba y la hoja hacia abajo y atrás
  const bs = Math.sin(BELT_TILT);
  const bc = Math.cos(BELT_TILT);
  place('belt', hips, hipX - m(0.01), yH + m(0.03), hipBackZ - m(GAP + 0.01), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -bs, bc), new THREE.Vector3(0, -bc, -bs));
  return out;
}

// --------------------------------------------------------------------------------------------------- en el avatar
/** Centro de cada modelo (espacio del arma), medido una vez: el arma a la espalda va centrada. */
const _centers = new WeakMap();
const _box = new THREE.Box3();
const _inv = new THREE.Matrix4();

/** @param {THREE.Object3D} weapon */
function weaponCenter(weapon) {
  let c = _centers.get(weapon);
  if (c) return c;
  weapon.updateMatrixWorld(true);
  _inv.copy(weapon.matrixWorld).invert();
  const box = new THREE.Box3();
  const flash = weapon.userData.muzzleFlash;
  weapon.traverse((o) => {
    const mesh = /** @type {any} */ (o);
    if (!mesh.isMesh || o === flash || o.parent === flash || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    _box.copy(mesh.geometry.boundingBox).applyMatrix4(_m.multiplyMatrices(_inv, mesh.matrixWorld));
    box.union(_box);
  });
  c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  _centers.set(weapon, c);
  return c;
}

/**
 * Sitios de un avatar: un grupo fijo por sitio colgado de su hueso (con la escala que deja el arma en metros).
 * @param {Record<string, { bone: string, pos: THREE.Vector3, quat: THREE.Quaternion }> | null} fit measureHolsterFit
 * @param {Map<string, THREE.Object3D>} bones del avatar
 * @returns {{ groups: Record<string, THREE.Group>, held: Record<string, string | null>, shown: Record<string, boolean> } | null}
 */
export function createHolsterRig(fit, bones) {
  if (!fit) return null;
  const groups = {};
  const held = {};
  const shown = {};
  for (const spot of HOLSTER_SPOTS) {
    const f = fit[spot];
    const bone = f && bones.get(f.bone);
    if (!bone) continue;
    const g = new THREE.Group();
    g.name = `holster_${spot}`;
    g.position.copy(f.pos);
    g.quaternion.copy(f.quat);
    bone.add(g);
    bone.updateWorldMatrix(true, false);
    g.scale.setScalar(1 / bone.getWorldScale(_v).x);
    groups[spot] = g;
    held[spot] = null;
    shown[spot] = true;
  }
  return { groups, held, shown };
}

/**
 * Coloca cada arma en su sitio o en la mano (solo cambia lo que cambió). `weapons`: los modelos del avatar; `mount`: el
 * puño (weaponMount); `want` = pickHolstered. Las que salen de un sitio vuelven al puño ocultas (setWeapon decide cuál
 * se ve en la mano); las guardadas se ven.
 * @param {{ groups: Record<string, THREE.Group>, held: Record<string, string | null> }} rig
 * @param {Record<string, THREE.Object3D>} weapons
 * @param {THREE.Object3D} mount
 * @param {{ back: string | null, thigh: string | null, belt: string | null }} want
 * @param {string} active
 */
export function syncHolsters(rig, weapons, mount, want, active) {
  for (const spot of HOLSTER_SPOTS) {
    const g = rig.groups[spot];
    if (!g) continue;
    const id = want[spot];
    const prev = rig.held[spot];
    const pw = prev ? weapons[prev] : null;
    if (prev !== id && pw && pw.parent === g) {
      mount.add(pw);
      pw.visible = prev === active;
    }
    rig.held[spot] = id;
    const w = id ? weapons[id] : null;
    if (!w) continue;
    if (w.parent !== g) {
      g.add(w);
      // La espalda, centrada; el muslo y el cinto, por la empuñadura (el origen del arma)
      if (spot === 'back') w.position.copy(weaponCenter(w)).negate();
      else w.position.set(0, 0, 0);
      w.quaternion.identity();
    }
    w.visible = true;
  }
}
