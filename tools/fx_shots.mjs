/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/fx_shots.mjs
// Capturas de explosiones con el arnés tools/fx_preview.html: a la izquierda los efectos de siempre y a la derecha los
// de three.quarks, en momentos fijos (pasos de 1/60 s, sin depender del reloj).
// Uso: node tools/fx_shots.mjs <carpeta> [tipo:radio,...]   p. ej. node tools/fx_shots.mjs fx frag:5,frag:8,fire:4
// Tipos: frag, fire, mine (explosiones), area_fire, area_smoke, area_green (áreas), rocket:0 (estela). TIMES=0.5,2 cambia los momentos.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] || 'fx_shots';
const cases = (process.argv[3] || 'frag:5,frag:8,fire:4,mine:6').split(',').map((s) => s.split(':'));
const TIMES = (process.env.TIMES || '0.08,0.25,0.6,1.2,2.5').split(',').map(Number);
const PORT = Number(process.env.PORT || 3102);
fs.mkdirSync(out, { recursive: true });
const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
if (!(await health())) {
  server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  for (let i = 0; i < 80 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}
const html = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fx_preview.html'), 'utf8');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 460 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('ERROR', m.text()); });
await page.route(`http://localhost:${PORT}/__fx.html`, (r) => r.fulfill({ contentType: 'text/html', body: html }));
await page.goto(`http://localhost:${PORT}/__fx.html`);
await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
for (const [kind, r] of cases) {
  await page.evaluate(() => window.reset());
  await page.evaluate(([k, rr]) => {
    if (k === 'area_fire') window.area('fire', Number(rr));
    else if (k === 'area_smoke') window.area('smoke', Number(rr));
    else if (k === 'area_green') window.area('smoke', Number(rr), '#22c55e');
    else if (k === 'rocket') window.rocket();
    else window.boom(k, Number(rr), k === 'mine' ? Math.PI / 2 : undefined);
  }, [kind, r]);
  let t = 0;
  for (const at of TIMES) {
    await page.evaluate((s) => window.step(s), at - t);
    t = at;
    const name = `${kind}_${r}_${String(Math.round(at * 100)).padStart(3, '0')}`;
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    console.log(name);
  }
}
await browser.close();
server?.kill();
