// client/js/core/detailScaler.js
// Escalones de detalle del gobernador de fotograma (frameGovernor.js), por debajo de los de resolución: antialiasing
// (msaaSamplesFor), radio del pasto, alcance de la vegetación pequeña y distancia a la que los soldados proyectan sombra
// (world.setDetailScale). Lógica pura (sin DOM ni THREE).

/** Escalones de detalle (1 = completo). */
export const DETAIL_LEVELS = Object.freeze([1, 0.75, 0.5, 0.25]);

/**
 * Antialiasing (MSAA) para un escalón de detalle: es el primer recorte (el que más ahorra en gráficas integradas:
 * con 4× el fotograma tardaba más del doble en la medición), luego el pasto y las sombras lejanas.
 * @param {number} detail escalón (DETAIL_LEVELS)
 * @param {number} presetSamples muestras del preset de calidad
 */
export function msaaSamplesFor(detail, presetSamples) {
  if (detail >= 1) return presetSamples;
  if (detail >= 0.75) return Math.min(2, presetSamples);
  return 0;
}
