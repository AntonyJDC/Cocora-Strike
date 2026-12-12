// test/vehicleReload.test.js
// Movimiento de las armas de los vehículos (client/js/world/vehicleReload.js) y lo que se ve en el modelo con la fila del
// servidor (vehicleRig.js): el misil que falta es el que se disparó, la recarga acaba cuando la del servidor, quien llega
// a medias la ve por donde va, y el retroceso y el balanceo vuelven a su sitio.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createReloadClock, stepReloadClock, truckReloadPose, rocketReloadPush, rocketPairsIn, recoilAt, WEAPON_RECOIL, createRock, kickRock,
  stepRock, ROCK_MAX, stepMinigunSpin, trackSpeeds
} from '../client/js/world/vehicleReload.js';
import { createVehicleView } from '../client/js/world/vehicles.js';
import { launchSlotWorld } from '../client/js/world/vehicleRig.js';
import { VEHICLE_WEAPONS, RELOAD_BYTE, reloadByte, mountMuzzleWorld } from '../shared/vehicleWeapons.js';
import { VEHICLE_TYPES } from '../shared/vehicles.js';

const DT = 1 / 60;
const TRUCK = VEHICLE_WEAPONS.truck_missile;

test('recarga contada en el cliente: baja con el reloj propio, no da marcha atrás y acaba con la del servidor', () => {
  const c = createReloadClock();
  const start = 1000;
  const until = start + TRUCK.reloadMs;
  let prev = 1;
  let byte = 0;
  for (let i = 0; i < TRUCK.reloadMs / 1000 / DT - 1; i++) {
    const now = start + (i * 1000) / 60;
    // La fila llega cada 50 ms
    if (i % 3 === 0) byte = reloadByte(until, now, TRUCK.reloadMs);
    stepReloadClock(c, 0, byte, TRUCK.reloadMs / 1000, DT);
    assert.ok(c.left <= prev + 1e-9, 'no da marcha atrás');
    assert.ok(Math.abs(c.left - (until - now) / TRUCK.reloadMs) < 0.02, `al paso del servidor: ${c.left}`);
    prev = c.left;
  }
  stepReloadClock(c, 2, 0, TRUCK.reloadMs / 1000, DT);
  assert.equal(c.left, 0);
  assert.equal(c.ammo, 2);
});

test('quien llega a mitad de la recarga la ve por donde va', () => {
  const c = createReloadClock();
  stepReloadClock(c, 0, RELOAD_BYTE * 0.4, 9, DT);
  assert.ok(Math.abs(c.left - 0.4) < 1e-9);
});

test('camión: la recarga empieza y acaba con la rampa libre, sin saltos, y los misiles salen de dentro', () => {
  const a = truckReloadPose(0, {});
  assert.deepEqual([a.stow, a.door, a.arm, a.visible], [0, 0, 0, 0]);
  const z = truckReloadPose(1, {});
  assert.deepEqual([z.stow, z.door, z.arm, z.rise, z.slide, z.seat, z.fins, z.visible], [0, 0, 0, 1, 1, 1, 1, 1]);
  let p0 = truckReloadPose(0, {});
  for (let i = 1; i <= 600; i++) {
    const p = truckReloadPose(i / 600, {});
    for (const k of ['stow', 'door', 'rise', 'slide', 'seat', 'fins', 'arm']) assert.ok(Math.abs(p[k] - p0[k]) < 0.06, `${k} a ${i / 600}`);
    // Al aparecer, el misil aún está abajo; no se mueve sobre el riel hasta estar arriba, con la rampa quieta
    if (p.visible && !p0.visible) assert.equal(p.rise, 0);
    if (p.slide > 0) assert.equal(p.rise, 1);
    if (p.rise > 0 && p.seat < 1) assert.equal(p.stow, 1);
    // Aletas: se abren ya posado
    if (p.fins > 0.3) assert.equal(p.seat, 1);
    p0 = p;
  }
});

test('cohetes: entran por parejas y están todos antes de que acabe la recarga', () => {
  assert.equal(rocketReloadPush(0, 12, 0), 0);
  assert.equal(rocketReloadPush(11, 12, 0.96), 1);
  assert.equal(rocketPairsIn(12, 0), 0);
  assert.equal(rocketPairsIn(12, 1), 6);
  for (let k = 0; k < 12; k += 2) {
    assert.equal(rocketReloadPush(k, 12, 0.5), rocketReloadPush(k + 1, 12, 0.5));
    if (k) assert.ok(rocketReloadPush(k, 12, 0.5) <= rocketReloadPush(k - 2, 12, 0.5));
  }
});

test('retroceso: atrás enseguida, vuelve a 0 sin pasarse y antes del siguiente tiro del cañón', () => {
  for (const [id, r] of Object.entries(WEAPON_RECOIL)) {
    assert.equal(recoilAt(-1, r), 0);
    assert.ok(Math.abs(recoilAt(r.outSec, r) - 1) < 1e-9, id);
    let max = 0;
    for (let t = 0; t < 3; t += 0.001) {
      const k = recoilAt(t, r);
      assert.ok(k >= 0 && k <= 1, id);
      max = Math.max(max, k);
    }
    assert.ok(max > 0.99);
    assert.equal(recoilAt(r.outSec + r.backSec, r), 0, `${id}: en su sitio`);
  }
  const c = WEAPON_RECOIL.tank_cannon;
  assert.ok((c.outSec + c.backSec) * 1000 < VEHICLE_WEAPONS.tank_cannon.fireRateMs);
});

test('balanceo del casco: morro arriba al disparar al frente, acotado, y se para del todo', () => {
  const k = createRock();
  kickRock(k, 0, WEAPON_RECOIL.tank_cannon.rock);
  let peak = 0;
  for (let i = 0; i < 20; i++) peak = Math.max(peak, stepRock(k, DT).pitch);
  assert.ok(peak > 0.01 && peak <= ROCK_MAX, `pico ${peak}`);
  assert.ok(Math.abs(k.roll) < 1e-9);
  for (let i = 0; i < 60 * 8; i++) stepRock(k, DT);
  assert.deepEqual(k, { pitch: 0, roll: 0, vp: 0, vr: 0 });
  // De lado, se ladea; con fotogramas largos no se dispara
  kickRock(k, Math.PI / 2, 0.34);
  for (let i = 0; i < 40; i++) {
    stepRock(k, 0.2);
    assert.ok(Math.abs(k.roll) <= ROCK_MAX && Number.isFinite(k.roll));
  }
});

test('minigun: arranca rápido, se frena despacio y se para', () => {
  let r = 0;
  for (let i = 0; i < 18; i++) r = stepMinigunSpin(r, true, DT);
  assert.ok(r > 0.9);
  for (let i = 0; i < 18; i++) r = stepMinigunSpin(r, false, DT);
  assert.ok(r > 0.4, 'aún gira');
  for (let i = 0; i < 240; i++) r = stepMinigunSpin(r, false, DT);
  assert.equal(r, 0);
});

test('orugas: rectas iguales; girando a la izquierda (+) la derecha va más deprisa; en el sitio, al revés una de otra', () => {
  assert.deepEqual(trackSpeeds(5, 0, 1.4, {}), { left: 5, right: 5 });
  const t = trackSpeeds(5, 0.5, 1.4, {});
  assert.ok(t.right > 5 && t.left < 5);
  const s = trackSpeeds(0, 0.5, 1.4, {});
  assert.ok(Math.abs(s.left + s.right) < 1e-9 && s.right > 0);
});

// ------------------------------------------------------------------- en el modelo
const row = (type, o = {}) => ({
  id: 'veh_1', type, x: 3, y: 1, z: -2, heading: 0.7, pitch: 0.05, roll: -0.03, vx: 0, vy: 0, vz: 0, speed: 0, steer: 0, hp: 100, occupants: 'a', flags: 9, rotor: 0,
  tyaw: 0, tpitch: 0, tammo: VEHICLE_WEAPONS[VEHICLE_TYPES[type].mounts[0].weapons[0]].magSize,
  tammo2: VEHICLE_WEAPONS[VEHICLE_TYPES[type].mounts[0].weapons[1]]?.magSize ?? 0, treload: 0, treload2: 0, ...o
});
const shown = (e) => [0, 1].map((k) => e.root.getObjectByName(`round_${k}`).visible);

test('camión dibujado: se quita el misil que salió y el proyectil arranca en su riel; recargando vuelven', () => {
  const view = createVehicleView(new THREE.Scene());
  view.applySnapshot([row('camion_misiles', { tyaw: 0.4, tpitch: 0.3 })], 1000);
  view.update(DT, 1000);
  const e = view.get('veh_1');
  assert.deepEqual(shown(e), [true, true]);
  assert.equal(view.claimLaunch('veh_missile', 3, 1, -2), null, 'nadie ha disparado');
  // Misil 0 fuera: en la misma fila en que llega el proyectil
  const r = row('camion_misiles', { tyaw: 0.4, tpitch: 0.3, tammo: 1 });
  view.applySnapshot([r], 1050);
  const c = view.claimLaunch('veh_missile', 3, 4, -2);
  assert.deepEqual([c.w, c.k], [0, 0]);
  assert.equal(view.claimLaunch('veh_missile', 3, 4, -2), null, 'solo una vez');
  view.update(DT, 1050);
  assert.deepEqual(shown(e), [false, true]);
  // El riel está donde el servidor pone la boca de ese misil
  const pos = new THREE.Vector3();
  const q = new THREE.Quaternion();
  assert.ok(launchSlotWorld(c.rig, c.w, c.k, pos, q));
  const o = { x: 0, y: 0, z: 0 };
  const d = { x: 0, y: 0, z: 0 };
  mountMuzzleWorld(r, VEHICLE_TYPES.camion_misiles.mounts[0], 0.4, 0.3, o, d, 0, 0);
  assert.ok(pos.distanceTo(new THREE.Vector3(o.x, o.y, o.z)) < 0.01, `punta del misil en la boca: ${pos.toArray()} y ${[o.x, o.y, o.z]}`);
  assert.ok(new THREE.Vector3(0, 0, 1).applyQuaternion(q).dot(new THREE.Vector3(d.x, d.y, d.z)) > 0.9999, 'y mira hacia donde sale');
  // El otro y la recarga entera
  view.applySnapshot([row('camion_misiles', { tammo: 0, treload: RELOAD_BYTE })], 1900);
  view.update(DT, 1900);
  assert.deepEqual(shown(e), [false, false]);
  view.applySnapshot([row('camion_misiles', { tammo: 0, treload: RELOAD_BYTE * 0.5 })], 6400);
  view.update(DT, 6400);
  assert.deepEqual(shown(e), [true, true], 'subiendo');
  view.applySnapshot([row('camion_misiles')], 10900);
  view.update(DT, 10900);
  assert.deepEqual(shown(e), [true, true]);
  const m = e.root.getObjectByName('round_1');
  const mt = VEHICLE_TYPES.camion_misiles.mounts[0];
  assert.deepEqual(m.position.toArray(), mt.muzzles[1].map((v, i) => v - mt.gun[i]), 'en su sitio exacto');
  assert.equal(m.getObjectByName('missileFins').scale.x, 1, 'aletas abiertas');
});

test('sonidos de la recarga: cada uno una vez y en orden; quien llega a medias no oye los que ya pasaron', () => {
  const run = (from) => {
    const heard = [];
    const view = createVehicleView(new THREE.Scene(), { onReloadCue: (n) => heard.push(n) });
    if (!from) {
      view.applySnapshot([row('camion_misiles', { tammo: 1 })], 1000);
      view.update(DT, 1000);
    }
    for (let i = from; i <= 180; i++) {
      const now = 1050 + i * 50;
      view.applySnapshot([row('camion_misiles', i < 180 ? { tammo: 0, treload: reloadByte(9000, i * 50, 9000) } : {})], now);
      for (let k = 0; k < 3; k++) view.update(DT, now);
    }
    return heard;
  };
  assert.deepEqual(run(0), ['hydraulic', 'hydraulic', 'hydraulic', 'lock', 'hydraulic', 'ready']);
  assert.deepEqual(run(120), ['lock', 'hydraulic', 'ready']);
});

test('quien llega tarde ve los misiles que hay (o la recarga a medias) desde la primera fila', () => {
  for (const [o, want] of [[{ tammo: 1 }, [false, true]], [{ tammo: 0, treload: RELOAD_BYTE }, [false, false]], [{ tammo: 0, treload: 40 }, [true, true]]]) {
    const view = createVehicleView(new THREE.Scene());
    view.applySnapshot([row('camion_misiles', o)], 5000);
    view.update(DT, 5000);
    assert.deepEqual(shown(view.get('veh_1')), want, JSON.stringify(o));
    assert.equal(view.claimLaunch('veh_missile', 3, 1, -2), null, 'y no cree que se acaba de disparar');
  }
});

test('Little Bird dibujado: falta el cohete que salió, de su lado', () => {
  const view = createVehicleView(new THREE.Scene());
  view.applySnapshot([row('littlebird')], 1000);
  view.update(DT, 1000);
  const rockets = view.get('veh_1').root.getObjectByName('heliRockets');
  const visible = () => {
    const m = new THREE.Matrix4();
    return Array.from({ length: 12 }, (_, k) => {
      rockets.getMatrixAt(k, m);
      return m.determinant() !== 0;
    });
  };
  assert.ok(visible().every(Boolean));
  view.applySnapshot([row('littlebird', { tammo2: 9 })], 1050);
  view.update(DT, 1050);
  assert.deepEqual(visible(), Array.from({ length: 12 }, (_, k) => k >= 3));
  const c = view.claimLaunch('heli_rocket', 3, 1, -2);
  assert.deepEqual([c.w, c.k], [1, 2]);
});

test('carcasa: la que arde se queda como estaba, sin recargar', () => {
  const view = createVehicleView(new THREE.Scene());
  view.applySnapshot([row('camion_misiles', { tammo: 1 })], 1000);
  view.update(DT, 1000);
  view.applySnapshot([row('camion_misiles', { tammo: 1, hp: 0, flags: 13, occupants: '' })], 1050);
  view.update(DT, 1050);
  view.update(DT, 1070);
  const e = view.get('veh_1');
  assert.ok(e.burnt);
  assert.deepEqual(shown(e), [false, true]);
  assert.doesNotThrow(() => view.onShot({ vehicleId: 'veh_1', vw: 0 }));
});

test('retroceso del cañón en el modelo: el tubo va atrás y vuelve; la boca del disparo no se mueve', () => {
  const view = createVehicleView(new THREE.Scene());
  const r = row('tanque', { pitch: 0, roll: 0 });
  view.applySnapshot([r], 1000);
  view.update(DT, 1000);
  const e = view.get('veh_1');
  const recoil = e.root.getObjectByName('gunRecoil');
  assert.equal(recoil.position.z === 0, true);
  view.onShot({ vehicleId: 'veh_1', vw: 0, vbarrel: 0 });
  let back = 0;
  let rock = 0;
  for (let i = 0; i < 20; i++) {
    view.update(DT, 1000);
    back = Math.min(back, recoil.position.z);
    rock = Math.max(rock, Math.abs(e.root.rotation.x));
  }
  assert.ok(back < -0.35, `atrás ${back}`);
  assert.ok(rock > 0.005, 'el casco se balancea');
  for (let i = 0; i < 60 * 9; i++) view.update(DT, 1000);
  assert.ok(Math.abs(recoil.position.z) < 1e-9, 'en su sitio');
  assert.ok(Math.abs(e.root.rotation.x) < 1e-9 && Math.abs(e.root.rotation.z) < 1e-9, 'y el casco quieto');
});
