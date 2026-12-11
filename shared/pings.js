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
    // Sin caracteres de control (y marcas de dirección del texto)
    // eslint-disable-next-line no-control-regex -- quitar caracteres de control es justo lo que se quiere
    out.label = p.label.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, PING_LABEL_MAX);
  }
  if (typeof p.targetId === 'string' && p.targetId.length > 0 && p.targetId.length <= 64) out.targetId = p.targetId;
  return out;
}
