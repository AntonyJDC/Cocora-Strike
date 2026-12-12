// Jugadores que perdieron la red y a los que se espera (server/connections.js): su vehículo frena solo, quien caía llega al
// suelo y el mando de la sala no se queda en quien no está
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { DEFAULT_MAP_SEED } from '../shared/mapData.js';
import { GAME_PHASE, PLAYER_STATE, MOVE_MODE, SWIM_CONFIG } from '../shared/config.js';
import { VEHICLE_TYPES } from '../shared/vehicles.js';
import { getSwimFloatY, isSwimmingAt } from '../shared/physics/collision.js';

/** Partida de práctica (sin bots ni tormenta) con `humans` jugadores de pie; el reloj de la sala lo lleva la prueba. */
function makeMatch(humans = 2) {
  const sent = [];
  const io = { emit: (ev, data) => sent.push({ ev, data }), to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  clearTimeout(room.tickInterval);
  for (let i = 1; i <= humans; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  room.nextSeed = DEFAULT_MAP_SEED; // siempre el mismo mapa y la misma ruta del avión
  room.startGame({ practice: true });
  const ps = [...room.players.values()].filter((p) => !p.isBot);
  for (const p of ps) {
    p.state = PLAYER_STATE.GROUND;
    p.onGround = true;
    p.y = room.map.getGroundHeightAt(p.x, p.z);
    p.airPeakY = p.y;
  }
  const ticks = (n, each) => {
    for (let i = 0; i < n; i++) {
      room.tick();
      each?.(i);
    }
  };
  return { room, ps, sent, ticks };
}

const byType = (room, type) => [...room.vehicles.values()].find((v) => v.type === type);
/** Sienta a `p` en el asiento `seat` (sin acercarse andando). */
function sit(room, p, veh, seat = 0) {
  veh.occupants[seat] = p.id;
  Object.assign(p, { state: PLAYER_STATE.VEHICLE, vehicleId: veh.id, seat });
  room.placeInSeat(p, veh, seat);
}
/** Velocidad hacia delante. */
function drive(veh, speed) {
  veh.vx = Math.sin(veh.heading) * speed;
  veh.vz = Math.cos(veh.heading) * speed;
  veh.speed = speed;
}

test('conductor sin conexión: el vehículo rueda, frena y, parado, no atropella a nadie', () => {
  const { room, ps: [driver, walker], ticks } = makeMatch();
  const veh = byType(room, 'hummer');
  sit(room, driver, veh);
  drive(veh, 15);
  // Pasos que llegaron antes del corte: no lo mueven además del rodar solo
  driver.inputQueue = Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, moveX: 0, moveZ: 1, yaw: 0, pitch: 0, buttons: 0 }));
  room.setPlayerAway(driver.id, true);
  const { x: x0, y: y0, z: z0, heading } = veh;
  ticks(1);
  assert.ok(Math.hypot(veh.x - x0, veh.z - z0) > 0.1, 'sigue rodando');
  assert.ok(veh.speed < 15, 'frenando');
  ticks(200);
  assert.ok(Math.hypot(veh.vx, veh.vz) < 0.5, `parado (${Math.hypot(veh.vx, veh.vz).toFixed(2)} m/s)`);
  assert.equal(driver.vehicleId, veh.id, 'su conductor sigue sentado');
  assert.equal(driver.state, PLAYER_STATE.VEHICLE);
  // Alguien lo toca: nada
  walker.hp = 100;
  for (let i = 0; i < 20; i++) {
    walker.x = veh.x + Math.sin(veh.heading) * (VEHICLE_TYPES.hummer.length / 2);
    walker.z = veh.z + Math.cos(veh.heading) * (VEHICLE_TYPES.hummer.length / 2);
    walker.y = veh.y;
    room.vehicleCollisions(Date.now() + i * 1000);
  }
  assert.equal(walker.hp, 100);
  // De vuelta (en su punto de salida, sin nada delante), lo conduce otra vez
  Object.assign(veh, { x: x0, y: y0, z: z0, heading, vx: 0, vy: 0, vz: 0, speed: 0, engine: true });
  room.setPlayerAway(driver.id, false);
  let seq = 0;
  ticks(20, () => room.handlePlayerInput(driver.id, { yaw: 0, pitch: 0, steps: [1, 2, 3].map(() => ({ seq: ++seq, moveX: 0, moveZ: 1, yaw: 0, pitch: 0, buttons: 0 })) }));
  assert.ok(veh.speed > 1, 'acelera con sus entradas');
});

test('piloto sin conexión: el helicóptero frena, baja y se posa sin daño, con el pasajero dentro', () => {
  const { room, ps: [pilot, rider], ticks } = makeMatch();
  const heli = byType(room, 'helicopter'); // en su claro, despejado en cualquier semilla
  sit(room, pilot, heli, 0);
  sit(room, rider, heli, 1);
  heli.y += 40;
  heli.onGround = false;
  heli.rotor = 1;
  const hp = heli.hp;
  room.setPlayerAway(pilot.id, true);
  let maxFall = 0;
  ticks(400, () => { maxFall = Math.max(maxFall, -heli.vy); });
  assert.ok(heli.onGround, `a ${(heli.y - room.map.getGroundHeightAt(heli.x, heli.z)).toFixed(1)} m del suelo`);
  assert.ok(maxFall <= VEHICLE_TYPES.helicopter.flight.descend + 0.5, `baja a ${maxFall.toFixed(1)} m/s`);
  assert.equal(heli.hp, hp, 'sin daño');
  assert.equal(heli.rotor, 0, 'ya posado, el rotor se para');
  assert.ok(pilot.alive && rider.alive);
  assert.ok(Math.hypot(rider.x - heli.x, rider.z - heli.z) < 4, 'el pasajero va en su asiento');
});

test('sin conexión en caída libre: cae, se le abre el paracaídas solo y llega al suelo sin daño', () => {
  const { room, ps: [p], sent, ticks } = makeMatch(1);
  Object.assign(p, { x: 0, z: 0, state: PLAYER_STATE.SKYDIVING, onGround: false, jumpAltitude: 120, jumpStartAltitude: 120, currentDescentSpeed: 10, parachuteToggleCooldown: 0, lastProcessedSeq: 77 });
  p.y = room.map.getFloorBelowY(0, 400, 0) + 120;
  p.airPeakY = p.y;
  room.setPlayerAway(p.id, true);
  let opened = false;
  ticks(600, () => { opened ||= p.state === PLAYER_STATE.PARACHUTING; });
  assert.ok(opened, 'el paracaídas se abrió solo');
  assert.ok(sent.some((m) => m.ev === 'player_jumped' && m.data.state === PLAYER_STATE.PARACHUTING), 'y los demás lo ven');
  assert.equal(p.state, PLAYER_STATE.GROUND);
  assert.ok(p.onGround);
  assert.equal(p.hp, 100);
  assert.equal(p.lastProcessedSeq, 77, 'sus pasos siguen contando desde donde iban');
});

test('sin conexión corriendo, saltando o nadando: se para, cae y flota; agachado sigue agachado', () => {
  const { room, ps: [runner, jumper, swimmer, croucher], ticks } = makeMatch(4);
  const flat = { x: runner.x, z: runner.z };
  Object.assign(runner, { vx: 7, moveMode: MOVE_MODE.SPRINT });
  Object.assign(jumper, { x: flat.x + 6, z: flat.z, onGround: false, vy: 0, vx: 0, vz: 0 });
  jumper.y = room.map.getGroundHeightAt(jumper.x, jumper.z) + 3;
  jumper.airPeakY = jumper.y;
  croucher.isCrouching = true;
  croucher.prevCrouchHeld = true;
  let water = null;
  for (let x = -300; x < 300 && !water; x += 2) {
    for (let z = -300; z < 300 && !water; z += 2) {
      const y = getSwimFloatY(room.map, x, z);
      if (isSwimmingAt(room.map, x, y, z)) water = { x, y, z };
    }
  }
  assert.ok(water, 'hay agua honda');
  Object.assign(swimmer, water, { isSwimming: true, moveMode: MOVE_MODE.SWIM_FAST, breath: SWIM_CONFIG.maxBreath });
  for (const p of [runner, jumper, swimmer, croucher]) room.setPlayerAway(p.id, true);
  ticks(60);
  assert.ok(Math.hypot(runner.vx, runner.vz) < 0.1, 'deja de correr');
  assert.ok(![MOVE_MODE.SPRINT, MOVE_MODE.RUN, MOVE_MODE.WALK].includes(runner.moveMode), runner.moveMode);
  assert.ok(jumper.onGround, 'no se queda en el aire');
  assert.ok(Math.abs(jumper.y - room.map.getGroundHeightAt(jumper.x, jumper.z, jumper.y + 1)) < 0.3);
  assert.equal(swimmer.isSwimming, true);
  assert.equal(swimmer.moveMode, MOVE_MODE.SWIM_IDLE, 'flota quieto (nadar rápido gasta el aliento)');
  assert.equal(croucher.isCrouching, true, 'no se asoma por encima de su cobertura');
});

test('en el avión sin conexión: salta al final de la ruta, como siempre, y aterriza', () => {
  const { room, ps: [p], ticks } = makeMatch(1);
  room.boardPlane(p, 0);
  room.setPlayerAway(p.id, true);
  ticks(20 * 60);
  assert.equal(room.phase, GAME_PHASE.PLAYING);
  assert.equal(p.state, PLAYER_STATE.GROUND);
  assert.equal(p.alive, true);
});

/** Sala con tres humanos conectados: Ana (p1) es la anfitriona. */
function makeLobby(n = 3) {
  const sent = [];
  const io = { emit: (ev, data) => sent.push({ ev, data }), to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  clearTimeout(room.tickInterval);
  for (let i = 1; i <= n; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  const back = (id) => room.resumeHumanPlayer({ id: `${id}-otro`, emit() {} }, id);
  const announced = () => sent.filter((m) => m.ev === 'lobby_state').at(-1).data.hostId;
  return { room, back, announced };
}

test('en la sala, el anfitrión sin conexión recupera el mando al volver', () => {
  const { room, back, announced } = makeLobby();
  room.setPlayerAway('p1', true);
  assert.equal(announced(), 'p2');
  // El que manda mientras tanto también se cae: otro, pero el sitio sigue siendo de p1
  room.setPlayerAway('p2', true);
  assert.equal(announced(), 'p3');
  back('p2');
  assert.equal(announced(), 'p3');
  back('p1');
  assert.equal(announced(), 'p1');
  // Si no vuelve a tiempo, se queda quien lo tiene
  room.setPlayerAway('p1', true);
  room.removePlayer('p1');
  assert.equal(announced(), 'p2');
  // Y si quien manda se lo da a otro a propósito, vale eso
  room.setPlayerAway('p2', true);
  assert.equal(room.transferHost('p3', 'p2'), false, 'a quien no está, no');
  room.addHumanPlayer({ id: 'p4', emit() {} }, 'J4');
  room.transferHost('p3', 'p4');
  back('p2');
  assert.equal(announced(), 'p4');
});

test('todos sin conexión en la sala: manda el primero que vuelve o entra, hasta que vuelva el anfitrión', () => {
  const { room, back, announced } = makeLobby(2);
  room.setPlayerAway('p2', true);
  room.setPlayerAway('p1', true);
  back('p2');
  assert.equal(announced(), 'p2');
  room.setPlayerAway('p2', true);
  room.addHumanPlayer({ id: 'p3', emit() {} }, 'J3');
  assert.equal(announced(), 'p3');
  back('p1');
  assert.equal(announced(), 'p1');
});

test('la partida acaba (o se vuelve a la sala) con el anfitrión sin conexión: el mando pasa a quien está', () => {
  for (const teams of [false, true]) {
    const { room, back, announced } = makeLobby();
    room.startGame({ botCount: 0, teams });
    room.setPlayerAway('p1', true);
    assert.equal(room.hostId, 'p1', 'en partida no hace falta');
    if (teams) room.finishTeamMatch();
    else for (const id of ['p2', 'p3']) room.handleForfeit(id);
    assert.equal(room.phase, GAME_PHASE.ENDED);
    assert.equal(announced(), 'p2', 'puede pedir otra partida');
    back('p1');
    assert.equal(announced(), 'p1');
  }
  const { room, announced } = makeLobby();
  room.startGame({ practice: true });
  room.setPlayerAway('p1', true);
  room.resetToLobby(false);
  assert.equal(announced(), 'p2');
});
