/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/vehicle_shots.mjs
// Capturas de los vehículos militares con el arnés tools/vehicle_harness.html (sin entrar en partida).
// Uso: node tools/vehicle_shots.mjs <carpeta> <trabajos.json | JSON en línea>
//   trabajos = [{ name, fn: función del arnés (window.<fn>), ...cfg }]
//   PORT (3260), SHOT_W / SHOT_H (1280×720), VEH_GPU=1: la GPU de la máquina en vez de SwiftShader.
// Un Chrome a la vez en la máquina: espera y toma el cerrojo %TEMP%/cocora-chrome.lock (15 min) y lo suelta al acabar.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'vehicle_shots';
const jobsArg = process.argv[3] || '[]';
const jobs = jobsArg.trim().startsWith('[') ? JSON.parse(jobsArg) : JSON.parse(fs.readFileSync(jobsArg, 'utf8'));
const PORT = Number(process.env.PORT || 3260);
const W = Number(process.env.SHOT_W || 1280);
const H = Number(process.env.SHOT_H || 720);
const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(out, { recursive: true });

const LOCK = path.join(os.tmpdir(), 'cocora-chrome.lock');
const LOCK_MS = 15 * 60 * 1000;
async function takeLock() {
  for (;;) {
    try {
      fs.writeFileSync(LOCK, `vehiculos ${process.pid}`, { flag: 'wx' });
      return;
    } catch {
      const age = Date.now() - (fs.statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (age > LOCK_MS) fs.rmSync(LOCK, { force: true });
      else await new Promise((r) => setTimeout(r, 4000));
    }
  }
}
const freeLock = () => {
  try {
    if (fs.readFileSync(LOCK, 'utf8') === `vehiculos ${process.pid}`) fs.rmSync(LOCK, { force: true });
  } catch { /* ya no está */ }
};

const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
let browser = null;
await takeLock();
try {
  if (!(await health())) {
    const env = { ...process.env, PORT: String(PORT) };
    delete env.NO_COLOR;
    server = spawn(process.execPath, ['server/index.js'], { env, stdio: 'ignore', cwd: path.join(here, '..') });
    for (let i = 0; i < 120 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
  }
  const harness = fs.readFileSync(path.join(here, 'vehicle_harness.html'), 'utf8');
  const args = process.env.VEH_GPU
    ? ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio'];
  browser = await chromium.launch({ channel: 'chrome', headless: true, args });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/GPU stall|GL Driver/.test(m.text())) console.log(m.type().toUpperCase(), m.text()); });
  await page.route((u) => u.pathname === '/__veh.html', (r) => r.fulfill({ contentType: 'text/html', body: harness }));
  await page.goto(`http://localhost:${PORT}/__veh.html`);
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 });
  for (const j of jobs) {
    const { fn = 'vehShot', name, ...cfg } = j;
    const res = await page.evaluate(([f, c]) => window[f](c), [fn, cfg]).catch((e) => ({ error: e.message }));
    if (res?.jpegs) {
      for (const [label, d] of res.jpegs) fs.writeFileSync(path.join(out, `${name}${label ? `_${label}` : ''}.jpg`), Buffer.from(d.split(',')[1], 'base64'));
      delete res.jpegs;
    } else await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 88 });
    console.log(name, JSON.stringify(res));
  }
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  freeLock();
}
