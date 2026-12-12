// Fundido de modelos por material (client/js/world/modelMerge.js): mismos triángulos en el mismo sitio, con menos
// mallas; piezas que se mueven aparte; materiales repetidos unidos salvo los que se animan por material
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeByMaterial, dedupeMaterials, mergeMeshGeometries, countMeshes, mergeSceneToWorldGeometry } from '../client/js/world/modelMerge.js';

/** Caja con atributos cuantizados (Int16 normalizado, como KHR_mesh_quantization) y la escala del nodo que la deshace. */
function quantizedBox(w, h, d) {
  const g = new THREE.BoxGeometry(w, h, d);
  const pos = g.attributes.position;
  const s = Math.max(w, h, d) / 2;
  const q = new Int16Array(pos.count * 3);
  for (let i = 0; i < pos.count * 3; i++) q[i] = Math.round((pos.array[i] / s) * 32767);
  g.setAttribute('position', new THREE.BufferAttribute(q, 3, true));
  const nq = new Int8Array(pos.count * 3);
  for (let i = 0; i < pos.count * 3; i++) nq[i] = Math.round(g.attributes.normal.array[i] * 127);
  g.setAttribute('normal', new THREE.BufferAttribute(nq, 3, true));
  return { g, s };
}

/** Triángulos en el mundo (redondeados, ordenados) y su normal geométrica: para comparar antes y después. */
function worldTriangles(root) {
  root.updateMatrixWorld(true);
  const out = [];
  const a = new THREE.Vector3(); const b = new THREE.Vector3(); const c = new THREE.Vector3();
  const n = new THREE.Vector3(); const e1 = new THREE.Vector3(); const e2 = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry; const p = g.attributes.position;
    const cnt = g.index ? g.index.count : p.count;
    for (let t = 0; t < cnt; t += 3) {
      const i = g.index ? [g.index.getX(t), g.index.getX(t + 1), g.index.getX(t + 2)] : [t, t + 1, t + 2];
      a.fromBufferAttribute(p, i[0]).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(p, i[1]).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(p, i[2]).applyMatrix4(o.matrixWorld);
      n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
      // three dibuja las espejadas (determinante negativo) con el frente invertido: la cara visible es la opuesta
      if (o.matrixWorld.determinant() < 0) n.negate();
      const pts = [a, b, c].map((v) => [v.x, v.y, v.z].map((x) => Math.round(x * 1000) / 1000).join(',')).sort().join(';');
      out.push(`${o.material.name}|${pts}|${[n.x, n.y, n.z].map((x) => Math.round(x * 100) / 100).join(',')}`);
    }
  });
  return out.sort();
}

function sampleModel() {
  const wood = new THREE.MeshStandardMaterial({ name: 'madera', color: 0x8b5a2b });
  const wood2 = wood.clone(); // copia idéntica (como el puente v1: un material por pieza)
  wood2.name = 'madera_2';
  const rope = new THREE.MeshStandardMaterial({ name: 'soga', color: 0xccbb88 });
  const root = new THREE.Group();
  const inner = new THREE.Group();
  inner.scale.setScalar(0.5);
  inner.position.set(1, 2, 3);
  root.add(inner);
  for (let i = 0; i < 6; i++) {
    const { g, s } = quantizedBox(1 + i * 0.1, 0.2, 0.4);
    const m = new THREE.Mesh(g, i % 2 ? wood : wood2);
    m.scale.setScalar(s);
    m.position.set(i * 1.5, 0, 0);
    m.rotation.y = i * 0.3;
    if (i === 3) m.scale.x *= -1; // espejada
    inner.add(m);
  }
  const r = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 4), rope);
  r.position.set(2, 1, 0);
  inner.add(r);
  const spinner = new THREE.Group();
  spinner.name = 'Estrella_principal';
  spinner.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), rope));
  spinner.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 2, 0.5), rope));
  inner.add(spinner);
  return root;
}

test('mergeByMaterial: los mismos triángulos en el mismo sitio y orientados igual, con una malla por material', () => {
  const root = sampleModel();
  dedupeMaterials(root);
  const before = worldTriangles(root);
  const { before: nb, after } = mergeByMaterial(root, { keep: (o) => o.name === 'Estrella_principal' });
  assert.equal(nb, 7);
  assert.equal(after, 2, 'madera (6 piezas, 2 materiales idénticos) y soga');
  assert.deepEqual(worldTriangles(root), before);
  // La pieza que gira sigue aparte con sus dos mallas
  const star = root.getObjectByName('Estrella_principal');
  assert.ok(star && countMeshes(star) === 2);
  // Atributos en Float32 sin normalizar (ya sin la escala del nodo), índice conservado
  const merged = root.children.find((o) => o.isMesh && o.material.name.startsWith('madera'));
  assert.ok(merged.geometry.attributes.position.array instanceof Float32Array);
  assert.equal(merged.geometry.attributes.position.normalized, false);
  assert.ok(merged.geometry.index, 'con índice');
  // Normales unitarias
  const nrm = merged.geometry.attributes.normal;
  for (let i = 0; i < nrm.count; i += 7) assert.ok(Math.abs(Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i)) - 1) < 1e-3);
});

test('dedupeMaterials une copias idénticas pero no las que se animan por material', () => {
  const a = new THREE.MeshStandardMaterial({ name: 'Luz_navidad_1', color: 0xff0000, emissive: 0xff0000 });
  const b = a.clone();
  b.name = 'Luz_navidad_2';
  const c = new THREE.MeshStandardMaterial({ name: 'x', color: 0x00ff00 });
  const d = c.clone();
  const root = new THREE.Group();
  for (const m of [a, b, c, d]) root.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
  assert.equal(dedupeMaterials(root, { keepMaterial: (m) => /Luz_navidad_/.test(m.name) }), 3);
  assert.notEqual(root.children[0].material, root.children[1].material, 'cada luz con su material');
  assert.equal(root.children[2].material, root.children[3].material);
  // Un color distinto no se une
  const e = c.clone();
  e.color.set(0x0000ff);
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), e));
  assert.equal(dedupeMaterials(root, { keepMaterial: (m) => /Luz_navidad_/.test(m.name) }), 4);
});

test('mergeMeshGeometries con bakeColor: el color de cada material pasa a los vértices', () => {
  const red = new THREE.MeshToonMaterial({ color: 0xff0000 });
  const blue = new THREE.MeshToonMaterial({ color: 0x0000ff });
  const m1 = new THREE.Mesh(new THREE.BoxGeometry(), red);
  const m2 = new THREE.Mesh(new THREE.BoxGeometry(), blue);
  m2.position.x = 3;
  m1.updateMatrixWorld(); m2.updateMatrixWorld();
  const g = mergeMeshGeometries([m1, m2], new THREE.Matrix4(), { bakeColor: true });
  const col = g.attributes.color;
  assert.equal(col.count, 48);
  assert.deepEqual([col.getX(0), col.getY(0), col.getZ(0)], [red.color.r, red.color.g, red.color.b]);
  assert.deepEqual([col.getX(30), col.getY(30), col.getZ(30)], [blue.color.r, blue.color.g, blue.color.b]);
  assert.ok(Math.abs(g.boundingBox.max.x - 3.5) < 1e-6);
});

test('colorToVertex: materiales que solo cambian de color en una malla, con el color en los vértices; las luces aparte', () => {
  const map = new THREE.Texture();
  const tones = [0xd9c8b0, 0xcbb79c, 0xe0d2bd].map((c, i) => new THREE.MeshStandardMaterial({ name: `tablon_${i}`, color: c, map }));
  const light = new THREE.MeshStandardMaterial({ name: 'Luz_navidad_1', color: 0xd9c8b0, map });
  const root = new THREE.Group();
  tones.forEach((m, i) => { const b = new THREE.Mesh(new THREE.BoxGeometry(), m); b.position.x = i * 2; root.add(b); });
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), light));
  mergeByMaterial(root, { colorToVertex: true, minMeshes: 1, keepMaterial: (m) => /Luz_navidad_/.test(m.name) });
  const merged = root.children.filter((o) => o.isMesh);
  assert.equal(merged.length, 2);
  const wood = merged.find((o) => o.material !== light);
  assert.equal(wood.material.vertexColors, true);
  assert.equal(wood.material.map, map, 'misma textura (no se copia)');
  assert.equal(wood.material.color.getHex(), 0xffffff);
  const col = wood.geometry.attributes.color;
  for (let i = 0; i < 3; i++) {
    const c = tones[i].color;
    for (const [a, b] of [[col.getX(i * 24), c.r], [col.getY(i * 24), c.g], [col.getZ(i * 24), c.b]]) assert.ok(Math.abs(a - b) < 1e-6);
  }
  assert.ok(merged.some((o) => o.material === light), 'la luz con su material');
});

test('modelMerge: mergeSceneToWorldGeometry funde todo en mundo (Float32, UV de relleno, normales calculadas)', () => {
  const root = new THREE.Group();
  root.position.set(10, 0, 0);
  const box = quantizedBox(2, 2, 2);
  const a = new THREE.Mesh(box.g, new THREE.MeshBasicMaterial());
  a.scale.setScalar(box.s);
  const plain = new THREE.BufferGeometry();
  plain.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  const b = new THREE.Mesh(plain, new THREE.MeshBasicMaterial());
  b.position.set(0, 5, 0);
  root.add(a, b);
  const seen = [];
  const g = mergeSceneToWorldGeometry(root, (m) => seen.push(m));
  assert.deepEqual(seen, [a, b]);
  assert.ok(g.attributes.position.array instanceof Float32Array);
  assert.equal(g.attributes.uv.count, g.attributes.position.count);
  assert.equal(g.attributes.normal.count, g.attributes.position.count);
  g.computeBoundingBox();
  assert.ok(Math.abs(g.boundingBox.min.x - 9) < 1e-3 && Math.abs(g.boundingBox.max.y - 6) < 1e-3, 'en coordenadas de mundo');
  assert.equal(mergeSceneToWorldGeometry(new THREE.Group()), null);
});
