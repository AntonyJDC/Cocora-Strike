// shared/map/rockShape.js
// Forma de las rocas para su colisión. Las rocas se dibujan inclinadas (giro en los 3 ejes) y escaladas distinto en
// cada eje: un cilindro vertical centrado en su base dejaba fuera el lado hacia el que se inclinan (se atravesaban por
// detrás). Aquí se transforman los puntos del contorno del modelo igual que en el dibujo (client/js/world/foliage.js:
// posición + giro XYZ + escala, y el mismo desplazamiento vertical) y el cilindro envuelve la roca entera: centrado
// donde de verdad está y con su radio real.
// @ts-check

/**
 * Puntos del contorno (convexo) del canto rodado del cauce con escala 1 (createRiverCobblePrototypeGeo de
 * Modelos 3D/cocoraModels.js: base en y=0, 0.68 m de alto). Medidos en el cliente.
 */
export const COBBLE_HULL = [
  [-0.119, 0.679, -0.18], [-0.114, 0.652, 0.076], [0.287, 0.563, 0.3], [-0.33, 0.627, -0.041], [0.248, 0.606, -0.123],
  [-0.115, 0.57, 0.276], [-0.308, 0.585, -0.277], [0.481, 0.527, 0.155], [-0.422, 0.512, 0.109], [0.117, 0.516, -0.407],
  [0.548, 0.434, -0.025], [-0.331, 0.386, 0.455], [-0.087, 0.586, -0.38], [-0.555, 0.402, 0.038], [0.533, 0.248, -0.336],
  [-0.128, 0.338, 0.544], [-0.389, 0.446, -0.321], [0.555, 0.379, 0.202], [0.11, 0.391, -0.473], [0.387, 0.432, 0.341],
  [-0.535, 0.368, -0.186], [0.572, 0.276, -0.235], [-0.298, 0.264, 0.522], [-0.243, 0.382, -0.437], [0.462, 0.208, -0.431],
  [0.603, 0.253, -0.13], [-0.069, 0.326, -0.51], [0.417, 0.292, 0.355], [-0.581, 0.286, -0.032], [0.555, 0.173, -0.352],
  [-0.253, 0.251, -0.47], [0.578, 0.226, 0.201], [-0.471, 0.215, 0.339], [0.463, 0.132, -0.427], [0.247, 0.217, 0.444],
  [-0.519, 0.226, -0.189], [0.58, 0.074, -0.233], [-0.066, 0.185, -0.519], [-0.122, 0.199, 0.524], [-0.392, 0.166, -0.345],
  [0.613, 0.101, -0.128], [-0.454, 0.127, 0.328], [0.374, 0.167, -0.463], [0.425, 0.141, 0.351], [-0.455, 0.085, -0.147],
  [-0.233, 0.127, -0.446], [0.571, 0.061, -0.007], [0.233, 0.101, 0.408], [-0.294, 0.031, -0.308], [0.56, 0.023, -0.145],
  [-0.347, 0.094, 0.39], [-0.073, 0.053, -0.41], [0.301, 0.021, 0.271], [-0.311, -0.036, -0.077], [0.497, 0.03, -0.278],
  [-0.242, 0.039, 0.345], [-0.277, -0.003, 0.19], [-0.095, -0.046, -0.21], [-0.092, -0.05, 0.036]
];

/**
 * Contorno del peñasco con escala 1: boulder.glb de CocoraStrikeUnity ajustado al prototipo (client/js/world/unityNature.js),
 * 1.33 m de alto. Antes los peñascos usaban el contorno del canto rodado, de la mitad de alto: inclinados, lo de arriba
 * sobresalía del cilindro hasta 2 m y se atravesaba. Puntos de apoyo en 96 direcciones, medidos en el cliente.
 */
export const BOULDER_HULL = [
  [0.416,1.311,-0.066], [-0.286,1.316,0.188], [-0.046,1.285,-0.437], [0.198,1.322,0.247], [-0.252,1.327,-0.049],
  [-0.286,1.216,-0.291], [-0.441,1.075,0.437], [-0.533,1.036,0.048], [0.518,0.948,-0.441], [-0.038,1.067,0.615],
  [-0.346,0.977,-0.54], [0.542,0.639,0.513], [0.625,0.942,-0.082], [-0.082,0.657,-0.69], [-0.66,0.623,-0.05],
  [-0.463,0.607,-0.558], [0.643,0.423,0.37], [-0.487,0.593,0.527], [0.424,0.67,-0.602], [0.49,0.312,-0.514],
  [0.075,0.678,0.69], [0.638,0.248,0.063], [-0.495,0.347,0.361], [-0.083,0.328,-0.592], [-0.574,0.297,0.029],
  [-0.039,0.059,0.353], [-0.374,0.346,-0.479], [-0.256,0.034,0.285], [0.445,0.121,0.239], [-0.353,0.103,-0.128],
  [0.34,0.058,-0.268], [0.013,0.063,-0.341], [-0.236,0.026,-0.197], [0.38,0.033,-0.018]
];

/** Desplazamiento vertical con el que se dibujan las rocas (foliage.js: peñascos y cantos rodados). */
export const ROCK_DRAW_Y_OFFSET = -0.2;
/** El contorno es un polígono y el cilindro lo envuelve: se encoge un poco para no dejar paredes invisibles. */
const RADIUS_FIT = 0.94;
const TOP_MARGIN = 0.04;

/**
 * Cilindro de colisión de una roca dibujada en (x, y, z) con escala (sx, sy, sz) y giro Euler XYZ (rotX, rotY, rotZ).
 * `hull`: contorno del modelo que la dibuja (BOULDER_HULL para los peñascos, COBBLE_HULL para los cantos del cauce).
 * @returns {{ x: number, z: number, r: number, top: number }}
 */
export function fitRockCollider(x, y, z, sx, sy, sz, rotX = 0, rotY = 0, rotZ = 0, yOffset = ROCK_DRAW_Y_OFFSET, hull = COBBLE_HULL) {
  const world = rockHullWorld(x, y, z, sx, sy, sz, rotX, rotY, rotZ, yOffset, hull);
  let top = -Infinity;
  const pts = [];
  // Toda la roca, también lo alto: en pendiente o al saltar el cuerpo queda por encima de la base y la parte de arriba
  // de una roca grande inclinada sobresale (la cabeza y la cámara se metían en ella)
  for (let i = 0; i < world.length; i += 3) {
    if (world[i + 1] > top) top = world[i + 1];
    pts.push(world[i], world[i + 2]);
  }
  return fitCircle(pts, top, sx, sy, sz);
}

/**
 * Puntos del contorno de la roca en el mundo, transformados como el dibujo: [x0, y0, z0, x1, y1, z1, ...].
 * @returns {number[]}
 */
export function rockHullWorld(x, y, z, sx, sy, sz, rotX = 0, rotY = 0, rotZ = 0, yOffset = ROCK_DRAW_Y_OFFSET, hull = COBBLE_HULL) {
  // Matriz de giro como THREE.Euler 'XYZ' (R = Rx · Ry · Rz)
  const a = Math.cos(rotX), b = Math.sin(rotX);
  const c = Math.cos(rotY), d = Math.sin(rotY);
  const e = Math.cos(rotZ), f = Math.sin(rotZ);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  const m11 = c * e, m12 = -c * f, m13 = d;
  const m21 = af + be * d, m22 = ae - bf * d, m23 = -b * c;
  const m31 = bf - ae * d, m32 = be + af * d, m33 = a * c;
  const baseY = y + yOffset;

  const out = [];
  for (const [px, py, pz] of hull) {
    const lx = px * sx;
    const ly = py * sy;
    const lz = pz * sz;
    out.push(x + m11 * lx + m12 * ly + m13 * lz, baseY + m21 * lx + m22 * ly + m23 * lz, z + m31 * lx + m32 * ly + m33 * lz);
  }
  return out;
}

/** Cilindro que envuelve la huella (pts = [x, z, ...]) de la roca. */
function fitCircle(pts, top, sx, sy, sz) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < minX) minX = pts[i];
    if (pts[i] > maxX) maxX = pts[i];
    if (pts[i + 1] < minZ) minZ = pts[i + 1];
    if (pts[i + 1] > maxZ) maxZ = pts[i + 1];
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  let r = 0;
  for (let i = 0; i < pts.length; i += 2) r = Math.max(r, Math.hypot(pts[i] - cx, pts[i + 1] - cz));
  // El contorno es una muestra de puntos: la cima real puede quedar hasta ~3.5 % de la altura por encima
  return { x: cx, z: cz, r: r * RADIUS_FIT, top: top + TOP_MARGIN * Math.max(sx, sy, sz) };
}
