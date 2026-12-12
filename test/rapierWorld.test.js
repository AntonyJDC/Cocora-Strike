// Mundo de colisión Rapier (fase 1: consultas): misma geometría que antes y edificaciones con su malla real
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  generateCocoraMap,
  DEFAULT_MAP_SEED,
  initPhysicsEngine,
  attachPhysicsWorld,
  disposePhysicsWorld,
  getEraCollisionMesh,
  raycastVoxels,
  raycastVoxelsLegacy,
  hasLineOfSight
} from '../shared/mapData.js';
import { ERA_PROXY_PARTS, ERA_STRUCTURE_MODELS, eraStructureSize } from '../shared/map/eraStructures.js';

let map;
before(async () => {
  await initPhysicsEngine({ loadAsset: (rel) => fs.readFile(path.join('client/assets/models', rel)) });
  map = generateCocoraMap(DEFAULT_MAP_SEED);
  attachPhysicsWorld(map);
});

function rng(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

test('rapierWorld: el terreno coincide con getTerrainHeightAt (misma triangulación)', () => {
  const r = rng(3);
  for (let i = 0; i < 400; i++) {
    const x = (r() - 0.5) * 630;
    const z = (r() - 0.5) * 630;
    const hit = raycastVoxels(map, { x, y: 400, z }, { x: 0, y: -1, z: 0 }, 800);
    assert.ok(hit.hit);
    // Un rayo vertical puede chocar antes con un techo o un muro: solo se compara si llegó al suelo
    if (hit.collider) continue;
    assert.ok(Math.abs(400 - hit.dist - map.getTerrainHeightAt(x, z)) < 0.002, `(${x.toFixed(1)}, ${z.toFixed(1)})`);
  }
});

test('rapierWorld: cajas y cilindros dan la misma distancia y el mismo colisionador que antes', () => {
  const r = rng(11);
  const cols = map.colliders.allColliders.filter((c) => c.tag !== 'era_structure' && c.enabled !== false);
  let checked = 0;
  let sameObject = 0;
  for (let i = 0; i < 600; i++) {
    const c = cols[Math.floor(r() * cols.length)];
    const cx = c.type === 'box' ? (c.minX + c.maxX) / 2 : c.x;
    const cz = c.type === 'box' ? (c.minZ + c.maxZ) / 2 : c.z;
    const cy = (c.minY + c.maxY) / 2;
    const a = r() * Math.PI * 2;
    const o = { x: cx + Math.cos(a) * 6, y: cy + (r() - 0.5), z: cz + Math.sin(a) * 6 };
    // Un rayo que nace dentro de una caja (un muro o una losa gruesa) lo cuenta Rapier en 0 y el legado no: fuera
    const inside = map.colliders.queryNear(o.x, o.z, 2).some((k) => k.enabled !== false && k.type === 'box' && o.x > k.minX && o.x < k.maxX && o.y > k.minY && o.y < k.maxY && o.z > k.minZ && o.z < k.maxZ);
    if (inside) continue;
    const len = Math.hypot(cx - o.x, cy - o.y, cz - o.z);
    const d = { x: (cx - o.x) / len, y: (cy - o.y) / len, z: (cz - o.z) / len };
    const legacy = raycastVoxelsLegacy(map, o, d, 12);
    const rapier = raycastVoxels(map, o, d, 12);
    // Solo impactos de colisionadores en ambos (el terreno legado se aproxima por pasos de 0.45 m)
    if (!legacy.collider || !rapier.collider || legacy.collider.tag === 'era_structure' || rapier.collider.tag === 'era_structure') continue;
    assert.ok(Math.abs(rapier.dist - legacy.dist) < 0.005, `dist ${rapier.dist} vs ${legacy.dist}`);
    // Mismo objeto (puertas y ventanas dependen de él), salvo empates exactos entre colisionadores pegados
    if (rapier.collider === legacy.collider) sameObject++;
    checked++;
  }
  assert.ok(checked > 200, `rayos comparados: ${checked}`);
  assert.ok(sameObject / checked > 0.99, `mismo colisionador en ${sameObject}/${checked}`);
});

test('rapierWorld: una puerta o ventana desactivada (abierta/rota) no bloquea el rayo', () => {
  const door = map.colliders.allColliders.find((c) => c.tag === 'door' && c.type === 'box');
  assert.ok(door, 'el mapa tiene puertas');
  const cx = (door.minX + door.maxX) / 2;
  const cy = (door.minY + door.maxY) / 2;
  const cz = (door.minZ + door.maxZ) / 2;
  const alongX = door.maxX - door.minX < door.maxZ - door.minZ;
  const o = alongX ? { x: cx - 1.5, y: cy, z: cz } : { x: cx, y: cy, z: cz - 1.5 };
  const d = alongX ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
  const closed = raycastVoxels(map, o, d, 1.6);
  assert.equal(closed.collider, door);
  door.enabled = false;
  try {
    const open = raycastVoxels(map, o, d, 1.6);
    assert.notEqual(open.collider, door);
  } finally {
    door.enabled = true;
  }
});

test('rapierWorld: las edificaciones GLB tienen la medida de su caja y dejan pasar por sus huecos', () => {
  for (const key of Object.keys(ERA_STRUCTURE_MODELS)) {
    const mesh = getEraCollisionMesh(key);
    assert.ok(mesh && mesh.indices.length > 0, `malla de ${key}`);
    // El árbol de Navidad: sus cables y adornos finos no entran a la malla simplificada (su colisión sale de algunas piezas)
    if (key in ERA_PROXY_PARTS) continue;
    const { w, h, d } = eraStructureSize(key);
    const ex = mesh.max[0] - mesh.min[0];
    const ey = mesh.max[1] - mesh.min[1];
    const ez = mesh.max[2] - mesh.min[2];
    // Las proporciones de ERA_STRUCTURE_MODELS están redondeadas: hasta 2 % de diferencia con el GLB
    const tol = 0.02 * Math.max(w, h, d);
    assert.ok(Math.abs(ex - w) < tol && Math.abs(ey - h) < tol && Math.abs(ez - d) < tol,
      `${key}: malla ${ex.toFixed(2)}x${ey.toFixed(2)}x${ez.toFixed(2)} vs caja ${w}x${h}x${d}`);
  }
  // Rayos horizontales que cruzan la caja de cada edificación: la caja maciza los detenía todos;
  // la malla real deja pasar algunos (aleros, porches, huecos, esquinas vacías)
  const r = rng(5);
  let boxBlocked = 0;
  let meshPassed = 0;
  for (const e of map.eraStructures) {
    for (let k = 0; k < 40; k++) {
      const y = e.y + 0.4 + r() * (e.h - 0.6);
      const off = (r() - 0.5) * Math.min(e.w, e.d) * 0.9;
      const o = { x: e.x - 30, y, z: e.z + off };
      const d = { x: 1, y: 0, z: 0 };
      const legacy = raycastVoxelsLegacy(map, o, d, 30);
      if (legacy.collider?.tag !== 'era_structure') continue;
      boxBlocked++;
      const hit = raycastVoxels(map, o, d, 30);
      if (!(hit.collider?.tag === 'era_structure' && Math.abs(hit.dist - legacy.dist) < 0.05)) meshPassed++;
    }
  }
  assert.ok(boxBlocked > 100, `rayos contra cajas: ${boxBlocked}`);
  assert.ok(meshPassed > 0, 'la malla real no es una caja maciza');
});

test('rapierWorld: línea de visión igual que antes en cielo abierto y a través del terreno', () => {
  const ground = map.getTerrainHeightAt(0, 0);
  assert.equal(hasLineOfSight(map, { x: 0, y: 200, z: 0 }, { x: 5, y: 200, z: 5 }), true);
  assert.equal(hasLineOfSight(map, { x: 0, y: ground + 100, z: 0 }, { x: 0, y: ground - 20, z: 0 }), false);
});

test('rapierWorld: el borde del mundo bloquea y es determinista entre dos mundos del mismo mapa', () => {
  const edge = raycastVoxels(map, { x: 300, y: 300, z: 0 }, { x: 1, y: 0, z: 0 }, 100);
  assert.ok(edge.hit && Math.abs(edge.dist - 20) < 1e-6);
  const other = generateCocoraMap(DEFAULT_MAP_SEED);
  attachPhysicsWorld(other);
  const r = rng(21);
  for (let i = 0; i < 300; i++) {
    const o = { x: (r() - 0.5) * 600, y: 20 + r() * 60, z: (r() - 0.5) * 600 };
    const a = r() * Math.PI * 2;
    const d = { x: Math.cos(a), y: -0.2 - r() * 0.5, z: Math.sin(a) };
    const h1 = raycastVoxels(map, o, d, 200);
    const h2 = raycastVoxels(other, o, d, 200);
    assert.equal(h1.hit, h2.hit);
    assert.equal(h1.dist, h2.dist);
  }
  disposePhysicsWorld(other);
});

test('rapierWorld: al liberar el mundo se vuelve a los raycasts anteriores sin errores', () => {
  const m = generateCocoraMap(DEFAULT_MAP_SEED);
  attachPhysicsWorld(m);
  assert.ok(m.physics);
  disposePhysicsWorld(m);
  assert.equal(m.physics, null);
  const hit = raycastVoxels(m, { x: 0, y: 150, z: 0 }, { x: 0, y: -1, z: 0 }, 400);
  assert.ok(hit.hit);
});

test('un mapa a medio armar que se descarta suelta su mundo de Rapier, en la sala también', async () => {
  const { default: R } = await import('@dimforge/rapier3d-deterministic-compat');
  const { attachPhysicsWorldSteps } = await import('../shared/physics/rapierWorld.js');
  const { GameRoom } = await import('../server/gameRoom.js');
  const { free } = R.World.prototype;
  const freed = [];
  R.World.prototype.free = function () {
    freed.push(this);
    return free.call(this);
  };
  try {
    const fresh = generateCocoraMap(DEFAULT_MAP_SEED + 1);
    const steps = attachPhysicsWorldSteps(fresh);
    for (let i = 0; i < 3; i++) steps.next();
    steps.return();
    assert.equal(freed.length, 1);
    assert.ok(!fresh.physics);
    // Entero: sigue vivo hasta que se descarta
    attachPhysicsWorld(fresh);
    assert.equal(freed.length, 1);
    assert.ok(fresh.physics.world);

    const room = new GameRoom({ emit() {}, to() { return this; } });
    clearTimeout(room.tickInterval);
    /** Deja el mapa siguiente a medias, ya con su mundo empezado. */
    const half = () => {
      room.prepareNextMap();
      const job = room.nextMap;
      while (!job.map) job.steps.next();
      job.steps.next();
      assert.ok(!job.done && !job.map.physics);
      freed.length = 0;
    };
    half();
    room.pickNextSeed();
    room.prepareNextMap(); // se elige otra semilla
    assert.equal(freed.length, 1, 'al preparar otro');
    half();
    disposePhysicsWorld(room.takeNextMap(room.nextMap.seed + 1));
    assert.equal(freed.length, 2, 'al empezar con otra semilla: el abandonado y el que se acaba de soltar aquí');
    disposePhysicsWorld(room.map);
    disposePhysicsWorld(fresh);
  } finally {
    R.World.prototype.free = free;
  }
});
