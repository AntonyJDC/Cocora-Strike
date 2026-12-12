/* eslint-disable no-undef, no-unused-vars -- el código de page.evaluate corre en el navegador */
// tools/fp_shots.mjs
// Capturas rápidas del viewmodel (y del avatar en tercera persona) con el arnés tools/fp_harness.html: no hace falta
// entrar en partida (el arma se actualiza con pasos de 1/60 s fijos, así los resortes quedan asentados).
// Uso: node tools/fp_shots.mjs <carpeta> <trabajos.json | JSON en línea>
//   trabajos = [{ name, kind:'fp'|'tp'|'perf', weapon, sight, ads, sprint, reload, ... }]
//   con pack animado (fpPackRig.js): pack:false (el viewmodel de siempre), drawT (s tras equipar), burst (tiros previos),
//   fire (s tras el último tiro), reload + mag (progreso y balas al empezar: táctica o en vacío); arma blanca: skin
//   (apariencia de fists), attack (índice del golpe de su pack para `fire`); marker (boca proyectada, trazadora y cruz;
//   dist/endX/endY = impacto, compare = la trazadora de antes), fx (vainas y humo del mundo, world/gunFx.js)
//   kind:'equip' (equipSeq): equipar en tiempo real con la carga de verdad (caché fría en cada ejecución); guarda los
//   fotogramas como <name>_NN.jpg y el registro por fotograma en <name>.json. FP_BASELINE=HEAD sirve los módulos de
//   primera persona de ese commit (para comparar con el comportamiento anterior).
//   kind:'inspect' (inspectShot): tras fpShot en cadera, vista de lado 3/4 hacia la mira montada (dir, dist, fov, look)
//   y `gap` = hueco entre la base de la mira y el arma o su montura (opticGap; negativo = hundida).
//   FP_GPU=1: Chrome con la GPU de la máquina (ANGLE D3D11) en vez de SwiftShader; FP_HEADED=1 con ventana.
//   FP_CALIDAD=minima|baja|media|alta: lienzo, resolución interna (reescalado) y detalle del arma como en el juego;
//   FP_DPR: devicePixelRatio de la página (por defecto 1); FP_QUERY: más parámetros del arnés (aa=0|1: antialias del lienzo).
//   kind:'interact' (interactSeq): gestos de la tecla E y del dron (fpInteract.js), una fila de la hoja por arma.
//   kind:'char' (charSheet): hoja de un personaje (primera persona, posturas y bailes); FP_GLB_DIR = carpeta con otros
//   GLB de los cuerpos (los de antes, para comparar).
//   kind:'ab' (perfAB): ms por fotograma de varias variantes alternadas en el mismo proceso (mediana).
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] || 'fp_shots';
const jobsArg = process.argv[3] || '[]';
const jobs = jobsArg.trim().startsWith('[') ? JSON.parse(jobsArg) : JSON.parse(fs.readFileSync(jobsArg, 'utf8'));
const PORT = Number(process.env.PORT || 3101);
const W = Number(process.env.SHOT_W || 960);
const H = Number(process.env.SHOT_H || 540);
fs.mkdirSync(out, { recursive: true });

const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`)).ok; } catch { return false; } };
let server = null;
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  server = spawn(process.execPath, ['server/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 80 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}
const harness = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fp_harness.html'), 'utf8');
const gpuArgs = ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio'];
const cpuArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.FP_HEADED, args: process.env.FP_GPU ? gpuArgs : cpuArgs });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: Number(process.env.FP_DPR || 1) });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(m.type().toUpperCase(), m.text()); });
await page.route((u) => u.pathname === '/__fp.html', (r) => r.fulfill({ contentType: 'text/html', body: harness }));
if (process.env.FP_BASELINE) {
  const { execFileSync } = await import('node:child_process');
  // Módulos de primera persona y los materiales/texturas del arma en mano (tarea 9: nitidez por calidad)
  const files = ['player/viewmodel', 'player/fpPackRig', 'player/fpArms', 'player/fpPackState', 'player/fpWeaponMaterial', 'player/opticModels', 'player/fpArmsOutfit', 'world/cocoraAssets', 'player/fpDrive', 'world/vehicleControls'];
  for (const f of files) {
    const body = execFileSync('git', ['show', `${process.env.FP_BASELINE}:client/js/${f}.js`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    await page.route(`http://localhost:${PORT}/js/${f}.js`, (r) => r.fulfill({ contentType: 'text/javascript', body }));
  }
}
// FP_GLB_DIR: cuerpos (character_*.glb, soldier*.glb) de otra carpeta en vez de los del juego (comparar antes y después)
if (process.env.FP_GLB_DIR) {
  for (const f of fs.readdirSync(process.env.FP_GLB_DIR).filter((x) => x.endsWith('.glb'))) {
    await page.route((u) => u.pathname.endsWith(`/characters/${f}`), (r) => r.fulfill({ contentType: 'model/gltf-binary', body: fs.readFileSync(path.join(process.env.FP_GLB_DIR, f)) }));
  }
}
await page.goto(`http://localhost:${PORT}/__fp.html${process.env.FP_CALIDAD ? `?calidad=${process.env.FP_CALIDAD}${process.env.FP_QUERY ? `&${process.env.FP_QUERY}` : ''}` : ''}`);
await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 }).catch(async (e) => { console.log('harness no listo', e.message); await page.screenshot({ path: path.join(out, '_error.png') }); await browser.close(); server?.kill(); process.exit(1); });
/** Función del arnés de cada clase de trabajo (sin clase: fpShot). */
const JOB_FN = {
  drive: 'driveShot', driveperf: 'drivePerf',
  equip: 'equipSeq', tp: 'tpShot', inspect: 'inspectShot', side: 'sideShot', model: 'modelShot', hand: 'handShot', glove: 'gloveShot', vehicle: 'vehicleShot',
  throw: 'throwSeq', rocket: 'rocketSeq', heavytp: 'heavyTp', mountfp: 'mountFp', det: 'detSeq', placed: 'placedShot', heal: 'healSeq', tpheal: 'tpHealSeq', char: 'charSheet', shield: 'shieldSheet', emotetp: 'emoteTpSeq', emotefp: 'emoteFpSeq', revive: 'reviveTpSeq', reenter: 'driveReenterSeq', interact: 'interactSeq',
  perf: 'perfShot', ab: 'perfAB', outfit: 'outfitSwitchShot', packpose: 'packPoseShot', armspose: 'armsPoseShot', profile: 'profileShot', eval: 'evalShot'
};
for (const j of jobs) {
  const fn = JOB_FN[j.kind] || 'fpShot';
  // La capa de marcas (#ov) se limpia antes de cada captura; fpShot/tpShot con marker la vuelven a pintar
  const res = await page.evaluate(([f, cfg]) => { const ov = document.getElementById('ov'); ov?.getContext('2d').clearRect(0, 0, ov.width, ov.height); return window[f](cfg); }, [fn, j]);
  // Secuencias en PNG (throwSeq, rocketSeq): [etiqueta, dataURL] → <name>_<etiqueta>.png
  if (res?.pngs) {
    for (const [label, d] of res.pngs) fs.writeFileSync(path.join(out, `${j.name}_${label}.png`), Buffer.from(d.split(',')[1], 'base64'));
    res.frames = res.pngs.map(([l]) => l);
    delete res.pngs;
    console.log(j.name, JSON.stringify(res));
    continue;
  }
  if (res?.jpegs) {
    res.jpegs.forEach((d, i) => fs.writeFileSync(path.join(out, `${j.name}_${String(i).padStart(2, '0')}.jpg`), Buffer.from(d.split(',')[1], 'base64')));
    delete res.jpegs;
    fs.writeFileSync(path.join(out, `${j.name}.json`), JSON.stringify(res, null, 1));
    const { log, ...head } = res;
    console.log(j.name, JSON.stringify(head));
    continue;
  }
  await page.screenshot({ path: path.join(out, `${j.name}.png`) });
  console.log(j.name, JSON.stringify(res));
}
await browser.close();
server?.kill();
