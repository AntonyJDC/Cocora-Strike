// client/js/world/explosionPlan.js
// Plan de una explosión con three.quarks (docs/superpowers/specs/2026-12-11-explosiones-quarks-design.md): qué capas
// lleva (bola de fuego, humo, chispas, tierra) y cuántas partículas, según el tipo, el radio y la calidad gráfica.
// Módulo puro: lo usa client/js/world/quarksExplosions.js y se prueba en Node.
// @ts-check

/** Tipos que siguen con sus efectos de siempre (explosivesFx.js): humo, aturdidora y granada fallida. */
const LEGACY_KINDS = new Set(['smoke', 'stun', 'dud']);

/**
 * @typedef {{ count: number, size: number, life: number }} Layer
 * @typedef {{ scale: number, fireball: Layer, smoke: Layer, sparks: Layer & { speed: number, aim: { x: number, z: number } | null }, debris: Layer & { speed: number } }} ExplosionPlan
 */

/**
 * Partículas de la calidad: particleScale del preset (core/quality.js: «movil» 0,35) o, sin él, la mitad en las calidades
 * con lowDetail (mínima y baja) y todas en media y alta.
 * @param {{ lowDetail?: boolean, particleScale?: number }} opts
 */
function particleScale(opts) {
  const s = Number(opts.particleScale);
  return s > 0 ? Math.min(1, s) : opts.lowDetail ? 0.5 : 1;
}

/**
 * @param {{ kind?: string, r?: number, yaw?: number }} data mensaje de explosión del servidor (S2C.EXPLOSION)
 * @param {{ lowDetail?: boolean, particleScale?: number }} [opts] calidad gráfica (particleScale)
 * @returns {ExplosionPlan | null} null: usa los efectos de siempre
 */
export function explosionPlan(data, opts = {}) {
  const kind = data.kind || 'frag';
  if (LEGACY_KINDS.has(kind)) return null;
  const fire = kind === 'fire';
  // Escala como la de siempre (explosivesFx: big = r / 5, con tope 1,6); el molotov, una llamarada pequeña
  const scale = fire ? 0.45 : Math.min(1.6, Math.max(0.5, (data.r || 5) / 5));
  const q = particleScale(opts);
  const n = (base) => Math.max(1, Math.round(base * q * Math.sqrt(scale)));
  const aimed = Number.isFinite(data.yaw);
  return {
    scale,
    fireball: { count: n(fire ? 14 : 26), size: 4.2 * scale, life: fire ? 0.6 : 0.85 },
    smoke: { count: n(fire ? 6 : 22), size: 4.4 * scale, life: fire ? 1.8 : 3.8 },
    sparks: {
      count: fire ? 0 : n(aimed ? 34 : 26),
      size: 0.24,
      life: 0.9,
      speed: aimed ? 22 : 14 * Math.sqrt(scale),
      aim: aimed ? { x: Math.sin(/** @type {number} */ (data.yaw)), z: Math.cos(/** @type {number} */ (data.yaw)) } : null
    },
    debris: { count: fire ? 0 : n(16), size: 0.5 * scale, life: 1.4, speed: 7 * Math.sqrt(scale) }
  };
}

/**
 * @typedef {{ rate: number, size: number, life: number, radius: number }} AreaLayer
 * @typedef {{ flames: AreaLayer | null, smoke: AreaLayer & { color: [number, number, number] } }} AreaPlan
 */

/** '#rrggbb' -> [r, g, b] en 0..1 (o null si no es un color válido). */
function hexToRgb(hex) {
  const m = typeof hex === 'string' ? /^#?([0-9a-f]{6})$/i.exec(hex.trim()) : null;
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * Plan de un área que dura (S2C de áreas): fuego del molotov (llamas y humo) o nube de humo (granada de humo o humo de
 * color del paquete aéreo). Las partículas salen a ritmo constante (rate por segundo) mientras dura el área.
 * @param {{ kind?: string, r?: number, color?: string }} data
 * @param {{ lowDetail?: boolean, particleScale?: number }} [opts]
 * @returns {AreaPlan | null}
 */
export function areaPlan(data, opts = {}) {
  const r = Math.max(1, data.r || 5);
  const q = particleScale(opts);
  // Ritmo según la superficie (r²), con tope para que un área enorme no se dispare
  const area = Math.min(r * r, 64);
  if (data.kind === 'fire') {
    return {
      flames: { rate: 3 * area * q, size: 2.2 + r * 0.15, life: 0.9, radius: r * 0.8 },
      smoke: { rate: 0.5 * area * q, size: 1.6 + r * 0.25, life: 3, radius: r * 0.6, color: [0.13, 0.12, 0.11] }
    };
  }
  if (data.kind === 'smoke') {
    return {
      flames: null,
      smoke: { rate: 0.45 * area * q, size: r * 0.9, life: 4, radius: r * 0.7, color: hexToRgb(data.color) || [0.78, 0.79, 0.8] }
    };
  }
  return null;
}

/**
 * Estela de humo del cohete y del Javelin (partículas por metro recorrido); los demás proyectiles no llevan.
 * @param {string} type
 * @param {{ lowDetail?: boolean, particleScale?: number }} [opts]
 * @returns {{ perMeter: number, size: number, life: number } | null}
 */
export function trailPlan(type, opts = {}) {
  // Misil del camión y cohetes del Little Bird (shared/vehicleWeapons.js)
  if (type === 'veh_missile') return { perMeter: 3.2 * particleScale(opts), size: 1.7, life: 2.4 };
  if (type === 'heli_rocket') return { perMeter: 2.6 * particleScale(opts), size: 0.32, life: 0.6 };
  if (type !== 'rocket' && type !== 'javelin') return null;
  return { perMeter: (type === 'rocket' ? 8 : 6) * particleScale(opts), size: 0.9, life: 1.8 };
}
