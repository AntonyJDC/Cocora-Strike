/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/lobby_perf.mjs
// Fluidez de la sala: tiempo hasta poder usarla, tareas largas y retraso de un toque en los primeros 40 s (retratos,
// precarga de los packs, avatares de muestra, escaparate) y lo que tarda en verse cada panel al abrirlo y al cerrarlo
// (equipamiento, sala, modo, equipos, armería, ajustes, gestos). Con LOBBY_PERF_MOBILE=1: teléfono emulado (Pixel 7 apaisado) y la
// CPU frenada ×4 (LOBBY_PERF_CPU).
// Uso: PORT=3220 node tools/perf/lobby_perf.mjs <salida.json> [etiqueta]   (LOBBY_PERF_ROOT=<otra copia> para comparar)
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const out = process.argv[2] || 'lobby_perf.json';
const label = process.argv[3] || '';
const PORT = Number(process.env.PORT || 3220);
const MOBILE = process.env.LOBBY_PERF_MOBILE === '1';
const CPU = Number(process.env.LOBBY_PERF_CPU || (MOBILE ? 4 : 1));

const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  server = spawn(process.execPath, ['server/index.js'], { env, stdio: 'ignore', cwd: process.env.LOBBY_PERF_ROOT || undefined });
  for (let i = 0; i < 200 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}
const pct = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s[s.length - 1].toFixed(1) };
};

const browser = await chromium.launch({
  channel: 'chrome', headless: !process.env.GAME_PERF_HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const ctx = await browser.newContext(MOBILE
  ? { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' }
  : { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`ERROR ${m.text().slice(0, 200)}`); });
await page.addInitScript(() => {
  const lt = (window.__lt = []);
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  } catch { /* sin longtask */ }
  // Dibujos de cada lienzo (para saber si el escaparate sigue dibujando con un panel encima)
  for (const P of [WebGL2RenderingContext.prototype, WebGLRenderingContext.prototype]) {
    for (const fn of ['drawElements', 'drawArrays']) {
      const o = P[fn];
      P[fn] = function (...a) { this.canvas.__draws = (this.canvas.__draws || 0) + 1; return o.apply(this, a); };
    }
  }
  // Sonda de respuesta: un temporizador cada 50 ms; su retraso es lo que esperaría un toque en ese momento
  const lag = (window.__lag = []);
  let next = performance.now() + 50;
  setInterval(() => {
    const now = performance.now();
    lag.push([now, Math.max(0, now - next)]);
    next = now + 50;
  }, 50);
});
const cdp = await ctx.newCDPSession(page);
if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

const t0 = Date.now();
await page.goto(`http://localhost:${PORT}/?debug`, { waitUntil: 'domcontentloaded', timeout: 600000 });
await page.fill('#nickname-input', 'Sala').catch(() => {});
if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.evaluate(() => document.getElementById('btn-join-lobby')?.click());
await page.waitForFunction(() => { const b = document.getElementById('btn-start-practice'); return b && !b.disabled && window.__boot?.marks?.cargaLista; }, null, { timeout: 900000, polling: 200 });
const readyMs = Date.now() - t0;
const readyAt = await page.evaluate(() => performance.now());
// 40 s de sala sin tocar nada: lo que hace sola (retratos, packs, avatares de muestra)
await page.waitForTimeout(40000);
const idle = await page.evaluate((a) => {
  const lt = window.__lt.filter(([s]) => s >= a);
  const lag = window.__lag.filter(([s]) => s >= a).map(([, l]) => l);
  return { lt, lag, avatares: window.__boot?.marks?.avatares ?? null, packs: window.__boot?.marks?.packs ?? null };
}, readyAt);
const tbt = idle.lt.reduce((s, [, d]) => s + Math.max(0, d - 50), 0);

// Paneles: clic y dos fotogramas (lo que tarda en pintarse); se abre y cierra 3 veces cada uno
async function timed(fn) {
  return page.evaluate(async (src) => {
    const f = new Function(`return (${src})`)();
    const a = performance.now();
    f();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - a;
  }, fn.toString());
}
const panels = {
  equipamiento: { open: () => (document.getElementById('lb-open-loadout') ?? document.getElementById('lb-card-loadout'))?.click(), close: () => document.querySelector('#lb-drawer-loadout .lb-drawer-close')?.click() ?? document.getElementById('lb-drawer-loadout')?.click() },
  sala: { open: () => document.getElementById('lb-room-chip')?.click(), close: () => document.querySelector('#lb-drawer-room .lb-drawer-close')?.click() ?? document.getElementById('lb-drawer-room')?.click() },
  modo: { open: () => document.getElementById('lb-mode-card')?.click(), close: () => document.querySelector('#lb-drawer-mode .lb-drawer-close')?.click() ?? document.getElementById('lb-drawer-mode')?.click() },
  equipos: { open: () => document.querySelector('.lb-mode[data-mode="teams"]')?.click(), close: () => document.querySelector('#lb-drawer-teams .lb-drawer-close')?.click() ?? document.getElementById('lb-drawer-teams')?.click() },
  armeria: { open: () => document.getElementById('btn-armory')?.click(), close: () => document.querySelector('.armory-close')?.click() },
  ajustes: { open: () => document.getElementById('btn-settings')?.click(), close: () => document.querySelector('[data-act="close"]')?.click() },
  gestos: { open: () => document.getElementById('lb-open-emotes')?.click(), close: () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' })) }
};
const panelRes = {};
for (const [name, p] of Object.entries(panels)) {
  const opens = [];
  const closes = [];
  for (let i = 0; i < 3; i++) {
    opens.push(+(await timed(p.open)).toFixed(1));
    await page.waitForTimeout(700);
    closes.push(+(await timed(p.close)).toFixed(1));
    await page.waitForTimeout(500);
  }
  panelRes[name] = { abrir: opens, cerrar: closes };
  console.log(`  ${name}: abrir ${opens.join(' / ')} ms · cerrar ${closes.join(' / ')} ms`);
}
// Escaparate: ¿se dibuja con un panel a pantalla completa encima? (llamadas de su lienzo en 2 s)
const showcase = await page.evaluate(async () => {
  const cv = document.querySelector('.lb-showcase-canvas');
  const count = async () => {
    const n0 = cv?.__draws ?? 0;
    await new Promise((r) => setTimeout(r, 2000));
    return (cv?.__draws ?? 0) - n0;
  };
  const free = await count();
  document.getElementById('btn-armory')?.click();
  await new Promise((r) => setTimeout(r, 300));
  const covered = await count();
  document.querySelector('.armory-close')?.click();
  return { dibujosEn2s: free, conArmeriaEncima: covered };
});
const res = {
  label, mobile: MOBILE, cpu: CPU, readyMs,
  sala40s: { tareasLargas: idle.lt.length, tbtMs: Math.round(tbt), maxTareaMs: Math.round(Math.max(0, ...idle.lt.map(([, d]) => d))), retrasoToque: pct(idle.lag), avataresMs: idle.avatares, packsMs: idle.packs },
  paneles: panelRes, showcase, errors
};
console.log(JSON.stringify({ readyMs, sala40s: res.sala40s, showcase }));
fs.writeFileSync(out, JSON.stringify(res, null, 1));
await browser.close();
server?.kill();
