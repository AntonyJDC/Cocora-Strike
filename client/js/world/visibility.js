// client/js/world/visibility.js
// Dibujar solo lo visible, parte 2: además del recorte por cámara que ya hace three (frustum), se ocultan los
// objetos estáticos que el relieve tapa por completo (horizonCulling.js). Se aplica a bloques de terreno,
// celdas de estructuras fusionadas, lotes de ventanas, edificaciones GLB y bloques de vegetación.
// Los objetos que proyectan sombra no se ocultan cerca del jugador: su sombra puede caer en una zona visible.

import * as THREE from 'three';
import { HorizonCuller } from './horizonCulling.js';

/** Recalcular el recorte por instancia si la cámara se movió/giró más que esto (el margen lo cubre). */
const INSTANCE_CULL_MOVE = 0.5;
const INSTANCE_CULL_TURN_COS = Math.cos((1.2 * Math.PI) / 180);
/**
 * Vegetación: recorrer todas sus instancias visibles con cada giro de 1.2° (casi cada fotograma al apuntar con el ratón)
 * costaba CPU; se recalcula con giros de 4° y un margen angular que los cubre (0.08 rad ≈ 4.6°: unas pocas plantas más
 * en el borde de la pantalla). Las puertas siguen con 1.2° (su esfera no tiene margen angular).
 */
const FOLIAGE_CULL_TURN_COS = Math.cos((4 * Math.PI) / 180);
export const FOLIAGE_CULL_MARGIN = 0.08;
const _frustum = new THREE.Frustum();
const _pv = new THREE.Matrix4();
const _camDir = new THREE.Vector3();

/** Distancia (m) bajo la cual lo que proyecta sombra nunca se oculta (la sombra solar cubre ~56 m). */
export const SHADOW_KEEP_DISTANCE = 90;
/** Altura de la cámara sobre el terreno (m) a partir de la cual no se calcula la oclusión. */
export const HORIZON_MAX_AGL = 80;
/** Direcciones del horizonte (de 128) que se recalculan por fotograma al moverse: el barrido entero, en 4. */
const HORIZON_DIRS_PER_FRAME = 32;
/** Lo más ancho que se registra: un objeto de todo el mapa (agua, puertas instanciadas) no se oculta. */
const MAX_REGISTER_EXTENT = 200;

const _box = new THREE.Box3();
const _eye = new THREE.Vector3();

function toBox(b) {
  return { minX: b.min.x, maxX: b.max.x, minY: b.min.y, maxY: b.max.y, minZ: b.min.z, maxZ: b.max.z };
}

export const visibilityMethods = {
  /** Registra los objetos estáticos del mapa recién construido. */
  buildHorizonCulling(map) {
    this.horizonCuller = new HorizonCuller((x, z) => map.getTerrainHeightAt(x, z), { dirsPerUpdate: HORIZON_DIRS_PER_FRAME });
    /** @type {Array<{ obj: THREE.Object3D, b: any, shadow: boolean, occluded: boolean }>} */
    this.horizonEntries = [];
    this.horizonCulledCount = 0;
    const doorPivots = new Set([...this.doorVisuals.values()].map((d) => d.pivot));
    const register = (obj, shadow) => {
      _box.setFromObject(obj);
      if (_box.isEmpty()) return;
      if (_box.max.x - _box.min.x > MAX_REGISTER_EXTENT || _box.max.z - _box.min.z > MAX_REGISTER_EXTENT) return;
      this.horizonEntries.push({ obj, b: toBox(_box), shadow, occluded: false });
    };
    this.terrainGroup.updateMatrixWorld(true);
    this.structuresGroup.updateMatrixWorld(true);
    for (const o of this.terrainGroup.children) if (o.isMesh && !o.isInstancedMesh) register(o, o.castShadow);
    for (const o of this.structuresGroup.children) {
      if (o.isMesh && !o.isInstancedMesh && !doorPivots.has(o) && o.material?.visible !== false) register(o, o.castShadow);
    }
    for (const m of this.eraModels || []) register(m, true);
    for (const t of this.foliageTiles || []) {
      if (!t.hi.boundingBox) t.hi.computeBoundingBox();
      _box.copy(t.hi.boundingBox).applyMatrix4(t.hi.matrixWorld);
      t.hzBox = toBox(_box);
      t.hzShadow = t.hi.castShadow;
      t.occluded = false;
    }
  },

  /** Muestra todo lo que estaba oculto y olvida el horizonte (se recalcula al volver a bajar). */
  clearHorizonCulling() {
    for (const e of this.horizonEntries || []) {
      if (e.occluded) {
        e.occluded = false;
        e.obj.visible = true;
      }
    }
    for (const t of this.foliageTiles || []) {
      if (t.occluded) {
        t.occluded = false;
        this.applyFoliageTileVisibility(t);
      }
    }
    this.horizonCulledCount = 0;
    this.horizonCuller.eye.x = NaN;
  },

  /** @param {any} b caja @param {boolean} shadow */
  isHorizonCulled(b, shadow) {
    const c = this.horizonCuller;
    if (shadow) {
      const dx = Math.max(b.minX - c.eye.x, 0, c.eye.x - b.maxX);
      const dz = Math.max(b.minZ - c.eye.z, 0, c.eye.z - b.maxZ);
      if (dx * dx + dz * dz < SHADOW_KEEP_DISTANCE * SHADOW_KEEP_DISTANCE) return false;
    }
    return c.isOccluded(b);
  },

  /**
   * Recalcula el horizonte desde la cámara (solo si se movió) y oculta/muestra lo que cambió.
   * @param {THREE.Camera} camera
   */
  updateHorizonCulling(camera) {
    const c = this.horizonCuller;
    if (!c || !camera) return;
    camera.getWorldPosition(_eye);
    // En el avión o en caída libre casi nada queda tapado y el ojo se mueve rápido: se muestra todo
    const agl = this.mapData ? _eye.y - this.mapData.getTerrainHeightAt(_eye.x, _eye.z) : 0;
    if (agl > HORIZON_MAX_AGL) {
      if (this.horizonCulledCount > 0 || Number.isFinite(c.eye.x)) this.clearHorizonCulling();
      return;
    }
    if (!c.update(_eye.x, _eye.y, _eye.z)) return;
    let culled = 0;
    for (const e of this.horizonEntries) {
      const occ = this.isHorizonCulled(e.b, e.shadow);
      if (occ) culled++;
      if (occ !== e.occluded) {
        e.occluded = occ;
        e.obj.visible = !occ;
      }
    }
    for (const t of this.foliageTiles || []) {
      if (!t.hzBox) continue;
      const occ = this.isHorizonCulled(t.hzBox, t.hzShadow);
      if (occ) culled++;
      if (occ !== t.occluded) {
        t.occluded = occ;
        this.applyFoliageTileVisibility(t);
      }
    }
    this.horizonCulledCount = culled;
  }
  ,

  /**
   * Recorte por instancia de la vegetación visible (instanceCulling.js). Solo recalcula si la cámara se movió,
   * giró o cambió de campo de visión, o si algún bloque cambió de visibilidad.
   * @param {THREE.Camera} camera
   */
  updateInstanceCulling(camera) {
    if (!camera || !this.foliageTiles) return;
    camera.updateMatrixWorld();
    camera.getWorldPosition(_eye);
    camera.getWorldDirection(_camDir);
    const pe = camera.projectionMatrix.elements;
    const st = (this._instCull ??= { x: NaN, y: 0, z: 0, dx: 0, dy: 0, dz: 0, p0: 0, p5: 0, dirty: true });
    const sf = (this._foliageCull ??= { x: NaN, y: 0, z: 0, dx: 0, dy: 0, dz: 0, p0: 0, p5: 0, dirty: true });
    const due = (s, turnCos) =>
      s.dirty ||
      (_eye.x - s.x) ** 2 + (_eye.y - s.y) ** 2 + (_eye.z - s.z) ** 2 > INSTANCE_CULL_MOVE * INSTANCE_CULL_MOVE ||
      _camDir.x * s.dx + _camDir.y * s.dy + _camDir.z * s.dz < turnCos ||
      Math.abs(pe[0] - s.p0) > 1e-4 || Math.abs(pe[5] - s.p5) > 1e-4;
    const doDoors = due(st, INSTANCE_CULL_TURN_COS);
    const doFoliage = due(sf, FOLIAGE_CULL_TURN_COS);
    if (!doDoors && !doFoliage) return;
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const snap = { x: _eye.x, y: _eye.y, z: _eye.z, dx: _camDir.x, dy: _camDir.y, dz: _camDir.z, p0: pe[0], p5: pe[5], dirty: false };
    if (doFoliage) {
      Object.assign(sf, snap);
      // Lo de detrás solo se conserva por su sombra: en los teléfonos no la hay (antes, todo a 90 m a la redonda)
      const keep = this.sunLight?.castShadow === false ? 0 : SHADOW_KEEP_DISTANCE;
      for (const t of this.foliageTiles) {
        const split = t.split || 0;
        for (const mesh of [t.hi, t.lo]) {
          const culler = mesh?.userData.culler;
          if (!culler || !mesh.visible) continue;
          const lo = mesh === t.lo;
          culler.cull(_frustum, _eye, mesh.castShadow ? keep : 0, FOLIAGE_CULL_MARGIN, split && lo ? split : 0, split && !lo ? split : Infinity);
        }
      }
    }
    if (doDoors) {
      Object.assign(st, snap);
      this.doorBatcher?.cullFrustum?.(_frustum, _eye, this.qualityPreset?.lowDetail ? 165 : 240);
    }
  },

  /** Algún bloque cambió de visibilidad: su recorte puede ser de otra posición de cámara. */
  markInstanceCullingDirty() {
    if (this._instCull) this._instCull.dirty = true;
    if (this._foliageCull) this._foliageCull.dirty = true;
  }
};
