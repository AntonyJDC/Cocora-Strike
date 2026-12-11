/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/movil_shots.mjs
// Capturas de la versión móvil (y de la de escritorio, para comparar) con Chrome por Playwright: emulación de móvil
// (isMobile + hasTouch, apaisado) en varios tamaños, en la sala, el editor de controles táctiles y la partida de
// práctica (a pie en 3ª y 1ª persona, apuntando, conduciendo y de espectador). Una sola carga del juego por modo: los
// tamaños se cambian con setViewportSize. Al final arma una hoja por escena con sharp.
// Uso: PORT=3210 node tools/movil_shots.mjs <carpeta> [mobile|desktop] [etiqueta]
//   Con poca RAM: un solo Chrome a la vez (candado en %TEMP%/cocora-chrome.lock, se espera si es reciente).
//   MOVIL_SIZES=667x375,844x390: otros tamaños. MOVIL_SCENES=lobby,editor,tp,fp,ads,vehicle,spectator: otras escenas.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const out = process.argv[2] || 'movil_shots';
const mode = process.argv[3] || 'mobile';
const tag = process.argv[4] || mode;
const PORT = Number(process.env.PORT || 3210);
const SIZES = (process.env.MOVIL_SIZES || (mode === 'desktop' ? '1366x768' : '667x375,844x390,915x412,1024x768'))
  .split(',')
  .map((s) => s.split('x').map(Number));
const SCENES = new Set((process.env.MOVIL_SCENES || 'lobby,editor,settings,tp,fp,ads,vehicle,spectator').split(','));
fs.mkdirSync(out, { recursive: true });

// ---- Candado: un solo Chrome a la vez en la máquina ----
const LOCK = path.join(process.env.TEMP || os.tmpdir(), 'cocora-chrome.lock');
for (;;) {
  let age = Infinity;
  try {
    age = Date.now() - fs.statSync(LOCK).mtimeMs;
  } catch {
    break;
  }
  if (age > 15 * 60 * 1000) break;
  console.log(`candado ocupado (${Math.round(age / 1000)} s): esperando…`);
  await new Promise((r) => setTimeout(r, 20000));
}
fs.writeFileSync(LOCK, `movil-controles ${new Date().toISOString()}`);
const unlock = () => {
  try {
    if (fs.readFileSync(LOCK, 'utf8').startsWith('movil-controles')) fs.unlinkSync(LOCK);
  } catch {
    /* ya no está */
  }
};
process.on('exit', unlock);

const health = async () => {
  try {
    return (await fetch(`http://localhost:${PORT}/health`)).ok;
  } catch {
    return false;
  }
};
let server = null;
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  server = spawn(process.execPath, ['server/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 160 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}

const shots = []; // { scene, size, file }
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !process.env.MOVIL_HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const [w0, h0] = SIZES[0];
const mobile = mode !== 'desktop';
const ctx = await browser.newContext({
  viewport: { width: w0, height: h0 },
  deviceScaleFactor: 1,
  isMobile: mobile,
  hasTouch: mobile,
  userAgent: mobile
    ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
    : undefined
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) console.log('CONSOLE', m.text().slice(0, 300));
});

async function shot(scene, settleMs = 700) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(settleMs);
    const file = path.join(out, `${tag}_${scene}_${w}x${h}.png`);
    await page.screenshot({ path: file });
    shots.push({ scene, size: `${w}x${h}`, file });
    console.log('captura', path.basename(file));
  }
}

try {
  const q = mobile ? 'movil=1' : 'movil=0';
  await page.goto(`http://localhost:${PORT}/?debug&calidad=minima&${q}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.fill('#nickname-input', 'Movil').catch(() => {});
  if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.click('#btn-join-lobby', { timeout: 180000 });
  await page.waitForFunction(
    () => {
      const b = document.getElementById('btn-start-practice');
      return b && !b.disabled && window.__boot?.marks?.cargaLista;
    },
    null,
    { timeout: 240000 }
  );
  await page.waitForTimeout(2500);
  if (SCENES.has('lobby')) await shot('lobby', 900);
  if (SCENES.has('settings')) {
    await page.evaluate(() => document.getElementById('btn-settings')?.click());
    await page.evaluate(() => document.querySelector('#settings-menu [data-tab="tactil"]')?.click());
    await shot('settings');
    await page.evaluate(() => document.querySelector('#settings-menu [data-act="close"]')?.click());
  }
  if (SCENES.has('editor') && mobile) {
    await page.evaluate(() => window.__touch?.openEditor());
    await shot('editor');
    await page.evaluate(() => window.__touch?.closeEditor());
  }

  const wantsMatch = ['tp', 'fp', 'ads', 'vehicle', 'spectator'].some((s) => SCENES.has(s));
  if (wantsMatch) {
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => document.getElementById('btn-start-practice')?.click());
      const ok = await page
        .waitForFunction(() => {
          const s = window.__cocoro?.localPlayer?.state;
          return s && s !== 'lobby';
        }, null, { timeout: 3000 })
        .then(() => true, () => false);
      if (ok) break;
    }
    for (let i = 0; i < 300; i++) {
      const st = await page.evaluate(() => window.__cocoro.localPlayer.state);
      if (st === 'ground') break;
      if (i % 4 === 1) await page.keyboard.press('KeyF').catch(() => {});
      if (i % 4 === 3) await page.keyboard.press('Space').catch(() => {});
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(4000);
    const set = (fn, arg) => page.evaluate(fn, arg);
    await set(() => {
      const lp = window.__cocoro.localPlayer;
      lp.trySwitchWeapon('assault_rifle');
      lp.pitch = -0.05;
    });
    await page.waitForTimeout(1500);
    if (SCENES.has('tp')) {
      await set(() => { window.__cocoro.localPlayer.cameraMode = 'third'; });
      await shot('tp');
    }
    if (SCENES.has('fp')) {
      await set(() => { window.__cocoro.localPlayer.cameraMode = 'first'; });
      await shot('fp');
    }
    if (SCENES.has('ads')) {
      await set(() => {
        const lp = window.__cocoro.localPlayer;
        lp.sightChoice.assault_rifle = 'x4';
        lp.ensureSightState?.();
        lp.aimingZoom = true;
      });
      await shot('ads', 1200);
      await set(() => { window.__cocoro.localPlayer.aimingZoom = false; });
    }
    // Conducir, el helicóptero, la torreta y los drones: el HUD táctil de cada modo forzado (en la práctica no se llega
    // a un vehículo sin caminar hasta él); el modo real se prueba en test/touchLogic.test.js
    for (const m of ['drive', 'heli', 'gunner', 'droneHalcon']) {
      if (!SCENES.has('vehicle')) break;
      await set((mm) => window.__touch?.forceMode(mm), m);
      await shot(`modo_${m}`, 600);
    }
    await set(() => window.__touch?.forceMode(null));
    if (SCENES.has('spectator')) {
      await set(() => {
        const lp = window.__cocoro.localPlayer;
        lp.alive = false;
        lp.state = 'spectating';
      });
      await shot('spectator', 900);
    }
  }
} catch (err) {
  console.log('ERROR', err.message);
  await page.screenshot({ path: path.join(out, `${tag}_error.png`) }).catch(() => {});
} finally {
  await browser.close().catch(() => {});
  server?.kill();
}

// ---- Hojas: una por escena, los tamaños en fila con su rótulo ----
const byScene = new Map();
for (const s of shots) {
  if (!byScene.has(s.scene)) byScene.set(s.scene, []);
  byScene.get(s.scene).push(s);
}
for (const [scene, list] of byScene) {
  const pad = 16;
  const labelH = 28;
  const metas = await Promise.all(list.map((s) => sharp(s.file).metadata()));
  const W = metas.reduce((a, m) => a + m.width + pad, pad);
  const H = Math.max(...metas.map((m) => m.height)) + labelH + pad * 2;
  let x = pad;
  const comps = [];
  list.forEach((s, i) => {
    const m = metas[i];
    const label = Buffer.from(
      `<svg width="${m.width}" height="${labelH}"><text x="0" y="20" font-family="Segoe UI, sans-serif" font-size="18" fill="#fde047">${scene} · ${s.size}</text></svg>`
    );
    comps.push({ input: label, left: x, top: pad });
    comps.push({ input: s.file, left: x, top: pad + labelH });
    x += m.width + pad;
  });
  const sheet = path.join(out, `hoja_${tag}_${scene}.png`);
  await sharp({ create: { width: W, height: H, channels: 3, background: '#111827' } }).composite(comps).png().toFile(sheet);
  console.log('hoja', sheet);
}
unlock();
