// test/crate.test.js
// Caja militar: al morir se arma con todo lo que llevaba el jugador; tomar una entrada o todo respeta los topes y
// lo que no cabe se queda en la caja.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeathCrateContents, takeFromCrate, crateEntryLabel, CRATE_CARRY_LIMITS } from '../shared/crate.js';
import { createWeaponInventory } from '../shared/weapons.js';
import { findOpenField } from './helpers/mapSpots.js';

function player(over = {}) {
  return { weapons: createWeaponInventory(), reserveAmmo: 0, medkits: 0, bandages: 0, throwables: {}, weaponSkins: {}, equipped: 'fists', ...over };
}

test('caja al morir: armas con su cargador, munición, curación y explosivos', () => {
  const p = player({ reserveAmmo: 84, medkits: 2, bandages: 4, throwables: { 'v2:molotov': 2, 'v2:granada-humo': 0 } });
  p.weapons.rifle.unlocked = true;
  p.weapons.rifle.mag = 21;
  p.weapons.rocket_launcher.unlocked = true;
  p.weapons.rocket_launcher.mag = 1;
  p.weapons.rocket_launcher.reserve = 2;
  p.weaponSkins.rifle = 'glb:akm';
  const c = buildDeathCrateContents(p);
  assert.deepEqual(c.find((e) => e.type === 'rifle'), { kind: 'weapon', type: 'rifle', mag: 21, reserve: 0, variant: 'glb:akm' });
  assert.deepEqual(c.find((e) => e.type === 'rocket_launcher'), { kind: 'weapon', type: 'rocket_launcher', mag: 1, reserve: 2 });
  assert.deepEqual(c.find((e) => e.kind === 'ammo'), { kind: 'ammo', amount: 84 });
  assert.equal(c.find((e) => e.kind === 'medkit').count, 2);
  assert.equal(c.find((e) => e.kind === 'bandage').count, 4);
  assert.deepEqual(c.filter((e) => e.kind === 'throwable'), [{ kind: 'throwable', variant: 'v2:molotov', count: 2 }]);
  assert.ok(!c.some((e) => e.type === 'fists'), 'el machete no va en la caja: todos lo tienen');
  assert.equal(buildDeathCrateContents(player()).length, 0, 'sin nada, caja vacía');
  for (const e of c) assert.ok(crateEntryLabel(e).length > 2);
});

test('tomar un arma: la desbloquea con su cargador y la equipa si solo había machete', () => {
  const looter = player();
  const { contents, tookAny } = takeFromCrate(looter, [{ kind: 'weapon', type: 'rifle', mag: 21, reserve: 0, variant: 'glb:akm' }, { kind: 'ammo', amount: 30 }], 0);
  assert.ok(tookAny);
  assert.equal(looter.weapons.rifle.unlocked, true);
  assert.equal(looter.weapons.rifle.mag, 21);
  assert.equal(looter.weaponSkins.rifle, 'glb:akm');
  assert.equal(looter.equipped, 'rifle');
  assert.deepEqual(contents, [{ kind: 'ammo', amount: 30 }]);
});

test('arma repetida: su munición pasa a la reserva; tomar todo deja lo que no cabe', () => {
  const looter = player({ medkits: 2, bandages: CRATE_CARRY_LIMITS.bandage });
  looter.weapons.rifle.unlocked = true;
  looter.weapons.rifle.mag = 30;
  const { contents } = takeFromCrate(
    looter,
    [
      { kind: 'weapon', type: 'rifle', mag: 21, reserve: 0 },
      { kind: 'medkit', count: 3 },
      { kind: 'bandage', count: 2 },
      { kind: 'throwable', variant: 'v2:molotov', count: 5 }
    ],
    'all'
  );
  assert.equal(looter.reserveAmmo, 21);
  assert.equal(looter.medkits, CRATE_CARRY_LIMITS.medkit);
  assert.equal(looter.throwables['v2:molotov'], 3, 'tope del molotov');
  assert.equal(looter.weapons.throwable.unlocked, true);
  assert.deepEqual(contents, [
    { kind: 'medkit', count: 2 },
    { kind: 'bandage', count: 2 },
    { kind: 'throwable', variant: 'v2:molotov', count: 2 }
  ]);
});

test('servidor: al morir suelta una caja con todo y el otro jugador la saquea', async () => {
  const { GameRoom } = await import('../server/gameRoom.js');
  const { S2C } = await import('../shared/protocol.js');
  const events = [];
  const io = { emit(ev, d) { events.push([ev, d]); }, to() { return io; } };
  const r = new GameRoom(io);
  clearInterval(r.tickInterval);
  r.addHumanPlayer({ id: 'a', emit() {} }, 'Ana');
  r.addHumanPlayer({ id: 'b', emit() {} }, 'Beto');
  r.startGame({});
  const a = r.players.get('a');
  const b = r.players.get('b');
  // En campo abierto (el centro del mapa es el cráter con el helicóptero estrellado)
  const open = findOpenField(r.map, { len: 4, halfW: 3 });
  for (const p of [a, b]) Object.assign(p, { state: 'ground', x: open.x, z: open.z, y: r.map.getFloorBelowY(open.x, 200, open.z) });
  b.x = open.x + 1;
  a.weapons.smg.unlocked = true;
  a.weapons.smg.mag = 20;
  Object.assign(a, { reserveAmmo: 60, medkits: 1, bandages: 0, throwables: {} });
  const lootBefore = r.loot.size;
  r.damagePlayer(a, 999, b, 'smg');
  const spawned = events.filter(([ev]) => ev === S2C.LOOT_SPAWNED).map(([, d]) => d.items).flat();
  const crate = spawned.find((it) => it.type === 'crate');
  assert.ok(crate, 'apareció una caja');
  assert.equal(crate.ownerName, 'Ana');
  assert.equal(r.loot.size, lootBefore + 1, 'solo la caja (ya no caen sueltos arma y botiquín)');
  assert.deepEqual(crate.contents.map((e) => e.kind), ['weapon', 'ammo', 'medkit']);

  // Lejos no se puede
  b.x = 30;
  r.handleCrateTake('b', crate.id, 'all');
  assert.equal(r.loot.get(crate.id).contents.length, 3);
  b.x = crate.x + 0.5;
  b.z = crate.z;
  b.y = crate.y;
  r.handleCrateTake('b', crate.id, 0);
  assert.equal(b.weapons.smg.unlocked, true);
  assert.equal(r.loot.get(crate.id).contents.length, 2);
  r.handleCrateTake('b', crate.id, 'all');
  assert.ok(!r.loot.has(crate.id), 'vacía: desaparece');
  const all = events.filter(([ev]) => ev === S2C.CRATE_TAKEN).map(([, d]) => d);
  const taken = all.filter((d) => d.weapons);
  assert.equal(taken.length, 2);
  assert.equal(all.length, 4, 'los demás también, pero sin el inventario de quien tomó');
  assert.deepEqual(taken.at(-1).contents, []);
  assert.equal(taken.at(-1).playerId, 'b');
});
