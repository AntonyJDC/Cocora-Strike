// client/js/player/interactProps.js
// Mando de los drones en las manos (primera persona, fpInteract.js): radiocontrol de dos palancas con pantalla y antena,
// procedural y a tamaño real (17 × 10 cm). También el Atlas pequeño que se lanza con las manos (createAtlasMini). Marco local: +X a la derecha, +Y la cara de las palancas, +Z hacia quien lo
// sostiene. Cada mando tiene sus geometrías y materiales (se liberan con disposeDroneController).

import * as THREE from 'three';
import { createCocoraModel } from '../world/cocoraAssets.js';

/**
 * Centro de cada empuñadura (m, marco del mando): donde va el centro de la palma de cada mano; y la punta de cada palanca
 * (donde descansa el pulgar).
 */
export const CONTROLLER_GRIPS = Object.freeze({
  L: Object.freeze([-0.074, -0.018, 0.03]),
  R: Object.freeze([0.074, -0.018, 0.03])
});
export const CONTROLLER_STICKS = Object.freeze({
  L: Object.freeze([-0.042, 0.03, 0.006]),
  R: Object.freeze([0.042, 0.03, 0.006])
});

/** El mando (grupo) con sus piezas. */
export function createDroneController() {
  const body = new THREE.MeshStandardMaterial({ color: '#2b2f34', roughness: 0.62, metalness: 0.08 });
  const trim = new THREE.MeshStandardMaterial({ color: '#4c535b', roughness: 0.45, metalness: 0.35 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#17191c', roughness: 0.9, metalness: 0 });
  const screen = new THREE.MeshBasicMaterial({ color: '#58c4cf' });
  const led = new THREE.MeshBasicMaterial({ color: '#ff5a3c' });
  const g = new THREE.Group();
  g.name = 'fp_drone_controller';
  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = false;
    m.receiveShadow = false;
    m.frustumCulled = false;
    g.add(m);
    return m;
  };
  // Cuerpo y empuñaduras (bajan hacia atrás, donde se cierran los dedos)
  add(new THREE.BoxGeometry(0.15, 0.03, 0.088), body, 0, 0, 0);
  add(new THREE.BoxGeometry(0.152, 0.008, 0.09), trim, 0, 0.017, 0);
  const gripGeo = new THREE.CapsuleGeometry(0.017, 0.05, 4, 10);
  add(gripGeo, rubber, CONTROLLER_GRIPS.L[0], CONTROLLER_GRIPS.L[1], CONTROLLER_GRIPS.L[2], 1.05, 0, 0.12);
  add(gripGeo, rubber, CONTROLLER_GRIPS.R[0], CONTROLLER_GRIPS.R[1], CONTROLLER_GRIPS.R[2], 1.05, 0, -0.12);
  // Palancas (vástago y capuchón)
  const stemGeo = new THREE.CylinderGeometry(0.0045, 0.0045, 0.016, 8);
  const capGeo = new THREE.CylinderGeometry(0.011, 0.01, 0.005, 14);
  for (const s of ['L', 'R']) {
    const p = CONTROLLER_STICKS[s];
    add(stemGeo, trim, p[0], p[1] - 0.009, p[2]);
    add(capGeo, rubber, p[0], p[1], p[2]);
  }
  // Pantalla abatida hacia quien sostiene el mando, con su marco
  add(new THREE.BoxGeometry(0.118, 0.074, 0.008), body, 0, 0.05, -0.048, -0.38, 0, 0);
  add(new THREE.PlaneGeometry(0.104, 0.06), screen, 0, 0.0515, -0.0435, -0.38, 0, 0);
  // Antena y luz de enlace
  add(new THREE.CylinderGeometry(0.0028, 0.0035, 0.1, 6), trim, 0.066, 0.06, -0.04, -0.25, 0, -0.18);
  add(new THREE.SphereGeometry(0.0035, 8, 6), led, -0.06, 0.0205, 0.03);
  g.visible = false;
  return g;
}

/** Libera una vez cada geometría y material de las mallas de `root` (las piezas propias, no compartidas). */
function disposeMeshResources(root) {
  const geos = new Set();
  const mats = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    geos.add(o.geometry);
    mats.add(o.material);
  });
  for (const x of geos) x.dispose();
  for (const x of mats) x.dispose();
}

/** Libera las geometrías y materiales del mando (las compartidas entre piezas una sola vez). */
export function disposeDroneController(g) {
  if (!g) return;
  g.removeFromParent();
  disposeMeshResources(g);
}

/** Ancho del Atlas en las manos (m): el modelo del mundo (1,3 m) a escala, un cuadricóptero de mano. */
export const ATLAS_MINI_SIZE = 0.38;

/**
 * Atlas pequeño para lanzarlo con las manos (fpInteract.js): el modelo del mundo (world/cocoraAssets.js 'dron_atlas',
 * geometría y materiales compartidos: no se liberan) a ATLAS_MINI_SIZE; si no ha cargado, un cuadricóptero sencillo
 * (cuerpo, cuatro brazos y hélices: geometrías propias, se liberan con disposeAtlasMini).
 */
export function createAtlasMini() {
  const g = new THREE.Group();
  g.name = 'fp_atlas_mini';
  const model = createCocoraModel('dron_atlas');
  if (model) {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const k = ATLAS_MINI_SIZE / Math.max(1e-3, size.x, size.z);
    model.scale.multiplyScalar(k);
    model.position.y -= ((box.min.y + box.max.y) / 2) * k;
    model.traverse((o) => {
      if (o.isMesh) {
        o.frustumCulled = false;
        o.castShadow = false;
      }
    });
    g.add(model);
  } else {
    const dark = new THREE.MeshStandardMaterial({ color: '#2f3338', roughness: 0.55, metalness: 0.2 });
    const prop = new THREE.MeshStandardMaterial({ color: '#15171a', roughness: 0.8 });
    const add = (geo, mat, x, y, z, ry = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      m.frustumCulled = false;
      g.add(m);
    };
    add(new THREE.BoxGeometry(0.11, 0.045, 0.16), dark, 0, 0, 0);
    const arm = new THREE.BoxGeometry(0.3, 0.018, 0.024);
    add(arm, dark, 0, 0, 0, Math.PI / 4);
    add(arm, dark, 0, 0, 0, -Math.PI / 4);
    const rotor = new THREE.CylinderGeometry(0.07, 0.07, 0.004, 16);
    for (const [x, z] of [[0.105, 0.105], [-0.105, 0.105], [0.105, -0.105], [-0.105, -0.105]]) add(rotor, prop, x, 0.018, z);
    g.userData.ownGeometry = true;
  }
  g.visible = false;
  return g;
}

/** Quita el Atlas de la vista; libera lo propio (el cuadricóptero de respaldo), no lo compartido del modelo del mundo. */
export function disposeAtlasMini(g) {
  if (!g) return;
  g.removeFromParent();
  if (!g.userData.ownGeometry) return;
  disposeMeshResources(g);
}
