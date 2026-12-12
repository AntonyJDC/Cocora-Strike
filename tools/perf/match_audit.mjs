/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/match_audit.mjs
// Dos partidas completas seguidas con bots, guionizadas, para cazar errores y fugas: sala → avión → salto → suelo →
// botín (andar con recogida automática y E) → pelea con los bots (apuntar al más cercano y disparar) → muerte (abandonar)
// → repetición y espectador → volver a la sala → segunda partida → sala. Recoge los errores y avisos de la consola, las
// excepciones de la página, los rechazos sin capturar y las respuestas HTTP fallidas; y en cada vuelta a la sala, la
// memoria (montón de JS tras recolectar, geometrías, texturas y programas de three) para ver si crece entre partidas.
// Uso: PORT=3220 node tools/perf/match_audit.mjs <salida.json>   (MATCH_AUDIT_MOBILE=1: con emulación de teléfono)
//   MATCH_AUDIT_MATCHES=<n> partidas (3 por defecto). MATCH_AUDIT_REMOTE_HOST=1: el anfitrión es otro cliente (un socket
//   desde Node que entra primero, empieza y termina las partidas): la página es un segundo PC que solo se une (cliente).
// En cada sala: oyentes de window/document y temporizadores vivos (envolviendo add/removeEventListener y setInterval).
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const out = process.argv[2] || 'match_audit.json';
const PORT = Number(process.env.PORT || 3220);
const MOBILE = process.env.MATCH_AUDIT_MOBILE === '1';
const BOTS = Number(process.env.MATCH_AUDIT_BOTS || 6);
const MATCHES = Number(process.env.MATCH_AUDIT_MATCHES || 3);
const REMOTE_HOST = process.env.MATCH_AUDIT_REMOTE_HOST === '1';

const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
const serverLog = [];
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d) => { for (const l of String(d).split('\n')) if (/error|warn|exception|unhandled/i.test(l)) serverLog.push(l.slice(0, 300)); };
  server.stdout.on('data', keep);
  server.stderr.on('data', keep);
  for (let i = 0; i < 200 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({
  channel: 'chrome', headless: !process.env.GAME_PERF_HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const ctx = await browser.newContext(MOBILE
  ? { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' }
  : { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const log = [];
let phase = 'carga';
const note = (kind, text) => { log.push({ phase, kind, text: String(text).slice(0, 400) }); };
page.on('pageerror', (e) => note('excepción', `${e.message}\n${(e.stack || '').split('\n').slice(1, 4).join(' | ')}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') note(m.type(), m.text()); });
ctx.on('response', (r) => { if (r.status() >= 400) note('http', `${r.status()} ${decodeURIComponent(new URL(r.url()).pathname)}`); });
await page.addInitScript(() => {
  window.addEventListener('unhandledrejection', (e) => console.error('[auditoría] rechazo sin capturar:', e.reason?.stack || e.reason));
  // Oyentes vivos de window y document, e intervalos vivos (para ver si crecen de una partida a otra)
  const live = (window.__live = { listeners: 0, intervals: 0 });
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    const rem = target.removeEventListener.bind(target);
    const seen = new Set();
    const key = (t, fn, o) => `${t}|${typeof o === 'boolean' ? o : Boolean(o?.capture)}`;
    const ids = new WeakMap();
    let n = 0;
    const id = (fn) => { if (!ids.has(fn)) ids.set(fn, ++n); return ids.get(fn); };
    target.addEventListener = (t, fn, o) => { if (fn) { const k = `${key(t, fn, o)}|${id(fn)}`; if (!seen.has(k)) { seen.add(k); live.listeners++; } } return add(t, fn, o); };
    target.removeEventListener = (t, fn, o) => { if (fn) { const k = `${key(t, fn, o)}|${id(fn)}`; if (seen.delete(k)) live.listeners--; } return rem(t, fn, o); };
  }
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  const active = new Set();
  window.setInterval = (...a) => { const h = si(...a); active.add(h); live.intervals = active.size; return h; };
  window.clearInterval = (h) => { active.delete(h); live.intervals = active.size; return ci(h); };
});
const cdp = await ctx.newCDPSession(page);
const wait = (ms) => page.waitForTimeout(ms);
const state = () => page.evaluate(() => window.__cocoro?.localPlayer?.state);

async function memory(where) {
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  await wait(500);
  const m = await page.evaluate(() => {
    const r = window.__cocoro.renderer;
    return {
      heapMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), geometries: r.info.memory.geometries, textures: r.info.memory.textures,
      programs: r.info.programs?.length ?? null, sceneChildren: window.__cocoro.scene.children.length,
      remotes: window.__cocoro.net.remotePlayers.size, listeners: window.__live.listeners, intervals: window.__live.intervals
    };
  });
  const row = { where, ...m };
  console.log(`  memoria ${where}: ${JSON.stringify(row)}`);
  return row;
}

// Anfitrión remoto: un cliente Socket.IO desde Node (el bundle ESM del navegador; Node tiene WebSocket) entra primero
let host = null;
if (REMOTE_HOST) {
  const src = fs.readFileSync(new URL('../../node_modules/socket.io/client-dist/socket.io.esm.min.js', import.meta.url));
  const { io } = await import(`data:text/javascript;base64,${src.toString('base64')}`);
  host = io(`http://localhost:${PORT}`, { transports: ['websocket'] });
  await new Promise((r) => host.on('connect', r));
  host.emit('join_lobby', { name: 'Anfitrión' });
  await new Promise((r) => setTimeout(r, 1000));
}
const startMatch = (n) => (host ? host.emit('start_game', { autoFillBots: false, botCount: n }) : page.evaluate((b) => window.__cocoro.net.startGame({ autoFillBots: false, botCount: b }), n));
const resetLobby = () => (host ? host.emit('reset_lobby') : page.evaluate(() => window.__cocoro.net.resetLobby()));
await page.goto(`http://localhost:${PORT}/?debug`, { waitUntil: 'domcontentloaded', timeout: 600000 });
await page.fill('#nickname-input', 'Auditor').catch(() => {});
if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.evaluate(() => document.getElementById('btn-join-lobby')?.click());
await page.waitForFunction(() => window.__boot?.marks?.cargaLista && window.__cocoro?.net?.selfId, null, { timeout: 600000, polling: 1000 });
await page.waitForFunction(() => window.__boot?.marks?.avatares, null, { timeout: 300000, polling: 1000 }).catch(() => {});
const mem = [await memory('sala inicial')];
const steps = [];

for (let match = 1; match <= MATCHES; match++) {
  phase = `partida ${match}: inicio`;
  let started = false;
  for (let i = 0; i < 15 && !started; i++) {
    await startMatch(BOTS);
    started = await page.waitForFunction(() => { const s = window.__cocoro?.localPlayer?.state; return s && s !== 'lobby'; }, null, { timeout: 5000 }).then(() => true, () => false);
  }
  steps.push({ match, started });
  phase = `partida ${match}: avión y caída`;
  for (let i = 0; i < 400; i++) {
    const st = await state();
    if (st === 'ground' || st === 'dead') break;
    if (i % 4 === 1) await page.keyboard.press('KeyF').catch(() => {});
    if (i % 4 === 3) await page.keyboard.press('Space').catch(() => {});
    await wait(500);
  }
  steps.push({ match, landed: await state() });
  phase = `partida ${match}: botín`;
  await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.keys.KeyW = true; });
  for (let i = 0; i < 10; i++) { await page.keyboard.press('KeyE').catch(() => {}); await wait(500); }
  await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.keys.KeyW = false; });
  const inv = await page.evaluate(() => {
    const lp = window.__cocoro.localPlayer;
    return Object.entries(lp.weapons || {}).filter(([, w]) => w?.unlocked).map(([id]) => id);
  }).catch(() => null);
  steps.push({ match, inventory: inv });
  // Fluidez en el suelo: fotogramas en 6 s
  const fps = await page.evaluate(async () => {
    const d = [];
    let last = performance.now();
    const end = last + 6000;
    await new Promise((resolve) => {
      const f = (t) => { d.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else resolve(); };
      requestAnimationFrame(f);
    });
    d.sort((a, b) => a - b);
    return { fps: +(1000 * d.length / 6000).toFixed(1), p50: +d[Math.floor(d.length * 0.5)].toFixed(1), p95: +d[Math.floor(d.length * 0.95)].toFixed(1), max: +d[d.length - 1].toFixed(1) };
  });
  steps.push({ match, suelo: fps });
  console.log(`  partida ${match} en el suelo: ${JSON.stringify(fps)}`);
  phase = `partida ${match}: pelea`;
  // Apuntar al bot vivo más cercano y disparar con lo que haya (y cambiar de arma por las ranuras)
  for (let round = 0; round < 6; round++) {
    await page.evaluate(() => {
      const { localPlayer: lp, net } = window.__cocoro;
      let best = null; let bd = Infinity;
      for (const e of net.remotePlayers.values()) {
        if (!e.alive || !e.avatar?.root) continue;
        const p = e.avatar.root.position;
        const d = Math.hypot(p.x - lp.x, p.z - lp.z);
        if (d < bd) { bd = d; best = p; }
      }
      if (best) {
        lp.yaw = Math.atan2(best.x - lp.x, best.z - lp.z);
        lp.pitch = Math.atan2(best.y + 1.2 - (lp.y + 1.6), Math.max(1, bd));
      }
      for (const w of ['assault_rifle', 'smg', 'shotgun', 'pistol', 'fists']) if (lp.trySwitchWeapon?.(w) !== false) break;
      lp.mouseDownLeft = true;
      lp.pendingShotPress = true;
    });
    await wait(1200);
    await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.mouseDownLeft = false; lp.tryReload?.(); });
    await wait(600);
  }
  // Granada y curación (si las hay)
  await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.selectOrCycleThrowable?.(); });
  await wait(800);
  await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.startGrenadeCook?.('key'); });
  await wait(400);
  await page.evaluate(() => { const lp = window.__cocoro.localPlayer; lp.releaseGrenade?.('key'); lp.tryRequestHeal?.('bandage'); });
  await wait(3000);
  mem.push(await memory(`partida ${match} en el suelo`));
  phase = `partida ${match}: muerte y repetición`;
  if ((await state()) !== 'dead') await page.evaluate(() => window.__cocoro.net.forfeit());
  await page.waitForFunction(() => window.__cocoro.localPlayer.state === 'dead' || !window.__cocoro.localPlayer.alive, null, { timeout: 15000 }).catch(() => {});
  await wait(9000); // repetición (killcam) y cámara del que te eliminó
  phase = `partida ${match}: espectador`;
  await page.evaluate(() => window.__cocoro.localPlayer.spectateNext?.());
  await wait(4000);
  steps.push({ match, dead: await state(), killcam: await page.evaluate(() => window.__cocoro.killcam?.active ?? null) });
  phase = `partida ${match}: vuelta a la sala`;
  await resetLobby();
  await page.waitForFunction(() => window.__cocoro.localPlayer.state === 'lobby', null, { timeout: 30000 }).catch(() => {});
  await wait(8000); // el mapa siguiente se arma en la sala
  mem.push(await memory(`sala tras la partida ${match}`));
}

host?.close();
const res = { mobile: MOBILE, bots: BOTS, remoteHost: REMOTE_HOST, steps, mem, log, serverLog };
fs.writeFileSync(out, JSON.stringify(res, null, 1));
const byKind = {};
for (const l of log) byKind[l.kind] = (byKind[l.kind] || 0) + 1;
console.log(JSON.stringify({ steps, byKind, serverLog: serverLog.length }));
await browser.close();
server?.kill();
