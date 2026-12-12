/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/vehicle_match.mjs
// Los vehículos armados en una partida de práctica de verdad (servidor, red y HUD): sube a cada uno, dispara con el ratón
// y captura en 3ª y 1ª persona antes, al disparar, recargando y recargado. Comprueba que en el cliente falta justo el
// misil que se disparó y que vuelven al acabar la recarga del servidor.
// Uso: node tools/vehicle_match.mjs <carpeta> [tipos separados por comas]   (PORT, 3261; VEH_GPU=1: la GPU)
import { chromium } from 'playwright';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { takeChromeLock, freeChromeLock } from './lib/chromeLock.mjs';

const out = process.argv[2] || 'vehicle_match';
const types = (process.argv[3] || 'camion_misiles,tanque,littlebird').split(',');
const PORT = Number(process.env.PORT || 3261);
const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(out, { recursive: true });

await takeChromeLock('vehiculos');
const server = fork(path.join(here, 'lib', 'vehicleTestServer.mjs'), { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
const ask = (m) => new Promise((res) => {
  server.once('message', res);
  server.send(m);
});
let browser = null;
// El cerrojo del Chrome no se retiene más de 8 min: se cierra, la prueba acaba con error y lo suelta
const deadline = setTimeout(() => {
  console.log('ERROR tiempo agotado');
  browser?.close().catch(() => {});
}, 8 * 60 * 1000);
try {
  for (let i = 0; i < 160; i++) {
    if (await fetch(`http://localhost:${PORT}/health`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: [process.env.VEH_GPU ? '--use-angle=d3d11' : '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio']
  });
  const page = await browser.newPage({ viewport: { width: 1120, height: 630 } });
  const errors = new Set();
  page.on('pageerror', (e) => errors.add(e.message));
  page.on('framenavigated', (f) => f === page.mainFrame() && console.log('página cargada', f.url()));
  page.on('console', (m) => /disconnect|reconect|perdida/i.test(m.text()) && console.log('consola:', m.text().slice(0, 200)));
  await page.goto(`http://localhost:${PORT}/?debug&calidad=${process.env.VEH_CALIDAD || 'baja'}&movil=0`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.fill('#nickname-input', 'Prueba').catch(() => {});
  if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.click('#btn-join-lobby', { timeout: 180000 });
  await page.waitForFunction(() => {
    const b = document.getElementById('btn-start-practice');
    return b && !b.disabled && window.__boot?.marks?.cargaLista;
  }, null, { timeout: 300000 });
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => document.getElementById('btn-start-practice')?.click());
    if (await page.waitForFunction(() => !['lobby', undefined].includes(window.__cocoro?.localPlayer?.state), null, { timeout: 90000 }).then(() => true, () => false)) break;
  }
  await page.waitForFunction(() => window.__cocoro.localPlayer.active, null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  const state = () => page.evaluate(() => {
    const c = window.__cocoro;
    const lp = c.localPlayer;
    const e = c.vehicleView.get(lp.vehicleId);
    const row = c.vehicleView.latest(lp.vehicleId);
    const rounds = [0, 1].map((k) => e?.root.getObjectByName(`round_${k}`)?.visible);
    const push = e?.rig?.rocketPush ? [...e.rig.rocketPush].map((v) => +v.toFixed(2)) : null;
    return { yaw: +lp.yaw.toFixed(2), pitch: +lp.pitch.toFixed(2), state: lp.state, type: e?.type, ammo: [row?.tammo, row?.tammo2], reload: [row?.treload, row?.treload2], rounds, push, view: lp.mountView?.(), hands: lp.fpRig?.packArms?.root.visible };
  });
  const shot = async (name) => {
    await page.evaluate(() => void Object.assign(window.__cocoro.localPlayer, { yaw: window.__veh.yaw, pitch: window.__veh.pitch }));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 86 });
    console.log(name, JSON.stringify(await state()));
  };
  /** Dispara el arma `w` con el gatillo del puesto y espera a que el servidor la descuente (con la máquina cargada tarda). */
  const fire = async (w) => {
    const key = w ? 'tammo2' : 'tammo';
    const before = await page.evaluate((k) => window.__cocoro.vehicleView.latest(window.__cocoro.localPlayer.vehicleId)?.[k], key);
    for (let i = 0; i < 6; i++) {
      await page.evaluate((ww) => void Object.assign(window.__cocoro.localPlayer, ww ? { aimingZoom: true } : { pendingShotPress: true }), w);
      const gone = await page.waitForFunction(([k, b]) => window.__cocoro.vehicleView.latest(window.__cocoro.localPlayer.vehicleId)?.[k] < b, [key, before], { timeout: 4000 }).then(() => true, () => false);
      if (w) await page.evaluate(() => void Object.assign(window.__cocoro.localPlayer, { aimingZoom: false }));
      if (gone) return true;
    }
    console.log('no disparó', w);
    return false;
  };
  // `void`: devolver el jugador hacía copiar todo su grafo al proceso de la prueba (~90 s por paso)
  const set = (o) => page.evaluate((v) => void Object.assign(window.__cocoro.localPlayer, v), o);
  for (const type of types) {
    console.log(type, JSON.stringify(await ask({ board: type })));
    await page.waitForFunction(() => window.__cocoro.localPlayer.state === 'vehicle', null, { timeout: 20000 });
    await set({ cameraMode: 'third', yaw: 0.35, pitch: 0.12, aimingZoom: false });
    // Hacia delante del vehículo y algo arriba: la misma mirada en todas las capturas
    await page.evaluate(() => {
      const c = window.__cocoro;
      window.__veh = { yaw: (c.vehicleView.drawnHeading(c.localPlayer.vehicleId) || 0) + 0.3, pitch: 0.1 };
      Object.assign(c.localPlayer, window.__veh);
    });
    await page.waitForTimeout(4500);
    await shot(`${type}_1_tercera_antes`);
    await fire(type === 'littlebird' ? 1 : 0);
    await shot(`${type}_2_tercera_disparo`);
    await set({ cameraMode: 'first' });
    await page.waitForTimeout(1500);
    await shot(`${type}_3_primera`);
    if (type !== 'littlebird') {
      await set({ aimingZoom: true });
      await page.waitForTimeout(1200);
      await shot(`${type}_4_mira`);
      await set({ aimingZoom: false });
      if (type === 'camion_misiles') await fire(0);
    }
    await set({ cameraMode: 'third' });
    if (type === 'littlebird') await set({ aimingZoom: true });
    await page.waitForFunction((k) => (window.__cocoro.vehicleView.latest(window.__cocoro.localPlayer.vehicleId)?.[k] ?? 0) > 0, type === 'littlebird' ? 'treload2' : 'treload', { timeout: 60000 }).catch(() => console.log('sin recarga'));
    await set({ aimingZoom: false });
    await page.waitForTimeout(type === 'tanque' ? 1200 : 4200);
    await shot(`${type}_5_recargando`);
    await page.waitForTimeout(type === 'tanque' ? 3500 : 6500);
    await shot(`${type}_6_recargado`);
  }
  console.log('errores de página:', JSON.stringify([...errors]));
} catch (e) {
  console.log('ERROR', e.message);
} finally {
  clearTimeout(deadline);
  await browser?.close().catch(() => {});
  server.kill();
  freeChromeLock('vehiculos');
}
process.exit(0);
