// client/js/player/tpHolster.js
// Armas guardadas en el cuerpo en tercera persona (soldierAvatar.js; también lo que ven los demás): las que el jugador
// lleva y no tiene en la mano. Las largas y pesadas a la espalda en diagonal (la boca sobre el hombro izquierdo), la
// pistola o el revólver en la funda del muslo derecho y el machete o el cuchillo en el cinto, a la izquierda.
//
// Se usa el mismo modelo de la ranura (weapons[id] del avatar, sin copias): al guardarla pasa del puño a su sitio, un
// grupo fijo colgado de un hueso (espalda: Spine, el del pecho, que lleva la mochila; muslo: RightUpLeg; cinto: LeftUpLeg). Dónde va cada sitio se mide UNA vez
// por cuerpo en su malla con piel (measureHolsterFit: la espalda con la mochila, el muslo con el vestido...), así no
// atraviesa a ningún personaje. Nada por fotograma: solo al cambiar de arma o lo que se lleva.
import * as THREE from 'three';
import { SHIELD_H, SHIELD_W, SHIELD_BACK_SCALE } from './shieldCarry.js';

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
/** Escudo a la espalda (shieldProp.js): su borde de arriba, esto por debajo del cuello (m); media altura y grosor. */
const SHIELD_BELOW_NECK = 0.03;
const SHIELD_HALF_H = (SHIELD_H * SHIELD_BACK_SCALE) / 2;
const SHIELD_HALF_T = 0.018;
/** Media anchura (m) de un arma larga de lado: su centro queda esto más afuera de la espalda. */
const BACK_HALF = 0.035;
/** Machete y cuchillo en el cinto: la hoja hacia abajo y algo atrás (rad desde la vertical). */
const BELT_TILT = 0.22;
/** Hacia dónde mira el sitio del cinto (rad desde la izquierda hacia atrás): detrás del paso de la mano izquierda. */
const BELT_SIDE = 0.45;
/** Tramo del arma que se apoya en el cuerpo (m, desde su sitio hacia arriba y hacia abajo) y su media anchura. */
const BACK_REACH = [-0.4, 0.4];
const BELT_REACH = [-0.42, 0.08];
const THIGH_REACH = [-0.06, 0.2];
const THIGH_HALF = 0.015;
const STRIP_HALF = 0.06;
/** Inclinación máxima (pendiente) con que el arma sigue la superficie del cuerpo. */
const HUG_SLOPE = 0.4;

/**
 * Recta que se apoya por fuera en el perfil del cuerpo: `profile` = [t, e] (t a lo largo del arma, e = hasta dónde sale
 * el cuerpo ahí). Devuelve { at0, slope }: la distancia en t = 0 y la pendiente que deja menos hueco sin atravesar
 * ningún punto (el machete sigue la cadera y el muslo; el fusil, la mochila y la cintura).
 * @param {Array<[number, number]>} profile
 * @param {number} [maxSlope]
 */
export function hugProfile(profile, maxSlope = HUG_SLOPE) {
  let best = null;
  for (let i = -10; i <= 10; i++) {
    const slope = (i / 10) * maxSlope;
    let at0 = -Infinity;
    for (const [t, e] of profile) at0 = Math.max(at0, e - slope * t);
    let gap = 0;
    for (const [t, e] of profile) gap += at0 + slope * t - e;
    // A igual hueco, la más recta
    gap += Math.abs(slope) * 0.02 * profile.length;
    if (!best || gap < best.gap) best = { at0, slope, gap };
  }
  return best && Number.isFinite(best.at0) ? { at0: best.at0, slope: best.slope } : null;
}

/**
 * Perfil del cuerpo visto a lo largo de una franja: puntos (metros) a menos de STRIP_HALF de la recta c + t·axis, en
 * tramos de 5 cm; lo que más sale en la dirección `out` (hasta `maxOut`: más allá es tela que cuelga, no cuerpo).
 */
function stripProfile(points, c, axis, out, [t0, t1], half = STRIP_HALF, maxOut = Infinity) {
  const side = new THREE.Vector3().crossVectors(axis, out).normalize();
  const bins = new Map();
  for (let i = 0; i < points.length; i += 3) {
    _v.set(points[i] - c.x, points[i + 1] - c.y, points[i + 2] - c.z);
    const t = _v.dot(axis);
    if (t < t0 || t > t1 || Math.abs(_v.dot(side)) > half) continue;
    const e = Math.min(maxOut, _v.dot(out));
    if (e < 0) continue; // la otra cara del cuerpo
    const k = Math.round(t / 0.05);
    const b = bins.get(k);
    if (!b || e > b[1]) bins.set(k, [t, e]);
  }
  return [...bins.values()];
}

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
  const yS = (spine.getWorldPosition(_v).y + mid.getWorldPosition(_v).y) / 2;
  // (la mochila puede ir pesada en los hombros o el cuello: cuenta todo menos los brazos y las manos)
  const ARM = /Arm|Hand|Shoulder/;
  // Puntos (m) del cuerpo sin los brazos (espalda), sin la pierna derecha (cinto) y del muslo derecho
  const trunk = [];
  const lower = [];
  const thighPts = [];
  // Cuánto de la superficie de cada muslo es de la pierna (pantalón) y cuánto de la cadera (ruana, falda, abrigo)
  const own = { Left: 0, Right: 0 };
  const hipL = thighL.getWorldPosition(new THREE.Vector3());
  const hipR = thigh.getWorldPosition(new THREE.Vector3());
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
      if (!ARM.test(name)) trunk.push(_v.x * scale, _v.y * scale, _v.z * scale);
      if (!ARM.test(name) && name !== 'RightUpLeg' && name !== 'RightLeg') lower.push(_v.x * scale, _v.y * scale, _v.z * scale);
      const soft = name === 'Hips' || name === 'Spine02';
      if (soft || name === 'LeftUpLeg') {
        const dy = (hipL.y - _v.y) * scale;
        if (dy > 0.1 && dy < 0.3 && (_v.x - hipL.x) * scale > 0.05) own.Left += soft ? -1 : 1;
      }
      if (soft || name === 'RightUpLeg') {
        const dy = (hipR.y - _v.y) * scale;
        if (dy > 0.1 && dy < 0.3 && (hipR.x - _v.x) * scale > 0.05) own.Right += soft ? -1 : 1;
      }
      if (name === 'RightUpLeg' || name === 'Hips') thighPts.push(_v.x * scale, _v.y * scale, _v.z * scale);
    }
  });
  const out = {};
  const place = (spot, bone, x, y, z, xAxis, yAxis, zAxis) => {
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis.normalize()));
    bone.updateMatrixWorld(true);
    const local = bone.worldToLocal(new THREE.Vector3(x, y, z));
    const qb = bone.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q);
    out[spot] = { bone: bone.name, pos: local, quat: qb };
  };
  // Apoyada en lo que sobresale del cuerpo a lo largo de una franja: sitio, dirección del arma y normal hacia fuera
  const hug = (points, c, axis, outDir, reach, extra, { half, maxOut, maxSlope } = {}) => {
    const line = hugProfile(stripProfile(points, c, axis, outDir, reach, half, maxOut), maxSlope);
    if (!line) return null;
    const dir = axis.clone().addScaledVector(outDir, line.slope).normalize();
    const n = new THREE.Vector3().crossVectors(new THREE.Vector3().crossVectors(outDir, dir), dir).normalize().negate();
    const p = c.clone().addScaledVector(outDir, line.at0).addScaledVector(n, GAP + extra).divideScalar(scale);
    return { p, dir, n };
  };
  // Espalda: el arma de lado contra la espalda, la boca arriba hacia el hombro izquierdo (+X), centrada en el pecho
  const s = Math.sin(BACK_TILT);
  const c = Math.cos(BACK_TILT);
  const X = mid.getWorldPosition(new THREE.Vector3()).x * scale;
  const Z = mid.getWorldPosition(new THREE.Vector3()).z * scale;
  const back = hug(trunk, new THREE.Vector3(X + 0.02, yS * scale, Z), new THREE.Vector3(s, c, 0), new THREE.Vector3(0, 0, -1), BACK_REACH, BACK_HALF, { maxSlope: 0.18 });
  if (!back) return null;
  // (+X del arma hacia fuera, +Z la boca)
  place('back', spine, back.p.x, back.p.y, back.p.z, back.n, new THREE.Vector3().crossVectors(back.dir, back.n), back.dir);
  // Escudo a la espalda: de pie, centrado, bajo el cuello; y el arma larga por fuera de él, cruzada igual
  const neckY = (bones.get('neck') || spine).getWorldPosition(new THREE.Vector3()).y * scale;
  const plate = hug(trunk, new THREE.Vector3(X, neckY - SHIELD_BELOW_NECK - SHIELD_HALF_H, Z), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), [-SHIELD_HALF_H, SHIELD_HALF_H], SHIELD_HALF_T - GAP, { half: (SHIELD_W * SHIELD_BACK_SCALE) / 2, maxSlope: 0.22 });
  if (plate) {
    const left = new THREE.Vector3().crossVectors(plate.n, plate.dir); // hacia el hombro derecho
    // Borde de arriba del escudo: sobre él se separa la espalda al nadar (liftBack)
    const top = plate.p.clone().addScaledVector(plate.dir, SHIELD_HALF_H / scale);
    spine.updateMatrixWorld(true);
    out.liftTop = spine.worldToLocal(top);
    place('shield', spine, plate.p.x, plate.p.y, plate.p.z, left.clone().negate(), plate.dir.clone(), plate.n.clone());
    const dir = plate.dir.clone().multiplyScalar(c).addScaledVector(new THREE.Vector3(1, 0, 0).addScaledVector(plate.n, -plate.n.x), s).normalize();
    const over = plate.p.clone().addScaledVector(plate.dir, (yS * scale - plate.p.y * scale) / scale).addScaledVector(plate.n, (SHIELD_HALF_T + BACK_HALF) / scale);
    place('backOver', spine, over.x, over.y, over.z, plate.n, new THREE.Vector3().crossVectors(dir, plate.n), dir);
  }
  // Muslo derecho por fuera, a lo largo del muslo: la empuñadura arriba (a la altura de la cadera), la boca hacia abajo,
  // el lomo al frente
  const thighAt = thigh.getWorldPosition(new THREE.Vector3()).multiplyScalar(scale);
  const down = new THREE.Vector3(0, -1, 0);
  const knee = bones.get('RightLeg');
  if (knee) down.copy(knee.getWorldPosition(_v).multiplyScalar(scale)).sub(thighAt).normalize();
  const side = new THREE.Vector3(-1, 0, 0);
  side.addScaledVector(down, -side.dot(down)).normalize();
  const holster = hug(thighPts, thighAt.clone().addScaledVector(down, 0.04), down, side, THIGH_REACH, THIGH_HALF, own.Right >= 0 ? { maxOut: 0.19 } : {});
  if (!holster) return null;
  place('thigh', own.Right >= 0 ? thigh : hips, holster.p.x, holster.p.y, holster.p.z, holster.n.negate(), new THREE.Vector3().crossVectors(holster.dir, holster.n), holster.dir);
  // Cinto a la izquierda y atrás (fuera del paso de la mano izquierda): el mango arriba y la hoja hacia abajo y algo
  // atrás, pegada a la cadera y al muslo (o a la falda)
  const bo = new THREE.Vector3(Math.cos(BELT_SIDE), 0, -Math.sin(BELT_SIDE));
  const up = new THREE.Vector3(0, Math.cos(BELT_TILT), 0).addScaledVector(new THREE.Vector3(Math.sin(BELT_SIDE), 0, Math.cos(BELT_SIDE)), Math.sin(BELT_TILT));
  const hipC = hips.getWorldPosition(new THREE.Vector3()).multiplyScalar(scale);
  const belt = hug(lower, new THREE.Vector3(hipC.x, hipC.y + 0.03, hipC.z), up, bo, BELT_REACH, 0.038, own.Left >= 0 ? { maxOut: 0.26, maxSlope: 0.2 } : { maxSlope: 0.2 });
  if (!belt) return null;
  belt.dir.negate(); // +Z del machete: la punta, hacia abajo
  // (del muslo, como una funda atada a la pierna: colgado de la cadera, al correr el muslo lo atravesaba; sobre una
  // ruana o una falda que no siguen a la pierna, de la cadera)
  place('belt', own.Left >= 0 ? thighL : hips, belt.p.x, belt.p.y, belt.p.z, belt.n, new THREE.Vector3().crossVectors(belt.dir, belt.n), belt.dir);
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
  // Sitio del escudo a la espalda (shieldProp.js) y los dos del arma larga: contra el cuerpo o por fuera del escudo
  const shield = fit.shield && bones.get(fit.shield.bone);
  let shieldGroup = null;
  if (shield) {
    shieldGroup = new THREE.Group();
    shieldGroup.name = 'holster_shield';
    shieldGroup.position.copy(fit.shield.pos);
    shieldGroup.quaternion.copy(fit.shield.quat);
    shield.add(shieldGroup);
    shield.updateWorldMatrix(true, false);
    shieldGroup.scale.setScalar(1 / shield.getWorldScale(_v).x);
  }
  return { groups, held, shown, shield: shieldGroup, backFit: [fit.back, fit.backOver || fit.back], backOver: false, shieldFit: fit.shield || null, lift: 0, liftTop: fit.liftTop || fit.back?.pos };
}

/**
 * El arma larga de la espalda, contra el cuerpo o por fuera del escudo que va debajo.
 * @param {any} rig createHolsterRig
 * @param {boolean} over
 */
export function setBackOverShield(rig, over) {
  if (!rig || rig.backOver === over || !rig.groups.back) return;
  rig.backOver = over;
  const lift = rig.lift;
  rig.lift = NaN; // se vuelve a colocar entero
  liftBack(rig, lift);
}

const _lift = new THREE.Quaternion();
const _liftAxis = new THREE.Vector3(1, 0, 0);
/** Nadando a crol la espalda se arquea: lo que va en ella se separa por abajo (rad). */
export const SWIM_LIFT = 0.42;
/**
 * Separa por abajo lo que va a la espalda (escudo y arma larga) girándolo `angle` rad sobre su borde de arriba.
 * @param {any} rig createHolsterRig
 * @param {number} angle
 */
export function liftBack(rig, angle) {
  if (!rig || Math.abs(rig.lift - angle) < 1e-3 || !rig.liftTop) return;
  rig.lift = angle;
  const top = rig.liftTop;
  for (const [g, f] of [[rig.groups.back, rig.backFit[rig.backOver ? 1 : 0]], [rig.shield, rig.shieldFit]]) {
    if (!g || !f) continue;
    // Eje y borde en el marco del escudo: los dos giran como una pieza
    const base = rig.shieldFit || f;
    _lift.setFromAxisAngle(_v.copy(_liftAxis).applyQuaternion(base.quat), -angle);
    g.quaternion.copy(f.quat).premultiply(_lift);
    g.position.copy(f.pos).sub(top).applyQuaternion(_lift).add(top);
  }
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
