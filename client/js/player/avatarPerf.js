// client/js/player/avatarPerf.js
// Operaciones sin allocaciones ni recompilación de shaders en combate para avatares y armas (player.js).

/** Cuánto se agranda la esfera de la pose de reposo para cubrir cualquier pose (brazos abiertos, tumbado, en caída). */
export const AVATAR_CULL_SPHERE_GROWTH = 1.6;

/**
 * Recorte por encuadre de la malla con piel de un soldado con una esfera fija y holgada (la de la pose de reposo
 * agrandada) en vez de frustumCulled = false: la caja de la malla no sigue la animación, pero esta esfera sí cubre
 * cualquier pose. Así three tampoco la dibuja (ni sube su esqueleto) en el pase principal cuando queda fuera de cámara
 * aunque siga visible para proyectar su sombra; en el pase de sombras se recorta con la cámara del sol.
 * @param {any} mesh SkinnedMesh
 * @param {number} [growth]
 */
export function useAvatarCullSphere(mesh, growth = AVATAR_CULL_SPHERE_GROWTH) {
  // La esfera de la geometría no sirve: la armadura de los modelos de Meshy va escalada (×0.01) y la piel lleva los
  // vértices a su tamaño real con los huesos. Se mide la malla ya con los huesos (pose de reposo), una vez por geometría
  // (todos los soldados del mismo personaje la comparten)
  let base = _skinnedSpheres.get(mesh.geometry);
  if (!base) {
    let top = mesh;
    while (top.parent) top = top.parent;
    top.updateMatrixWorld(true);
    mesh.boundingSphere = null;
    mesh.computeBoundingSphere();
    base = mesh.boundingSphere.clone();
    _skinnedSpheres.set(mesh.geometry, base);
  }
  mesh.boundingSphere = base.clone();
  mesh.boundingSphere.radius *= growth;
  mesh.frustumCulled = true;
}
const _skinnedSpheres = new WeakMap();

/**
 * Orden de dibujo del avatar local mientras se ve entero. Sus materiales son transparentes (para el fundido) y three
 * dibuja lo transparente de lejos a cerca: el río (sin escribir profundidad) iba antes que el personaje, que quedaba
 * pintado encima del agua y parecía flotar sobre ella aunque estuviera sumergido hasta el cuello. Con -1 el avatar va
 * antes que lo demás transparente, escribe su profundidad y el agua tapa lo que queda bajo la superficie (igual que a
 * los demás jugadores, que son opacos). Mientras se funde vuelve al orden normal: lo de atrás se ve a través de él.
 */
export const LOCAL_AVATAR_RENDER_ORDER = -1;

/**
 * Configura una sola vez al instanciar el avatar si sus materiales admitirán fundido de cámara cercana.
 * Evita alternar m.transparent y m.needsUpdate = true en tiempo real durante el combate.
 * @param {THREE.Material[]} materials
 * @param {boolean} isLocal
 * @param {THREE.Object3D} [root] avatar: sus mallas toman LOCAL_AVATAR_RENDER_ORDER
 * @returns {THREE.Mesh[] | null} mallas del fundido (para applyAvatarOpacity, en st.fadeMeshes)
 */
export function prepareAvatarMaterialsForFade(materials, isLocal, root = null) {
  if (!isLocal || !materials) return null;
  for (let i = 0; i < materials.length; i++) {
    const m = materials[i];
    m.transparent = true;
    m.depthWrite = true;
    m.opacity = 1.0;
  }
  if (!root) return null;
  const set = new Set(materials);
  const meshes = [];
  root.traverse((o) => {
    if (o.isMesh && set.has(o.material)) {
      o.renderOrder = LOCAL_AVATAR_RENDER_ORDER;
      meshes.push(o);
    }
  });
  return meshes;
}

/**
 * Aplica opacidad al avatar sin mutar m.transparent ni disparar m.needsUpdate = true (cero recompilación WebGL).
 * Incluye dirty-checking de opacidad para no recorrer materiales cuando alpha no cambia.
 */
export function applyAvatarOpacity(st, materials, weaponMount, healPropVisible, alpha = 1.0, hideWeapon = false) {
  const clamped = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  st.hideWeaponInAds = hideWeapon;
  if (Math.abs(clamped - st.lastAlpha) > 1e-4) {
    st.lastAlpha = clamped;
    for (let i = 0; i < materials.length; i++) {
      materials[i].opacity = clamped;
    }
    const order = clamped >= 0.999 ? LOCAL_AVATAR_RENDER_ORDER : 0;
    if (st.fadeMeshes && st.fadeOrder !== order) {
      st.fadeOrder = order;
      for (let i = 0; i < st.fadeMeshes.length; i++) st.fadeMeshes[i].renderOrder = order;
    }
  }
  if (weaponMount) {
    weaponMount.visible = !hideWeapon && clamped > 0.25 && !healPropVisible;
  }
}

/**
 * Cambia la visibilidad del arma equipada sin usar Object.entries() por frame.
 * Retorna inmediatamente en O(1) si el arma activa no cambió.
 */
export function applyActiveWeaponVisibility(weaponsMap, weaponKeys, currentKey, requestedId) {
  const targetKey = weaponsMap[requestedId] ? requestedId : 'fists';
  if (currentKey === targetKey) return currentKey;
  for (let i = 0; i < weaponKeys.length; i++) {
    const k = weaponKeys[i];
    weaponsMap[k].visible = k === targetKey;
  }
  return targetKey;
}

/**
 * Escribe la posición mundial de la boca del cañón en un objeto/vector reutilizable outTarget,
 * evitando crear literales { x, y, z } en cada disparo.
 * visual: la boca real donde se ve el fogonazo (userData.boreTip, M2 y M249) en vez de muzzleTip, que sigue siendo el
 * origen del disparo; para la trazadora, el humo y la vaina de los demás.
 */
export function readMuzzleWorldPosition(root, weaponsMap, activeWeaponKey, tmpWorldVec, outTarget, fallbackOut, visual = false) {
  const activeMesh = weaponsMap[activeWeaponKey];
  const tip = (visual && activeMesh?.userData?.boreTip) || activeMesh?.userData?.muzzleTip;
  if (tip) {
    root.updateMatrixWorld(true);
    tip.getWorldPosition(tmpWorldVec);
    outTarget.x = tmpWorldVec.x;
    outTarget.y = tmpWorldVec.y;
    outTarget.z = tmpWorldVec.z;
    return outTarget;
  }
  if (fallbackOut && fallbackOut !== outTarget) {
    outTarget.x = fallbackOut.x;
    outTarget.y = fallbackOut.y;
    outTarget.z = fallbackOut.z;
    return outTarget;
  }
  return fallbackOut || outTarget;
}
