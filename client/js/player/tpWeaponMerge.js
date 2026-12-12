// client/js/player/tpWeaponMerge.js
// Las armas de los soldados (tercera persona) en una malla por material. Los modelos traen sueltas las piezas que mueve la
// primera persona (cargador, cerrojo, gatillo, miras…): la M4 son 14 y la AWM 23, casi todas con el mismo material, y cada
// una era una llamada de dibujo por soldado. En tercera persona ninguna se mueve sola.
// Lo fundido se comparte entre todos los soldados. Las miras se funden aparte (siguen marcadas isOptic: el apoyo de la mano
// no las mide). El cuchillo, de tres colores lisos, queda en una malla con el color en los vértices.
// No se funden: lo oculto (fogonazo, silenciador: se enciende aparte), el cohete del RPG (sale del tubo) ni las patas de la M2 (se abren al emplazarla).

import * as THREE from 'three';
import { mergeByMaterial, mergeMeshGeometries } from '../world/modelMerge.js';
import { markSharedCocoraResource } from '../world/cocoraAssets.js';

/** Piezas fundidas, por las geometrías y sitios de las que salen. @type {Map<string, THREE.BufferGeometry>} */
const _merged = new Map();
const _skipSlots = new Set(['hmg_m2']);
/** El cuchillo ya fundido: { geometry, material }. @type {{ geometry: THREE.BufferGeometry, material: THREE.Material } | null} */
let _knife = null;
const _rel = new THREE.Matrix4();
const attributesOf = (g) => Object.keys(g.attributes).sort().map((n) => `${n}${g.attributes[n].itemSize}`).join();

/** Cuchillo o machete sin texturas: tres piezas de color liso en una. */
function mergeKnife(weapon) {
  const meshes = weapon.children.filter((o) => o.isMesh);
  if (meshes.length < 2 || meshes.some((m) => m.material.map || m.children.length)) return false;
  if (!_knife) {
    mergeByMaterial(weapon, { colorToVertex: true, keep: (o) => !(/** @type {any} */ (o).isMesh) });
    const now = weapon.children.filter((o) => o.isMesh);
    if (now.length !== 1) return true;
    _knife = { geometry: now[0].geometry, material: now[0].material };
    markSharedCocoraResource(_knife.geometry);
    markSharedCocoraResource(_knife.material);
    return true;
  }
  for (const m of meshes) m.removeFromParent();
  const mesh = new THREE.Mesh(_knife.geometry, _knife.material);
  mesh.castShadow = meshes[0].castShadow;
  mesh.receiveShadow = meshes[0].receiveShadow;
  weapon.add(mesh);
  return true;
}

/**
 * @template {THREE.Object3D | null} T
 * @param {T} weapon modelo recién creado para un soldado
 * @param {string} slot ranura del arma
 * @returns {T} el mismo objeto
 */
export function mergeHeldWeapon(weapon, slot) {
  if (!weapon || _skipSlots.has(slot)) return weapon;
  if (slot === 'fists' && mergeKnife(weapon)) return weapon;
  // Los nodos a los que apunta el arma (boca, fogonazo…) siguen siendo los suyos
  const referenced = new Set(Object.values(weapon.userData).filter((v) => /** @type {any} */ (v)?.isObject3D));
  /** @type {Map<string, THREE.Mesh[]>} */
  const groups = new Map();
  const visit = (o) => {
    if (o !== weapon && (!o.visible || referenced.has(o) || /^rocketbullet/i.test(o.name))) return;
    if (o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh && !Array.isArray(o.material) && !o.children.length) {
      const key = `${o.material.uuid}|${attributesOf(o.geometry)}|${o.castShadow}|${o.receiveShadow}|${o.renderOrder}|${o.userData.isOptic ? 1 : 0}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    for (const c of o.children) visit(c);
  };
  visit(weapon);
  if (![...groups.values()].some((l) => l.length > 1)) return weapon;
  weapon.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4().copy(weapon.matrixWorld).invert();
  for (const meshes of groups.values()) {
    if (meshes.length < 2) continue;
    const key = meshes.map((m) => `${m.geometry.uuid}:${_rel.multiplyMatrices(toLocal, m.matrixWorld).elements.map((v) => v.toFixed(4)).join(' ')}`).join('|');
    let geometry = _merged.get(key);
    if (!geometry) {
      geometry = mergeMeshGeometries(meshes, toLocal);
      markSharedCocoraResource(geometry);
      _merged.set(key, geometry);
    }
    const [first] = meshes;
    const mesh = new THREE.Mesh(geometry, first.material);
    mesh.name = first.name;
    if (first.userData.isOptic) mesh.userData.isOptic = true;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    for (const m of meshes) {
      // Los grupos que se quedan vacíos tampoco hacen falta
      let p = m.parent;
      m.removeFromParent();
      while (p && p !== weapon && !p.children.length && !referenced.has(p) && !(/** @type {any} */ (p).isMesh)) {
        const up = p.parent;
        p.removeFromParent();
        p = up;
      }
    }
    weapon.add(mesh);
  }
  return weapon;
}
