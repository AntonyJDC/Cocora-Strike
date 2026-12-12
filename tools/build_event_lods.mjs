// tools/build_event_lods.mjs
// Versión lejana (LOD) de los modelos del evento de Navidad, con meshoptimizer y sin texturas (el cliente usa los
// materiales del modelo completo por su nombre, mismas UV; client/js/world/modelMerge.js):
//   - structures/arbol_navidad_lod.glb: el árbol de 100 m de la plaza (se ve desde casi todo el mapa).
//   - structures/{blackhawk,andean_ruins,colonial_park}_lod.glb: las edificaciones de una sola malla con más triángulos.
//   - loot/regalo_N_lod.glb y regalo_N_abierto_lod.glb: los regalos (todo el botín sale de ellos).
// Uso: node tools/build_event_lods.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplify, meshopt, prune, dequantizePrimitive, compactPrimitive } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = path.join(ROOT, 'client/assets/models');
/**
 * Modelo -> [fracción de triángulos que se conserva, error máximo relativo al tamaño de cada malla]. El árbol se ve a
 * más de 70 m de su base (su copa a más de 100 m): las bombillas y los adornos pequeños pierden lados, no la silueta.
 * Los regalos lejanos (25-90 m) miden pocos píxeles.
 */
export const EVENT_LODS = Object.freeze({
  'structures/arbol_navidad': [0.1, 0.01],
  'structures/blackhawk': [0.15, 0.02, true],
  'structures/andean_ruins': [0.15, 0.01],
  'structures/colonial_park': [0.2, 0.02, true],
  ...Object.fromEntries(
    [1, 2, 3, 4].flatMap((n) => [[`loot/regalo_${n}`, [0.15, 0.03, true]], [`loot/regalo_${n}_abierto`, [0.15, 0.03, true]]])
  )
});

await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

/**
 * Simplificación que también cruza las costuras de normales (Permissive): los regalos son cajas de caras planas, con
 * cada cara con sus propios vértices, y la simplificación normal no podía quitar casi nada. Las normales pesan en el
 * error, así que las caras siguen planas donde hace falta.
 */
function permissiveSimplify(doc, ratio, error) {
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      dequantizePrimitive(prim);
      const pos = /** @type {Float32Array} */ (prim.getAttribute('POSITION').getArray());
      const nor = /** @type {Float32Array} */ (prim.getAttribute('NORMAL')?.getArray() ?? new Float32Array(pos.length));
      const ia = prim.getIndices();
      const idx = ia ? Uint32Array.from(ia.getArray()) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
      const target = Math.max(3, Math.floor((idx.length * ratio) / 3) * 3);
      const [out] = MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, nor, 3, [0.5, 0.5, 0.5], null, target, error, ['Permissive', 'Prune']);
      const acc = ia ?? doc.createAccessor().setType('SCALAR').setBuffer(prim.getAttribute('POSITION').getBuffer());
      acc.setArray(pos.length / 3 > 65535 ? out : Uint16Array.from(out));
      prim.setIndices(acc);
      compactPrimitive(prim);
    }
  }
}

// Con nombres en la orden, solo esos (node tools/build_event_lods.mjs structures/blackhawk)
const only = process.argv.slice(2);
for (const [name, [ratio, error, permissive]] of Object.entries(EVENT_LODS)) {
  if (only.length && !only.includes(name)) continue;
  const doc = await io.read(path.join(MODELS, `${name}.glb`));
  const count = () => doc.getRoot().listMeshes().reduce((a, m) => a + m.listPrimitives().reduce((b, p) => b + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
  const before = count();
  for (const t of doc.getRoot().listTextures()) t.dispose();
  if (permissive) {
    await doc.transform(weld());
    permissiveSimplify(doc, ratio, error);
    await doc.transform(prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  } else {
    await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error }), prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  }
  await io.write(path.join(MODELS, `${name}_lod.glb`), doc);
  console.log(`${name.padEnd(28)} ${before} -> ${count()} triángulos`);
}
