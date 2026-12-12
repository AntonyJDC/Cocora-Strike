// test/vehicleWeapons.test.js
// Armas de los vehículos (shared/vehicleWeapons.js, server/room/vehicleWeapons.js): la geometría de la torreta, quién
// la maneja, el giro hacia la mirada, la munición propia del vehículo y que el conductor del Humvee con torreta no la
// dispara (conducir y la torreta son puestos distintos).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { GAME_PHASE, PLAYER_STATE, EXPLOSIVES } from '../shared/config.js';
import { VEHICLE_TYPES, seatWorldPos } from '../shared/vehicles.js';
import { S2C, C2S } from '../shared/protocol.js';
import { sanitizers } from '../server/validation.js';
import {
  VEHICLE_WEAPONS, mountForSeat, mountAimTarget, stepMountAim, mountMuzzleWorld, mountEyeWorld
} from '../shared/vehicleWeapons.js';

function makeRoom() {
  const shots = [];
  const io = { emit(ev, data) { if (ev === S2C.SHOT_FIRED) shots.push(data); }, to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  for (let i = 1; i <= 3; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  room.phase = GAME_PHASE.PLAYING;
  const ps = [...room.players.values()].filter((p) => !p.isBot);
  for (const p of ps) {
    p.state = PLAYER_STATE.GROUND;
    p.onGround = true;
  }
  return { room, ps, shots };
}

function board(room, p, veh) {
  const s = seatWorldPos(veh, VEHICLE_TYPES[veh.type], 0, { x: 0, y: 0, z: 0 });
  p.x = s.x + Math.cos(veh.heading) * 1.4;
  p.z = s.z - Math.sin(veh.heading) * 1.4;
  p.y = room.map.getGroundHeightAt(p.x, p.z, veh.y + 2);
  return room.handleVehicleEnter(p.id, veh.id);
}

test('cada arma de vehículo existe y sus proyectiles son explosivos del juego', () => {
  for (const t of Object.values(VEHICLE_TYPES)) {
    for (const m of t.mounts || []) {
      assert.ok(t.seats[m.seat], `${t.id}: asiento ${m.seat}`);
      for (const w of m.weapons) assert.ok(VEHICLE_WEAPONS[w], `${t.id}: ${w}`);
    }
  }
  for (const w of Object.values(VEHICLE_WEAPONS)) {
    if (w.kind === 'projectile') assert.equal(EXPLOSIVES[w.projectile]?.kind, 'frag', w.projectile);
  }
});

test('Humvee con torreta: el artillero (asiento propio) maneja la M2; el conductor no', () => {
  const t = VEHICLE_TYPES.humvee_torreta;
  assert.equal(mountForSeat(t, 0), -1, 'el conductor no tiene arma');
  const gunner = t.mounts[0].seat;
  assert.equal(mountForSeat(t, gunner), 0);
  assert.ok(t.seats[gunner].gunner && !t.seats[gunner].driver);
  assert.deepEqual(t.mounts[0].weapons, ['turret_m2']);
});

test('la torreta gira hacia la mirada a su velocidad y la boca y el ojo giran con ella', () => {
  const t = VEHICLE_TYPES.humvee_torreta;
  const m = t.mounts[0];
  const veh = { x: 10, y: 0, z: 20, heading: 0.5 };
  // Mira hacia atrás del vehículo: el objetivo es ±π respecto al morro
  const target = mountAimTarget(m, veh.heading, veh.heading + Math.PI, 0.2, { yaw: 0, pitch: 0 });
  assert.ok(Math.abs(Math.abs(target.yaw) - Math.PI) < 1e-9);
  const aim = { yaw: 0, pitch: 0 };
  stepMountAim(aim, m, target.yaw, target.pitch, 0.1);
  assert.ok(Math.abs(aim.yaw) <= m.yawRate * 0.1 + 1e-9, 'no gira de golpe');
  for (let i = 0; i < 40; i++) stepMountAim(aim, m, target.yaw, target.pitch, 0.1);
  assert.ok(Math.abs(Math.abs(aim.yaw) - Math.PI) < 1e-6);
  assert.ok(Math.abs(aim.pitch - 0.2) < 1e-9);
  // Cabeceo dentro de sus topes
  assert.equal(mountAimTarget(m, 0, 0, -1.2, { yaw: 0, pitch: 0 }).pitch, m.pitchMin);
  // A 0/0 la boca está delante del pivote y dispara hacia el morro
  const o = { x: 0, y: 0, z: 0 };
  const d = { x: 0, y: 0, z: 0 };
  mountMuzzleWorld({ x: 0, y: 0, z: 0, heading: 0 }, m, 0, 0, o, d);
  assert.ok(o.z > m.turret[2] && Math.abs(d.z - 1) < 1e-9);
  // Girada media vuelta: la boca queda detrás y dispara hacia atrás
  mountMuzzleWorld({ x: 0, y: 0, z: 0, heading: 0 }, m, Math.PI, 0, o, d);
  assert.ok(o.z < m.turret[2] && Math.abs(d.z + 1) < 1e-9);
  // Cabeceo arriba: dispara hacia arriba
  mountMuzzleWorld({ x: 0, y: 0, z: 0, heading: 0 }, m, 0, 0.4, o, d);
  assert.ok(Math.abs(d.y - Math.sin(0.4)) < 1e-9);
  // El ojo va detrás del arma y gira con la torreta
  const e = mountEyeWorld({ x: 0, y: 0, z: 0, heading: 0 }, m, Math.PI, { x: 0, y: 0, z: 0 });
  assert.ok(e.z > m.turret[2]);
});

test('en una cuesta el arma apunta a donde se mira: la torreta compensa la inclinación del vehículo', () => {
  const m = VEHICLE_TYPES.humvee_torreta.mounts[0];
  const veh = { x: 5, y: 2, z: 1, heading: 0.8, pitch: 0.18, roll: -0.14 };
  for (const [yaw, pitch] of [[0.8, 0], [2.1, 0.1], [-1.4, 0.05], [3.9, -0.05]]) {
    const t = mountAimTarget(m, veh.heading, yaw, pitch, { yaw: 0, pitch: 0 }, veh.pitch, veh.roll);
    const d = { x: 0, y: 0, z: 0 };
    mountMuzzleWorld(veh, m, t.yaw, t.pitch, { x: 0, y: 0, z: 0 }, d);
    const c = Math.cos(pitch);
    const dot = d.x * Math.sin(yaw) * c + d.y * Math.sin(pitch) + d.z * Math.cos(yaw) * c;
    assert.ok(dot > 1 - 1e-6, `mirando a ${yaw}, ${pitch}: ${Math.acos(Math.min(1, dot))} rad de más`);
  }
});

test('subir al Humvee con torreta: conductor, después artillero, después pasajeros', () => {
  const { room, ps } = makeRoom();
  const hv = [...room.vehicles.values()].find((v) => v.type === 'humvee_torreta');
  const [a, b, c] = ps;
  assert.ok(board(room, a, hv) && board(room, b, hv) && board(room, c, hv));
  const gunner = VEHICLE_TYPES.humvee_torreta.mounts[0].seat;
  assert.equal(a.seat, 0);
  assert.equal(b.seat, gunner);
  assert.equal(c.seat, 1);
  // B (cambiar de asiento) sigue el mismo orden: del pasajero 1 al 2
  room.handleVehicleSeat(c.id);
  assert.equal(c.seat, 2);
});

test('B desde el volante del Humvee con torreta lleva a la torreta', () => {
  const { room, ps } = makeRoom();
  const hv = [...room.vehicles.values()].find((v) => v.type === 'humvee_torreta');
  const [a] = ps;
  board(room, a, hv);
  room.handleVehicleSeat(a.id);
  assert.equal(a.seat, VEHICLE_TYPES.humvee_torreta.mounts[0].seat);
});

test('el artillero dispara la M2 desde la boca con la munición del vehículo; el conductor no puede', () => {
  const { room, ps, shots } = makeRoom();
  const hv = [...room.vehicles.values()].find((v) => v.type === 'humvee_torreta');
  const [driver, gunner] = ps;
  board(room, driver, hv);
  board(room, gunner, hv);
  const spec = VEHICLE_WEAPONS.turret_m2;
  // El conductor: nada
  room.handleVehicleFire(driver.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 0);
  // El artillero
  gunner.yaw = hv.heading;
  gunner.pitch = 0;
  room.handleVehicleFire(gunner.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 1);
  const s = shots[0];
  assert.equal(s.vehicleId, hv.id);
  assert.equal(s.vweapon, 'turret_m2');
  assert.equal(s.weapon, 'hmg_m2', 'suena como la M2');
  assert.equal(s.vammo, spec.magSize - 1);
  const o = { x: 0, y: 0, z: 0 };
  mountMuzzleWorld(hv, VEHICLE_TYPES.humvee_torreta.mounts[0], 0, 0, o, { x: 0, y: 0, z: 0 });
  assert.ok(Math.hypot(s.origin.x - o.x, s.origin.y - o.y, s.origin.z - o.z) < 1e-6, 'sale de la boca');
  // Cadencia: otro disparo enseguida no sale (con la máquina cargada, «enseguida» tardaba más que la cadencia)
  hv.mounts[0].lastShot[0] = Date.now() + 1000;
  room.handleVehicleFire(gunner.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 1);
  // Cinta vacía: no dispara y se recarga sola
  hv.mounts[0].ammo[0] = 1;
  hv.mounts[0].lastShot[0] = 0;
  room.handleVehicleFire(gunner.id, { w: 0, dir: null, viewTime: null });
  assert.equal(hv.mounts[0].ammo[0], 0);
  hv.mounts[0].lastShot[0] = 0;
  room.handleVehicleFire(gunner.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 2);
  room.updateVehicleMounts(0.05, Date.now() + spec.reloadMs + 10);
  assert.equal(hv.mounts[0].ammo[0], spec.magSize);
});

test('la torreta sigue la mirada del artillero en el servidor y viaja en el snapshot', () => {
  const { room, ps } = makeRoom();
  const hv = [...room.vehicles.values()].find((v) => v.type === 'humvee_torreta');
  const [driver, gunner] = ps;
  board(room, driver, hv);
  board(room, gunner, hv);
  hv.pitch = hv.roll = 0; // en llano (en cuesta la torreta la compensa)
  gunner.yaw = hv.heading + 1;
  gunner.pitch = 0.3;
  for (let i = 0; i < 40; i++) room.updateVehicleMounts(0.05);
  assert.ok(Math.abs(hv.mounts[0].yaw - 1) < 1e-6);
  assert.ok(Math.abs(hv.mounts[0].pitch - 0.3) < 1e-6);
  const row = room.serializeVehicles().find((r) => r.id === hv.id);
  assert.equal(row.tyaw, 1);
  assert.equal(row.tpitch, 0.3);
  assert.equal(row.tammo, VEHICLE_WEAPONS.turret_m2.magSize);
});

test('VEHICLE_FIRE se sanea: arma 0 o 1, dirección válida o null', () => {
  const f = sanitizers[C2S.VEHICLE_FIRE];
  assert.deepEqual(f({ w: 1, dir: { x: 0, y: 0, z: 1 }, viewTime: 5 }), { w: 1, dir: { x: 0, y: 0, z: 1 }, viewTime: 5 });
  assert.deepEqual(f({ w: 7, dir: { x: 0, y: 0, z: 0 } }), { w: 0, dir: null, viewTime: null });
  assert.equal(f(null), null);
});

test('tanque: quien lo maneja dispara el cañón (obús explosivo) y la recarga tarda', () => {
  const { room, ps, shots } = makeRoom();
  const tank = [...room.vehicles.values()].find((v) => v.type === 'tanque');
  assert.ok(tank, 'hay un tanque en el mapa');
  const [a] = ps;
  assert.ok(board(room, a, tank));
  assert.equal(a.seat, 0, 'lo conduce');
  assert.equal(mountForSeat(VEHICLE_TYPES.tanque, 0), 0, 'y maneja el cañón');
  a.yaw = tank.heading;
  a.pitch = 0;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 1);
  assert.equal(shots[0].weapon, 'cannon');
  assert.equal(shots[0].vweapon, 'tank_cannon');
  const shells = [...room.projectiles.values()].filter((p) => p.type === 'tank_shell');
  assert.equal(shells.length, 1, 'sale un obús');
  // Sale por delante del cañón, hacia el morro
  const fwd = (shells[0].x - tank.x) * Math.sin(tank.heading) + (shells[0].z - tank.z) * Math.cos(tank.heading);
  assert.ok(fwd > 4.5, `delante (${fwd.toFixed(2)} m)`);
  // Un solo obús en la recámara: el siguiente espera la recarga
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 1);
  assert.ok(tank.mounts[0].reloadUntil[0] > Date.now());
});

test('tanque: las balas casi no le hacen nada y dentro va a cubierto', () => {
  const t = VEHICLE_TYPES.tanque;
  assert.ok(t.bulletMult <= 0.2 && t.maxHp >= 4000);
  assert.ok(t.seats.every((s) => s.cabin && !s.canShoot));
});

test('camión lanzamisiles: quien maneja lanza los dos misiles (uno de cada rampa) y luego recarga', () => {
  const { room, ps, shots } = makeRoom();
  const truck = [...room.vehicles.values()].find((v) => v.type === 'camion_misiles');
  assert.ok(truck, 'hay un camión en el mapa');
  const [a, b] = ps;
  assert.ok(board(room, a, truck) && board(room, b, truck));
  assert.equal(a.seat, 0);
  assert.equal(mountForSeat(VEHICLE_TYPES.camion_misiles, b.seat), -1, 'el copiloto no maneja la rampa');
  a.yaw = truck.heading;
  a.pitch = 0.2;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  truck.mounts[0].lastShot[0] = 0;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 2);
  assert.ok(Math.abs(shots[0].origin.x - shots[1].origin.x) + Math.abs(shots[0].origin.z - shots[1].origin.z) > 0.8, 'de rampas distintas');
  assert.equal([...room.projectiles.values()].filter((p) => p.type === 'veh_missile').length, 2);
  truck.mounts[0].lastShot[0] = 0;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 2, 'sin misiles hasta recargar');
});

test('buggy militar: el conductor no dispara la ametralladora; el artillero sí, sin manejar', () => {
  const { room, ps, shots } = makeRoom();
  const buggy = [...room.vehicles.values()].find((v) => v.type === 'buggy_militar');
  assert.ok(buggy, 'hay un buggy en el mapa');
  const [a, b] = ps;
  assert.ok(board(room, a, buggy) && board(room, b, buggy));
  assert.equal(a.seat, 0);
  assert.equal(b.seat, 2, 'el segundo en subir va a la ametralladora');
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 0, 'el conductor no dispara');
  b.yaw = buggy.heading;
  b.pitch = 0;
  room.handleVehicleFire(b.id, { w: 0, dir: null, viewTime: null });
  assert.equal(shots.length, 1);
  assert.equal(shots[0].weapon, 'lmg_m60');
});

test('Little Bird armado: el piloto dispara las miniguns y los cohetes (de las bocas de cada arma) mientras vuela', () => {
  const { room, ps, shots } = makeRoom();
  const heli = [...room.vehicles.values()].find((v) => v.type === 'littlebird');
  assert.ok(heli, 'hay un Little Bird armado en el mapa');
  const [a] = ps;
  assert.ok(board(room, a, heli));
  assert.equal(a.seat, 0, 'el piloto');
  a.yaw = heli.heading;
  a.pitch = 0;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  heli.mounts[0].lastShot[0] = 0;
  room.handleVehicleFire(a.id, { w: 0, dir: null, viewTime: null });
  room.handleVehicleFire(a.id, { w: 1, dir: null, viewTime: null });
  assert.equal(shots.length, 3);
  assert.deepEqual(shots.map((s) => s.vweapon), ['heli_minigun', 'heli_minigun', 'heli_rocket']);
  const side = (s) => (s.origin.x - heli.x) * Math.cos(heli.heading) - (s.origin.z - heli.z) * Math.sin(heli.heading);
  assert.ok(Math.abs(side(shots[0])) > 0.7 && Math.abs(side(shots[0])) < 1.0, 'minigun por dentro');
  assert.ok(Math.sign(side(shots[0])) !== Math.sign(side(shots[1])), 'las miniguns se alternan');
  assert.ok(Math.abs(side(shots[2])) > 1.1, 'cohete por fuera');
  assert.equal([...room.projectiles.values()].filter((p) => p.type === 'heli_rocket').length, 1);
});
