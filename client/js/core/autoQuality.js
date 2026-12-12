// client/js/core/autoQuality.js
// Calidad automática según el equipo y vigilante de rendimiento. Sin THREE ni DOM en la lógica pura (se prueba con
// node:test): classifyGpu decide el preset a partir del nombre real de la GPU, la RAM y los núcleos; createPerfGuard
// detecta en partida que el equipo no llega (FPS bajos con la resolución dinámica ya al mínimo).
//
// Antes todos arrancaban en "alta": un portátil con gráfica integrada y 4 GB recibía sombras de 2048 px, MSAA x4,
// 6 luces y toda la vegetación, y el jugador tenía que saber que existía ?calidad=baja.

/** Orden de los presets de menos a más exigente. */
export const QUALITY_ORDER = Object.freeze(['minima', 'baja', 'media', 'alta']);

/**
 * Preset recomendado para una GPU.
 * @param {string} gpuName renderer de WebGL (UNMASKED_RENDERER_WEBGL si está disponible)
 * @param {number} [memoryGb] navigator.deviceMemory (Chrome/Edge; tope 8; undefined en Firefox/Safari)
 * @param {number} [cores] navigator.hardwareConcurrency
 * @returns {'minima' | 'baja' | 'media' | 'alta'}
 */
export function classifyGpu(gpuName, memoryGb = 8, cores = 4) {
  const r = String(gpuName || '').toLowerCase();
  const mem = Number.isFinite(memoryGb) && memoryGb > 0 ? memoryGb : 8;
  const cpu = Number.isFinite(cores) && cores > 0 ? cores : 4;

  // Sin GPU real (render por software) o equipo muy justo
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(r)) return 'minima';
  if (mem <= 2 || cpu <= 2) return 'minima';

  const intelArc = /intel.*arc|arc\(tm\) a\d/.test(r);
  const integrated =
    !intelArc &&
    /intel|uhd|iris|hd graphics|mali|adreno|powervr|apple gpu|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|radeon r[2-7] graphics/.test(r);
  // Dedicadas de gama de entrada (equivalentes a una integrada moderna)
  const entryDedicated = /\bgt\s?[1-7]\d{2}\b|\bgt\s?10[0-3]0\b|\bmx\s?\d{3}\b|geforce\s?9\d{2}m?\b|radeon hd|\br[57] 2\d{2}\b|quadro [kp]\d{3}\b|gtx\s?(6|7|9)\d{2}m?\b|gtx 1050/.test(r);

  if (integrated) return mem <= 4 || cpu <= 4 ? 'minima' : 'baja';
  if (entryDedicated) return 'baja';
  if (mem <= 4) return 'baja';
  if (/apple m\d/.test(r)) return 'media';
  if (/rtx|gtx\s?16\d{2}|gtx\s?10[6-8]0|rx\s?[5-9]\d{3}|rx\s?(5[7-9]0|6[0-9]0)|radeon pro|arc/.test(r)) return 'alta';
  return 'media';
}

/**
 * ¿Es un teléfono o una tableta? Manda el puntero principal: con ratón o panel táctil (pointer: fine) es un escritorio,
 * aunque la pantalla sea táctil (portátiles con Windows). Con el dedo como puntero principal hace falta además que el
 * sistema sea de móvil: Android, iPhone, iPad (iPadOS se presenta como Mac, pero un Mac no tiene pantalla táctil) o
 * una tableta Android que pide «versión de ordenador» (Chrome lo hace solo en las grandes y dice ser Linux).
 * @param {{ coarse?: boolean, uaMobile?: boolean, ua?: string, maxTouchPoints?: number, platform?: string }} [info]
 */
export function isMobileDevice({ coarse = false, uaMobile, ua = '', maxTouchPoints = 0, platform = '' } = {}) {
  if (!coarse) return false;
  if (uaMobile === true) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(ua)) return true;
  return maxTouchPoints > 1 && /Mac|Linux/.test(`${ua} ${platform}`) && !/Windows|CrOS/.test(ua);
}

/**
 * Lo mismo con la dirección de la página: ?movil (o ?movil=1) lo pone y ?movil=0 lo quita, para probar.
 * @param {{ search?: string, coarse?: boolean, uaMobile?: boolean, ua?: string, maxTouchPoints?: number, platform?: string }} [env]
 */
export function resolveMobile({ search = '', ...device } = {}) {
  const forced = new URLSearchParams(search).get('movil');
  if (forced !== null) return !['0', 'false', 'no'].includes(forced);
  return isMobileDevice(device);
}

let _mobile = null;
/**
 * ¿Este navegador es de un teléfono o una tableta? La misma respuesta para todo: controles táctiles, HUD y sus ajustes
 * (core/mobile.js), calidad gráfica y tope de FPS. Se calcula una vez por carga de la página.
 * @returns {boolean}
 */
export function detectMobile() {
  if (_mobile !== null) return _mobile;
  const nav = /** @type {any} */ (globalThis.navigator || {});
  let coarse = false;
  try {
    coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
  } catch {}
  _mobile = resolveMobile({
    search: globalThis.location?.search || '',
    coarse,
    uaMobile: nav.userAgentData?.mobile,
    ua: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints,
    platform: nav.platform
  });
  return _mobile;
}

/**
 * Gama de la GPU de un teléfono o tableta, para saber con qué nivel empezar (después se mide y el gobernador corrige).
 * Apple no dice el modelo: cualquiera con WebGL 2 de los últimos años mueve la escena entera. Pura: la usan las pruebas.
 * @param {string} gpuName
 * @returns {'alta' | 'media' | 'justa'}
 */
export function classifyMobileGpu(gpuName) {
  const r = String(gpuName || '').toLowerCase();
  if (/apple|immortalis|xclipse/.test(r)) return 'alta';
  const adreno = Number(/adreno[^\d]*(\d{3})/.exec(r)?.[1]);
  if (adreno) return adreno >= 640 && adreno !== 642 && adreno !== 644 ? 'alta' : adreno >= 616 ? 'media' : 'justa';
  const mali = /mali-g(\d{2,3})/.exec(r)?.[1];
  if (mali) {
    const n = Number(mali);
    return n >= 600 || n === 76 || n === 77 || n === 78 ? 'alta' : n >= 57 ? 'media' : 'justa';
  }
  if (/powervr|mali-[t4]/.test(r)) return 'justa';
  return 'media'; // sin nombre (navegador que lo oculta) u otra
}

/** Niveles de teléfono, de menos a más (core/quality.js). */
export const MOBILE_ORDER = Object.freeze(['movil_bajo', 'movil', 'movil_alto']);
const MOBILE_TIER_KEY = 'cocora.movil.nivel';
/** Nivel más alto permitido: el de debajo del que no aguantó una partida (la medida del arranque no lo vuelve a subir). */
const MOBILE_CEILING_KEY = 'cocora.movil.tope';
const GPU_LEVEL_KEY = 'cocora.movil.escalon';

/** Nivel de un teléfono en automático: el que se midió o al que se bajó la última vez; la primera, por su GPU. */
export function readMobileTier() {
  try {
    const saved = globalThis.localStorage?.getItem(MOBILE_TIER_KEY);
    if (MOBILE_ORDER.includes(saved)) return saved;
  } catch {}
  const mem = /** @type {any} */ (globalThis.navigator)?.deviceMemory;
  const i = { justa: 0, media: 1, alta: 2 }[classifyMobileGpu(readGpuName())];
  return MOBILE_ORDER[mem > 0 && mem <= 3 ? Math.min(i, 0) : mem <= 4 ? Math.min(i, 1) : i];
}

/** @param {string} id @param {{ failedAbove?: boolean }} [opts] failedAbove: se bajó en partida porque el de encima no iba fluido */
export function rememberMobileTier(id, { failedAbove = false } = {}) {
  try {
    if (!MOBILE_ORDER.includes(id)) return;
    globalThis.localStorage?.setItem(MOBILE_TIER_KEY, id);
    if (failedAbove) globalThis.localStorage?.setItem(MOBILE_CEILING_KEY, id);
  } catch {}
}

/** El nivel pedido o, si ya se sabe que no aguanta, el tope. */
export function withinMobileCeiling(id) {
  try {
    const top = MOBILE_ORDER.indexOf(globalThis.localStorage?.getItem(MOBILE_CEILING_KEY));
    if (top >= 0 && MOBILE_ORDER.indexOf(id) > top) return MOBILE_ORDER[top];
  } catch {}
  return id;
}

/**
 * Nivel según lo que tarda en dibujar la vista de prueba al arrancar (ms por fotograma, CPU y GPU, con el nivel `current`).
 * Se deja margen: en partida hay además jugadores, animación y red. No sube más de un nivel de una vez.
 * @param {number} ms
 * @param {string} current
 */
export function mobileTierForCost(ms, current) {
  const i = MOBILE_ORDER.indexOf(current);
  if (i < 0 || !(ms > 0)) return current;
  if (ms > 24) return MOBILE_ORDER[Math.max(0, i - (ms > 40 ? 2 : 1))];
  if (ms < 7) return MOBILE_ORDER[Math.min(MOBILE_ORDER.length - 1, i + 1)];
  return current;
}

/**
 * Escalón de GPU con que empieza el gobernador en un teléfono: el de la última partida; la primera vez, a mitad de camino.
 * Sin esto cada partida empezaba al máximo y un teléfono justo iba a tirones hasta que bajaba.
 * @param {number} resolutionSteps escalones de resolución que hay
 */
export function readStartGpuLevel(resolutionSteps) {
  try {
    const raw = globalThis.localStorage?.getItem(GPU_LEVEL_KEY);
    const saved = raw === null || raw === undefined ? NaN : Number(raw);
    if (Number.isInteger(saved) && saved >= 0 && saved <= resolutionSteps) return saved;
  } catch {}
  return Math.round(resolutionSteps * 0.4);
}

/** Recuerda el escalón de resolución al que se llegó (al acabar la partida). */
export function rememberGpuLevel(level, resolutionSteps) {
  try {
    globalThis.localStorage?.setItem(GPU_LEVEL_KEY, String(Math.max(0, Math.min(resolutionSteps, level))));
  } catch {}
}

/**
 * Lee el nombre de la GPU con un contexto WebGL temporal (se libera al momento).
 * @returns {string}
 */
export function readGpuName() {
  try {
    const canvas = document.createElement('canvas');
    const gl = /** @type {WebGLRenderingContext | null} */ (canvas.getContext('webgl2') || canvas.getContext('webgl'));
    if (!gl) return 'software';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '';
  }
}

/**
 * Preset recomendado para este equipo.
 * @returns {'minima' | 'baja' | 'media' | 'alta'}
 */
export function detectAutoQuality() {
  const nav = /** @type {any} */ (globalThis.navigator || {});
  return classifyGpu(readGpuName(), nav.deviceMemory, nav.hardwareConcurrency);
}

/**
 * Vigilante de rendimiento en partida: si tras un periodo de gracia la media de FPS de una ventana queda por debajo
 * de `minFps` con la resolución dinámica ya en su mínimo, avisa UNA vez para bajar la calidad.
 * @param {{ minFps?: number, windowMs?: number, graceMs?: number }} [opts]
 */
export function createPerfGuard({ minFps = 28, windowMs = 8000, graceMs = 15000 } = {}) {
  let start = null;
  let winStart = 0;
  let sum = 0;
  let frames = 0;
  let fired = false;
  return {
    /**
     * @param {number} frameMs duración real del fotograma
     * @param {number} nowMs performance.now()
     * @param {boolean} atMinResolution la resolución dinámica ya no puede bajar más
     * @returns {boolean} true justo cuando hay que degradar
     */
    sample(frameMs, nowMs, atMinResolution) {
      if (fired) return false;
      if (start === null) {
        start = nowMs;
        winStart = nowMs;
      }
      if (nowMs - start < graceMs) {
        winStart = nowMs;
        return false;
      }
      if (frameMs > 0 && frameMs < 500) {
        sum += frameMs;
        frames++;
      }
      if (nowMs - winStart < windowMs || frames === 0) return false;
      const fps = 1000 / (sum / frames);
      winStart = nowMs;
      sum = 0;
      frames = 0;
      if (fps < minFps && atMinResolution) {
        fired = true;
        return true;
      }
      return false;
    },
    /** Reinicia (nueva partida). */
    reset() {
      start = null;
      sum = 0;
      frames = 0;
    }
  };
}
