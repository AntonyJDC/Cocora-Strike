// test/explosionPlan.test.js
// Plan de las explosiones con three.quarks (client/js/world/explosionPlan.js): qué capas y cuántas partículas según
// el tipo, el radio y la calidad gráfica.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explosionPlan } from '../client/js/world/explosionPlan.js';

const total = (p) => p.fireball.count + p.smoke.count + p.sparks.count + p.debris.count;

test('granada: bola de fuego, humo, chispas y tierra', () => {
  const p = explosionPlan({ kind: 'frag', r: 5 });
  for (const layer of ['fireball', 'smoke', 'sparks', 'debris']) assert.ok(p[layer].count > 0, layer);
  assert.equal(p.sparks.aim, null, 'en todas direcciones');
});

test('un cohete (radio mayor) es más grande que una granada', () => {
  const g = explosionPlan({ kind: 'frag', r: 5 });
  const c = explosionPlan({ kind: 'frag', r: 8 });
  assert.ok(c.scale > g.scale);
  assert.ok(c.fireball.size > g.fireball.size && c.smoke.size > g.smoke.size);
  assert.ok(total(c) >= total(g));
  // Tope: una explosión enorme no dispara la cuenta
  assert.ok(total(explosionPlan({ kind: 'frag', r: 40 })) <= total(explosionPlan({ kind: 'frag', r: 8 })) * 1.5);
});

test('molotov: solo llamarada y algo de humo, sin chispas ni tierra', () => {
  const p = explosionPlan({ kind: 'fire', r: 4 });
  assert.ok(p.fireball.count > 0 && p.smoke.count > 0);
  assert.equal(p.sparks.count, 0);
  assert.equal(p.debris.count, 0);
});

test('humo, aturdidora y granada fallida siguen con sus efectos de siempre', () => {
  for (const kind of ['smoke', 'stun', 'dud']) assert.equal(explosionPlan({ kind, r: 5 }), null, kind);
});

test('Claymore: las chispas van hacia delante (su yaw)', () => {
  const p = explosionPlan({ kind: 'mine', r: 6, yaw: Math.PI / 2 });
  assert.ok(Math.abs(p.sparks.aim.x - 1) < 1e-9 && Math.abs(p.sparks.aim.z) < 1e-9, JSON.stringify(p.sparks.aim));
});

test('calidad baja: la mitad de partículas (más o menos)', () => {
  const hi = explosionPlan({ kind: 'frag', r: 5 });
  const lo = explosionPlan({ kind: 'frag', r: 5 }, { lowDetail: true });
  const ratio = total(lo) / total(hi);
  assert.ok(ratio >= 0.4 && ratio <= 0.6, `proporción ${ratio.toFixed(2)}`);
  for (const layer of ['fireball', 'smoke', 'sparks', 'debris']) assert.ok(lo[layer].count >= 1, layer);
});

test('áreas: el fuego del molotov crece con el radio y en calidad baja va a la mitad', async () => {
  const { areaPlan } = await import('../client/js/world/explosionPlan.js');
  const a = areaPlan({ kind: 'fire', r: 3 });
  const b = areaPlan({ kind: 'fire', r: 6 });
  assert.ok(a.flames.rate > 0 && a.smoke.rate > 0);
  assert.ok(b.flames.rate > a.flames.rate * 2.5, 'el área crece con el radio al cuadrado (con tope)');
  assert.ok(b.flames.radius > a.flames.radius);
  const lo = areaPlan({ kind: 'fire', r: 6 }, { lowDetail: true });
  assert.ok(Math.abs(lo.flames.rate / b.flames.rate - 0.5) < 0.05);
});

test('áreas: humo con su color (verde del paquete aéreo) o gris; otros tipos no', async () => {
  const { areaPlan } = await import('../client/js/world/explosionPlan.js');
  const grey = areaPlan({ kind: 'smoke', r: 5 });
  assert.equal(grey.flames, null);
  assert.ok(grey.smoke.rate > 0);
  const green = areaPlan({ kind: 'smoke', r: 5, color: '#22c55e' });
  assert.deepEqual(green.smoke.color.map((v) => Math.round(v * 255)), [0x22, 0xc5, 0x5e]);
  assert.equal(areaPlan({ kind: 'otro', r: 5 }), null);
});

test('estelas: solo cohete y Javelin, con humo por metro recorrido', async () => {
  const { trailPlan } = await import('../client/js/world/explosionPlan.js');
  assert.ok(trailPlan('rocket').perMeter > 0);
  assert.ok(trailPlan('javelin').perMeter > 0);
  assert.equal(trailPlan('frag'), null);
  assert.ok(trailPlan('rocket', { lowDetail: true }).perMeter < trailPlan('rocket').perMeter);
});

test('partículas por calidad: «movil» con particleScale 0,35; sin él, lo de siempre (mitad con lowDetail)', async () => {
  const { QUALITY_PRESETS } = await import('../client/js/core/quality.js');
  const { areaPlan, trailPlan } = await import('../client/js/world/explosionPlan.js');
  const m = QUALITY_PRESETS.movil;
  const opts = { lowDetail: m.lowDetail, particleScale: m.particleScale };
  const full = explosionPlan({ kind: 'frag', r: 5 });
  const low = explosionPlan({ kind: 'frag', r: 5 }, { lowDetail: true });
  const mob = explosionPlan({ kind: 'frag', r: 5 }, opts);
  assert.ok(mob.fireball.count < low.fireball.count && low.fireball.count < full.fireball.count);
  assert.equal(mob.smoke.count, Math.round(22 * 0.35));
  assert.ok(areaPlan({ kind: 'smoke', r: 7.5 }, opts).smoke.rate < areaPlan({ kind: 'smoke', r: 7.5 }, { lowDetail: true }).smoke.rate);
  assert.ok(trailPlan('rocket', opts).perMeter < trailPlan('rocket', { lowDetail: true }).perMeter);
  for (const id of ['minima', 'baja', 'media', 'alta']) assert.equal(QUALITY_PRESETS[id].particleScale, undefined, `${id} igual que antes`);
});
