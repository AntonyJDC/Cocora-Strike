// tools/perf/avatar_bench.mjs
// Cuánto cuesta cada soldado SIN navegador: crea los avatares de verdad (cuerpos, armas y animaciones de client/assets) y mide
// animarlos (animate) y poner al día sus matrices y su esqueleto, con la cadencia de cada distancia (animLod.js).
// Solo sirve para comparar cambios en esta máquina; el número en partida: ?perf o mobile_budget.mjs.
// Con AVATAR_BENCH_VOLCAR=<archivo> no mide: escribe dónde quedan la piel y cada malla visible en ~25 estados (andar, apuntar,
// recargar, nadar, curarse, paracaídas, armas emplazadas, gestos…); con AVATAR_BENCH_COMPARAR=<archivo> los compara con ese
// volcado (p. ej. el de otra versión con AVATAR_BENCH_ROOT): así se sabe que una optimización no mueve nada.
// Uso: node tools/perf/avatar_bench.mjs [soldados]   AVATAR_BENCH_ROOT=<copia>  AVATAR_BENCH_PERFIL=1 (perfil por función)
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.AVATAR_BENCH_ROOT || path.join(HERE, '..', '..'));
register(pathToFileURL(path.join(ROOT, 'tools', 'perf', 'loader.mjs')).href);
const N = Number(process.argv[2] || 28);
const noop = () => {};
const ctx = new Proxy({}, { get: (_, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop: noop })
  : k === 'getImageData' || k === 'createImageData' ? (x, y, w = 1, h = 1) => ({ data: new Uint8ClampedArray((w || 1) * (h || 1) * 4), width: w, height: h })
  : k === 'measureText' ? () => ({ width: 10 }) : noop), set: () => true });
const mkCanvas = () => ({ width: 64, height: 64, style: {}, getContext: () => ctx, addEventListener: noop, toDataURL: () => '' });
const store = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.window = /** @type {any} */ ({ location: { search: '' }, devicePixelRatio: 1, innerWidth: 844, innerHeight: 390, localStorage: store, addEventListener: noop });
globalThis.document = /** @type {any} */ ({ createElement: (t) => (t === 'canvas' ? mkCanvas() : { style: {}, appendChild: noop, getContext: () => ctx }), createElementNS: () => mkCanvas(), body: { appendChild: noop } });
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => /** @type {any} */ ({ width: 4, height: 4, close: noop });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url?.url ?? url);
  if (!u.startsWith('/')) return realFetch(url, opts);
  const file = path.join(ROOT, 'client', decodeURIComponent(u.split('?')[0]));
  return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response('', { status: 404 });
};
const warn = console.warn;
console.warn = () => {};
console.error = () => {};

const mod = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const DUMP = process.env.AVATAR_BENCH_VOLCAR || process.env.AVATAR_BENCH_COMPARAR;
if (DUMP) {
  let s = 1;
  Math.random = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}
const THREE = await mod('node_modules/three/build/three.module.js');
const soldier = await mod('client/js/player/soldierAvatar.js');
const { createVoxelAvatar } = await mod('client/js/player/avatar.js');
const assets = await mod('client/js/world/cocoraAssets.js');
const matrices = await mod('client/js/player/avatarMatrices.js').catch(() => null);
const { animationStride } = await mod('client/js/player/animLod.js');
const { EMOTES: emotes } = await mod('shared/emotes.js');
const { MOVE_MODE } = await mod('shared/config.js');
const { PLAYER_STATE } = await mod('shared/config.js');
if (assets.preloadCocoraModels) await assets.preloadCocoraModels(Object.keys(assets.COCORA_MODELS).filter((k) => assets.COCORA_MODELS[k].url.startsWith('weapons/')));
if (!(await soldier.preloadSoldierModel())) throw new Error('sin soldado');
console.warn = warn;

const scene = new THREE.Scene();
matrices?.installAvatarMatrixPass(scene);
const GUNS = ['assault_rifle', 'rifle', 'smg', 'shotgun', 'pistol', 'sniper'];
const avatars = Array.from({ length: N }, (_, i) => {
  const a = createVoxelAvatar(`S${i}`, i, false);
  a.setWeapon(GUNS[i % GUNS.length]);
  scene.add(a.root);
  return a;
});
const nodes = (o) => { let n = 0; o.traverse(() => n++); return n; };
let visible = 0;
avatars[0].root.traverseVisible(() => visible++);
console.log(`${N} soldados · ${nodes(avatars[0].root)} nodos cada uno (${visible} visibles)`);

const skins = avatars.map((a) => { const s = new Set(); a.root.traverse((o) => { if (o.isSkinnedMesh) s.add(o.skeleton); }); return [...s]; });
const air = { vy: 0, moveFwd: 0, moveSide: 0 };
/** @param {number} dist m; NaN = fuera de cámara @param {boolean} moving */
function run(dist, moving, frames = 600) {
  const onScreen = Number.isFinite(dist);
  const stride = animationStride(onScreen ? dist : 30, onScreen);
  for (const a of avatars) { a.root.visible = onScreen; a.setAnimationStride(stride); a.setCastShadows?.(false); }
  let anim = 0;
  let mats = 0;
  let skel = 0;
  for (let f = -60; f < frames; f++) {
    if (f === 0) anim = mats = skel = 0;
    const t0 = performance.now();
    for (const [i, a] of avatars.entries()) {
      if (moving) a.root.position.set(i * 2, 0, f * 0.1);
      a.animate(f * 0.1, PLAYER_STATE.GROUND, GUNS[i % GUNS.length], 0.1 * Math.sin(f * 0.02 + i), moving ? MOVE_MODE.WALK : MOVE_MODE.IDLE, 1 / 30, false, false, false, moving ? 3 : 0, -1, air);
    }
    const t1 = performance.now();
    scene.updateMatrixWorld();
    const t2 = performance.now();
    if (onScreen) for (const s of skins) for (const k of s) k.update();
    const t3 = performance.now();
    anim += t1 - t0;
    mats += t2 - t1;
    skel += t3 - t2;
  }
  const us = (v) => ((v * 1000) / frames / N).toFixed(0).padStart(5);
  console.log(`${onScreen ? `${String(dist).padStart(4)} m` : 'fuera '} ${moving ? 'andando' : 'quieto '} cada ${stride}: animar ${us(anim)} µs · matrices ${us(mats)} · esqueleto ${us(skel)} · total ${us(anim + mats + skel)} µs por soldado y fotograma`);
}
function dumpStates() {
  const G = PLAYER_STATE.GROUND;
  const M = MOVE_MODE;
  const states = {
    quieto: [G, 'assault_rifle', M.IDLE, 0], andando: [G, 'rifle', M.WALK, 3], corriendo: [G, 'smg', M.SPRINT, 8], pistola: [G, 'pistol', M.WALK, 3], machete: [G, 'fists', M.WALK, 3],
    granada: [G, 'throwable', M.IDLE, 0], escopeta: [G, 'shotgun', M.IDLE, 0], francotirador: [G, 'sniper', M.IDLE, 0], rpg: [G, 'rocket_launcher', M.WALK, 2], javelin: [G, 'javelin', M.IDLE, 0],
    m2: [G, 'hmg_m2', M.WALK, 2], agachado: [G, 'rifle', M.CROUCH_WALK, 2, { crouch: true }], deslizando: [G, 'rifle', M.SPRINT, 7, { slide: true }], tumbado: [G, 'rifle', M.PRONE_CRAWL, 1],
    saltando: [G, 'rifle', M.JUMP, 5], nadando: [G, 'rifle', M.SWIM, 2], recargando: [G, 'assault_rifle', M.IDLE, 0, { reload: true }], recargaRpg: [G, 'rocket_launcher', M.IDLE, 0, { reload: true }],
    curandose: [G, 'rifle', M.IDLE, 0, { heal: true }], reanimando: [G, 'rifle', M.REVIVING, 0, { heal: true }], planeando: [PLAYER_STATE.SKYDIVING, 'fists', M.IDLE, 14], paracaidas: [PLAYER_STATE.PARACHUTING, 'fists', M.IDLE, 8],
    avion: [PLAYER_STATE.PLANE, 'fists', M.IDLE, 0], mortero: [G, 'mortar', M.DEPLOYED ?? M.IDLE, 0], m2emplazada: [G, 'hmg_m2', M.DEPLOYED ?? M.IDLE, 0], gesto: [G, 'fists', M.IDLE, 0, { emote: true }]
  };
  const out = {};
  const m = new THREE.Matrix4();
  const b = new THREE.Matrix4();
  for (const stride of [1, 4]) {
    let i = 0;
    for (const [name, [state, gun, mode, speed, x = {}]] of Object.entries(states)) {
      const a = avatars[i++ % avatars.length];
      a.root.visible = true;
      a.setAnimationStride(stride);
      a.setCastShadows?.(false);
      a.setWeapon(gun);
      a.setEmote?.(x.emote ? Object.values(emotes)[0].id ?? 'dance' : '');
      for (let f = 0; f < 47; f++) {
        a.root.position.set(i * 2 + f * 0.05, Math.sin(f * 0.1), f * 0.1);
        a.root.rotation.y = f * 0.03 + i;
        a.animate(f * 0.2, state, gun, 0.5 * Math.sin(f * 0.1), mode, 1 / 30, Boolean(x.slide), Boolean(x.crouch), Boolean(x.heal), speed, x.reload ? (f % 40) / 40 : -1, { vy: -10, moveFwd: 0.4, moveSide: 0.3 });
        scene.updateMatrixWorld();
        const seen = new Set();
        a.root.traverseVisible((o) => { if (o.isSkinnedMesh && !seen.has(o.skeleton)) { seen.add(o.skeleton); o.skeleton.update(); } });
        if (f % 23 !== 22 && f !== 33) continue;
        const rows = {};
        a.root.traverseVisible((o) => {
          if (!o.isMesh && !o.isSprite) return;
          const k = `${o.name || o.type}#${Object.keys(rows).length}`;
          rows[k] = o.matrixWorld.toArray();
          if (!o.isSkinnedMesh) return;
          m.multiplyMatrices(o.matrixWorld, o.bindMatrixInverse);
          for (let j = 0; j < o.skeleton.bones.length; j++) rows[`${k}/${o.skeleton.bones[j].name}`] = b.fromArray(o.skeleton.boneMatrices, j * 16).premultiply(m).multiply(o.bindMatrix).toArray();
        });
        out[`${name} cada ${stride} f${f}`] = rows;
      }
      a.setEmote?.('');
    }
  }
  if (process.env.AVATAR_BENCH_VOLCAR) return fs.writeFileSync(DUMP, JSON.stringify(out));
  const ref = JSON.parse(fs.readFileSync(DUMP, 'utf8'));
  let worst = 0;
  let count = 0;
  const bad = new Map();
  for (const [st, rows] of Object.entries(ref)) {
    const mine = out[st];
    if (Object.keys(rows).join() !== Object.keys(mine).join()) bad.set(st, 'otras mallas visibles');
    for (const [k, v] of Object.entries(rows)) {
      const w = mine?.[k];
      if (!w) continue;
      count++;
      const d = Math.max(...v.map((n, j) => Math.abs(n - w[j])));
      worst = Math.max(worst, d);
      if (d > 1e-3 && !bad.has(st)) bad.set(st, `${k}: ${d.toFixed(4)}`);
    }
  }
  console.log(`${Object.keys(ref).length} instantes, ${count} matrices, mayor diferencia ${worst.toExponential(1)}`);
  for (const [k, v] of bad) console.log(`  distinto en ${k}: ${v}`);
}
async function main() {
  for (const d of [10, 40, 80, 150, NaN]) for (const m of [true, false]) run(d, m, 300);
}
if (DUMP) dumpStates();
else if (process.env.AVATAR_BENCH_PERFIL) {
  const { Session } = await import('node:inspector/promises');
  const s = new Session();
  s.connect();
  await s.post('Profiler.enable');
  await s.post('Profiler.start');
  run(10, true, 900);
  const { profile } = await s.post('Profiler.stop');
  const self = new Map();
  const dt = profile.timeDeltas;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  let all = 0;
  profile.samples.forEach((id, i) => {
    const c = byId.get(id).callFrame;
    const k = `${c.functionName || '(anónima)'} ${path.basename(c.url)}:${c.lineNumber + 1}`;
    self.set(k, (self.get(k) || 0) + dt[i]);
    all += dt[i];
  });
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 35)) console.log(`${((100 * v) / all).toFixed(1).padStart(5)} %  ${k}`);
} else await main();
process.exit(0);
