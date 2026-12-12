// tools/fix_skin_weights.mjs
// Repara los pesos de la piel de los personajes para que no se estiren en láminas al bailar, correr, nadar, curarse...
// (tools/lib/skinRepair.mjs). Trabaja sobre el GLB que ya usa el juego: no hace falta el rigged.glb de Meshy. Pasarlo
// otra vez sobre un cuerpo ya reparado apenas lo cambia. Después de rehacer un cuerpo con build_meshy_character.mjs (o
// de añadir uno nuevo), pasarlo por aquí; test/skinStretch.test.js vigila el límite de cada uno.
//
// Uso: node tools/fix_skin_weights.mjs [--salida <carpeta>] [ids de characterModels.js...]   (sin ids: todos)
import path from 'node:path';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { loadAvatars, fileOverrides } from './lib/avatarNode.mjs';
import { sweepBody } from './lib/skinStretch.mjs';
import { cleanBody } from './lib/bodyAudit.mjs';
import { makeSurface, repairSkin, topWeights } from './lib/skinRepair.mjs';
import { CHARACTER_VARIANTS, characterFile } from '../client/js/player/characterModels.js';

/**
 * Lo propio de cada cuerpo: wideSleeves = la manga cuelga lejos del brazo y lo sigue; skirt = falda (m de mezcla entre
 * las dos piernas, sin cortes entre ellas); cloth = la ruana cuelga de la
 * cadera, no de las piernas; anatomy: false = sus pesos ya son buenos, solo se difunden.
 */
export const REPAIR_OPTIONS = Object.freeze({
  base: { anatomy: false },
  neblina: { anatomy: false },
  maga: { anatomy: false },
  scout: { anatomy: false },
  ejecutiva: { anatomy: false },
  operadora: { anatomy: false },
  cunado: { anatomy: false },
  paisa: { cloth: 0.085, cuts: { armpitDrop: 0.05 } },
  novia: { wideSleeves: true, skirt: 0.22 }
});

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** La malla con piel del documento. */
const skinnedPrim = (doc) => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()).find((p) => p.getAttribute('JOINTS_0'));

/** Superficie reparada -> documento: índices, vértices duplicados por los cortes y pesos. */
function writeSkin(doc, s, index) {
  const prim = skinnedPrim(doc);
  const n = prim.getAttribute('POSITION').getCount();
  const { J, W } = topWeights(s);
  // Un vértice original puede acabar en varios soldados (cortes): el primero se queda en su sitio y los demás se añaden
  const owner = new Int32Array(n).fill(-1);
  const extra = new Map();
  const from = [];
  const out = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const v = index[i], w = s.tri[i];
    if (owner[v] < 0) owner[v] = w;
    if (owner[v] === w) {
      out[i] = v;
      continue;
    }
    const key = v * 1e6 + w;
    let d = extra.get(key);
    if (d === undefined) {
      extra.set(key, (d = n + from.length));
      from.push([v, w]);
    }
    out[i] = d;
  }
  const total = n + from.length;
  for (const sem of prim.listSemantics()) {
    if (/^(JOINTS|WEIGHTS)_/.test(sem)) continue;
    const acc = prim.getAttribute(sem);
    const size = acc.getElementSize();
    const src = acc.getArray();
    const arr = new src.constructor(total * size);
    arr.set(src);
    from.forEach(([v], k) => arr.set(src.subarray(v * size, v * size + size), (n + k) * size));
    acc.setArray(arr);
  }
  const J2 = new Uint16Array(total * 4), W2 = new Float32Array(total * 4);
  for (let v = 0; v < total; v++) {
    const w = v < n ? (owner[v] >= 0 ? owner[v] : s.weld[v]) : from[v - n][1];
    for (let k = 0; k < 4; k++) {
      J2[v * 4 + k] = J[w * 4 + k];
      W2[v * 4 + k] = W[w * 4 + k];
    }
  }
  prim.getAttribute('JOINTS_0').setArray(J2).setNormalized(false);
  prim.getAttribute('WEIGHTS_0').setArray(W2).setNormalized(false);
  const I = prim.getIndices();
  I.setArray(total > 65535 ? out : new Uint16Array(out));
  return { added: from.length };
}

/** Caras al revés, repetidas y UV en raya (bodyAudit.cleanBody), en el documento. scale: unidades de la malla a metros. */
function cleanMesh(doc) {
  const prim = skinnedPrim(doc);
  const read = (sem, k) => {
    const acc = prim.getAttribute(sem), n = acc.getCount(), out = new Float32Array(n * k), e = [];
    for (let i = 0; i < n; i++) {
      acc.getElement(i, e);
      for (let c = 0; c < k; c++) out[i * k + c] = e[c];
    }
    return out;
  };
  const pos = read('POSITION', 3);
  // A metros: el cuerpo mide 1.78 m en su lado más largo (de pie)
  let size = 0;
  for (let k = 0; k < 3; k++) {
    let lo = Infinity, hi = -Infinity;
    for (let i = k; i < pos.length; i += 3) {
      lo = Math.min(lo, pos[i]);
      hi = Math.max(hi, pos[i]);
    }
    size = Math.max(size, hi - lo);
  }
  for (let i = 0; i < pos.length; i++) pos[i] *= 1.78 / size;
  const r = cleanBody({ pos, normal: read('NORMAL', 3), uv: read('TEXCOORD_0', 2), index: prim.getIndices().getArray() });
  const n = pos.length / 3;
  for (const sem of prim.listSemantics()) {
    const acc = prim.getAttribute(sem);
    const size = acc.getElementSize();
    const src = acc.getArray();
    const arr = new src.constructor((n + r.added.length) * size);
    arr.set(src);
    const k = sem.startsWith('TEXCOORD') ? 1 : 0;
    r.added.forEach((x, i) => arr.set(src.subarray(x[k] * size, x[k] * size + size), (n + i) * size));
    acc.setArray(arr);
  }
  prim.getIndices().setArray(n + r.added.length > 65535 ? r.index : new Uint16Array(r.index));
  return r;
}

/** @param {string} id personaje; @param {string} out GLB de salida */
export async function fixSkinWeights(id, out, { log = console.log, ...opts } = {}) {
  const create = await loadAvatars();
  const file = path.resolve('client/assets/models', characterFile(id));
  const avatar = create('T', 0, false, null, id);
  const poses = [];
  const r = sweepBody(avatar, { step: 0.25, onSample: (name, t, b) => poses.push({ name, M: b.mesh.skeleton.boneMatrices.slice() }) });
  const b = r.body;
  const normal = new Float32Array(b.n * 3);
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(b.mesh.bindMatrix);
  for (let i = 0; i < b.n; i++) v.fromBufferAttribute(b.mesh.geometry.attributes.normal, i).applyMatrix3(nm).normalize().toArray(normal, i * 3);
  const joints = b.mesh.skeleton.boneInverses.map((m) => new THREE.Vector3().setFromMatrixPosition(m.clone().invert()).multiplyScalar(r.scale));
  const s = makeSurface({ pos: b.pos, normal, index: b.index, J: b.J, W: b.W, names: b.names, scale: r.scale, joints });
  log(`${id} (${poses.length} poses)`);
  repairSkin(s, poses, { ...REPAIR_OPTIONS[id], ...opts, log });
  const doc = await io.read(fileOverrides.get(path.basename(file)) ?? file);
  const n = doc.getRoot().listSkins()[0].listJoints().map((j) => j.getName());
  if (n.length !== b.names.length || n.some((x, i) => x !== b.names[i])) throw new Error(`${id}: los huesos del GLB no van en el mismo orden`);
  const w = writeSkin(doc, s, b.index);
  const c = cleanMesh(doc);
  log(`  malla: ${c.flipped} caras al revés, ${c.removed} repetidas, ${c.unsmeared} con la UV en raya (${c.added.length} vértices)`);
  await doc.transform(prune({ keepLeaves: true }), dedup(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(out, doc);
  avatar.dispose?.();
  return w;
}

if (process.argv[1]?.endsWith('fix_skin_weights.mjs')) {
  const args = process.argv.slice(2);
  const k = args.indexOf('--salida');
  const dir = k < 0 ? null : args.splice(k, 2)[1];
  const plain = args.indexOf('--sin-anatomia');
  if (plain >= 0) args.splice(plain, 1);
  const src = args.indexOf('--origen');
  if (src >= 0) {
    // Otros GLB de partida (p. ej. los de antes) con los mismos nombres
    const from = args.splice(src, 2)[1];
    for (const id of ['base', ...CHARACTER_VARIANTS.map((c) => c.id)]) {
      const f = path.basename(characterFile(id));
      fileOverrides.set(f, path.resolve(from, f));
    }
  }
  const ids = args.length ? args : ['base', ...CHARACTER_VARIANTS.map((c) => c.id)];
  for (const id of ids) {
    const file = path.resolve('client/assets/models', characterFile(id));
    const w = await fixSkinWeights(id, dir ? path.resolve(dir, path.basename(file)) : file, plain >= 0 ? { anatomy: false } : {});
    console.log(`  ${w.added} vértices añadidos por los cortes`);
  }
}
