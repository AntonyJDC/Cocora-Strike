/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/mobile_perf.mjs
// Rendimiento del juego como en un teléfono: Chrome por Playwright con emulación de móvil (Pixel 7 apaisado,
// 915×412 a DPR 2.625, táctil, agente de usuario de Android) y la CPU frenada ×4 por CDP. La GPU sigue siendo la de la
// máquina: lo que se emula es el lienzo (píxeles), la detección de móvil y la CPU.
// Uso: PORT=3220 node tools/perf/mobile_perf.mjs <salida.json> [etiqueta]
//   El servidor se arranca solo si PORT no responde (con GAME_PERF_SEED, Math.random fijo: mismo mapa).
//   MOBILE_PERF_CPU=<n>: freno de la CPU (4 por defecto; 1 = sin freno). MOBILE_PERF_QUERY: más parámetros de la URL.
//   MOBILE_PERF_DESKTOP=1: sin emulación de móvil (1366×768, DPR 1), para comprobar que el escritorio no cambia.
// Mide en la sala, el aterrizaje (del salto al suelo), una zona concurrida (los 28 muñecos de la práctica y el
// árbol de la plaza) y dentro del humo de una granada: FPS, fotograma p50/p95, llamadas de dibujo, tiempo de CPU,
// memoria (montón de JS, estimación de la memoria de GPU de texturas y búferes, procesos de Chrome) y tiempos de carga.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] || 'mobile_perf.json';
const label = process.argv[3] || 'sin-etiqueta';
const PORT = Number(process.env.PORT || 3220);
const CPU = Number(process.env.MOBILE_PERF_CPU || 4);
const DESKTOP = process.env.MOBILE_PERF_DESKTOP === '1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  const pre = process.env.GAME_PERF_SEED ? ['--import', new URL('./seed_random.mjs', import.meta.url).href] : [];
  server = spawn(process.execPath, [...pre, 'server/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 200 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}

/** p50/p95/máximo de una serie (null si está vacía). */
function pct(xs) {
  if (!xs?.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return { p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s[s.length - 1].toFixed(1) };
}

const browser = await chromium.launch({
  channel: 'chrome', headless: !process.env.GAME_PERF_HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const ctx = await browser.newContext(DESKTOP
  ? { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 }
  : { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: ANDROID_UA });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${decodeURIComponent(new URL(r.url()).pathname)}`); });
page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/favicon/.test(m.text())) errors.push(`${m.type().toUpperCase()} ${m.text().slice(0, 300)}`); });

await page.addInitScript(() => {
  const N = 1 << 17;
  const fr = (window.__fr = { ts: new Float64Array(N), cpu: new Float32Array(N), calls: new Float32Array(N), n: 0, curCpu: 0, curCalls: 0, long: [] });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    const a = performance.now();
    try { cb(t); } finally { fr.curCpu += performance.now() - a; }
  });
  // Memoria de GPU estimada: bytes de cada textura y búfer vivos (nivel 0 de las texturas ×4/3 por los mipmaps)
  const gpu = (window.__gpuMem = { tex: new Map(), buf: new Map(), texBytes: 0, bufBytes: 0 });
  const BPP = { 6408: 4, 6407: 3, 6409: 1, 6410: 2, 6406: 1, 32856: 4, 35907: 4, 34842: 8, 34836: 16, 33326: 4, 33328: 8, 33325: 2, 33327: 4, 33321: 1, 33323: 2, 6402: 4, 33190: 4, 36012: 4, 35056: 4, 33189: 2 };
  const wrapGl = (gl) => {
    if (!gl || gl.__memWrapped) return;
    gl.__memWrapped = true;
    const setTex = (bytes) => {
      const t = gl.getParameter(gl.TEXTURE_BINDING_2D) || gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP);
      if (!t) return;
      const prev = gpu.tex.get(t) || 0;
      if (bytes > prev) { gpu.texBytes += bytes - prev; gpu.tex.set(t, bytes); }
    };
    const ti = gl.texImage2D;
    gl.texImage2D = function (...a) {
      if (a[1] === 0) {
        let w; let h; let fmt = a[2];
        if (a.length >= 8) { w = a[3]; h = a[4]; } else { const src = a[5]; w = src?.width ?? src?.videoWidth ?? 0; h = src?.height ?? src?.videoHeight ?? 0; }
        setTex(Math.round(w * h * (BPP[fmt] || 4) * (a[0] === gl.TEXTURE_2D ? 4 / 3 : 6)));
      }
      return ti.apply(this, a);
    };
    if (gl.texStorage2D) {
      const ts = gl.texStorage2D;
      gl.texStorage2D = function (target, levels, fmt, w, h) {
        setTex(Math.round(w * h * (BPP[fmt] || 4) * (levels > 1 ? 4 / 3 : 1) * (target === gl.TEXTURE_2D ? 1 : 6)));
        return ts.apply(this, arguments);
      };
    }
    const dt = gl.deleteTexture;
    gl.deleteTexture = function (t) { gpu.texBytes -= gpu.tex.get(t) || 0; gpu.tex.delete(t); return dt.call(this, t); };
    const bd = gl.bufferData;
    gl.bufferData = function (target, data) {
      const b = gl.getParameter(target === gl.ELEMENT_ARRAY_BUFFER ? gl.ELEMENT_ARRAY_BUFFER_BINDING : gl.ARRAY_BUFFER_BINDING);
      const bytes = typeof data === 'number' ? data : (data?.byteLength || 0);
      if (b) { gpu.bufBytes += bytes - (gpu.buf.get(b) || 0); gpu.buf.set(b, bytes); }
      return bd.apply(this, arguments);
    };
    const db = gl.deleteBuffer;
    gl.deleteBuffer = function (b) { gpu.bufBytes -= gpu.buf.get(b) || 0; gpu.buf.delete(b); return db.call(this, b); };
  };
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const c = gc.call(this, type, ...rest);
    // Solo el lienzo principal del juego (el del contenedor) y los que se crean antes que él no se cuentan aparte
    if (c && (type === 'webgl2' || type === 'webgl') && !this.__perfCounted) {
      this.__perfCounted = true;
      queueMicrotask(() => { if (this.closest?.('#game-container')) wrapGl(c); });
    }
    return c;
  };
  let wrappedRender = false;
  const loop = (t) => {
    if (fr.n > 0) { fr.cpu[fr.n - 1] = fr.curCpu; fr.calls[fr.n - 1] = fr.curCalls; }
    fr.curCpu = 0; fr.curCalls = 0;
    if (fr.n < N) fr.ts[fr.n++] = t;
    const r = window.__cocoro?.renderer;
    if (r && !wrappedRender) {
      wrappedRender = true;
      wrapGl(r.getContext());
      const render = r.render;
      r.render = function (sc, cam) { const v = render.call(this, sc, cam); fr.curCalls += r.info.render.calls; return v; };
    }
    raf(loop);
  };
  raf(loop);
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) fr.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
  } catch { /* sin longtask */ }
});

const cdp = await ctx.newCDPSession(page);
if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
await cdp.send('Network.enable');
let bytes = 0;
cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength || 0; });

async function memory(where) {
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  const m = await page.evaluate(() => {
    const r = window.__cocoro?.renderer;
    const g = window.__gpuMem;
    return {
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      gpuTexMB: g ? +(g.texBytes / 1048576).toFixed(1) : null, gpuBufMB: g ? +(g.bufBytes / 1048576).toFixed(1) : null,
      geometries: r?.info.memory.geometries ?? null, textures: r?.info.memory.textures ?? null, programs: r?.info.programs?.length ?? null
    };
  });
  let procs = null;
  try {
    const bcdp = await browser.newBrowserCDPSession();
    const info = await bcdp.send('SystemInfo.getProcessInfo');
    const ids = info.processInfo.map((p) => p.id).filter((id) => id > 0);
    const types = new Map(info.processInfo.map((p) => [p.id, p.type]));
    const ps = await new Promise((res) => {
      const ch = spawn('powershell', ['-NoProfile', '-Command', `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64 | ConvertTo-Json -Compress`]);
      let o = ''; ch.stdout.on('data', (d) => { o += d; }); ch.on('close', () => res(o));
    });
    procs = { totalPrivMB: 0 };
    for (const row of [].concat(JSON.parse(ps || '[]'))) {
      const t = types.get(row.Id) || '?';
      const pm = row.PrivateMemorySize64 / 1048576;
      procs.totalPrivMB += pm;
      procs[`${t}PrivMB`] = Math.round((procs[`${t}PrivMB`] || 0) + pm);
    }
    procs.totalPrivMB = Math.round(procs.totalPrivMB);
    await bcdp.detach();
  } catch (e) { procs = { error: String(e?.message || e) }; }
  const res = { where, ...m, ...procs };
  console.log(`  memoria ${where}: ${JSON.stringify(res)}`);
  return res;
}

const scenarios = [];
async function measure(name, ms) {
  const a = await page.evaluate(() => performance.now());
  await page.waitForTimeout(ms);
  const b = await page.evaluate(() => performance.now());
  const r = await page.evaluate(([x, y]) => {
    // Solo los fotogramas que el juego dibujó (con llamadas de dibujo): el tiempo entre uno y el siguiente
    const fr = window.__fr; const d = []; const cpu = []; const calls = []; const raf = [];
    for (let i = 1; i < fr.n; i++) if (fr.ts[i] >= x && fr.ts[i] <= y) raf.push(fr.ts[i] - fr.ts[i - 1]);
    let prev = null;
    for (let i = 0; i < fr.n - 1; i++) {
      if (fr.ts[i] < x || fr.ts[i] > y || !(fr.calls[i] > 0)) continue;
      if (prev !== null) d.push(fr.ts[i] - prev);
      prev = fr.ts[i];
      cpu.push(fr.cpu[i]); calls.push(fr.calls[i]);
    }
    const g = window.__cocoro?.governor;
    const up = window.__cocoro?.upscaler;
    const r = window.__cocoro?.renderer;
    return {
      d, cpu, calls, raf, long: fr.long.filter(([s]) => s >= x && s <= y).length,
      gov: g ? { gpu: g.level.gpu, cpu: g.level.cpu, targetMs: +g.targetMs.toFixed(1) } : null,
      scale: up ? +up.scale.toFixed(2) : null, pixelRatio: r ? +r.getPixelRatio().toFixed(2) : null,
      canvas: r ? `${r.domElement.width}x${r.domElement.height}` : null
    };
  }, [a, b]);
  const row = {
    name, frames: r.d.length, fps: +(1000 * r.d.length / ms).toFixed(1), frame: pct(r.d), cpuMs: pct(r.cpu), calls: pct(r.calls),
    over100: r.d.filter((v) => v > 100).length, longTasks: r.long,
    // Todos los requestAnimationFrame (en la sala el mundo se dibuja a 2 fps a propósito: esto es la fluidez del menú)
    raf: pct(r.raf), rafFps: +(1000 * r.raf.length / ms).toFixed(1), gov: r.gov, scale: r.scale, pixelRatio: r.pixelRatio, canvas: r.canvas
  };
  scenarios.push(row);
  console.log(`  ${name}: ${JSON.stringify(row)}`);
  return row;
}

const t0 = Date.now();
await page.goto(`http://localhost:${PORT}/?debug${process.env.MOBILE_PERF_QUERY ? `&${process.env.MOBILE_PERF_QUERY}` : ''}`, { waitUntil: 'domcontentloaded', timeout: 600000 });
const env = await page.evaluate(() => ({
  coarse: matchMedia('(pointer: coarse)').matches, ua: navigator.userAgent.slice(0, 60), dpr: devicePixelRatio,
  w: innerWidth, h: innerHeight, deviceMemory: navigator.deviceMemory, cores: navigator.hardwareConcurrency
}));
console.log(`entorno: ${JSON.stringify(env)}`);
await page.fill('#nickname-input', 'Movil').catch(() => {});
if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.evaluate(() => document.getElementById('btn-join-lobby')?.click());
await page.waitForFunction(() => { const b = document.getElementById('btn-start-practice'); return b && !b.disabled && window.__boot?.marks?.cargaLista; }, null, { timeout: 900000, polling: 1000 });
const lobbyMs = Date.now() - t0;
const quality = await page.evaluate(() => ({ choice: localStorage.getItem('cocora.calidad') || 'auto', id: window.__cocoro?.quality?.id ?? null, marks: window.__boot?.marks }));
console.log(`sala en ${lobbyMs} ms; ${JSON.stringify(quality)}`);
await page.waitForFunction(() => window.__boot?.marks?.avatares, null, { timeout: 300000, polling: 1000 }).catch(() => {});
const lobbyFullMs = Date.now() - t0;
await measure('sala', 6000);
const mem = [await memory('sala')];

// Práctica: al avión, saltar, abrir el paracaídas y llegar al suelo
const tClick = Date.now();
for (let i = 0; i < 20; i++) {
  await page.evaluate(() => document.getElementById('btn-start-practice')?.click());
  const ok = await page.waitForFunction(() => { const s = window.__cocoro?.localPlayer?.state; return s && s !== 'lobby'; }, null, { timeout: 5000 }).then(() => true, () => false);
  if (ok) break;
}
const spawnMs = Date.now() - tClick;
const fall = await page.evaluate(() => performance.now());
for (let i = 0; i < 400; i++) {
  const st = await page.evaluate(() => window.__cocoro.localPlayer.state);
  if (st === 'ground') break;
  if (i % 4 === 1) await page.keyboard.press('KeyF').catch(() => {});
  if (i % 4 === 3) await page.keyboard.press('Space').catch(() => {});
  await page.waitForTimeout(500);
}
const groundMs = Date.now() - tClick;
{
  const b = await page.evaluate(() => performance.now());
  const d = await page.evaluate(([x, y]) => {
    const fr = window.__fr; const o = []; let prev = null;
    for (let i = 0; i < fr.n - 1; i++) { if (fr.ts[i] < x || fr.ts[i] > y || !(fr.calls[i] > 0)) continue; if (prev !== null) o.push(fr.ts[i] - prev); prev = fr.ts[i]; }
    return o;
  }, [fall, b]);
  const row = { name: 'del avión al suelo', frames: d.length, fps: +(1000 * d.length / (b - fall)).toFixed(1), frame: pct(d), over100: d.filter((v) => v > 100).length };
  scenarios.push(row);
  console.log(`  ${row.name}: ${JSON.stringify(row)}`);
}
await page.waitForTimeout(3000);
await measure('aterrizaje (en el suelo)', 6000);
mem.push(await memory('suelo'));

// Zona concurrida: cámara fija mirando a los muñecos de la práctica, y el árbol de la plaza de cerca
await page.evaluate(() => {
  const { localPlayer: lp, camera: cam, world: w } = window.__cocoro;
  window.__perfCam = null;
  const lpu = lp.update;
  lp.update = function (...a) {
    const r = lpu.apply(this, a);
    const pc = window.__perfCam;
    if (pc) { cam.position.set(pc.x, pc.y, pc.z); cam.lookAt(pc.tx, pc.ty, pc.tz); cam.updateMatrixWorld(); }
    return r;
  };
  const wu = w.update;
  w.update = function (dt, t, p, s, v) { return wu.call(this, dt, t, p, s, window.__perfCam || v); };
  const wrb = w.updateRenderBudget;
  w.updateRenderBudget = function (v, c, dt) { return wrb.call(this, window.__perfCam || v, c, dt); };
});
const poses = await page.evaluate(() => {
  const { world: w, net } = window.__cocoro;
  const P = {};
  const T = w.mapData.christmasTree;
  if (T) P.arbol = { x: T.x + 42, y: T.y + 1.7, z: T.z + 12, tx: T.x, ty: T.y + 28, tz: T.z };
  const dummies = [...net.remotePlayers.values()].filter((e) => e.alive && e.avatar?.root);
  if (dummies.length) {
    let cx = 0; let cy = 0; let cz = 0;
    for (const e of dummies) { cx += e.avatar.root.position.x; cy += e.avatar.root.position.y; cz += e.avatar.root.position.z; }
    cx /= dummies.length; cy /= dummies.length; cz /= dummies.length;
    P.munecos = { x: cx + 14, y: cy + 2.5, z: cz + 6, tx: cx, ty: cy + 1, tz: cz, n: dummies.length };
  }
  return P;
});
if (poses.munecos) {
  await page.evaluate((p) => { window.__perfCam = p; }, poses.munecos);
  await page.waitForTimeout(3000);
  await measure(`zona concurrida: ${poses.munecos.n} soldados`, 6000);
}
if (poses.arbol) {
  await page.evaluate((p) => { window.__perfCam = p; }, poses.arbol);
  await page.waitForTimeout(3000);
  await measure('zona concurrida: plaza y árbol', 6000);
}
await page.evaluate(() => { window.__perfCam = null; });
await page.waitForTimeout(1500);
await page.evaluate(() => {
  const lp = window.__cocoro.localPlayer;
  window.__cocoro.explosivesFx.addArea({ id: 'perf-humo', kind: 'smoke', x: lp.x, y: lp.y, z: lp.z + 1.5, r: 7.5, durationMs: 16000 });
});
await page.waitForTimeout(2800);
await measure('dentro del humo', 6000);
mem.push(await memory('tras los escenarios'));

const res = {
  label, cpuThrottle: CPU, desktop: DESKTOP, env, quality, load: { lobbyMs, lobbyFullMs, spawnMs, groundMs, downloadMB: +(bytes / 1048576).toFixed(1) },
  scenarios, mem, errors: errors.slice(0, 60), errorCount: errors.length
};
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(JSON.stringify({ load: res.load, errorCount: res.errorCount }));
await browser.close();
server?.kill();
