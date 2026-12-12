/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/perf/http_perf.mjs
// La parte HTTP de la carga, como la ve un teléfono en el Wi-Fi: entra por la IP de la red local (no por localhost, donde no
// se comprime) con la red frenada, una visita en frío y otra con la caché llena. Anota peticiones, bytes por el cable y los
// tiempos del arranque. También cuánto tarda el servidor en responder a /, /health y un módulo.
// Uso: PORT=3271 node tools/perf/http_perf.mjs <salida.json>
//   HTTP_PERF_ROOT=<otra copia> · HTTP_PERF_MBPS=30 · HTTP_PERF_RTT=40
// Un solo Chrome a la vez en la máquina.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2] || 'http_perf.json';
const PORT = Number(process.env.PORT || 3271);
const ROOT = path.resolve(process.env.HTTP_PERF_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const MBPS = Number(process.env.HTTP_PERF_MBPS || 30);
const RTT = Number(process.env.HTTP_PERF_RTT || 40);
const ip = Object.values(os.networkInterfaces()).flat().find((n) => n?.family === 'IPv4' && !n.internal)?.address || '127.0.0.1';
const base = `http://${ip}:${PORT}`;

const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });
process.on('exit', () => server.kill());
const ok = async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } };
for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 250));

const res = { root: ROOT, red: `${MBPS} Mbps, ${RTT} ms`, servidorMs: {}, visitas: [] };
await new Promise((r) => setTimeout(r, 4000)); // el mapa siguiente ya armado
for (const url of ['/', '/health', '/js/main.js', '/assets/models/characters/soldier.glb']) {
  const d = [];
  for (let i = 0; i < 40; i++) {
    const t = performance.now();
    await (await fetch(base + url)).arrayBuffer();
    d.push(performance.now() - t);
  }
  d.sort((a, b) => a - b);
  res.servidorMs[url] = { p50: +d[20].toFixed(1), p95: +d[38].toFixed(1), max: +d[39].toFixed(1) };
}
console.log('servidor', JSON.stringify(res.servidorMs));

// Perfil en disco: la caché de una ventana de incógnito vive en memoria y no guarda una descarga de este tamaño
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cocora-http-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chrome', headless: true, viewport: { width: 915, height: 412 }, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio']
});
for (const visita of ['en frío', 'con caché']) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: RTT, downloadThroughput: (MBPS * 1e6) / 8, uploadThroughput: 1e7 / 8 });
  const req = new Map();
  let wire = 0;
  let fromCache = 0;
  let revalidated = 0;
  cdp.on('Network.requestWillBeSent', (e) => req.set(e.requestId, e.request.url));
  cdp.on('Network.requestServedFromCache', () => fromCache++);
  cdp.on('Network.responseReceived', (e) => { if (e.response.fromDiskCache) fromCache++; });
  cdp.on('Network.responseReceivedExtraInfo', (e) => { if (e.statusCode === 304) revalidated++; });
  cdp.on('Network.loadingFinished', (e) => { wire += e.encodedDataLength || 0; });
  const t0 = Date.now();
  await page.goto(`${base}/?debug&calidad=minima`, { waitUntil: 'domcontentloaded', timeout: 600000 });
  await page.waitForFunction(() => window.__boot?.marks?.cargaLista, null, { timeout: 600000, polling: 250 });
  const ms = Date.now() - t0;
  const marks = await page.evaluate(() => window.__boot.marks);
  const row = { visita, salaMs: ms, modulosMs: marks.modulos, recursosMs: marks.recursos, peticiones: req.size, deCache: fromCache, preguntas304: revalidated, MB: +(wire / 1048576).toFixed(1), errores: errors.slice(0, 5) };
  res.visitas.push(row);
  console.log(JSON.stringify(row));
  await page.waitForTimeout(3000); // lo que se guarda después de usarse
  await page.close();
}
fs.writeFileSync(out, JSON.stringify(res, null, 1));
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
server.kill();
process.exit(0);
