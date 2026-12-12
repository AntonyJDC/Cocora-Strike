// shared/map/footprint.js
// Desnivel del terreno bajo la huella de una edificación: lo usan las casas destructibles y las estructuras de época
// para buscar un sitio casi plano antes de aplanarlo (levelRectPlatform).

const SAMPLES = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]];

/**
 * Altura mínima y máxima del terreno en las cuatro esquinas y el centro de una caja alineada a ejes.
 * @param {(x: number, z: number) => number} heightAt
 * @param {number} x
 * @param {number} z
 * @param {number} halfX
 * @param {number} halfZ
 * @returns {{ lo: number, hi: number }}
 */
export function footprintHeightRange(heightAt, x, z, halfX, halfZ) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [sx, sz] of SAMPLES) {
    const gy = heightAt(x + sx * halfX, z + sz * halfZ);
    lo = Math.min(lo, gy);
    hi = Math.max(hi, gy);
  }
  return { lo, hi };
}
