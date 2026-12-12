/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/mobile_budget.mjs
// Presupuesto por fotograma en el teléfono: con la calidad «movil», pantalla táctil emulada y la CPU frenada, en la misma vista
// fija, cuánto cuesta cada sistema (CPU, envuelto por función) y cada grupo de la escena (llamadas, triángulos, CPU y GPU:
// la diferencia al ocultarlo). Con jugadores de verdad (bots) alrededor.
// Uso: PORT=3271 node tools/perf/mobile_budget.mjs <salida.json>   MOBILE_BUDGET_ROOT=<copia> · MOBILE_BUDGET_CPU=4
//   MOBILE_BUDGET_QUERY=<más parámetros de la URL>
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'mobile_budget.json';
const PORT = Number(process.env.PORT || 3271);
const CPU = Number(process.env.MOBILE_BUDGET_CPU || 4);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.MOBILE_BUDGET_ROOT || path.join(HERE, '..', '..'));
const QUERY = process.env.MOBILE_BUDGET_QUERY ? `&${process.env.MOBILE_BUDGET_QUERY}` : '';
const ok = () => fetch(`http://localhost:${PORT}/health`).then((r) => r.ok, () => false);
const server = spawn(process.execPath, ['--import', `file:///${path.join(HERE, 'seed_random.mjs').replace(/\\/g, '/')}`, 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, PORT: String(PORT), GAME_PERF_SEED: '20261211' }, stdio: ['ignore', 'ignore', 'inherit']
});
process.on('exit', () => server.kill());
for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 250));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio'] });
const ctx = await browser.newContext({
  viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('excepción', e.message));
await page.goto(`http://localhost:${PORT}/?debug${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForFunction(() => window.__boot?.marks?.cargaLista && window.__cocoro?.net?.selfId, null, { timeout: 400000, polling: 500 });
await page.evaluate(() => window.__cocoro.net.startGame({ practice: true })); // 28 muñecos alrededor al aterrizar
await page.waitForFunction(() => window.__cocoro.localPlayer.active, null, { timeout: 60000 });
await page.waitForTimeout(2500);
await page.keyboard.press('Space');
for (let i = 0; i < 240; i++) {
  if (['ground', 'swimming'].includes(await page.evaluate(() => window.__cocoro.localPlayer.state))) break;
  if (i % 6 === 1) await page.keyboard.press('Space');
  await page.waitForTimeout(250);
}
await page.waitForTimeout(5000);
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
await page.evaluate(() => {
  const c = window.__cocoro;
  const B = (window.__b = { fn: {}, frames: 0, gpu: [], raf: [], pending: [] });
  const wrap = (o, n, label) => {
    const f = o?.[n];
    if (typeof f !== 'function') return;
    B.fn[label] = 0;
    o[n] = function (...a) { const t = performance.now(); try { return f.apply(this, a); } finally { B.fn[label] += performance.now() - t; } };
  };
  wrap(c.scene, 'updateMatrixWorld', 'matrices (dentro de dibujo)');
  wrap(c.localPlayer, 'update', 'jugador');
  wrap(c.net, 'updateInterpolation', 'soldados');
  wrap(c.vehicleView, 'update', 'vehículos');
  wrap(c.world, 'update', 'mundo');
  wrap(c.world, 'updateRenderBudget', 'recortes');
  wrap(c.explosivesFx, 'update', 'explosivos');
  wrap(c.gunFx, 'update', 'disparos');
  wrap(c.net, 'syncSnapshotPlayers', 'instantáneas');
  wrap(c.localPlayer, 'renderViewmodel', 'arma');
  if (window.__touch) wrap(window.__touch, 'update', 'táctil');
  const gl = c.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const r = c.upscaler.render;
  B.fn.dibujo = 0;
  B.calls = 0; B.tris = 0;
  c.upscaler.render = function (s, cam, after) {
    B.frames++;
    while (B.pending.length && gl.getQueryParameter(B.pending[0], gl.QUERY_RESULT_AVAILABLE)) { const q = B.pending.shift(); B.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); }
    const q = ext && B.pending.length < 6 ? gl.createQuery() : null;
    if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    const t = performance.now();
    try { return r.call(this, s, cam, (...a) => { B.calls = c.renderer.info.render.calls; B.tris = c.renderer.info.render.triangles; return after?.(...a); }); } finally {
      B.fn.dibujo += performance.now() - t;
      if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); B.pending.push(q); }
    }
  };
  let last = 0;
  const loop = (t) => { if (last) B.raf.push(t - last); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  B.reset = () => { for (const k in B.fn) B.fn[k] = 0; B.frames = 0; B.gpu = []; B.raf = []; };
});
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
async function measure(name, ms = 5000) {
  await page.waitForTimeout(700);
  await page.evaluate(() => window.__b.reset());
  await page.waitForTimeout(ms);
  const r = await page.evaluate(() => { const b = window.__b; return { fn: { ...b.fn }, frames: b.frames, gpu: b.gpu, calls: b.calls, tris: b.tris, scene: `${window.__cocoro.upscaler.target.width}x${window.__cocoro.upscaler.target.height}`, gov: window.__cocoro.governor?.level ?? null }; });
  const row = {
    name, fps: +((1000 * r.frames) / ms).toFixed(1), gpuMs: r.gpu.length ? +med(r.gpu).toFixed(2) : null, llamadas: r.calls, kTri: Math.round(r.tris / 1000), escena: r.scene, gobernador: r.gov,
    cpuMs: Object.fromEntries(Object.entries(r.fn).map(([k, v]) => [k, +(v / Math.max(1, r.frames)).toFixed(2)]).sort((a, b) => b[1] - a[1]))
  };
  console.log(JSON.stringify(row));
  return row;
}
const rows = [await measure('todo')];
// Grupos de la escena: se ocultan de uno en uno
const groups = await page.evaluate(() => {
  const { world: w, net, vehicleView, scene } = window.__cocoro;
  const G = (window.__groups = {
    pasto: [w.groundCover.group], vegetación: [w.foliageGroup], terreno: [w.terrainGroup], estructuras: [w.structuresGroup], botín: [w.lootGroup], fauna: [w.wildlifeGroup],
    soldados: [...net.remotePlayers.values()].map((e) => e.avatar.root), vehículos: [vehicleView.group],
    'cielo y otros': scene.children.filter((o) => ![w.groundCover.group, w.foliageGroup, w.terrainGroup, w.structuresGroup, w.lootGroup, w.wildlifeGroup, vehicleView.group].includes(o) && !o.isLight && ![...net.remotePlayers.values()].some((e) => e.avatar.root === o))
  });
  return Object.keys(G);
});
for (const g of groups) {
  await page.evaluate((k) => {
    for (const o of window.__groups[k]) {
      if (!o) continue;
      o.__vis = Object.getOwnPropertyDescriptor(o, 'visible')?.value ?? true;
      Object.defineProperty(o, 'visible', { configurable: true, get: () => false, set(v) { o.__vis = v; } });
    }
  }, g);
  rows.push(await measure(`sin ${g}`, 3500));
  await page.evaluate((k) => { for (const o of window.__groups[k]) if (o) Object.defineProperty(o, 'visible', { configurable: true, writable: true, enumerable: true, value: o.__vis }); }, g);
}
rows.push(await measure('todo (otra vez)'));
fs.writeFileSync(out, JSON.stringify(rows, null, 1));
const base = rows[0];
for (const r of rows.slice(1)) console.log(`${r.name}: ${base.llamadas - r.llamadas} llamadas, ${base.kTri - r.kTri}k tri, CPU dibujo ${(base.cpuMs.dibujo - r.cpuMs.dibujo).toFixed(1)} ms, GPU ${(base.gpuMs - r.gpuMs).toFixed(1)} ms`);
await browser.close();
process.exit(0);
