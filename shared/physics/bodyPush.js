// shared/physics/bodyPush.js
// Choques del cuerpo de un vehículo con lo que hay en el mapa (casas, troncos, rocas): el cuerpo es una fila de
// círculos a lo largo de su eje y cada uno se resuelve con la resolución deslizante del jugador. Lo usan el
// controlador de vehículos de suelo y el del helicóptero (cabina, botalón y rotor). Determinista: mismas cuentas en
// servidor y cliente.

import { resolveSlidingHorizontal } from './collision.js';

/**
 * Saca el cuerpo de lo que pisa (hasta 3 pasadas, primero el círculo más metido) y le quita la velocidad que va contra
 * el obstáculo: se desliza a lo largo. Recalcula veh.speed tras cada choque.
 * @param {{ x: number, y: number, z: number, vx: number, vz: number, heading: number, speed: number }} veh
 * @param {ReadonlyArray<{ z: number, r: number }>} circles centro de cada círculo a lo largo del eje (m) y su radio
 * @param {any} map
 * @param {number} h alto del tramo que choca (m)
 * @param {(cx: number, cz: number) => number} baseY altura de la base del tramo bajo el centro del círculo
 * @param {(impact: number) => void} onContact cada pasada con contacto; impact = velocidad contra la superficie (m/s,
 *   0 si rozó algo sin ir hacia él)
 */
export function pushBodyOut(veh, circles, map, h, baseY, onContact) {
  for (let iter = 0; iter < 3; iter++) {
    const fx = Math.sin(veh.heading);
    const fz = Math.cos(veh.heading);
    let px = 0;
    let pz = 0;
    let best = 0;
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const cx = veh.x + fx * c.z;
      const cz = veh.z + fz * c.z;
      const r = resolveSlidingHorizontal(map, cx, baseY(cx, cz), cz, c.r, h);
      const dx = r.x - cx;
      const dz = r.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 > best) {
        best = d2;
        px = dx;
        pz = dz;
      }
    }
    if (best < 1e-8) return;
    veh.x += px;
    veh.z += pz;
    const len = Math.sqrt(best);
    const nx = px / len;
    const nz = pz / len;
    const vn = veh.vx * nx + veh.vz * nz;
    if (vn < 0) {
      veh.vx -= nx * vn;
      veh.vz -= nz * vn;
      veh.speed = veh.vx * Math.sin(veh.heading) + veh.vz * Math.cos(veh.heading);
    }
    onContact(vn < 0 ? -vn : 0);
  }
}
