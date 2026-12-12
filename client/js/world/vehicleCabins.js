// client/js/world/vehicleCabins.js
// Interior de las cabinas de los vehículos de Meshy (su carrocería es una cáscara: por dentro no se dibuja y el
// conductor veía el suelo a través del capó): tablero con sus relojes, puertas, parales, techo, piso y asientos, en una
// sola malla con el color en los vértices, y los vidrios aparte (transparentes). En ejes del vehículo.
import * as THREE from 'three';
import { PartsBuilder } from './vehicleParts.js';

const PAINT = '#4d4c38';
const PAINT_D = '#3a3a2c';
const TRIM = '#23241f';
const BLACK = '#141513';
const SEAT = '#3d3a2b';
const SEAT_D = '#2f2d22';
const METAL = '#7e817b';
const DIAL = '#e9e6d2';
const AMBER = '#d98a24';
const GREEN = '#5fae4b';

/**
 * @typedef {{
 *   x: number, floorY: number, sillY?: number, roofY?: number, backZ?: number,
 *   shield?: { y0: number, z0: number, y1: number, z1: number }, dash: { y: number, z: number, depth: number },
 *   pillars: number[], paint?: string, floor?: boolean, doors?: boolean, glass?: boolean,
 *   hatch?: { x: number, y: number, z0: number, z1: number }
 * }} CabinSpec
 *   x: cara interior de las puertas; sillY: alféizar de las ventanas; shield: parabrisas de abajo (y0, z0) arriba (y1, z1);
 *   dash: borde de arriba del tablero y su cara hacia el conductor; pillars: z de los parales de atrás; floor: piso y
 *   pedales; doors: la cabina entera (puertas, techo, pared trasera); glass: vidrios; hatch: marco
 *   acolchado del hueco del artillero en un techo de tubos.
 */

/** @type {Readonly<Record<string, CabinSpec>>} */
export const CABINS = Object.freeze({
  camion_misiles: {
    x: 1.2, floorY: 1.3, sillY: 2.24, roofY: 2.92, backZ: 2.56, shield: { y0: 2.33, z0: 4.1, y1: 2.88, z1: 3.74 },
    dash: { y: 2.29, z: 3.76, depth: 0.36 }, pillars: [2.9], floor: true, doors: true, glass: true
  },
  // Los Humvee traen sus paredes y su techo también por dentro: solo el tablero, los asientos y los parales que faltan
  humvee: {
    x: 0.91, floorY: 0.45, sillY: 1.26, roofY: 1.85, backZ: -1.04, shield: { y0: 1.29, z0: 0.74, y1: 1.83, z1: 0.64 },
    dash: { y: 1.27, z: 0.69, depth: 0.04 }, pillars: [-0.08], floor: true, doors: true, paint: '#45473f'
  },
  humvee_torreta: {
    x: 0.9, floorY: 0.45, sillY: 1.27, roofY: 1.82, dash: { y: 1.29, z: 0.725, depth: 0.12 }, pillars: [], paint: '#4c4c45'
  },
  // Abierto: tablero y piso
  buggy_militar: {
    x: 0.6, floorY: 0.36, dash: { y: 1.12, z: 0.8, depth: 0.14 }, floor: true, pillars: [], paint: '#2c2c28',
    hatch: { x: 0.36, y: 1.93, z0: -0.92, z1: 0.06 }
  }
});

/** Reloj: disco negro con marcas y aguja, mirando a −Z (hacia quien conduce), inclinado. */
function gauge(b, x, y, z, r, needle, tilt) {
  const rot = [tilt, Math.PI, 0];
  const face = new THREE.CircleGeometry(r, 16);
  b.add(face, BLACK, [x, y, z], rot);
  b.add(new THREE.TorusGeometry(r, r * 0.12, 5, 18), METAL, [x, y, z], rot);
  // Marcas y aguja: en el plano del disco, algo hacia el conductor
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(1, 1, 1));
  const put = (w, h, a, dist, color) => {
    const g = new THREE.PlaneGeometry(w, h);
    g.translate(0, dist, 0.003);
    g.rotateZ(a);
    g.applyMatrix4(m);
    b.add(g, color);
  };
  for (let i = 0; i <= 6; i++) put(r * 0.07, r * 0.2, 2.2 - (i * 4.4) / 6, r * 0.78, DIAL);
  put(r * 0.08, r * 0.78, 2.2 - needle * 4.4, r * 0.34, AMBER);
}

/** Asiento con cojín, respaldo con orejas y cabecera. */
function seat(b, s) {
  b.box(0.5, 0.11, 0.48, s.x, s.y - 0.07, s.z - 0.04, SEAT);
  for (const k of [-1, 1]) b.box(0.06, 0.15, 0.46, s.x + k * 0.23, s.y - 0.06, s.z - 0.04, SEAT_D);
  b.box(0.48, 0.58, 0.09, s.x, s.y + 0.2, s.z - 0.365, SEAT, [-0.12, 0, 0]);
  for (const k of [-1, 1]) b.box(0.07, 0.5, 0.13, s.x + k * 0.215, s.y + 0.2, s.z - 0.35, SEAT_D, [-0.12, 0, 0]);
  b.box(0.4, 0.06, 0.38, s.x, s.y - 0.16, s.z - 0.04, TRIM);
}

/** Tablero del AH-6: la consola central con sus relojes y la brújula arriba (la caja la trae Modelos 3D/ah6LittleBird.js). */
export function heliPanelGeometry() {
  const b = new PartsBuilder();
  b.box(0.86, 0.25, 0.03, 0, 1.09, 1.08, TRIM);
  for (const [x, y, r, n] of [[-0.32, 1.12, 0.055, 0.5], [-0.19, 1.12, 0.055, 0.7], [-0.06, 1.12, 0.055, 0.3], [0.07, 1.12, 0.055, 0.6], [-0.26, 1.02, 0.036, 0.4], [-0.15, 1.02, 0.036, 0.55], [-0.05, 1.02, 0.036, 0.45]]) gauge(b, x, y, 1.062, r, n, 0);
  b.box(0.2, 0.12, 0.01, 0.26, 1.1, 1.062, '#2d3027');
  b.box(0.14, 0.07, 0.004, 0.26, 1.11, 1.055, '#5c8a6b');
  for (let i = 0; i < 4; i++) b.box(0.018, 0.018, 0.008, 0.19 + i * 0.045, 1.03, 1.06, [GREEN, AMBER, GREEN, AMBER][i]);
  b.box(0.07, 0.06, 0.06, 0, 1.25, 1.1, BLACK); // brújula
  b.box(0.05, 0.03, 0.004, 0, 1.25, 1.068, DIAL);
  return b.build();
}

/**
 * Malla del interior (colores en los vértices).
 * @param {CabinSpec} c
 * @param {import('../../../shared/vehicles.js').VehicleType} t
 */
export function cabinGeometry(c, t) {
  const b = new PartsBuilder();
  const paint = c.paint || PAINT;
  const drv = t.seats[0];
  for (const s of t.seats) if (!s.gunner) seat(b, s);
  // Tablero: cuerpo, visera sobre los relojes y guantera
  const { y: dy, z: dz, depth } = c.dash;
  const w = c.x * 2 - 0.02;
  b.box(w, 0.3, depth, 0, dy - 0.15, dz + depth / 2, PAINT_D);
  b.box(w, 0.03, depth + 0.05, 0, dy, dz + depth / 2, TRIM);
  b.box(0.5, 0.05, 0.12, drv.x, dy + 0.035, dz + 0.03, BLACK);
  b.box(0.46, 0.17, 0.02, drv.x, dy - 0.07, dz - 0.008, TRIM);
  gauge(b, drv.x + 0.11, dy - 0.06, dz - 0.022, 0.058, 0.35, 0.1);
  gauge(b, drv.x - 0.11, dy - 0.06, dz - 0.022, 0.058, 0.6, 0.1);
  gauge(b, drv.x, dy - 0.035, dz - 0.022, 0.03, 0.5, 0.1);
  for (let i = 0; i < 3; i++) b.box(0.014, 0.014, 0.006, drv.x - 0.03 + i * 0.03, dy - 0.11, dz - 0.02, [GREEN, AMBER, GREEN][i]);
  // Radio y conmutadores en el centro
  b.box(0.26, 0.13, 0.05, 0, dy - 0.08, dz - 0.02, '#2d3027');
  b.box(0.1, 0.03, 0.004, 0.04, dy - 0.05, dz - 0.048, '#86a86b');
  for (let i = 0; i < 4; i++) b.tube([-0.09 + i * 0.06, dy - 0.11, dz - 0.04], [-0.09 + i * 0.06, dy - 0.11, dz - 0.062], 0.012, METAL, 0.012, 8);
  b.box(0.34, 0.14, 0.02, -drv.x, dy - 0.1, dz - 0.006, paint);
  b.box(0.06, 0.015, 0.02, -drv.x, dy - 0.05, dz - 0.018, METAL);
  for (const z of c.doors ? [] : c.pillars) for (const s of [-1, 1]) b.box(0.07, c.roofY - c.sillY, 0.1, s * (c.x + 0.05), (c.roofY + c.sillY) / 2, z, paint);
  // Palanca de cambios al lado del conductor
  const gx = drv.x * 0.22;
  b.tube([gx, c.floorY + 0.2, drv.z + 0.28], [gx, c.floorY + 0.5, drv.z + 0.22], 0.012, METAL, 0.012, 6);
  b.add(new THREE.SphereGeometry(0.03, 8, 6), BLACK, [gx, c.floorY + 0.52, drv.z + 0.215]);
  if (c.hatch) {
    const h = c.hatch;
    for (const s of [-1, 1]) b.tube([s * h.x, h.y, h.z0], [s * h.x, h.y, h.z1], 0.035, SEAT_D, 0.035, 8);
    for (const z of [h.z0, h.z1]) b.tube([-h.x, h.y, z], [h.x, h.y, z], 0.035, SEAT_D, 0.035, 8);
  }
  if (!c.floor) return b.build();
  // Piso, pedales y túnel
  const fz1 = dz + depth;
  const fz0 = c.backZ || Math.min(...t.seats.map((s) => s.z)) - 0.5;
  b.box(c.x * 2, 0.04, fz1 - fz0, 0, c.floorY, (fz0 + fz1) / 2, TRIM);
  b.box(0.22, 0.24, fz1 - fz0 - 0.3, 0, c.floorY + 0.12, (fz0 + fz1) / 2 - 0.1, PAINT_D);
  b.box(w, dy - 0.28 - c.floorY, 0.04, 0, (dy - 0.28 + c.floorY) / 2, fz1 - 0.02, PAINT_D);
  for (const k of [-0.12, 0, 0.12]) b.box(0.07, 0.1, 0.02, drv.x + k, c.floorY + 0.14, drv.z + 0.66, METAL, [-0.6, 0, 0]);
  if (!c.doors) return b.build();

  // Puertas (panel, tirador y alféizar), parales y techo
  const z0 = c.backZ;
  const z1 = c.shield.z0;
  const doorH = c.sillY - c.floorY;
  for (const s of [-1, 1]) {
    b.box(0.04, doorH, z1 - z0, s * (c.x + 0.02), c.floorY + doorH / 2, (z0 + z1) / 2, paint);
    b.box(0.07, 0.04, z1 - z0, s * c.x, c.sillY, (z0 + z1) / 2, TRIM);
    b.box(0.03, 0.22, 0.4, s * (c.x - 0.015), c.sillY - 0.26, drv.z + 0.1, PAINT_D);
    b.box(0.045, 0.025, 0.14, s * (c.x - 0.03), c.sillY - 0.1, drv.z + 0.2, METAL);
    // Paral delantero (el del parabrisas, inclinado) y los de atrás
    b.tube([s * (c.x - 0.005), c.shield.y0 - 0.06, c.shield.z0], [s * (c.x - 0.03), c.shield.y1 + 0.02, c.shield.z1], 0.045, paint, 0.04, 6);
    for (const z of c.pillars) b.box(0.06, c.roofY - c.sillY + 0.04, 0.12, s * (c.x - 0.01), (c.roofY + c.sillY) / 2, z, paint);
    b.box(0.07, 0.06, c.shield.z1 - z0, s * (c.x - 0.03), c.roofY - 0.02, (c.shield.z1 + z0) / 2, paint);
  }
  // Marco del parabrisas y el paral del medio
  b.box(w, 0.06, 0.06, 0, c.shield.y1 + 0.01, c.shield.z1, paint);
  b.box(w, 0.05, 0.06, 0, c.shield.y0 - 0.02, c.shield.z0, paint);
  b.tube([0, c.shield.y0, c.shield.z0], [0, c.shield.y1, c.shield.z1], 0.028, paint, 0.028, 6);
  // Parasoles plegados
  for (const s of [-1, 1]) b.box(0.42, 0.02, 0.13, s * Math.abs(drv.x), c.roofY - 0.035, c.shield.z1 - 0.1, TRIM, [0.12, 0, 0]);
  const rz1 = c.shield.z1 + 0.02;
  b.box(w, 0.02, rz1 - z0, 0, c.roofY, (rz1 + z0) / 2, PAINT_D);
  b.box(0.16, 0.025, 0.1, 0, c.roofY - 0.02, drv.z + 0.05, DIAL); // plafón
  // Pared trasera
  b.box(w, c.roofY - c.floorY, 0.03, 0, (c.roofY + c.floorY) / 2, z0, paint);
  return b.build();
}

/** Vidrios de la cabina (parabrisas de dos hojas y ventanas de las puertas), para el material transparente. */
export function cabinGlassGeometry(c) {
  if (!c.doors) return null;
  const b = new PartsBuilder();
  const { y0, z0, y1, z1 } = c.shield;
  const len = Math.hypot(y1 - y0, z1 - z0);
  const tilt = Math.atan2(z1 - z0, y1 - y0);
  b.add(new THREE.PlaneGeometry(c.x * 2 - 0.06, len), '#ffffff', [0, (y0 + y1) / 2, (z0 + z1) / 2], [tilt, 0, 0]);
  const back = c.pillars[0] ?? c.backZ;
  for (const s of [-1, 1]) {
    const g = new THREE.PlaneGeometry(z0 - back - 0.1, c.roofY - c.sillY - 0.05);
    b.add(g, '#ffffff', [s * (c.x + 0.012), (c.roofY + c.sillY) / 2, (z0 + back) / 2 - 0.03], [0, (s * Math.PI) / 2, 0]);
  }
  return b.build();
}
