// client/js/world/elementosAssets.js
// Carga local 100 % offline-first e instanciación optimizada de los props y senderos de "Elementos 3D/"
// (bancos urbanos/rústicos, tramos de sendero ecuestre/musgoso, escalinatas de piedra y farolas de alumbrado).
// Cada modelo GLB se funde en una única BufferGeometry normalizada (pivote centrado en XZ, base exacta en Y = 0,
// normales suaves con computeVertexNormals()) para dibujarse en lotes InstancedMesh dentro de foliage.js.

import * as THREE from 'three';
import { loadCocoraGltf } from './cocoraAssets.js';
import { mergeSceneToWorldGeometry } from './modelMerge.js';
import { mergeOrganicParts, perturbGeometry } from './materials.js';

/**
 * Catálogo de los 8 props/caminos instanciables de "Elementos 3D/" servidos desde client/assets/models/.
 * `size`: lado mayor exacto en metros (idéntico al usado en las cajas/cilindros de colisión en shared/).
 */
export const ELEMENTOS_INSTANCED_SPECS = Object.freeze({
  parkBenchesRustic: Object.freeze({ url: 'props/bench_rustic.glb', size: 2.0, tint: 1.08, kind: 'toon' }),
  parkBenchesModern: Object.freeze({ url: 'props/bench_park.glb', size: 2.05, tint: 1.08, kind: 'toon' }),
  equestrianTrails: Object.freeze({ url: 'paths/equestrian_trail.glb', size: 4.2, tint: 1.12, kind: 'rock' }),
  mossyPaths: Object.freeze({ url: 'paths/mossy_path.glb', size: 3.2, tint: 1.15, kind: 'rock' }),
  stoneSteps: Object.freeze({ url: 'paths/stone_steps.glb', size: 3.8, tint: 1.12, kind: 'rock' }),
  streetlightsMountain: Object.freeze({ url: 'props/streetlight_mountain.glb', size: 4.4, tint: 1.05, kind: 'toon' }),
  streetlightsTwin: Object.freeze({ url: 'props/streetlight_twin.glb', size: 4.8, tint: 1.1, kind: 'toon' }),
  streetlightsLantern: Object.freeze({ url: 'props/streetlight_lantern.glb', size: 4.2, tint: 1.1, kind: 'toon' })
});

const _loadedElementos = new Map();

/**
 * Funde todas las mallas de un GLB en una sola geometría con normales válidas, centrada en XZ y apoyada en Y = 0.
 * @param {THREE.Object3D} scene
 * @param {number} targetSize lado mayor objetivo en metros
 */
export function normalizeElementosSceneToGeometry(scene, targetSize) {
  let map = null;
  let baseColor = null;
  const merged = mergeSceneToWorldGeometry(scene, (o) => {
    if (!map && o.material?.map) map = o.material.map;
    if (!baseColor && o.material?.color) baseColor = o.material.color.clone();
  });
  if (!merged) return null;

  merged.computeBoundingBox();
  const dim = merged.boundingBox.getSize(new THREE.Vector3());
  const longest = Math.max(dim.x, dim.y, dim.z, 1e-6);
  const scale = targetSize / longest;
  const center = merged.boundingBox.getCenter(new THREE.Vector3());
  merged.translate(-center.x, -merged.boundingBox.min.y, -center.z);
  merged.scale(scale, scale, scale);
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  return { geometry: merged, map, baseColor };
}

/** Precarga en paralelo los 8 modelos instanciables de Elementos 3D desde /assets/models/ (sin peticiones externas). */
export async function preloadElementosAssets() {
  await Promise.all(
    Object.entries(ELEMENTOS_INSTANCED_SPECS).map(async ([key, spec]) => {
      if (_loadedElementos.has(key)) return;
      try {
        const gltf = await loadCocoraGltf(spec.url);
        const entry = normalizeElementosSceneToGeometry(gltf.scene, spec.size);
        if (entry) _loadedElementos.set(key, entry);
      } catch (err) {
        console.warn(`[elementosAssets] respaldo procedural para ${spec.url}:`, err?.message || err);
      }
    })
  );
}

/**
 * Construye el diccionario de prototipos GLB cargados (geo + material compartido) para foliage.js.
 * @param {(map: THREE.Texture | null, kind: string) => THREE.Material} makeStaticMat
 */
export function buildElementosInstancedPrototypes(makeStaticMat) {
  const out = {};
  for (const [key, spec] of Object.entries(ELEMENTOS_INSTANCED_SPECS)) {
    const src = _loadedElementos.get(key);
    if (!src) continue;
    const mat = makeStaticMat(src.map, spec.kind);
    if (src.map) {
      mat.color.setScalar(spec.tint ?? 1);
      mat.userData.relativeInstanceTint = true;
    } else if (src.baseColor) {
      mat.color.copy(src.baseColor).multiplyScalar(spec.tint ?? 1);
    }
    out[key] = { geo: src.geometry, mat };
  }
  return out;
}

/**
 * Prototipos procedurales de respaldo con exactamente las mismas medidas métricas y pivote Y = 0
 * (usados en pruebas unitarias sin navegador y si algún GLB aún no se descargó).
 */
export function createElementosFallbackPrototypes() {
  // Bancos de parque y rústicos (~2.0m x 0.80m x 0.65m)
  const rusticBenchParts = [
    { geo: new THREE.BoxGeometry(1.96, 0.08, 0.46), x: 0, y: 0.44, z: 0.04, color: '#784b26' },
    { geo: new THREE.BoxGeometry(1.94, 0.30, 0.06), x: 0, y: 0.64, z: -0.18, rx: -0.12, color: '#6b4226' },
    { geo: new THREE.BoxGeometry(0.18, 0.42, 0.54), x: -0.78, y: 0.21, z: 0, color: '#57534e' },
    { geo: new THREE.BoxGeometry(0.18, 0.42, 0.54), x: 0.78, y: 0.21, z: 0, color: '#57534e' }
  ];
  const modernBenchParts = [
    { geo: new THREE.BoxGeometry(2.02, 0.07, 0.48), x: 0, y: 0.45, z: 0.04, color: '#9a6234' },
    { geo: new THREE.BoxGeometry(2.02, 0.34, 0.06), x: 0, y: 0.68, z: -0.20, rx: -0.1, color: '#85532c' },
    { geo: new THREE.BoxGeometry(0.08, 0.76, 0.56), x: -0.88, y: 0.38, z: -0.02, color: '#27272a' },
    { geo: new THREE.BoxGeometry(0.08, 0.76, 0.56), x: 0.88, y: 0.38, z: -0.02, color: '#27272a' }
  ];

  // Tramo de sendero ecuestre empedrado (~4.2m x 0.22m x 3.4m)
  const equestrianParts = [
    { geo: new THREE.BoxGeometry(4.1, 0.12, 2.8), x: 0, y: 0.06, z: 0, color: '#8a7968' },
    { geo: perturbGeometry(new THREE.CylinderGeometry(0.45, 0.5, 0.14, 7), 0.12, 3), x: -1.2, y: 0.08, z: 0.2, color: '#6b7280' },
    { geo: perturbGeometry(new THREE.CylinderGeometry(0.48, 0.52, 0.14, 7), 0.12, 11), x: 0.1, y: 0.08, z: -0.15, color: '#78716c' },
    { geo: perturbGeometry(new THREE.CylinderGeometry(0.44, 0.48, 0.14, 7), 0.12, 19), x: 1.25, y: 0.08, z: 0.18, color: '#6b7280' }
  ];

  // Sendero de jardín con lajas y musgo (~1.65m x 0.18m x 3.2m)
  const mossyPathParts = [
    { geo: new THREE.BoxGeometry(1.55, 0.09, 3.1), x: 0, y: 0.045, z: 0, color: '#4d7c0f' },
    { geo: new THREE.CylinderGeometry(0.42, 0.44, 0.12, 7), x: -0.12, y: 0.06, z: -0.95, color: '#788290' },
    { geo: new THREE.CylinderGeometry(0.44, 0.46, 0.12, 7), x: 0.14, y: 0.06, z: 0.0, color: '#8a929d' },
    { geo: new THREE.CylinderGeometry(0.40, 0.42, 0.12, 7), x: -0.08, y: 0.06, z: 0.95, color: '#788290' }
  ];

  // Escalinata de piedra de montaña (~2.8m x 1.32m x 3.8m, sube de -Z a +Z)
  const stoneStepsParts = [];
  for (let s = 0; s < 5; s++) {
    const stepH = (s + 1) * 0.26;
    stoneStepsParts.push({
      geo: new THREE.BoxGeometry(2.72, stepH, 0.74),
      x: 0,
      y: stepH * 0.5,
      z: -1.48 + s * 0.74,
      color: s % 2 === 0 ? '#78716c' : '#8a8279'
    });
  }

  // Farolas de montaña, doble brazo y farol colonial (4.2m - 4.8m alto, poste en X=0, Z=0)
  const mountainLampParts = [
    { geo: new THREE.CylinderGeometry(0.07, 0.12, 4.15, 8), x: 0, y: 2.075, z: 0, color: '#334155' },
    { geo: new THREE.BoxGeometry(0.95, 0.08, 0.08), x: 0.42, y: 4.18, z: 0, rz: 0.18, color: '#334155' },
    { geo: new THREE.SphereGeometry(0.16, 8, 8), x: 0.84, y: 4.12, z: 0, sy: 0.65, color: '#fde047' }
  ];
  const twinLampParts = [
    { geo: new THREE.CylinderGeometry(0.08, 0.15, 4.45, 8), x: 0, y: 2.225, z: 0, color: '#1e293b' },
    { geo: new THREE.BoxGeometry(2.2, 0.08, 0.08), x: 0, y: 4.52, z: 0, color: '#1e293b' },
    { geo: new THREE.SphereGeometry(0.17, 8, 8), x: -1.04, y: 4.40, z: 0, color: '#fef08a' },
    { geo: new THREE.SphereGeometry(0.17, 8, 8), x: 1.04, y: 4.40, z: 0, color: '#fef08a' }
  ];
  const lanternLampParts = [
    { geo: new THREE.CylinderGeometry(0.075, 0.14, 3.85, 8), x: 0, y: 1.925, z: 0, color: '#27272a' },
    { geo: new THREE.BoxGeometry(0.32, 0.42, 0.32), x: 0, y: 4.02, z: 0, color: '#fef08a' },
    { geo: new THREE.ConeGeometry(0.28, 0.22, 4), x: 0, y: 4.30, z: 0, ry: Math.PI * 0.25, color: '#18181b' }
  ];

  return {
    parkBenchesRustic: mergeOrganicParts(rusticBenchParts),
    parkBenchesModern: mergeOrganicParts(modernBenchParts),
    equestrianTrails: mergeOrganicParts(equestrianParts),
    mossyPaths: mergeOrganicParts(mossyPathParts),
    stoneSteps: mergeOrganicParts(stoneStepsParts),
    streetlightsMountain: mergeOrganicParts(mountainLampParts),
    streetlightsTwin: mergeOrganicParts(twinLampParts),
    streetlightsLantern: mergeOrganicParts(lanternLampParts)
  };
}
