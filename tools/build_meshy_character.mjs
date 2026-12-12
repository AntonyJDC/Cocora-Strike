// tools/build_meshy_character.mjs
// Personaje hecho con Meshy (imagen -> 3D -> rigging automático) -> cuerpo listo para el juego.
//
// El GLB con esqueleto que entrega Meshy (`rigged.glb`) ya tiene la misma armadura de 24 huesos, escala y pose A que
// los cuerpos del Ejército (soldier_selva.glb, …), así que el juego le adapta los clips del soldado sin más
// (client/js/player/clipRetarget.js). Aquí solo se deja como los demás cuerpos:
//   - textura de color a 1024 JPEG, sin mapas de normales ni metal (como las variantes);
//   - sin las animaciones de Meshy (el juego usa las suyas);
//   - dedos añadidos para cerrar la mano sobre el arma (tools/lib/handRig.mjs), salvo con --sin-dedos: en manos de
//     muy pocos vértices (La garra) doblar los nudillos pliega la malla, y es mejor dejar la mano rígida;
//   - manos despegadas de las piernas: el rigging automático a veces pega los dedos al muslo (detachHandsFromLegs);
//   - faldones despegados de los brazos: las colas de un abrigo junto a la mano subían con el brazo (detachSkirtFromArms);
//   - comprimido con meshopt.
//
//   - ropa del tronco y pelo despegados de los brazos: el saco o la cola de caballo subían con el brazo (detachTorsoFromArms);
//     con --mangas-anchas (La Novia) el bajo de las mangas sigue al brazo aunque cuelgue lejos de él;
//   - bajo del saco despegado de los muslos: salía de lado al cruzar la pierna (detachHemFromLegs);
//   - costuras brazo-cuerpo bajo la axila separadas: el brazo fundido al costado tiraba una lámina hasta el muslo (cutArmBodySeams);
//
// Uso: node tools/build_meshy_character.mjs <rigged.glb de Meshy> <salida .glb> [--sin-dedos] [--mangas-anchas]
//   p. ej. node tools/build_meshy_character.mjs meshy_output/personaje-Abelardo/rigged.glb client/assets/models/characters/character_alan.glb
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { addFingerBones } from './lib/handRig.mjs';

const TEXTURE_SIZE = 1024;

/**
 * Exportación de Meshy con nombres de Mixamo («mixamorig:Spine»…): mismos 24 huesos y jerarquía que los cuerpos del
 * juego, con otros nombres. La columna va al revés: Mixamo cuenta desde la cadera (Spine, Spine1, Spine2) y el juego
 * desde el cuello (Spine02 junto a la cadera, luego Spine01 y Spine).
 */
const MIXAMO_NAMES = Object.freeze({ Spine: 'Spine02', Spine1: 'Spine01', Spine2: 'Spine', Neck: 'neck', HeadTop_End: 'head_end' });
export function normalizeMixamoNames(root) {
  let renamed = 0;
  for (const node of root.listNodes()) {
    const m = /^mixamorig\d*:(.+)$/.exec(node.getName());
    if (!m) continue;
    node.setName(MIXAMO_NAMES[m[1]] ?? m[1]);
    renamed++;
  }
  return renamed;
}

/**
 * Imagen -> JPEG cuadrado de TEXTURE_SIZE. En un proceso aparte: @gltf-transform/functions carga otra versión de
 * sharp (vía ndarray-pixels) y las dos libvips no conviven en el mismo proceso.
 * @param {Uint8Array} image
 */
function toJpeg(image) {
  const code = `const sharp=require('sharp');const c=[];process.stdin.on('data',d=>c.push(d)).on('end',async()=>{` +
    `process.stdout.write(await sharp(Buffer.concat(c)).resize(${TEXTURE_SIZE},${TEXTURE_SIZE}).jpeg({quality:82}).toBuffer())})`;
  return new Uint8Array(execFileSync(process.execPath, ['-e', code], { input: Buffer.from(image), maxBuffer: 64 << 20 }));
}

/**
 * Despega las manos de las piernas. En la pose de enlace Meshy deja la mano junto al muslo y su rigging automático a
 * veces reparte el peso de los dedos entre LeftHand y LeftUpLeg (La garra): al mover el brazo los dedos se quedan
 * estirados hacia la pierna y la mano parece larguísima. Cada vértice con peso de una mano y de una pierna (o la
 * cadera) pasa entero al hueso más cercano: la mano (segmento muñeca -> muñeca + HAND_LEN en la dirección del
 * antebrazo) o la pierna (segmento cadera -> rodilla).
 * @param {import('@gltf-transform/core').Document} doc
 */
function detachHandsFromLegs(doc) {
  const HAND_LEN = 0.22;
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const idx = (name) => joints.findIndex((j) => j.getName() === name);
  const at = (i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert());
  const segDist = (p, a, b) => new THREE.Line3(a, b).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
  const LEG = /^(Left|Right)(UpLeg|Leg)$|^Hips$/;
  const legs = joints.map((j, i) => (LEG.test(j.getName()) ? i : -1)).filter((i) => i >= 0);
  const legSeg = new Map(legs.map((i) => {
    const name = joints[i].getName();
    // Muslo: cadera -> rodilla; pierna: rodilla -> tobillo; la cadera, un punto
    const child = name.endsWith('UpLeg') ? name.replace(/UpLeg$/, 'Leg') : name.replace(/Leg$/, 'Foot');
    const a = at(i);
    return [i, [a, idx(child) >= 0 ? at(idx(child)) : a]];
  }));
  const hands = new Map();
  for (const side of ['Left', 'Right']) {
    const h = idx(`${side}Hand`);
    const f = idx(`${side}ForeArm`);
    const wrist = at(h);
    hands.set(h, [wrist, wrist.clone().add(wrist.clone().sub(at(f)).normalize().multiplyScalar(HAND_LEN))]);
  }
  let fixed = 0;
  const p = new THREE.Vector3();
  const jj = [];
  const ww = [];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION');
      const J = prim.getAttribute('JOINTS_0');
      const W = prim.getAttribute('WEIGHTS_0');
      if (!P || !J || !W) continue;
      for (let v = 0; v < P.getCount(); v++) {
        J.getElement(v, jj);
        W.getElement(v, ww);
        const hand = jj.find((j, k) => ww[k] > 0 && hands.has(j));
        const legW = jj.reduce((s, j, k) => s + (legSeg.has(j) ? ww[k] : 0), 0);
        if (hand === undefined || legW <= 0) continue;
        p.fromArray(P.getElement(v, []));
        const dHand = segDist(p, ...hands.get(hand));
        let leg = -1;
        let dLeg = Infinity;
        for (let k = 0; k < 4; k++) {
          if (ww[k] > 0 && legSeg.has(jj[k])) {
            const d = segDist(p, ...legSeg.get(jj[k]));
            if (d < dLeg) [dLeg, leg] = [d, jj[k]];
          }
        }
        // Gana el hueso más cercano; el otro lado pierde su peso (el antebrazo, si lo hay, se queda como estaba)
        const toHand = dHand <= dLeg;
        const keep = jj.map((j, k) => (toHand ? !legSeg.has(j) : !hands.has(j)) ? ww[k] : 0);
        const moved = 1 - keep.reduce((a, b) => a + b, 0);
        const target = toHand ? hand : leg;
        const k0 = jj.indexOf(target);
        keep[k0] += moved;
        W.setElement(v, keep);
        fixed++;
      }
    }
  }
  return fixed;
}

/**
 * Despega de los brazos los faldones (frac, gabardina, falda). En la pose A las colas del abrigo cuelgan junto a las
 * manos y el rigging automático les da peso del brazo (La Maga): al apuntar, un trozo del faldón sube con el brazo como
 * una tabla. Cada vértice por debajo de la cintura (el hueso Spine02) con peso de un hueso del brazo y más cerca del
 * tronco o de una pierna que de ese brazo (segmentos hombro -> codo -> muñeca -> punta de la mano), o a más de
 * ARM_RADIUS de él, pasa ese peso al hueso de tronco o pierna más cercano. La mano y la manga quedan como estaban: están pegadas a su hueso.
 * @param {import('@gltf-transform/core').Document} doc
 */
function detachSkirtFromArms(doc, { wideSleeves = false } = {}) {
  const HAND_LEN = 0.22;
  const ARM_RADIUS = 0.12;
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const idx = (name) => joints.findIndex((j) => j.getName() === name);
  const at = (i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert());
  const segDist = (p, a, b) => new THREE.Line3(a, b).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
  const seg = (from, to) => [at(idx(from)), at(idx(to))];
  // Brazo: cada hueso con su segmento (la mano, de la muñeca hacia fuera en la dirección del antebrazo)
  const arm = new Map();
  for (const s of ['Left', 'Right']) {
    if (idx(`${s}Hand`) < 0 || idx(`${s}ForeArm`) < 0 || idx(`${s}Arm`) < 0) continue;
    const wrist = at(idx(`${s}Hand`));
    arm.set(idx(`${s}Arm`), seg(`${s}Arm`, `${s}ForeArm`));
    arm.set(idx(`${s}ForeArm`), seg(`${s}ForeArm`, `${s}Hand`));
    arm.set(idx(`${s}Hand`), [wrist, wrist.clone().add(wrist.clone().sub(at(idx(`${s}ForeArm`))).normalize().multiplyScalar(HAND_LEN))]);
    if (idx(`${s}Shoulder`) >= 0) arm.set(idx(`${s}Shoulder`), seg(`${s}Shoulder`, `${s}Arm`));
  }
  // Tronco bajo y piernas, a los que pasa el peso
  const body = new Map();
  const addBody = (from, to) => { if (idx(from) >= 0 && idx(to) >= 0) body.set(idx(from), seg(from, to)); };
  addBody('Hips', 'Spine02');
  addBody('Spine02', 'Spine01');
  for (const s of ['Left', 'Right']) {
    addBody(`${s}UpLeg`, `${s}Leg`);
    addBody(`${s}Leg`, `${s}Foot`);
  }
  if (!arm.size || !body.size || idx('Spine02') < 0) return 0;
  const waistY = at(idx('Spine02')).y;
  let fixed = 0;
  const p = new THREE.Vector3();
  const jj = [];
  const ww = [];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION');
      const J = prim.getAttribute('JOINTS_0');
      const W = prim.getAttribute('WEIGHTS_0');
      if (!P || !J || !W) continue;
      for (let v = 0; v < P.getCount(); v++) {
        J.getElement(v, jj);
        W.getElement(v, ww);
        if (!jj.some((j, k) => ww[k] > 0 && arm.has(j))) continue;
        p.fromArray(P.getElement(v, []));
        if (p.y > waistY) continue;
        let dArm = Infinity;
        for (let k = 0; k < 4; k++) if (ww[k] > 0 && arm.has(jj[k])) dArm = Math.min(dArm, segDist(p, ...arm.get(jj[k])));
        let target = -1;
        let dBody = Infinity;
        for (const [b, s] of body) {
          const d = segDist(p, ...s);
          if (d < dBody) [dBody, target] = [d, b];
        }
        // La manga y la mano quedan a pocos cm de su hueso (< 8 cm en La Maga); el faldón, mucho más lejos. Las mangas
        // anchas (La Novia) cuelgan más allá de ARM_RADIUS: con wideSleeves solo se despega lo que está más cerca del
        // cuerpo que del brazo (si no, el bajo de la manga se queda en la cadera y se estira como una lámina)
        if (dBody >= dArm && (wideSleeves || dArm <= ARM_RADIUS)) continue;
        // El peso de los huesos del brazo pasa al hueso del tronco o pierna más cercano (en su ranura, si ya la tenía)
        const keep = jj.map((j, k) => (arm.has(j) ? 0 : ww[k]));
        const moved = 1 - keep.reduce((a, b) => a + b, 0);
        let k0 = jj.indexOf(target);
        if (k0 < 0) k0 = keep.findIndex((w) => w === 0);
        jj[k0] = target;
        keep[k0] += moved;
        J.setElement(v, jj);
        W.setElement(v, keep);
        fixed++;
      }
    }
  }
  return fixed;
}

/**
 * Despega del brazo la ropa del tronco y el pelo. El rigging automático de Meshy da peso del brazo a vértices del pecho,
 * la espalda y el costado (el saco de la Ejecutiva) o a la cola de caballo que cae sobre el hombro (la Operadora): al
 * levantar el brazo esa ropa sube con él y se estira. Cada vértice por encima de la cintura con peso del brazo o el
 * antebrazo y a más de ARM_KEEP de ese hueso pasa ese peso:
 *   - a la cabeza, si también tiene peso de la cabeza o el cuello (pelo: la piel del hombro no mezcla cabeza y brazo);
 *   - al hueso del tronco o la cabeza más cercano, si está más cerca de la superficie del tronco (su eje menos
 *     TORSO_R) que de la del brazo (su hueso menos ARM_R).
 * La manga queda pegada a su hueso (a pocos cm) y no cambia.
 * @param {import('@gltf-transform/core').Document} doc
 */
function detachTorsoFromArms(doc) {
  const ARM_KEEP = 0.09;
  const ARM_R = 0.05;
  const TORSO_R = 0.12;
  const HEAD_LEN = 0.22;
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const idx = (name) => joints.findIndex((j) => j.getName() === name);
  const at = (i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert());
  const segDist = (p, a, b) => new THREE.Line3(a, b).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
  const arm = new Map();
  for (const s of ['Left', 'Right']) {
    if (idx(`${s}Hand`) < 0 || idx(`${s}ForeArm`) < 0 || idx(`${s}Arm`) < 0) continue;
    arm.set(idx(`${s}Arm`), [at(idx(`${s}Arm`)), at(idx(`${s}ForeArm`))]);
    arm.set(idx(`${s}ForeArm`), [at(idx(`${s}ForeArm`)), at(idx(`${s}Hand`))]);
  }
  const body = new Map();
  const chain = ['Hips', 'Spine02', 'Spine01', 'Spine', 'neck', 'Head'].filter((n) => idx(n) >= 0);
  for (let k = 0; k + 1 < chain.length; k++) body.set(idx(chain[k]), [at(idx(chain[k])), at(idx(chain[k + 1]))]);
  if (idx('Head') >= 0) {
    const head = at(idx('Head'));
    body.set(idx('Head'), [head, head.clone().add(new THREE.Vector3(0, HEAD_LEN, 0))]);
  }
  if (!arm.size || body.size < 3 || idx('Spine02') < 0 || idx('Head') < 0) return 0;
  const headBones = new Set(['Head', 'neck'].map(idx).filter((i) => i >= 0));
  const waistY = at(idx('Spine02')).y;
  let fixed = 0;
  const p = new THREE.Vector3();
  const jj = [];
  const ww = [];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION');
      const J = prim.getAttribute('JOINTS_0');
      const W = prim.getAttribute('WEIGHTS_0');
      if (!P || !J || !W) continue;
      for (let v = 0; v < P.getCount(); v++) {
        J.getElement(v, jj);
        W.getElement(v, ww);
        if (!jj.some((j, k) => ww[k] > 0 && arm.has(j))) continue;
        p.fromArray(P.getElement(v, []));
        if (p.y <= waistY) continue;
        let dArm = Infinity;
        for (let k = 0; k < 4; k++) if (ww[k] > 0 && arm.has(jj[k])) dArm = Math.min(dArm, segDist(p, ...arm.get(jj[k])));
        if (dArm <= ARM_KEEP) continue;
        let target = -1;
        if (jj.some((j, k) => ww[k] >= 0.05 && headBones.has(j))) target = idx('Head');
        else {
          let dBody = Infinity;
          for (const [b, s] of body) {
            const d = segDist(p, ...s);
            if (d < dBody) [dBody, target] = [d, b];
          }
          if (dBody - TORSO_R >= dArm - ARM_R) continue;
        }
        const keep = jj.map((j, k) => (arm.has(j) ? 0 : ww[k]));
        const moved = 1 - keep.reduce((a, b) => a + b, 0);
        let k0 = jj.indexOf(target);
        if (k0 < 0) k0 = keep.findIndex((w) => w === 0);
        jj[k0] = target;
        keep[k0] += moved;
        J.setElement(v, jj);
        W.setElement(v, keep);
        fixed++;
      }
    }
  }
  return fixed;
}

/**
 * Despega de los muslos el bajo del saco o la chaqueta. Meshy da peso del muslo a la tela que cuelga sobre la cadera (el
 * saco de la Ejecutiva): al cruzar o levantar la pierna ese borde sale de lado como un faldón. En la franja de la cadera
 * (de HEM_BELOW bajo la articulación del muslo hasta la cintura), cada vértice con peso del muslo a más de LEG_KEEP de
 * su hueso (el pantalón va a unos 8 cm; el saco, a 12-16) pasa ese peso a la cadera (Hips).
 * @param {import('@gltf-transform/core').Document} doc
 */
function detachHemFromLegs(doc) {
  const LEG_KEEP = 0.11;
  const HEM_BELOW = 0.15;
  const BLEND = 0.04;
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const idx = (name) => joints.findIndex((j) => j.getName() === name);
  const at = (i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert());
  const segDist = (p, a, b) => new THREE.Line3(a, b).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
  const legs = new Map();
  for (const s of ['Left', 'Right']) {
    if (idx(`${s}UpLeg`) >= 0 && idx(`${s}Leg`) >= 0) legs.set(idx(`${s}UpLeg`), [at(idx(`${s}UpLeg`)), at(idx(`${s}Leg`))]);
  }
  const hips = idx('Hips');
  if (legs.size < 2 || hips < 0 || idx('Spine02') < 0) return 0;
  const hipY = Math.min(...[...legs.values()].map(([a]) => a.y));
  const fromY = hipY - HEM_BELOW;
  const toY = at(idx('Spine02')).y;
  let fixed = 0;
  const p = new THREE.Vector3();
  const jj = [];
  const ww = [];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION');
      const J = prim.getAttribute('JOINTS_0');
      const W = prim.getAttribute('WEIGHTS_0');
      if (!P || !J || !W) continue;
      for (let v = 0; v < P.getCount(); v++) {
        J.getElement(v, jj);
        W.getElement(v, ww);
        if (!jj.some((j, k) => ww[k] > 0 && legs.has(j))) continue;
        p.fromArray(P.getElement(v, []));
        if (p.y < fromY || p.y > toY) continue;
        let dLeg = Infinity;
        for (let k = 0; k < 4; k++) if (ww[k] > 0 && legs.has(jj[k])) dLeg = Math.min(dLeg, segDist(p, ...legs.get(jj[k])));
        if (dLeg <= LEG_KEEP) continue;
        // Paso gradual (en distancia y en el borde de abajo de la franja): sin un corte donde la tela empieza a seguir al muslo
        const t = Math.min(1, (dLeg - LEG_KEEP) / BLEND) * Math.min(1, (p.y - fromY) / BLEND);
        const keep = jj.map((j, k) => (legs.has(j) ? ww[k] * (1 - t) : ww[k]));
        const moved = 1 - keep.reduce((a, b) => a + b, 0);
        let k0 = jj.indexOf(hips);
        if (k0 < 0 || keep[k0] === 0 && ww[k0] === 0) k0 = keep.indexOf(Math.min(...keep));
        if (jj[k0] !== hips) {
          keep[k0] = 0;
          jj[k0] = hips;
        }
        keep[k0] += moved;
        const sum = keep.reduce((a, b) => a + b, 0);
        J.setElement(v, jj);
        W.setElement(v, keep.map((w) => w / sum));
        fixed++;
      }
    }
  }
  return fixed;
}

/**
 * Corta las costuras brazo-cuerpo bajo la axila. Meshy funde en una sola malla el brazo que en la pose A cae pegado al
 * costado (el saco de la Ejecutiva): hay vértices con peso del antebrazo y de la cadera o el muslo a la vez, y
 * triángulos con un vértice de cada lado. Al levantar el brazo se estiran en una lámina desde el codo hasta el muslo.
 * Por debajo de la axila (ARMPIT_DROP bajo el hombro), donde un brazo de verdad no se une al cuerpo:
 *   - cada vértice con peso del brazo más cerca de la superficie del cuerpo (eje de la cadera o la pierna menos su radio)
 *     que de la del brazo (su hueso menos ARM_R) pasa entero al cuerpo: es la cadera que tapaba la mano;
 *   - cada vértice con peso del brazo (brazo, antebrazo, mano o dedos) y del tronco bajo o las piernas se queda entero
 *     con el lado que más pesa;
 *   - los triángulos que mezclan un vértice del brazo con otro del tronco bajo o las piernas pasan al cuerpo: sus
 *     vértices del brazo se duplican con el peso y el color del vértice del cuerpo. El brazo se despega y el costado que tapaba
 *     queda cerrado (borrarlos dejaba huecos en el saco).
 * @param {import('@gltf-transform/core').Document} doc
 */
function cutArmBodySeams(doc) {
  const ARMPIT_DROP = 0.1;
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const names = joints.map((j) => j.getName());
  const at = (i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert());
  const armJoints = ['LeftArm', 'RightArm'].map((n) => names.indexOf(n)).filter((i) => i >= 0);
  if (armJoints.length < 2) return { moved: 0, split: 0, seamTris: 0 };
  const armpitY = Math.min(...armJoints.map((i) => at(i).y)) - ARMPIT_DROP;
  const ARM = /^(Left|Right)(Arm|ForeArm|Hand)/;
  const BODY = /^(Hips|Spine02|Spine01|(Left|Right)(UpLeg|Leg))$/;
  const ARM_R = 0.045;
  const HAND_LEN = 0.2;
  const segDist = (q, a, b) => new THREE.Line3(a, b).closestPointToPoint(q, true, new THREE.Vector3()).distanceTo(q);
  const idx = (n) => names.indexOf(n);
  // Segmentos del brazo (los dedos cuentan como la mano) y del cuerpo con su radio
  const armSeg = new Map();
  const bodySeg = new Map();
  for (const s of ['Left', 'Right']) {
    const [arm, fore, hand] = ['Arm', 'ForeArm', 'Hand'].map((n) => idx(s + n));
    if (arm < 0 || fore < 0 || hand < 0) continue;
    const wrist = at(hand);
    const tip = wrist.clone().add(wrist.clone().sub(at(fore)).normalize().multiplyScalar(HAND_LEN));
    armSeg.set(arm, [at(arm), at(fore)]);
    armSeg.set(fore, [at(fore), wrist]);
    names.forEach((n, i) => { if (n.startsWith(`${s}Hand`)) armSeg.set(i, [wrist, tip]); });
    const [up, leg, foot] = ['UpLeg', 'Leg', 'Foot'].map((n) => idx(s + n));
    if (up >= 0 && leg >= 0) bodySeg.set(up, [at(up), at(leg), 0.085]);
    if (leg >= 0 && foot >= 0) bodySeg.set(leg, [at(leg), at(foot), 0.06]);
  }
  if (idx('Hips') >= 0 && idx('Spine02') >= 0) bodySeg.set(idx('Hips'), [at(idx('Hips')), at(idx('Spine02')), 0.12]);
  if (idx('Spine02') >= 0 && idx('Spine01') >= 0) bodySeg.set(idx('Spine02'), [at(idx('Spine02')), at(idx('Spine01')), 0.12]);
  const p = new THREE.Vector3();
  let removed = 0;
  let split = 0;
  let moved = 0;
  const jj = [];
  const ww = [];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION');
      const J = prim.getAttribute('JOINTS_0');
      const W = prim.getAttribute('WEIGHTS_0');
      const I = prim.getIndices();
      if (!P || !J || !W || !I) continue;
      const kind = new Int8Array(P.getCount());
      const low = new Uint8Array(P.getCount());
      for (let v = 0; v < P.getCount(); v++) {
        J.getElement(v, jj);
        W.getElement(v, ww);
        if (P.getElement(v, [])[1] < armpitY) {
          // Más cerca de la superficie del cuerpo que de la del brazo: es el cuerpo que el brazo o la mano tapaban
          p.fromArray(P.getElement(v, []));
          let dArm = Infinity;
          for (let k = 0; k < 4; k++) if (ww[k] > 0 && armSeg.has(jj[k])) dArm = Math.min(dArm, segDist(p, ...armSeg.get(jj[k])));
          if (dArm < Infinity) {
            let target = -1;
            let dBody = Infinity;
            for (const [b, [a, c, r]] of bodySeg) {
              const d = segDist(p, a, c) - r;
              if (d < dBody) [dBody, target] = [d, b];
            }
            if (dBody < dArm - ARM_R) {
              jj.fill(target);
              ww.fill(0);
              ww[0] = 1;
              J.setElement(v, jj);
              W.setElement(v, ww);
              moved++;
            }
          }
          const armW = jj.reduce((a, j, k) => a + (ARM.test(names[j] || '') ? ww[k] : 0), 0);
          const bodyW = jj.reduce((a, j, k) => a + (BODY.test(names[j] || '') ? ww[k] : 0), 0);
          if (armW > 0 && bodyW > 0) {
            const drop = bodyW >= armW ? ARM : BODY;
            for (let k = 0; k < 4; k++) if (drop.test(names[jj[k]] || '')) ww[k] = 0;
            const sum = ww.reduce((a, b) => a + b, 0);
            W.setElement(v, ww.map((w) => w / sum));
            split++;
          }
        }
        const dom = names[jj[ww.indexOf(Math.max(...ww))]] || '';
        kind[v] = ARM.test(dom) ? 1 : BODY.test(dom) ? 2 : 0;
        low[v] = P.getElement(v, [])[1] < armpitY ? 1 : 0;
      }
      // Vértices del brazo en una costura: un duplicado con el peso del cuerpo para el triángulo de la costura
      const dupOf = new Map();
      const dupSkin = [];
      const index = Array.from(I.getArray());
      for (let t = 0; t < index.length; t += 3) {
        const tri = index.slice(t, t + 3);
        if (!(tri.every((v) => low[v]) && tri.some((v) => kind[v] === 1) && tri.some((v) => kind[v] === 2))) continue;
        const bodyV = tri.find((v) => kind[v] === 2);
        for (let c = 0; c < 3; c++) {
          const v = tri[c];
          if (kind[v] !== 1) continue;
          if (!dupOf.has(v)) {
            dupOf.set(v, P.getCount() + dupOf.size);
            dupSkin.push([v, bodyV]);
          }
          index[t + c] = dupOf.get(v);
        }
        removed++;
      }
      if (!dupOf.size) continue;
      const n = P.getCount();
      for (const sem of prim.listSemantics()) {
        const acc = prim.getAttribute(sem);
        const size = acc.getElementSize();
        const src = acc.getArray();
        const arr = new src.constructor(src.length + dupSkin.length * size);
        arr.set(src);
        dupSkin.forEach(([v, bodyV], k) => {
          // Peso y color (UV) del cuerpo: la costura es la tela del costado, no la manga ni el puño
          const from = /^(JOINTS|WEIGHTS|TEXCOORD|COLOR)_/.test(sem) ? bodyV : v;
          arr.set(src.subarray(from * size, from * size + size), (n + k) * size);
        });
        acc.setArray(arr);
      }
      const IndexArray = n + dupSkin.length > 65535 ? Uint32Array : I.getArray().constructor;
      I.setArray(new IndexArray(index));
    }
  }
  return { moved, split, seamTris: removed };
}

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/**
 * @param {string} src rigged.glb de Meshy
 * @param {string} out GLB del juego
 * @param {{ fingers?: boolean }} [opts] fingers: false deja las manos sin huesos de dedos
 */
export async function buildMeshyCharacter(src, out, { fingers: withFingers = true, wideSleeves = false } = {}) {
  const doc = await io.read(src);
  const root = doc.getRoot();
  normalizeMixamoNames(root);
  if (root.listSkins().length !== 1) throw new Error(`${src}: se esperaba un solo esqueleto`);
  const joints = root.listSkins()[0].listJoints().map((j) => j.getName());
  for (const name of ['Hips', 'Head', 'LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']) {
    if (!joints.includes(name)) throw new Error(`${src}: falta el hueso ${name} (¿no es un rigging de Meshy?)`);
  }

  for (const anim of root.listAnimations()) anim.dispose();

  for (const mat of root.listMaterials()) {
    const tex = mat.getBaseColorTexture();
    if (tex) {
      tex.setImage(toJpeg(tex.getImage())).setMimeType('image/jpeg').setURI('');
    }
    mat
      .setNormalTexture(null)
      .setMetallicRoughnessTexture(null)
      .setOcclusionTexture(null)
      .setEmissiveTexture(null)
      .setMetallicFactor(0)
      .setRoughnessFactor(1);
  }

  const handVerts = detachHandsFromLegs(doc);
  const skirtVerts = detachSkirtFromArms(doc, { wideSleeves });
  const torsoVerts = detachTorsoFromArms(doc);
  const hemVerts = detachHemFromLegs(doc);
  const seams = cutArmBodySeams(doc);
  const fingers = withFingers ? addFingerBones(doc) : { skipped: 'sin dedos' };
  await doc.transform(prune({ keepLeaves: true }), dedup(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(out, doc);
  return { joints: root.listSkins()[0].listJoints().length, fingers, handVerts, skirtVerts, torsoVerts, hemVerts, seams };
}

if (process.argv[1]?.endsWith('build_meshy_character.mjs')) {
  const args = process.argv.slice(2);
  const [src, out] = args.filter((a) => !a.startsWith('--'));
  if (!src || !out) {
    console.error('Uso: node tools/build_meshy_character.mjs <rigged.glb de Meshy> <salida .glb> [--sin-dedos] [--mangas-anchas]');
    process.exit(1);
  }
  const info = await buildMeshyCharacter(path.resolve(src), path.resolve(out), { fingers: !args.includes('--sin-dedos'), wideSleeves: args.includes('--mangas-anchas') });
  console.log(path.basename(out), info);
}
