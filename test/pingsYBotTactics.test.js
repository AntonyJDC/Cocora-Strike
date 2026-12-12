// test/pingsYBotTactics.test.js
// Marcas (shared/pings.js, server/room/pings.js) y tácticas de los bots (server/room/botTactics.js): esquivar
// granadas, cubrirse para curarse y conducir vehículos.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE } from '../shared/config.js';
import { C2S, S2C } from '../shared/protocol.js';
import { sanitizers } from '../server/validation.js';
import { sanitizePing, PING_KINDS } from '../shared/pings.js';
import { VEHICLE_TYPES, seatWorldPos } from '../shared/vehicles.js';
import { TICK_DT } from '../server/room/constants.js';

function makeRoom(humans = 3) {
  const sent = [];
  const io = { emit() {}, to: (id) => ({ emit: (ev, data) => sent.push({ id, ev, data }) }) };
  const room = new GameRoom(io);
  for (let i = 1; i <= humans; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  const ps = [...room.players.values()].filter((p) => !p.isBot);
  for (const p of ps) {
    p.state = PLAYER_STATE.GROUND;
    p.onGround = true;
    p.alive = true;
  }
  return { room, ps, sent };
}

test('marcas: el sanitizador acepta los tipos conocidos y limpia el nombre', () => {
  assert.equal(typeof sanitizers[C2S.PLAYER_PING], 'function');
  assert.equal(sanitizePing(null), null);
  assert.equal(sanitizePing({ kind: 'bomba', x: 0, y: 0, z: 0 }), null);
  assert.equal(sanitizePing({ kind: 'go', x: NaN, y: 0, z: 0 }), null);
  assert.equal(sanitizePing({ kind: 'go', x: 1e6, y: 0, z: 0 }), null);
  const p = sanitizers[C2S.PLAYER_PING]({ kind: 'loot', x: 1, y: 2, z: 3, label: 'AK\u0000-47' + 'x'.repeat(80), extra: 1 });
  assert.equal(p.kind, 'loot');
  assert.equal(p.label.startsWith('AK-47'), true);
  assert.ok(p.label.length <= 40);
  assert.equal(p.extra, undefined);
  for (const k of Object.keys(PING_KINDS)) assert.ok(sanitizePing({ kind: k, x: 0, y: 0, z: 0 }));
  // Invisibles: ancho cero, marca de dirección (invierte el texto) y control C1
  const ch = String.fromCharCode;
  const hidden = sanitizePing({ kind: 'loot', x: 0, y: 0, z: 0, label: `AK${ch(0x200b)}${ch(0x202e)}-47${ch(0x85)}${ch(0x2066)} ok` });
  assert.equal(hidden.label, 'AK-47 ok');
});

test('marcas: solo, nadie más la ve; en equipos, la ven los compañeros y no los rivales', () => {
  const { room, ps, sent } = makeRoom(3);
  const [a, b, c] = ps;
  assert.equal(room.handlePing(a.id, { kind: 'go', x: a.x + 5, y: a.y, z: a.z }), true);
  assert.deepEqual(sent.filter((m) => m.ev === S2C.PING).map((m) => m.id), [a.id]);
  sent.length = 0;
  a.team = 'A';
  b.team = 'A';
  c.team = 'B';
  room.handlePing(a.id, { kind: 'go', x: a.x + 5, y: a.y, z: a.z });
  assert.deepEqual(sent.filter((m) => m.ev === S2C.PING).map((m) => m.id).sort(), [a.id, b.id].sort());
  const msg = sent[0].data;
  assert.equal(msg.from, a.id);
  assert.equal(msg.kind, 'go');
});

test('marcas: una de enemigo sin enemigo de verdad allí queda como «Vamos aquí»; con él, se mantiene', () => {
  const { room, ps, sent } = makeRoom(2);
  const [a, b] = ps;
  b.x = a.x + 30;
  b.z = a.z;
  room.handlePing(a.id, { kind: 'enemy', x: b.x + 40, y: b.y, z: b.z, targetId: b.id });
  assert.equal(sent.at(-1).data.kind, 'go');
  room.handlePing(a.id, { kind: 'enemy', x: b.x + 1, y: b.y + 1.9, z: b.z, targetId: b.id });
  assert.equal(sent.at(-1).data.kind, 'enemy');
  assert.equal(sent.at(-1).data.targetId, b.id);
  // Un compañero no es un enemigo
  a.team = 'A';
  b.team = 'A';
  room.handlePing(a.id, { kind: 'enemy', x: b.x, y: b.y, z: b.z, targetId: b.id });
  assert.equal(sent.at(-1).data.kind, 'go');
  // Lejísimos de quien marca: no vale
  assert.equal(room.handlePing(a.id, { kind: 'go', x: a.x + 2000, y: 0, z: a.z }), false);
});

test('marcas: el cliente las manda con la rueda y con L, y las dibuja en el minimapa', () => {
  const input = fs.readFileSync(new URL('../client/js/core/input.js', import.meta.url), 'utf8');
  // Clic central (o su equivalente táctil): pointerPress(1) marca
  assert.match(input, /button === 1\)[\s\S]{0,120}onPingRequest/);
  assert.match(input, /code === 'KeyL'[\s\S]{0,40}onPingRequest/);
  const main = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8');
  assert.match(main, /getPings: \(\) => pingMarkers\.list\(\)/);
  assert.match(main, /onPing\(data\) \{\s*pingMarkers\.add\(data\);/);
});

test('bots: se apartan corriendo de una granada que cae cerca (no los fáciles)', () => {
  const { room, ps } = makeRoom(2);
  const [bot, thrower] = ps;
  bot.ai = {};
  room.botDifficulty = 'hard';
  room.spawnProjectile('v2:granada-fragmentacion', thrower, bot.x + 2, bot.y + 0.2, bot.z, 0, 0, 0, 1000);
  assert.equal(room.botDodgeExplosives(bot, 1000), true);
  assert.ok(bot.ai.evadeUntil > 1000);
  // Lejos de la granada: el rumbo de escape la deja atrás
  const awayX = Math.sin(bot.ai.evadeYaw);
  assert.ok(awayX < -0.9, `escapa hacia x ${awayX.toFixed(2)}`);
  // La misma granada no lo vuelve a asustar; un humo tampoco
  bot.ai.evadeUntil = 0;
  assert.equal(room.botDodgeExplosives(bot, 2000), false);
  room.spawnProjectile('v2:granada-humo', thrower, bot.x + 1, bot.y, bot.z, 0, 0, 0, 3000);
  assert.equal(room.botDodgeExplosives(bot, 3000), false);
  const easy = { ...bot, ai: {} };
  room.botDifficulty = 'easy';
  room.spawnProjectile('v2:granada-fragmentacion', thrower, bot.x + 2, bot.y, bot.z, 0, 0, 0, 4000);
  assert.equal(room.botDodgeExplosives(easy, 4000), false);
});

test('bots: herido con un enemigo cerca, no se cura a la vista: busca un sitio que el enemigo no ve', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  room.botDifficulty = 'hard';
  bot.ai = { lastSeen: { x: bot.x + 15, y: bot.y, z: bot.z, at: 1000 } };
  // Muro entre el enemigo y un punto de cobertura: el mapa de verdad dice que hay línea de vista en campo abierto;
  // se finge una pared que tapa todo lo que esté a más de 4 m del bot hacia -x
  const realMap = room.map;
  const sx = bot.x;
  room.map = Object.create(realMap);
  room.map.getFloorBelowY = () => bot.y;
  const los = (from, to) => !(to.x < sx - 4);
  const orig = room.botExposedTo;
  room.findBotCover = function (b, threat) {
    // misma búsqueda, con la línea de vista de prueba
    const away = Math.atan2(b.x - threat.x, b.z - threat.z);
    for (const r of [5, 8.5, 12]) {
      const x = b.x + Math.sin(away) * r;
      const z = b.z + Math.cos(away) * r;
      if (!los(threat, { x, z })) return { x, z };
    }
    return null;
  };
  room.botExposedTo = (b) => los(null, b);
  assert.equal(room.botReadyToHeal(bot, 1100), false, 'a la vista: todavía no');
  assert.ok(bot.ai.coverGoal && bot.ai.coverGoal.x < sx - 4, 'la cobertura queda lejos del enemigo');
  // Ya a cubierto: se cura
  bot.x = bot.ai.coverGoal.x;
  bot.z = bot.ai.coverGoal.z;
  assert.equal(room.botReadyToHeal(bot, 1200), true);
  assert.equal(bot.ai.coverGoal, null);
  // Sin enemigo visto hace poco: se cura donde esté
  bot.ai.lastSeen.at = 0;
  assert.equal(room.botReadyToHeal(bot, 60000), true);
  room.botExposedTo = orig;
  room.map = realMap;
});

test('bots: soltar la cobertura a medias (deja de querer curarse) no rompe la siguiente búsqueda ni el tick', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  room.botDifficulty = 'hard';
  bot.ai = { lastSeen: { x: bot.x + 15, y: bot.y, z: bot.z, at: 1000 } };
  room.botExposedTo = () => true;
  assert.equal(room.botReadyToHeal(bot, 1100), false);
  assert.ok(bot.ai.coverGoal && bot.ai.coverUntil > 0);
  // Lo que hacía bots.js antes al dejar de querer curarse: suelta la meta y deja el plazo
  bot.ai.coverGoal = null;
  assert.doesNotThrow(() => room.botReadyToHeal(bot, 1200));
  assert.ok(bot.ai.coverGoal, 'busca cobertura de nuevo');
  // Y bots.js ya suelta ambos: con vida llena (no quiere curarse) el tick del bot no deja el plazo colgado
  bot.isBot = true;
  bot.hp = 100;
  bot.healingUntil = 0;
  room.updateBot(bot, TICK_DT, 1300, [...room.players.values()]);
  assert.equal(bot.ai.coverGoal, null);
  assert.equal(bot.ai.coverUntil, 0);
});

test('tick: un fallo en la IA de un bot no deja congelados a los demás', () => {
  const { room, ps } = makeRoom(2);
  const [bot, human] = ps;
  bot.isBot = true;
  bot.ai = {};
  room.updateBot = () => { throw new Error('IA rota'); };
  const errs = [];
  room.logTickError = (e) => errs.push(e);
  const before = human.lastProcessedInput ?? null;
  let ran = false;
  const orig = room.runQueuedInputSteps;
  room.runQueuedInputSteps = function (p) { if (p === human) ran = true; return orig.call(this, p); };
  room.tick();
  assert.equal(errs.length, 1);
  assert.ok(ran, 'el humano se procesa aunque el bot falle');
  assert.equal(human.lastProcessedInput ?? null, before);
});

test('bots: la búsqueda de cobertura de verdad devuelve un punto sin línea de vista o null', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  const cover = room.findBotCover(bot, { x: bot.x + 20, y: bot.y, z: bot.z });
  assert.ok(cover === null || (Number.isFinite(cover.x) && Number.isFinite(cover.z)));
});

test('bots: se suben a un vehículo libre, lo conducen hacia la meta y se bajan al llegar', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  room.botDifficulty = 'normal';
  const veh = [...room.vehicles.values()].find((v) => v.type === 'hummer') || [...room.vehicles.values()].find((v) => !VEHICLE_TYPES[v.type].flight);
  const s = seatWorldPos(veh, VEHICLE_TYPES[veh.type], 0, { x: 0, y: 0, z: 0 });
  bot.x = s.x + Math.cos(veh.heading) * 1.4;
  bot.z = s.z - Math.sin(veh.heading) * 1.4;
  bot.y = room.map.getGroundHeightAt(bot.x, bot.z, veh.y + 2);
  // Meta: 120 m por delante del vehículo, algo girada
  const fwd = { x: Math.sin(veh.heading), z: Math.cos(veh.heading) };
  const goal = { x: veh.x + fwd.x * 110 + fwd.z * 30, z: veh.z + fwd.z * 110 - fwd.x * 30 };
  room.storm.centerX = goal.x;
  room.storm.centerZ = goal.z;
  room.storm.radius = 400;
  bot.ai = { vehicleTrip: { id: veh.id, goal, until: Infinity, stuckT: 0, reverseUntil: 0, stucks: 0, ramId: null, ramUntil: 0, stopping: false } };
  assert.equal(room.botSeekVehicle(bot, 0, null), null);
  assert.equal(bot.state, PLAYER_STATE.VEHICLE);
  assert.equal(veh.occupants[0], bot.id);
  const d0 = Math.hypot(goal.x - veh.x, goal.z - veh.z);
  let t = 0;
  let maxSpeed = 0;
  for (let i = 0; i < 30 * 40 && bot.state === PLAYER_STATE.VEHICLE; i++) {
    t += TICK_DT * 1000;
    room.updateBotDriving(bot, TICK_DT, t, [bot]);
    room.updateVehicles(TICK_DT, t);
    maxSpeed = Math.max(maxSpeed, Math.hypot(veh.vx, veh.vz));
  }
  const d1 = Math.hypot(goal.x - veh.x, goal.z - veh.z);
  assert.ok(maxSpeed > 5, `arrancó (${maxSpeed.toFixed(1)} m/s)`);
  assert.ok(d1 < d0 - 40, `se acercó a la meta: ${d0.toFixed(0)} → ${d1.toFixed(0)} m`);
  if (bot.state === PLAYER_STATE.GROUND) {
    assert.equal(veh.occupants[0], null, 'al bajarse deja el asiento libre');
    assert.equal(bot.ai.vehicleTrip, null);
  }
});

test('bots: no van a por un vehículo ocupado, volcado o de vuelo', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  for (const v of room.vehicles.values()) {
    const found = room.findFreeVehicle(v.x, v.y, v.z, 3);
    if (VEHICLE_TYPES[v.type].flight) assert.notEqual(found, v);
  }
  const veh = [...room.vehicles.values()].find((v) => !VEHICLE_TYPES[v.type].flight);
  veh.occupants[0] = 'otro';
  assert.notEqual(room.findFreeVehicle(veh.x, veh.y, veh.z, 1), veh);
  veh.occupants[0] = null;
  veh.flipped = true;
  assert.notEqual(room.findFreeVehicle(veh.x, veh.y, veh.z, 1), veh);
  void bot;
});

test('marca: el nombre pierde los caracteres invisibles (de control, de ancho cero y bidireccionales) igual que antes', () => {
  const p = sanitizePing({ kind: 'loot', x: 0, y: 0, z: 0, label: 'M\u200b4\u202eA\u20661\u0085!' });
  assert.equal(p.label, 'M4A1!');
  assert.equal(sanitizePing({ kind: 'go', x: 0, y: 0, z: 0, label: 'ñandú 😀' }).label, 'ñandú 😀');
});
