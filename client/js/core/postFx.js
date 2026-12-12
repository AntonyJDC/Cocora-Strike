// client/js/core/postFx.js
// Postproceso con pmndrs/postprocessing (docs/superpowers/specs/2026-12-11-postproceso-design.md), solo con el
// renderizador WebGL y en calidades media y alta. Se encaja en el reescalado de core/upscaler.js: la escena se sigue
// dibujando en su textura (resolución interna con MSAA) y, en lugar del pase de reescalado, un solo EffectPass a pantalla
// que la lee directamente: la nitidez RCAS de FSR 1 que antes hacía el reescalado (RcasEffect, primero: lee los vecinos de
// la entrada, así que tiene que ver el mismo color que el píxel central), el brillo (BloomEffect, solo lo muy brillante:
// fuego, explosiones, fogonazos, sol, luces) y el «look» (un poco más de saturación y contraste, y una viñeta suave en las
// esquinas).
// Sin EffectComposer: copiaba antes la escena a un búfer de media precisión del tamaño del canvas (con otro de repuesto), y
// el brillo partía de esa copia. En 4K eran 8,3 MP por pase y ~200 MB para una escena que se dibuja a 1,9 MP. Ahora el brillo
// sale de la escena a la mitad de su tamaño (bloomSize) y no hay ningún búfer del tamaño del canvas.
// Cada parte se enciende en Ajustes (bloom, colorGrade); al cambiar, main.js crea un compositor nuevo.
// El arma en primera persona y el HUD se dibujan después, como antes: no llevan brillo.

import * as THREE from 'three';
import {
  EffectPass,
  Effect,
  EffectAttribute,
  BloomEffect,
  HueSaturationEffect,
  BrightnessContrastEffect,
  VignetteEffect
} from 'postprocessing';

/** Calidades con postproceso. */
const POSTFX_PRESETS = new Set(['media', 'alta']);

/**
 * Qué postproceso lleva esta calidad con estos ajustes (null: ninguno, se dibuja como siempre).
 * @param {string} presetId calidad gráfica (core/quality.js)
 * @param {{ bloom?: boolean, colorGrade?: boolean }} settings ajustes (core/settings.js)
 * @returns {{ bloom: boolean, grade: boolean } | null}
 */
export function postFxConfig(presetId, settings) {
  if (!POSTFX_PRESETS.has(presetId)) return null;
  const bloom = settings.bloom !== false;
  const grade = settings.colorGrade !== false;
  return bloom || grade ? { bloom, grade } : null;
}

/** Límite de RCAS (FSR 1: 0.25 - 1/16), como en core/upscaler.js. */
const RCAS_LIMIT = 0.25 - 1 / 16;

/**
 * Nitidez RCAS (FSR 1) como efecto de pmndrs: mismos 5 vecinos y la misma fórmula que el reescalado, en sRGB
 * (perceptual) sobre el búfer lineal del compositor.
 */
class RcasEffect extends Effect {
  constructor(sharpness = 0.8) {
    super(
      'RcasEffect',
      /* glsl */ `
      uniform float uSharpness;
      vec3 toSRGB(vec3 c) {
        c = clamp(c, 0.0, 1.0);
        return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
      }
      vec3 toLinear(vec3 c) {
        return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
      }
      vec3 tapS(vec2 uv, vec2 o) { return toSRGB(texture2D(inputBuffer, uv + o * texelSize).rgb); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 b = tapS(uv, vec2(0.0, -1.0));
        vec3 d = tapS(uv, vec2(-1.0, 0.0));
        vec3 e = toSRGB(inputColor.rgb);
        vec3 f = tapS(uv, vec2(1.0, 0.0));
        vec3 h = tapS(uv, vec2(0.0, 1.0));
        vec3 mn4 = min(min(b, d), min(f, h));
        vec3 mx4 = max(max(b, d), max(f, h));
        vec3 hitMin = min(mn4, e) / (4.0 * mx4 + 1e-5);
        vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * mn4 - 4.0 - 1e-5);
        vec3 lobeRGB = max(-hitMin, hitMax);
        float lobe = max(-${RCAS_LIMIT.toFixed(4)}, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * uSharpness;
        vec3 col = (lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0);
        outputColor = vec4(toLinear(col), inputColor.a);
      }`,
      { attributes: EffectAttribute.CONVOLUTION, uniforms: new Map([['uSharpness', new THREE.Uniform(sharpness)]]) }
    );
  }
}

/** Niveles del desenfoque del brillo: uno menos que los de la librería, porque parte ya de la mitad (mismo alcance en pantalla). */
const BLOOM_LEVELS = 7;

/**
 * Tamaño del que parte el brillo: la mitad de la escena interna. Es un desenfoque: lo que se pierde no se ve, y promediar
 * 2×2 píxeles antes de mirar cuáles brillan quita el parpadeo de los puntos sueltos.
 * @param {number} width de la textura de la escena
 * @param {number} height
 */
export function bloomSize(width, height) {
  return { width: Math.max(1, Math.round(width / 2)), height: Math.max(1, Math.round(height / 2)) };
}

/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {{ bloom?: boolean, grade?: boolean, sharpness?: number }} [opts]
 */
export function createPostFx(renderer, { bloom: withBloom = true, grade = true, sharpness = 0.8 } = {}) {
  // Solo lo que de verdad brilla (luminancia lineal desde 0,6, del todo a 0,85): fuego, explosiones, fogonazos, el sol, luces
  const bloom = withBloom
    ? new BloomEffect({ mipmapBlur: true, levels: BLOOM_LEVELS, luminanceThreshold: 0.6, luminanceSmoothing: 0.25, intensity: 1.1, radius: 0.7 })
    : null;
  // EffectPass le da a cada efecto el tamaño del canvas: el brillo lleva el suyo (setBloomSize)
  const setBloomSize = bloom ? bloom.setSize.bind(bloom) : null;
  if (bloom) bloom.setSize = () => {};
  const rcas = new RcasEffect(sharpness);
  // Look: colores un poco más vivos y contraste leve (el paisaje del Quindío), y viñeta suave que no tapa las esquinas
  // del HUD ni a los enemigos en el borde de la pantalla
  const gradeFx = grade
    ? [
        new HueSaturationEffect({ saturation: 0.1 }),
        new BrightnessContrastEffect({ contrast: 0.06 }),
        new VignetteEffect({ offset: 0.4, darkness: 0.4 })
      ]
    : [];
  // EffectPass necesita una cámara (para las que usan profundidad); ninguno de estos efectos la usa
  const list = [rcas, ...(bloom ? [bloom] : []), ...gradeFx];
  const effects = new EffectPass(new THREE.OrthographicCamera(), ...list);
  effects.renderToScreen = true;
  // Brillo en media precisión (recomendado por la librería: no se escalona). La entrada es sRGB de 8 bits: la GPU la pasa a
  // lineal al leerla
  effects.initialize(renderer, renderer.getContext().getContextAttributes()?.alpha ?? false, THREE.HalfFloatType);
  const _size = new THREE.Vector2();
  const input = { texture: /** @type {THREE.Texture | null} */ (null), width: 0, height: 0 };
  let lastW = 0;
  let lastH = 0;

  return {
    bloom,
    /**
     * Pasa la textura de la escena por los efectos y la dibuja en el canvas.
     * @param {THREE.Texture} sceneTexture
     * @param {number} [dt] s
     */
    render(sceneTexture, dt = 1 / 60) {
      renderer.getDrawingBufferSize(_size);
      if (_size.x !== lastW || _size.y !== lastH) {
        lastW = _size.x;
        lastH = _size.y;
        effects.setSize(_size.x, _size.y);
      }
      const { width, height } = /** @type {{ width: number, height: number }} */ (sceneTexture.image);
      if (width !== input.width || height !== input.height) {
        input.width = width;
        input.height = height;
        const b = bloomSize(width, height);
        setBloomSize?.(b.width, b.height);
      }
      input.texture = sceneTexture;
      // Sin borrar el destino: cada pase cubre su búfer entero
      const { autoClear } = renderer;
      renderer.autoClear = false;
      try {
        effects.render(renderer, /** @type {any} */ (input), null, dt);
      } finally {
        renderer.autoClear = autoClear;
      }
    },
    /** @param {number} s 0..1 */
    setSharpness(s) {
      rcas.uniforms.get('uSharpness').value = s;
    },
    dispose() {
      effects.dispose();
    }
  };
}
