// Gobernador de fotograma (client/js/core/frameGovernor.js): límite de CPU o de GPU, p75 con histéresis, espera tras
// cada cambio, prueba de subida que dobla la espera si falla, objetivo automático y tope de FPS
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameGovernor, gpuLeversFor, gpuLevelCount } from '../client/js/core/frameGovernor.js';

/** Simula `seconds` s de fotogramas de `frameMs` con `cpuMs` de CPU; devuelve los cambios pedidos. */
function run(gov, clock, seconds, frameMs, cpuMs, spikeEvery = 0) {
  const out = [];
  const end = clock.t + seconds * 1000;
  let i = 0;
  while (clock.t < end) {
    const f = spikeEvery && ++i % spikeEvery === 0 ? 180 : frameMs;
    clock.t += f;
    const r = gov.sample(f, cpuMs, clock.t);
    if (r) out.push(r);
  }
  return out;
}

// Fotogramas reales con vsync a 60 Hz: 16.7, 33.3 o 50 ms (nunca "por debajo" del objetivo)
const F60 = 1000 / 60;
const F30 = 2000 / 60;
const F20 = 3000 / 60;

test('limitado por CPU: baja la palanca de CPU, no la resolución', () => {
  const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 30 });
  const clock = { t: 0 };
  const r = run(gov, clock, 4, F20, 40);
  assert.ok(r.length >= 1);
  assert.deepEqual(r[0], { dir: 'down', lever: 'cpu', limit: 'cpu' });
  assert.equal(gov.level.gpu, 0);
});

test('limitado por GPU: baja la resolución y el detalle primero; luego la CPU', () => {
  const gov = createFrameGovernor({ gpuMax: 2, cpuMax: 3, capFps: 30 });
  const clock = { t: 0 };
  const r = run(gov, clock, 30, F20, 10);
  assert.deepEqual(r.slice(0, 2).map((x) => x.lever), ['gpu', 'gpu']);
  assert.ok(r.slice(2).every((x) => x.lever === 'cpu'));
  assert.ok(gov.saturated, 'todo al máximo si nunca llega');
});

test('un pico aislado (recolector) no baja nada; y espera 3 s entre cambios', () => {
  const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 30 });
  const clock = { t: 0 };
  assert.equal(run(gov, clock, 20, F30, 10, 25).length, 0);
  const r = [];
  for (let s = 0; s < 6; s++) r.push(...run(gov, clock, 1, F20, 10));
  assert.ok(r.length <= 2, `${r.length} cambios en 6 s`);
});

test('con vsync sube cuando llega al objetivo con la CPU holgada (a 60, a 30 y con tope); si no aguanta, espera el doble', () => {
  for (const [cap, ok, slow] of [[60, F60, F30], [30, F30, F20], [45, F30, F20]]) {
    const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: cap, probeEveryMs: 8000 });
    const clock = { t: 0 };
    run(gov, clock, 5, slow, 4); // baja la GPU
    assert.ok(gov.level.gpu >= 1, `tope ${cap}: bajó`);
    const before = gov.level.gpu;
    // Con tope de 45 en 60 Hz el ritmo real es 33.3 ms (> 22.2): no sobra, no sube
    const ups = run(gov, clock, 20, ok, 4).filter((x) => x.dir === 'up');
    if (cap === 45) assert.equal(ups.length, 0, 'a 45 con fotogramas de 33 ms no sobra');
    else assert.ok(ups.length >= 1 && gov.level.gpu < before, `tope ${cap}: sube`);
  }
  // CPU justa (más del 75 % del fotograma): no sube aunque llegue
  const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 30 });
  const clock = { t: 0 };
  run(gov, clock, 5, F20, 4);
  assert.equal(run(gov, clock, 20, F30, 28).filter((x) => x.dir === 'up').length, 0);
  // Prueba que falla: baja enseguida y la próxima subida espera el doble (16 s)
  const g2 = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 30, probeEveryMs: 8000 });
  const c2 = { t: 0 };
  run(g2, c2, 4, F20, 40);
  run(g2, c2, 5, F20, 10);
  let up = null;
  while (!up && c2.t < 80000) { c2.t += F30; const r = g2.sample(F30, 5, c2.t); if (r?.dir === 'up') up = r; }
  assert.ok(up, 'sube');
  assert.equal(up.lever, 'gpu', 'deshace lo último que bajó');
  let downAt = null;
  while (downAt === null) { c2.t += F20; if (g2.sample(F20, 10, c2.t)?.dir === 'down') downAt = c2.t; }
  let upAt = null;
  while (c2.t - downAt < 40000 && upAt === null) { c2.t += F30; if (g2.sample(F30, 5, c2.t)?.dir === 'up') upAt = c2.t - downAt; }
  assert.ok(upAt !== null && upAt >= 16000, `subió a los ${upAt} ms`);
});

test('tope de 45 en 60 Hz (fotogramas de 16.7 y 33.3 alternos) llega al objetivo: no baja', () => {
  const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 45 });
  const clock = { t: 0 };
  let i = 0;
  const out = [];
  while (clock.t < 20000) { const f = i++ % 2 ? F30 : F60; clock.t += f; const r = gov.sample(f, 8, clock.t); if (r) out.push(r); }
  assert.equal(out.filter((x) => x.dir === 'down').length, 0);
});

test('objetivo automático: 60; si no baja de 25 ms en 10 s, 30; de vuelta a 60 tras 10 s a 60; con tope, el tope', () => {
  const gov = createFrameGovernor({ gpuMax: 5, cpuMax: 3 });
  assert.ok(Math.abs(gov.targetMs - F60) < 0.01);
  const clock = { t: 0 };
  run(gov, clock, 12, F30, 10);
  assert.ok(Math.abs(gov.targetMs - F30) < 0.01);
  run(gov, clock, 12, F60, 5);
  assert.ok(Math.abs(gov.targetMs - F60) < 0.01, 'vuelve a 60');
  gov.setCap(45);
  assert.ok(Math.abs(gov.targetMs - 22.22) < 0.01);
  gov.reset();
  assert.equal(gov.level.gpu + gov.level.cpu, 0);
});

test('escalones de GPU: primero la escala interna y luego el detalle', () => {
  const o = { min: 0.5, max: 0.6, detailLevels: [1, 0.75, 0.5, 0.25] };
  assert.equal(gpuLevelCount(o), 5);
  assert.deepEqual(gpuLeversFor(0, o), { scale: 0.6, detail: 1 });
  assert.deepEqual(gpuLeversFor(1, o), { scale: 0.55, detail: 1 });
  assert.deepEqual(gpuLeversFor(2, o), { scale: 0.5, detail: 1 });
  assert.deepEqual(gpuLeversFor(3, o), { scale: 0.5, detail: 0.75 });
  assert.deepEqual(gpuLeversFor(9, o), { scale: 0.5, detail: 0.25 });
});

test('Ajustes: tope de FPS (0, 30, 45, 60) y gobernador encendido por defecto', async () => {
  const { getSettings, updateSettings, DEFAULT_SETTINGS } = await import('../client/js/core/settings.js');
  assert.equal(DEFAULT_SETTINGS.fpsCap, 0);
  assert.equal(DEFAULT_SETTINGS.autoPerf, true);
  updateSettings({ fpsCap: 45 });
  assert.equal(getSettings().fpsCap, 45);
  updateSettings({ fpsCap: 37 });
  assert.equal(getSettings().fpsCap, 0, 'valores raros: sin tope');
  updateSettings({ autoPerf: false });
  assert.equal(getSettings().autoPerf, false);
});

test('main.js: el gobernador sustituye a la resolución y el detalle dinámicos y no recompila', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('createResolutionScaler') && !src.includes('createDetailScaler'));
  const fn = src.slice(src.indexOf('function applyGovernorLevels('), src.indexOf('\n}', src.indexOf('function applyGovernorLevels(')));
  for (const bad of ['shadowMap.enabled', 'applyQualityPreset', 'setLowDetail', 'castShadow']) assert.ok(!fn.includes(bad), bad);
});

test('teléfono: empieza en el escalón de su gama y sube si sobra', () => {
  const g = createFrameGovernor({ gpuMax: 13, cpuMax: 3, capFps: 30, probeEveryMs: 15000, cooldownMs: 4000, startGpu: 5 });
  assert.equal(g.level.gpu, 5);
  let t = 0;
  for (; t < 40000; t += 33.3) g.sample(33.3, 12, t);
  assert.ok(g.level.gpu <= 3, `escalón ${g.level.gpu}`);
  assert.equal(createFrameGovernor({ gpuMax: 3, cpuMax: 1, startGpu: 9 }).level.gpu, 3, 'nunca más de los que hay');
});

test('teléfono muy por debajo del objetivo: baja varios escalones de una vez y espera menos', () => {
  const g = createFrameGovernor({ gpuMax: 12, cpuMax: 3, capFps: 30, cooldownMs: 4000, startGpu: 4, urgentSteps: 3 });
  let t = 0;
  for (; t < 5500; t += 80) g.sample(80, 10, t); // 12 FPS por la GPU
  assert.ok(g.level.gpu >= 10, `escalón ${g.level.gpu} a los 5,5 s`);
});

test('limitado por la CPU y sin más alivio: lo dice (para bajar de nivel) aunque quede resolución por bajar; y deja de decirlo si se recupera', () => {
  const g = createFrameGovernor({ gpuMax: 12, cpuMax: 3, capFps: 30, cooldownMs: 4000, urgentSteps: 3 });
  let t = 0;
  for (; t < 40000; t += 60) g.sample(60, 56, t); // 17 FPS, casi todo hilo principal
  assert.equal(g.level.cpu, 3);
  assert.ok(g.level.gpu < 12);
  assert.equal(g.saturated, true);
  for (; t < 50000; t += 33) g.sample(33, 10, t);
  assert.equal(g.saturated, false);
});
