// client/js/core/upscaler.js
// Resolución interna reducida + reescalado con nitidez (al estilo de AMD FSR 1): la escena se dibuja en una
// textura más pequeña que el canvas (con antialiasing MSAA) y un pase de pantalla completa la lleva a la
// resolución del canvas con un filtro bilineal seguido de RCAS (Robust Contrast-Adaptive Sharpening, el paso de
// nitidez de FSR 1), que devuelve detalle sin crear halos. El arma en primera persona y el HUD (HTML) se
// dibujan después, a resolución completa.
// Con escalas bajas (calidad «movil») el filtro es otro: sigue los bordes (edgeUpscale).
// La escala la mueve el gobernador (frameGovernor.js) entre los límites del preset; con escala 1 la escena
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

  #ifdef UPSCALE_EDGE
  // Reescalado que sigue los bordes (calidad «movil»: la escena puede ir a la mitad del lienzo o menos, y con un filtro
  // bilineal cada píxel suyo se ve como un cuadrito). La idea de los reescaladores de una pasada para teléfonos: el color
  // sale de un muestreo bilineal y solo se corrige su brillo, con un Lanczos de 12 muestras girado y estirado a lo largo
  // del borde. Donde no hay borde (cielo, suelo lejano) no se lee nada más: una muestra por píxel.
  uniform vec2 uSource; // tamaño de la textura de la escena
  const float EDGE_MIN = 0.045; // contraste entre los 4 píxeles de alrededor a partir del que hay borde
  float lum(ivec2 p) {
    vec3 c = texelFetch(tScene, clamp(p, ivec2(0), ivec2(uSource) - 1), 0).rgb;
    return sqrt(dot(c, vec3(0.25, 0.65, 0.1))); // raíz: cerca de lo perceptual y barata
  }
  vec2 acc(vec2 s, float l, vec2 o, vec2 dir, vec2 stretch) {
    vec2 v = vec2(dot(o, dir), dot(o, vec2(-dir.y, dir.x))) * stretch;
    float x = min(dot(v, v), 4.0);
    float wb = 0.4 * x - 1.0;
    float wa = 0.25 * x - 1.0;
    float w = (1.5625 * wb * wb - 0.5625) * wa * wa; // Lanczos 2 aproximado (sin senos)
    return s + vec2(l * w, w);
  }
  vec3 edgeUpscale() {
    vec3 col = toSRGB(texture2D(tScene, vUv).rgb);
    vec2 p = vUv * uSource - 0.5;
    ivec2 i = ivec2(floor(p));
    vec2 f = p - vec2(i);
    float a = lum(i), b = lum(i + ivec2(1, 0)), c = lum(i + ivec2(0, 1)), d = lum(i + ivec2(1, 1));
    float mn = min(min(a, b), min(c, d));
    float mx = max(max(a, b), max(c, d));
    if (mx - mn < EDGE_MIN) return col;
    float n0 = lum(i + ivec2(0, -1)), n1 = lum(i + ivec2(1, -1));
    float w0 = lum(i + ivec2(-1, 0)), w1 = lum(i + ivec2(-1, 1));
    float e0 = lum(i + ivec2(2, 0)), e1 = lum(i + ivec2(2, 1));
    float s0 = lum(i + ivec2(0, 2)), s1 = lum(i + ivec2(1, 2));
    // Gradiente en el punto, entre los de los 4 píxeles
    vec2 g = mix(mix(vec2(b - w0, c - n0), vec2(e0 - a, d - n1), f.x), mix(vec2(d - w1, s0 - a), vec2(e1 - c, s1 - b), f.x), f.y);
    float len = length(g);
    vec2 dir = len > 1e-3 ? g / len : vec2(1.0, 0.0);
    // Borde claro: más estrecho a través y más largo a lo largo
    float k = clamp(len * 2.5, 0.0, 1.0);
    vec2 stretch = vec2(1.0, mix(1.0, 0.58, k));
    vec2 s = vec2(0.0);
    s = acc(s, a, -f, dir, stretch);
    s = acc(s, b, vec2(1.0, 0.0) - f, dir, stretch);
    s = acc(s, c, vec2(0.0, 1.0) - f, dir, stretch);
    s = acc(s, d, vec2(1.0, 1.0) - f, dir, stretch);
    s = acc(s, n0, vec2(0.0, -1.0) - f, dir, stretch);
    s = acc(s, n1, vec2(1.0, -1.0) - f, dir, stretch);
    s = acc(s, w0, vec2(-1.0, 0.0) - f, dir, stretch);
    s = acc(s, w1, vec2(-1.0, 1.0) - f, dir, stretch);
    s = acc(s, e0, vec2(2.0, 0.0) - f, dir, stretch);
    s = acc(s, e1, vec2(2.0, 1.0) - f, dir, stretch);
    s = acc(s, s0, vec2(0.0, 2.0) - f, dir, stretch);
    s = acc(s, s1, vec2(1.0, 2.0) - f, dir, stretch);
    float sharp = clamp(s.x / s.y, mn, mx); // sin anillos: nunca fuera de los 4 de alrededor
    float smoothL = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    return clamp(col + (sharp - smoothL) * uSharpness, 0.0, 1.0);
  }
  #endif

  void main() {
  #ifdef UPSCALE_EDGE
    gl_FragColor = vec4(edgeUpscale(), 1.0);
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
   * @param {{ scale?: number, samples?: number, sharpness?: number, filter?: 'rcas' | 'edge' }} [opts] sharpness 0..1 (FSR:
   *   2^-stops); filter 'edge': el que sigue los bordes, para escalas bajas (fijo al crear: cambiarlo recompilaría)
   */
  constructor(renderer, { scale = 1, samples = 4, sharpness = 0.8, filter = 'rcas' } = {}) {
    this.renderer = renderer;
    this.filter = filter;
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
        uSource: { value: new THREE.Vector2(1, 1) },
        uSharpness: { value: filter === 'edge' ? 1 : sharpness }
      },
      vertexShader,
      fragmentShader,
      defines: filter === 'edge' ? { UPSCALE_EDGE: 1 } : {},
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
    // (a escala 1 también a la textura si lleva MSAA: el lienzo no tiene antialiasing en los teléfonos)
    if (this.scale >= 0.999 && !this.postFx && !(this.filter === 'edge' && this.target.samples > 0)) {
      r.render(scene, camera);
      afterScene?.();
      return;
    }
    r.getDrawingBufferSize(this._size);
    const { width, height } = internalSize(this._size.x, this._size.y, this.scale);
    if (this.target.width !== width || this.target.height !== height) this.target.setSize(width, height);
    this.material.uniforms.uTexel.value.set(1 / this._size.x, 1 / this._size.y);
    this.material.uniforms.uSource.value.set(width, height);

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
