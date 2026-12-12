// client/js/ui/loadoutPortraits.js
// Retratos para las tarjetas del selector de la sala: cada personaje (con su pose de espera) y cada arma inicial
// (con la apariencia elegida en la armería). Se dibujan una vez con un renderizador WebGL propio y pequeño que se
// libera al terminar; el resultado son imágenes (URL de un Blob), así las tarjetas no mantienen contextos WebGL vivos.
// De uno en uno en los momentos libres de la sala (sin tapar un toque): antes los 20 personajes, los paracaídas y las
// armas iban en un solo fotograma, con su compilación de shaders y la codificación PNG síncrona (toDataURL), y la sala
// quedaba congelada al aparecer. Cada imagen se entrega en cuanto está (onImage).
import * as THREE from 'three';
import { createSoldierPortraitModel } from '../player/soldierAvatar.js';
import { createWeaponVariantMesh } from '../player/weaponVariants.js';
import { createParachutePortraitModel } from '../player/parachuteModel.js';

const CHAR_W = 180;
const CHAR_H = 240;
const WEAPON_W = 200;
const WEAPON_H = 110;
const CHUTE_W = 200;
const CHUTE_H = 180;

/** Espera a un momento libre del hilo principal (o a lo sumo 250 ms). */
const idle = () => new Promise((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(undefined), { timeout: 250 });
  else setTimeout(resolve, 16);
});

/**
 * Dibuja y guarda el lienzo como imagen. Los programas se compilan en paralelo antes (KHR_parallel_shader_compile) y el
 * PNG se codifica fuera del hilo principal (toBlob).
 */
async function shot(renderer, scene, camera, canvas) {
  if (renderer.compileAsync) await renderer.compileAsync(scene, camera);
  renderer.render(scene, camera);
  const blob = await new Promise((resolve) => (canvas.toBlob ? canvas.toBlob(resolve, 'image/png') : resolve(null)));
  return blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
}

async function withRenderer(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#f8fafc', '#3f4a3a', 1.9));
  const key = new THREE.DirectionalLight('#fff4e0', 2.2);
  key.position.set(1.6, 2.8, 2.6);
  scene.add(key);
  const rim = new THREE.DirectionalLight('#9fd3ff', 0.9);
  rim.position.set(-2, 1.5, -2);
  scene.add(rim);
  try {
    return await draw(renderer, scene, canvas);
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/**
 * @param {string[]} ids personajes de shared/loadout.js (los que no tengan modelo se omiten)
 * @param {(id: string, url: string) => void} [onImage] cada retrato en cuanto está
 * @param {{ load?: (id: string) => Promise<void>, release?: (id: string) => void, cancelled?: () => boolean }} [models]
 *   carga el personaje antes de su retrato y lo suelta después si nadie lo lleva; cancelled: deja el resto para otra vez
 * @returns {Promise<Map<string, string>>} id -> URL de la imagen PNG
 */
export async function renderCharacterPortraits(ids, onImage, { load, release, cancelled } = {}) {
  const out = new Map();
  await withRenderer(CHAR_W, CHAR_H, async (renderer, scene, canvas) => {
    const camera = new THREE.PerspectiveCamera(24, CHAR_W / CHAR_H, 0.1, 20);
    // Plano americano: de las rodillas a la cabeza, en tres cuartos
    camera.position.set(1.05, 1.32, 3.1);
    camera.lookAt(0, 1.12, 0);
    for (const id of ids) {
      if (cancelled?.()) break;
      await load?.(id);
      await idle();
      const model = createSoldierPortraitModel(id);
      if (!model) continue;
      model.rotation.y = 0.32;
      scene.add(model);
      const url = await shot(renderer, scene, camera, canvas);
      out.set(id, url);
      scene.remove(model);
      onImage?.(id, url);
      release?.(id);
    }
  });
  return out;
}

/**
 * @param {Array<{ id: string, skin: string }>} weapons ranura del arma y apariencia elegida
 * @param {(id: string, url: string) => void} [onImage]
 * @returns {Promise<Map<string, string>>} id -> URL de la imagen PNG
 */
export async function renderWeaponPortraits(weapons, onImage) {
  const out = new Map();
  await withRenderer(WEAPON_W, WEAPON_H, async (renderer, scene, canvas) => {
    const camera = new THREE.PerspectiveCamera(28, WEAPON_W / WEAPON_H, 0.01, 20);
    for (const { id, skin } of weapons) {
      await idle();
      const mesh = createWeaponVariantMesh(id, skin);
      if (!mesh) continue;
      const holder = new THREE.Group();
      holder.add(mesh);
      const box = new THREE.Box3().setFromObject(mesh);
      mesh.position.sub(box.getCenter(new THREE.Vector3()));
      // De perfil (cañón a la derecha), un poco desde arriba
      holder.rotation.y = Math.PI / 2;
      holder.rotation.z = 0.08;
      const size = box.getSize(new THREE.Vector3()).length() || 0.5;
      camera.position.set(0, size * 0.18, size * 1.05);
      camera.lookAt(0, 0, 0);
      scene.add(holder);
      const url = await shot(renderer, scene, camera, canvas);
      out.set(id, url);
      scene.remove(holder);
      onImage?.(id, url);
    }
  });
  return out;
}

/**
 * Renderiza retratos 3D de los paracaídas GLB para el selector de equipamiento del lobby.
 * @param {string[]} ids
 * @param {(id: string, url: string) => void} [onImage]
 * @returns {Promise<Map<string, string>>}
 */
export async function renderParachutePortraits(ids, onImage) {
  const out = new Map();
  await withRenderer(CHUTE_W, CHUTE_H, async (renderer, scene, canvas) => {
    const camera = new THREE.PerspectiveCamera(34, CHUTE_W / CHUTE_H, 0.1, 30);
    for (const id of ids) {
      await idle();
      const model = createParachutePortraitModel(id);
      if (!model) continue;
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const dim = box.getSize(new THREE.Vector3());
      model.position.sub(center);
      model.rotation.y = 0.48;
      model.rotation.x = 0.14;
      const span = Math.max(dim.x, dim.y, dim.z, 1.0);
      camera.position.set(0, span * 0.12, span * 1.52);
      camera.lookAt(0, 0, 0);
      scene.add(model);
      const url = await shot(renderer, scene, camera, canvas);
      out.set(id, url);
      scene.remove(model);
      onImage?.(id, url);
    }
  });
  return out;
}
