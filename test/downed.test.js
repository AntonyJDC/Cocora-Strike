// Modo Equipos: abatido (shared/downed.js): caer en vez de morir, arrastrarse, desangrarse, remate y revivir
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { BLOCKED_WHILE_DOWNED } from '../server/connections.js';
import { DEFAULT_TEAM_CONFIG } from '../shared/teamMode.js';
import { C2S } from '../shared/protocol.js';
import { MOVE_MODE, PLAYER_INPUT_BUTTONS, PLAYER_STATE, SIM_DT } from '../shared/config.js';
import { stepPlayer } from '../shared/physics/playerController.js';
import { hitboxPoseOf, bodyPoint } from '../shared/hitbox.js';
import { DOWNED_BLEEDOUT_SEC, DOWNED_GRACE_MS, DOWNED_HP } from '../shared/downed.js';

/** Reloj falso: las esperas se saltan sin dormir. */
function withClock(fn) {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try {
    fn((ms) => { now += ms; });
  } finally {
    Date.now = real;
  }
}

/** Dos contra uno en tierra: a1 y a2 contra b1. */
function match(config = {}) {
  const events = [];
  const io = { emit: (name, data) => events.push({ name, data }), to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  for (const [id, team] of [['a1', 'A'], ['a2', 'A'], ['b1', 'B']]) {
    room.addHumanPlayer({ id, emit() {} }, id);
    room.setPlayerTeam(id, team);
  }
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, fillBots: false, planeDrop: false, revive: true, roundsToWin: 3, ...config });
  room.startGame({ teams: true });
  const [a1, a2, b1] = ['a1', 'a2', 'b1'].map((id) => room.players.get(id));
  for (const p of [a1, a2, b1]) Object.assign(p, { state: PLAYER_STATE.GROUND, onGround: true, alive: true, isSwimming: false });
  return { room, a1, a2, b1, events };
}

test('sin vida y con un compañero en pie queda abatido: suelta el arma y no muere', () => {
  const { room, a2, b1, events } = match();
  a2.equipped = 'pistol';
  room.damagePlayer(a2, 999, b1, 'pistol');
  assert.ok(a2.alive && a2.downed);
  assert.deepEqual([a2.hp, a2.equipped, a2.isProne], [DOWNED_HP, 'fists', true]);
  assert.equal(b1.kills, 0, 'todavía no es una baja');
  assert.ok(events.some((e) => e.name === 'team_downed' && e.data.victimId === 'a2'));
  assert.ok(room.serializePlayers().a2.downed > 0);
  assert.equal(room.teamMatch.roundState, 'fighting');
});

test('remate a tiros: tras la gracia inicial, la baja es de quien remata', () => {
  withClock((advance) => {
    const { room, a2, b1 } = match();
    room.damagePlayer(a2, 999, b1, 'pistol');
    room.damagePlayer(a2, 999, b1, 'pistol');
    assert.ok(a2.alive, 'la misma ráfaga no lo remata');
    advance(DOWNED_GRACE_MS + 1);
    room.damagePlayer(a2, 999, b1, 'pistol');
    assert.equal(a2.alive, false);
    assert.equal(a2.downed, false);
    assert.equal(b1.kills, 1);
  });
});

test('se desangra al acabar el tiempo, que no corre mientras lo reviven', () => {
  withClock((advance) => {
    const { room, a1, a2, b1 } = match({ reviveSec: 8 });
    Object.assign(a1, { x: a2.x + 1, y: a2.y, z: a2.z });
    room.damagePlayer(a2, 999, b1, 'pistol');
    const until = a2.downedUntil;
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.ok(a1.reviving);
    room.updateDowned(Date.now());
    assert.ok(a2.downedUntil > until, 'el reloj se detiene');
    room.cancelRevive(a1);
    advance(DOWNED_BLEEDOUT_SEC * 1000 + 1000);
    room.updateDowned(Date.now());
    assert.equal(a2.alive, false);
    assert.equal(b1.kills, 1, 'la baja es de quien lo tumbó');
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.equal(a1.reviving, null, 'ya no se puede revivir');
  });
});

test('si cae el último en pie, mueren los abatidos y termina la ronda', () => {
  const { room, a1, a2, b1 } = match();
  room.damagePlayer(a2, 999, b1, 'pistol');
  room.damagePlayer(a1, 999, b1, 'pistol');
  assert.deepEqual([a1.alive, a2.alive], [false, false]);
  assert.equal(b1.kills, 2);
  assert.equal(room.teamMatch.roundState, 'intermission');
  assert.equal(room.teamMatch.score.B, 1);
});

test('sin la opción «Revivir» se muere directamente, como antes', () => {
  const { room, a2, b1 } = match({ revive: false });
  room.damagePlayer(a2, 999, b1, 'pistol');
  assert.equal(a2.alive, false);
});

test('abatido solo se arrastra: sin correr, saltar ni levantarse', () => {
  const { room, a2, b1 } = match();
  room.damagePlayer(a2, 999, b1, 'pistol');
  const buttons = PLAYER_INPUT_BUTTONS.JUMP | PLAYER_INPUT_BUTTONS.SPRINT | PLAYER_INPUT_BUTTONS.CROUCH | PLAYER_INPUT_BUTTONS.PRONE;
  // Un primer paso quieto: si la salida quedó pegada a un tronco o una piedra, el choque lo aparta antes de medir
  stepPlayer(a2, { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 }, SIM_DT, room.map, {});
  const x = a2.x;
  const z = a2.z;
  for (let i = 0; i < 60; i++) stepPlayer(a2, { seq: i + 1, moveX: 0, moveZ: 1, yaw: 0, pitch: 0, buttons: i % 2 ? buttons : 0 }, SIM_DT, room.map, {});
  assert.equal(a2.isProne, true);
  assert.ok([MOVE_MODE.PRONE_CRAWL, MOVE_MODE.PRONE_IDLE].includes(a2.moveMode), a2.moveMode);
  assert.ok(Math.hypot(a2.x - x, a2.z - z) < 1.2, 'menos de 1,2 m en un segundo');
  for (const ev of [C2S.PLAYER_SHOOT, C2S.PLAYER_HEAL, C2S.TEAM_REVIVE, C2S.VEHICLE_ENTER]) assert.ok(BLOCKED_WHILE_DOWNED.has(ev), ev);
  assert.ok(!BLOCKED_WHILE_DOWNED.has(C2S.PLAYER_INPUT));
});

test('un bot abatido se arrastra hacia su compañero y no dispara', () => {
  const { room, a1, a2, b1 } = match();
  room.damagePlayer(a2, 999, b1, 'pistol');
  Object.assign(a2, { isBot: true, ai: {} });
  Object.assign(a1, { x: a2.x + 6, z: a2.z, y: a2.y });
  const before = Math.hypot(a1.x - a2.x, a1.z - a2.z);
  for (let i = 0; i < 20; i++) room.updateBot(a2, 0.05, Date.now(), [a1, a2, b1]);
  assert.ok(Math.hypot(a1.x - a2.x, a1.z - a2.z) < before - 0.3);
  assert.equal(a2.moveMode, MOVE_MODE.PRONE_CRAWL);
});

test('hitbox: el abatido tiene su cuerpo a gatas, no el de uno tumbado', () => {
  const { room, a2, b1 } = match();
  room.damagePlayer(a2, 999, b1, 'pistol');
  assert.equal(hitboxPoseOf(a2), 'downed');
  const head = bodyPoint(a2, 'head', { x: 0, y: 0, z: 0 });
  // De frente, a lo largo de hacia dónde mira
  const fx = Math.sin(a2.yaw);
  const fz = Math.cos(a2.yaw);
  const hit = room.intersectRayPlayer({ x: head.x + fx * 5, y: head.y, z: head.z + fz * 5 }, { x: -fx, y: 0, z: -fz }, a2, 20);
  assert.equal(hit?.zone, 'head');
  assert.ok(head.y > a2.y + 0.6, 'la cabeza va más alta que tumbado (0,45–0,55 m)');
  a2.downed = 0;
  assert.notEqual(hitboxPoseOf(a2), 'downed');
});
