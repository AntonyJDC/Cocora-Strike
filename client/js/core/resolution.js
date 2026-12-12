// client/js/core/resolution.js
// Resolución dinámica (equivalente al Render Scale de URP en la beta de Unity). Lógica pura, sin DOM ni THREE:
// recibe el tiempo real de cada fotograma y decide cuándo cambiar el pixelRatio del renderer.
//
// Con vsync a 60 Hz el fotograma dura ~16.7 ms aunque la GPU vaya holgada, así que no se puede medir "margen".
// Por eso baja rápido cuando faltan fotogramas, sube enseguida solo en pantallas de alta frecuencia (fotogramas
// < 14 ms) y, a 60 Hz estables, prueba un escalón hacia arriba cada cierto tiempo. Si al subir vuelve a faltar
// rendimiento, la espera para el siguiente intento se duplica (evita oscilar). Cada cambio redimensiona el canvas,
// así que como mucho hay uno por ventana de medida.

import { createFrameWindow } from './frameWindow.js';

/**
 * @param {{ min: number, max: number, windowMs?: number, slowMs?: number, fastMs?: number,
 *           steadyMs?: number, probeEveryMs?: number, stepDown?: number, stepUp?: number }} opts
 */
export function createResolutionScaler({
  min,
  max,
  windowMs = 2000,
  slowMs = 20,
  fastMs = 14,
  steadyMs = 17.6,
  probeEveryMs = 15000,
  stepDown = 0.1,
  stepUp = 0.05
}) {
  const lo = Math.min(min, max);
  let ratio = max;
  const win = createFrameWindow(windowMs);
  let lastChange = 0;
  let probeWait = probeEveryMs;
  let lastWasProbe = false;

  const clamp = (v) => Math.min(max, Math.max(lo, Math.round(v * 100) / 100));

  return {
    /** pixelRatio actual. */
    get ratio() {
      return ratio;
    },

    /**
     * Registrar un fotograma.
     * @param {number} frameMs duración real del fotograma
     * @param {number} nowMs reloj (performance.now())
     * @returns {number | null} nuevo pixelRatio si hay que cambiarlo, o null
     */
    sample(frameMs, nowMs) {
      if (!win.started) lastChange = nowMs;
      const avg = win.add(frameMs, nowMs);
      if (avg === null) return null;

      let next = ratio;
      if (avg > slowMs) {
        next = ratio - stepDown;
        // Si el último cambio fue un intento de subir y no aguantó, esperar el doble antes de volver a probar
        if (lastWasProbe) probeWait = Math.min(probeWait * 2, 240000);
        lastWasProbe = false;
      } else if (avg < fastMs) {
        next = ratio + stepUp;
        lastWasProbe = false;
      } else if (avg < steadyMs && nowMs - lastChange >= probeWait) {
        next = ratio + stepUp;
        lastWasProbe = true;
      }
      next = clamp(next);
      if (next === ratio) return null;
      ratio = next;
      lastChange = nowMs;
      return ratio;
    }
  };
}
