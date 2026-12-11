// client/js/world/openingsAssets.js
// Carga local 100 % offline-first de los 11 modelos GLB de ventanas y 6 modelos GLB de puertas ("Elementos 3D/"),
// empaquetados con dos atlas de texturas compartidos (windows_atlas.jpg y doors_atlas.jpg) para mantener
// el presupuesto estricto de draw calls y blindar los 30+ FPS en GPU integrada.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WINDOW_GLB_STYLES, DOOR_GLB_STYLES } from '/shared/map/openingStyles.js';
import { MODEL_TEX, buildColonialWindowGroup } from '/Modelos%203D/cocoraModels.js';
import { markSharedCocoraResource } from './cocoraAssets.js';
import { shrinkTexture, textureLimitFor } from '../core/textureBudget.js';

const BASE = '/assets/models/';

let _gltfLoader = null;
let _texLoader = null;

const _windowGeos = new Map(); // styleId -> BufferGeometry normalizada [-0.5..0.5]^3
const _doorGeos = new Map(); // styleId -> BufferGeometry con bisagra X=[0..1], Y=[0..1], Z=[-0.5..0.5]
let _windowAtlasMat = null;
let _doorAtlasMat = null;
let _preloaded = false;

function gltfLoader() {
  _gltfLoader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return _gltfLoader;
}

function texLoader() {
  _texLoader ??= new THREE.TextureLoader();
  return _texLoader;
}

function copyAttrFloat(attr) {
  const arr = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) {
    for (let c = 0; c < attr.itemSize; c++) {
      arr[i * attr.itemSize + c] = attr.getComponent(i, c);
    }
  }
  return new THREE.BufferAttribute(arr, attr.itemSize);
}

/**
 * Extrae y fusiona todas las primitivas de un GLB en una sola BufferGeometry limpia con normales suaves.
 * @param {THREE.Object3D} root
 * @param {'unitCenter' | 'unitHinge'} clampMode
 */
export function extractNormalizedOpeningGeometry(root, clampMode) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const src = o.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', copyAttrFloat(src.attributes.position));
    if (src.attributes.normal) {
      g.setAttribute('normal', copyAttrFloat(src.attributes.normal));
    }
    g.setAttribute(
      'uv',
      src.attributes.uv
        ? copyAttrFloat(src.attributes.uv)
        : new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2)
    );
    if (src.index) g.setIndex(Array.from(src.index.array));
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    parts.push(g);
  });

  if (parts.length === 0) return null;
  const allIndexed = parts.every((p) => Boolean(p.index));
  const merged =
    parts.length === 1
      ? parts[0]
      : mergeGeometries(allIndexed ? parts : parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  if (!merged) return null;

  // Garantizar encaje matemático exacto al milímetro en Box3 (cero desbordamiento de vano o bisagra)
  merged.computeBoundingBox();
  const bb = merged.boundingBox;
  const dx = Math.max(1e-5, bb.max.x - bb.min.x);
  const dy = Math.max(1e-5, bb.max.y - bb.min.y);
  const dz = Math.max(1e-5, bb.max.z - bb.min.z);
  const pos = merged.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (clampMode === 'unitCenter') {
      pos.setXYZ(i, (x - bb.min.x) / dx - 0.5, (y - bb.min.y) / dy - 0.5, (z - bb.min.z) / dz - 0.5);
    } else {
      pos.setXYZ(i, (x - bb.min.x) / dx, (y - bb.min.y) / dy, (z - bb.min.z) / dz - 0.5);
    }
  }
  pos.needsUpdate = true;
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  markSharedCocoraResource(merged);
  return merged;
}

async function loadSharedAtlasMaterial(relUrl, roughness, metalness) {
  const tex = await texLoader().loadAsync(BASE + relUrl);
  // Calidad «movil»: el atlas a 1024 px como mucho (core/textureBudget.js)
  await shrinkTexture(tex, textureLimitFor(relUrl));
  // Los UV de los GLB usan convención glTF (origen superior izquierdo: flipY = false)
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  markSharedCocoraResource(tex);
  const microBump = MODEL_TEX.cedarPlanksBump ? MODEL_TEX.cedarPlanksBump([3, 3]) : null;
  if (microBump) markSharedCocoraResource(microBump);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex,
    bumpMap: microBump,
    bumpScale: 0.032,
    emissive: 0x181009,
    emissiveIntensity: 0.06,
    roughness,
    metalness
  });
  markSharedCocoraResource(mat);
  return mat;
}

/** Precarga en paralelo las 11 ventanas GLB, las 6 puertas GLB y sus dos atlas locales (sin CDN). */
export async function preloadOpeningsAssets() {
  if (_preloaded) return;
  _preloaded = true;

  const jobs = [
    loadSharedAtlasMaterial('windows/windows_atlas.jpg', 0.74, 0.05)
      .then((m) => {
        _windowAtlasMat = m;
      })
      .catch((err) => console.warn('[openingsAssets] atlas ventanas no disponible:', err?.message || err)),
    loadSharedAtlasMaterial('doors/doors_atlas.jpg', 0.7, 0.08)
      .then((m) => {
        _doorAtlasMat = m;
      })
      .catch((err) => console.warn('[openingsAssets] atlas puertas no disponible:', err?.message || err)),
    ...WINDOW_GLB_STYLES.map(async (id) => {
      if (_windowGeos.has(id)) return;
      try {
        const gltf = await gltfLoader().loadAsync(`${BASE}windows/${id}.glb`);
        const geo = extractNormalizedOpeningGeometry(gltf.scene, 'unitCenter');
        if (geo) _windowGeos.set(id, geo);
      } catch (err) {
        console.warn(`[openingsAssets] ventana ${id} no disponible:`, err?.message || err);
      }
    }),
    ...DOOR_GLB_STYLES.map(async (id) => {
      if (_doorGeos.has(id)) return;
      try {
        const gltf = await gltfLoader().loadAsync(`${BASE}doors/${id}.glb`);
        const geo = extractNormalizedOpeningGeometry(gltf.scene, 'unitHinge');
        if (geo) _doorGeos.set(id, geo);
      } catch (err) {
        console.warn(`[openingsAssets] puerta ${id} no disponible:`, err?.message || err);
      }
    })
  ];

  await Promise.all(jobs);
}

/**
 * Registra manualmente geometrías/materiales de aberturas (útil en pruebas sin navegador con NodeIO).
 */
export function registerPreloadedOpeningsForTest({ windowGeos, doorGeos, windowMat, doorMat }) {
  if (windowMat) _windowAtlasMat = windowMat;
  if (doorMat) _doorAtlasMat = doorMat;
  if (windowGeos) {
    for (const [k, v] of Object.entries(windowGeos)) _windowGeos.set(k, v);
  }
  if (doorGeos) {
    for (const [k, v] of Object.entries(doorGeos)) _doorGeos.set(k, v);
  }
  _preloaded = true;
}

/**
 * Devuelve el mapa de prototipos de puertas GLB cargados (bisagra X=0) para DoorBatcher, o null si aún no cargaron.
 */
export function getLoadedDoorPrototypes(sharedMaterials, sharedGeometries) {
  if (!_doorAtlasMat || _doorGeos.size === 0) return null;
  if (sharedMaterials) sharedMaterials.add(_doorAtlasMat);
  const out = new Map();
  for (const [id, geo] of _doorGeos.entries()) {
    if (sharedGeometries) sharedGeometries.add(geo);
    out.set(id, { geo, mat: _doorAtlasMat });
  }
  return out;
}

/**
 * Construye el grupo de una ventana ajustada estrictamente al vano (wData.width x wData.height x <= 0.24 m),
 * combinando las ventanas coloniales acristaladas existentes con las 11 variantes GLB optimizadas.
 */
export function buildFittedWindowGroup(wData, fallbackFrameHex, sharedMaterials) {
  const style = wData.style;
  if (style && style !== 'colonial_glass' && _windowAtlasMat && _windowGeos.has(style)) {
    if (sharedMaterials) sharedMaterials.add(_windowAtlasMat);
    const srcGeo = _windowGeos.get(style);
    // Clonar geometría (~400 tris) porque WindowBatcher la transforma al mundo y llama a dispose() sobre la pieza temporal
    const g = srcGeo.clone();
    const depth = Math.min(0.22, wData.depth || 0.22);
    g.scale(wData.width, wData.height, depth);

    const mesh = new THREE.Mesh(g, _windowAtlasMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.userData.noCameraBlock = true;

    const wg = new THREE.Group();
    wg.position.set(wData.x, wData.y + wData.height * 0.5, wData.z);
    if (typeof wData.rotY === 'number') {
      wg.rotation.y = wData.rotY;
    } else if (wData.axis === 'x') {
      wg.rotation.y = Math.PI * 0.5;
    }
    wg.add(mesh);
    return { group: wg, isGlbVariant: true };
  }

  return buildColonialWindowGroup(wData, fallbackFrameHex);
}
