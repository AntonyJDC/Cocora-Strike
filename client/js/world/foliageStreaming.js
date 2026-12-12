// client/js/world/foliageStreaming.js
// Streaming por distancia de la vegetación y los props instanciados (portado de PropStreamer.cs de la beta en Unity).
// Lógica pura, sin THREE: decide qué bloques se dibujan y con qué nivel de detalle; foliage.js aplica el resultado.
//
// Cada tipo de prop pertenece a un nivel (tier) con su tamaño de bloque y su radio de visión. Los bloques grandes
// tienen radio grande para no multiplicar las llamadas de dibujo; los pequeños (pasto, interiores) solo se dibujan
// cerca. Los árboles altos no desaparecen: pasan a un modelo simplificado (LOD) a partir de lodDistance.

/**
 * @typedef {{ tileSize: number, radius: number, altitudeBoost: boolean, lodDistance?: number, minRadius?: number, phoneLodDistance?: number }} FoliageTier
 * phoneLodDistance: solo en los teléfonos (tightLod), donde los arbustos tienen versión lejana
 */

/** @type {Readonly<Record<string, FoliageTier>>} */
export const FOLIAGE_TIERS = Object.freeze({
  // Pasto alto, espuma y cantos rodados: miden pocos píxeles pasados ~100 m
  ground: Object.freeze({ tileSize: 64, radius: 110, altitudeBoost: false }),
  // Cafetos y helechos: forman los cultivos en terraza, se ven algo más lejos
  shrub: Object.freeze({ tileSize: 96, radius: 180, altitudeBoost: true, lodDistance: 45 }),
  // Coberturas tácticas (muros, sacos, barriles, carretas, cercas, troncos, rocas, arbustos de sigilo):
  // deben verse a distancia de francotirador para que lo que ve el jugador coincida con el servidor
  // (minRadius: con poca calidad tampoco menos de esto; un teléfono vería al rival detrás de un muro que no dibuja)
  cover: Object.freeze({ tileSize: 128, radius: 320, altitudeBoost: true, minRadius: 110, phoneLodDistance: 45 }),
  // Palmas de cera y árboles: siempre visibles, con modelo simple lejos
  tall: Object.freeze({ tileSize: 160, radius: Infinity, altitudeBoost: true, lodDistance: 140 }),
  // Selva de Unity (ceibas, palmas de selva, guadua; ~2 500 triángulos cada una): siempre visibles, pero pasan a su
  // modelo simplificado mucho antes (detalle completo hasta ~120 m)
  forest: Object.freeze({ tileSize: 128, radius: Infinity, altitudeBoost: true, lodDistance: 30 })
});

/** Segundos entre revisiones (como UpdateInterval = 0.25 en PropStreamer.cs). */
export const FOLIAGE_STREAM_INTERVAL = 0.25;

/** Altura sobre el suelo a partir de la cual el radio crece (caída libre, avión). */
const BOOST_START_AGL = 30;
/** Metros de altura que duplican el radio. */
const BOOST_PER_METERS = 100;

/**
 * Factor de ampliación del radio según la altura sobre el suelo: en el avión o en caída libre se ve mucho más lejos.
 * @param {number} heightAboveGround
 */
export function altitudeRadiusScale(heightAboveGround) {
  return 1 + Math.max(0, heightAboveGround - BOOST_START_AGL) / BOOST_PER_METERS;
}

/**
 * Decide si un bloque se dibuja y con qué detalle.
 * @param {FoliageTier} tier
 * @param {number} tileCenterX
 * @param {number} tileCenterZ
 * @param {number} viewerX
 * @param {number} viewerZ
 * @param {number} heightAboveGround
 * @param {number} [qualityScale] escala del preset de calidad (1.0 en alta, 0.5 en baja)
 * @param {number} [farTreeRadius] alcance de los árboles con poca calidad (310 m; 240 en «movil»)
 * @param {number} [tightLod] teléfonos: el detalle completo se decide por el punto más cercano del bloque, con esta escala de
 *   lodDistance. Con el centro más media diagonal (90 m en la selva), los árboles iban enteros hasta ~100 m
 * @returns {0 | 1 | 2} 0 = oculto, 1 = detalle completo, 2 = modelo simplificado (LOD)
 */
export function tileDetailLevel(tier, tileCenterX, tileCenterZ, viewerX, viewerZ, heightAboveGround, qualityScale = 1, farTreeRadius = 310, tightLod = 0) {
  const dx = tileCenterX - viewerX;
  const dz = tileCenterZ - viewerZ;
  const d2 = dx * dx + dz * dz;
  // Medio lado en diagonal: el bloque cuenta como cercano si cualquier parte de él puede estarlo
  const halfDiag = tier.tileSize * 0.7072;
  const boost = tier.altitudeBoost ? altitudeRadiusScale(heightAboveGround) : 1;
  // En calidad baja incluso los árboles lejanos fuera de 310 m se apagan para mantener < 300 draw calls desde el aire
  const baseRadius = qualityScale < 0.65 && !Number.isFinite(tier.radius) ? farTreeRadius : tier.radius;
  if (Number.isFinite(baseRadius)) {
    const scaleFactor = Number.isFinite(tier.radius) ? qualityScale : 1;
    const r = Math.max(baseRadius * scaleFactor, tier.minRadius ?? 0) * boost + halfDiag;
    if (d2 > r * r) return 0;
  }
  const lodDistance = tier.lodDistance ?? (tightLod > 0 ? tier.phoneLodDistance : undefined);
  if (lodDistance !== undefined) {
    if (tightLod > 0) {
      const nx = Math.max(0, Math.abs(dx) - tier.tileSize / 2);
      const nz = Math.max(0, Math.abs(dz) - tier.tileSize / 2);
      const h = Math.max(0, heightAboveGround);
      return nx * nx + nz * nz + h * h > (lodDistance * tightLod) ** 2 ? 2 : 1;
    }
    // El LOD usa distancia 3D: desde el avión los árboles quedan lejos aunque estén justo debajo
    const lr = lodDistance * qualityScale + halfDiag;
    const h = Math.max(0, heightAboveGround);
    if (d2 + h * h > lr * lr) return 2;
  }
  return 1;
}
