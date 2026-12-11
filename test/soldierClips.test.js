// Selección de clip del avatar de soldado (sustituye al avatar de piezas) según estado y modo de movimiento
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSoldierClip, SOLDIER_CLIPS, SOLDIER_NODES, locomotionRate, CROUCH_RATE_MAX } from '../client/js/player/soldierClips.js';
import { PLAYER_STATE, MOVE_MODE } from '../shared/config.js';

const pick = (state, mode, opts) => ({ ...pickSoldierClip({}, state, mode, opts) });

test('soldado: locomoción en suelo con ritmo según la velocidad', () => {
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.IDLE).clip, SOLDIER_CLIPS.idle);
  const walk = pick(PLAYER_STATE.GROUND, MOVE_MODE.WALK, { horizSpeed: 3.2 });
  assert.equal(walk.clip, SOLDIER_CLIPS.walk);
  assert.ok(walk.timeScale > 1 && walk.timeScale <= 1.6);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.SPRINT, { horizSpeed: 6 }).clip, SOLDIER_CLIPS.run);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_WALK, { horizSpeed: 1 }).clip, SOLDIER_CLIPS.crouch);
  const crouchIdle = pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_IDLE);
  assert.equal(crouchIdle.timeScale, 0);
  assert.ok(crouchIdle.holdAt >= 0, 'agachado quieto = pose congelada');
});

test('soldado: deslizar, saltar, nadar, morir y fases del avión', () => {
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.SLIDE, { isSliding: true }).clip, SOLDIER_CLIPS.slide);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.JUMP).clip, SOLDIER_CLIPS.jump);
  assert.equal(pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM).clip, SOLDIER_CLIPS.swim);
  const dead = pick(PLAYER_STATE.DEAD, MOVE_MODE.IDLE);
  assert.equal(dead.clip, SOLDIER_CLIPS.dead);
  assert.equal(dead.loop, false);
  assert.equal(pick(PLAYER_STATE.PLANE, MOVE_MODE.SEATED).sit, true, 'sentado en la bodega');
  assert.equal(pick(PLAYER_STATE.PLANE, MOVE_MODE.STAND).sit, false);
  assert.equal(pick(PLAYER_STATE.PLANE, MOVE_MODE.WALK_CABIN).clip, SOLDIER_CLIPS.walk);
  const ramp = pick(PLAYER_STATE.PLANE, MOVE_MODE.RAMP_JUMP);
  assert.equal(ramp.clip, SOLDIER_CLIPS.jump);
  assert.equal(ramp.rampDive, true, 'salto en rampa inicia el impulso hacia caída libre');
  const sky = pick(PLAYER_STATE.SKYDIVING, MOVE_MODE.FALL);
  assert.equal(sky.skydive, true, 'caída libre = pose aerodinámica');
  assert.equal(sky.timeScale, 0, 'congela el idle base para eliminar balanceo de muñeco de trapo');
  assert.ok(sky.holdAt >= 0);
  const chute = pick(PLAYER_STATE.PARACHUTING, MOVE_MODE.FALL);
  assert.equal(chute.parachute, true);
  assert.equal(chute.timeScale, 0);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.IDLE).skydive, false);
});

test('soldado: con arma de fuego apunta salvo al correr', () => {
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.IDLE, { armed: true }).aim, 1);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.WALK, { armed: true, horizSpeed: 2 }).aim, 1);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.SPRINT, { armed: true, horizSpeed: 6 }).aim, 0);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.IDLE, { armed: false }).aim, 0);
});

test('soldado: grafo de animación — nodo, valor de mezcla y ritmo', () => {
  const walk = pick(PLAYER_STATE.GROUND, MOVE_MODE.WALK, { horizSpeed: 3.2 });
  assert.equal(walk.node, SOLDIER_NODES.loco);
  assert.equal(walk.blend, 3.2, 'la mezcla sigue la velocidad real, no el modo');
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.SPRINT, { horizSpeed: 6 }).node, SOLDIER_NODES.loco, 'caminar y correr son el mismo nodo');
  const idle = pick(PLAYER_STATE.GROUND, MOVE_MODE.IDLE, { horizSpeed: 0 });
  assert.equal(idle.node, SOLDIER_NODES.loco);
  assert.equal(idle.blend, 0);
  assert.equal(idle.rate, 1);
  const crouchIdle = pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_IDLE);
  assert.equal(crouchIdle.node, SOLDIER_NODES.crouch);
  assert.equal(crouchIdle.blend, 0);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_WALK, { horizSpeed: 1 }).blend, 1);
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.JUMP).node, SOLDIER_NODES.jump);
  assert.equal(pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM_FAST).rate, 1.5);
  assert.equal(pick(PLAYER_STATE.DEAD, MOVE_MODE.IDLE).node, SOLDIER_NODES.dead);
  const cabin = pick(PLAYER_STATE.PLANE, MOVE_MODE.WALK_CABIN);
  assert.equal(cabin.node, SOLDIER_NODES.loco);
  assert.ok(cabin.blend > 1, 'caminar por la cabina = ancla de caminar');
  assert.equal(pick(PLAYER_STATE.SKYDIVING, MOVE_MODE.FALL).blend, 0);
});

test('soldado: ritmo de locomoción sin patinar en las anclas y continuo entre ellas', () => {
  assert.equal(locomotionRate(0), 1);
  assert.ok(Math.abs(locomotionRate(1.6) - 1) < 1e-9);
  assert.ok(Math.abs(locomotionRate(5.6) - 1) < 1e-9);
  let prev = locomotionRate(1.6);
  for (let v = 1.65; v < 5.6; v += 0.05) {
    const r = locomotionRate(v);
    assert.ok(Math.abs(r - prev) < 0.02, `salto de ritmo en ${v.toFixed(2)} m/s`);
    assert.ok(r >= 0.55 && r <= 1.6);
    prev = r;
  }
  assert.ok(locomotionRate(7) > 1, 'más rápido que el clip de correr = ritmo mayor');
});

test('soldado: todos los clips usados existen en los GLB optimizados', async () => {
  const fs = await import('node:fs');
  const names = new Set();
  for (const f of ['soldier.glb', 'soldier_moves.anim.glb', 'soldier_combat.anim.glb', 'soldier_weapons.anim.glb', 'soldier_ual.anim.glb']) {
    const b = fs.readFileSync(new URL(`../client/assets/models/characters/${f}`, import.meta.url));
    const len = b.readUInt32LE(12);
    for (const a of JSON.parse(b.subarray(20, 20 + len).toString()).animations || []) names.add(a.name);
  }
  for (const clip of Object.values(SOLDIER_CLIPS)) assert.ok(names.has(clip), `falta el clip ${clip}`);
});

test('soldado: reposo tranquilo y mirar alrededor solo tras un rato quieto', () => {
  const out = {};
  pickSoldierClip(out, PLAYER_STATE.GROUND, MOVE_MODE.IDLE, { horizSpeed: 0 });
  assert.equal(out.node, SOLDIER_NODES.loco, 'quieto: pose tranquila del árbol de locomoción');
  pickSoldierClip(out, PLAYER_STATE.GROUND, MOVE_MODE.IDLE, { horizSpeed: 0, idleLook: true });
  assert.equal(out.node, SOLDIER_NODES.idleLook);
  pickSoldierClip(out, PLAYER_STATE.GROUND, MOVE_MODE.WALK, { horizSpeed: 1.5, idleLook: true });
  assert.equal(out.node, SOLDIER_NODES.loco, 'caminando nunca mira alrededor');
});

test('soldado: cuerpo a tierra quieto y arrastrándose', () => {
  const out = {};
  pickSoldierClip(out, PLAYER_STATE.GROUND, MOVE_MODE.PRONE_IDLE, { horizSpeed: 0, armed: true });
  assert.equal(out.node, SOLDIER_NODES.prone);
  assert.equal(out.blend, 0);
  assert.equal(out.aim, 0, 'tendido sin la pose de apuntado de pie');
  pickSoldierClip(out, PLAYER_STATE.GROUND, MOVE_MODE.PRONE_CRAWL, { horizSpeed: 1.1 });
  assert.equal(out.node, SOLDIER_NODES.prone);
  assert.ok(out.blend > 0 && out.rate > 1);
});

test('soldado: agachado andando a la velocidad del juego sin patinar (ritmo = velocidad / 1.4 m/s)', () => {
  // MOVEMENT_CONFIG.crouchSpeed 3.4 m/s × moveSpeedMult (0.72 la M2 .. 1.06 el subfusil)
  for (const v of [3.4 * 0.72, 3.4 * 0.98, 3.4, 3.4 * 1.06]) {
    const c = pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_WALK, { horizSpeed: v });
    assert.ok(Math.abs(c.rate - v / 1.4) < 1e-9, `${v.toFixed(2)} m/s → ritmo ${c.rate}`);
  }
  assert.equal(pick(PLAYER_STATE.GROUND, MOVE_MODE.CROUCH_WALK, { horizSpeed: 9 }).rate, CROUCH_RATE_MAX, 'acotado (saltos de red)');
});
