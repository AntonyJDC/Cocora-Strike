// Reanimar desde lejos: el cuerpo de rodillas se dibuja acercado al caído (shared/revive.js) y el servidor mueve igual la
// caja de impacto (teams.updateReviveShift, combat.intersectRayPlayer), también al rebobinar (lagCompensation): un tiro
// al torso que se ve acierta y uno a la raíz vacía falla.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_TEAM_CONFIG } from '../shared/teamMode.js';
import { GameRoom } from '../server/gameRoom.js';
import { positionAt } from '../server/room/lagCompensation.js';
import { TICK_DT } from '../server/room/constants.js';
import {
  REVIVE_SHIFT_MAX,
  REVIVE_SHIFT_RATE,
  reviveShiftFor,
  reviveChestXZ,
  reviveShiftGoal
} from '../shared/revive.js';

function withFakeClock(fn) {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    return fn((ms) => {
      now += ms;
    });
  } finally {
    Date.now = realNow;
  }
}

/** Equipos: a1 reanima desde lejos a a2 (caído); b1, del otro bando, dispara. */
function revivingFromAfar(dist) {
  const io = { emit() {}, to() { return io; } };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  for (const [id, team] of [['a1', 'A'], ['a2', 'A'], ['b1', 'B']]) {
    room.addHumanPlayer({ id, emit() {} }, id);
    room.setPlayerTeam(id, team);
  }
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, fillBots: false, planeDrop: false, revive: true, reviveSec: 30 });
  room.startGame({ teams: true });
  const [a1, a2, b1] = ['a1', 'a2', 'b1'].map((id) => room.players.get(id));
  const x = 40;
  const z = 10;
  const y = room.map.getTerrainHeightAt(x, z);
  Object.assign(a2, { x, y, z, yaw: Math.PI / 2, state: 'ground', onGround: true, alive: true, isSwimming: false });
  room.damagePlayer(a2, 999, b1, 'rifle');
  assert.ok(a2.downed, 'abatido');
  const ay = room.map.getTerrainHeightAt(x + dist, z);
  Object.assign(a1, { x: x + dist, y: ay, z, state: 'ground', onGround: true, alive: true, isSwimming: false, isCrouching: false });
  return { room, a1, a2, b1 };
}

test('shared/revive: la misma regla para el cliente y el servidor', () => {
  assert.equal(REVIVE_SHIFT_MAX, 0.9);
  const chest = reviveChestXZ({ x: 0, z: 0 }, Math.PI / 2, { x: 0, z: 0 });
  assert.ok(Math.abs(chest.x - 0.23) < 1e-6 && Math.abs(chest.z + 0.019) < 1e-6, 'el pecho, delante del caído girado');
  const g = reviveShiftGoal(2, 0, 0.2, 0, { x: 0, z: 0 });
  assert.ok(Math.abs(Math.hypot(g.x, g.z) - reviveShiftFor(1.8)) < 1e-9);
  assert.ok(g.x < 0, 'hacia el pecho');
  // El cliente usa la misma regla (reviveTarget.js la reexporta)
  const rt = fs.readFileSync(new URL('../client/js/player/reviveTarget.js', import.meta.url), 'utf8');
  assert.match(rt, /export \{ REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX, REVIVE_SHIFT_RATE, reviveShiftFor \} from '\.\.\/\.\.\/\.\.\/shared\/revive\.js';/);
});

test('servidor: la caja de quien reanima desde lejos se acerca como su cuerpo, con el mismo ritmo, y vuelve al acabar', () => {
  withFakeClock(() => {
    const { room, a1, a2 } = revivingFromAfar(1.8);
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.ok(a1.reviving);
    const chest = reviveChestXZ(a2.deathPos, a2.yaw, { x: 0, z: 0 });
    const goal = reviveShiftGoal(a1.x, a1.z, chest.x, chest.z, { x: 0, z: 0 });
    assert.ok(Math.hypot(goal.x, goal.z) > 0.7, 'hace falta acercarse');
    room.updateRevives(Date.now());
    const k = Math.min(1, TICK_DT * REVIVE_SHIFT_RATE);
    assert.ok(Math.abs(a1.reviveShiftX - goal.x * k) < 1e-9, 'primer tick: el mismo fundido que el cliente');
    for (let i = 0; i < 60; i++) room.updateRevives(Date.now());
    assert.ok(Math.abs(a1.reviveShiftX - goal.x) < 1e-3 && Math.abs(a1.reviveShiftZ - goal.z) < 1e-3);
    room.cancelRevive(a1);
    for (let i = 0; i < 80; i++) room.updateRevives(Date.now());
    assert.equal(a1.reviveShiftX, 0);
    assert.equal(a1.reviveShiftZ, 0);
  });
});

test('servidor: un tiro al torso que se ve acierta y uno a la raíz vacía falla; al rebobinar, la caja de ese instante', () => {
  withFakeClock((advance) => {
    const { room, a1 } = revivingFromAfar(1.8);
    const t0 = Date.now();
    room.recordPositionHistory(t0);
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    // (el historial guarda 1 s: 15 ticks)
    for (let i = 0; i < 15; i++) {
      advance(50);
      room.updateRevives(Date.now());
      room.recordPositionHistory(Date.now());
    }
    const sx = a1.reviveShiftX;
    assert.ok(sx < -0.6, `acercado hacia el caído (-x): ${sx}`);
    const dir = { x: 0, y: 0, z: 1 };
    // Arrodillado, el tronco queda a un lado de la raíz y algo por delante (shared/hitbox.js, postura 'kneel')
    const torso = (yaw) => 0.25 * Math.cos(yaw) + 0.22 * Math.sin(yaw);
    const shot = (x) => room.intersectRayPlayer({ x, y: a1.y + 0.8, z: a1.z - 6 }, dir, a1, 50);
    assert.ok(shot(a1.x + sx + torso(a1.yaw)), 'al torso que se ve: acierta');
    assert.equal(shot(a1.x + torso(a1.yaw)), null, 'donde estaría sin acercarse (vacío): falla');
    // Rebobinado: al instante de antes de reanimar la caja estaba en la raíz; ahora, acercada
    const before = positionAt(a1, t0);
    assert.equal(before.sx, 0);
    const rayAt = (x, pos) => room.intersectRayPlayer({ x, y: a1.y + 0.8, z: a1.z - 6 }, dir, a1, 50, pos);
    assert.ok(rayAt(a1.x, before), 'rebobinado antes: la raíz acierta');
    const later = positionAt(a1, Date.now() - 60);
    assert.ok(later.sx < -0.6);
    assert.ok(rayAt(a1.x + later.sx + torso(later.yaw), later), 'rebobinado después: el torso acercado acierta');
    assert.equal(rayAt(a1.x + torso(later.yaw), later), null, 'rebobinado después: sin acercar falla');
  });
});

test('acercamiento: muerto, ocultado o fuera del suelo vuelve a 0 de golpe (un cuerpo tendido no se desliza)', async () => {
  const { stepReviveShiftToward } = await import('../shared/revive.js');
  const cur = { x: -0.8, z: 0.1 };
  stepReviveShiftToward(cur, { x: -0.8, z: 0.1 }, 1 / 60, false);
  assert.deepEqual(cur, { x: 0, z: 0 });
  // En el suelo, sin reanimar: vuelve suave
  const back = { x: -0.8, z: 0 };
  stepReviveShiftToward(back, { x: 0, z: 0 }, 1 / 60, true);
  assert.ok(back.x < -0.7 && back.x > -0.8);
  // Cliente: el muerto (clip dead) o fuera del suelo no está "en el suelo"; suspend() lo pone a 0
  const src = fs.readFileSync(new URL('../client/js/player/soldierAvatar.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /const grounded = st\.state === PLAYER_STATE\.GROUND && st\.choice\?\.clip !== SOLDIER_CLIPS\.dead;/);
  assert.match(src, /\n {4}suspend\(\) \{[\s\S]*?st\.reviveShiftX = st\.reviveShiftZ = 0;[\s\S]*?\n {4}\},/);
});

test('servidor: muerto o fuera del suelo, la caja vuelve a la raíz de golpe', () => {
  withFakeClock(() => {
    const { room, a1 } = revivingFromAfar(1.8);
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    for (let i = 0; i < 20; i++) room.updateRevives(Date.now());
    assert.ok(a1.reviveShiftX !== 0);
    a1.state = 'vehicle';
    room.updateReviveShift(a1, TICK_DT);
    assert.equal(a1.reviveShiftX, 0);
  });
});

test('cliente: si un remoto reanima se toma de lo que se dibuja (interpolado), no de lo último recibido', async () => {
  const { applyRemoteReviveDrawn } = await import('../client/js/net/remoteAvatarState.js');
  const entry = {};
  applyRemoteReviveDrawn(entry, { reviving: 'a2' });
  assert.deepEqual(entry, { reviving: true, revivingId: 'a2' });
  applyRemoteReviveDrawn(entry, { reviving: true });
  assert.deepEqual(entry, { reviving: true, revivingId: null }, 'servidor anterior (booleano)');
  applyRemoteReviveDrawn(entry, { reviving: null });
  assert.equal(entry.reviving, false);
  const net = fs.readFileSync(new URL('../client/js/net/network.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(net, /applySampledPose\(entry, data\) \{\n\s*if \(!data\) return;\n\s*applyRemoteReviveDrawn\(entry, data\);/);
  assert.match(net, /if \(entry\.reviving === undefined\) applyRemoteReviveDrawn\(entry, pData\);/, 'lo recibido solo la primera vez');
  assert.doesNotMatch(net, /entry\.reviving = Boolean\(pData\.reviving\)/);
});

test('servidor: la onda de una explosión alcanza el cuerpo acercado (no la raíz vacía); fuego y dron usan el mismo cuerpo', () => {
  withFakeClock(() => {
    const { room, a1 } = revivingFromAfar(1.8);
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    for (let i = 0; i < 60; i++) room.updateRevives(Date.now());
    const sx = a1.reviveShiftX;
    assert.ok(sx < -0.6);
    const cfg = { kind: 'frag', radius: 2, damage: 60 };
    // Centro a 1.8 m del cuerpo acercado hacia fuera (−x) y a 1.8 − sx (> 2) de la raíz
    const hp0 = a1.hp;
    const cx = a1.x + sx - 1.8;
    room.applyBlast(cx, a1.y, a1.z, cfg, null, Date.now());
    assert.ok(a1.hp < hp0, 'la onda alcanza el cuerpo que se ve');
    // Al otro lado (+x), a 1.8 m de la raíz y a 1.8 − sx del cuerpo: no
    const hp1 = a1.hp;
    room.applyBlast(a1.x + 1.8 + 0.05, a1.y, a1.z, { ...cfg, radius: 1.85 }, null, Date.now());
    assert.equal(a1.hp, hp1, 'la raíz vacía no cuenta');
    const src = (rel) => fs.readFileSync(new URL(`../server/room/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    assert.match(src('explosives.js'), /bodyXZ\(t, _body\);\n\s*if \(Math\.hypot\(_body\.x - a\.x, _body\.z - a\.z\) > a\.r/);
    assert.match(src('drones.js'), /bodyXZ\(t, _body\);\n\s*if \(Math\.hypot\(_body\.x - d\.x, _body\.z - d\.z\) > PLAYER_HIT_RADIUS \+ spec\.radius\)/);
  });
});
