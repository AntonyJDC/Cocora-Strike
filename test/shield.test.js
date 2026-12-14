// test/shield.test.js
// Escudo antidisturbios (shared/shield.js): qué cubre según el arma, qué para, el daño en la partida, el botín, la
// caja al morir y los bots que sacan la pistola para usarlo.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE, LOOT_TYPES } from '../shared/config.js';
import { SHIELD_MAX, shieldRaisedWith, shieldCovers, shieldStopsSource, shieldPoseOf, absorbWithShield, shieldCoversZone, shieldWearOf, SHIELD_FRONT_SPEED } from '../shared/shield.js';
import { buildDeathCrateContents, applyCrateEntry, crateEntryLabel } from '../shared/crate.js';

function makeRoom(humans = 2) {
  const sent = [];
  const io = { emit: (ev, data) => sent.push({ ev, data }), to: () => ({ emit() {} }) };
  const room = new GameRoom(io);
  for (let i = 1; i <= humans; i++) room.addHumanPlayer({ id: `p${i}`, emit() {} }, `J${i}`);
  room.startGame({ autoFillBots: false, botCount: 0 });
  clearInterval(room.tickInterval);
  const ps = [...room.players.values()].filter((p) => !p.isBot);
  for (const p of ps) {
    p.state = PLAYER_STATE.GROUND;
    p.onGround = true;
    p.alive = true;
    p.hp = 100;
    p.armor = 0;
  }
  return { room, ps, sent };
}

test('escudo: levantado con pistola, revólver o machete; a la espalda con lo demás', () => {
  for (const w of ['pistol', 'revolver', 'fists', 'melee']) assert.equal(shieldRaisedWith(w), true, w);
  for (const w of ['assault_rifle', 'sniper', 'shotgun', 'rocket_launcher', 'throwable']) assert.equal(shieldRaisedWith(w), false, w);
});

test('escudo: cubre lo de delante levantado y lo de atrás a la espalda', () => {
  // Mira a +Z (yaw 0)
  const p = { x: 0, z: 0, yaw: 0, equipped: 'pistol' };
  assert.equal(shieldCovers(p, 0, 10), true, 'de frente');
  assert.equal(shieldCovers(p, 5, 10), true, 'de frente algo ladeado');
  assert.equal(shieldCovers(p, 10, 0), false, 'de lado');
  assert.equal(shieldCovers(p, 0, -10), false, 'por detrás');
  p.equipped = 'assault_rifle';
  assert.equal(shieldCovers(p, 0, 10), false, 'de frente con fusil');
  assert.equal(shieldCovers(p, 0, -10), true, 'por detrás con fusil');
  // Girado: mira a +X
  const q = { x: 0, z: 0, yaw: Math.PI / 2, equipped: 'pistol' };
  assert.equal(shieldCovers(q, 10, 0), true);
  assert.equal(shieldCovers(q, 0, 10), false);
});

test('escudo: dónde va en cada estado (lo que se ve y lo que cubre)', () => {
  const g = { equipped: 'pistol', state: PLAYER_STATE.GROUND };
  assert.equal(shieldPoseOf(g), 'front');
  assert.equal(shieldPoseOf({ ...g, equipped: 'sniper' }), 'back');
  // La izquierda ocupada o en el suelo: a la espalda también con la pistola
  for (const k of ['prone', 'swimming', 'healing', 'reviving', 'emote', 'drone']) assert.equal(shieldPoseOf({ ...g, [k]: true }), 'back', k);
  // Sentado en un vehículo, cayendo o en paracaídas no se lleva puesto: no cubre por ningún lado
  for (const state of [PLAYER_STATE.VEHICLE, PLAYER_STATE.SKYDIVING, PLAYER_STATE.PARACHUTING, PLAYER_STATE.PLANE]) assert.equal(shieldPoseOf({ ...g, state }), 'none', state);
  const p = { x: 0, z: 0, yaw: 0, equipped: 'pistol' };
  assert.equal(shieldCovers(p, 0, -10, 'back'), true);
  assert.equal(shieldCovers(p, 0, 10, 'back'), false);
  assert.equal(shieldCovers(p, 0, 10, 'none') || shieldCovers(p, 0, -10, 'none'), false);
});

test('escudo en la partida: cuerpo a tierra o curándose con la pistola cubre la espalda, no el frente', () => {
  const { room, ps } = makeRoom();
  const [victim, shooter] = ps;
  Object.assign(victim, { shield: SHIELD_MAX, equipped: 'pistol', yaw: 0, isProne: true });
  shooter.x = victim.x;
  shooter.z = victim.z + 20; // delante
  room.damagePlayer(victim, 10, shooter, 'assault_rifle', false);
  assert.equal(victim.hp, 90, 'de frente pasa');
  shooter.z = victim.z - 20;
  room.damagePlayer(victim, 10, shooter, 'assault_rifle', false);
  assert.equal(victim.hp, 90, 'por detrás lo para');
  victim.isProne = false;
  victim.healingUntil = Date.now() + 5000;
  room.damagePlayer(victim, 10, shooter, 'assault_rifle', false);
  assert.equal(victim.hp, 90, 'curándose, a la espalda');
});

test('escudo: para balas y machetazos, no explosiones, fuego, atropellos ni animales', () => {
  for (const s of ['pistol', 'assault_rifle', 'sniper', 'fists']) assert.equal(shieldStopsSource(s), true, s);
  for (const s of ['explosion', 'fire', 'runover', 'vehicle', 'storm', 'fall', 'bear', 'rocket_launcher']) {
    assert.equal(shieldStopsSource(s), false, s);
  }
  assert.deepEqual(absorbWithShield(100, 30, true), { shield: 70, damage: 0, absorbed: 30, broke: false });
  assert.deepEqual(absorbWithShield(20, 30, true), { shield: 0, damage: 10, absorbed: 20, broke: true });
  assert.deepEqual(absorbWithShield(100, 30, false), { shield: 100, damage: 30, absorbed: 0, broke: false });
});

test('escudo en la partida: el tiro de frente lo para (también a la cabeza); por la espalda pasa', () => {
  const { room, ps, sent } = makeRoom();
  const [victim, shooter] = ps;
  victim.shield = SHIELD_MAX;
  victim.equipped = 'pistol';
  victim.yaw = 0;
  shooter.x = victim.x;
  shooter.z = victim.z + 20; // delante
  room.damagePlayer(victim, 60, shooter, 'assault_rifle', true);
  assert.equal(victim.hp, 100);
  assert.equal(victim.shield, SHIELD_MAX - 60);
  const ev = sent.filter((m) => m.data?.targetId === victim.id).at(-1).data;
  assert.equal(ev.shieldDamage, 60);
  assert.equal(ev.isHeadshot, false);
  // Por detrás
  shooter.z = victim.z - 20;
  room.damagePlayer(victim, 30, shooter, 'assault_rifle', false);
  assert.equal(victim.hp, 70);
  // Una explosión de frente no la para
  shooter.z = victim.z + 20;
  room.damagePlayer(victim, 20, shooter, 'explosion', false);
  assert.equal(victim.hp, 50);
  // Se rompe y lo que sobra pasa
  victim.shield = 10;
  room.damagePlayer(victim, 25, shooter, 'pistol', false);
  assert.equal(victim.shield, 0);
  assert.equal(victim.hp, 35);
  assert.equal(sent.filter((m) => m.data?.targetId === victim.id).at(-1).data.shieldBroken, true);
});

test('escudo: se recoge del suelo, viaja en el snapshot y va en la caja al morir', () => {
  const { room, ps } = makeRoom(1);
  const [p] = ps;
  assert.ok(LOOT_TYPES.shield?.autoPickup);
  const item = { id: 9999, type: 'shield', x: p.x, y: p.y, z: p.z };
  room.loot.set(item.id, item);
  room.applyLootToPlayer(p, item);
  assert.equal(p.shield, SHIELD_MAX);
  assert.equal(room.loot.has(item.id), false);
  // Entero: el siguiente se queda en el suelo
  const item2 = { id: 9998, type: 'shield', x: p.x, y: p.y, z: p.z };
  room.loot.set(item2.id, item2);
  room.applyLootToPlayer(p, item2);
  assert.equal(room.loot.has(item2.id), true);
  // Caja al morir
  p.shield = 120;
  const entry = buildDeathCrateContents(p).find((e) => e.kind === 'shield');
  assert.deepEqual(entry, { kind: 'shield', hp: 120 });
  assert.match(crateEntryLabel(entry), /Escudo/);
  const other = { shield: 50 };
  assert.deepEqual(applyCrateEntry(other, entry, true), { taken: true, rest: { kind: 'shield', hp: 50 } });
  assert.equal(other.shield, 120);
  assert.equal(applyCrateEntry({ shield: 200 }, entry, true).taken, false);
});

test('escudo: hay escudos en el botín del mapa', () => {
  const { room } = makeRoom(1);
  const all = [...room.loot.values()].flatMap((i) => (i.type === 'gift' || i.type === 'crate' ? i.contents.map((e) => e.type || e.kind) : [i.type]));
  assert.ok(all.filter((t) => t === 'shield').length >= 4, `escudos: ${all.filter((t) => t === 'shield').length}`);
});

test('bots: con escudo y un enemigo cerca sacan la pistola; lejos vuelven a su arma', () => {
  const { room, ps } = makeRoom(1);
  const [bot] = ps;
  room.botDifficulty = 'normal';
  bot.ai = {};
  bot.reloadingUntil = 0;
  bot.shield = SHIELD_MAX;
  bot.weapons.pistol.unlocked = true;
  bot.weapons.pistol.mag = 10;
  bot.weapons.assault_rifle.unlocked = true;
  bot.equipped = 'assault_rifle';
  const enemy = { x: bot.x + 10, z: bot.z };
  room.botShieldWeapon(bot, enemy, 10, 1000);
  assert.equal(bot.equipped, 'pistol');
  room.botShieldWeapon(bot, null, Infinity, 5000);
  assert.equal(bot.equipped, 'assault_rifle');
  // Sin escudo no cambia
  bot.shield = 0;
  room.botShieldWeapon(bot, enemy, 10, 9000);
  assert.equal(bot.equipped, 'assault_rifle');
});

test('escudo en el cliente: cuerpo, primera persona, HUD y modelo del suelo', () => {
  const read = (f) => fs.readFileSync(new URL(`../client/js/${f}`, import.meta.url), 'utf8');
  assert.match(read('net/network.js'), /syncShieldProp\(entry\.avatar/);
  assert.match(read('player/controller.js'), /shield: this\.shield > 0 && shieldPoseFor\(sh\) === 'front'/);
  assert.match(read('player/viewmodel.js'), /this\.solveShieldView\(info\)/);
  assert.match(read('ui/hud.js'), /shieldPoseFor\(/);
  assert.match(read('world/loot.js'), /type === 'shield'/);
  assert.match(fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8'), /id="shield-bar"/);
});

test('escudo: de pie deja las piernas al aire; a la espalda, también la cabeza; agachado tapa todo', () => {
  assert.equal(shieldCoversZone('front', 'head'), true);
  assert.equal(shieldCoversZone('front', 'leg'), false);
  assert.equal(shieldCoversZone('front', 'leg', true), true);
  assert.equal(shieldCoversZone('back', 'chest'), true);
  assert.equal(shieldCoversZone('back', 'head') || shieldCoversZone('back', 'leg'), false);
  assert.equal(shieldCoversZone('front', null), true, 'sin saber dónde: el cuerpo');
  const { room, ps } = makeRoom();
  const [victim, shooter] = ps;
  Object.assign(victim, { shield: SHIELD_MAX, equipped: 'pistol', yaw: 0 });
  shooter.x = victim.x;
  shooter.z = victim.z + 20;
  room.damagePlayer(victim, 12, shooter, 'assault_rifle', false, null, null, 'leg');
  assert.equal(victim.hp, 88);
  assert.equal(victim.shield, SHIELD_MAX);
  room.damagePlayer(victim, 12, shooter, 'assault_rifle', false, null, null, 'chest');
  assert.equal(victim.hp, 88);
  assert.equal(victim.shield, SHIELD_MAX - 12);
});

test('escudo: el francotirador y la .50 lo gastan el doble, y una explosión de frente lo gasta sin que la pare', () => {
  assert.equal(shieldWearOf('sniper'), 2);
  assert.equal(shieldWearOf('rifle'), 1);
  assert.deepEqual(absorbWithShield(150, 76, true, 2), { shield: 0, damage: 1, absorbed: 75, broke: true }, 'dos balas de AWM bastan de sobra');
  const { room, ps } = makeRoom();
  const [victim, shooter] = ps;
  Object.assign(victim, { shield: SHIELD_MAX, equipped: 'pistol', yaw: 0 });
  const ahead = { x: victim.x, z: victim.z + 4 };
  room.damagePlayer(victim, 40, shooter, 'explosion', false, null, ahead);
  assert.equal(victim.hp, 60);
  assert.equal(victim.shield, SHIELD_MAX - 40);
  room.damagePlayer(victim, 40, shooter, 'explosion', false, null, { x: victim.x, z: victim.z - 4 });
  assert.equal(victim.shield, SHIELD_MAX - 40, 'por detrás no lo toca');
});

test('escudo levantado: se anda más despacio, igual en el cliente y en el servidor; a la espalda, no', async () => {
  const { stepPlayer, createPlayerKinematicState } = await import('../shared/physics/playerController.js');
  const { room, ps } = makeRoom(1);
  const run = (o) => {
    const st = createPlayerKinematicState({ x: ps[0].x, y: room.map.getTerrainHeightAt(ps[0].x, ps[0].z), z: ps[0].z, yaw: 0, state: PLAYER_STATE.GROUND, onGround: true, equipped: 'pistol', ...o });
    for (let i = 0; i < 60; i++) stepPlayer(st, { moveX: 0, moveZ: 1, yaw: 0, pitch: 0, buttons: 0 }, 1 / 60, room.map, {});
    return Math.hypot(st.vx, st.vz);
  };
  const free = run({ shield: 0 });
  assert.ok(free > 3);
  assert.ok(Math.abs(run({ shield: 100 }) / free - SHIELD_FRONT_SPEED) < 0.03);
  assert.ok(Math.abs(run({ shield: 100, equipped: 'assault_rifle' }) / run({ shield: 0, equipped: 'assault_rifle' }) - 1) < 0.01);
});
