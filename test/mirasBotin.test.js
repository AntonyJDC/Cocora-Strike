// Miras en el botín: más copias sueltas, armas del suelo que traen mira (compatible) o silenciador montados, y los
// accesorios que da el servidor llegan al cliente al empezar (antes Equipos con «Arsenal completo» no mostraba miras)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lootContents } from './helpers/lootContents.js';
import { GameRoom } from '../server/gameRoom.js';
import { pickWeaponSight } from '../server/room/loot.js';
import { compatibleSights, ATTACHABLE_SIGHT_IDS } from '../shared/sights.js';
import { canSuppress } from '../shared/suppressor.js';

function room() {
  const io = { emit() {}, to() { return io; } };
  const r = new GameRoom(io);
  clearInterval(r.tickInterval);
  r.phase = 'playing';
  return r;
}

test('botín: muchas más miras por partida (sueltas y montadas en armas) y todas las del catálogo', () => {
  const r = room();
  r.spawnInitialLoot();
  const items = lootContents(r);
  const loose = items.filter((it) => it.type.startsWith('sight_'));
  const mounted = items.filter((it) => it.sight);
  assert.ok(loose.length >= 30, `miras sueltas: ${loose.length}`);
  assert.ok(mounted.length >= 8, `armas con mira: ${mounted.length}`);
  for (const id of ATTACHABLE_SIGHT_IDS) assert.ok(loose.some((it) => it.type === `sight_${id}`), id);
  // Cada mira montada es compatible con su arma; el silenciador solo en armas con rosca
  for (const it of mounted) assert.ok(compatibleSights(it.type).includes(it.sight), `${it.type} + ${it.sight}`);
  for (const it of items.filter((x) => x.suppressor)) assert.ok(canSuppress(it.type), it.type);
});

test('botín: la mira montada sale al azar entre las compatibles del arma', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(pickWeaponSight('smg', (i + 0.5) / 200));
  assert.deepEqual([...seen].sort(), [...compatibleSights('smg')].sort());
  for (let i = 0; i < 50; i++) assert.ok(['red_dot', 'reflex'].includes(pickWeaponSight('shotgun', i / 50)));
});

test('recoger un arma con mira y silenciador los pasa a los accesorios y al evento del dueño', () => {
  const r = room();
  const p = r.createFreshParticipant('p1', 'Uno');
  r.players.set('p1', p);
  const item = r.createLootItem('smg', 0, 0, 0, false);
  item.sight = 'holo';
  item.suppressor = true;
  assert.equal(r.applyLootToPlayer(p, item), true);
  assert.equal(p.attachments.holo, true);
  assert.equal(p.attachments.suppressor, true);
});

test('los accesorios que da el servidor viajan con el jugador al empezar (el cliente los sincroniza)', () => {
  const r = room();
  const p = r.createFreshParticipant('p1', 'Uno');
  r.players.set('p1', p);
  r.givePracticeArsenal(p);
  const sent = r.selfStateOf(r.players.get('p1')).attachments;
  assert.equal(sent.x4, true);
  assert.equal(sent.suppressor, true);
});
