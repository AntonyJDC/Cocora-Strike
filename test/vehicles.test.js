// test/vehicles.test.js
// Vehículos de tierra: tipos con las cifras del diseño, puntos de aparición y geometría de asientos y salidas.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VEHICLE_TYPES, VEHICLE_SPAWNS, seatWorldPos, exitCandidates } from '../shared/vehicles.js';
import { WORLD_HALF, generateCocoraMap } from '../shared/mapData.js';
import { getWaterDepthAt } from '../shared/physics/collision.js';

const near = (a, b, tol) => Math.abs(a - b) <= tol;

test('tipos: plazas, velocidades y vidas del spec', () => {
  const { bicycle, moto, hummer } = VEHICLE_TYPES;
  assert.deepEqual([bicycle, moto, hummer].map((t) => t.seats.length), [1, 2, 4]);
  for (const t of [bicycle, moto, hummer]) assert.equal(t.seats.filter((s) => s.driver).length, 1, t.id);
  assert.ok(near(bicycle.maxSpeed, 9, 1) && near(moto.maxSpeed, 24, 1) && near(hummer.maxSpeed, 21, 1));
  assert.deepEqual([bicycle.maxHp, moto.maxHp, hummer.maxHp], [null, 350, 1500]);
  assert.equal(hummer.bulletMult, 1);
  assert.equal(hummer.explosiveMult, 2.5);
  assert.deepEqual([bicycle.wadeDepth, moto.wadeDepth, hummer.wadeDepth], [0.5, 0.6, 1.0]);
  // El conductor no dispara; en la moto el parrillero sí; en el Hummer los tres pasajeros
  for (const t of [bicycle, moto, hummer]) assert.equal(t.seats.find((s) => s.driver).canShoot, false, t.id);
  assert.equal(moto.seats[1].canShoot, true);
  assert.deepEqual(hummer.seats.slice(1).map((s) => s.canShoot), [true, true, true]);
});

test('puntos de aparición: 24 (21 de tierra y 3 helicópteros), dentro del mapa y fuera del agua', () => {
  assert.equal(VEHICLE_SPAWNS.length, 24);
  const map = generateCocoraMap(7);
  for (const s of VEHICLE_SPAWNS) {
    assert.ok(VEHICLE_TYPES[s.type], s.type);
    assert.ok(Math.abs(s.x) < WORLD_HALF - 20 && Math.abs(s.z) < WORLD_HALF - 20, `${s.type} (${s.x}, ${s.z})`);
    assert.equal(getWaterDepthAt(map, s.x, s.z), 0, `${s.type} (${s.x}, ${s.z}) en el agua`);
    assert.ok(map.getSlopeAt(s.x, s.z) < 0.3, `${s.type} (${s.x}, ${s.z}) en una ladera`);
  }
  const count = (t) => VEHICLE_SPAWNS.filter((s) => s.type === t).length;
  assert.ok(count('hummer') >= 3 && count('moto') >= 4 && count('bicycle') >= 3);
  assert.ok(count('humvee') >= 2 && count('humvee_torreta') >= 2, 'los dos Humvee de Meshy');
});

test('asientos en el mundo siguen el rumbo y las salidas quedan fuera de la carrocería', () => {
  const t = VEHICLE_TYPES.hummer;
  const veh = { x: 10, y: 5, z: -4, heading: Math.PI / 2, pitch: 0, roll: 0 };
  const out = { x: 0, y: 0, z: 0 };
  // Rumbo π/2: el frente mira a +X; el conductor va delante del centro
  seatWorldPos(veh, t, 0, out);
  assert.ok(out.x > veh.x + 0.2, `conductor delante (x ${out.x.toFixed(2)})`);
  assert.ok(out.y > veh.y, 'sentado por encima del suelo');
  // Con rumbo 0 el frente es +Z
  seatWorldPos({ ...veh, heading: 0 }, t, 0, out);
  assert.ok(out.z > veh.z + 0.2);
  const exits = Array.from({ length: 6 }, () => ({ x: 0, y: 0, z: 0 }));
  const n = exitCandidates(veh, t, 0, exits);
  assert.equal(n, 5);
  const seatPos = seatWorldPos(veh, t, 0, { x: 0, y: 0, z: 0 });
  const d = Math.hypot(exits[0].x - veh.x, exits[0].z - veh.z);
  assert.ok(d >= t.width / 2 + 0.5, `primera salida a ${d.toFixed(2)} m del centro`);
  assert.ok(Math.hypot(seatPos.x - exits[0].x, seatPos.z - exits[0].z) < 3, 'junto a su asiento');
  // Del lado del asiento. Lateral del vehículo con rumbo π/2: +X del vehículo (izquierda del conductor) es -Z del mundo
  const sideWorld = -(exits[0].z - veh.z);
  assert.equal(Math.sign(sideWorld), t.seats[0].exitSide);
});
