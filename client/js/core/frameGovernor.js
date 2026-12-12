// client/js/core/frameGovernor.js
// Gobernador de fotograma: decide cuándo bajar o subir la calidad en partida según el tiempo REAL de los fotogramas y
// distingue si falta CPU o GPU. Sustituyó a la resolución y el detalle dinámicos, que
// solo tenían palancas de GPU: en la Iris Xe el límite suele ser la CPU (llamadas de dibujo, animación) y bajar la
// resolución empeoraba la imagen sin arreglar nada. Lógica pura (sin DOM ni THREE): se prueba con node:test.
//
// - Ventanas de 1 s; el estadístico es la media del tiempo de fotograma sin el 10 % más lento (un pico aislado del
//   recolector no cuenta, y un tope de 45 en una pantalla de 60 Hz, que alterna fotogramas de 16.7 y 33.3 ms, da 22.2).
// - Límite: CPU si la p75 del tiempo de CPU del fotograma (JS + envío al driver) pasa del 75 % de la p75 del fotograma.
// - Baja un escalón si esa media pasa del objetivo +10 % dos ventanas seguidas. Sobra rendimiento cuando llega al
//   objetivo (con vsync los fotogramas son de 16.7 / 33.3 / 50 ms: no pueden quedar "por debajo") y la CPU usa menos del
//   75 % del fotograma, tres ventanas seguidas; entonces se prueba a subir un escalón como mucho cada 8 s. Tras cada
//   cambio, 3 s de espera. Si una subida no aguanta 5 s, la siguiente prueba espera el doble (hasta 4 min).
// - Dos palancas con su escalón: gpu (resolución interna y luego detalle: MSAA, pasto, sombras lejanas de soldados) y
//   cpu (core/perfRelief.js: sombra más espaciada, botín, animación lejana). Falta CPU: se baja la de CPU (bajar la
//   resolución no ayudaría). Falta GPU: la de GPU; si ya no le quedan escalones, la otra. Al subir se deshace lo último.
// - Ninguna palanca cambia la clave de programa de three: nada recompila en partida.
// - Objetivo automático (sin tope de FPS elegido): 60 FPS; si la p75 se queda por encima de 25 ms durante 10 s, pasa a
//   30 (así no hunde la calidad persiguiendo 60 en un equipo que no llega) y vuelve a 60 si va a 60 durante 10 s.

/** p (0..1) de una lista ya ordenada. */
function quantile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

/**
 * @param {{ gpuMax: number, cpuMax: number, capFps?: number, windowMs?: number, cooldownMs?: number,
 *           probeEveryMs?: number, probeFailMs?: number, probeMaxMs?: number, startGpu?: number,
 *           urgentSteps?: number }} opts
 *   urgentSteps: escalones que baja de una vez si el fotograma tarda más de vez y media el objetivo (teléfonos: un escalón
 *   cada pocos segundos dejaba la partida medio minuto a 12 FPS); con él, la espera tras el cambio es la mitad
 *   startGpu: escalón de GPU en que empieza (teléfonos: el de la última vez o el de su gama); si sobra, sube como siempre
 *   capFps: tope elegido (30 a 144) o 0 = automático. Un tope por encima de 60 (pantallas de 120-165 Hz) solo limita el
 *   ritmo: el objetivo de calidad sigue siendo el automático (60, o 30 si no llega), así no se baja la resolución
 *   persiguiendo 120 FPS en un equipo que va bien a 60
 */
export function createFrameGovernor({
  gpuMax,
  cpuMax,
  capFps = 0,
  windowMs = 1000,
  cooldownMs = 3000,
  probeEveryMs = 8000,
  probeFailMs = 5000,
  probeMaxMs = 240000,
  startGpu = 0,
  urgentSteps = 1
}) {
  let frames = [];
  let cpus = [];
  let windowStart = null;
  let slowWindows = 0;
  let exhausted = false; // hace falta bajar y no queda qué
  let fastWindows = 0;
  let lastChange = -Infinity;
  let lastUp = -Infinity;
  let probeWait = probeEveryMs;
  let autoTargetFps = 60;
  let heavySince = null;
  let lightSince = null;
  /** Escalones aplicados, en orden (para deshacer lo último al subir). */
  const firstGpu = Math.max(0, Math.min(gpuMax, Math.round(startGpu) || 0));
  const applied = new Array(firstGpu).fill('gpu');
  const level = { gpu: firstGpu, cpu: 0 };

  /** El tope manda solo hasta 60; por encima, el objetivo automático. */
  const autoTarget = () => capFps <= 0 || capFps > 60;
  const targetFps = () => (autoTarget() ? autoTargetFps : capFps);

  return {
    level,
    get targetMs() {
      return 1000 / targetFps();
    },
    /**
     * No queda nada útil que bajar (core/autoQuality.js: vigilante). También cuando manda la CPU y ya dio todo su alivio,
     * aunque quede resolución: bajarla no ayudaría, y sin decirlo un teléfono lento se quedaba a 15 FPS en su nivel.
     */
    get saturated() {
      return exhausted || (level.gpu >= gpuMax && level.cpu >= cpuMax);
    },
    /** Tope de FPS elegido (0 = automático). */
    setCap(fps) {
      capFps = fps > 0 ? fps : 0;
      slowWindows = fastWindows = 0;
    },
    /** Vuelve a la calidad completa (cambio de calidad, partida nueva). */
    reset() {
      exhausted = false;
      frames = [];
      cpus = [];
      windowStart = null;
      slowWindows = fastWindows = 0;
      level.gpu = level.cpu = 0;
      applied.length = 0;
      probeWait = probeEveryMs;
      lastChange = lastUp = -Infinity;
      heavySince = lightSince = null;
      autoTargetFps = 60;
    },

    /**
     * Registra un fotograma.
     * @param {number} frameMs tiempo real desde el fotograma anterior dibujado
     * @param {number} cpuMs tiempo del hilo principal en ese fotograma (null si no se sabe: se trata como GPU)
     * @param {number} nowMs performance.now()
     * @returns {null | { dir: 'down' | 'up', lever: 'gpu' | 'cpu', limit: 'cpu' | 'gpu' }} cambio a aplicar
     */
    sample(frameMs, cpuMs, nowMs) {
      if (windowStart === null) windowStart = nowMs;
      // Fotogramas absurdos (pestaña en segundo plano, depurador) no cuentan
      if (frameMs > 0 && frameMs < 250) {
        frames.push(frameMs);
        cpus.push(cpuMs ?? 0);
      }
      if (nowMs - windowStart < windowMs || frames.length < 5) return null;
      windowStart = nowMs;
      const f = frames.sort((a, b) => a - b);
      const c = cpus.sort((a, b) => a - b);
      frames = [];
      cpus = [];
      const p75 = quantile(f, 0.75);
      const cpu75 = quantile(c, 0.75);
      // Media sin el 10 % más lento
      const keep = Math.max(1, Math.ceil(f.length * 0.9));
      let sum = 0;
      for (let i = 0; i < keep; i++) sum += f[i];
      const avg = sum / keep;
      const limit = cpu75 > 0.75 * p75 ? 'cpu' : 'gpu';

      // Objetivo automático: 60, o 30 si el equipo no baja de 25 ms en 10 s
      if (autoTarget()) {
        if (p75 > 25) {
          heavySince ??= nowMs;
          if (autoTargetFps === 60 && nowMs - heavySince >= 10000) {
            autoTargetFps = 30;
            slowWindows = fastWindows = 0;
          }
        } else {
          heavySince = null;
        }
        // Sin tope, a 60 FPS de verdad (la p75 en un fotograma de 60 Hz) durante 10 s: vuelve a 60
        if (p75 <= 18) {
          lightSince ??= nowMs;
          if (autoTargetFps === 30 && nowMs - lightSince >= 10000) {
            autoTargetFps = 60;
            slowWindows = fastWindows = 0;
          }
        } else {
          lightSince = null;
        }
      }
      const target = 1000 / targetFps();
      slowWindows = avg > target * 1.1 ? slowWindows + 1 : 0;
      // Llega al objetivo (un margen de 5 % para la cuantización del vsync) con la CPU holgada
      fastWindows = avg <= target * 1.05 && cpu75 < target * 0.75 ? fastWindows + 1 : 0;
      const urgent = urgentSteps > 1 && avg > target * 1.5;
      if (nowMs - lastChange < (urgent ? cooldownMs / 2 : cooldownMs)) return null;

      if (slowWindows >= (urgent ? 1 : 2)) {
        // ¿Bajó justo después de subir? La prueba no aguantó: la siguiente espera el doble
        if (nowMs - lastUp < probeFailMs) probeWait = Math.min(probeMaxMs, probeWait * 2);
        let lever = null;
        if (limit === 'cpu') lever = level.cpu < cpuMax ? 'cpu' : level.gpu < gpuMax && cpu75 < target ? 'gpu' : null;
        else lever = level.gpu < gpuMax ? 'gpu' : level.cpu < cpuMax ? 'cpu' : null;
        slowWindows = 0;
        exhausted = !lever;
        if (!lever) return null;
        const max = lever === 'gpu' ? gpuMax : cpuMax;
        // (de CPU hay tres escalones: de uno en uno)
        for (let n = urgent && lever === 'gpu' ? urgentSteps : 1; n > 0 && level[lever] < max; n--) {
          level[lever]++;
          applied.push(lever);
        }
        // Muy por debajo: los dos alivios a la vez. cpuMs solo cuenta lo de dentro del fotograma, y en un teléfono lento lo de
        // fuera (red, recogida de memoria, composición) hace parecer que espera a la GPU
        if (urgent && lever === 'gpu' && level.cpu < cpuMax) {
          level.cpu++;
          applied.push('cpu');
        }
        lastChange = nowMs;
        return { dir: 'down', lever, limit };
      }
      if (fastWindows) exhausted = false;
      if (fastWindows >= 3 && applied.length && nowMs - lastChange >= probeWait) {
        const lever = applied.pop();
        level[lever]--;
        fastWindows = 0;
        lastChange = lastUp = nowMs;
        return { dir: 'up', lever, limit };
      }
      return null;
    }
  };
}

/**
 * Escalones de GPU: primero la escala interna de `max` a `min` en pasos de `step`, luego el detalle (detailScaler.js:
 * DETAIL_LEVELS 1, 0.75, 0.5, 0.25).
 * @param {number} gpuLevel
 * @param {{ min: number, max: number, step?: number, detailLevels: readonly number[] }} o
 */
export function gpuLeversFor(gpuLevel, { min, max, step = 0.05, detailLevels }) {
  const resSteps = Math.max(0, Math.round((max - min) / step));
  const r = Math.min(gpuLevel, resSteps);
  const scale = Math.max(min, Math.round((max - r * step) * 100) / 100);
  const d = Math.max(0, Math.min(detailLevels.length - 1, gpuLevel - resSteps));
  return { scale, detail: detailLevels[d] };
}

/** Escalones de GPU que hay (resolución + detalle). */
export function gpuLevelCount({ min, max, step = 0.05, detailLevels }) {
  return Math.max(0, Math.round((max - min) / step)) + detailLevels.length - 1;
}
