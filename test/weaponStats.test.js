// test/weaponStats.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { weaponStats, compareWeapons } from '../shared/weaponStats.js';
import { WEAPONS } from '../shared/config.js';

const of = (id, key) => weaponStats(id).find((s) => s.key === key);

test('tarjeta del arma: los mismos números que usa la partida', () => {
  assert.equal(of('rifle', 'damage').value, WEAPONS.rifle.damage);
  assert.equal(of('shotgun', 'damage').value, WEAPONS.shotgun.damage * WEAPONS.shotgun.pellets);
  assert.equal(of('smg', 'rate').text, '800');
  assert.equal(of('rocket_launcher', 'damage').value, 130);
  assert.ok(of('javelin', 'vehicle').value > of('rocket_launcher', 'vehicle').value);
  for (const id of Object.keys(WEAPONS)) for (const s of weaponStats(id)) assert.ok(Number.isFinite(s.value) && s.text, `${id} ${s.key}`);
  assert.deepEqual(weaponStats('throwable'), []);
});

test('comparar: verde lo que mejora, también cuando menos es mejor, y nada si se lee igual', () => {
  const sign = Object.fromEntries(compareWeapons('rifle', 'assault_rifle').map((r) => [r.key, r.sign]));
  assert.equal(sign.damage, 1);
  assert.equal(sign.rate, -1);
  assert.equal(sign.recoil, -1, 'patea más: empeora');
  assert.equal(sign.mag, 0);
  assert.equal(compareWeapons('smg', 'lmg_m60').find((r) => r.key === 'reload').sign, 1, 'recarga antes: mejora');
  assert.ok(compareWeapons('rifle', null).every((r) => r.sign === 0 && r.held === null));
  assert.equal(compareWeapons('rocket_launcher', 'rifle').find((r) => r.key === 'radius').sign, 0, 'sin con qué comparar');
});
