// test/antitanque.test.js
// Javelin y lanzacohetes contra vehículos, en la partida de verdad: cuántos hacen falta y que el misil alcance a uno en marcha.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE, EXPLOSIVES, WEAPONS } from '../shared/config.js';
import { VEHICLE_TYPES } from '../shared/vehicles.js';
import { findLockCandidate } from '../shared/javelinLock.js';
import { TICK_DT as TICK } from '../server/room/constants.js';

/** Una sola sala (armar el mapa es lo que tarda): cada prueba repara el vehículo que usa y aparta los demás. */
let room = null;
function battlefield(type) {
  if (!room) {
    room = new GameRoom({ emit() {}, to: () => ({ emit() {} }) });
    for (const id of ['a', 'b']) room.addHumanPlayer({ id, emit() {} }, id);
    room.startGame({ autoFillBots: false, botCount: 0 });
    clearInterval(room.tickInterval);
    room.allVehicles = [...room.vehicles.values()].map((v) => ({ v, x: v.x, y: v.y, z: v.z }));
  }
  const a = room.players.get('a');
  const spot = room.allVehicles.find((s) => s.v.type === type);
  const veh = spot.v;
  room.vehicles.clear();
  room.vehicles.set(veh.id, veh);
  room.projectiles.clear();
  Object.assign(veh, { x: spot.x, y: spot.y, z: spot.z, vx: 0, vz: 0, hp: VEHICLE_TYPES[type].maxHp, destroyedAt: 0 });
  Object.assign(a, { state: PLAYER_STATE.GROUND, alive: true, hp: 100, x: veh.x, y: veh.y, z: veh.z - 70 });
  return { room, a, veh };
}
/** Cohetes directos a la carrocería hasta destruirlo. */
function hitsToDestroy(type, weapon) {
  const { room, a, veh } = battlefield(type);
  let n = 0;
  while (!veh.destroyedAt && n < 40) {
    n++;
    room.applyBlast(veh.x, veh.y + 0.6, veh.z, EXPLOSIVES[weapon], a, Date.now());
  }
  return n;
}

test('Javelin: destruye de uno cualquier vehículo menos el tanque, que aguanta dos', () => {
  for (const type of ['moto', 'hummer', 'helicopter', 'humvee_torreta', 'camion_misiles', 'buggy_militar', 'littlebird']) assert.equal(hitsToDestroy(type, 'javelin'), 1, type);
  assert.equal(hitsToDestroy('tanque', 'javelin'), 2);
});

test('RPG: moto y buggy de uno, Hummer y helicóptero de dos, camión de tres, tanque de cinco', () => {
  const want = { moto: 1, buggy_militar: 1, hummer: 2, helicopter: 2, littlebird: 2, camion_misiles: 3, tanque: 5 };
  for (const [type, n] of Object.entries(want)) assert.equal(hitsToDestroy(type, 'rocket'), n, type);
});

test('una granada sigue sin ser un antitanque', () => {
  assert.ok(hitsToDestroy('hummer', 'v2:granada-fragmentacion') >= 5);
});

test('misil fijado a un Hummer en marcha: lo alcanza y lo destruye', () => {
  const { room, a, veh } = battlefield('hummer');
  const y0 = 140; // por encima del mapa: solo cuenta la guía
  Object.assign(veh, { y: y0, vx: 18, vz: 0 });
  a.y = y0;
  let now = Date.now();
  room.launchHeavyProjectile(a, { x: a.x, y: y0 + 1.6, z: a.z }, { x: 0, y: 0, z: 1 }, WEAPONS.javelin, now, { x: veh.x, y: y0 + 1, z: veh.z, lockId: veh.id });
  for (let i = 0; i < 400 && !veh.destroyedAt && room.projectiles.size; i++) {
    now += TICK * 1000;
    veh.x += 18 * TICK;
    room.updateExplosives(TICK, now);
  }
  assert.ok(veh.destroyedAt, 'el misil lo persigue aunque se mueva a 65 km/h');
});

test('fijado: entre un vehículo y una persona a su lado, el vehículo; sin vehículo, la persona', () => {
  const { map } = battlefield('tanque').room;
  const eye = { x: 0, y: 150, z: 0 };
  const list = [{ id: 'ana', x: 1.2, y: 149, z: 80 }, { id: 'veh_1', x: 2, y: 149, z: 80, vehicle: true }];
  assert.equal(findLockCandidate(map, eye, { x: 0, y: 0, z: 1 }, list, 320, 18)?.lockId, 'veh_1');
  assert.equal(findLockCandidate(map, eye, { x: 0, y: 0, z: 1 }, list.slice(0, 1), 320, 18)?.lockId, 'ana');
  assert.ok(VEHICLE_TYPES.tanque.maxHp > 0);
});
