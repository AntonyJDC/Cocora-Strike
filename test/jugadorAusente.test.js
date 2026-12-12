// Jugadores que perdieron la red y a los que se espera (server/connections.js): su vehículo frena solo, quien caía llega al
// suelo y el mando de la sala no se queda en quien no está
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { DEFAULT_MAP_SEED } from '../shared/mapData.js';
import { GAME_PHASE, PLAYER_STATE, MOVE_MODE, SWIM_CONFIG, PLAYER_INPUT_BUTTONS } from '../shared/config.js';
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

/** Un mensaje de `n` pasos de `id` desde `seq`. @returns {number} el siguiente seq */
function send(room, id, seq, n = 3, input = {}) {
  const steps = Array.from({ length: n }, (_, i) => ({ seq: seq + i, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0, ...input }));
  room.handlePlayerInput(id, { yaw: 0, pitch: 0, steps });
  return seq + n;
}
const SILENT = 2 * 20; // ticks de 2 s

test('conductor que calla con el socket abierto: a los 2 s el coche rueda y frena; con su primer paso lo conduce otra vez', () => {
  const { room, ps: [driver], ticks } = makeMatch(1);
  const veh = byType(room, 'hummer');
  sit(room, driver, veh);
  const start = { x: veh.x, y: veh.y, z: veh.z, heading: veh.heading, vx: 0, vy: 0, vz: 0, speed: 0 };
  let seq = 1;
  ticks(10, () => { seq = send(room, driver.id, seq, 3, { moveZ: 1 }); });
  ticks(3); // se vacía la cola
  Object.assign(veh, start);
  drive(veh, 15);
  ticks(SILENT - 6);
  assert.equal(veh.speed, 15, 'un atasco corto del Wi-Fi no toca nada');
  ticks(6);
  assert.ok(veh.speed < 15, 'a los 2 s, frena');
  ticks(200);
  assert.ok(Math.hypot(veh.vx, veh.vz) < 0.5);
  assert.equal(driver.lastProcessedSeq, seq - 1, 'los pasos neutros no cuentan como suyos');
  // Vuelve el Wi-Fi: 5 s de pasos viejos juntos y luego los de siempre. Ni se repiten a toda velocidad ni se rechazan
  Object.assign(veh, start);
  for (let k = 0; k < 25; k++) seq = send(room, driver.id, seq, 12, { moveZ: 1 });
  let last = { x: veh.x, z: veh.z };
  let most = 0;
  ticks(20, () => {
    most = Math.max(most, Math.hypot(veh.x - last.x, veh.z - last.z));
    last = { x: veh.x, z: veh.z };
    seq = send(room, driver.id, seq, 3, { moveZ: 1 });
  });
  assert.ok(veh.speed > 1, 'acelera');
  assert.ok(most <= veh.speed * 0.05 * 1.2, `avanza a tiempo real (${most.toFixed(2)} m en un tick, a ${veh.speed.toFixed(1)} m/s)`);
  assert.ok(seq - 1 - driver.lastProcessedSeq <= 9, `al día: le faltan ${seq - 1 - driver.lastProcessedSeq} pasos`);
});

test('piloto que calla: el helicóptero se posa sin daño', () => {
  const { room, ps: [pilot], ticks } = makeMatch(1);
  const heli = byType(room, 'helicopter');
  sit(room, pilot, heli);
  send(room, pilot.id, 1);
  Object.assign(heli, { y: heli.y + 30, onGround: false, rotor: 1 });
  const hp = heli.hp;
  ticks(400);
  assert.ok(heli.onGround);
  assert.equal(heli.hp, hp);
  assert.ok(pilot.alive);
});

test('quien cae y calla: baja con su paracaídas; al volver siguen sus pasos, sin adelantarse ni cambiar el paracaídas', () => {
  const { room, ps: [p, jumper], ticks } = makeMatch(2);
  const floor = room.map.getFloorBelowY(0, 400, 0);
  Object.assign(p, { x: 0, y: floor + 150, z: 0, state: PLAYER_STATE.SKYDIVING, onGround: false, jumpAltitude: 150, jumpStartAltitude: 150, currentDescentSpeed: 10, airPeakY: floor + 150 });
  Object.assign(jumper, { x: 6, z: 0, y: room.map.getGroundHeightAt(6, 0) + 3, onGround: false });
  jumper.airPeakY = jumper.y;
  const SPACE = { buttons: PLAYER_INPUT_BUTTONS.JUMP };
  let seq = send(room, p.id, 1, 3, SPACE); // abre el paracaídas y deja Espacio pulsado
  send(room, jumper.id, 1, 1);
  ticks(1);
  assert.equal(p.state, PLAYER_STATE.PARACHUTING);
  const y0 = p.y;
  ticks(SILENT - 2);
  assert.equal(p.y, y0, 'aún no');
  ticks(60);
  assert.ok(p.y < y0 - 15, 'baja');
  assert.ok(jumper.onGround, 'quien saltaba, al suelo');
  assert.equal(p.lastProcessedSeq, 3);
  // Vuelve con Espacio aún pulsado: no es otra pulsación (cerraría la vela)
  let y = p.y;
  let most = 0;
  for (let k = 0; k < 10; k++) seq = send(room, p.id, seq, 12, SPACE);
  ticks(15, () => {
    most = Math.max(most, y - p.y);
    y = p.y;
    seq = send(room, p.id, seq, 3, SPACE);
  });
  assert.equal(p.state, PLAYER_STATE.PARACHUTING);
  assert.ok(most < 0.6, `a su velocidad de siempre (${most.toFixed(2)} m por tick)`);
  assert.ok(seq - 1 - p.lastProcessedSeq <= 9);
  ticks(800);
  assert.equal(p.state, PLAYER_STATE.GROUND);
  assert.ok(Math.hypot(p.vx, p.vz) < 0.11 && p.moveMode !== MOVE_MODE.FALL, 'ya en el suelo, de pie y quieto');
  assert.equal(p.hp, 100);
});

test('callar no cambia nada a quien está de pie, va de pasajero, aún carga la partida o mira', () => {
  const { room, ps: [stander, rider, loading, watcher], ticks } = makeMatch(4);
  const veh = byType(room, 'hummer');
  sit(room, rider, veh, 1);
  Object.assign(stander, { vx: 2, moveMode: MOVE_MODE.WALK });
  Object.assign(watcher, { alive: false, spectating: true, state: PLAYER_STATE.SPECTATING });
  const high = room.map.getFloorBelowY(0, 400, 0) + 100;
  // Cargando: su página no ha mandado nada en esta partida
  Object.assign(loading, { x: 0, z: 0, y: high, state: PLAYER_STATE.SKYDIVING, onGround: false });
  for (const p of [stander, rider]) send(room, p.id, 1, 1);
  ticks(2);
  const before = [stander.x, stander.z, stander.vx, stander.moveMode];
  ticks(SILENT * 2);
  assert.deepEqual([stander.x, stander.z, stander.vx, stander.moveMode], before);
  assert.equal(rider.vehicleId, veh.id);
  assert.equal(veh.speed, 0);
  assert.equal(loading.y, high);
  assert.equal(watcher.state, PLAYER_STATE.SPECTATING);
  // De pie, la ráfaga tardía se recupera entera, como siempre
  const at = stander.lastProcessedSeq;
  for (let k = 0; k < 5; k++) send(room, stander.id, at + 1 + k * 12, 12);
  ticks(12);
  assert.equal(stander.lastProcessedSeq, at + 60);
});

test('el silencio se cuenta desde que se vuelve, se revive o empieza la ronda, no desde antes', () => {
  const { room, ps: [p] } = makeMatch(1);
  p.silentTicks = 999;
  room.resumeHumanPlayer({ id: 'otro', emit() {} }, p.id);
  assert.equal(room.isUnattended(p), false);
  p.silentTicks = 999;
  room.boardPlane(p, 0);
  assert.equal(room.isUnattended(p), false);
  const { room: r2 } = makeLobby(2);
  r2.startGame({ teams: true });
  for (let i = 0; i < SILENT * 2; i++) r2.tick();
  for (const b of r2.players.values()) assert.equal(r2.isUnattended(b), false, 'ni bots ni quien aún no ha mandado nada');
  const q = r2.players.get('p1');
  Object.assign(q, { silentTicks: 999, alive: false, deathPos: { x: q.x, y: q.y, z: q.z } });
  r2.reviveParticipant(q, null);
  assert.equal(r2.isUnattended(q), false);
  q.silentTicks = 999;
  r2.startTeamRound();
  assert.equal(r2.isUnattended(q), false);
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
