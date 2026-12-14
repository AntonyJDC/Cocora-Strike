// test/hitbox.test.js
// Cuerpo de los jugadores (shared/hitbox.js): zonas en cada postura, lo mismo para todos, daño por zona, puntería
// (shared/spread.js) y los bots, que siguen acertando lo de antes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE, MOVE_MODE, WEAPONS } from '../shared/config.js';
import { HITBOX_POSES, hitboxPoseOf, rayCapsule, rayHitsBody, zoneDamageMult, bodyPoint } from '../shared/hitbox.js';
import { shotSpread } from '../shared/spread.js';
import { CHARACTER_OPTIONS } from '../shared/loadout.js';

/** Tiro recto desde `from` hacia `to` contra un cuerpo en el origen. */
function shoot(from, to, body) {
  const d = { x: to[0] - from[0], y: to[1] - from[1], z: to[2] - from[2] };
  const l = Math.hypot(d.x, d.y, d.z);
  const hit = rayHitsBody({ x: from[0], y: from[1], z: from[2] }, { x: d.x / l, y: d.y / l, z: d.z / l }, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, pose: 'stand', ...body }, 500);
  return hit && { ...hit };
}
const front = (x, y, body) => shoot([x, y, 30], [x, y, 0], body)?.zone ?? null;

test('de pie: cabeza, pecho, estómago y piernas en su sitio, y al lado no hay nada', () => {
  assert.equal(front(0, 1.65), 'head');
  assert.equal(front(0, 1.25), 'chest', 'el antebrazo que cruza por delante no hace de escudo');
  assert.equal(front(0, 0.95), 'stomach');
  assert.equal(front(0.06, 0.35), 'leg');
  assert.equal(front(0.17, 1.36), 'chest', 'el hombro es pecho, no cabeza');
  for (const y of [0.4, 1, 1.3, 1.6]) assert.equal(front(0.45, y), null, `a 45 cm del centro, a ${y} m de alto`);
  assert.equal(front(0, 1.85), null, 'por encima');
});

test('agachado se le da en la cara (antes pasaba por encima) y acostado, de la cabeza a los pies', () => {
  const crouch = { pose: 'crouch' };
  const head = bodyPoint({ x: 0, y: 0, z: 0, yaw: 0, isCrouching: true }, 'head', { x: 0, y: 0, z: 0 });
  assert.ok(head.y > 1.25 && head.y < 1.4);
  assert.equal(shoot([head.x, head.y, 30], [head.x, head.y, 0], crouch)?.zone, 'head');
  assert.equal(front(0, 1.65, crouch), null, 'donde estaría de pie no hay nada');
  // Acostado mirando a +Z, tiros de lado a lo largo del cuerpo
  const side = (z, y = 0.4) => shoot([20, y, z], [0, y, z], { pose: 'prone' })?.zone ?? null;
  assert.equal(side(0.56, 0.5), 'head');
  assert.equal(side(0.2), 'chest');
  assert.equal(side(-0.8, 0.18), 'leg');
  assert.equal(side(1.2), null);
});

test('el cuerpo gira con el jugador y el rayo acaba en el blanco', () => {
  for (const yaw of [0, 1, 2.5, -2]) {
    const p = { x: 5, y: 2, z: -3, yaw, isProne: true };
    const at = bodyPoint(p, 'head', { x: 0, y: 0, z: 0 });
    const d = { x: at.x - 5, y: at.y - 12, z: at.z + 3 };
    const l = Math.hypot(d.x, d.y, d.z);
    const hit = rayHitsBody({ x: 5, y: 12, z: -3 }, { x: d.x / l, y: d.y / l, z: d.z / l }, { ...p, pose: hitboxPoseOf(p) }, 50);
    assert.equal(hit?.zone, 'head', `giro ${yaw}`);
    assert.ok(Math.abs(hit.dist - l) < 0.25);
  }
});

test('rayo contra cápsula: de lado, por la punta, a lo largo, desde dentro y hacia atrás', () => {
  const cap = [0, 0, 0, 0, 1, 0, 0.2];
  assert.ok(Math.abs(rayCapsule(-5, 0.5, 0, 1, 0, 0, ...cap) - 4.8) < 1e-9);
  assert.ok(Math.abs(rayCapsule(0, 5, 0, 0, -1, 0, ...cap) - 3.8) < 1e-9);
  assert.equal(rayCapsule(-5, 1.3, 0, 1, 0, 0, ...cap), -1);
  assert.equal(rayCapsule(0, 0.5, 0, 1, 0, 0, ...cap), 0);
  assert.equal(rayCapsule(-5, 0.5, 0, -1, 0, 0, ...cap), -1);
});

test('la misma caja para todos los personajes: la postura no mira quién es', () => {
  const s = { state: PLAYER_STATE.GROUND, moveMode: MOVE_MODE.WALK };
  for (const c of CHARACTER_OPTIONS) assert.equal(hitboxPoseOf({ ...s, loadout: { character: c.id }, character: c.id }), 'walk');
  for (const [name, caps] of Object.entries(HITBOX_POSES)) {
    for (const z of ['head', 'chest', 'stomach']) assert.ok(caps.some((k) => k[0] === z), `${name}: ${z}`);
    assert.ok(caps.every((k) => k.length === 8 && k.slice(1).every(Number.isFinite) && k[7] > 0.04), name);
  }
});

test('daño por zona: piernas y brazos menos, estómago algo más, cabeza según el arma; AWM en la cabeza, de un tiro', () => {
  const ak = WEAPONS.rifle;
  assert.ok(zoneDamageMult('leg', ak) < zoneDamageMult('arm', ak));
  assert.ok(zoneDamageMult('arm', ak) < zoneDamageMult('chest', ak));
  assert.ok(zoneDamageMult('chest', ak) < zoneDamageMult('stomach', ak));
  assert.equal(zoneDamageMult('head', ak), ak.headshotMult);
  assert.ok(WEAPONS.sniper.damage * zoneDamageMult('head', WEAPONS.sniper) >= 100);
});

function duel() {
  const sent = [];
  const io = { emit: (ev, data) => sent.push({ ev, data }), to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  for (const id of ['a', 'b']) room.addHumanPlayer({ id, emit() {} }, id);
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  const [a, b] = ['a', 'b'].map((id) => room.players.get(id));
  // Muy por encima del mapa: nada en medio
  for (const [p, z, yaw] of [[a, 0, 0], [b, 20, Math.PI]]) Object.assign(p, { state: PLAYER_STATE.GROUND, alive: true, hp: 100, armor: 0, shield: 0, x: 0, y: 150, z, yaw, pitch: 0, moveMode: MOVE_MODE.IDLE, onGround: true });
  a.equipped = 'assault_rifle';
  a.weapons.assault_rifle = { unlocked: true, mag: 30 };
  const fire = (dx, y) => {
    a.lastShotAt = 0;
    b.hp = 100;
    const o = { x: a.x, y: a.y + 1.64, z: a.z };
    const d = { x: b.x + dx - o.x, y: b.y + y - o.y, z: b.z - o.z };
    const l = Math.hypot(d.x, d.y, d.z);
    room.executeAuthoritativeShot(a, o, { x: d.x / l, y: d.y / l, z: d.z / l }, a.equipped);
    return 100 - b.hp;
  };
  return { room, a, b, fire, sent };
}

test('en la partida: cada zona quita lo suyo y un tiro al lado no quita nada', () => {
  const { b, fire, sent } = duel();
  assert.equal(fire(0, 1.65), Math.round(17 * 1.6), 'cabeza');
  assert.equal(sent.findLast((m) => m.ev === 'player_damaged').data.zone, 'head');
  assert.equal(fire(0, 1.2), 17, 'pecho');
  assert.equal(fire(-0.06, 0.35), Math.round(17 * 0.75), 'pierna');
  for (const side of [-0.5, 0.5]) assert.equal(fire(side, 1.2), 0, 'antes un tiro a medio metro del centro daba');
  b.isProne = true;
  assert.equal(fire(0, 1.2), 0, 'tumbado, por encima');
});

test('rebobinado: cuenta la postura y el giro que tenía cuando se le disparó', () => {
  const { room, a, b } = duel();
  const t = Date.now();
  room.recordPositionHistory(t - 100);
  b.isProne = true;
  room.recordPositionHistory(t);
  const o = { x: 0, y: b.y + 1.65, z: 0 };
  const shot = (viewTime) => {
    a.lastShotAt = 0;
    b.hp = 100;
    room.executeAuthoritativeShot(a, o, { x: 0, y: 0, z: 1 }, 'assault_rifle', 1, viewTime);
    return b.hp < 100;
  };
  assert.equal(shot(t - 100), true, 'lo vio de pie');
  assert.equal(shot(t), false, 'ya estaba en el suelo');
});

test('puntería: quieto < andando < corriendo < saltando; agachado y apuntando mejor; el subfusil se mueve mejor', () => {
  const at = (w, s) => shotSpread(w, WEAPONS[w], s);
  for (const w of ['pistol', 'smg', 'assault_rifle', 'rifle', 'sniper', 'lmg_m60']) {
    assert.ok(at(w, {}) < at(w, { speed: 5.5 }) && at(w, { speed: 5.5 }) < at(w, { speed: 8.2 }) && at(w, { speed: 8.2 }) < at(w, { airborne: true }), w);
    assert.ok(at(w, { crouching: true }) < at(w, {}), w);
    assert.ok(at(w, { ads: true, speed: 5.5 }) < at(w, { speed: 5.5 }), w);
    assert.ok(at(w, { sliding: true, speed: 9 }) < at(w, { airborne: true }), w);
  }
  assert.ok(at('smg', { speed: 5.5 }) - at('smg', {}) < at('assault_rifle', { speed: 5.5 }) - at('assault_rifle', {}));
  assert.ok(at('sniper', {}) > 5 * at('assault_rifle', {}), 'el francotirador de cadera no acierta de lejos');
  assert.equal(at('javelin', { airborne: true }), 0);
  assert.equal(at('sniper', { ads: true, scoped: true }), WEAPONS.sniper.spread * 0.08, 'quieto y con la óptica, clavado');
});
