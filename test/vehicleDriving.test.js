import test from 'node:test';
import assert from 'node:assert/strict';
import {
  vehicleInputFromKeys,
  vehicleKeyAction,
  vehicleStateFromRow,
  seatLayout,
  vehicleHudInfo
} from '../client/js/player/vehicleDriving.js';
import { PLAYER_INPUT_BUTTONS } from '../shared/config.js';
import { createVehicleState } from '../shared/physics/vehicleController.js';

test('teclas de conducción: W/S acelerador, A/D dirección, Espacio freno de mano, Shift turbo', () => {
  assert.deepEqual(vehicleInputFromKeys({}), { moveX: 0, moveZ: 0, buttons: 0 });
  assert.equal(vehicleInputFromKeys({ KeyW: true }).moveZ, 1);
  assert.equal(vehicleInputFromKeys({ ArrowUp: true }).moveZ, 1);
  assert.equal(vehicleInputFromKeys({ KeyS: true }).moveZ, -1);
  assert.equal(vehicleInputFromKeys({ KeyW: true, KeyS: true }).moveZ, 0);
  assert.equal(vehicleInputFromKeys({ KeyD: true }).moveX, 1);
  assert.equal(vehicleInputFromKeys({ KeyA: true }).moveX, -1);
  // Diagonal: el acelerador y la dirección no se normalizan juntos (no son una dirección del mundo)
  const diag = vehicleInputFromKeys({ KeyW: true, KeyD: true });
  assert.equal(diag.moveZ, 1);
  assert.equal(diag.moveX, 1);
  assert.equal(vehicleInputFromKeys({ Space: true }).buttons, PLAYER_INPUT_BUTTONS.JUMP);
  assert.equal(vehicleInputFromKeys({ ShiftLeft: true }).buttons, PLAYER_INPUT_BUTTONS.SPRINT);
  assert.equal(vehicleInputFromKeys({ ShiftRight: true, Space: true }).buttons, PLAYER_INPUT_BUTTONS.SPRINT | PLAYER_INPUT_BUTTONS.JUMP);
});

test('dentro de un vehículo E pide bajar y B cambia de asiento; el resto sigue igual', () => {
  assert.equal(vehicleKeyAction('KeyE'), 'exit');
  assert.equal(vehicleKeyAction('KeyB'), 'seat');
  assert.equal(vehicleKeyAction('KeyR'), null);
  assert.equal(vehicleKeyAction('KeyW'), null);
});

test('fila del snapshot → estado del vehículo (flags a booleanos, conserva lo interno)', () => {
  const out = createVehicleState('hummer', 0, 0, 0, 0);
  out.boostT = 0.7;
  const row = {
    id: 'veh_3', type: 'hummer', x: 1, y: 2, z: 3, heading: 0.5, pitch: 0.1, roll: -0.2,
    vx: 4, vy: 0, vz: 5, speed: 6.4, steer: 0.3, hp: 1200, occupants: 'a,,b,', flags: 1 | 8
  };
  const s = vehicleStateFromRow(row, out);
  assert.equal(s, out);
  assert.equal(s.x, 1);
  assert.equal(s.heading, 0.5);
  assert.equal(s.speed, 6.4);
  assert.equal(s.hp, 1200);
  assert.equal(s.engine, true);
  assert.equal(s.flipped, false);
  assert.equal(s.onGround, true);
  assert.equal(s.boostT, 0.7);
  const s2 = vehicleStateFromRow({ ...row, flags: 2 }, {});
  assert.equal(s2.engine, false);
  assert.equal(s2.flipped, true);
  assert.equal(s2.onGround, false);
  assert.equal(s2.type, 'hummer');
});

test('asientos del HUD: el propio, ocupados y libres', () => {
  assert.deepEqual(seatLayout('a,,b,', 4, 'b'), ['taken', 'free', 'self', 'free']);
  assert.deepEqual(seatLayout('', 2, 'b'), ['free', 'free']);
  assert.deepEqual(seatLayout('b', 1, 'b'), ['self']);
});

test('datos del HUD: km/h, vida en % (la bici no tiene) y nombre del asiento', () => {
  const info = vehicleHudInfo({ type: 'hummer', speed: 10, hp: 750 }, 0);
  assert.equal(info.kmh, 36);
  assert.equal(info.hpPct, 50);
  assert.equal(info.seatName, 'Conductor');
  const bike = vehicleHudInfo({ type: 'bicycle', speed: -2.5, hp: 0 }, 0);
  assert.equal(bike.kmh, 9);
  assert.equal(bike.hpPct, null);
  assert.equal(vehicleHudInfo({ type: 'moto', speed: 0, hp: 350 }, 1).seatName, 'Pasajero 1');
});

test('C (o Ctrl) manda CROUCH dentro de un vehículo: bajar el helicóptero', () => {
  assert.equal(vehicleInputFromKeys({ KeyC: true }).buttons, PLAYER_INPUT_BUTTONS.CROUCH);
  assert.equal(vehicleInputFromKeys({ ControlLeft: true }).buttons, PLAYER_INPUT_BUTTONS.CROUCH);
  assert.equal(vehicleInputFromKeys({ Space: true, KeyC: true }).buttons, PLAYER_INPUT_BUTTONS.JUMP | PLAYER_INPUT_BUTTONS.CROUCH);
});

test('HUD del helicóptero: km/h, altura sobre el suelo, aviso sin piloto y nombres de asiento', () => {
  const info = vehicleHudInfo({ type: 'helicopter', speed: 20, hp: 600, altitude: 35.4, pilotless: true }, 2);
  assert.equal(info.kmh, 72);
  assert.equal(info.hpPct, 50);
  assert.equal(info.altitude, 35);
  assert.equal(info.pilotless, true);
  assert.equal(info.seatName, 'Banca izquierda');
  assert.equal(vehicleHudInfo({ type: 'helicopter', speed: 0, hp: 1200, altitude: 0.2 }, 0).seatName, 'Piloto');
  assert.equal(vehicleHudInfo({ type: 'helicopter', speed: 0, hp: 1200 }, 1).seatName, 'Copiloto');
  assert.equal(vehicleHudInfo({ type: 'helicopter', speed: 0, hp: 1200 }, 3).seatName, 'Banca derecha');
  // Los de tierra no muestran altura
  assert.equal(vehicleHudInfo({ type: 'hummer', speed: 0, hp: 1500, altitude: 3 }, 0).altitude, null);
});

test('la munición y la recarga del puesto no pasan a otro vehículo ni quedan al bajar', async () => {
  const { vehicleDrivingMethods } = await import('../client/js/player/vehicleDriving.js');
  const lp = Object.assign(Object.create(vehicleDrivingMethods), { vehicleId: null, seat: -1, state: 'vehicle', alive: true });
  lp.syncVehicleFromServer({ state: 'vehicle', vehicleId: 'a', seat: 4 }, null);
  lp.onVehicleWeaponShot({ vw: 0, vammo: 0, vreload: 5000 });
  assert.ok(lp.vehicleAmmo[0].reloadUntil > 0);
  lp.syncVehicleFromServer({ state: 'vehicle', vehicleId: 'a', seat: 4 }, null);
  assert.ok(lp.vehicleAmmo, 'mismo puesto: se conserva');
  lp.syncVehicleFromServer({ state: 'vehicle', vehicleId: 'b', seat: 4 }, null);
  assert.equal(lp.vehicleAmmo, null, 'otra torreta: sin la recarga de la anterior');
  lp.onVehicleWeaponShot({ vw: 0, vammo: 10, vreload: 0 });
  lp.syncVehicleFromServer({ state: 'ground' }, null);
  assert.equal(lp.vehicleAmmo, null, 'al bajar');
});
