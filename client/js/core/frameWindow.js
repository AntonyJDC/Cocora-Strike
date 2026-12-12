// client/js/core/frameWindow.js
// Tiempo medio de fotograma por ventanas fijas: lo usan la resolución dinámica (resolution.js) y el escalado del
// detalle (detailScaler.js) para decidir con un promedio y no con fotogramas sueltos.

/**
 * @param {number} windowMs largo de cada ventana (ms)
 */
export function createFrameWindow(windowMs) {
  let start = null;
  let sum = 0;
  let frames = 0;
  return {
    /** ¿Ya llegó el primer fotograma? */
    get started() {
      return start !== null;
    },
    /**
     * Suma un fotograma; al cerrarse la ventana devuelve su promedio y empieza otra. Los fotogramas absurdos (pestaña
     * en segundo plano, depurador: ≤ 0 o ≥ 250 ms) no cuentan.
     * @param {number} frameMs duración real del fotograma
     * @param {number} nowMs reloj (performance.now())
     * @returns {number | null} promedio de la ventana (ms), o null si aún no se cierra
     */
    add(frameMs, nowMs) {
      if (start === null) start = nowMs;
      if (frameMs > 0 && frameMs < 250) {
        sum += frameMs;
        frames++;
      }
      if (nowMs - start < windowMs || frames === 0) return null;
      const avg = sum / frames;
      start = nowMs;
      sum = 0;
      frames = 0;
      return avg;
    }
  };
}
