// client/js/core/matrixPolicy.js
// Menos matrices por fotograma (perfil de una partida con 8 bots: ~2 ms de ~6 ms de CPU iban en updateMatrixWorld).
//
// En three r187 la escena con matrixAutoUpdate (por defecto) se marca sucia en cada render y obliga (force) a recalcular
// la matriz de mundo de TODO lo que cuelga de ella: unos 5.900 objetos, también los ya congelados
// (matrixAutoUpdate = false) y los ocultos. Aquí:
//  - installMatrixPolicy(scene): la escena deja de forzar. Cada objeto recalcula su mundo solo si él o un antepasado
//    cambió (los automáticos cambian siempre; los congelados, al llamar updateMatrix()). Para que eso siga siendo cierto
//    al cambiar de padre, add() y attach() marcan al hijo como sucio (antes lo arreglaba el forzado del fotograma).
//  - freezeMatrices(obj): objeto (o rama) que no se mueve: matriz calculada una vez y ya no se recalcula.
//  - skipMatrixWhileHidden(obj): rama oculta que nadie lee mientras lo está (avión fuera de la ronda, piezas de
//    precalentado): el recorrido de la escena no entra en ella.
//
// Regla para el código nuevo: si un objeto congelado se mueve, llamar a updateMatrix() (o, si se escribe su .matrix a
// mano, poner matrixWorldNeedsUpdate = true).

import * as THREE from 'three';

const baseUpdateMatrixWorld = THREE.Object3D.prototype.updateMatrixWorld;
let installed = false;

/** Parchea add/attach (una vez) para que un hijo nuevo siempre recalcule su matriz de mundo. */
export function installMatrixHooks() {
  if (installed) return;
  installed = true;
  const proto = THREE.Object3D.prototype;
  const add = proto.add;
  proto.add = function (...objects) {
    for (const o of objects) if (o && o.isObject3D) o.matrixWorldNeedsUpdate = true;
    return add.apply(this, objects);
  };
  const attach = proto.attach;
  proto.attach = function (object) {
    // applyMatrix4 no marca la matriz de mundo; sin esto un objeto congelado conservaría la del padre anterior
    if (object && object.isObject3D) object.matrixWorldNeedsUpdate = true;
    return attach.call(this, object);
  };
}

/**
 * La escena deja de forzar el recálculo de todas las matrices en cada fotograma.
 * @param {THREE.Object3D} scene
 */
export function installMatrixPolicy(scene) {
  installMatrixHooks();
  scene.updateMatrix();
  scene.matrixAutoUpdate = false;
  scene.updateMatrixWorld(true);
}

/**
 * Congela la matriz local del objeto (y de toda su rama con subtree) con su transformación actual.
 * @param {THREE.Object3D} obj
 * @param {{ subtree?: boolean }} [opts]
 */
export function freezeMatrices(obj, { subtree = false } = {}) {
  const freeze = (o) => {
    o.updateMatrix(); // también marca matrixWorldNeedsUpdate
    o.matrixAutoUpdate = false;
  };
  if (subtree) obj.traverse(freeze);
  else freeze(obj);
  obj.updateMatrixWorld(true);
  return obj;
}

/**
 * El recorrido de la escena se salta esta rama mientras esté oculta. Al volver a verse se recalcula antes del dibujo
 * (si es automática; si está congelada y se movió oculta, updateMatrix() la marca igual).
 * @param {THREE.Object3D} obj
 */
export function skipMatrixWhileHidden(obj) {
  obj.updateMatrixWorld = function (force) {
    if (!this.visible) return;
    baseUpdateMatrixWorld.call(this, force);
  };
  return obj;
}
