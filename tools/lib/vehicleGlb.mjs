// tools/lib/vehicleGlb.mjs
// Lo común de las herramientas que parten los GLB de los vehículos (tools/split_truck_missiles.mjs,
// tools/split_tank_tracks.mjs): abrir y guardar con meshopt, los triángulos de un nodo en ejes del vehículo con el
// brillo de la textura en su centro, y quitar los que sobran sin mover ningún vértice.
import { execFileSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { compactPrimitive, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

// La textura en crudo, en otro proceso: dos versiones de sharp no conviven en el mismo (import_meshy_vehicle.mjs)
const SIZE = 1024;
const DECODE = `const sharp=require('sharp');const c=[];process.stdin.on('data',d=>c.push(d)).on('end',async()=>{` +
  `process.stdout.write(await sharp(Buffer.concat(c)).resize(${SIZE},${SIZE}).removeAlpha().raw().toBuffer())})`;

/** @param {string} path */
export async function openVehicleGlb(path) {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(path);
  const root = doc.getRoot();
  const rgb = execFileSync(process.execPath, ['-e', DECODE], { input: Buffer.from(root.listTextures()[0].getImage()), maxBuffer: 64 << 20 });

  /** Triángulos de un nodo: vértices en ejes del vehículo, centro y brillo de la textura en él (0..1). */
  function trianglesOf(name) {
    const node = root.listNodes().find((n) => n.getName() === name);
    const m = node.getWorldMatrix();
    const prim = node.getMesh().listPrimitives()[0];
    const pos = prim.getAttribute('POSITION');
    const uv = prim.getAttribute('TEXCOORD_0');
    const idx = prim.getIndices();
    const ia = idx.getArray();
    const v = [];
    for (let i = 0; i < pos.getCount(); i++) {
      const e = pos.getElement(i, []);
      v.push([0, 1, 2].map((k) => m[k] * e[0] + m[4 + k] * e[1] + m[8 + k] * e[2] + m[12 + k]));
    }
    const tris = [];
    for (let t = 0; t < ia.length; t += 3) {
      const p = [v[ia[t]], v[ia[t + 1]], v[ia[t + 2]]];
      let tu = 0;
      let tv = 0;
      for (let k = 0; k < 3; k++) {
        const e = uv.getElement(ia[t + k], []);
        tu += e[0] / 3;
        tv += e[1] / 3;
      }
      const x = Math.min(SIZE - 1, Math.floor((tu - Math.floor(tu)) * SIZE));
      const y = Math.min(SIZE - 1, Math.floor((tv - Math.floor(tv)) * SIZE));
      const o = (y * SIZE + x) * 3;
      const lum = (0.2126 * rgb[o] + 0.7152 * rgb[o + 1] + 0.0722 * rgb[o + 2]) / 255;
      tris.push({ t, p, c: [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3), lum });
    }
    return { node, prim, idx, ia, verts: v, tris };
  }

  /** Deja en la malla solo los triángulos que cumplen `keep`. @returns {number} los quitados */
  function filterTriangles(part, keep) {
    const kept = part.tris.filter(keep);
    const out = new part.ia.constructor(kept.length * 3);
    kept.forEach((q, i) => out.set(part.ia.subarray(q.t, q.t + 3), i * 3));
    part.idx.setArray(out);
    compactPrimitive(part.prim);
    return part.tris.length - kept.length;
  }

  return {
    doc,
    root,
    trianglesOf,
    filterTriangles,
    /** ¿Ya pasó esta herramienta por el archivo? */
    isDone: (mark) => Boolean(root.getAsset().extras?.[mark]),
    async save(out, mark) {
      root.getAsset().extras = { ...(root.getAsset().extras || {}), [mark]: true };
      await doc.transform(prune());
      await io.write(out, doc);
    }
  };
}

/** Normal unitaria de un triángulo. @param {number[][]} p */
export function triNormal(p) {
  const u = p[1].map((v, i) => v - p[0][i]);
  const w = p[2].map((v, i) => v - p[0][i]);
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const len = Math.hypot(...n) || 1;
  return n.map((v) => v / len);
}
