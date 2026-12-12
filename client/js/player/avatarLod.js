// client/js/player/avatarLod.js
// Nivel de detalle de la malla de los demás soldados según lo que miden EN PANTALLA (píxeles de la escena, no metros): con
// la mira un soldado lejano vuelve a ser grande y sale entero, y en un teléfono, donde a 25 m mide veinte píxeles, sus 13 000
// triángulos con piel se quedan en unos mil. Los de cerca no cambian nunca.
// Los niveles son solo otra lista de triángulos sobre los MISMOS vértices (meshoptimizer): misma textura, misma piel y mismas
// animaciones, sin archivos nuevos y sin tocar el modelo. Se calculan una vez por cuerpo, de uno en uno.

import * as THREE from 'three';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { usesCheapMaterials } from '../core/textureBudget.js';
import { markSharedCocoraResource, isSharedCocoraResource } from '../world/cocoraAssets.js';

/** Alto de un soldado de pie (m). */
const SOLDIER_M = 1.8;
/** Por debajo de estos píxeles de alto, nivel 1, 2 y 3. Margen del 12 % para no ir y venir en el borde. */
export const AVATAR_LOD_PX = Object.freeze([95, 42, 20]);
/** Parte de los triángulos en cada nivel y error máximo (fracción del tamaño del modelo). */
const LEVELS = Object.freeze([null, { ratio: 0.35, error: 0.012 }, { ratio: 0.09, error: 0.05 }]);
/** El nivel 3 usa la malla del 2 y quita el cuchillo del cinto (su hoja clara se ve hasta muy pequeña: antes daría un salto). */
const KNIFE_HIDDEN_LEVEL = 3;
const PHONE_GLOVES_PX = 62;
/** Las mallas con menos triángulos que esto se quedan como están. */
const MIN_TRIANGLES = 600;

/** Píxeles de alto de un soldado. @param {number} distance @param {number} fovDeg @param {number} viewHeightPx */
export function soldierPixels(distance, fovDeg, viewHeightPx) {
  return (SOLDIER_M * viewHeightPx) / (2 * Math.tan((fovDeg * Math.PI) / 360) * Math.max(0.5, distance));
}

/** @param {number} px @param {number} current nivel que tiene ahora */
export function avatarLodLevel(px, current) {
  const at = (i) => AVATAR_LOD_PX[i] * (current > i ? 1.12 : 1);
  return px < at(2) ? 3 : px < at(1) ? 2 : px < at(0) ? 1 : 0;
}

/** @type {WeakMap<THREE.BufferGeometry, Array<THREE.BufferGeometry | null>>} */
const _levels = new WeakMap();
/** @type {THREE.BufferGeometry[]} */
const _queue = [];
let _working = false;

/**
 * Otra lista de triángulos para los mismos vértices, o null si no merece la pena.
 * @param {THREE.BufferGeometry} base
 * @param {{ ratio: number, error: number }} level parte de los triángulos de `base`
 * @param {THREE.BufferGeometry} [from] la de un nivel anterior: partir de ella cuesta un tercio
 * @param {boolean | 'uv'} [keepSeams] true: sin unir vértices de partes distintas de la textura (con una textura de paleta,
 *   la vegetación, las hojas acababan pintadas de corteza); baja menos. 'uv': se pueden unir, contando el salto de textura
 *   como error (copas de hojas sueltas, que sin unir nada se quedan sin hojas)
 */
export function simplifiedGeometry(base, { ratio, error }, from = base, keepSeams = false) {
  const pos = base.attributes.position;
  const points = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    points[i * 3] = pos.getX(i);
    points[i * 3 + 1] = pos.getY(i);
    points[i * 3 + 2] = pos.getZ(i);
  }
  const index = new Uint32Array(from.index.array);
  const full = base.index.count;
  const target = Math.floor((full * ratio) / 3) * 3;
  let out;
  const uv = base.attributes.uv;
  if (keepSeams === 'uv' && uv) {
    const coords = new Float32Array(uv.count * 2);
    for (let i = 0; i < uv.count; i++) {
      coords[i * 2] = uv.getX(i);
      coords[i * 2 + 1] = uv.getY(i);
    }
    [out] = MeshoptSimplifier.simplifyWithAttributes(index, points, 3, coords, 2, [2, 2], null, target, error, ['Permissive']);
  } else [out] = MeshoptSimplifier.simplify(index, points, 3, target, error, keepSeams ? [] : ['Permissive']);
  // Modelos con muchas costuras de textura: no bajan más sin saltárselas
  if (!keepSeams && out.length > target * 1.6) [out] = MeshoptSimplifier.simplifySloppy(index, points, 3, null, target, error * 2);
  if (out.length < 60 || out.length > full * 0.8) return null;
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(base.attributes)) g.setAttribute(name, a);
  g.setIndex(new THREE.BufferAttribute(pos.count > 65535 ? new Uint32Array(out) : new Uint16Array(out), 1));
  g.boundingBox = base.boundingBox;
  g.boundingSphere = base.boundingSphere;
  g.name = `${base.name || 'soldado'}_lod`;
  markSharedCocoraResource(g); // como la base: no se libera con un soldado
  base.addEventListener('dispose', () => g.dispose());
  return g;
}

let _ready = false;
/** Prepara el simplificador (wasm) antes de armar el mundo (versiones lejanas de la vegetación). */
export const prepareSimplifier = () => MeshoptSimplifier.ready.then(() => { _ready = true; });
/** @type {WeakMap<THREE.BufferGeometry, Map<number, THREE.BufferGeometry | null>>} */
const _thin = new WeakMap();
/** Versión con una parte de los triángulos (una vez por modelo), o null si no se puede. @param {THREE.BufferGeometry} base */
export function thinGeometry(base, ratio, seams = /** @type {true | 'uv'} */ (true), error = 0.12) {
  if (!_ready || !base?.index) return null;
  let byRatio = _thin.get(base);
  if (!byRatio) _thin.set(base, (byRatio = new Map()));
  if (!byRatio.has(ratio)) byRatio.set(ratio, simplifiedGeometry(base, { ratio, error }, base, seams));
  return byRatio.get(ratio);
}

async function work() {
  if (_working) return;
  _working = true;
  await MeshoptSimplifier.ready;
  while (_queue.length) {
    const base = _queue[0];
    const done = [null, null, null];
    for (let i = 1; i < LEVELS.length; i++) {
      try {
        done[i] = simplifiedGeometry(base, LEVELS[i], done[i - 1] ?? base);
      } catch (err) {
        console.warn('[soldados] sin nivel de detalle:', err?.message || err);
      }
      await new Promise((r) => setTimeout(r, 40)); // repartido: ninguna tarea larga
    }
    _levels.set(base, done);
    _queue.shift();
  }
  _working = false;
}

/** Geometría de un nivel (de cualquier malla compartida): undefined = aún no está (se encarga). */
export function lodGeometry(base, level) {
  return (base.index?.count ?? 0) / 3 < MIN_TRIANGLES ? base : geometryAt(base, level);
}
/** @param {THREE.BufferGeometry} base @param {number} level */
function geometryAt(base, level) {
  if (level === 0) return base;
  const l = _levels.get(base);
  if (l) return l[Math.min(level, LEVELS.length - 1)] ?? l[1] ?? base;
  if (!_queue.includes(base)) _queue.push(base);
  work();
  return undefined;
}

/** Encarga ya los niveles de un soldado y de todas sus armas (en la pantalla de carga o en la sala, no en la partida). */
export function prepareAvatarLods(avatar) {
  avatar.root.traverse((o) => {
    if (canSimplify(o)) geometryAt(o.userData.lodBase ?? o.geometry, 1);
  });
}
function canSimplify(o) {
  if (!o.isMesh || o.isInstancedMesh || !o.geometry?.index || o.name === 'gloveHands') return false;
  const base = o.userData.lodBase ?? o.geometry;
  // (solo geometría compartida entre soldados: la propia de uno la libera él)
  return base.index.count / 3 >= MIN_TRIANGLES && isSharedCocoraResource(base);
}

/**
 * Pone el nivel que toca a un soldado. Barato de llamar en cada fotograma: solo recorre la malla al cambiar de nivel.
 * Desde el 2 tampoco se dibujan los guantes (tres píxeles) y en el 3 tampoco el cuchillo del cinto.
 * @param {{ root: THREE.Object3D, weapons?: Record<string, THREE.Object3D>, lod?: { level: number, retry: number, gloves: boolean } }} avatar
 * @param {number} pixels soldierPixels
 */
export function syncAvatarLod(avatar, pixels) {
  const lod = (avatar.lod ??= { level: 0, retry: 0, gloves: true });
  const level = avatarLodLevel(pixels, lod.level);
  // Los guantes son otra malla con su propio esqueleto: en un teléfono se dejan antes
  const gloves = level < 2 && !(usesCheapMaterials() && pixels < PHONE_GLOVES_PX * (lod.gloves ? 1 : 1.12));
  if (level === lod.level && gloves === lod.gloves && (lod.retry === 0 || --lod.retry > 0)) return;
  let missing = false;
  // (también las armas guardadas: al sacarlas ya están en su nivel)
  avatar.root.traverse((o) => {
    const mesh = /** @type {any} */ (o);
    if (mesh.name === 'gloveHands') {
      mesh.layers.mask = gloves ? 1 : 0;
      return;
    }
    if (!canSimplify(mesh)) return;
    const base = (mesh.userData.lodBase ??= mesh.geometry);
    const g = geometryAt(base, level);
    if (g) mesh.geometry = g;
    else missing = true;
  });
  avatar.weapons?.fists?.traverse((o) => { o.layers.mask = level >= KNIFE_HIDDEN_LEVEL ? 0 : 1; });
  lod.level = level;
  lod.gloves = gloves;
  lod.retry = missing ? 30 : 0;
}
