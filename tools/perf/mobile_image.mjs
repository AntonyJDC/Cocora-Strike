/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/mobile_image.mjs
// Cómo se ve y cuánto cuesta la imagen del teléfono: la misma vista (práctica, pasto, árboles y un muñeco) con cada opción de
// resolución y antialiasing, en un teléfono (844×390 a DPR 3) y una tableta (1280×800 a DPR 2) emulados. Guarda la captura a la
// resolución física de la pantalla y la mediana de GPU de cada pase (EXT_disjoint_timer_query_webgl2).
// Uso: PORT=3271 node tools/perf/mobile_image.mjs <carpeta> [etiqueta]   MOBILE_IMAGE_ROOT=<otra copia> para el «antes»
//   MOBILE_IMAGE_OPTIONS=0: solo la configuración del preset. La GPU es la del equipo: valen las proporciones, no los ms.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'mobile_image';
const label = process.argv[3] || '';
const PORT = Number(process.env.PORT || 3271);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.MOBILE_IMAGE_ROOT || path.join(HERE, '..', '..'));
fs.mkdirSync(out, { recursive: true });
const ok = () => fetch(`http://localhost:${PORT}/health`).then((r) => r.ok, () => false);
const server = spawn(process.execPath, ['--import', `file:///${path.join(HERE, 'seed_random.mjs').replace(/\\/g, '/')}`, 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, PORT: String(PORT), GAME_PERF_SEED: '20261211' }, stdio: ['ignore', 'ignore', 'inherit']
});
process.on('exit', () => server.kill());
for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 250));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio'] });
const rows = [];
for (const [w, h, dpr] of [[844, 390, 3], [1280, 800, 2]]) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('excepción', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('consola', m.text().slice(0, 300)); });
  await page.goto(`http://localhost:${PORT}/?debug&resfija`, { waitUntil: 'domcontentloaded', timeout: 300000 });
  await page.waitForFunction(() => window.__boot?.marks?.cargaLista && window.__cocoro?.net?.selfId, null, { timeout: 400000, polling: 500 });
  await page.evaluate(() => window.__cocoro.net.startGame({ practice: true }));
  await page.waitForFunction(() => window.__cocoro.localPlayer.active, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.keyboard.press('Space');
  for (let i = 0; i < 240; i++) {
    if (['ground', 'swimming'].includes(await page.evaluate(() => window.__cocoro.localPlayer.state))) break;
    if (i % 6 === 1) await page.keyboard.press('Space');
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(4000);
  // Siempre el mismo sitio del mapa, a la altura de los ojos y con el HUD fuera
  await page.evaluate(() => {
    const { localPlayer: lp, camera: cam, world: wo, renderer: r, upscaler: up, net } = window.__cocoro;
    const m = wo.mapData;
    const T = m.christmasTree;
    const x = T.x + 92;
    const z = T.z + 46;
    const y = m.getTerrainHeightAt(x, z);
    const at = { x, y: y + 1.7, z };
    const e = [...net.remotePlayers.values()].find((q) => q.alive && q.avatar?.root);
    const u = lp.update;
    lp.update = function (...a) {
      const v = u.apply(this, a);
      cam.position.set(at.x, at.y, at.z);
      cam.lookAt(T.x + 20, at.y + 3, T.z);
      cam.updateMatrixWorld();
      return v;
    };
    const wu = wo.update;
    wo.update = function (dt, _t, p, s) { return wu.call(this, dt, 100, p, s, at); };
    const wr = wo.updateRenderBudget;
    wo.updateRenderBudget = function (_v, c, dt) { return wr.call(this, at, c, dt); };
    if (e) {
      const ni = net.updateInterpolation;
      net.updateInterpolation = function (...a) {
        ni.apply(this, a);
        const dx = T.x + 20 - x;
        const dz = T.z - z;
        const k = 7 / Math.hypot(dx, dz);
        e.avatar.root.position.set(x + dx * k + 1.2, m.getTerrainHeightAt(x + dx * k + 1.2, z + dz * k), z + dz * k);
        e.avatar.root.visible = true;
      };
    }
    lp.renderViewmodel = () => {};
    for (const el of document.body.children) if (el.id !== 'game-container') el.style.visibility = 'hidden';
    // Tiempos de GPU: escena y reescalado
    const gl = r.getContext();
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const G = (window.__g = { sums: {}, pending: [], ext: Boolean(ext) });
    if (!ext) return;
    const start = (k) => { const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); G.pending.push([k, q]); };
    const stop = () => gl.endQuery(ext.TIME_ELAPSED_EXT);
    const render = up.render;
    up.render = function (s, c, after) {
      for (let i = G.pending.length - 1; i >= 0; i--) {
        const [k, q] = G.pending[i];
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
        (G.sums[k] ??= []).push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
        G.pending.splice(i, 1);
      }
      start('escena');
      const v = render.call(this, s, c, (...a) => { stop(); start('reescalado'); return after?.(...a); });
      stop();
      return v;
    };
  });
  // [nombre, escala interna (null: la del preset), MSAA (null: el del preset), pixelRatio (null: el del preset)]
  const opts = process.env.MOBILE_IMAGE_OPTIONS === '0' ? [['preset', null, null, null]] : [
    ['preset', null, null, null], ['msaa0', null, 0, null], ['msaa4', null, 4, null], ['escala75', 0.75, null, null], ['escala50', 0.5, null, null], ['escala50_msaa0', 0.5, 0, null], ['lienzo1', null, null, 1]
  ];
  const base = await page.evaluate(() => ({ scale: window.__cocoro.upscaler.scale, samples: window.__cocoro.upscaler.target.samples, pr: window.__cocoro.renderer.getPixelRatio() }));
  for (const [name, scale, samples, pr] of opts) {
    await page.evaluate(([s, n, p]) => {
      const c = window.__cocoro;
      c.renderer.setPixelRatio(p);
      c.upscaler.setScale(s);
      c.upscaler.setSamples(n);
    }, [scale === null ? base.scale : scale * (base.scale >= 0.99 ? 1 : base.scale), samples ?? base.samples, pr ?? base.pr]);
    await page.waitForTimeout(3000);
    await page.evaluate(() => { window.__g.sums = {}; });
    await page.waitForTimeout(4000);
    const g = await page.evaluate(() => ({
      gpu: Object.fromEntries(Object.entries(window.__g.sums).map(([k, a]) => [k, +a.sort((x, y) => x - y)[a.length >> 1].toFixed(2)])),
      escena: `${window.__cocoro.upscaler.target.width}x${window.__cocoro.upscaler.target.height}`,
      lienzo: `${window.__cocoro.renderer.domElement.width}x${window.__cocoro.renderer.domElement.height}`,
      msaa: window.__cocoro.upscaler.target.samples
    }));
    const row = { label, ventana: `${w}x${h}`, opcion: name, ...g };
    rows.push(row);
    console.log(JSON.stringify(row));
    await page.screenshot({ path: path.join(out, `${label}${w}x${h}_${name}.png`) });
  }
  await ctx.close();
}
fs.writeFileSync(path.join(out, `${label}datos.json`), JSON.stringify(rows, null, 1));
await browser.close();
process.exit(0);
