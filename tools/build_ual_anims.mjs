// tools/build_ual_anims.mjs
// Clips de la Universal Animation Library de Quaternius (CC0, versión Standard gratuita) ->
// client/assets/models/characters/soldier_ual.anim.glb: esqueleto de 24 huesos con los nombres de Meshy y los clips.
//
// La librería usa otro rig (53 huesos de Rigify: DEF-hips, DEF-spine.001...). Por cada fotograma se calcula la
// orientación en el mundo de cada hueso de Rigify que corresponde a uno de Meshy y se expresa respecto a su padre en
// el esqueleto de Meshy (los huesos intermedios que Meshy no tiene quedan absorbidos). El archivo guarda ese esqueleto
// en la pose de reposo de la librería, como los gestos (emotes.anim.glb): el juego adapta los clips a cada cuerpo con
// clipRetarget.js a partir de ese reposo. La cadera va en metros (el reposo también), sin deriva por el suelo.
//
// Uso: node tools/build_ual_anims.mjs <AnimationLibrary_Godot_Standard.glb> [salida]
//   (el GLB está en «Animation Library[Standard]/Godot» del zip de https://quaternius.com/packs/universalanimationlibrary.html)
import path from 'node:path';
import * as THREE from 'three';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

/** Hueso de Meshy -> [hueso de Rigify, padre en Meshy]. El orden va de padres a hijos. */
export const UAL_BONE_MAP = Object.freeze([
  ['Hips', 'DEF-hips', null],
  ['Spine02', 'DEF-spine.001', 'Hips'],
  ['Spine01', 'DEF-spine.002', 'Spine02'],
  ['Spine', 'DEF-spine.003', 'Spine01'],
  ['neck', 'DEF-neck', 'Spine'],
  ['Head', 'DEF-head', 'neck'],
  ['LeftShoulder', 'DEF-shoulder.L', 'Spine'],
  ['LeftArm', 'DEF-upper_arm.L', 'LeftShoulder'],
  ['LeftForeArm', 'DEF-forearm.L', 'LeftArm'],
  ['LeftHand', 'DEF-hand.L', 'LeftForeArm'],
  ['RightShoulder', 'DEF-shoulder.R', 'Spine'],
  ['RightArm', 'DEF-upper_arm.R', 'RightShoulder'],
  ['RightForeArm', 'DEF-forearm.R', 'RightArm'],
  ['RightHand', 'DEF-hand.R', 'RightForeArm'],
  ['LeftUpLeg', 'DEF-thigh.L', 'Hips'],
  ['LeftLeg', 'DEF-shin.L', 'LeftUpLeg'],
  ['LeftFoot', 'DEF-foot.L', 'LeftLeg'],
  ['LeftToeBase', 'DEF-toe.L', 'LeftFoot'],
  ['RightUpLeg', 'DEF-thigh.R', 'Hips'],
  ['RightLeg', 'DEF-shin.R', 'RightUpLeg'],
  ['RightFoot', 'DEF-foot.R', 'RightLeg'],
  ['RightToeBase', 'DEF-toe.R', 'RightFoot']
]);

/**
 * Clips que se toman (src: nombre en la librería; name: en el juego; loop: se repite; hipsY: altura media de la cadera
 * en alturas de cadera de reposo, si el juego la necesita en otro sitio).
 * Nadar: el juego deja los pies del nadador a SWIM_CONFIG.floatDepth (1,36 m) bajo el agua, pensado para flotar de pie;
 * de cara al agua el cuerpo va tumbado, así que la cadera sube hasta casi la superficie (~1,36 alturas de cadera).
 */
export const UAL_CLIPS = Object.freeze([
  { src: 'Hit_Chest', name: 'ual_hit_chest', loop: false },
  { src: 'Hit_Head', name: 'ual_hit_head', loop: false },
  { src: 'Swim_Fwd_Loop', name: 'ual_swim_fwd', loop: true, hipsY: 1.36 }
]);

const SAMPLE_FPS = 30;

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** Valor de un muestreo de glTF en el tiempo t (lineal; los cuaterniones por slerp). */
function sampleChannel(ch, t) {
  const s = ch.getSampler();
  const times = s.getInput().getArray();
  const values = s.getOutput().getArray();
  const stride = s.getOutput().getElementSize();
  if (t <= times[0]) return Array.from(values.slice(0, stride));
  const last = times.length - 1;
  if (t >= times[last]) return Array.from(values.slice(last * stride, last * stride + stride));
  let i = 0;
  while (times[i + 1] < t) i++;
  const k = s.getInterpolation() === 'STEP' ? 0 : (t - times[i]) / (times[i + 1] - times[i]);
  if (stride === 4) {
    const a = new THREE.Quaternion().fromArray(values, i * 4);
    const b = new THREE.Quaternion().fromArray(values, i * 4 + 4);
    return a.slerp(b, k).toArray();
  }
  const out = [];
  for (let c = 0; c < stride; c++) out.push(values[i * stride + c] * (1 - k) + values[(i + 1) * stride + c] * k);
  return out;
}

/**
 * Pose del rig de origen en el tiempo t (null: la de reposo): matriz de mundo de cada nodo por nombre.
 * @param {import('@gltf-transform/core').Node[]} roots
 * @param {Map<string, Map<string, any>>} channels nodo -> (path -> canal)
 */
function worldPose(roots, channels, t) {
  const world = new Map();
  const visit = (node, parentMat) => {
    const ch = t === null ? null : channels.get(node.getName());
    const tr = ch?.get('translation') ? sampleChannel(ch.get('translation'), t) : node.getTranslation();
    const rot = ch?.get('rotation') ? sampleChannel(ch.get('rotation'), t) : node.getRotation();
    const sc = ch?.get('scale') ? sampleChannel(ch.get('scale'), t) : node.getScale();
    const local = new THREE.Matrix4().compose(new THREE.Vector3(...tr), new THREE.Quaternion(...rot), new THREE.Vector3(...sc));
    const m = parentMat.clone().multiply(local);
    world.set(node.getName(), m);
    for (const c of node.listChildren()) visit(c, m);
  };
  for (const r of roots) visit(r, new THREE.Matrix4());
  return world;
}

/**
 * Pose de Meshy desde una pose del rig de origen: rotación local de cada hueso (respecto a su padre de Meshy) y
 * posición de la cadera (en el espacio de la armadura, en metros).
 */
export function meshyPoseFromWorld(world) {
  const rot = new Map();
  const worldQ = new Map();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  for (const [bone, src] of UAL_BONE_MAP) {
    const q = new THREE.Quaternion();
    world.get(src).decompose(p, q, s);
    worldQ.set(bone, q);
  }
  for (const [bone, , parent] of UAL_BONE_MAP) {
    const q = worldQ.get(bone).clone();
    if (parent) q.premultiply(worldQ.get(parent).clone().invert());
    rot.set(bone, q);
  }
  const hips = new THREE.Vector3().setFromMatrixPosition(world.get('DEF-hips'));
  return { rot, hips };
}

/** Posición de cada hueso respecto a su padre de Meshy en la pose de reposo (longitudes del esqueleto guardado). */
function restOffsets(world) {
  const out = new Map();
  for (const [bone, src, parent] of UAL_BONE_MAP) {
    const pos = new THREE.Vector3().setFromMatrixPosition(world.get(src));
    if (!parent) {
      out.set(bone, pos);
      continue;
    }
    const parentSrc = UAL_BONE_MAP.find((b) => b[0] === parent)[1];
    out.set(bone, pos.applyMatrix4(world.get(parentSrc).clone().invert()));
  }
  return out;
}

async function main() {
  const [srcPath, outArg] = process.argv.slice(2);
  if (!srcPath) {
    console.error('Uso: node tools/build_ual_anims.mjs <AnimationLibrary_Godot_Standard.glb> [salida]');
    process.exit(1);
  }
  const outPath = outArg || path.resolve('client/assets/models/characters/soldier_ual.anim.glb');
  const src = await io.read(srcPath);
  const srcRoot = src.getRoot();
  const roots = srcRoot.listScenes()[0].listChildren();

  const out = new Document();
  const buffer = out.createBuffer();
  const scene = out.createScene('Scene');
  const armature = out.createNode('Armature');
  scene.addChild(armature);

  // Esqueleto en el reposo de la librería (nodos sin piel, como emotes.anim.glb)
  const restWorld = worldPose(roots, new Map(), null);
  const restPose = meshyPoseFromWorld(restWorld);
  const offsets = restOffsets(restWorld);
  const nodes = new Map();
  for (const [bone, , parent] of UAL_BONE_MAP) {
    const n = out.createNode(bone)
      .setTranslation(offsets.get(bone).toArray())
      .setRotation(restPose.rot.get(bone).toArray());
    (parent ? nodes.get(parent) : armature).addChild(n);
    nodes.set(bone, n);
  }

  for (const spec of UAL_CLIPS) {
    const anim = srcRoot.listAnimations().find((a) => a.getName() === spec.src);
    if (!anim) throw new Error(`la librería no trae ${spec.src}`);
    const channels = new Map();
    let duration = 0;
    for (const ch of anim.listChannels()) {
      const name = ch.getTargetNode()?.getName();
      if (!name) continue;
      if (!channels.has(name)) channels.set(name, new Map());
      channels.get(name).set(ch.getTargetPath(), ch);
      const input = ch.getSampler().getInput().getArray();
      duration = Math.max(duration, input[input.length - 1]);
    }
    const n = Math.max(2, Math.round(duration * SAMPLE_FPS) + 1);
    const T = new Float32Array(n);
    const rotV = new Map(UAL_BONE_MAP.map(([b]) => [b, new Float32Array(n * 4)]));
    const hipsV = new Float32Array(n * 3);
    const prev = new Map();
    for (let i = 0; i < n; i++) {
      const t = (duration * i) / (n - 1);
      T[i] = t;
      const pose = meshyPoseFromWorld(worldPose(roots, channels, t));
      for (const [bone, q] of pose.rot) {
        // Mismo hemisferio que el fotograma anterior (la interpolación lineal de glTF no da la vuelta larga)
        const p = prev.get(bone);
        if (p && p.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        prev.set(bone, q);
        q.toArray(rotV.get(bone), i * 4);
      }
      pose.hips.toArray(hipsV, i * 3);
    }
    // Cadera sin deriva por el suelo: X/Z del primer fotograma (los clips de la librería ya van en el sitio)
    for (let i = 1; i < n; i++) {
      hipsV[i * 3] = hipsV[i * 3] - (hipsV[(n - 1) * 3] - hipsV[0]) * (i / (n - 1));
      hipsV[i * 3 + 2] = hipsV[i * 3 + 2] - (hipsV[(n - 1) * 3 + 2] - hipsV[2]) * (i / (n - 1));
    }
    if (spec.hipsY) {
      let mean = 0;
      for (let i = 0; i < n; i++) mean += hipsV[i * 3 + 1] / n;
      const shift = spec.hipsY * offsets.get('Hips').y - mean;
      for (let i = 0; i < n; i++) hipsV[i * 3 + 1] += shift;
    }
    const dst = out.createAnimation(spec.name);
    const input = out.createAccessor().setType('SCALAR').setArray(T).setBuffer(buffer);
    const add = (node, pathName, type, arr) => {
      const s = out.createAnimationSampler()
        .setInput(input)
        .setOutput(out.createAccessor().setType(type).setArray(arr).setBuffer(buffer))
        .setInterpolation('LINEAR');
      dst.addSampler(s).addChannel(out.createAnimationChannel().setTargetNode(node).setTargetPath(pathName).setSampler(s));
    };
    for (const [bone] of UAL_BONE_MAP) add(nodes.get(bone), 'rotation', 'VEC4', rotV.get(bone));
    add(nodes.get('Hips'), 'translation', 'VEC3', hipsV);
    console.log(spec.name, `${duration.toFixed(2)} s`, spec.loop ? '(bucle)' : '(una vez)');
  }

  await out.transform(dedup(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(outPath, out);
  console.log('->', outPath);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build_ual_anims.mjs')) await main();
