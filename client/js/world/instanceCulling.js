// client/js/world/instanceCulling.js
// Recorte por instancia para los bloques de vegetación: three recorta un InstancedMesh entero o nada, así que si
// un bloque se ve en parte se dibujan todas sus plantas (44-66 % de los triángulos de vegetación caían fuera de
// cámara). Aquí las instancias visibles se compactan al inicio del buffer y se ajusta `count`; el shader no
// cambia (el viento sigue leyendo instanceMatrix). Lo que proyecta sombra cerca nunca se recorta.

import * as THREE from 'three';

const _m = new THREE.Matrix4();
const _s = new THREE.Sphere();

export class InstanceCuller {
  /** @param {THREE.InstancedMesh} mesh ya llena (matrices y colores definitivos) */
  constructor(mesh) {
    this.mesh = mesh;
    this.total = mesh.count;
    this.srcMatrices = mesh.instanceMatrix.array.slice(0, this.total * 16);
    this.srcColors = mesh.instanceColor ? mesh.instanceColor.array.slice(0, this.total * 3) : null;
    const geo = mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    // Esfera de cada instancia en coordenadas del mundo (los bloques son estáticos)
    this.spheres = new Float32Array(this.total * 4);
    mesh.updateMatrixWorld();
    for (let i = 0; i < this.total; i++) {
      _m.fromArray(this.srcMatrices, i * 16).premultiply(mesh.matrixWorld);
      _s.copy(geo.boundingSphere).applyMatrix4(_m);
      this.spheres.set([_s.center.x, _s.center.y, _s.center.z, _s.radius], i * 4);
    }
    /** índices visibles en el último recorte (para no re-subir si no cambió nada) */
    this.lastVisible = new Int32Array(this.total);
    this.lastCount = this.total;
    for (let i = 0; i < this.total; i++) this.lastVisible[i] = i;
    this._scratch = new Int32Array(this.total);
  }

  /**
   * @param {THREE.Frustum} frustum de la cámara
   * @param {{ x: number, y: number, z: number }} eye
   * @param {number} keepDistance instancias más cercanas que esto se dibujan siempre (sombras)
   * @param {number} margin metros extra + margin*distancia (giros de cámara entre recortes, viento)
   * @param {number} [from] solo las que estén al menos a esto (m, en planta)…
   * @param {number} [to] …y a menos de esto (teléfonos: el mismo bloque con su modelo entero cerca y el sencillo lejos)
   * @returns {boolean} true si cambió el conjunto visible
   */
  cull(frustum, eye, keepDistance, margin = 0.03, from = 0, to = Infinity) {
    const from2 = from * from;
    const to2 = to * to;
    const { spheres, total, _scratch: vis } = this;
    const planes = frustum.planes;
    const keep2 = keepDistance * keepDistance;
    let n = 0;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const x = spheres[o];
      const y = spheres[o + 1];
      const z = spheres[o + 2];
      const dx = x - eye.x;
      const dy = y - eye.y;
      const dz = z - eye.z;
      const flat2 = dx * dx + dz * dz;
      if (flat2 < from2 || flat2 >= to2) continue;
      const d2 = dx * dx + dy * dy + dz * dz;
      let inside = d2 < keep2;
      if (!inside) {
        const r = spheres[o + 3] + 1 + margin * Math.sqrt(d2);
        inside = true;
        for (let p = 0; p < 6; p++) {
          const pl = planes[p];
          if (pl.normal.x * x + pl.normal.y * y + pl.normal.z * z + pl.constant < -r) {
            inside = false;
            break;
          }
        }
      }
      if (inside) vis[n++] = i;
    }
    let same = n === this.lastCount;
    for (let k = 0; same && k < n; k++) same = vis[k] === this.lastVisible[k];
    if (same) return false;
    this.apply(vis, n);
    return true;
  }

  /** Dibuja todas las instancias (sin recorte). */
  restore() {
    const all = new Int32Array(this.total);
    for (let i = 0; i < this.total; i++) all[i] = i;
    let same = this.lastCount === this.total;
    for (let k = 0; same && k < this.total; k++) same = this.lastVisible[k] === k;
    if (!same) this.apply(all, this.total);
  }

  apply(indices, n) {
    const mesh = this.mesh;
    const dst = mesh.instanceMatrix.array;
    for (let k = 0; k < n; k++) dst.set(this.srcMatrices.subarray(indices[k] * 16, indices[k] * 16 + 16), k * 16);
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (this.srcColors && mesh.instanceColor) {
      const c = mesh.instanceColor.array;
      for (let k = 0; k < n; k++) c.set(this.srcColors.subarray(indices[k] * 3, indices[k] * 3 + 3), k * 3);
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, n * 3);
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.count = n;
    this.lastVisible.set(indices.subarray(0, n));
    this.lastCount = n;
  }
}
