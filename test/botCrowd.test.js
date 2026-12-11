// test/botCrowd.test.js
// Bots movidos por Detour Crowd (server/nav/botCrowd.js): rodean una pared sin zigzag, no se atraviesan entre ellos,
// se reubican si los empujan lejos de su agente y los agentes que no se usan se quitan.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { init as initRecast, NavMeshQuery } from '@recast-navigation/core';
import { generateSoloNavMesh } from '@recast-navigation/generators';
import { buildNavConfig } from '../server/nav/navGeometry.js';
import { BotCrowd } from '../server/nav/botCrowd.js';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE } from '../shared/config.js';

const DT = 0.05;
let nav;
before(async () => {
  await initRecast();
  // Suelo de 40x40 m con una pared de 16 m de largo en z=0 (de x=-8 a x=8), como en botNav.test.js
  const pos = [-20, 0, -20, 20, 0, -20, 20, 0, 20, -20, 0, 20];
  const idx = [0, 3, 2, 0, 2, 1];
  const b = pos.length / 3;
  for (const [x, y, z] of [[-8, 0, -0.3], [8, 0, -0.3], [8, 0, 0.3], [-8, 0, 0.3], [-8, 3, -0.3], [8, 3, -0.3], [8, 3, 0.3], [-8, 3, 0.3]]) pos.push(x, y, z);
  for (const t of [4, 7, 6, 4, 6, 5, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]) idx.push(b + t);
  const solo = buildNavConfig();
  delete solo.tileSize;
  const r = generateSoloNavMesh(new Float32Array(pos), new Uint32Array(idx), solo);
  assert.ok(r.success);
  nav = { seed: 1, navMesh: r.navMesh, query: new NavMeshQuery(r.navMesh) };
});

/** Un paso: el bot camina con la dirección y velocidad de la multitud (sin física de mapa) y luego se actualiza. */
function step(crowd, bots, goals, now) {
  for (const bot of bots) {
    const s = crowd.steer(bot, goals.get(bot.id), 6, now);
    if (s.speed > 0) {
      bot.x += Math.sin(s.yaw) * s.speed * DT;
      bot.z += Math.cos(s.yaw) * s.speed * DT;
    }
  }
  crowd.update(DT, now);
}

test('multitud: rodea la pared, llega y no zigzaguea', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: 0, y: 0, z: -6 };
  const goal = { x: 0, y: 0, z: 6 };
  let prevH = null, prevD = 0, flips = 0, crossed = false, t = 0;
  for (; t < 240; t++) {
    const px = bot.x, pz = bot.z;
    step(crowd, [bot], new Map([['b1', goal]]), t * 50);
    if (Math.abs(bot.x) < 8 && Math.sign(pz) !== Math.sign(bot.z) && pz !== 0) crossed = true;
    const d = Math.hypot(bot.x - px, bot.z - pz);
    if (d > 0.03) {
      const h = Math.atan2(bot.x - px, bot.z - pz);
      if (prevH !== null) {
        let dh = h - prevH;
        while (dh > Math.PI) dh -= 2 * Math.PI;
        while (dh < -Math.PI) dh += 2 * Math.PI;
        if (Math.abs(dh) > 0.35 && Math.abs(prevD) > 0.35 && Math.sign(dh) !== Math.sign(prevD)) flips++;
        prevD = dh;
      }
      prevH = h;
    }
    if (Math.hypot(bot.x - goal.x, bot.z - goal.z) < 1) break;
  }
  assert.ok(t < 240, `llega en menos de 12 s (quedó en ${bot.x.toFixed(1)}, ${bot.z.toFixed(1)})`);
  assert.equal(crossed, false, 'no atraviesa la pared');
  assert.ok(flips <= 2, `sin zigzag (${flips})`);
  crowd.destroy();
});

test('multitud: dos bots de frente se esquivan', () => {
  const crowd = new BotCrowd(nav);
  const a = { id: 'a', x: 12, y: 0, z: -12 };
  const b = { id: 'b', x: 12, y: 0, z: 12 };
  const goals = new Map([['a', { x: 12, y: 0, z: 12 }], ['b', { x: 12, y: 0, z: -12 }]]);
  let minD = Infinity;
  for (let t = 0; t < 200; t++) {
    step(crowd, [a, b], goals, t * 50);
    minD = Math.min(minD, Math.hypot(a.x - b.x, a.z - b.z));
  }
  assert.ok(minD >= 0.6, `distancia mínima ${minD.toFixed(2)} m`);
  assert.ok(Math.hypot(a.x - 12, a.z - 12) < 1.5 && Math.hypot(b.x - 12, b.z + 12) < 1.5, 'los dos llegan');
  crowd.destroy();
});

test('multitud: si empujan al bot lejos de su agente, se reubica y sigue', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: -14, y: 0, z: -14 };
  const goal = { x: 14, y: 0, z: -14 };
  const goals = new Map([['b1', goal]]);
  for (let t = 0; t < 20; t++) step(crowd, [bot], goals, t * 50);
  bot.z += 3; // atropello / explosión
  let t = 20;
  for (; t < 300; t++) {
    step(crowd, [bot], goals, t * 50);
    if (Math.hypot(bot.x - goal.x, bot.z - goal.z) < 1) break;
  }
  assert.ok(t < 300, `llega (quedó en ${bot.x.toFixed(1)}, ${bot.z.toFixed(1)})`);
  crowd.destroy();
});

test('multitud: el agente que no se usó en el tick se quita', () => {
  const crowd = new BotCrowd(nav);
  const a = { id: 'a', x: -10, y: 0, z: -10 };
  const b = { id: 'b', x: 10, y: 0, z: -10 };
  crowd.steer(a, { x: 0, y: 0, z: -10 }, 6, 0);
  crowd.steer(b, { x: 0, y: 0, z: -10 }, 6, 0);
  crowd.update(DT, 0);
  assert.equal(crowd.size, 2);
  crowd.steer(a, { x: 0, y: 0, z: -10 }, 6, 50); // b ya no (murió, subió a un vehículo...)
  crowd.update(DT, 50);
  assert.equal(crowd.size, 1);
  crowd.destroy();
});

test('bots: con malla, el bot en tierra camina con la multitud y la multitud avanza una vez por tick', () => {
  const io = { emit() {}, to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  room.addHumanPlayer({ id: 'h1', emit() {} }, 'Obs');
  room.startGame({ autoFillBots: false, botCount: 1, practice: false });
  clearInterval(room.tickInterval);
  const h = room.players.get('h1');
  h.alive = false;
  h.spectating = true;
  const bot = [...room.players.values()].find((p) => p.isBot);
  const x = 60;
  const z = 10;
  Object.assign(bot, { x, z, y: room.map.getGroundHeightAt(x, z, 200), state: PLAYER_STATE.GROUND, onGround: true, vx: 0, vy: 0, vz: 0 });
  const calls = { steer: [], update: 0 };
  const fake = {
    steer(b, goal, maxSpeed) {
      calls.steer.push({ id: b.id, goal, maxSpeed });
      return { yaw: 0, speed: 3 };
    },
    update() {
      calls.update++;
    }
  };
  room.navService = { getNav: () => ({ seed: room.seed }), request() {} };
  room.botCrowdFor = () => fake;
  const z0 = bot.z;
  room.tick();
  assert.equal(calls.steer.length, 1, 'el bot pidió dirección a la multitud');
  assert.equal(calls.steer[0].id, bot.id);
  assert.equal(calls.update, 1, 'la multitud avanzó una vez');
  assert.ok(bot.z > z0, `caminó hacia donde dice la multitud (yaw 0 = +Z): z ${z0.toFixed(2)} -> ${bot.z.toFixed(2)}`);
  // Muerto: no pide dirección (y la multitud quita su agente al no usarse)
  bot.alive = false;
  room.tick();
  assert.equal(calls.steer.length, 1);
});

test('multitud: si el bot no avanza (algo que no está en la malla lo frena), avisa para esquivar y replanifica', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: -14, y: 0, z: 14 };
  const goal = { x: 14, y: 0, z: 14 };
  let s = null;
  for (let t = 0; t < 4; t++) s = crowd.steer(bot, goal, 6, t * 50), crowd.update(DT, t * 50); // arranca
  // Bloqueado: la física no lo deja avanzar
  let blocked = false;
  for (let t = 4; t < 20 && !blocked; t++) {
    s = crowd.steer(bot, goal, 6, t * 50);
    blocked = s.blocked === true;
    crowd.update(DT, t * 50);
  }
  assert.ok(blocked, 'avisa que está bloqueado');
  const p = crowd.entries.get('b1').agent.position();
  assert.ok(Math.hypot(p.x - bot.x, p.z - bot.z) < 0.5, 'el agente vuelve a donde está el bot');
  crowd.destroy();
});

test('multitud: un bot fuera de la malla (en un tejado, a 10 m sobre el suelo) no usa la multitud', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: 5, y: 10, z: 10 };
  assert.equal(crowd.steer(bot, { x: -5, y: 0, z: 10 }, 6, 0), null);
  assert.equal(crowd.size, 0, 'sin agente');
  crowd.destroy();
});

test('multitud: si sigue bloqueado tras varios intentos, deja la multitud un rato (ruta de siempre)', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: -14, y: 0, z: 14 };
  const goal = { x: 14, y: 0, z: 14 };
  let gaveUp = -1;
  for (let t = 0; t < 200; t++) {
    const s = crowd.steer(bot, goal, 6, t * 50); // la física nunca lo deja avanzar
    crowd.update(DT, t * 50);
    if (s === null) {
      gaveUp = t;
      break;
    }
  }
  assert.ok(gaveUp > 0, 'acaba devolviendo null (que use su ruta de siempre)');
  assert.equal(crowd.steer(bot, goal, 6, gaveUp * 50 + 1000), null, 'durante un rato');
  assert.notEqual(crowd.steer(bot, goal, 6, gaveUp * 50 + 4000), null, 'y luego vuelve a intentarlo');
  crowd.destroy();
});

test('multitud: si el agente se queda parado lejos del objetivo (inalcanzable por la malla), usa la ruta de siempre', () => {
  const crowd = new BotCrowd(nav);
  const bot = { id: 'b1', x: 10, y: 0, z: 10 };
  const goal = { x: 60, y: 0, z: 10 }; // fuera de la malla (el suelo acaba en x = 20)
  let gaveUp = -1;
  for (let t = 0; t < 120; t++) {
    const s = crowd.steer(bot, goal, 6, t * 50);
    if (s === null) {
      gaveUp = t;
      break;
    }
    if (s.speed > 0) {
      bot.x += Math.sin(s.yaw) * s.speed * DT;
      bot.z += Math.cos(s.yaw) * s.speed * DT;
    }
    crowd.update(DT, t * 50);
  }
  assert.ok(gaveUp > 0 && gaveUp < 120, `deja la multitud (tick ${gaveUp})`);
  crowd.destroy();
});

test('bigotes con memoria: con los dos lados libres no cambia de lado en cada tick', async () => {
  const { chooseWhiskerYaw } = await import('../server/room/bots.js');
  const memo = {};
  const front = { blocked: true, dist: 1, reason: 'wall' };
  const sides = [];
  for (let t = 0; t < 10; t++) {
    // Las distancias se alternan (como pasa contra una esquina): sin memoria cambiaba de lado cada tick
    const left = { blocked: false, dist: t % 2 ? 3 : 2.9 };
    const right = { blocked: false, dist: t % 2 ? 2.9 : 3 };
    const r = chooseWhiskerYaw(0, front, left, right, memo, t * 50);
    sides.push(Math.sign(r.yaw));
  }
  assert.equal(new Set(sides).size, 1, `siempre el mismo lado (${sides.join(',')})`);
  // Si su lado se bloquea, cambia
  const side = Math.sign(chooseWhiskerYaw(0, front, { blocked: false, dist: 3 }, { blocked: false, dist: 3 }, memo, 10 * 50).yaw);
  const blockedSide = side > 0 ? { left: { blocked: true, dist: 0.5 }, right: { blocked: false, dist: 3 } } : { left: { blocked: false, dist: 3 }, right: { blocked: true, dist: 0.5 } };
  const r2 = chooseWhiskerYaw(0, front, blockedSide.left, blockedSide.right, memo, 11 * 50);
  assert.equal(Math.sign(r2.yaw), -side, 'cambia si su lado se bloquea');
});
