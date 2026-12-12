// tools/import_meshy_vehicle.mjs
// Vehículo manejable hecho con Meshy (una sola malla) -> GLB para el juego con la carrocería y las cuatro ruedas por
// separado, para que giren y viren (client/js/world/vehicleModels.js, buildMeshyHumvee):
//   - solo la textura de color, a --tex px en JPEG, y la malla simplificada (como tools/import_meshy_prop.mjs);
//   - girado --yaw rad sobre +Y para que el morro mire a +Z, escalado a --length m de largo, centrado en X/Z y apoyado
//     en el suelo (y = 0): los mismos ejes que shared/vehicles.js;
//   - material de una cara (desde la cabina se ve hacia fuera a través de la carrocería);
//   - con --see-through "y0,y1,z0,z1[,brillo]" se quitan las caras que miran hacia dentro de la cabina en esa franja (las
//     rejillas y vidrios opacos de Meshy tapaban la vista del conductor; por fuera no se ven: son caras traseras); con
//     brillo, solo las de textura más oscura que ese brillo (0..1): las rejillas, no los marcos;
//   - con --parts "nombre:x0,x1,y0,y1,z0,z1;…" los triángulos de cada caja pasan a un nodo con ese nombre (torreta,
//     cañón, rotor…; «_nombre»: se quitan, por el centro de cada triángulo), sin padres ni pivote: el cliente los cuelga de los pivotes del tipo (shared/vehicles.js);
//   - con --wheels "x,z,r;…" (m, ya en esos ejes) los triángulos de cada rueda (dentro de su cilindro, del lado de
//     fuera de la mitad interior del neumático) pasan a un nodo "wheel_<i>" con su origen en el eje de la rueda.
// Sin --wheels escribe el modelo normalizado y lista dónde toca el suelo en cada cuarto (para medir las ruedas).
//
// Uso: node tools/import_meshy_vehicle.mjs <Meshy .glb> <salida .glb> --length 4.7 [--yaw 0] [--wheels "x,z,r;…"]
//        [--wheel-width 0.4] [--ratio 0.01] [--error 0.01] [--tex 1024]
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, weld, simplify, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

/** Imagen -> JPEG cuadrado (proceso aparte: dos versiones de sharp no conviven en el mismo proceso). */
function toJpeg(image, size) {
  const code = `const sharp=require('sharp');const c=[];process.stdin.on('data',d=>c.push(d)).on('end',async()=>{` +
    `process.stdout.write(await sharp(Buffer.concat(c)).resize(${size},${size}).jpeg({quality:82}).toBuffer())})`;
  return new Uint8Array(execFileSync(process.execPath, ['-e', code], { input: Buffer.from(image), maxBuffer: 128 << 20 }));
}

/** JPEG/PNG -> { w, h, rgb } en crudo (mismo proceso aparte que toJpeg). */
function decodeRgb(image) {
  const code = `const sharp=require('sharp');const c=[];process.stdin.on('data',d=>c.push(d)).on('end',async()=>{` +
    `const {data,info}=await sharp(Buffer.concat(c)).removeAlpha().raw().toBuffer({resolveWithObject:true});` +
    `const h=Buffer.alloc(8);h.writeUInt32LE(info.width,0);h.writeUInt32LE(info.height,4);process.stdout.write(Buffer.concat([h,data]))})`;
  const buf = execFileSync(process.execPath, ['-e', code], { input: Buffer.from(image), maxBuffer: 256 << 20 });
  return { w: buf.readUInt32LE(0), h: buf.readUInt32LE(4), rgb: buf.subarray(8) };
}

/**
 * @param {string} src
 * @param {string} out
 * @param {{ length: number, yaw?: number, wheels?: { x: number, z: number, r: number }[], wheelWidth?: number,
 *   seeThrough?: number[] | null, parts?: { name: string, box: number[] }[],
 *   ratio?: number, error?: number, tex?: number }} o
 */
export async function importMeshyVehicle(src, out, o) {
  const { length, yaw = 0, wheels = [], parts = [], seeThrough = null, wheelWidth = 0.4, ratio = 0.01, error = 0.01, tex = 1024 } = o;
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;
  await MeshoptSimplifier.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(src);
  const root = doc.getRoot();
  for (const anim of root.listAnimations()) anim.dispose();
  for (const mat of root.listMaterials()) {
    const t = mat.getBaseColorTexture();
    if (t) t.setImage(toJpeg(t.getImage(), tex)).setMimeType('image/jpeg').setURI('');
    mat.setNormalTexture(null).setMetallicRoughnessTexture(null).setOcclusionTexture(null).setEmissiveTexture(null)
      .setEmissiveFactor([0, 0, 0]).setMetallicFactor(0).setRoughnessFactor(1)
      // Una sola cara: desde dentro de la cabina (primera persona) las paredes no tapan la vista
      .setDoubleSided(false);
  }
  // Sin normales al simplificar (las de Meshy parten la malla en cada arista y frenan la simplificación): se
  // recalculan suaves al final, por pieza
  let before = 0;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    p.setAttribute('NORMAL', null);
    before += p.getIndices().getCount() / 3;
  }
  await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error }), prune(), dedup());

  const nodes = root.listNodes().filter((n) => n.getMesh());
  if (nodes.length !== 1 || nodes[0].getMesh().listPrimitives().length !== 1) throw new Error(`${src}: se esperaba una sola malla`);
  const node = nodes[0];
  const prim = node.getMesh().listPrimitives()[0];
  const world = new THREE.Matrix4().fromArray(node.getWorldMatrix());
  const P = prim.getAttribute('POSITION');
  const UV = prim.getAttribute('TEXCOORD_0');
  const n = P.getCount();
  const pos = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  const rot = new THREE.Matrix4().makeRotationY(yaw).multiply(world);
  for (let i = 0; i < n; i++) {
    v.fromArray(P.getElement(i, [])).applyMatrix4(rot);
    pos.set([v.x, v.y, v.z], i * 3);
  }
  const box = new THREE.Box3().setFromArray(pos);
  const s = length / (box.max.z - box.min.z);
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  for (let i = 0; i < n; i++) {
    pos[i * 3] = (pos[i * 3] - cx) * s;
    pos[i * 3 + 1] = (pos[i * 3 + 1] - box.min.y) * s;
    pos[i * 3 + 2] = (pos[i * 3 + 2] - cz) * s;
  }
  const uv = UV ? new Float32Array(n * 2) : null;
  if (UV) for (let i = 0; i < n; i++) uv.set(UV.getElement(i, []), i * 2);
  let idx = prim.getIndices().getArray();
  // Si las costuras de la textura frenaron la simplificación (islas de UV muy partidas), se termina a lo bruto
  const target = Math.round(before * ratio) * 3;
  if (idx.length > target * 1.5) {
    const [sloppy] = MeshoptSimplifier.simplifySloppy(new Uint32Array(idx), pos, 3, null, target, error);
    idx = sloppy;
  }

  // Pieza: triángulos de la malla con sus vértices compactados y desplazados por -offset
  const buffer = root.listBuffers()[0];
  const makePrim = (tris, offset) => {
    const map = new Map();
    const p2 = [];
    const u2 = [];
    const i2 = [];
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const vi = idx[t * 3 + k];
        if (!map.has(vi)) {
          map.set(vi, map.size);
          p2.push(pos[vi * 3] - offset[0], pos[vi * 3 + 1] - offset[1], pos[vi * 3 + 2] - offset[2]);
          if (uv) u2.push(uv[vi * 2], uv[vi * 2 + 1]);
        }
        i2.push(map.get(vi));
      }
    }
    const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buffer);
    const p = doc.createPrimitive().setMaterial(prim.getMaterial())
      .setAttribute('POSITION', acc('VEC3', new Float32Array(p2)))
      .setIndices(acc('SCALAR', new Uint32Array(i2)));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p2), 3));
    g.setIndex(i2);
    g.computeVertexNormals();
    p.setAttribute('NORMAL', acc('VEC3', /** @type {Float32Array} */ (g.getAttribute('normal').array)));
    if (uv) p.setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(u2)));
    return p;
  };

  // Ventanas: caras casi verticales de la franja de la cabina que miran hacia su eje (x = 0)
  if (seeThrough) {
    const [y0, y1, z0, z1, dark = 1] = seeThrough;
    const tex = prim.getMaterial()?.getBaseColorTexture();
    const img = tex && uv ? decodeRgb(tex.getImage()) : null;
    // Brillo (0..1) de la textura en el centro del triángulo: las rejillas y vidrios son oscuros, los marcos no
    const lum = (t) => {
      if (!img) return 0;
      let u = 0;
      let v = 0;
      for (let k = 0; k < 3; k++) {
        u += uv[idx[t * 3 + k] * 2] / 3;
        v += uv[idx[t * 3 + k] * 2 + 1] / 3;
      }
      const px = Math.min(img.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * img.w)));
      const py = Math.min(img.h - 1, Math.max(0, Math.floor((v - Math.floor(v)) * img.h)));
      const o = (py * img.w + px) * 3;
      return (0.2126 * img.rgb[o] + 0.7152 * img.rgb[o + 1] + 0.0722 * img.rgb[o + 2]) / 255;
    };
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const keep = [];
    let cut = 0;
    for (let t = 0; t < idx.length / 3; t++) {
      a.fromArray(pos, idx[t * 3] * 3);
      b.fromArray(pos, idx[t * 3 + 1] * 3);
      c.fromArray(pos, idx[t * 3 + 2] * 3);
      const inBand = [a, b, c].every((p) => p.y >= y0 && p.y <= y1 && p.z >= z0 && p.z <= z1);
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      const cx = (a.x + b.x + c.x) / 3;
      const cz = (a.z + b.z + c.z) / 3;
      // Hacia dentro: hacia el eje en los costados, hacia el centro de la cabina en el parabrisas y la trasera
      const inward = n.x * -cx + n.z * ((z0 + z1) / 2 - cz) > 0;
      // Las que miran hacia abajo son el techo (se queda si es claro: las oscuras son el canto de arriba de las
      // rejillas); las que miran arriba, alféizares y bordes de las ventanas
      const sill = n.y > 0.6 && Math.max(a.y, b.y, c.y) < y1 - 0.2; // no el techo por fuera
      const wall = n.y > -0.6 && ((n.y <= 0.6 && inward) || sill) && lum(t) <= dark;
      const lintel = n.y <= -0.6 && img && lum(t) < 0.35;
      if (inBand && (wall || lintel)) {
        cut++;
        continue;
      }
      keep.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
    }
    idx = new Uint32Array(keep);
    console.log(`ventanas: ${cut} caras interiores quitadas`);
  }

  // Triángulos de cada rueda: los tres vértices dentro de su cilindro (eje X a la altura r) y del lado de fuera
  const owner = new Int8Array(idx.length / 3).fill(-1);
  wheels.forEach((w, wi) => {
    const inner = Math.abs(w.x) - wheelWidth / 2;
    for (let t = 0; t < owner.length; t++) {
      if (owner[t] >= 0) continue;
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const vi = idx[t * 3 + k];
        const x = pos[vi * 3];
        const y = pos[vi * 3 + 1];
        const z = pos[vi * 3 + 2];
        inside = Math.sign(x) === Math.sign(w.x) && Math.abs(x) >= inner && Math.hypot(y - w.r, z - w.z) <= w.r + 0.045;
      }
      if (inside) owner[t] = wi;
    }
  });

  // Piezas que se mueven (torreta, cañón, rotor...): los tres vértices dentro de su caja; la primera caja que lo
  // contiene se lo queda (las de dentro van antes: el arma antes que la torreta que la lleva). Las que se quitan
  // («_nombre»: soldados pegados a la malla, antenas) se llevan todo triángulo con el centro dentro (los grandes de
  // una figura cruzan el borde de la caja)
  const partOwner = new Int16Array(idx.length / 3).fill(-1);
  parts.forEach((pt, pi) => {
    const [x0, x1, y0, y1, z0, z1] = pt.box;
    const byCentroid = pt.name.startsWith('_');
    const inBox = (x, y, z) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1;
    for (let t = 0; t < partOwner.length; t++) {
      if (owner[t] >= 0 || partOwner[t] >= 0) continue;
      let inside = true;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = 0; k < 3 && inside; k++) {
        const vi = idx[t * 3 + k];
        const x = pos[vi * 3];
        const y = pos[vi * 3 + 1];
        const z = pos[vi * 3 + 2];
        cx += x / 3;
        cy += y / 3;
        cz += z / 3;
        if (!byCentroid) inside = inBox(x, y, z);
      }
      if (byCentroid) inside = inBox(cx, cy, cz);
      if (inside) partOwner[t] = pi;
    }
  });

  const scene = root.listScenes()[0];
  for (const c of scene.listChildren()) scene.removeChild(c);
  const bodyTris = [];
  for (let t = 0; t < owner.length; t++) if (owner[t] < 0 && partOwner[t] < 0) bodyTris.push(t);
  scene.addChild(doc.createNode('body').setMesh(doc.createMesh('body').addPrimitive(makePrim(bodyTris, [0, 0, 0]))));
  const counts = [];
  wheels.forEach((w, wi) => {
    const tris = [];
    for (let t = 0; t < owner.length; t++) if (owner[t] === wi) tris.push(t);
    counts.push(tris.length);
    const c = [w.x, w.r, w.z];
    scene.addChild(doc.createNode(`wheel_${wi}`).setTranslation(c).setMesh(doc.createMesh(`wheel_${wi}`).addPrimitive(makePrim(tris, c))));
  });
  // Una pieza puede tener varias cajas (el mismo nombre repetido): sus triángulos van juntos
  const partTriangles = {};
  [...new Set(parts.map((pt) => pt.name))].forEach((name) => {
    const pt = { name };
    const tris = [];
    for (let t = 0; t < partOwner.length; t++) if (partOwner[t] >= 0 && parts[partOwner[t]].name === name) tris.push(t);
    partTriangles[pt.name] = tris.length;
    // Sin padres: el cliente cuelga cada pieza de su pivote (la cuantización mueve los orígenes de los nodos)
    // Las que empiezan por «_» se descartan (la antena del tanque: no cuenta en el alto ni se dibuja)
    if (tris.length && !pt.name.startsWith('_')) scene.addChild(doc.createNode(pt.name).setMesh(doc.createMesh(pt.name).addPrimitive(makePrim(tris, [0, 0, 0]))));
  });
  node.dispose();
  await doc.transform(prune(), dedup(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(out, doc);

  // Dónde toca el suelo cada cuarto (y < 3 cm): sirve para medir las ruedas
  const ground = {};
  for (let i = 0; i < n; i++) {
    const y = (pos[i * 3 + 1]);
    if (y > 0.03) continue;
    const key = `${pos[i * 3] > 0 ? '+x' : '-x'} ${pos[i * 3 + 2] > 0 ? '+z' : '-z'}`;
    const g = (ground[key] ??= { x: [Infinity, -Infinity], z: [Infinity, -Infinity] });
    g.x = [Math.min(g.x[0], pos[i * 3]), Math.max(g.x[1], pos[i * 3])];
    g.z = [Math.min(g.z[0], pos[i * 3 + 2]), Math.max(g.z[1], pos[i * 3 + 2])];
  }
  const sz = new THREE.Box3().setFromArray(pos).getSize(new THREE.Vector3());
  return { triangles: idx.length / 3, size: sz.toArray().map((x) => +x.toFixed(3)), wheelTriangles: counts, partTriangles,
    ground: Object.fromEntries(Object.entries(ground).map(([k, g]) => [k, { x: g.x.map((x) => +x.toFixed(2)), z: g.z.map((x) => +x.toFixed(2)) }])) };
}

if (process.argv[1]?.endsWith('import_meshy_vehicle.mjs')) {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : def;
  };
  const [src, out] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (!src || !out || !opt('--length')) {
    console.error('Uso: node tools/import_meshy_vehicle.mjs <Meshy .glb> <salida .glb> --length <m> [--yaw rad] [--wheels "x,z,r;…"]');
    process.exit(1);
  }
  const wheels = (opt('--wheels', '') || '').split(';').filter(Boolean).map((w) => {
    const [x, z, r] = w.split(',').map(Number);
    return { x, z, r };
  });
  const see = opt('--see-through', '');
  // --parts "nombre:x0,x1,y0,y1,z0,z1;…" (m, ejes del vehículo)
  const parts = (opt('--parts', '') || '').split(';').filter(Boolean).map((p) => {
    const [name, box] = p.split(':');
    return { name, box: box.split(',').map(Number) };
  });
  const info = await importMeshyVehicle(path.resolve(src), path.resolve(out), {
    length: Number(opt('--length')), yaw: Number(opt('--yaw', 0)), wheels, parts, seeThrough: see ? see.split(',').map(Number) : null, wheelWidth: Number(opt('--wheel-width', 0.4)),
    ratio: Number(opt('--ratio', 0.01)), error: Number(opt('--error', 0.01)), tex: Number(opt('--tex', 1024))
  });
  console.log(path.basename(out), JSON.stringify(info));
}
