/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/frame_audit.mjs
// En qué se va cada fotograma y qué tirones dan las transiciones, en una sola ejecución de Chrome:
//   1. CPU por función (media por fotograma) en la sala y en el suelo, sin nada pasando;
//   2. tirones: el fotograma más largo al empezar la partida, al saltar, al aterrizar y con el primer dron, el primer
//      vehículo cercano y la primera explosión (los tres últimos se provocan en el cliente);
//   3. GPU por pase (EXT_disjoint_timer_query_webgl2): escena, brillo, resto del postproceso y arma, en cada tamaño de
//      ventana pedido.
// Uso: PORT=3270 node tools/perf/frame_audit.mjs <salida.json> [calidad=media]
//   FRAME_AUDIT_ROOT=<otra copia del repo> para el «antes»; FRAME_AUDIT_SIZES=1366x768,1920x1080,3840x2160
//   FRAME_AUDIT_MODE=cpu,transiciones,gpu (todo por defecto); con «perfil», además, qué funciones se llevan cada transición; GAME_PERF_SEED=<n> semilla del servidor
// Un solo Chrome a la vez en la máquina: usar el candado acordado antes de lanzarlo.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'frame_audit.json';
const QUALITY = process.argv[3] || 'media';
const PORT = Number(process.env.PORT || 3270);
const ROOT = path.resolve(process.env.FRAME_AUDIT_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const SIZES = (process.env.FRAME_AUDIT_SIZES || '1366x768,1920x1080,3840x2160').split(',').map((s) => s.split('x').map(Number));
const MODES = new Set((process.env.FRAME_AUDIT_MODE || 'cpu,transiciones,gpu').split(','));
const QUERY = process.env.FRAME_AUDIT_QUERY ? `&${process.env.FRAME_AUDIT_QUERY}` : '';

if (await fetch(`http://localhost:${PORT}/health`).then(() => true, () => false)) {
  console.error(`el puerto ${PORT} ya está ocupado`);
  process.exit(1);
}
const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
const seedFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'seed_random.mjs');
const server = spawn(process.execPath, ['--import', `file:///${seedFile.replace(/\\/g, '/')}`, 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, PORT: String(PORT), GAME_PERF_SEED: process.env.GAME_PERF_SEED || '20261211' }, stdio: ['ignore', 'ignore', 'inherit']
});
process.on('exit', () => server.kill()); // también si algo falla: un servidor huérfano falsearía la ejecución siguiente
for (let i = 0; i < 400 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const ctx = await browser.newContext({ viewport: { width: SIZES[0][0], height: SIZES[0][1] }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`excepción: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
await page.addInitScript(() => {
  const A = (window.__audit = { frames: [], long: [], fn: new Map(), drawn: 0 });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) A.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  let last = 0;
  const loop = (t) => { if (last) A.frames.push([t, t - last]); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  // Envuelve obj[name] y suma su tiempo
  A.wrap = (obj, name, label = name) => {
    const f = obj?.[name];
    if (typeof f !== 'function' || f.__aud) return;
    const st = { ms: 0, n: 0 };
    A.fn.set(label, st);
    obj[name] = function (...a) {
      const t0 = performance.now();
      try { return f.apply(this, a); } finally { st.ms += performance.now() - t0; st.n++; }
    };
    obj[name].__aud = true;
  };
  A.install = () => {
    const c = window.__cocoro;
    A.wrap(c.world, 'update', 'world.update');
    A.wrap(c.world, 'updateRenderBudget', 'world.updateRenderBudget');
    A.wrap(c.localPlayer, 'update', 'localPlayer.update');
    A.wrap(c.localPlayer, 'renderViewmodel', 'arma (dibujo)');
    A.wrap(c.net, 'updateInterpolation', 'net.updateInterpolation');
    A.wrap(c.vehicleView, 'update', 'vehicleView.update');
    A.wrap(c.explosivesFx, 'update', 'explosivesFx.update');
    A.wrap(c.gunFx, 'update', 'gunFx.update');
    A.wrap(c.christmasMusic, 'update', 'christmasMusic.update');
    A.wrap(c.audio, 'updateListener', 'audio.updateListener');
    A.wrap(c.scene, 'updateMatrixWorld', 'scene.updateMatrixWorld');
    A.wrap(c.upscaler, 'render', 'dibujo (escena y pases)');
    const q = c.scene.children.find((o) => o.name === 'quarksExplosions');
    if (q) A.wrap(q, 'update', 'quarks batch.update');
  };
});

const wait = (ms) => page.waitForTimeout(ms);
const cdp = await ctx.newCDPSession(page);
const PROFILE = MODES.has('perfil');
if (PROFILE) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 400 });
}
const profileStart = () => (PROFILE ? cdp.send('Profiler.start') : null);
/** Las funciones del juego con más tiempo (contando lo que llaman) desde profileStart: [nombre, ms] */
async function profileStop(top = 22) {
  if (!PROFILE) return undefined;
  const { profile } = await cdp.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) || 0) + (profile.timeDeltas[i + 1] ?? 0) / 1000));
  const total = new Map();
  const key = (n) => `${n.callFrame.functionName || '(anónima)'} ${n.callFrame.url.split('/').slice(-1)[0]}:${n.callFrame.lineNumber + 1}`;
  // Cada muestra suma a todas las funciones de su pila, una vez por función (recursión)
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  for (const [id, ms] of self) {
    const seen = new Set();
    for (let k = id; k !== undefined; k = parent.get(k)) {
      const n = byId.get(k);
      const name = key(n);
      if (!n.callFrame.url || seen.has(name)) continue;
      seen.add(name);
      total.set(name, (total.get(name) || 0) + ms);
    }
  }
  return [...total].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, ms]) => [k, Math.round(ms)]);
}
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return +(s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0).toFixed(1); };
const now = () => page.evaluate(() => performance.now());
/** Fotogramas y tareas largas desde `from` hasta ahora. */
async function since(from, label) {
  const r = await page.evaluate((t) => ({ f: window.__audit.frames.filter(([x]) => x > t).map(([, d]) => d), l: window.__audit.long.filter(([x, d]) => x + d > t).map(([x, d]) => [x - t, d]) }), from);
  const row = { label, n: r.f.length, p50: pct(r.f, 0.5), p95: pct(r.f, 0.95), max: pct(r.f, 1), over50: r.f.filter((d) => d > 50).length, tbt: Math.round(r.l.reduce((s, [, d]) => s + Math.max(0, d - 50), 0)), largas: r.l.filter(([, d]) => d > 60).map(([x, d]) => `${Math.round(x)}:${Math.round(d)}`).slice(0, 12) };
  console.log('  ', JSON.stringify(row));
  return row;
}
/** CPU por función durante `ms`. */
async function cpu(label, ms) {
  await page.evaluate(() => { for (const s of window.__audit.fn.values()) s.ms = s.n = 0; });
  await profileStart();
  const t = await now();
  await wait(ms);
  const perfil = await profileStop(40);
  const fns = await page.evaluate(() => [...window.__audit.fn].map(([k, s]) => [k, s.n, s.ms]));
  const row = { ...(await since(t, label)), perfil, fn: Object.fromEntries(fns.filter(([, n]) => n).sort((a, b) => b[2] - a[2]).map(([k, n, m]) => [k, { porFotograma: +(m / n).toFixed(3), msPorSegundo: +((m * 1000) / ms).toFixed(1) }])) };
  console.log('   ', Object.entries(row.fn).map(([k, v]) => `${k} ${v.porFotograma}`).join(' · '));
  return row;
}

const res = { quality: QUALITY, root: ROOT, transiciones: [], cpu: [], gpu: [] };
const tOpen = Date.now();
await page.goto(`http://localhost:${PORT}/?debug&calidad=${QUALITY}${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 600000 });
await page.waitForFunction(() => window.__boot?.marks?.cargaLista && window.__cocoro?.net?.selfId, null, { timeout: 600000, polling: 500 });
res.salaMs = Date.now() - tOpen;
await page.evaluate(() => window.__audit.install());
const memory = () => page.evaluate(() => { const r = window.__cocoro.renderer; return { heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576), texturas: r.info.memory.textures, geometrias: r.info.memory.geometries, programas: r.info.programs?.length }; });
if (MODES.has('cpu')) {
  await page.waitForFunction(() => window.__boot?.marks?.avatares, null, { timeout: 240000, polling: 1000 }).catch(() => {});
  res.memSala = await memory();
  res.cpu.push(await cpu('sala', 10000));
}
await profileStart();
let t = await now();
await page.evaluate(() => window.__cocoro.net.startGame({ autoFillBots: false, botCount: 6 }));
await page.waitForFunction(() => window.__cocoro.localPlayer.active, null, { timeout: 60000, polling: 50 });
res.msHastaPartida = Math.round((await now()) - t);
await wait(6000);
res.transiciones.push({ ...(await since(t, 'sala a partida (6 s)')), perfil: await profileStop(45) });
res.memPartida = await memory();
await profileStart();
t = await now();
await page.keyboard.press('Space');
await wait(4000);
res.transiciones.push({ ...(await since(t, 'salto del avión')), perfil: await profileStop() });
await profileStart();
for (let i = 0; i < 300; i++) {
  const st = await page.evaluate(() => ({ s: window.__cocoro.localPlayer.state, t: performance.now(), g: window.__cocoro.localPlayer.onGround }));
  if (st.s === 'ground' || st.s === 'swimming' || st.s === 'dead') { t = st.t; break; }
  if (i % 8 === 1) await page.keyboard.press('Space').catch(() => {});
  await wait(250);
}
await wait(4000);
res.transiciones.push({ ...(await since(t - 1000, 'aterrizaje')), perfil: await profileStop() });
if (MODES.has('transiciones')) {
  // Fuera de la pelea: se aparta la vista de los bots no hace falta; los tres se provocan delante de la cámara
  const trigger = async (label, fn, ms = 3000) => {
    fs.writeFileSync(out, JSON.stringify(res, null, 1)); // por si algo falla a mitad
    await profileStart();
    const t0 = await now();
    await page.evaluate(fn);
    await wait(ms);
    res.transiciones.push({ ...(await since(t0, label)), perfil: await profileStop() });
  };
  await trigger('primer dron', () => {
    const { world, localPlayer: p } = window.__cocoro;
    const d = { x: p.x - Math.sin(p.yaw) * 6, y: p.y + 4, z: p.z - Math.cos(p.yaw) * 6, yaw: 0, pitch: 0, hp: 40, maxHp: 40, owner: 'x' };
    world.syncDrones([{ ...d, id: 'drone_901', type: 'atlas' }, { ...d, id: 'drone_902', type: 'halcon', y: d.y + 8, aimYaw: 0, ammo: { missile: 2, gbu: 1, bt500: 1 }, fired: [], leaving: false }]);
  });
  await page.evaluate(() => window.__cocoro.world.syncDrones([]));
  await trigger('primeros vehículos', () => {
    const { vehicleView, localPlayer: p, net } = window.__cocoro;
    const types = ['tanque', 'camion_misiles', 'buggy_militar', 'helicopter', 'humvee', 'moto'];
    const base = { heading: 0, pitch: 0, roll: 0, vx: 0, vy: 0, vz: 0, speed: 0, steer: 0, hp: 900, occupants: '', flags: 9, rotor: 0, tyaw: 0, tpitch: 0, tammo: 0 };
    const t1 = net.serverClock.serverNow(performance.now()) || 0;
    vehicleView.applySnapshot(types.map((type, i) => ({ ...base, id: `veh_9${i}`, type, x: p.x - Math.sin(p.yaw) * 14 + (i - 2.5) * 5, y: p.y, z: p.z - Math.cos(p.yaw) * 14 })), t1);
  });
  await trigger('primera explosión', () => {
    const { explosivesFx, localPlayer: p } = window.__cocoro;
    explosivesFx.explode({ id: 'aud1', type: 'frag', kind: 'frag', x: p.x - Math.sin(p.yaw) * 9, y: p.y, z: p.z - Math.cos(p.yaw) * 9, r: 7 });
  });
  await trigger('segunda explosión', () => {
    const { explosivesFx, localPlayer: p } = window.__cocoro;
    explosivesFx.explode({ id: 'aud2', type: 'frag', kind: 'frag', x: p.x - Math.sin(p.yaw) * 9, y: p.y, z: p.z - Math.cos(p.yaw) * 9, r: 7 });
  });
}
if (MODES.has('cpu')) {
  await wait(6000);
  res.cpu.push(await cpu('en el suelo, sin explosiones', 10000));
}
if (MODES.has('gpu')) {
  await page.evaluate(() => {
    const { renderer: r, upscaler: up, localPlayer } = window.__cocoro;
    const gl = r.getContext();
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const G = (window.__gpuT = { ok: Boolean(ext), sums: {}, pending: [], on: false });
    if (!ext) return;
    let open = null;
    const start = (k) => { if (!G.on) return; if (open) gl.endQuery(ext.TIME_ELAPSED_EXT); const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); open = k; G.pending.push([k, q]); };
    const stop = () => { if (open) { gl.endQuery(ext.TIME_ELAPSED_EXT); open = null; } };
    G.poll = () => {
      for (let i = G.pending.length - 1; i >= 0; i--) {
        const [k, q] = G.pending[i];
        if (k === open || !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) { const s = (G.sums[k] ??= []); s.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); }
        gl.deleteQuery(q);
        G.pending.splice(i, 1);
      }
    };
    const render = up.render;
    up.render = function (s, c, after) {
      G.poll();
      start('escena');
      const v = render.call(this, s, c, (...a) => { stop(); start('reescalado o postproceso'); return after?.(...a); });
      stop();
      return v;
    };
    const vm = localPlayer.renderViewmodel;
    localPlayer.renderViewmodel = function (...a) { start('arma'); try { return vm.apply(this, a); } finally { stop(); } };
    const hook = () => {
      const fx = up.postFx;
      if (!fx || fx.__aud) return;
      fx.__aud = true;
      const b = fx.bloom;
      if (b) { const u = b.update; b.update = function (...a) { stop(); start('brillo'); try { return u.apply(this, a); } finally { stop(); start('reescalado o postproceso'); } }; }
    };
    hook();
  });
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await wait(4000);
    const t0 = await now();
    await page.evaluate(() => { window.__gpuT.sums = {}; window.__gpuT.on = true; });
    await wait(6000);
    const g = await page.evaluate(() => {
      const G = window.__gpuT; G.on = false;
      const r = window.__cocoro.renderer; const up = window.__cocoro.upscaler;
      return { ok: G.ok, sums: G.sums, canvas: `${r.domElement.width}x${r.domElement.height}`, escena: `${up.target.width}x${up.target.height}`, gob: window.__cocoro.governor?.level ?? null, post: Boolean(up.postFx) };
    });
    const row = { ventana: `${w}x${h}`, canvas: g.canvas, escena: g.escena, gobernador: g.gob, postproceso: g.post, gpuMs: Object.fromEntries(Object.entries(g.sums).map(([k, a]) => [k, { p50: +(a.sort((x, y) => x - y)[a.length >> 1]).toFixed(2), n: a.length }])) };
    console.log('  ', JSON.stringify(row));
    res.gpu.push({ ...row, fotogramas: await since(t0, `${w}x${h}`) });
  }
}
res.errors = errors.slice(0, 30);
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(JSON.stringify({ salaMs: res.salaMs, msHastaPartida: res.msHastaPartida, memSala: res.memSala, memPartida: res.memPartida, errores: errors.length }));
if (errors.length) console.log(errors.slice(0, 8).join('\n'));
await browser.close();
server.kill();
process.exit(0);
