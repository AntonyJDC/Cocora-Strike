// client/js/core/upscaler.js
// Resolución interna reducida + reescalado con nitidez (al estilo de AMD FSR 1): la escena se dibuja en una
// textura más pequeña que el canvas (con antialiasing MSAA) y un pase de pantalla completa la lleva a la
// resolución del canvas con un filtro bilineal seguido de RCAS (Robust Contrast-Adaptive Sharpening, el paso de
// nitidez de FSR 1), que devuelve detalle sin crear halos. El arma en primera persona y el HUD (HTML) se
// dibujan después, a resolución completa.
// La escala la mueve la resolución dinámica (resolution.js) entre los límites del preset; con escala 1 la escena
// se dibuja directo al canvas (sin pase extra).

import * as THREE from 'three';

/** Límite de RCAS (FSR 1: 0.25 - 1/16): evita sobre-nitidez en bordes de mucho contraste. */
const RCAS_LIMIT = 0.25 - 1 / 16;

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 uTexel;     // 1 / tamaño de salida: los vecinos se toman a un píxel de PANTALLA
  uniform float uSharpness;
  varying vec2 vUv;

  // La textura de la escena se guarda en sRGB y se lee en lineal; RCAS trabaja en sRGB (perceptual),
  // como en FSR, y el resultado va tal cual al canvas (que ya es sRGB).
  vec3 toSRGB(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  vec3 tap(vec2 o) { return toSRGB(texture2D(tScene, vUv + o * uTexel).rgb); }

  void main() {
  #ifdef UPSCALE_PLAIN
    // Sin nitidez (calidad «movil»): un solo muestreo bilineal por píxel en vez de cinco con RCAS
    gl_FragColor = vec4(toSRGB(texture2D(tScene, vUv).rgb), 1.0);
    return;
  #endif
    //   b
    // d e f
    //   h
    vec3 b = tap(vec2(0.0, -1.0));
    vec3 d = tap(vec2(-1.0, 0.0));
    vec3 e = tap(vec2(0.0, 0.0));
    vec3 f = tap(vec2(1.0, 0.0));
    vec3 h = tap(vec2(0.0, 1.0));
    vec3 mn4 = min(min(b, d), min(f, h));
    vec3 mx4 = max(max(b, d), max(f, h));
    // Mayor peso negativo que no lleva ningún canal fuera de [0, 1] (RCAS de FSR 1)
    vec3 hitMin = min(mn4, e) / (4.0 * mx4 + 1e-5);
    vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * mn4 - 4.0 - 1e-5);
    vec3 lobeRGB = max(-hitMin, hitMax);
    float lobe = max(-${RCAS_LIMIT.toFixed(4)}, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * uSharpness;
    vec3 col = (lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0);
    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Tamaño interno para una escala dada (redondeado, mínimo 1 px).
 * @param {number} width ancho del canvas en píxeles reales
 * @param {number} height alto del canvas en píxeles reales
 * @param {number} scale
 */
export function internalSize(width, height, scale) {
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Escala de la URL (?escala=0.7; 1 = resolución nativa), o null. */
export function readScaleOverride() {
  if (typeof window === 'undefined') return null;
  const v = Number(new URLSearchParams(window.location.search).get('escala'));
  return Number.isFinite(v) && v >= 0.3 && v <= 1 ? v : null;
}

export class SceneUpscaler {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {{ scale?: number, samples?: number, sharpness?: number, sharpen?: boolean }} [opts] sharpness 0..1 (FSR:
   *   2^-stops); sharpen false: reescalado bilineal sin RCAS (fijo al crear: cambiarlo recompilaría)
   */
  constructor(renderer, { scale = 1, samples = 4, sharpness = 0.8, sharpen = true } = {}) {
    this.renderer = renderer;
    this.scale = scale;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      samples,
      type: THREE.UnsignedByteType,
      colorSpace: THREE.SRGBColorSpace,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true
    });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.target.texture },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uSharpness: { value: sharpness }
      },
      vertexShader,
      fragmentShader,
      defines: sharpen ? {} : { UPSCALE_PLAIN: 1 },
      depthTest: false,
      depthWrite: false
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._size = new THREE.Vector2();
    /** Postproceso (core/postFx.js): si está, reemplaza el pase de reescalado (y lleva la nitidez RCAS) */
    this.postFx = null;
    this.setScale(scale);
  }

  /**
   * Activa (o quita, con null) el postproceso de pmndrs: la escena se dibuja siempre en la textura (también a escala 1)
   * y el compositor la lleva al canvas con brillo y nitidez.
   * @param {{ render: (tex: THREE.Texture) => void } | null} postFx
   */
  setPostFx(postFx) {
    this.postFx = postFx;
  }

  /**
   * Muestras de antialiasing (MSAA) de la textura de la escena. Es lo que más cuesta en una gráfica integrada (4×
   * multiplica el ancho de banda): el detalle dinámico lo baja antes que el pasto. Recrea la textura al cambiar.
   * @param {number} samples 0, 2 o 4
   */
  setSamples(samples) {
    if (this.target.samples === samples) return;
    this.target.samples = samples;
    this.target.dispose();
  }

  /** @param {number} scale 0.3..1 respecto del canvas */
  setScale(scale) {
    this.scale = Math.min(1, Math.max(0.3, scale));
    this.renderer.userData = { ...(this.renderer.userData || {}), renderScale: this.scale }; // para ?perf
  }

  /**
   * Dibuja la escena. `afterScene` se llama justo después de la pasada principal (medición de renderer.info).
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   * @param {() => void} [afterScene]
   */
  render(scene, camera, afterScene) {
    const r = this.renderer;
    if (this.scale >= 0.999 && !this.postFx) {
      r.render(scene, camera);
      afterScene?.();
      return;
    }
    r.getDrawingBufferSize(this._size);
    const { width, height } = internalSize(this._size.x, this._size.y, this.scale);
    if (this.target.width !== width || this.target.height !== height) this.target.setSize(width, height);
    this.material.uniforms.uTexel.value.set(1 / this._size.x, 1 / this._size.y);

    const prevTarget = r.getRenderTarget();
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    afterScene?.();
    r.setRenderTarget(prevTarget);
    if (this.postFx) this.postFx.render(this.target.texture);
    else r.render(this.quadScene, this.quadCamera);
  }

  dispose() {
    this.target.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
