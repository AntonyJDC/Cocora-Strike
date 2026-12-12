// client/js/world/eventModels.js
// Modelos del evento de Navidad listos para dibujar con pocas llamadas (fundidos por material con modelMerge.js). Cada
// plantilla se arma una vez (la primera vez que se pide, con los GLB ya precargados) y las copias comparten geometría y
// materiales (marcados como compartidos: no se liberan al cambiar de mapa).
//   - Árbol de la plaza (235 mallas, ~140 mil triángulos, 100 m de alto): fundido por material, la estrella aparte (gira)
//     y las luces con sus materiales (titilan por material, christmasTree.js). Más allá de TREE_LOD_DISTANCE m, una versión
//     simplificada (structures/arbol_navidad_lod.glb, npm run lods:evento) con los mismos materiales.
//   - Puentes de madera (118-158 mallas; el v1 con un material por pieza): materiales repetidos unidos y fundidos por
//     material; bridges.js parte después cada malla en sus tramos destructibles.
//   - Regalos (5-6 mallas sin texturas, 4.5-9 mil triángulos): una sola malla con el color de cada pieza por vértice y
//     un material compartido, más una versión simplificada para lejos (loot/regalo_N[_abierto]_lod.glb). Se dibujan
//     instanciados (giftBatch.js).

import * as THREE from 'three';
import { createCocoraModel, loadCocoraGltf, markSharedCocoraResource } from './cocoraAssets.js';
import { dedupeMaterials, mergeByMaterial, mergeMeshGeometries } from './modelMerge.js';
import { REGALOS } from '/shared/regalos.data.js';

/** Distancia (m, desde la base del árbol) a partir de la que se dibuja la versión lejana. */
export const TREE_LOD_DISTANCE = 80;
/**
 * Edificaciones de una malla con muchos triángulos (36 mil el Black Hawk caído) y la distancia (m) a partir de la que se
 * dibuja su versión lejana: a esas distancias miden pocos píxeles por triángulo.
 */
export const ERA_LODS = Object.freeze({ blackhawk: 55, andean_ruins: 70, colonial_park: 70 });
/** GLB de las versiones lejanas (sin texturas: usan los materiales del modelo completo por su nombre). */
const LOD_URLS = Object.freeze({
  arbol_navidad: 'structures/arbol_navidad_lod.glb',
  ...Object.fromEntries(Object.keys(ERA_LODS).map((key) => [key, `structures/${key}_lod.glb`])),
  ...Object.fromEntries(
    Object.entries(REGALOS).flatMap(([key, r]) => [
      [key, r.cerrado.glb.replace(/\.glb$/, '_lod.glb')],
      [`${key}_abierto`, r.abierto.glb.replace(/\.glb$/, '_lod.glb')]
    ])
  )
});

const _lodScenes = new Map();
const _templates = new Map();

/** Precarga las versiones lejanas (junto al resto de modelos al arrancar). Las que fallen se omiten. */
export function preloadEventLods() {
  return Promise.all(
    Object.entries(LOD_URLS).map(async ([key, url]) => {
      try {
        _lodScenes.set(key, (await loadCocoraGltf(url)).scene);
      } catch (err) {
        console.warn(`[eventModels] no se pudo cargar ${url}:`, err?.message || err);
      }
    })
  );
}

/** Geometrías y materiales de una plantilla: compartidos por todas sus copias (disposeObjectTree no los libera). */
function markShared(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    markSharedCocoraResource(o.geometry);
    markSharedCocoraResource(o.material);
  });
}

function cloneTemplate(key, build) {
  let tpl = _templates.get(key);
  if (!tpl) {
    tpl = build();
    if (!tpl) return null;
    markShared(tpl);
    _templates.set(key, tpl);
  }
  return tpl.clone(true);
}

const isTreeStar = (o) => /^Estrella_(principal|cruzada)/.test(o.name);
const isTreeLight = (m) => /Luz_navidad_/.test(m.name);

/**
 * Versión lejana colocada como el modelo completo (misma escala y desplazamiento de la plantilla normalizada) y con sus
 * materiales (por nombre).
 */
function lodLevelFor(key, full) {
  const scene = _lodScenes.get(key);
  const inner = full.children[0];
  if (!scene || !inner) return null;
  const byName = new Map();
  const mats = new Set();
  full.traverse((o) => {
    if (!o.isMesh) return;
    mats.add(o.material);
    if (o.material?.name) byName.set(o.material.name, o.material);
  });
  const single = mats.size === 1 ? [...mats][0] : null; // un solo material, aunque el GLB no le ponga nombre
  const s = scene.clone(true);
  s.position.copy(inner.position);
  s.quaternion.copy(inner.quaternion);
  s.scale.copy(inner.scale);
  let complete = true;
  s.traverse((o) => {
    if (!o.isMesh) return;
    const m = single ?? byName.get(o.material?.name);
    if (m) o.material = m;
    else complete = false;
  });
  if (!complete) return null; // otro GLB (no corresponde al modelo de ahora): mejor sin versión lejana
  const far = new THREE.Group();
  far.name = `${key}_lejos`;
  far.add(s);
  return far;
}

function buildTreeTemplate() {
  const full = createCocoraModel('era_arbol_navidad');
  if (!full) return null;
  const far = lodLevelFor('arbol_navidad', full);
  // Materiales repetidos unidos en las dos versiones a la vez (las luces no: titilan por material)
  const both = new THREE.Group();
  both.add(full);
  if (far) both.add(far);
  dedupeMaterials(both, { keepMaterial: isTreeLight });
  mergeByMaterial(full, { keep: isTreeStar, colorToVertex: true, keepMaterial: isTreeLight });
  if (!far) {
    full.removeFromParent();
    return full;
  }
  mergeByMaterial(far, { keep: isTreeStar, colorToVertex: true, keepMaterial: isTreeLight });
  full.removeFromParent();
  far.removeFromParent();
  // La distancia se mide desde media altura (no desde la base): bajando en paracaídas junto a la estrella, a 100 m de
  // la base, se ve el completo. El LOD va a esa altura y los dos niveles bajan lo mismo
  const box = new THREE.Box3().setFromObject(full);
  const mid = (box.min.y + box.max.y) / 2;
  const lod = new THREE.LOD();
  lod.position.y = mid;
  full.position.y -= mid;
  far.position.y -= mid;
  lod.addLevel(full, 0);
  lod.addLevel(far, TREE_LOD_DISTANCE, 0.06);
  const root = new THREE.Group();
  root.name = 'cocora_era_arbol_navidad';
  root.add(lod);
  return root;
}

function buildLodEraTemplate(key) {
  const full = createCocoraModel(`era_${key}`);
  const far = full && lodLevelFor(key, full);
  if (!far) return full;
  const lod = new THREE.LOD();
  lod.addLevel(full, 0);
  lod.addLevel(far, ERA_LODS[key], 0.08);
  const root = new THREE.Group();
  root.name = `cocora_era_${key}`;
  root.add(lod);
  return root;
}

function buildMergedEraTemplate(key) {
  const model = createCocoraModel(`era_${key}`);
  if (!model) return null;
  dedupeMaterials(model);
  // Todas las piezas directamente bajo la raíz (también las únicas de su material): bridges.js las parte por tramos
  mergeByMaterial(model, { minMeshes: 1, colorToVertex: true });
  return model;
}

/** Material compartido de los regalos fundidos (toon, color por vértice) por cara dibujada. */
const _giftMaterials = new Map();
function giftMaterial(src) {
  const key = `${src.side}|${src.transparent}`;
  let m = _giftMaterials.get(key);
  if (!m) {
    m = /** @type {THREE.MeshToonMaterial} */ (src.clone());
    m.color.set(0xffffff);
    m.vertexColors = true;
    m.name = 'regalo_fundido';
    markSharedCocoraResource(m);
    _giftMaterials.set(key, m);
  }
  return m;
}

/** Piezas de un modelo de regalo fundidas por cara dibujada: [{ geometry, material }] en el espacio de la plantilla. */
function mergeGiftParts(root) {
  root.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const key = `${o.material.side}|${o.material.transparent}|${Object.keys(o.geometry.attributes).filter((n) => n !== 'color').sort().join(',')}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  return [...groups.values()].map((meshes) => {
    const geometry = mergeMeshGeometries(meshes, toLocal, { bakeColor: true });
    markSharedCocoraResource(geometry);
    return { geometry, material: giftMaterial(meshes[0].material) };
  });
}

const _giftTemplates = new Map();
/**
 * Regalo fundido para dibujarlo instanciado (giftBatch.js): la versión completa y la lejana, o null si el modelo no
 * cargó (loot.js lo dibuja entonces como antes).
 * @param {string} key regalo_N o regalo_N_abierto
 * @returns {import('./giftBatch.js').GiftTemplate | null}
 */
export function giftTemplate(key) {
  let tpl = _giftTemplates.get(key);
  if (tpl) return tpl;
  const full = createCocoraModel(key);
  if (!full) return null;
  const far = lodLevelFor(key, full);
  tpl = { near: mergeGiftParts(full), far: far ? mergeGiftParts(far) : null };
  _giftTemplates.set(key, tpl);
  return tpl;
}

/**
 * Edificación de época lista para colocar (shared/map/eraStructures.js). El árbol y los puentes de madera salen
 * fundidos; el resto, como siempre (createCocoraModel).
 * @param {string} key
 * @returns {THREE.Object3D | null}
 */
export function createEraModel(key) {
  if (key === 'arbol_navidad') return cloneTemplate(key, buildTreeTemplate);
  if (key.startsWith('puente_madera')) return cloneTemplate(key, () => buildMergedEraTemplate(key));
  if (ERA_LODS[key]) return cloneTemplate(key, () => buildLodEraTemplate(key));
  return createCocoraModel(`era_${key}`);
}
