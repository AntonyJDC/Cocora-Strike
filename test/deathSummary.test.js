import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDamageLog, deathSummaryRows, matchStats, formatSurvival, DAMAGE_WINDOW_MS } from '../client/js/ui/deathSummary.js';

const hit = (attackerId, source, damage, extra = {}) => ({ attackerId, source, damage, targetId: 'yo', ...extra });
const base = { selfId: 'yo', killerId: 'ana', killerName: 'Ana', reason: 'sniper', now: 5000 };

test('resumen de muerte: suma lo del asesino, separa a los demás y da distancia y vida restante', () => {
  const log = createDamageLog();
  log.addReceived(hit(null, 'storm', 5), 100, 1000);
  log.addReceived(hit('beto', 'smg', 13), 95, 2000);
  log.addReceived(hit('ana', 'sniper', 20, { armorDamage: 10 }), 82, 3000);
  log.addReceived(hit('ana', 'sniper', 152, { isHeadshot: true }), 62, 4000);
  log.addDealt({ targetId: 'ana', damage: 24 }, 100, 3500);
  log.addDealt({ targetId: 'beto', damage: 24 }, 100, 3600);

  const s = log.summarize({
    ...base,
    selfPos: { x: 0, y: 0, z: 0 },
    killer: { x: 30, y: 0, z: 40, hp: 76, alive: true },
    nameOf: (id) => (id === 'beto' ? 'Beto' : undefined)
  });
  assert.equal(s.headshot, true);
  assert.equal(s.distance, 50);
  assert.deepEqual(s.received, { damage: 92, hits: 2 }); // 20 + 10 de blindaje + 62 (no los 152 del arma)
  assert.deepEqual(s.others, [{ label: 'Beto', damage: 13 }, { label: 'La tormenta', damage: 5 }]);
  assert.deepEqual(s.dealt, { damage: 24, hits: 1 });
  assert.equal(s.killerHp, 76);
});

test('resumen de muerte: sin asesino (tormenta) no hay distancia ni daño hecho', () => {
  const log = createDamageLog();
  log.addReceived(hit(null, 'storm', 5), 10, 1000);
  log.addReceived(hit(null, 'storm', 5), 5, 2000);
  const s = log.summarize({ ...base, killerId: null, killerName: 'La Tormenta', reason: 'storm' });
  assert.deepEqual(s.received, { damage: 10, hits: 2 });
  assert.equal(s.cause, 'La tormenta');
  assert.equal(s.distance, null);
  assert.equal(s.dealt, null);
  assert.equal(s.killerHp, null);
  assert.deepEqual(deathSummaryRows(s).map((r) => r[0]), ['Causa', 'Daño recibido']);
});

test('resumen de muerte: el daño viejo no cuenta y clear lo borra todo', () => {
  const log = createDamageLog();
  log.addReceived(hit('ana', 'sniper', 40), 100, 0);
  log.addDealt({ targetId: 'ana', damage: 40 }, 100, 0);
  const late = { ...base, now: DAMAGE_WINDOW_MS + 1 };
  assert.deepEqual(log.summarize(late).received, { damage: 0, hits: 0 });
  assert.deepEqual(log.summarize(late).dealt, { damage: 0, hits: 0 });
  log.addReceived(hit('ana', 'sniper', 40), 100, DAMAGE_WINDOW_MS);
  log.clear();
  assert.deepEqual(log.summarize(late).received, { damage: 0, hits: 0 });
});

test('rendimiento en la partida: suma todo tu daño (aunque sea viejo) y clear lo borra', () => {
  const log = createDamageLog();
  log.addDealt({ targetId: 'ana', damage: 40, isHeadshot: true }, 100, 0);
  log.addDealt({ targetId: 'beto', damage: 80 }, 30, DAMAGE_WINDOW_MS * 3); // solo le quedaban 30
  assert.deepEqual(log.matchTotals(), { damage: 70, hits: 2, headshots: 1 });
  const stats = matchStats({ survivedMs: 154_900, kills: 2, ...log.matchTotals() });
  assert.deepEqual(stats.map((r) => r[1]), ['2:34', '2', '70', '2', '1']);
  assert.equal(formatSurvival(-5), '0:00');
  log.clear();
  assert.deepEqual(log.matchTotals(), { damage: 0, hits: 0, headshots: 0 });
});
