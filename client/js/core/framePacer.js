// client/js/core/framePacer.js
// Ritmo del tope de FPS (Ajustes > Límite de FPS) sobre requestAnimationFrame, con cualquier frecuencia de pantalla.
// Lógica pura: se prueba con node:test.
//
// Antes se saltaba un rAF si no habían pasado `tope - 2 ms` desde el último dibujo. En una pantalla de 60 Hz, un tope de
// 45 (22.2 ms) solo dejaba dibujar cada 33.3 ms (30 FPS); en 144 Hz, uno de 60 daba 48. Aquí se lleva una hora límite que
// avanza exactamente el tope en cada dibujo (next += tope) y se dibuja el primer rAF que llega a ella con media vsync de
// margen: la media sale clavada en el tope (en 60 Hz, 45 alterna fotogramas de 16.7 y 33.3 ms). Si se queda muy atrás
// (pestaña en segundo plano, un tirón) se vuelve a sincronizar en vez de dibujar de golpe los atrasados.

/**
 * @param {{ even?: () => boolean }} [opts] even (teléfonos, con «Sincronización con la pantalla»): siempre el mismo número de refrescos por fotograma, aunque la media no
 *   salga clavada en el tope. Un tope de 60 en una pantalla de 90 Hz alternaba fotogramas de 11 y 22 ms; parejo son 45 FPS
 */
export function createFramePacer({ even = () => false } = {}) {
  let next = null;
  let drawn = null;
  let last = null;
  let vsync = 1000 / 60;
  return {
    /** Intervalo de refresco estimado (ms). */
    get vsyncMs() {
      return vsync;
    },
    /**
     * ¿Toca dibujar en este requestAnimationFrame?
     * @param {number} now marca de tiempo del rAF (ms)
     * @param {number} capMs duración del tope (1000 / FPS); 0 = sin tope
     */
    due(now, capMs) {
      // Intervalo de la pantalla: el rAF más corto reciente (suavizado; los saltados por carga no cuentan)
      if (last !== null) {
        const d = now - last;
        if (d > 2 && d < vsync * 1.5) vsync += (d - vsync) * 0.2;
      }
      last = now;
      if (!(capMs > 0)) {
        next = null;
        return true;
      }
      if (even()) {
        next = null;
        // El menor número entero de refrescos que no pasa del tope (con un 8 % de margen: 60 en 62 Hz es uno)
        const n = Math.max(1, Math.ceil(capMs / vsync - 0.08 * (capMs / vsync) - 1e-6));
        if (drawn !== null && now - drawn < (n - 0.5) * vsync) return false;
        drawn = now;
        return true;
      }
      drawn = null;
      if (next === null || now - next > capMs) {
        next = now + capMs;
        return true;
      }
      if (now >= next - vsync / 2) {
        next += capMs;
        return true;
      }
      return false;
    },
    reset() {
      next = drawn = null;
    }
  };
}

/**
 * Tiempo de los fotogramas con el tope de FPS: los rAF saltados suman su tiempo al siguiente dibujado, el de dibujo
 * (dt, acotado a 0.1 s) y el de la simulación (simDt, core/loop.js, acotado a `maxSimDt`): con el tope puesto y pocos
 * FPS la simulación avanza el tiempo real (sin cámara lenta).
 * @param {{ due: (now: number, capMs: number) => boolean }} pacer
 * @param {number} maxSimDt MAX_SIM_FRAME_DT de core/loop.js
 */
export function createCappedClock(pacer, maxSimDt) {
  let dtAcc = 0;
  let simAcc = 0;
  const out = { dt: 0, simDt: 0 };
  return {
    /**
     * @param {number} now marca del rAF (ms)
     * @param {number} dt @param {number} simDt los de este rAF
     * @param {number} capMs tope (0 = sin tope)
     * @param {boolean} [force] dibujar sí o sí (primer fotograma tras un menú)
     * @returns {{ dt: number, simDt: number } | null} null = este rAF no se dibuja
     */
    step(now, dt, simDt, capMs, force = false) {
      if (!(capMs > 0)) {
        dtAcc = simAcc = 0;
        out.dt = dt;
        out.simDt = simDt;
        return out;
      }
      dtAcc += dt;
      simAcc += simDt;
      if (!pacer.due(now, capMs) && !force) return null;
      out.dt = Math.min(dtAcc, 0.1);
      out.simDt = Math.min(simAcc, maxSimDt);
      dtAcc = simAcc = 0;
      return out;
    }
  };
}
