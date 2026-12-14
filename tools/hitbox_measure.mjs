// tools/hitbox_measure.mjs
// Dónde queda cada hueso del soldado en cada postura del juego (metros, en el marco del cuerpo: +Y arriba, +Z al frente, +X su
// izquierda), con las animaciones y los ajustes de verdad y sin navegador. De aquí salen las cápsulas de shared/hitbox.js.
// Uso: node tools/hitbox_measure.mjs [posturas separadas por comas] [personajes separados por comas]
//   HITBOX_PIEL=1: en vez de los huesos, cuánta piel dibujada queda fuera de las cápsulas (más de 5 cm) y por dónde.
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.join(HERE, '..'));
register(pathToFileURL(path.join(ROOT, 'tools', 'perf', 'loader.mjs')).href);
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
const THREE = await mod('node_modules/three/build/three.module.js');
const soldier = await mod('client/js/player/soldierAvatar.js');
const { createVoxelAvatar } = await mod('client/js/player/avatar.js');
const assets = await mod('client/js/world/cocoraAssets.js');
const { MOVE_MODE: M, PLAYER_STATE } = await mod('shared/config.js');
const { CHARACTER_OPTIONS } = await mod('shared/loadout.js');
const { HITBOX_POSES, hitboxPoseOf } = await mod('shared/hitbox.js');
const SKIN = process.env.HITBOX_PIEL === '1';
await assets.preloadCocoraModels(Object.keys(assets.COCORA_MODELS).filter((k) => assets.COCORA_MODELS[k].url.startsWith('weapons/')));
const ids = CHARACTER_OPTIONS.map((o) => o.id).filter((id) => id !== 'auto');
if (!(await soldier.preloadSoldierModel(ids))) throw new Error('sin soldado');
for (const id of ids) await soldier.ensureSoldierCharacter?.(id);
console.warn = warn;
const G = PLAYER_STATE.GROUND;
const STATES = {
  quieto: [G, 'assault_rifle', M.IDLE, 0], andando: [G, 'rifle', M.WALK, 5.5], corriendo: [G, 'smg', M.SPRINT, 8.2], apuntando: [G, 'assault_rifle', M.IDLE, 0, { ads: true }], pistola: [G, 'pistol', M.WALK, 5.5], machete: [G, 'fists', M.SPRINT, 8.2],
  agachado: [G, 'rifle', M.CROUCH_IDLE, 0, { crouch: true }], agachadoAnda: [G, 'rifle', M.CROUCH_WALK, 3.4, { crouch: true }], agachadoPistola: [G, 'pistol', M.CROUCH_IDLE, 0, { crouch: true, ads: true }],
  desliza: [G, 'rifle', M.SLIDE, 7, { slide: true }], tumbado: [G, 'rifle', M.PRONE_IDLE, 0], arrastra: [G, 'rifle', M.PRONE_CRAWL, 1.2],
  salta: [G, 'rifle', M.JUMP, 5], nada: [G, 'rifle', M.SWIM, 2.5], flota: [G, 'rifle', M.SWIM_IDLE, 0], reanima: [G, 'rifle', M.REVIVING, 0, { heal: true }], emplazado: [G, 'mortar_60mm', M.DEPLOYED, 0],
  miraArriba: [G, 'assault_rifle', M.IDLE, 0, { ads: true, pitch: 0.5 }], miraAbajo: [G, 'assault_rifle', M.IDLE, 0, { ads: true, pitch: -0.5 }], agachadoArriba: [G, 'rifle', M.CROUCH_IDLE, 0, { crouch: true, pitch: 0.5 }],
  abatido: [G, 'fists', M.PRONE_IDLE, 0, { down: true }], abatidoAnda: [G, 'fists', M.PRONE_CRAWL, 1.0, { down: true }],
  planea: [PLAYER_STATE.SKYDIVING, 'fists', M.IDLE, 14], paracaidas: [PLAYER_STATE.PARACHUTING, 'fists', M.IDLE, 8]
};
const BONES = ['Head', 'head_end', 'neck', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'Spine02', 'Spine', 'Hips', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot', 'LeftToeBase'];
const only = process.argv[2] ? process.argv[2].split(',') : ['quieto', ...Object.keys(STATES).filter((k) => k !== 'quieto')];
const chars = process.argv[3] ? process.argv[3].split(',') : ['auto'];
const v = new THREE.Vector3();
/** Distancia (m) de un punto del cuerpo a la superficie de la cápsula más cercana (negativa: dentro). */
function outside(pose, p) {
  let best = Infinity;
  for (const [, ax, ay, az, bx, by, bz, r] of HITBOX_POSES[pose]) {
    const d = [bx - ax, by - ay, bz - az];
    const q = [p.x - ax, p.y - ay, p.z - az];
    const t = Math.max(0, Math.min(1, (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2)));
    best = Math.min(best, Math.hypot(q[0] - t * d[0], q[1] - t * d[1], q[2] - t * d[2]) - r);
  }
  return best;
}
/** Piel de varios fotogramas contra las cápsulas de esa postura. */
function checkSkin(a, pose, out) {
  a.root.updateMatrixWorld(true);
  a.root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.visible || out.mesh && out.mesh !== o) return;
    out.mesh ??= o;
    const pos = o.geometry.attributes.position;
    const si = o.geometry.attributes.skinIndex;
    for (let i = 0; i < pos.count; i += Math.max(1, Math.floor(pos.count / 400))) {
      o.getVertexPosition(i, v);
      a.root.worldToLocal(o.localToWorld(v));
      const d = outside(pose, v);
      out.n++;
      if (d <= 0.05) continue;
      out.far++;
      const bone = o.skeleton.bones[si.getX(i)]?.name || '?';
      const b = (out.by[bone] ??= { n: 0, max: 0 });
      b.n++;
      b.max = Math.max(b.max, d);
      if (d === b.max) b.at = [v.x, v.y, v.z];
    }
  });
}
for (const c of chars) {
  const a = createVoxelAvatar('x', 0, false, null, c);
  a.setCastShadows?.(false);
  const bones = {};
  a.root.traverse((o) => { if (o.isBone && BONES.includes(o.name)) bones[o.name] ??= o; });
  for (const name of only) {
    const [st, gun, mm, spd, o = {}] = STATES[name];
    a.setWeapon(gun);
    a.setAds?.(Boolean(o.ads));
    a.setDowned?.(Boolean(o.down));
    const sum = {};
    const skin = { n: 0, far: 0, by: {}, mesh: null };
    const pose = hitboxPoseOf({ state: st, moveMode: mm, isCrouching: o.crouch, isSliding: o.slide, isProne: mm === M.PRONE_IDLE || mm === M.PRONE_CRAWL, isSwimming: mm === M.SWIM || mm === M.SWIM_IDLE, reviving: mm === M.REVIVING, downed: o.down ? 60 : 0 });
    // (el deslizamiento dura un instante: sus primeros fotogramas)
    const F = o.slide ? 18 : 150;
    if (o.slide) for (let f = 0; f < 40; f++) a.animate(f * 0.8, G, gun, 0, M.SPRINT, 1 / 30, false, false, false, 8.2, -1, { vy: 0, moveFwd: 1, moveSide: 0 });
    for (let f = o.slide ? -6 : -90; f < F; f++) {
      a.animate(f * 0.12 * (spd || 1), st, gun, o.pitch || 0, mm, 1 / 30, Boolean(o.slide), Boolean(o.crouch), Boolean(o.heal), spd, -1, { vy: 0, moveFwd: 1, moveSide: 0 });
      if (f < 0) continue;
      if (SKIN) {
        if (f % 9 === 0) checkSkin(a, pose, skin);
        continue;
      }
      a.root.updateMatrixWorld(true);
      for (const b in bones) {
        a.root.worldToLocal(bones[b].getWorldPosition(v));
        const s = (sum[b] ??= { s: [0, 0, 0], lo: [9, 9, 9], hi: [-9, -9, -9] });
        v.toArray().forEach((x, i) => { s.s[i] += x / F; s.lo[i] = Math.min(s.lo[i], x); s.hi[i] = Math.max(s.hi[i], x); });
      }
    }
    if (SKIN) {
      const worst = Object.entries(skin.by).sort((x, y) => y[1].n - x[1].n).slice(0, 6).map(([b, w]) => `${b} ${((100 * w.n) / skin.n).toFixed(0)}% (${(w.max * 100).toFixed(0)} cm en ${w.at.map((x) => x.toFixed(2)).join('/')})`);
      console.log(`${c.padEnd(12)} ${name.padEnd(16)} ${pose.padEnd(10)} fuera ${((100 * skin.far) / skin.n).toFixed(0).padStart(3)} %  ${worst.join(', ')}`);
      continue;
    }
    console.log(`\n${c} · ${name}`);
    for (const b of BONES) if (sum[b]) console.log(`  ${b.padEnd(13)} ${sum[b].s.map((x) => x.toFixed(2).padStart(6)).join(' ')}   ± ${sum[b].hi.map((x, i) => ((x - sum[b].lo[i]) / 2).toFixed(2)).join(' ')}`);
  }
}
process.exit(0);
