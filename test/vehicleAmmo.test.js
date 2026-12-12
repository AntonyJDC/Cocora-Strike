// test/vehicleAmmo.test.js
// Munición a la vista de los vehículos (misiles del camión, cohetes del Little Bird): el servidor lanza siempre el
// primero que queda, la fila del snapshot lleva la munición y la recarga de las dos armas (también a quien entra tarde y
// con el vehículo vacío) y con solo esos datos cada cliente sabe qué misil falta.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { GAME_PHASE, PLAYER_STATE } from '../shared/config.js';
import { VEHICLE_TYPES, seatWorldPos, worldToVehicleLocal } from '../shared/vehicles.js';
import { S2C } from '../shared/protocol.js';
import { serializeVehicle } from '../server/room/vehicles.js';
import { vehicleDrivingMethods } from '../client/js/player/vehicleDriving.js';
import { WorldTickEncoder, WorldTickDecoder } from '../shared/snapshotCodec.js';
import { VEHICLE_WEAPONS, RELOAD_BYTE, roundLoaded, nextRound, reloadByte } from '../shared/vehicleWeapons.js';

function makeRoom() {
  const shots = [];
  const io = { emit(ev, data) { if (ev === S2C.SHOT_FIRED) shots.push(data); }, to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  room.addHumanPlayer({ id: 'p1', emit() {} }, 'J1');
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  room.phase = GAME_PHASE.PLAYING;
  const p = room.players.get('p1');
  p.state = PLAYER_STATE.GROUND;
  p.onGround = true;
  return { room, p, shots };
}

function driverOf(room, p, type) {
  const veh = [...room.vehicles.values()].find((v) => v.type === type);
  const s = seatWorldPos(veh, VEHICLE_TYPES[type], 0, { x: 0, y: 0, z: 0 });
  p.x = s.x + Math.cos(veh.heading) * 1.4;
  p.z = s.z - Math.sin(veh.heading) * 1.4;
  p.y = room.map.getGroundHeightAt(p.x, p.z, veh.y + 2);
  assert.ok(room.handleVehicleEnter(p.id, veh.id));
  p.yaw = veh.heading;
  p.pitch = 0;
  return veh;
}

/** Proyectiles que siguen puestos con esa munición. */
const loaded = (ammo, mag) => Array.from({ length: mag }, (_, k) => k).filter((k) => roundLoaded(k, ammo, mag));

test('munición → qué misil falta: el que sale es el primero que queda y solo ese se quita', () => {
  for (const mag of [2, 12]) {
    for (let ammo = mag; ammo > 0; ammo--) {
      const before = loaded(ammo, mag);
      const after = loaded(ammo - 1, mag);
      assert.equal(before.length, ammo);
      assert.deepEqual(before.filter((k) => !after.includes(k)), [nextRound(ammo, mag)]);
    }
    assert.deepEqual(loaded(0, mag), []);
  }
});

test('camión: cada disparo sale del riel del misil que se quita y la fila lleva munición y recarga', () => {
  const { room, p, shots } = makeRoom();
  const truck = driverOf(room, p, 'camion_misiles');
  const spec = VEHICLE_WEAPONS.truck_missile;
  const muzzles = VEHICLE_TYPES.camion_misiles.mounts[0].muzzles;
  // Aunque antes se haya disparado otra cosa (contador de bocas), el misil 0 sale del riel 0
  truck.mounts[0].barrel = 7;
  const row0 = serializeVehicle(truck);
  assert.equal(row0.tammo, 2);
  assert.equal(row0.treload, 0);
  for (const k of [0, 1]) {
    truck.mounts[0].lastShot[0] = 0;
    room.handleVehicleFire(p.id, { w: 0, dir: null, viewTime: null });
    assert.equal(shots[k].vbarrel, k);
    const o = worldToVehicleLocal(truck, shots[k].origin.x, shots[k].origin.y, shots[k].origin.z, { x: 0, y: 0, z: 0 });
    assert.equal(Math.sign(o.x - 0.1), Math.sign(muzzles[k][0] - 0.1), `misil ${k}`);
    const row = serializeVehicle(truck);
    assert.equal(row.tammo, 1 - k);
    assert.equal(row.treload > 0, k === 1, 'recarga al vaciarse');
  }
  // A medias de la recarga: la mitad del byte; al acabar, los dos misiles puestos
  const until = truck.mounts[0].reloadUntil[0];
  const half = serializeVehicle(truck, until - spec.reloadMs / 2);
  assert.ok(Math.abs(half.treload - RELOAD_BYTE / 2) <= 1);
  room.updateVehicleMounts(0.05, until - 1);
  assert.equal(serializeVehicle(truck, until - 1).tammo, 0);
  assert.ok(serializeVehicle(truck, until - 1).treload >= 1, 'nunca 0 mientras recarga');
  room.updateVehicleMounts(0.05, until);
  const done = serializeVehicle(truck, until);
  assert.equal(done.tammo, 2);
  assert.equal(done.treload, 0);
});

test('Little Bird: los cohetes alternan los lados aunque las miniguns disparen entre medias', () => {
  const { room, p, shots } = makeRoom();
  const heli = driverOf(room, p, 'littlebird');
  const sides = [];
  for (let i = 0; i < 6; i++) {
    heli.mounts[0].lastShot[0] = heli.mounts[0].lastShot[1] = 0;
    for (let g = 0; g <= i % 3; g++) {
      heli.mounts[0].lastShot[0] = 0;
      room.handleVehicleFire(p.id, { w: 0, dir: null, viewTime: null });
    }
    room.handleVehicleFire(p.id, { w: 1, dir: null, viewTime: null });
    const s = shots[shots.length - 1];
    assert.equal(s.vweapon, 'heli_rocket');
    assert.equal(s.vbarrel, i);
    sides.push(Math.sign(worldToVehicleLocal(heli, s.origin.x, s.origin.y, s.origin.z, { x: 0, y: 0, z: 0 }).x));
  }
  assert.deepEqual(sides, [1, -1, 1, -1, 1, -1]);
  assert.equal(serializeVehicle(heli).tammo2, 6);
});

test('quien entra tarde recibe la munición y la recarga; recargando vacío viaja en cada tick', () => {
  const { room, p } = makeRoom();
  const truck = driverOf(room, p, 'camion_misiles');
  for (let k = 0; k < 2; k++) {
    truck.mounts[0].lastShot[0] = 0;
    room.handleVehicleFire(p.id, { w: 0, dir: null, viewTime: null });
  }
  room.handleVehicleExit(p.id);
  truck.speed = truck.vx = truck.vy = truck.vz = 0;
  truck.onGround = true;
  const until = truck.mounts[0].reloadUntil[0];
  const storm = { x: 0, z: 0, radius: 1000 };
  const frame = (now) => ({ t: now, players: {}, wildlife: [], plane: null, storm, aliveCount: 1, vehicles: [serializeVehicle(truck, now)], interest: [{ x: truck.x, z: truck.z }] });
  const enc = new WorldTickEncoder({ binary: true });
  enc.encode(frame(until - 6000));
  // Sin fotograma clave: aparcado y vacío no viajaría, pero está recargando
  const msg = enc.encode(frame(until - 4500));
  const row = new WorldTickDecoder().decode(msg).vehicles?.[0];
  assert.ok(row, 'la fila viaja');
  assert.equal(row.tammo, 0);
  assert.equal(row.treload, reloadByte(until, until - 4500, VEHICLE_WEAPONS.truck_missile.reloadMs));
  assert.equal(row.treload, RELOAD_BYTE / 2);
});

test('al subir, la munición y la recarga del puesto son las del vehículo (no un cargador lleno)', () => {
  const lp = { ...vehicleDrivingMethods, vehicleAmmo: null };
  const mount = VEHICLE_TYPES.camion_misiles.mounts[0];
  lp.syncVehicleAmmo(mount, { tammo: 0, treload: RELOAD_BYTE / 2 }, 1000);
  assert.deepEqual(lp.vehicleAmmo[0], { ammo: 0, reloadUntil: 1000 + VEHICLE_WEAPONS.truck_missile.reloadMs / 2 });
  lp.syncVehicleAmmo(mount, { tammo: 0, treload: 1 }, 5000);
  assert.equal(lp.vehicleAmmo[0].ammo, 0, 'aún recarga');
  lp.syncVehicleAmmo(mount, { tammo: 2, treload: 0 }, 5600);
  assert.deepEqual(lp.vehicleAmmo[0], { ammo: 2, reloadUntil: 0 });
});

test('la minigun lleva sus 300 balas en la fila (no se corta en 250)', () => {
  const { room } = makeRoom();
  const heli = [...room.vehicles.values()].find((v) => v.type === 'littlebird');
  const enc = new WorldTickEncoder({ binary: true });
  const msg = enc.encode({ t: 1, players: {}, wildlife: [], plane: null, storm: null, aliveCount: 0, vehicles: [serializeVehicle(heli)] });
  const row = new WorldTickDecoder().decode(msg).vehicles[0];
  assert.equal(row.tammo, 300);
  assert.equal(row.tammo2, 12);
});
