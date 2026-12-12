// tools/lib/avatarNode.mjs
// El avatar de tercera persona de verdad (client/js/player/soldierAvatar.js: clips adaptados, capas de apuntado, IK de
// manos y pies, curación, reanimar...) corriendo en Node, sin navegador ni GPU: DOM mínimo, fetch desde el disco e
// imágenes de 1 píxel. Lo usan la medida del estiramiento de la piel (skinStretch.mjs) y sus pruebas.
// Importarlo ANTES que cualquier módulo del cliente.
import fs from 'node:fs';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register(new URL('../perf/loader.mjs', import.meta.url).href);

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const ctx2d = new Proxy({}, {
  get(t, k) {
    if (k in t) return t[k];
    if (k === 'createRadialGradient' || k === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (k === 'getImageData' || k === 'createImageData') {
      return (...a) => ({ data: new Uint8ClampedArray((a.length === 4 ? a[2] * a[3] : a[0] * a[1]) * 4) });
    }
    if (k === 'measureText') return () => ({ width: 1 });
    return () => {};
  },
  set(t, k, v) {
    t[k] = v;
    return true;
  }
});
const element = () => ({
  width: 1, height: 1, style: {}, getContext: () => ctx2d, addEventListener() {}, removeEventListener() {}, appendChild() {}, setAttribute() {},
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false }
});
globalThis.self ??= globalThis;
globalThis.document ??= /** @type {any} */ ({
  createElement: element, createElementNS: element, body: element(), addEventListener() {}, getElementById: () => null, querySelector: () => null
});
globalThis.window ??= /** @type {any} */ ({ innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, location: { search: '' }, addEventListener() {} });
globalThis.requestAnimationFrame ??= (f) => setTimeout(() => f(performance.now()), 16);
globalThis.createImageBitmap = async () => /** @type {any} */ ({ width: 1, height: 1, close() {} });

/** Archivo de client/assets/models/characters -> ruta de otro GLB que se sirve en su lugar (comparar antes y después). */
export const fileOverrides = new Map();
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.startsWith('blob:')) return new Response(new Blob([new Uint8Array(4)]));
  const rel = url.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '');
  const file = fileOverrides.get(rel.split('/').pop()) ?? (rel.startsWith('/assets/') ? `${ROOT}client${rel}` : `${ROOT}${rel.slice(1)}`);
  if (!fs.existsSync(file)) return new Response('no', { status: 404 });
  return new Response(fs.readFileSync(file));
};

let _ready = null;
/** Carga los cuerpos y los clips (y las armas con weapons) una vez. Devuelve createVoxelAvatar de avatar.js. */
export function loadAvatars({ weapons = true } = {}) {
  _ready ??= (async () => {
    const { preloadSoldierModel } = await import('../../client/js/player/soldierAvatar.js');
    const { preloadCocoraModels } = await import('../../client/js/world/cocoraAssets.js');
    const { createVoxelAvatar } = await import('../../client/js/player/avatar.js');
    if (weapons) await preloadCocoraModels();
    if (!(await preloadSoldierModel())) throw new Error('no cargaron los cuerpos');
    return createVoxelAvatar;
  })();
  return _ready;
}
