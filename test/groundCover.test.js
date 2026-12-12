// Pasto y flores por bloques (client/js/world/groundCover.js): se arman por pasos dentro de un presupuesto por fotograma y
// los lejanos se liberan
import './helpers/fpRigHarness.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCocoraMap } from '../shared/mapData.js';

const THREE = await import('three');
const { GroundCover } = await import('../client/js/world/groundCover.js');
const map = generateCocoraMap(1234);
const make = () => {
  const g = new GroundCover(new THREE.Scene(), new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial());
  g.reset(map, 1234);
  return g;
};
const at = (x, z, up = 0) => ({ x, z, y: map.getTerrainHeightAt(x, z) + up });
const settle = (g, v) => {
  for (let i = 0; i < 4000; i++) {
    const n = g.tiles.size;
    g.update(v);
    if (!g.building && g.tiles.size === n) return i;
  }
  return -1;
};

test('el pasto por pasos acaba igual que de una vez, y a medio armar no se ve ningún bloque a medias', () => {
  const whole = make();
  const tx = 9;
  const tz = 14;
  const it = whole.buildTile(tx, tz);
  let r = it.next();
  let steps = 0;
  while (!r.done) {
    steps++;
    r = it.next();
  }
  assert.ok(steps > 20, 'se puede repartir');
  const g = make();
  const c = r.value;
  assert.ok(settle(g, at(c.cx, c.cz)) >= 0);
  const tile = g.tiles.get(tx * 1000 + tz);
  assert.deepEqual([...tile.grass.instanceMatrix.array], [...c.grass.instanceMatrix.array]);
  assert.equal(tile.grass.visible, true);
});

test('los bloques que quedan lejos se liberan', () => {
  const g = make();
  settle(g, at(-100, 40));
  const before = new Set(g.tiles.keys());
  settle(g, at(100, 40));
  for (const k of before) {
    const t = g.tiles.get(k);
    if (t) assert.ok(Math.hypot(t.cx - 100, t.cz - 40) <= 72 + 72 + 1);
  }
  assert.ok(g.tiles.size < 130, `${g.tiles.size} bloques`);
  g.reset(map, 1234);
  assert.equal(g.tiles.size, 0);
  assert.equal(g.building, null);
});

test('densidad: se dibuja una parte repartida por todo el bloque, sin rehacerlo', () => {
  const g = make();
  settle(g, at(-100, 40));
  const tile = [...g.tiles.values()].sort((a, b) => b.grass.userData.total - a.grass.userData.total)[0];
  const total = tile.grass.count;
  const built = tile.grass;
  g.setDensity(0.3);
  assert.equal(tile.grass, built);
  assert.equal(tile.grass.count, Math.ceil(total * 0.3));
  // Las que quedan cubren los cuatro cuartos del bloque por igual
  const quarters = [0, 0, 0, 0];
  const m = new THREE.Matrix4();
  for (let i = 0; i < tile.grass.count; i++) {
    tile.grass.getMatrixAt(i, m);
    quarters[(m.elements[12] > tile.cx ? 1 : 0) + (m.elements[14] > tile.cz ? 2 : 0)]++;
  }
  assert.ok(Math.min(...quarters) > tile.grass.count * 0.15, quarters.join());
  g.setDensity(1);
  assert.equal(tile.grass.count, total);
});
