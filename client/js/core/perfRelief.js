// client/js/core/perfRelief.js
// Alivio de rendimiento en partida SIN recompilar shaders. Lógica pura (sin DOM ni THREE): se prueba con node:test.
//
// Antes, cuando el equipo no llegaba, el vigilante apagaba las sombras en caliente (renderer.shadowMap.enabled = false,
// sunLight.castShadow = false). Las dos cosas forman parte de la clave de programa de three: se recompilaban todos los
// materiales iluminados y el juego se congelaba 0.5-3 s justo cuando ya iba mal. Aquí solo se tocan cosas que no cambian
// ningún programa: cada cuántos fotogramas se redibuja el mapa de sombras y su resolución (mismo número de luces con
// sombra), el radio del pasto, la distancia del botín, las distancias del nivel de detalle de la animación y hasta dónde
// proyectan sombra los soldados. Lo que sí recompila (sombras sí/no, número de luces, materiales de "baja") se deja para
// el próximo arranque (rememberAutoDowngrade).

/** Escalón máximo de alivio (0 = los valores del preset). */
export const PERF_RELIEF_MAX = 3;

/** Distancia (m) a la que se dibuja el botín en cada escalón. */
export const RELIEF_LOOT_DISTANCE = Object.freeze([90, 75, 60, 45]);
/** Factor de las distancias del nivel de detalle de la animación (animLod.js): menos = antes se anima a saltos. */
export const RELIEF_ANIM_LOD_SCALE = Object.freeze([1, 0.85, 0.7, 0.5]);
/** Factor de la distancia hasta la que los soldados proyectan sombra. */
export const RELIEF_AVATAR_SHADOW_SCALE = Object.freeze([1, 0.75, 0.5, 0.35]);
/** Radio máximo (m) del pasto cercano desde el primer escalón (el de "baja"). */
export const RELIEF_GRASS_RADIUS = 30;
/** Fotogramas entre redibujos del mapa de sombras como mucho (a 20 FPS, ~0.6 s: solo se retrasa lo que se mueve). */
export const RELIEF_MAX_SHADOW_EVERY = 12;
/** Resolución mínima del mapa de sombras al aliviar. */
export const RELIEF_MIN_SHADOW_MAP = 512;

/**
 * Ajustes de un escalón de alivio para un preset de calidad. Nunca apaga la sombra (shadowMapSize > 0 si el preset la
 * tiene): eso recompilaría.
 * @param {number} level 0..PERF_RELIEF_MAX
 * @param {{ shadowEvery?: number, shadowMapSize?: number, lootDistance?: number, animScale?: number }} preset
 */
export function reliefSettings(level, preset) {
  const l = Math.max(0, Math.min(PERF_RELIEF_MAX, Math.round(Number(level) || 0)));
  const base = Math.max(1, preset?.shadowEvery || 1);
  const size = preset?.shadowMapSize ?? 2048;
  const everyFactor = [1, 2, 3, 4][l];
  return {
    level: l,
    shadowEvery: l === 0 ? base : Math.min(RELIEF_MAX_SHADOW_EVERY, Math.max(base * everyFactor, l + 2)),
    // El tamaño del mapa no está en la clave de programa: con el mismo número de luces con sombra no recompila
    shadowMapSize: size > 0 && l >= 3 ? Math.max(RELIEF_MIN_SHADOW_MAP, size / 2) : size,
    grassRadiusCap: l >= 1 ? RELIEF_GRASS_RADIUS : null,
    lootDistance: Math.min(preset?.lootDistance ?? Infinity, RELIEF_LOOT_DISTANCE[l]),
    // (en los teléfonos el preset ya la acorta: el alivio no baja de un cuarto, que los de cerca se verían a saltos)
    animLodScale: Math.max(0.25, (preset?.animScale ?? 1) * RELIEF_ANIM_LOD_SCALE[l]),
    avatarShadowScale: RELIEF_AVATAR_SHADOW_SCALE[l]
  };
}
