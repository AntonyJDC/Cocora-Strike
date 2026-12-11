// shared/pings.js
// Marcas (ping): con la rueda del ratón o L se marca lo que hay en la mira y lo ven tus compañeros (y tú).
//   - 'enemy':    un enemigo a la vista (rojo, dura poco);
//   - 'loot':     un objeto del suelo (con su nombre);
//   - 'vehicle':  un vehículo;
//   - 'go':       un lugar («Vamos aquí»).
// Sin three: lo usan el servidor (validación y reenvío, server/room/pings.js) y el cliente (ui/pingMarkers.js).

export const PING_KINDS = Object.freeze({
  enemy: Object.freeze({ label: 'Enemigo', color: '#ef4444', icon: '⚠', ttlMs: 7000 }),
  loot: Object.freeze({ label: 'Botín', color: '#facc15', icon: '◆', ttlMs: 20000 }),
  vehicle: Object.freeze({ label: 'Vehículo', color: '#38bdf8', icon: '⛟', ttlMs: 20000 }),
  go: Object.freeze({ label: 'Vamos aquí', color: '#fcd116', icon: '⬇', ttlMs: 15000 })
});

/** Marcas vivas de un mismo jugador como mucho (la más vieja se quita). */
export const PING_MAX_PER_PLAYER = 3;
/** Marcar a menos de esto (m) de una marca tuya del mismo tipo la quita (como en otros juegos). */
export const PING_TOGGLE_M = 2.5;
/** Largo máximo del nombre que acompaña la marca (p. ej. el objeto). */
export const PING_LABEL_MAX = 40;

/** Caracteres de control, de ancho cero y de control bidireccional (los mismos que quitaba la expresión de antes). */
const HIDDEN_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
/** @param {number | undefined} code */
const isHiddenChar = (code) => HIDDEN_RANGES.some(([a, b]) => code >= a && code <= b);

/**
 * Datos de una marca pedida por el cliente, saneados (null si no valen).
 * @param {any} p
 */
export function sanitizePing(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  if (typeof p.kind !== 'string' || !Object.hasOwn(PING_KINDS, p.kind)) return null;
  const { x, y, z } = p;
  if (![x, y, z].every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10000)) return null;
  const out = { kind: p.kind, x, y, z };
  if (typeof p.label === 'string' && p.label.length > 0) {
    // Sin caracteres de control, de ancho cero ni de control bidireccional (por código: sin literales invisibles)
    out.label = Array.from(p.label.slice(0, 256)).filter((ch) => !isHiddenChar(ch.codePointAt(0))).join('').slice(0, PING_LABEL_MAX);
  }
  if (typeof p.targetId === 'string' && p.targetId.length > 0 && p.targetId.length <= 64) out.targetId = p.targetId;
  return out;
}
