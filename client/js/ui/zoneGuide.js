// client/js/ui/zoneGuide.js
// Línea del minimapa hasta la zona segura: del jugador al borde más cercano, con los metros que le faltan. Lógica pura.

import { STORM_STATE } from '../../../shared/config.js';

const _out = { x: 0, z: 0, dist: 0 };

/** Centro del círculo blanco: mientras se cierra, donde va a quedar (en Equipos no se desplaza y no viaja). */
export const nextZoneX = (storm) => (storm.state === STORM_STATE.SHRINKING ? storm.targetCenterX ?? storm.centerX : storm.centerX);
export const nextZoneZ = (storm) => (storm.state === STORM_STATE.SHRINKING ? storm.targetCenterZ ?? storm.centerZ : storm.centerZ);

/**
 * Mientras se cierra, hasta donde va a quedar (el círculo blanco); si no, solo si está fuera de la zona de ahora.
 * @param {{ state: string, centerX: number, centerZ: number, radius: number, targetRadius: number,
 *   targetCenterX?: number, targetCenterZ?: number } | null} storm
 * @param {number} x
 * @param {number} z
 * @returns {{ x: number, z: number, dist: number } | null} punto del borde y metros (objeto reutilizado); null = ya está dentro, o no queda zona
 */
export function zoneGuide(storm, x, z) {
  if (!storm) return null;
  const closing = storm.state === STORM_STATE.SHRINKING;
  if (!closing && !(storm.radius > 0.5)) return null;
  const cx = nextZoneX(storm);
  const cz = nextZoneZ(storm);
  const r = closing ? storm.targetRadius : storm.radius;
  const d = Math.hypot(x - cx, z - cz);
  if (!(d - r >= 0.5)) return null;
  _out.x = cx + ((x - cx) / d) * r;
  _out.z = cz + ((z - cz) / d) * r;
  _out.dist = d - r;
  return _out;
}
