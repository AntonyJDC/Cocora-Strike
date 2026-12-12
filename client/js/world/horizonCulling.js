// client/js/world/horizonCulling.js
// Oclusión por relieve ("horizon culling"): no dibujar lo que tapan las colinas. Como el recorrido de visibilidad
// entre chunks de Minecraft, pero para un valle: desde el ojo se recorre la malla de alturas en N direcciones y
// se guarda, por dirección y distancia, la mayor pendiente del terreno vista hasta ahí (el "horizonte").
// Un objeto está tapado si incluso su punto más visible posible (su altura máxima, a su distancia mínima) queda
// por debajo del horizonte en todas las direcciones que abarca, con margen. Ante la duda, se dibuja.
// Lógica pura (sin THREE): recibe una función de altura del terreno y cajas en coordenadas del mundo.

const TWO_PI = Math.PI * 2;

/**
 * @typedef {{ minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number }} Box
 */

export class HorizonCuller {
  /**
   * @param {(x: number, z: number) => number} heightAt altura del terreno
   * @param {{ dirs?: number, step?: number, maxDist?: number, minDist?: number, slopeMargin?: number,
   *           moveThreshold?: number, dirsPerUpdate?: number, jumpDist?: number }} [opts] dirsPerUpdate: direcciones que se
   *   recalculan en cada llamada (el barrido entero son 23 mil alturas: 2-3 ms de golpe cada 0,75 m andados); mientras dura,
   *   vale el horizonte anterior. Un salto de más de jumpDist m (o el primero) se calcula de una vez
   */
  constructor(heightAt, { dirs = 128, step = 3, maxDist = 540, minDist = 14, slopeMargin = 0.02, moveThreshold = 0.75, dirsPerUpdate = dirs, jumpDist = 6 } = {}) {
    this.heightAt = heightAt;
    this.dirs = dirs;
    this.step = step;
    this.steps = Math.ceil(maxDist / step);
    this.minDist = minDist;
    this.slopeMargin = slopeMargin;
    this.moveThreshold = moveThreshold;
    /** H[d * steps + s]: mayor pendiente (Δy / distancia) del terreno entre el ojo y la distancia s*step */
    this.horizon = new Float32Array(dirs * this.steps);
    this.eye = { x: NaN, y: NaN, z: NaN };
    this.dirsPerUpdate = dirsPerUpdate;
    this.jumpDist = jumpDist;
    /** Barrido a medias: desde dónde se hace y la siguiente dirección (next = dirs: ninguno). Va en _draft */
    this._sweep = { x: 0, y: 0, z: 0, next: dirs };
    this._draft = dirsPerUpdate < dirs ? new Float32Array(this.horizon.length) : this.horizon;
    /** cuántas veces se recalculó (para pruebas y medición) */
    this.updates = 0;
  }

  /**
   * Recalcula el horizonte si el ojo se movió lo suficiente (repartido en varias llamadas con dirsPerUpdate).
   * @returns {boolean} true si hay un horizonte nuevo (hay que reevaluar los objetos)
   */
  update(x, y, z) {
    const e = this.eye;
    const w = this._sweep;
    const { dirs } = this;
    const far2 = (a) => (x - a.x) ** 2 + (y - a.y) ** 2 + (z - a.z) ** 2;
    if (w.next >= dirs) {
      if (far2(e) < this.moveThreshold * this.moveThreshold) return false;
      w.x = x;
      w.y = y;
      w.z = z;
      w.next = 0;
    }
    // (con el ojo sin poner —NaN— la comparación es falsa: de una vez)
    const jumped = !(far2(e) <= this.jumpDist * this.jumpDist);
    if (jumped && w.next > 0) {
      w.x = x;
      w.y = y;
      w.z = z;
      w.next = 0;
    }
    const to = jumped ? dirs : Math.min(dirs, w.next + this.dirsPerUpdate);
    this._sweepDirs(w.next, to);
    w.next = to;
    if (to < dirs) return false;
    e.x = w.x;
    e.y = w.y;
    e.z = w.z;
    [this.horizon, this._draft] = [this._draft, this.horizon];
    this.updates++;
    return true;
  }

  /** Horizonte de las direcciones [from, to) desde el ojo del barrido, en _draft. */
  _sweepDirs(from, to) {
    const { dirs, steps, step, _draft: horizon, heightAt } = this;
    const { x, y, z } = this._sweep;
    for (let d = from; d < to; d++) {
      const a = (d / dirs) * TWO_PI;
      const ux = Math.cos(a);
      const uz = Math.sin(a);
      let best = -Infinity;
      const row = d * steps;
      horizon[row] = -Infinity; // distancia 0: nada tapa
      for (let s = 1; s < steps; s++) {
        const dist = s * step;
        const slope = (heightAt(x + ux * dist, z + uz * dist) - y) / dist;
        if (slope > best) best = slope;
        horizon[row + s] = best;
      }
    }
  }

  /**
   * ¿La caja queda completamente detrás del relieve visto desde el ojo actual?
   * @param {Box} b
   */
  isOccluded(b) {
    const e = this.eye;
    if (!Number.isFinite(e.x)) return false;
    // Distancia horizontal mínima del ojo a la caja
    const cx = Math.max(b.minX, Math.min(b.maxX, e.x));
    const cz = Math.max(b.minZ, Math.min(b.maxZ, e.z));
    const dmin = Math.hypot(cx - e.x, cz - e.z);
    if (dmin < this.minDist) return false;
    // Pendiente del punto más visible posible: el más alto, a la distancia más corta si está sobre el ojo, o a la
    // más larga si está debajo (una pendiente negativa dividida por más distancia queda más arriba)
    const rise = b.maxY - e.y;
    let dmax = 0;
    for (let k = 0; k < 4; k++) {
      const d = Math.hypot((k & 1 ? b.maxX : b.minX) - e.x, (k & 2 ? b.maxZ : b.minZ) - e.z);
      if (d > dmax) dmax = d;
    }
    const objSlope = rise >= 0 ? rise / dmin : rise / dmax;
    // Abanico de direcciones que cubre la caja (relativo a su centro, sin cruzar ±π)
    const center = Math.atan2((b.minZ + b.maxZ) / 2 - e.z, (b.minX + b.maxX) / 2 - e.x);
    let lo = 0;
    let hi = 0;
    for (let k = 0; k < 4; k++) {
      const px = k & 1 ? b.maxX : b.minX;
      const pz = k & 2 ? b.maxZ : b.minZ;
      let off = Math.atan2(pz - e.z, px - e.x) - center;
      if (off > Math.PI) off -= TWO_PI;
      else if (off < -Math.PI) off += TWO_PI;
      if (off < lo) lo = off;
      if (off > hi) hi = off;
    }
    if (hi - lo > Math.PI / 2) return false; // demasiado ancha vista desde aquí
    const { dirs, steps, step, horizon } = this;
    // Solo el terreno que está antes de la caja puede taparla
    const s = Math.min(steps - 1, Math.floor(dmin / step) - 1);
    if (s < 1) return false;
    const toBin = (ang) => ((ang % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI * dirs;
    // Una dirección de margen a cada lado: el horizonte entre dos rayos puede ser más bajo
    const b0 = Math.floor(toBin(center + lo)) - 1;
    const n = Math.ceil(((hi - lo) / TWO_PI) * dirs) + 3;
    let minH = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (((b0 + i) % dirs) + dirs) % dirs;
      const h = horizon[d * steps + s];
      if (h < minH) minH = h;
      if (objSlope >= minH - this.slopeMargin) return false;
    }
    return objSlope < minH - this.slopeMargin;
  }
}
