// shared/hitbox.js
// Caja de impacto de los jugadores: cápsulas pegadas al cuerpo (cabeza, pecho, estómago, brazos y piernas) en cada postura, y
// el daño de cada zona. Es LA MISMA para todos los personajes: ninguno da ventaja por ser más ancho o llevar sombrero.
//
// Antes era un cilindro de 1,06 m de ancho con la cabeza en su 26 % de arriba: entraban balas que pasaban al lado, agachado la
// cabeza dibujada quedaba por encima (tiros a la cara que fallaban) y cuerpo a tierra solo cubría el centro.
//
// Las medidas salen de los huesos del soldado animado de verdad, en el marco del cuerpo (+Y arriba, +Z al frente, +X su
// izquierda; metros desde los pies): `node tools/hitbox_measure.mjs`. Si cambia una animación, volver a medir.
// @ts-check
import { MOVE_MODE, PLAYER_STATE } from './config.js';

/** @typedef {'head' | 'chest' | 'stomach' | 'arm' | 'leg'} HitZone */

/**
 * Daño por zona (la cabeza usa el `headshotMult` de cada arma). Un tiro que entra por un brazo y sigue hacia el pecho o la
 * cabeza cuenta como el pecho o la cabeza: el arma en la mano no hace de escudo.
 */
export const ZONE_DAMAGE = Object.freeze({ head: 1, chest: 1, stomach: 1.1, arm: 0.9, leg: 0.75 });

/** @param {HitZone} zone @param {{ headshotMult?: number }} spec */
export function zoneDamageMult(zone, spec) {
  return zone === 'head' ? spec.headshotMult || 1 : ZONE_DAMAGE[zone] ?? 1;
}

// Cápsulas [zona, x1, y1, z1, x2, y2, z2, radio] por postura
const TORSO = [
  ['head', 0, 1.52, 0.04, 0, 1.66, 0.07, 0.13],
  ['chest', 0, 1.1, -0.03, 0, 1.28, 0, 0.19],
  ['chest', -0.13, 1.32, -0.02, 0.13, 1.32, 0.06, 0.1],
  ['stomach', 0, 0.92, -0.03, 0, 1.04, -0.03, 0.17],
  ['arm', 0.19, 1.33, 0.1, 0.13, 1.12, 0.21, 0.07],
  ['arm', 0.13, 1.12, 0.21, -0.02, 1.2, 0.38, 0.06],
  ['arm', -0.19, 1.33, -0.04, -0.33, 1.15, 0, 0.07],
  ['arm', -0.33, 1.15, 0, -0.22, 1.27, 0.18, 0.06]
];
const CROUCH_TORSO = [
  ['head', -0.17, 1.25, 0.32, -0.21, 1.35, 0.43, 0.135],
  ['chest', 0, 0.92, 0.08, -0.1, 1.1, 0.2, 0.18],
  ['chest', -0.24, 1.12, 0.12, -0.05, 1.1, 0.38, 0.1],
  ['stomach', 0.01, 0.78, 0.08, 0.01, 0.9, 0.08, 0.17],
  ['arm', -0.03, 1.09, 0.42, 0.02, 0.88, 0.5, 0.07],
  ['arm', 0.02, 0.88, 0.5, -0.08, 1, 0.63, 0.06],
  ['arm', -0.26, 1.13, 0.11, -0.36, 0.93, 0.2, 0.07],
  ['arm', -0.36, 0.93, 0.2, -0.28, 1.06, 0.38, 0.06]
];
/** Las dos piernas a la vez: [dx, y, z] de cadera, rodilla y pie, y los radios del muslo y la pantorrilla. */
const legs = (hip, knee, foot, thigh, shin) => [1, -1].flatMap((s) => [
  ['leg', s * hip[0], hip[1], hip[2], s * knee[0], knee[1], knee[2], thigh],
  ['leg', s * knee[0], knee[1], knee[2], s * foot[0], foot[1], foot[2], shin]
]);

export const HITBOX_POSES = /** @type {Record<string, any[][]>} */ ({
  stand: [
    ...TORSO,
    ['leg', 0.07, 0.84, 0.03, 0.01, 0.53, 0.2, 0.1], ['leg', 0.01, 0.53, 0.2, 0.08, 0.08, 0.24, 0.08],
    ['leg', -0.08, 0.84, -0.07, -0.17, 0.49, -0.11, 0.1], ['leg', -0.17, 0.49, -0.11, -0.06, 0.1, -0.25, 0.08]
  ],
  // Andando y corriendo las piernas van y vienen: cápsulas algo más gruesas en su recorrido medio
  walk: [...TORSO, ...legs([0.09, 0.85, 0], [0.12, 0.52, 0.04], [0.09, 0.16, -0.12], 0.12, 0.14)],
  crouch: [
    ...CROUCH_TORSO,
    ['leg', 0.08, 0.69, 0.15, 0.01, 0.53, 0.47, 0.1], ['leg', 0.01, 0.53, 0.47, 0.05, 0.1, 0.42, 0.08],
    ['leg', -0.05, 0.69, 0.01, -0.19, 0.36, 0.11, 0.1], ['leg', -0.19, 0.36, 0.11, -0.15, 0.18, -0.27, 0.08]
  ],
  crouchWalk: [...CROUCH_TORSO, ...legs([0.07, 0.71, 0.08], [0.1, 0.46, 0.3], [0.1, 0.17, 0.05], 0.12, 0.14)],
  // Tirado de lado, con las piernas por delante (el medio segundo central; entra y sale de pie)
  slide: [
    ['head', -0.4, 0.67, -0.18, -0.5, 0.72, -0.12, 0.18],
    ['chest', -0.07, 0.47, -0.1, -0.3, 0.6, -0.18, 0.2],
    ['stomach', 0, 0.41, -0.02, -0.05, 0.48, -0.07, 0.19],
    ['arm', -0.28, 0.62, -0.05, -0.16, 0.46, 0.21, 0.09],
    ['leg', 0.03, 0.38, 0.05, -0.04, 0.31, 0.42, 0.11], ['leg', -0.04, 0.31, 0.42, 0, 0.12, 0.78, 0.09],
    ['leg', -0.06, 0.36, 0, -0.27, 0.18, 0.12, 0.11], ['leg', -0.27, 0.18, 0.12, 0.06, 0.15, 0.26, 0.1]
  ],
  // Cuerpo a tierra: de la cabeza a los pies a lo largo del cuerpo
  prone: [
    ['head', 0.02, 0.45, 0.5, 0.02, 0.53, 0.62, 0.13],
    ['chest', 0, 0.32, 0.1, 0.01, 0.34, 0.37, 0.18],
    ['stomach', 0, 0.3, -0.06, 0, 0.31, 0.06, 0.17],
    ['arm', 0.16, 0.3, 0.49, -0.02, 0.36, 0.88, 0.08], ['arm', -0.18, 0.37, 0.4, -0.21, 0.35, 0.64, 0.08],
    ['leg', 0.08, 0.27, -0.13, 0.26, 0.16, -0.43, 0.1], ['leg', 0.26, 0.16, -0.43, 0.13, 0.17, -0.86, 0.09],
    ['leg', -0.1, 0.27, -0.12, -0.36, 0.18, -0.37, 0.1], ['leg', -0.36, 0.18, -0.37, -0.34, 0.18, -0.82, 0.09]
  ],
  // Abatido (modo Equipos): a gatas, sobre manos y rodillas. Medido con `node tools/hitbox_measure.mjs` (estado `abatido`)
  downed: [
    ['head', -0.005, 0.69, 0.45, -0.015, 0.76, 0.54, 0.14],
    ['chest', 0, 0.55, 0.05, 0, 0.57, 0.28, 0.19],
    ['chest', -0.14, 0.56, 0.3, 0.14, 0.56, 0.3, 0.1],
    ['stomach', 0, 0.5, -0.14, 0, 0.52, -0.02, 0.17],
    ['arm', 0.04, 0.53, 0.45, 0.07, 0.29, 0.47, 0.07], ['arm', 0.07, 0.29, 0.47, 0.08, 0.06, 0.5, 0.07],
    ['arm', -0.19, 0.55, 0.29, -0.22, 0.3, 0.31, 0.07], ['arm', -0.22, 0.3, 0.31, -0.22, 0.07, 0.34, 0.07],
    ['leg', 0.09, 0.47, -0.21, 0.13, 0.1, -0.19, 0.1], ['leg', 0.13, 0.1, -0.19, 0.13, 0.07, -0.59, 0.09],
    ['leg', -0.09, 0.48, -0.21, -0.13, 0.11, -0.19, 0.1], ['leg', -0.13, 0.11, -0.19, -0.13, 0.07, -0.58, 0.09]
  ],
  crawl: [
    ['head', -0.07, 0.48, 0.13, -0.1, 0.54, 0.28, 0.15],
    ['chest', -0.02, 0.41, -0.27, -0.05, 0.42, 0, 0.18],
    ['stomach', 0, 0.38, -0.42, -0.02, 0.4, -0.28, 0.17],
    ['arm', 0.07, 0.33, 0.09, 0.03, 0.16, 0.38, 0.1], ['arm', -0.25, 0.4, 0, -0.18, 0.3, 0.36, 0.09],
    ['leg', 0.09, 0.34, -0.48, 0.33, 0.16, -0.67, 0.11], ['leg', 0.33, 0.16, -0.67, 0.21, 0.19, -1.08, 0.11],
    ['leg', -0.07, 0.36, -0.51, -0.25, 0.2, -0.78, 0.11], ['leg', -0.25, 0.2, -0.78, -0.19, 0.19, -1.16, 0.11]
  ],
  air: [
    ['head', 0.01, 1.55, 0.1, 0.02, 1.7, 0.16, 0.14],
    ['chest', 0, 1.16, -0.01, 0.01, 1.32, 0.08, 0.19],
    ['chest', -0.13, 1.37, 0.1, 0.13, 1.37, 0.12, 0.1],
    ['stomach', 0, 0.98, -0.03, 0, 1.1, -0.03, 0.17],
    ['arm', 0.19, 1.38, 0.18, 0.02, 1.26, 0.58, 0.08], ['arm', -0.19, 1.38, 0.14, -0.23, 1.28, 0.4, 0.08],
    ['leg', 0.09, 0.93, -0.03, 0.1, 0.62, 0.14, 0.11], ['leg', 0.1, 0.62, 0.14, 0.06, 0.22, 0.14, 0.1],
    ['leg', -0.09, 0.93, -0.05, -0.1, 0.6, -0.16, 0.11], ['leg', -0.1, 0.6, -0.16, -0.08, 0.5, -0.5, 0.1]
  ],
  // De rodillas junto a un caído o a un mortero (el cuerpo queda algo a su izquierda)
  kneel: [
    ['head', 0.23, 1.13, 0.33, 0.26, 1.25, 0.42, 0.15],
    ['chest', 0.26, 0.74, 0.2, 0.24, 0.94, 0.28, 0.19],
    ['chest', 0.07, 0.94, 0.33, 0.43, 1, 0.28, 0.1],
    ['stomach', 0.27, 0.6, 0.18, 0.26, 0.72, 0.2, 0.17],
    ['arm', 0.44, 1, 0.28, 0.42, 0.85, 0.34, 0.09], ['arm', 0.05, 0.93, 0.34, -0.1, 0.62, 0.45, 0.1],
    ['leg', 0.37, 0.51, 0.15, 0.56, 0.56, 0.47, 0.1], ['leg', 0.56, 0.56, 0.47, 0.56, 0.1, 0.42, 0.08],
    ['leg', 0.19, 0.49, 0.18, 0.16, 0.19, 0.41, 0.1], ['leg', 0.16, 0.19, 0.41, 0.08, 0.22, 0.03, 0.09]
  ],
  swim: [
    ['head', 0, 1.43, 0.44, 0, 1.55, 0.52, 0.14],
    ['chest', 0, 1.32, 0.02, 0, 1.36, 0.28, 0.19],
    ['stomach', 0, 1.34, -0.12, 0, 1.32, 0, 0.17],
    ['arm', 0.19, 1.37, 0.27, 0.3, 1.2, 0.4, 0.12], ['arm', -0.19, 1.37, 0.27, -0.28, 1.2, 0.4, 0.12],
    ...legs([0.09, 1.35, -0.2], [0.2, 1.23, -0.46], [0.16, 1.32, -0.86], 0.12, 0.13)
  ],
  float: [
    ['head', 0.02, 1.42, 0.18, 0.04, 1.52, 0.29, 0.14],
    ['chest', 0.03, 1.04, -0.07, 0.02, 1.24, 0.05, 0.19],
    ['stomach', 0.02, 0.9, -0.14, 0.03, 1, -0.1, 0.17],
    ['arm', 0.21, 1.27, 0.15, 0.38, 1.2, 0.43, 0.1], ['arm', -0.18, 1.27, 0.12, -0.37, 1.2, 0.4, 0.1],
    ...legs([0.09, 0.85, -0.18], [0.15, 0.59, 0.05], [0.19, 0.28, -0.14], 0.13, 0.16)
  ],
  // Cayendo sin abrir: casi tumbado en el aire
  dive: [
    ['head', 0, 1.18, 0.53, 0, 1.3, 0.61, 0.14],
    ['chest', 0, 1.01, 0.11, 0, 1.08, 0.36, 0.19],
    ['stomach', 0, 0.99, -0.03, 0, 1, 0.08, 0.17],
    ['arm', 0.2, 1.15, 0.38, 0.22, 1.1, 0.17, 0.1], ['arm', -0.2, 1.15, 0.38, -0.22, 1.1, 0.17, 0.1],
    ...legs([0.09, 0.96, -0.1], [0.16, 0.87, -0.45], [0.2, 0.97, -0.85], 0.12, 0.1)
  ],
  chute: [
    ['head', 0, 1.56, 0.11, 0, 1.7, 0.15, 0.14],
    ['chest', 0, 1.1, 0.02, 0, 1.34, 0.06, 0.19],
    ['stomach', 0, 0.96, 0.01, 0, 1.06, 0.02, 0.17],
    ['arm', 0.2, 1.41, 0.04, 0.33, 1.44, 0.24, 0.08], ['arm', 0.33, 1.44, 0.24, 0.21, 1.64, 0.26, 0.07],
    ['arm', -0.2, 1.41, 0.04, -0.36, 1.47, 0.2, 0.08], ['arm', -0.36, 1.47, 0.2, -0.21, 1.64, 0.26, 0.07],
    ...legs([0.09, 0.88, 0], [0.12, 0.53, 0.01], [0.14, 0.16, -0.18], 0.11, 0.09)
  ],
  // Sentado en un vehículo: solo de la cadera para arriba (las piernas van dentro). Sin frente: cada asiento mira a un lado
  seat: [
    ['head', 0, 1.2, 0, 0, 1.31, 0, 0.18],
    ['chest', 0, 0.86, 0, 0, 1, 0, 0.26],
    ['stomach', 0, 0.62, 0, 0, 0.74, 0, 0.25]
  ]
});

/** Lo más lejos (m) que llega alguna cápsula del punto medio del cuerpo, para descartar deprisa los tiros que pasan lejos. */
const MID_Y = 0.85;
const REACH = Math.max(...Object.values(HITBOX_POSES).flat().map((c) => Math.max(Math.hypot(c[1], c[2] - MID_Y, c[3]), Math.hypot(c[4], c[5] - MID_Y, c[6])) + c[7])) + 0.2;

/**
 * Postura de impacto de un jugador (la misma información con la que los clientes eligen su animación).
 * @param {any} p
 */
export function hitboxPoseOf(p) {
  if (p.state === PLAYER_STATE.VEHICLE) return 'seat';
  if (p.state === PLAYER_STATE.SKYDIVING) return 'dive';
  if (p.state === PLAYER_STATE.PARACHUTING) return 'chute';
  const m = p.moveMode;
  if (p.isSwimming || p.state === PLAYER_STATE.SWIMMING || m === MOVE_MODE.SWIM || m === MOVE_MODE.SWIM_FAST) return m === MOVE_MODE.SWIM_IDLE ? 'float' : 'swim';
  if (p.downed > 0) return 'downed';
  if (p.isProne || p.isDiving || m === MOVE_MODE.PRONE_IDLE || m === MOVE_MODE.PRONE_CRAWL || m === MOVE_MODE.DIVE) return m === MOVE_MODE.PRONE_CRAWL ? 'crawl' : 'prone';
  if (p.isSliding) return 'slide';
  if (p.reviving || m === MOVE_MODE.REVIVING || m === MOVE_MODE.DEPLOYED) return 'kneel';
  if (p.isCrouching) return m === MOVE_MODE.CROUCH_WALK ? 'crouchWalk' : 'crouch';
  if (m === MOVE_MODE.JUMP || m === MOVE_MODE.FALL) return 'air';
  return m === MOVE_MODE.WALK || m === MOVE_MODE.SPRINT ? 'walk' : 'stand';
}

/** Al mirar arriba o abajo el tronco se inclina: lo que se mueve hacia delante (m) por metro sobre la cintura y radián. */
const LEAN = 0.3;
const WAIST_Y = 1.0;
const LEANS = new Set(['stand', 'walk', 'air', 'crouch', 'crouchWalk']);

/**
 * Entrada de un rayo (origen o, dirección unitaria d) en la cápsula a-b de radio r; -1 si no la toca. Dentro de ella, 0.
 */
export function rayCapsule(ox, oy, oz, dx, dy, dz, ax, ay, az, bx, by, bz, r) {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const oax = ox - ax, oay = oy - ay, oaz = oz - az;
  const baba = bax * bax + bay * bay + baz * baz;
  const bard = bax * dx + bay * dy + baz * dz;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = dx * oax + dy * oay + dz * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  const k = Math.min(1, Math.max(0, baoa / baba));
  if (oaoa - 2 * k * baoa + k * k * baba <= r * r) return 0;
  const a = baba - bard * bard;
  if (a > 1e-9) {
    const b = baba * rdoa - baoa * bard;
    const c = baba * oaoa - baoa * baoa - r * r * baba;
    const h = b * b - a * c;
    if (h < 0) return -1;
    const t = (-b - Math.sqrt(h)) / a;
    const y = baoa + t * bard;
    if (y > 0 && y < baba) return t >= 0 ? t : -1;
    // Una de las dos puntas
    const ex = y <= 0 ? oax : ox - bx, ey = y <= 0 ? oay : oy - by, ez = y <= 0 ? oaz : oz - bz;
    const eb = dx * ex + dy * ey + dz * ez;
    const eh = eb * eb - (ex * ex + ey * ey + ez * ez - r * r);
    if (eh < 0) return -1;
    const te = -eb - Math.sqrt(eh);
    return te >= 0 ? te : -1;
  }
  // Rayo a lo largo de la cápsula: la punta de delante
  const front = bard > 0;
  const ex = front ? oax : ox - bx, ey = front ? oay : oy - by, ez = front ? oaz : oz - bz;
  const eb = dx * ex + dy * ey + dz * ez;
  const eh = eb * eb - (ex * ex + ey * ey + ez * ez - r * r);
  if (eh < 0) return -1;
  const te = -eb - Math.sqrt(eh);
  return te >= 0 ? te : -1;
}

/**
 * Centro de una zona del cuerpo en el mundo (a dónde apuntan los bots).
 * @param {any} p
 * @param {HitZone} zone
 * @param {{ x: number, y: number, z: number }} out
 */
export function bodyPoint(p, zone, out) {
  const pose = hitboxPoseOf(p);
  const k = HITBOX_POSES[pose].find((c) => c[0] === zone) || HITBOX_POSES[pose][0];
  const yaw = pose === 'seat' ? 0 : p.yaw || 0;
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const lx = (k[1] + k[4]) / 2, lz = (k[3] + k[6]) / 2;
  out.x = p.x + lx * c + lz * s;
  out.y = p.y + (k[2] + k[5]) / 2;
  out.z = p.z - lx * s + lz * c;
  return out;
}

/**
 * ¿Dónde le da un rayo a un cuerpo? Zona y metros hasta él (objeto reutilizado), o null.
 * @param {{ x: number, y: number, z: number }} o origen
 * @param {{ x: number, y: number, z: number }} d dirección unitaria
 * @param {{ x: number, y: number, z: number, yaw?: number, pitch?: number, pose: string }} body pies, giro, mirada y postura
 * @param {number} maxDist
 * @param {number} [inflate] m de más en cada cápsula (el machete: es un tajo, no un punto)
 * @returns {{ dist: number, zone: HitZone } | null}
 */
export function rayHitsBody(o, d, body, maxDist, inflate = 0) {
  const rx = o.x - body.x;
  const ry = o.y - body.y;
  const rz = o.z - body.z;
  // Lejos de la línea del tiro: ni se mira
  const along = -(rx * d.x + (ry - MID_Y) * d.y + rz * d.z);
  const reach = REACH + inflate;
  if (along < -reach || along > maxDist + reach) return null;
  const cx = rx + d.x * along, cy = ry - MID_Y + d.y * along, cz = rz + d.z * along;
  if (cx * cx + cy * cy + cz * cz > reach * reach) return null;
  const pose = HITBOX_POSES[body.pose] || HITBOX_POSES.stand;
  // Al marco del cuerpo (el giro del avatar lleva su +Z a (sin yaw, cos yaw))
  const yaw = body.pose === 'seat' ? 0 : body.yaw || 0;
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const lox = rx * c - rz * s, loz = rx * s + rz * c;
  const ldx = d.x * c - d.z * s, ldz = d.x * s + d.z * c;
  const lean = body.pitch && LEANS.has(body.pose) ? -Math.max(-1, Math.min(1, body.pitch)) * LEAN : 0;
  let best = Infinity;
  let zone = null;
  let core = Infinity; // lo primero que no es un brazo
  let coreZone = null;
  for (let i = 0; i < pose.length; i++) {
    const k = pose[i];
    const za = k[3] + (lean && k[2] > WAIST_Y ? (k[2] - WAIST_Y) * lean : 0);
    const zb = k[6] + (lean && k[5] > WAIST_Y ? (k[5] - WAIST_Y) * lean : 0);
    const t = rayCapsule(lox, ry, loz, ldx, d.y, ldz, k[1], k[2], za, k[4], k[5], zb, k[7] + inflate);
    if (t < 0 || t > maxDist) continue;
    if (t < best) {
      best = t;
      zone = k[0];
    }
    if (k[0] !== 'arm' && t < core) {
      core = t;
      coreZone = k[0];
    }
  }
  if (zone === null) return null;
  _hit.dist = best;
  _hit.zone = zone === 'arm' && coreZone && coreZone !== 'leg' ? coreZone : zone;
  return _hit;
}
const _hit = { dist: 0, zone: /** @type {HitZone} */ ('chest') };
