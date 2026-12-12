// Saquear cajas de jugadores caídos: el mensaje crate_take necesita su saneador (sin él llegaba sin datos)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sanitizers } from '../server/validation.js';
import { C2S } from '../shared/protocol.js';

test('crate_take: acepta un índice o "all" y rechaza lo demás', () => {
  const s = sanitizers[C2S.CRATE_TAKE];
  assert.ok(s, 'hay saneador');
  assert.deepEqual(s({ lootId: 12, index: 0 }), { lootId: 12, index: 0 });
  assert.deepEqual(s({ lootId: 'c7', index: 'all' }), { lootId: 'c7', index: 'all' });
  assert.equal(s({ lootId: 12, index: -1 }), null);
  assert.equal(s({ lootId: 12, index: 1.5 }), null);
  assert.equal(s({ index: 0 }), null);
  assert.equal(s(null), null);
});

test('todo mensaje del cliente que lleva datos tiene saneador (si no, el servidor recibe undefined)', () => {
  const src = fs.readFileSync(new URL('../server/connections.js', import.meta.url), 'utf8');
  // on(C2S.X, (datos) =>), host(C2S.X, (datos) =>) y play(C2S.X, (id, datos) =>)
  const list = [...src.matchAll(/(?:(?<![.\w])(?:on|host)\(C2S\.(\w+), \((?:\{|\w)|\bplay\(C2S\.(\w+), \(\w+, (?:\{|\w))/g)];
  assert.ok(list.length > 25, 'encuentra los manejadores');
  for (const m of list) assert.ok(sanitizers[C2S[m[1] ?? m[2]]], `${m[1] ?? m[2]} sin saneador`);
});

test('caja: elegir un arma de la misma ranura con otra variante la cambia por la tuya (y "todo" solo da munición)', async () => {
  const { takeFromCrate } = await import('../shared/crate.js');
  const mk = () => ({
    equipped: 'smg',
    reserveAmmo: 0,
    weaponSkins: { rifle: 'glb:akm' },
    weapons: { rifle: { unlocked: true, mag: 5 }, smg: { unlocked: true, mag: 30 } }
  });
  const entry = { kind: 'weapon', type: 'rifle', variant: 'glb:fal', mag: 20, reserve: 0 };
  const p = mk();
  const r = takeFromCrate(p, [entry], 0);
  assert.ok(r.tookAny);
  assert.equal(p.weaponSkins.rifle, 'glb:fal');
  assert.equal(p.weapons.rifle.mag, 20);
  assert.equal(p.equipped, 'rifle');
  assert.deepEqual(r.contents.map((e) => [e.type, e.variant, e.mag]), [['rifle', 'glb:akm', 5]]);
  const q = mk();
  const all = takeFromCrate(q, [entry], 'all');
  assert.equal(q.weaponSkins.rifle, 'glb:akm');
  assert.equal(q.reserveAmmo, 20);
  assert.equal(all.contents.length, 0);
});
