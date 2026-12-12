// client/js/core/quality.js
// Calidad de render del cliente: configuración del WebGLRenderer (pixelRatio acotado, sRGB, sombras suaves) y
// precalentamiento progresivo de la GPU (shaders + subida de geometrías) para evitar congelones.

import * as THREE from 'three';
import { readRenderBackend } from './renderBackend.js';
import { yieldToMain } from './yieldToMain.js';
import { nextFrame } from './slicedWork.js';
import { detectAutoQuality, detectMobile, readMobileTier, QUALITY_ORDER } from './autoQuality.js';

/** Tope de pixelRatio: por encima de 1.5 el coste de fill-rate no compensa la nitidez. */
export const MAX_PIXEL_RATIO = 1.5;

/**
 * Presupuesto de píxeles INTERNOS de la escena por calidad (megapíxeles). La escala de render es relativa al lienzo:
 * en un monitor 1440p o 4K la misma escala dibujaba 2-4 veces más píxeles que en 1080p y los FPS caían (y con
 * pantallas de 120-165 Hz se nota aún más). Con el tope, la escena cuesta lo mismo en cualquier pantalla y el
 * reescalado con nitidez (upscaler.js) la lleva al tamaño del monitor. 1080p = 2.07 MP.
 */
export const PIXEL_BUDGET_MP = Object.freeze({ minima: 0.75, baja: 1.1, media: 1.9, alta: 2.9, movil_bajo: 0.35, movil: 0.6, movil_alto: 0.9 });

/**
 * Preset con la resolución interna acotada a su presupuesto de píxeles para un lienzo de cssW × cssH a `dpr`.
 * Los límites mínimos bajan en la misma proporción (nunca por debajo de 0.3 de escala). Pura: la usan las pruebas.
 * @template {{ id: string, maxPixelRatio: number, minPixelRatio: number, renderScaleMax: number, renderScaleMin: number }} P
 * @param {P} preset
 * @param {number} cssW
 * @param {number} cssH
 * @param {number} dpr
 * @returns {P}
 */
export function budgetedPreset(preset, cssW, cssH, dpr) {
  const budget = (PIXEL_BUDGET_MP[/** @type {keyof typeof PIXEL_BUDGET_MP} */ (preset.id)] ?? 1.9) * 1e6;
  const css = Math.max(1, cssW * cssH);
  const canvasRatio = canvasPixelRatioFor(preset, dpr, cssW, cssH);
  // Con reescalado: píxeles internos = css · ratio² · escala²
  const scaleCap = Math.sqrt(budget / (css * canvasRatio * canvasRatio));
  const renderScaleMax = Math.max(0.3, Math.min(preset.renderScaleMax, scaleCap));
  const fs = renderScaleMax / preset.renderScaleMax;
  // Sin reescalado (WebGPU): el pixelRatio del lienzo es la resolución interna
  const ratioCap = Math.sqrt(budget / css);
  const maxPixelRatio = Math.max(0.35, Math.min(preset.maxPixelRatio, ratioCap));
  const fr = maxPixelRatio / preset.maxPixelRatio;
  return {
    ...preset,
    renderScaleMax,
    renderScaleMin: Math.max(0.3, Math.min(renderScaleMax, preset.renderScaleMin * fs)),
    maxPixelRatio,
    minPixelRatio: Math.max(0.35, Math.min(maxPixelRatio, preset.minPixelRatio * fr))
  };
}

/**
 * Tope de píxeles del LIENZO (megapíxeles) en las calidades de equipos justos. El mundo ya va acotado (PIXEL_BUDGET_MP),
 * pero el arma en primera persona, el reescalado y la composición van al tamaño del lienzo: en un monitor 4K (8.3 MP) una
 * gráfica integrada en «baja» los dibujaba a 4K nativo. Con el tope el lienzo queda en ~1440p y el navegador lo estira
 * (el HUD es HTML: sigue nítido). Hasta 1440p a DPR 1 no cambia nada; media y alta no tienen tope.
 */
export const CANVAS_BUDGET_MP = Object.freeze({ minima: 2.7, baja: 3.7, movil_bajo: 0.8, movil: 1.1, movil_alto: 1.4 });

/**
 * pixelRatio del lienzo con reescalado (WebGLRenderer): el arma en primera persona y la salida del reescalado se dibujan
 * a esta resolución; la escala interna del mundo (renderScale*, budgetedPreset) es relativa a ella. Pura.
 * @param {{ id?: string, maxPixelRatio: number }} preset
 * @param {number} dpr devicePixelRatio
 * @param {number} [cssW] tamaño de la ventana (CSS px): con él se aplica CANVAS_BUDGET_MP
 * @param {number} [cssH]
 */
export function canvasPixelRatioFor(preset, dpr, cssW = 0, cssH = 0) {
  const ratio = Math.min(dpr || 1, preset.maxPixelRatio);
  const budget = CANVAS_BUDGET_MP[/** @type {keyof typeof CANVAS_BUDGET_MP} */ (preset.id)];
  const css = cssW * cssH;
  if (!budget || !(css > 0)) return ratio;
  return Math.max(0.35, Math.min(ratio, Math.sqrt((budget * 1e6) / css)));
}

/**
 * Lienzo y escala interna de un preset para la ventana actual (al arrancar, al redimensionar y al cambiar la calidad en
 * partida: así el lienzo nunca se queda con el pixelRatio de la calidad anterior). Con reescalado: pixelRatio del lienzo
 * (canvasPixelRatioFor) y escala interna acotada al presupuesto; sin él (WebGPU): el pixelRatio es la resolución interna.
 * Pura: la usan las pruebas.
 * @param {{ id: string, maxPixelRatio: number, minPixelRatio: number, renderScaleMax: number, renderScaleMin: number }} preset
 * @param {number} cssW
 * @param {number} cssH
 * @param {number} dpr
 * @param {boolean} upscaled hay reescalado (WebGLRenderer)
 * @returns {{ pixelRatio: number, renderScale: number }}
 */
export function liveCanvasSettings(preset, cssW, cssH, dpr, upscaled) {
  const fitted = budgetedPreset(preset, cssW, cssH, dpr);
  return upscaled
    ? { pixelRatio: canvasPixelRatioFor(preset, dpr, cssW, cssH), renderScale: fitted.renderScaleMax }
    : { pixelRatio: Math.min(dpr || 1, fitted.maxPixelRatio), renderScale: 1 };
}

/**
 * Presets de calidad (como los Quality Levels de la beta en Unity). Se eligen con ?calidad=minima|baja|media|alta|auto
 * (queda guardado en el navegador) o en Ajustes. Por defecto "auto": se detecta la GPU, la RAM y los núcleos
 * (core/autoQuality.js) y, si en partida el equipo no llega, se recuerda un escalón menos para el próximo arranque.
 * La resolución dinámica se mueve entre minPixelRatio y maxPixelRatio según el tiempo real de cada fotograma.
 * lowDetail: sin pasto cercano, sin sombras de props pequeños y menos decoración (antes: id === 'baja').
 */
// renderScale*: escala de la resolución INTERNA de la escena respecto del canvas (upscaler.js la reescala con
// nitidez); la resolución dinámica se mueve entre esos dos valores. msaaSamples: antialiasing de esa textura.
/** Lo común a los tres niveles de teléfono. */
const MOBILE = Object.freeze({
  mobile: true, lowDetail: true, shadowEvery: 4, minPixelRatio: 0.55, shadowMapSize: 0, antialias: false, terrainPbr: false, cheapMaterials: true,
  upscaleFilter: /** @type {'edge'} */ ('edge'), maxTextureSize: 1024, worldTextureSize: 512, bodyTextureSize: 512, maxAnisotropy: 2
});

export const QUALITY_PRESETS = Object.freeze({
  // Mínima: PC muy modesto o sin GPU real. Sin sombras (una pasada de dibujo menos), resolución interna baja y poca
  // vegetación; el reescalado con nitidez mantiene la imagen limpia.
  // shadowEvery: cada cuántos fotogramas se recalcula el mapa de sombras (el sol no se mueve; solo cambian los
  // personajes y el encuadre centrado en el jugador): 2-3 fotogramas casi no se notan y ahorran esa pasada
  minima: Object.freeze({ id: 'minima', lowDetail: true, shadowEvery: 3, maxPixelRatio: 0.85, minPixelRatio: 0.5, shadowMapSize: 0, antialias: false, renderScaleMax: 0.55, renderScaleMin: 0.42, msaaSamples: 0, foliageScale: 0.3, pointLights: 1, maxAnisotropy: 2 }),
  baja: Object.freeze({ id: 'baja', lowDetail: true, shadowEvery: 3, maxPixelRatio: 1.0, minPixelRatio: 0.6, shadowMapSize: 1024, antialias: false, renderScaleMax: 0.6, renderScaleMin: 0.5, msaaSamples: 0, foliageScale: 0.5, pointLights: 2, maxAnisotropy: 4 }),
  media: Object.freeze({ id: 'media', shadowEvery: 2, maxPixelRatio: 1.25, minPixelRatio: 0.7, shadowMapSize: 2048, antialias: true, renderScaleMax: 0.75, renderScaleMin: 0.55, msaaSamples: 4, foliageScale: 0.85, pointLights: 4, maxAnisotropy: 8 }),
  alta: Object.freeze({ id: 'alta', shadowEvery: 1, maxPixelRatio: MAX_PIXEL_RATIO, minPixelRatio: 0.75, shadowMapSize: 2048, antialias: true, renderScaleMax: 0.85, renderScaleMin: 0.6, msaaSamples: 4, foliageScale: 1.0, pointLights: 6, maxAnisotropy: 16 }),
  // Teléfonos y tabletas (autoQuality.js detectMobile), tres niveles; el de cada equipo se mide al arrancar (readMobileTier,
  // main.js measureMobileTier) y, si en partida no llega, baja solo. En una GPU de teléfono manda la geometría y las llamadas
  // de dibujo más que los píxeles (medido: de 0,9 a 0,2 MP solo ahorra un tercio): lo que más cambia de un nivel a otro es
  // cuánto pasto, vegetación y árboles hay. Comunes (MOBILE): sin sombras ni postproceso, terreno y edificaciones con
  // iluminación barata (core/cheapLighting.js), reescalado que sigue los bordes (upscaleFilter), texturas a 512-1024 px.
  // grass: radio (m), parte de las matas y tarjetas por mata. animScale: distancias del detalle de animación de los demás.
  movil_bajo: Object.freeze({ ...MOBILE, id: 'movil_bajo', maxPixelRatio: 1.0, renderScaleMax: 0.9, renderScaleMin: 0.5, msaaSamples: 0, foliageScale: 0.2, farTreeRadius: 120, treeLod: 0.7, grass: Object.freeze({ radius: 12, density: 0.3, cards: 2 }), pointLights: 1, smokePuffs: 7, particleScale: 0.25, lootDistance: 45, animScale: 0.32, fpsCap: 30 }),
  movil: Object.freeze({ ...MOBILE, id: 'movil', maxPixelRatio: 1.25, renderScaleMax: 0.95, renderScaleMin: 0.5, msaaSamples: 0, foliageScale: 0.3, farTreeRadius: 170, treeLod: 1, grass: Object.freeze({ radius: 20, density: 0.45, cards: 2 }), pointLights: 1, smokePuffs: 9, particleScale: 0.35, lootDistance: 60, animScale: 0.4, fpsCap: 30 }),
  movil_alto: Object.freeze({ ...MOBILE, id: 'movil_alto', maxPixelRatio: 1.5, renderScaleMax: 1.0, renderScaleMin: 0.5, msaaSamples: 2, foliageCoverage: true, foliageScale: 0.4, farTreeRadius: 240, treeLod: 1.4, grass: Object.freeze({ radius: 28, density: 0.75, cards: 2 }), pointLights: 1, smokePuffs: 9, particleScale: 0.35, lootDistance: 75, animScale: 0.55, fpsCap: 60 })
});

const QUALITY_STORAGE_KEY = 'cocora.calidad';
/** Escalón recordado por la calidad automática cuando el equipo no llegó en partida. */
const AUTO_DOWNGRADE_KEY = 'cocora.calidad.auto';
let _autoDetected = null;

/**
 * Elección del jugador: un id de preset o 'auto' (por defecto).
 * @returns {string}
 */
export function readQualityChoice(mobile = detectMobile()) {
  const fromUrl = new URLSearchParams(window.location.search).get('calidad');
  try {
    if (fromUrl === 'auto') window.localStorage.removeItem(QUALITY_STORAGE_KEY);
    else if (fromUrl && QUALITY_PRESETS[fromUrl]) window.localStorage.setItem(QUALITY_STORAGE_KEY, fromUrl);
    const saved = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (saved && QUALITY_PRESETS[saved] && (saved === fromUrl || qualityChoices(mobile).includes(saved))) return saved;
  } catch {
    // almacenamiento no disponible (modo privado): se usa el de la URL o el automático
    if (fromUrl && QUALITY_PRESETS[fromUrl]) return fromUrl;
  }
  return 'auto';
}

/**
 * Calidades que se ofrecen en Ajustes: las de teléfono en teléfonos y tabletas, las de PC en el PC. Una guardada de la otra
 * clase cuenta como automática (?calidad= sí vale para cualquiera).
 * @param {boolean} [mobile]
 * @returns {string[]}
 */
export function qualityChoices(mobile = detectMobile()) {
  return ['auto', ...Object.keys(QUALITY_PRESETS).filter((id) => Boolean(/** @type {any} */ (QUALITY_PRESETS[id]).mobile) === mobile)];
}

/**
 * Preset que corresponde a una elección ('auto' = detectado, o el escalón recordado si en partida no llegó).
 * @param {string} choice
 * @returns {string} id de preset
 */
export function resolveQualityId(choice) {
  if (QUALITY_PRESETS[choice]) return choice;
  // Teléfonos y tabletas: su propia calidad (la GPU sola no lo dice: una Adreno con 8 GB salía en "baja", pensada para
  // un portátil, con sombras y el lienzo a su DPR)
  _autoDetected ??= detectMobile() ? readMobileTier() : detectAutoQuality();
  let id = _autoDetected;
  try {
    const down = window.localStorage.getItem(AUTO_DOWNGRADE_KEY);
    if (down && QUALITY_PRESETS[down] && QUALITY_ORDER.indexOf(down) < QUALITY_ORDER.indexOf(id)) id = down;
  } catch {}
  return id;
}

/** @returns {(typeof QUALITY_PRESETS)[keyof typeof QUALITY_PRESETS]} */
export function readQualityPreset() {
  return QUALITY_PRESETS[resolveQualityId(readQualityChoice())] || QUALITY_PRESETS.media;
}

/**
 * En partida el equipo no llega ni con la resolución al mínimo: con calidad automática se recuerda un escalón menos
 * para el próximo arranque. Con calidad elegida a mano no se toca la elección del jugador.
 * @param {string} currentId preset activo
 * @returns {string | null} preset recordado, o null si no aplica
 */
export function rememberAutoDowngrade(currentId) {
  if (readQualityChoice() !== 'auto') return null;
  const i = QUALITY_ORDER.indexOf(currentId);
  if (i <= 0) return null;
  const next = QUALITY_ORDER[i - 1];
  try {
    window.localStorage.setItem(AUTO_DOWNGRADE_KEY, next);
  } catch {}
  return next;
}

/** Al elegir calidad a mano (o restablecer) se olvida el escalón automático. */
export function clearAutoDowngrade() {
  try {
    window.localStorage.removeItem(AUTO_DOWNGRADE_KEY);
  } catch {}
}

/**
 * Tope del filtrado anisótropo según la calidad. Las texturas lo piden fijo (4 u 8) y three lo acota con
 * capabilities.getMaxAnisotropy(): aquí se acota ese máximo (en gráficas integradas, 8 muestras por lectura de textura
 * en el suelo y las paredes cuestan ancho de banda). Vale para las texturas que se suban desde ahora.
 * @param {any} renderer
 * @param {{ maxAnisotropy?: number }} preset
 */
export function applyAnisotropyCap(renderer, preset) {
  const caps = renderer?.capabilities;
  if (!caps?.getMaxAnisotropy) return;
  caps.__hwMaxAnisotropy ??= caps.getMaxAnisotropy();
  const cap = Math.max(1, Math.min(caps.__hwMaxAnisotropy, preset?.maxAnisotropy ?? caps.__hwMaxAnisotropy));
  caps.getMaxAnisotropy = () => cap;
}

/**
 * Crea el renderer principal y lo inserta en el contenedor. Con WebGL desactivado en Ajustes (o ?render=webgpu) usa
 * WebGPURenderer (experimental: WebGPU si el navegador lo tiene, si no su backend WebGL 2), con los parches de
 * shader portados a TSL.
 * @param {HTMLElement} container
 * @param {{ maxPixelRatio: number, antialias: boolean }} [preset]
 * @returns {Promise<any>} WebGLRenderer o WebGPURenderer
 */
export async function createRenderer(container, preset = QUALITY_PRESETS.alta) {
  let renderer;
  if (readRenderBackend() === 'webgpu') {
    const { WebGPURenderer } = await import('three/webgpu');
    const { installNodePatches } = await import('../world/nodePatches.js');
    renderer = new WebGPURenderer({ antialias: preset.antialias, powerPreference: 'high-performance' });
    await renderer.init();
    installNodePatches(renderer);
    renderer.userData = { backend: renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGPURenderer/WebGL2' };
  } else {
    renderer = new THREE.WebGLRenderer({ antialias: preset.antialias, powerPreference: 'high-performance' });
    renderer.userData = { backend: 'WebGL' };
  }
  // Sin reescalado (WebGPU) el pixelRatio del lienzo es la resolución interna: se acota a su presupuesto de píxeles
  const dpr = window.devicePixelRatio || 1;
  const fitted = renderer.isWebGLRenderer || !('renderScaleMax' in preset) ? preset : budgetedPreset(/** @type {any} */ (preset), window.innerWidth, window.innerHeight, dpr);
  renderer.setPixelRatio(canvasPixelRatioFor(fitted, dpr, window.innerWidth, window.innerHeight));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Sin mapa de sombras en "mínima": se ahorra la pasada de profundidad de toda la escena
  renderer.shadowMap.enabled = (preset.shadowMapSize ?? 2048) > 0;
  // PCF (no PCFSoft): menos muestras por píxel; con la sombra acotada a ~56 m la diferencia casi no se ve
  renderer.shadowMap.type = THREE.PCFShadowMap;
  applyAnisotropyCap(renderer, /** @type {any} */ (preset)); // antes de cargar texturas
  container.appendChild(renderer.domElement);
  return renderer;
}


/**
 * @param {object} deps
 * @param {THREE.WebGLRenderer} deps.renderer
 * @param {THREE.Scene} deps.scene
 * @param {THREE.Camera} deps.camera
 * @param {object} deps.localPlayer LocalPlayerController (escena/cámara del arma en primera persona)
 * @param {object} deps.world VoxelWorld (grupos de terreno, estructuras, vegetación, botín y fauna)
 */
/** Igual que WebGLShadowMap: la sombra se dibuja con la cara opuesta del material. */
const SHADOW_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

/**
 * Material de profundidad que usará la pasada de sombras para este objeto (réplica de getDepthMaterial de three:
 * mismos parámetros de programa, así el programa queda compilado de antemano).
 * @param {THREE.Object3D} object
 * @param {THREE.Material} material
 * @param {Map<number, THREE.MeshDepthMaterial>} shared variantes simples por lado
 */
export function shadowDepthMaterialFor(object, material, shared) {
  const custom = /** @type {any} */ (object).customDepthMaterial;
  if (custom) return custom;
  const m = /** @type {any} */ (material);
  const side = m.shadowSide !== null && m.shadowSide !== undefined ? m.shadowSide : SHADOW_SIDE[m.side];
  const ownVariant = (m.displacementMap && m.displacementScale !== 0) || (m.alphaMap && m.alphaTest > 0) ||
    (m.map && m.alphaTest > 0) || m.alphaToCoverage === true;
  let d;
  if (ownVariant) {
    d = new THREE.MeshDepthMaterial();
    d.alphaMap = m.alphaMap;
    d.alphaTest = m.alphaToCoverage === true ? 0.5 : m.alphaTest;
    d.map = m.map;
    d.displacementMap = m.displacementMap;
    d.displacementScale = m.displacementScale;
    d.displacementBias = m.displacementBias;
  } else {
    d = shared.get(side);
    if (!d) {
      d = new THREE.MeshDepthMaterial();
      shared.set(side, d);
    }
  }
  d.side = side;
  return d;
}

/** ¿Lo dibuja three (malla, línea, puntos, sprite)? */
const isDrawable = (o) => o.isMesh || o.isLine || o.isPoints || o.isSprite;
const _warmViewport = new THREE.Vector4();
const _warmScissor = new THREE.Vector4();
/** Hijos por unidad de compilación del precalentado y objetos a partir de los que un grupo se abre en unidades. */
const WARM_UNIT = 12;
const WARM_UNIT_OBJECTS = 150;
/** Tramo máximo (ms) de compilación antes de ceder el hilo (con la pantalla de carga / por fotograma en juego). */
const WARM_SLICE_MS = 8;
const WARM_FRAME_SLICE_MS = 24;

/**
 * @param {object} deps
 * @param {() => THREE.WebGLRenderTarget | null} [deps.getSceneTarget] dónde se dibuja la escena (textura del
 *   reescalado o null = canvas): cambia la variante de cada shader, así que hay que compilar para ese destino
 * @param {() => Array<{ scene: THREE.Scene, camera: THREE.Camera }>} [deps.extraScenes] otras escenas al canvas
 * @param {() => Array<THREE.Object3D | null | undefined>} [deps.warmGroups] grupos ocultos que la cola de calentamiento
 *   dibuja una vez entera (queueMapWarmUp)
 */
export function createGpuWarmUp({ renderer, scene, camera, localPlayer, world, getSceneTarget, extraScenes, warmGroups }) {
  // Prepara la GPU antes de que algo se vea, para que no se congele el juego la primera vez que se
  // dibuja algo (al saltar del avión se congelaba ~0.8-1 s y al abrir el paracaídas ~0.2 s):
  //  1) warmUpGpu(): compila los shaders de todos los objetos, también de los ocultos (paracaídas,
  //     armas en primera persona). renderer.compile no sube geometría y tarda ~0.1-0.3 s.
  //  2) queueMapWarmUp(): las geometrías del mapa (terreno, estructuras, vegetación), el botín y la
  //     fauna, que desde la cabina del avión no se ven (o están ocultos por distancia), se suben a la
  //     GPU de a pocas por fotograma: en cada fotograma unas cuantas piezas se dibujan aunque estén
  //     fuera de cámara o lejos (quedan recortadas, no se ven). El ritmo se adapta al tiempo de cada
  //     fotograma; en el avión suele terminar en ~1-2 s, en vez de un congelón al saltar.
  // Ritmo adaptativo: si el fotograma va holgado se suben más piezas, si va justo menos
  const WARM_MIN_PER_FRAME = 6;
  const WARM_MAX_PER_FRAME = 48;
  const WARM_TARGET_FRAME_MS = 14;
  // Con la pantalla de carga encima nadie ve los fotogramas: se sube mucho más por fotograma
  const WARM_FAST_MAX_PER_FRAME = 600;
  const WARM_FAST_TARGET_FRAME_MS = 90;
  let warmFast = false;
  let warmPerFrame = 12;
  let warmQueue = [];
  const warmBatch = [];
  const warmForcedVisible = [];

  /**
   * Compila los programas de la escena sin congelar la página: por partes (cediendo el hilo entre una y otra)
   * y en paralelo en el driver (compileAsync / KHR_parallel_shader_compile).
   * @returns {Promise<void>} se resuelve cuando los programas están listos (o a los 8 s, como respaldo)
   */
  async function warmUpGpu() {
    const pending = [];
    // Con la pantalla de carga (modo rápido) se cede solo a la cola de tareas; en la sala o al empezar la partida, hasta el
    // fotograma siguiente (con yieldToMain varios tramos de 8 ms caían en el mismo fotograma: 0.2-0.6 s, tarea 14b)
    // (se mira en cada tramo: setFast puede llegar después de llamar)
    const yieldNow = () => (warmFast ? yieldToMain() : nextFrame());
    // La variante de cada programa depende del destino (canvas sRGB o textura lineal) y de la niebla de la
    // escena: se compila con el destino real y con la escena completa como referencia (luces, niebla).
    const compileOn = (object, cam, target, refScene) => {
      if (!object || !cam) return;
      if (!renderer.compileAsync) {
        renderer.compile(object, cam, refScene);
        return;
      }
      const prev = renderer.getRenderTarget ? renderer.getRenderTarget() : null;
      if (renderer.setRenderTarget) renderer.setRenderTarget(target ?? null);
      try {
        pending.push(renderer.compileAsync(object, cam, refScene)); // aquí se crean los programas
      } finally {
        if (renderer.setRenderTarget) renderer.setRenderTarget(prev);
      }
    };

    // Unidades de trabajo: cada hijo de la escena; los grupos (sin material propio) con muchos objetos se abren hasta
    // dos niveles más y sus hijos van de a WARM_UNIT. Con unidades enteras de 40 hijos (p. ej. todo el botín o la
    // fauna) un solo tramo pasaba de 200 ms al empezar la partida en la Iris Xe (tarea 14b)
    const units = [];
    const heavy = (o) => {
      if (o.children.length > 40) return true;
      let n = 0;
      o.traverse(() => {
        n++;
      });
      return n > WARM_UNIT_OBJECTS;
    };
    const addUnits = (obj, depth) => {
      if (isDrawable(obj) || depth >= 3 || obj.children.length === 0 || !heavy(obj)) {
        units.push([obj]);
        return;
      }
      let chunk = [];
      for (const c of obj.children) {
        if (!isDrawable(c) && c.children.length > 0 && heavy(c)) {
          addUnits(c, depth + 1);
          continue;
        }
        chunk.push(c);
        if (chunk.length >= WARM_UNIT) {
          units.push(chunk);
          chunk = [];
        }
      }
      if (chunk.length) units.push(chunk);
    };
    // Los grupos de calentamiento ya dibujados para este destino no se recorren otra vez (sus programas siguen vivos)
    const warmed = new Set((warmGroups ? warmGroups() : []).filter((g) => g && isWarmed(g)));
    for (const child of scene.children) if (!warmed.has(child)) addUnits(child, 0);
    const sceneTarget = getSceneTarget ? getSceneTarget() : null;
    const withShadows = renderer.isWebGLRenderer && renderer.shadowMap?.enabled;
    // Referencia para compile: la escena de verdad (niebla, entorno; heredados) pero que solo "contiene" sus luces. three
    // recorre entera la escena de referencia en cada compile para juntar las luces: con cientos de unidades eran
    // fotogramas de 0.2-0.3 s al empezar la partida (tarea 14b). Mismas luces = mismos programas.
    const sceneLights = [];
    scene.traverseVisible((o) => {
      if (o.isLight) sceneLights.push(o);
    });
    const lightsRef = Object.create(scene);
    lightsRef.traverseVisible = (fn) => {
      for (let i = 0; i < sceneLights.length; i++) fn(sceneLights[i]);
    };
    const shared = new Map();
    const shadowTarget = withShadows ? new THREE.WebGLRenderTarget(1, 1) : null;
    let sliceStart = performance.now();

    for (const unit of units) {
      for (const object of unit) compileOn(object, camera, sceneTarget, lightsRef);
      // Programas de la pasada de sombras (compile de three no los prepara): por un instante cada objeto que
      // proyecta sombra lleva su material de profundidad, sin niebla y hacia una textura, como en esa pasada.
      if (withShadows) {
        const swapped = [];
        // Lo que no proyecta sombra queda sin material durante esta pasada (compile de three recorre también lo
        // oculto): si no, sus materiales normales se compilaban otra vez sin niebla, una variante que el juego nunca
        // usa (~45 programas de más y varios segundos en la primera visita con la GPU integrada)
        const bare = [];
        for (const root of unit) {
          root.traverse((o) => {
            if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
            if (!o.castShadow || !o.material || Array.isArray(o.material)) {
              if (o.material) bare.push([o, o.material]);
              o.material = null;
              return;
            }
            swapped.push([o, o.material]);
            o.material = shadowDepthMaterialFor(o, o.material, shared);
          });
        }
        if (swapped.length > 0) {
          const fog = scene.fog;
          scene.fog = null;
          try {
            for (const object of unit) compileOn(object, camera, shadowTarget, lightsRef);
          } finally {
            scene.fog = fog;
            for (const [o, m] of swapped) o.material = m;
          }
        }
        for (const [o, m] of bare) o.material = m;
      }
      // Se cede cuando el tramo pasa de WARM_SLICE_MS (unidades pequeñas seguidas van en el mismo tramo)
      if (performance.now() - sliceStart > (warmFast ? WARM_SLICE_MS : WARM_FRAME_SLICE_MS)) {
        await yieldNow();
        sliceStart = performance.now();
      }
    }
    localPlayer.fpRig?.addWarmUpAttachments?.(); // miras y silenciador GLB (ya precargados) para el primer arma con mira
    compileOn(localPlayer.fpRig?.scene, localPlayer.fpRig?.camera, null, localPlayer.fpRig?.scene);
    for (const extra of extraScenes ? extraScenes() : []) compileOn(extra.scene, extra.camera, null, extra.scene);

    // Respaldo: si algún driver no avisa que terminó, a los 8 s se dibuja igual (nunca pantalla en negro)
    let timer = null;
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, 8000); });
    await Promise.race([Promise.all(pending), timeout]);
    clearTimeout(timer);
    shadowTarget?.dispose();
  }

  /**
   * Variante de los programas que importa para los grupos de calentamiento: el destino de la escena (lienzo sRGB o
   * textura lineal del reescalado) y las sombras. Un grupo dibujado para esta variante no se vuelve a dibujar.
   */
  const variantKey = () => `${getSceneTarget?.() ? 'rt' : 'cv'}|${renderer.shadowMap?.enabled ? 's' : '-'}`;
  const isWarmed = (group) => group.userData.warmKey === variantKey();
  /** Aeronave → variante para la que ya se dibujaron sus piezas (aparte de userData: es el grupo de verdad). */
  const aircraftWarmed = new WeakMap();
  /** El grupo ya está dibujado para la variante de ahora (al dibujarlo en la cola o aparte, drawIsolated). */
  function markWarmed(group) {
    group.userData.warmKey = variantKey();
  }

  function queueMapWarmUp() {
    warmQueue = [];
    // Primero (al final de la cola) botín y fauna: son lo que aparece de golpe cerca del aterrizaje. Los lotes de
    // regalos instanciados (world/giftBatch.js) aunque estén vacíos u ocultos: sus programas son propios (instancias)
    for (const group of [world.lootGroup, world.wildlifeGroup]) {
      group.traverse((o) => {
        if (isDrawable(o) && (o.visible || o.isInstancedMesh)) warmQueue.push(o);
      });
    }
    for (const group of [world.terrainGroup, world.structuresGroup]) {
      group.traverseVisible((o) => {
        if (isDrawable(o) && o.frustumCulled) warmQueue.push(o);
      });
    }
    // Vegetación: también los bloques que el streaming tiene apagados y los modelos LOD, para que no haya
    // tirones cuando aparezcan al moverse o al saltar del avión
    for (const t of world.foliageTiles || []) {
      warmQueue.push(t.hi);
      if (t.lo) warmQueue.push(t.lo);
    }
    // Grupos ocultos que solo están para esto (avatares de muestra, player/avatarWarmUp.js): el grupo entero, lo primero
    // que sale de la cola, en UN fotograma (con la pantalla de carga o al empezar). Con ANGLE (D3D11) compilar no basta:
    // el primer dibujo de cada programa aún enlazaba ~100 ms en la Iris Xe (y sube sus texturas). Dentro del grupo todo
    // queda visible y sin recorte por cámara (el grupo sigue oculto): al encenderlo un fotograma se dibuja todo. Con una
    // entrada por malla el grupo entero se dibujaba en cada fotograma de la cola y la carga tardaba ~4 s más.
    // Aeronaves (AC-130 y CH-47 con sus pilotos): cada pieza, una vez por destino. Se ven por primera vez al subir al avión
    // y sus programas (metal estándar, profundidad de los pilotos con piel) se enlazaban en ese fotograma (tarea 14b)
    // Se dan por calentadas cuando sale de la cola su centinela, encolado antes que sus piezas (la cola sale del final):
    // si otra cola reemplaza a esta antes de vaciarse, siguen pendientes. Marca aparte (no en el grupo de verdad)
    for (const rig of Object.values(world.aircraftRigs || {})) {
      const g = rig?.group;
      if (!g || aircraftWarmed.get(g) === variantKey()) continue;
      warmQueue.push({ warmSentinel: g });
      g.traverse((o) => {
        if (isDrawable(o)) warmQueue.push(o);
      });
    }
    // Solo la primera vez para cada destino: al empezar cada partida el grupo entero (22 avatares con sus armas, ~1000
    // llamadas de dibujo) se dibujaba otra vez en el primer fotograma del avión, sin falta (markWarmed)
    for (const group of warmGroups ? warmGroups() : []) {
      if (!group || isWarmed(group)) continue;
      group.userData.isWarmGroup = true;
      group.visible = false; // oculto siempre: solo se enciende el fotograma en que se dibuja
      for (const child of group.children) {
        child.traverse((o) => {
          o.visible = true;
          if (isDrawable(o)) o.frustumCulled = false;
        });
      }
      warmQueue.push(group);
    }
  }

  function beginWarmBatch() {
    warmBatch.length = 0;
    warmForcedVisible.length = 0;
    // warmBatch guarda pares [objeto, frustumCulled previo]
    while (warmBatch.length < warmPerFrame * 2 && warmQueue.length > 0) {
      const o = warmQueue.pop();
      if (o.warmSentinel) {
        aircraftWarmed.set(o.warmSentinel, variantKey()); // sus piezas ya salieron de la cola (dibujadas)
        continue;
      }
      if (!o.parent) continue; // ya no está en la escena
      // Dibujarlo este fotograma aunque esté oculto por distancia (p. ej. botín lejano)
      for (let a = o.parent; a && !a.isScene; a = a.parent) {
        if (!a.visible) {
          a.visible = true;
          warmForcedVisible.push(a);
        }
      }
      // ...y el objeto mismo si está apagado (bloques de vegetación lejanos, modelos LOD)
      if (!o.visible) {
        o.visible = true;
        warmForcedVisible.push(o);
      }
      warmBatch.push(o, o.frustumCulled);
      o.frustumCulled = false;
      if (o.userData.isWarmGroup) markWarmed(o);
    }
  }

  /** Luces de la escena (para varios drawIsolated seguidos sin recorrerla cada vez). */
  function sceneLights() {
    const lights = [];
    scene.traverseVisible((o) => {
      if (o.isLight) lights.push(o);
    });
    return lights;
  }

  /**
   * Escena mínima de los dibujos aislados: copias de las luces de la escena (mismos tipos, sombras y cantidades: mismos
   * programas) y su niebla y entorno, más la copia de la pieza. Recorrer el mapa entero por cada pieza (actualizar
   * matrices, recorte por cámara) costaba más que la pieza.
   * @param {THREE.Object3D[]} lights
   */
  function isoSceneWith(lights) {
    const iso = new THREE.Scene();
    iso.fog = scene.fog;
    iso.environment = scene.environment;
    iso.environmentRotation?.copy?.(scene.environmentRotation);
    for (const l of lights) {
      const c = l.clone(false);
      c.castShadow = l.castShadow;
      c.matrixAutoUpdate = false;
      c.matrixWorld.copy(l.matrixWorld);
      iso.add(c);
    }
    return iso;
  }

  /**
   * Copia de una pieza para la escena mínima: misma geometría y material, en su sitio (con piel: atada al mismo
   * esqueleto, ya colocado), sin recorte por cámara. null si no se dibuja.
   * @param {THREE.Object3D} part
   */
  function proxyOf(part) {
    const o = /** @type {any} */ (part);
    let p = null;
    if (o.isSkinnedMesh) {
      p = new THREE.SkinnedMesh(o.geometry, o.material);
      p.bind(o.skeleton, o.bindMatrix);
      p.bindMode = o.bindMode;
    } else if (o.isMesh) p = new THREE.Mesh(o.geometry, o.material);
    else if (o.isSprite) p = new THREE.Sprite(o.material);
    else if (o.isLine || o.isPoints) p = o.clone(false);
    if (!p) return null;
    p.matrixAutoUpdate = false;
    p.matrixWorldAutoUpdate = false;
    p.matrix.copy(o.matrixWorld);
    p.matrixWorld.copy(o.matrixWorld);
    p.frustumCulled = false;
    p.castShadow = o.castShadow;
    p.receiveShadow = o.receiveShadow;
    p.renderOrder = o.renderOrder;
    return p;
  }

  /**
   * Dibuja una pieza (malla, malla con piel, sprite) sola, ahora, en un píxel del destino real de la escena: una copia
   * suya en una escena mínima con las mismas luces y niebla (mismos programas que en partida), sin rehacer el mapa de
   * sombras y con todo restaurado. Enlaza sus programas y sube sus texturas fuera de la partida (avatares de muestra en
   * la sala, una pieza por momento libre: player/avatarWarmUp.js).
   * @param {THREE.Object3D} part
   * @param {THREE.Object3D[]} [lights] luces de la escena (sceneLights)
   */
  function drawIsolated(part, lights = sceneLights()) {
    if (!renderer.render) return;
    const proxy = proxyOf(part);
    if (!proxy) return;
    const iso = isoSceneWith(lights);
    iso.add(proxy);
    const target = getSceneTarget ? getSceneTarget() : null;
    const prevTarget = renderer.getRenderTarget ? renderer.getRenderTarget() : null;
    const autoClear = renderer.autoClear;
    const scissorTest = renderer.getScissorTest?.();
    const sm = renderer.shadowMap;
    const smAuto = sm?.autoUpdate;
    const smNeeds = sm?.needsUpdate;
    renderer.getViewport?.(_warmViewport);
    renderer.getScissor?.(_warmScissor);
    try {
      if (sm) {
        sm.autoUpdate = false;
        sm.needsUpdate = false;
      }
      renderer.setRenderTarget?.(target);
      renderer.autoClear = false;
      renderer.setViewport?.(0, 0, 1, 1);
      renderer.setScissor?.(0, 0, 1, 1);
      renderer.setScissorTest?.(true);
      renderer.render(iso, camera);
    } finally {
      renderer.setScissorTest?.(Boolean(scissorTest));
      renderer.setScissor?.(_warmScissor);
      renderer.setViewport?.(_warmViewport);
      renderer.setRenderTarget?.(prevTarget);
      renderer.autoClear = autoClear;
      if (sm) {
        sm.autoUpdate = smAuto;
        sm.needsUpdate = smNeeds;
      }
    }
  }

  /**
   * Compila en paralelo (compileAsync) los programas de una pieza para el destino real, sin dibujar: con
   * KHR_parallel_shader_compile el enlace sigue en el controlador y el dibujo posterior (drawIsolated) espera menos.
   * @param {THREE.Object3D} part
   * @param {THREE.Object3D[]} [lights]
   * @returns {Promise<unknown>}
   */
  function compileIsolated(part, lights = sceneLights()) {
    if (!renderer.compileAsync) return Promise.resolve();
    const proxy = proxyOf(part);
    if (!proxy) return Promise.resolve();
    const iso = isoSceneWith(lights);
    const prev = renderer.getRenderTarget ? renderer.getRenderTarget() : null;
    renderer.setRenderTarget?.(getSceneTarget ? getSceneTarget() : null);
    try {
      return renderer.compileAsync(proxy, camera, iso);
    } finally {
      renderer.setRenderTarget?.(prev);
    }
  }

  function adaptWarmRate(frameMs) {
    const target = warmFast ? WARM_FAST_TARGET_FRAME_MS : WARM_TARGET_FRAME_MS;
    const max = warmFast ? WARM_FAST_MAX_PER_FRAME : WARM_MAX_PER_FRAME;
    if (frameMs < target * 0.75) warmPerFrame = Math.min(max, Math.ceil(warmPerFrame * 1.6));
    else if (frameMs > target) warmPerFrame = Math.max(WARM_MIN_PER_FRAME, Math.floor(warmPerFrame * 0.7));
    if (warmPerFrame > max) warmPerFrame = max;
  }

  function endWarmBatch() {
    for (let i = 0; i < warmBatch.length; i += 2) warmBatch[i].frustumCulled = warmBatch[i + 1];
    for (let i = 0; i < warmForcedVisible.length; i++) warmForcedVisible[i].visible = false;
    warmBatch.length = 0;
    warmForcedVisible.length = 0;
  }

  return {
    warmUpGpu,
    queueMapWarmUp,
    markWarmed,
    drawIsolated,
    compileIsolated,
    sceneLights,
    beginWarmBatch,
    adaptWarmRate,
    endWarmBatch,
    /** true mientras quedan piezas del mapa por subir a la GPU */
    isPending: () => warmQueue.length > 0,
    /** Modo rápido mientras la pantalla de carga tapa la escena (lotes grandes por fotograma) */
    setFast: (on) => {
      warmFast = Boolean(on);
    },
    /** Piezas del mapa que faltan por subir a la GPU (progreso de la pantalla de carga) */
    remaining: () => warmQueue.length
  };
}
