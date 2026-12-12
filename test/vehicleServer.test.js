// test/vehicleServer.test.js
// Vehículos en la partida (servidor): aparecen, se sube y se baja, cambio de asiento, conductor que muere o se va,
// y dos jugadores por el mismo asiento.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE } from '../shared/config.js';
import { VEHICLE_SPAWNS, VEHICLE_TYPES, seatWorldPos } from '../shared/vehicles.js';
import { sanitizers } from '../server/validation.js';
import { C2S } from '../shared/protocol.js';

function makeRoom({ practice = false, humans = 2 } = {}) {
  const io = { emit() {}, to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  for (let i = 1; i <= humans; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  room.startGame({ autoFillBots: false, botCount: 0, practice });
  clearInterval(room.tickInterval);
  const ps = [...room.players.values()].filter((p) => !p.isBot);
  for (const p of ps) {
    p.state = PLAYER_STATE.GROUND;
    p.onGround = true;
  }
  return { room, ps };
}

/** Pone al jugador junto al vehículo (al lado de su asiento `seat`). */
function besides(room, p, veh, seat = 0) {
  const s = seatWorldPos(veh, VEHICLE_TYPES[veh.type], seat, { x: 0, y: 0, z: 0 });
  p.x = s.x + Math.cos(veh.heading) * 1.4;
  p.z = s.z - Math.sin(veh.heading) * 1.4;
  p.y = room.map.getGroundHeightAt(p.x, p.z, veh.y + 2);
}
const byType = (room, type) => [...room.vehicles.values()].find((v) => v.type === type);

test('al empezar hay todos los vehículos (5 más en práctica), parados sobre el suelo', () => {
  const { room } = makeRoom();
  assert.equal(room.vehicles.size, VEHICLE_SPAWNS.length);
  for (const v of room.vehicles.values()) {
    const g = room.map.getGroundHeightAt(v.x, v.z, v.y + 1.2);
    assert.ok(Math.abs(v.y - g) < 0.6, `${v.id} a ${(v.y - g).toFixed(2)} m del suelo`);
    assert.equal(v.speed, 0);
    assert.equal(v.occupants.length, VEHICLE_TYPES[v.type].seats.length);
  }
  const { room: pr } = makeRoom({ practice: true, humans: 1 });
  assert.equal(pr.vehicles.size, VEHICLE_SPAWNS.length + 5);
});

test('subir: el conductor primero; lejos no se sube; ocupado pasa al siguiente libre', () => {
  const { room, ps } = makeRoom();
  const [a, b] = ps;
  const hum = byType(room, 'hummer');
  // Lejos
  a.x = hum.x + 20;
  a.z = hum.z;
  room.handleVehicleEnter(a.id, hum.id);
  assert.equal(a.state, PLAYER_STATE.GROUND);
  // Cerca: conductor
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  assert.equal(a.state, PLAYER_STATE.VEHICLE);
  assert.equal(a.seat, 0);
  assert.equal(hum.occupants[0], a.id);
  // El segundo: siguiente asiento libre
  besides(room, b, hum, 1);
  room.handleVehicleEnter(b.id, hum.id);
  assert.equal(b.seat, 1);
});

test('dos piden el mismo vehículo en el mismo tick: uno conduce y el otro va al siguiente o no entra', () => {
  const { room, ps } = makeRoom();
  const [a, b] = ps;
  const bike = byType(room, 'bicycle');
  besides(room, a, bike, 0);
  besides(room, b, bike, 0);
  room.handleVehicleEnter(a.id, bike.id);
  room.handleVehicleEnter(b.id, bike.id);
  assert.equal(a.seat, 0);
  assert.equal(b.state, PLAYER_STATE.GROUND, 'la bici solo tiene un asiento');
  assert.deepEqual(bike.occupants, [a.id]);
});

test('el conductor que muere o se desconecta deja el asiento libre y el vehículo frena solo', () => {
  const { room, ps } = makeRoom();
  const [a, b] = ps;
  const hum = byType(room, 'hummer');
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  hum.vx = Math.sin(hum.heading) * 15;
  hum.vz = Math.cos(hum.heading) * 15;
  hum.speed = 15;
  room.damagePlayer(a, 999, null, 'test');
  assert.equal(hum.occupants[0], null);
  assert.notEqual(a.state, PLAYER_STATE.VEHICLE);
  for (let i = 0; i < 6 * 20; i++) room.updateVehicles(0.05, Date.now());
  assert.ok(Math.abs(hum.speed) < 0.1, `velocidad ${hum.speed.toFixed(2)}`);
  // Desconexión
  const moto = byType(room, 'moto');
  besides(room, b, moto, 0);
  room.handleVehicleEnter(b.id, moto.id);
  assert.equal(moto.occupants[0], b.id);
  room.removePlayer(b.id);
  assert.equal(moto.occupants[0], null);
});

test('bajar: fuera del vehículo, de pie; a más de 8 m/s hace daño', () => {
  const { room, ps } = makeRoom();
  const [a] = ps;
  const hum = byType(room, 'hummer');
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  room.handleVehicleExit(a.id);
  assert.equal(a.state, PLAYER_STATE.GROUND);
  assert.equal(a.vehicleId, null);
  assert.equal(hum.occupants[0], null);
  assert.ok(Math.hypot(a.x - hum.x, a.z - hum.z) > VEHICLE_TYPES.hummer.width / 2, 'fuera de la carrocería');
  assert.equal(a.hp, 100);
  // A 15 m/s
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  hum.vx = Math.sin(hum.heading) * 15;
  hum.vz = Math.cos(hum.heading) * 15;
  room.handleVehicleExit(a.id);
  assert.ok(a.hp < 100, `vida ${a.hp}`);
});

test('B pasa al siguiente asiento libre', () => {
  const { room, ps } = makeRoom();
  const [a, b] = ps;
  const hum = byType(room, 'hummer');
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  besides(room, b, hum, 1);
  room.handleVehicleEnter(b.id, hum.id);
  room.handleVehicleSeat(a.id);
  assert.equal(a.seat, 2, 'el 1 está ocupado: pasa al 2');
  assert.deepEqual(hum.occupants, [null, b.id, a.id, null]);
});

test('mensajes de vehículos: id válido o se descartan', () => {
  assert.deepEqual(sanitizers[C2S.VEHICLE_ENTER]({ vehicleId: 'veh_3' }), { vehicleId: 'veh_3' });
  assert.equal(sanitizers[C2S.VEHICLE_ENTER]({}), null);
  assert.deepEqual(sanitizers[C2S.VEHICLE_FLIP]({ vehicleId: 'veh_3' }), { vehicleId: 'veh_3' });
});

test('snapshot: los vehículos viajan en el world_tick y los ocupantes llevan su vehículo y asiento', async () => {
  const { WorldTickDecoder } = await import('../shared/snapshotCodec.js');
  let last = null;
  const io = { emit(ev, d) { if (ev === 'world_tick') last = d; }, to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  room.addHumanPlayer({ id: 'p1', emit() {} }, 'A');
  room.addHumanPlayer({ id: 'p2', emit() {} }, 'B');
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  const a = room.players.get('p1');
  a.state = PLAYER_STATE.GROUND;
  const hum = [...room.vehicles.values()].find((v) => v.type === 'hummer');
  besides(room, a, hum, 0);
  room.handleVehicleEnter(a.id, hum.id);
  const dec = new WorldTickDecoder();
  room.tick();
  const snap = dec.decode(last);
  const sv = snap.vehicles.find((v) => v.id === hum.id);
  assert.ok(sv, 'el Hummer ocupado viaja');
  assert.equal(sv.occupants.split(',')[0], 'p1');
  assert.equal(snap.players.p1.vehicleId, hum.id);
  assert.equal(snap.players.p1.seat, 0);
  assert.equal(snap.players.p1.state, PLAYER_STATE.VEHICLE);
});

test('parados no gastan red: sin velocidad residual (solo viajan en los fotogramas clave)', () => {
  const { room } = makeRoom();
  for (let i = 0; i < 10; i++) room.updateVehicles(0.05, Date.now());
  for (const v of room.serializeVehicles()) {
    assert.equal(v.vx + v.vy + v.vz + v.speed, 0, `${v.id} (${v.type}) vy ${v.vy}`);
    assert.ok(v.flags & 8, `${v.id} en el suelo`);
  }
});
