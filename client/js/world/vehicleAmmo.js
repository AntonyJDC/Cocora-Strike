// client/js/world/vehicleAmmo.js
// Munición a la vista de los vehículos y las piezas que la llevan: los dos misiles del camión (un objeto por misil, en su
// riel), sus cunas, pistones y elevadores de recarga; los doce cohetes del Little Bird en sus lanzadores y los haces de
// cañones de las miniguns; y los mismos misiles y cohetes en vuelo (world/explosivesFx.js createProjectileMesh). Las
// mueve world/vehicleRig.js con la munición y la recarga del servidor.
//
// Las medidas del camión salen de tools/split_truck_missiles.mjs, que quitó los misiles fundidos en la malla de Meshy:
// ejes a x 0.642 y -0.664, radio 0.227, 7 m de largo, rampa inclinada 0.2173 rad en el modelo (gunRest).
import * as THREE from 'three';
import { HELI_POD, VEHICLE_TYPES } from '../../../shared/vehicles.js';
import { PartsBuilder } from './vehicleParts.js';

/** Misil del camión (m): la punta en el origen, hacia +Z. */
export const TRUCK_MISSILE = Object.freeze({ length: 7.0, r: 0.227, finSpan: 0.8 });
/** Cohete de 70 mm del Little Bird (m): la punta en el origen, hacia +Z. */
export const HELI_ROCKET = Object.freeze({ length: 1.06, r: 0.034 });
/** Obús de 125 mm (m). */
export const TANK_SHELL = Object.freeze({ length: 0.62, r: 0.0625 });

let makeMat = (m) => m;
let markShared = () => {};
/** @param {{ makeMat?: (m: THREE.Material) => THREE.Material, markShared?: (r: object) => void }} cfg */
export function configureVehicleAmmo(cfg) {
  if (cfg.makeMat) makeMat = cfg.makeMat;
  if (cfg.markShared) markShared = cfg.markShared;
}

let _partsMat = null;
/** Material de las piezas con el color en los vértices (uno para todos los vehículos). */
export function partsMaterial() {
  if (!_partsMat) {
    _partsMat = /** @type {any} */ (makeMat(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, metalness: 0.15 })));
    _partsMat.vertexColors = true;
    _partsMat.name = 'vehicleParts';
    markShared(_partsMat);
  }
  return _partsMat;
}

const _geos = new Map();
/** Geometría compartida por todas las copias. */
export function partsGeo(key, make) {
  let g = _geos.get(key);
  if (!g) {
    g = make();
    markShared(g);
    _geos.set(key, g);
  }
  return g;
}

/** Malla con nombre de piezas unidas. */
export function partsMesh(key, make, name = key) {
  const m = new THREE.Mesh(partsGeo(key, make), partsMaterial());
  m.name = name;
  m.castShadow = true;
  return m;
}

const WHITE = '#e6e3d8';
const WHITE_2 = '#d3d0c4';
const BAND = '#b99a2c';
const SEAM = '#7c7a70';
const SOOT = '#26221e';
const OLIVE = '#4c4b36';
const OLIVE_D = '#37372a';
const STEEL = '#8b8d88';
const HOLE = '#0c0c0b';

function missileBody() {
  const { r, length: L } = TRUCK_MISSILE;
  const b = new PartsBuilder();
  // Ojiva, cuerpo en dos tonos con sus juntas y las franjas amarillas del modelo, y la tobera
  b.lathe([[-0.28, 0.062], [-0.12, 0.034], [0, 0.004]], SEAM);
  b.lathe([[-1.35, r], [-1.0, 0.212], [-0.65, 0.162], [-0.28, 0.062]], WHITE);
  b.lathe([[-1.46, r], [-1.35, r]], BAND);
  b.lathe([[-2.62, r], [-1.46, r]], WHITE);
  b.lathe([[-2.66, r + 0.003], [-2.62, r + 0.003]], SEAM);
  b.lathe([[-5.3, r], [-2.66, r]], WHITE_2);
  b.lathe([[-5.4, r + 0.004], [-5.3, r + 0.004]], BAND);
  b.lathe([[-6.78, r], [-5.4, r]], WHITE);
  b.lathe([[-L, 0.185], [-6.78, r]], SEAM);
  b.lathe([[-L + 0.35, 0.09], [-L, 0.175]], SOOT); // por dentro de la tobera
  b.lathe([[-L + 0.12, 0.004], [-L + 0.12, 0.185]], SOOT);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    b.fin([[-3.65, r - 0.02], [-3.55, r + 0.09], [-3.15, r + 0.06], [-2.85, r - 0.02]], 0.022, a, WHITE);
  }
  return b.build();
}

function missileFins() {
  const { r, finSpan } = TRUCK_MISSILE;
  const b = new PartsBuilder();
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    b.fin([[-6.72, r - 0.03], [-6.78, finSpan], [-6.2, finSpan], [-5.42, r - 0.03]], 0.03, a, WHITE);
    b.fin([[-6.8, finSpan - 0.06], [-6.8, finSpan + 0.006], [-6.18, finSpan + 0.006], [-6.14, finSpan - 0.06]], 0.034, a, SEAM);
  }
  return b.build();
}

/**
 * Misil del camión: cuerpo y, en `fins` (userData.fins por nombre 'missileFins'), las aletas de cola, que se pliegan
 * (escala en x e y) para subir por la trampilla. El mismo en el riel y en vuelo.
 * @param {string} [name]
 */
export function createTruckMissile(name = 'truckMissile') {
  const g = new THREE.Group();
  g.name = name;
  const body = partsMesh('missileBody', missileBody);
  const fins = partsMesh('missileFins', missileFins);
  g.add(body, fins);
  return g;
}

/** @param {boolean} folded aletas plegadas (dentro del tubo) */
function heliRocketGeo(folded = false) {
  const { r, length: L } = HELI_ROCKET;
  const b = new PartsBuilder();
  b.lathe([[-0.04, 0.02], [0, 0.006]], STEEL, 10);
  b.lathe([[-0.3, r], [-0.16, r * 0.92], [-0.04, 0.02]], '#5d6a34', 10);
  b.lathe([[-0.33, r + 0.001], [-0.3, r + 0.001]], BAND, 10);
  b.lathe([[-L, r], [-0.33, r]], WHITE_2, 10);
  b.lathe([[-L + 0.005, 0.002], [-L, r]], SOOT, 10);
  if (!folded) for (let i = 0; i < 3; i++) b.fin([[-L, r * 0.8], [-L - 0.02, 0.1], [-L + 0.1, 0.1], [-L + 0.16, r * 0.8]], 0.008, (i * 2 * Math.PI) / 3, SEAM);
  return b.build();
}

function tankShellGeo() {
  const { r, length: L } = TANK_SHELL;
  const b = new PartsBuilder();
  b.lathe([[-0.3, r], [-0.16, r * 0.8], [-0.05, r * 0.4], [0, 0.008]], '#4a5230', 12);
  b.lathe([[-0.5, r], [-0.3, r]], '#4a5230', 12);
  b.lathe([[-0.54, r * 1.04], [-0.5, r * 1.04]], '#a8642c', 12);
  b.lathe([[-L, r * 0.86], [-0.54, r]], '#33361f', 12);
  b.lathe([[-L + 0.004, 0.002], [-L, r * 0.86]], SOOT, 12);
  return b.build();
}

/**
 * Proyectil de un arma de vehículo en vuelo (punta en el origen, hacia +Z) o null si el tipo no es de vehículo.
 * `tail`: dónde va la llama del motor (m, hacia atrás).
 * @param {string} type veh_missile | heli_rocket | tank_shell
 * @returns {{ mesh: THREE.Object3D, tail: number, flame: number } | null}
 */
export function createVehicleProjectile(type) {
  if (type === 'veh_missile') return { mesh: createTruckMissile(), tail: TRUCK_MISSILE.length, flame: 3.4 };
  if (type === 'heli_rocket') return { mesh: partsMesh('heliRocket', () => heliRocketGeo()), tail: HELI_ROCKET.length, flame: 1.1 };
  if (type === 'tank_shell') return { mesh: partsMesh('tankShell', tankShellGeo), tail: TANK_SHELL.length, flame: 0 };
  return null;
}

/** Último tramo del tubo del tanque con su ánima negra, hasta la boca (shared/vehicles.js muzzle). */
export function createTankMuzzle(mount) {
  const m = partsMesh('tankMuzzle', () => {
    const b = new PartsBuilder();
    b.lathe([[-1.15, 0.101], [-0.16, 0.101], [-0.15, 0.112], [-0.005, 0.112], [0, 0.104], [0, 0.066]], '#2c2d26', 14);
    b.lathe([[-0.22, 0.004], [-0.22, 0.066], [0, 0.066]].reverse(), HOLE, 14);
    b.add(new THREE.CircleGeometry(0.066, 14), HOLE, [0, 0, -0.03]);
    return b.build();
  });
  m.position.set(mount.muzzle[0] - mount.gun[0], mount.muzzle[1] - mount.gun[1], mount.muzzle[2] - mount.gun[2]);
  return m;
}

// ------------------------------------------------------------------- rampa del camión
/** Trampillas de la plataforma (m, ejes del vehículo): dónde suben los misiles nuevos. */
export const TRUCK_HATCH = Object.freeze({ x: 0.96, y: 2.02, z0: -4.75, z1: 0.35, w: 0.5 });
/** Altura del eje del misil guardado bajo la plataforma y lo que se levanta sobre el riel para pasar (m). */
const STORED_Y = 1.56;
const PASS_OVER = 0.16;
const STORED_FWD = 0.42;

/** Rieles, cunas y travesaños (marco horizontal de la rampa, origen en su pivote). */
function truckRails(mount) {
  return () => {
    const b = new PartsBuilder();
    for (const m of mount.muzzles) {
      const x = m[0] - mount.gun[0];
      const y = m[1] - mount.gun[1];
      const under = y - TRUCK_MISSILE.r;
      b.box(0.15, 0.1, 5.35, x, under - 0.07, 2.75, OLIVE);
      b.box(0.05, 0.03, 5.35, x, under - 0.012, 2.75, STEEL);
      // Cunas en U bajo el misil y sus mejillas
      for (const z of [0.75, 2.6, 4.75]) {
        const cup = new THREE.TorusGeometry(TRUCK_MISSILE.r + 0.045, 0.04, 6, 12, Math.PI);
        b.add(cup, OLIVE_D, [x, y, z], [0, 0, Math.PI]);
        for (const s of [-1, 1]) b.box(0.07, 0.1, 0.16, x + s * (TRUCK_MISSILE.r + 0.045), y + 0.02, z, OLIVE);
      }
      // Tope trasero del riel
      b.box(0.2, 0.2, 0.08, x, under - 0.02, 0.02, OLIVE_D);
    }
    const y0 = mount.muzzles[0][1] - mount.gun[1] - TRUCK_MISSILE.r - 0.16;
    for (const z of [0.75, 2.6, 4.75]) b.box(1.5, 0.12, 0.14, -0.11, y0, z, OLIVE_D);
    b.box(0.5, 0.2, 4.2, -0.11, y0 - 0.12, 2.6, OLIVE);
    return b.build();
  };
}

/** Pistones de elevación: de la plataforma giratoria (marco de la torreta) a la viga (marco horizontal de la rampa). */
const RAM = Object.freeze({ x: 0.62, baseY: 2.32, baseZ: -1.55, armY: 0.3, armZ: 2.25, tube: 0.86 });

function ramTubes() {
  const b = new PartsBuilder();
  for (const s of [-1, 1]) {
    b.tube([s * RAM.x, 0, 0], [s * RAM.x, 0, RAM.tube], 0.075, OLIVE_D, 0.075, 12);
    b.tube([s * RAM.x, 0, RAM.tube - 0.06], [s * RAM.x, 0, RAM.tube], 0.088, OLIVE, 0.088, 12);
    b.box(0.18, 0.16, 0.18, s * RAM.x, 0, 0, OLIVE_D);
  }
  return b.build();
}
function ramRods() {
  const b = new PartsBuilder();
  for (const s of [-1, 1]) b.tube([s * RAM.x, 0, 0], [s * RAM.x, 0, 1], 0.046, '#c9ccca', 0.046, 10);
  return b.build();
}
/** Brazos de la bisagra de la rampa y apoyos de los pistones (marco de la torreta). */
function truckYoke(mount) {
  return () => {
    const b = new PartsBuilder();
    const [tx, ty, tz] = mount.turret;
    const [gx, gy, gz] = mount.gun;
    for (const s of [-1, 1]) {
      b.box(0.16, 0.34, 1.75, gx - tx + s * 0.46, gy - ty - 0.08, gz - tz + 0.75, OLIVE);
      b.tube([gx - tx + s * 0.36, gy - ty, gz - tz], [gx - tx + s * 0.58, gy - ty, gz - tz], 0.13, OLIVE_D, 0.13, 12);
      b.box(0.24, 0.26, 0.32, s * RAM.x, RAM.baseY - ty - 0.14, RAM.baseZ - tz, OLIVE);
    }
    b.tube([gx - tx - 0.5, gy - ty, gz - tz], [gx - tx + 0.5, gy - ty, gz - tz], 0.07, STEEL, 0.07, 10);
    return b.build();
  };
}

/** Marco y hueco negro de las trampillas (fijo) y sus dos tapas (bajan al abrirse: queda a la vista el hueco). */
function truckHatchFrames() {
  const { x, y, z0, z1, w } = TRUCK_HATCH;
  const b = new PartsBuilder();
  const len = z1 - z0;
  const zc = (z0 + z1) / 2;
  for (const s of [-1, 1]) {
    b.box(w, 0.012, len, s * x, y + 0.004, zc, HOLE);
    for (const k of [-1, 1]) b.box(0.05, 0.07, len + 0.1, s * x + k * (w / 2 + 0.02), y, zc, OLIVE_D);
    for (const z of [z0, z1]) b.box(w + 0.08, 0.07, 0.05, s * x, y, z, OLIVE_D);
  }
  return b.build();
}
function truckHatchDoors() {
  const { x, y, z0, z1, w } = TRUCK_HATCH;
  const b = new PartsBuilder();
  const len = z1 - z0;
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const z = z0 + (len * (i + 0.5)) / 3;
      b.box(w - 0.02, 0.02, len / 3 - 0.03, s * x, y + 0.02, z, OLIVE);
      b.box(w - 0.2, 0.012, 0.05, s * x, y + 0.034, z, OLIVE_D);
    }
  }
  return b.build();
}
/** Postes del elevador (alto 1: se estiran) y la cuna de cada misil. */
const POST_Z = Object.freeze([-3.7, -0.75]);
function loaderPosts() {
  const b = new PartsBuilder();
  for (const s of [-1, 1]) for (const z of POST_Z) b.tube([s * TRUCK_HATCH.x, 0, z], [s * TRUCK_HATCH.x, 1, z], 0.05, '#c9ccca', 0.05, 8);
  return b.build();
}
function loaderCradle(side) {
  return () => {
    const b = new PartsBuilder();
    const r = TRUCK_MISSILE.r;
    for (const z of POST_Z) {
      b.add(new THREE.TorusGeometry(r + 0.03, 0.03, 5, 10, Math.PI * 0.7), OLIVE_D, [0, r, z], [0, 0, Math.PI * 1.15]);
      // El brazo que corre del poste al riel
      b.box(0.66, 0.06, 0.12, side * 0.27, -0.06, z, OLIVE);
    }
    return b.build();
  };
}

/**
 * Cuelga de los pivotes de la rampa del camión todo lo que no es carcasa: rieles, misiles, pistones, trampillas y
 * elevadores. `rail`: grupo en el marco horizontal de la rampa (la malla viene inclinada gunRest).
 * @param {THREE.Object3D} root
 * @param {THREE.Object3D} turret pivote del giro
 * @param {THREE.Object3D} gun pivote del cabeceo
 * @param {import('../../../shared/vehicleWeapons.js').VehicleMount} mount
 */
export function addTruckLauncher(root, turret, gun, mount) {
  const rail = new THREE.Group();
  rail.name = 'launchRail';
  rail.rotation.x = -(mount.gunRest || 0);
  gun.add(rail);
  rail.add(partsMesh('truckRails', truckRails(mount)));
  mount.muzzles.forEach((m, k) => {
    const missile = createTruckMissile(`round_${k}`);
    missile.position.set(m[0] - mount.gun[0], m[1] - mount.gun[1], m[2] - mount.gun[2]);
    rail.add(missile);
    const cradle = partsMesh(`loaderCradle${k}`, loaderCradle(Math.sign(m[0])), `loaderCradle_${k}`);
    cradle.visible = false;
    root.add(cradle);
  });
  turret.add(partsMesh('truckYoke', truckYoke(mount)));
  turret.add(partsMesh('ramTubes', ramTubes), partsMesh('ramRods', ramRods));
  const doors = partsMesh('hatchDoors', truckHatchDoors);
  doors.castShadow = false;
  const frames = partsMesh('hatchFrames', truckHatchFrames);
  frames.castShadow = false;
  const posts = partsMesh('loaderPosts', loaderPosts);
  posts.visible = false;
  root.add(frames, doors, posts);
}

/**
 * Pistones de la rampa con la rampa a `pitch`: giran en su apoyo y el vástago se estira hasta la viga.
 * @param {THREE.Object3D} tubes
 * @param {THREE.Object3D} rods
 * @param {import('../../../shared/vehicleWeapons.js').VehicleMount} mount
 * @param {number} pitch
 */
export function poseTruckRams(tubes, rods, mount, pitch) {
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  const ty = mount.turret[1];
  const tz = mount.turret[2];
  // Punto de la viga en el marco de la torreta
  const ay = RAM.armY * c + RAM.armZ * s + mount.gun[1] - ty;
  const az = -RAM.armY * s + RAM.armZ * c + mount.gun[2] - tz;
  const by = RAM.baseY - ty;
  const bz = RAM.baseZ - tz;
  const dy = ay - by;
  const dz = az - bz;
  const len = Math.hypot(dy, dz);
  const rx = -Math.atan2(dy, dz);
  tubes.position.set(0, by, bz);
  tubes.rotation.x = rx;
  rods.position.set(0, by, bz);
  rods.rotation.x = rx;
  rods.scale.z = len;
}

/**
 * Misil `k` y su elevador en la recarga (pose de vehicleReload.truckReloadPose). El misil cuelga del riel, que está
 * guardado (recto y horizontal): su marco es el del vehículo movido al pivote.
 * @param {THREE.Object3D} missile
 * @param {THREE.Object3D | null} cradle
 * @param {THREE.Object3D | null} fins
 * @param {import('../../../shared/vehicleWeapons.js').VehicleMount} mount
 * @param {number} k
 * @param {Record<string, number>} pose
 */
export function poseTruckReload(missile, cradle, fins, mount, k, pose) {
  const m = mount.muzzles[k];
  const side = Math.sign(m[0]);
  const outX = side * TRUCK_HATCH.x;
  const x = outX + (m[0] - outX) * pose.slide;
  const top = m[1] + PASS_OVER;
  const y = STORED_Y + (top - STORED_Y) * pose.rise - PASS_OVER * pose.seat;
  // Guardado va algo más adelante: la cola no asoma por detrás de la plataforma
  missile.position.set(x - mount.gun[0], y - mount.gun[1], m[2] - mount.gun[2] + STORED_FWD * (1 - pose.slide));
  if (fins) {
    const f = 0.42 + 0.58 * pose.fins;
    fins.scale.set(f, f, 1);
  }
  if (cradle) {
    cradle.visible = pose.arm > 0.01;
    // Se queda bajo el misil hasta que se posa; después sale de lado y baja
    const back = 1 - pose.arm;
    const seated = pose.seat >= 1;
    const cx = seated ? m[0] + (outX - m[0]) * Math.min(1, back * 2.2) : x;
    const cy = seated ? m[1] - TRUCK_MISSILE.r - 0.03 - Math.max(0, back - 0.45) * 2.6 : y - TRUCK_MISSILE.r - 0.03;
    cradle.position.set(cx, cy, 0);
  }
}

/** Alto de los postes: del hueco a la cuna. */
export function poseLoaderPosts(posts, cradleY, shown) {
  posts.visible = shown && cradleY > TRUCK_HATCH.y - 0.35;
  posts.position.y = TRUCK_HATCH.y - 0.35;
  posts.scale.y = Math.max(0.01, cradleY - posts.position.y);
}

// ------------------------------------------------------------------- armas del Little Bird
const POD_R = 0.13;
const POD_LEN = HELI_POD.half * 2;
/** Boca del cohete `k` (shared/vehicles.js: por orden de salida, uno de cada lado). */
const rocketTube = (k) => VEHICLE_TYPES.littlebird.mounts[0].weaponMuzzles[1][k];

function podGeo() {
  const b = new PartsBuilder();
  const half = POD_LEN / 2;
  b.lathe([[-half, POD_R * 0.96], [-half + 0.03, POD_R], [half - 0.03, POD_R], [half, POD_R * 0.97]], OLIVE_D, 18);
  for (const z of [-0.2, 0.2]) b.lathe([[z - 0.02, POD_R + 0.004], [z + 0.02, POD_R + 0.004]], OLIVE, 18);
  for (const s of [1, -1]) {
    // Tapa con las bocas negras (delante) y las toberas (detrás)
    const face = new THREE.CircleGeometry(POD_R * 0.97, 18);
    b.add(face, '#2c2d22', [0, 0, s * half], [0, s > 0 ? 0 : Math.PI, 0]);
    // (los tubos van en hexágono: el mismo dibujo vale para los dos lados)
    for (let i = 0; i < 6; i++) {
      const [x, y] = rocketTube(i * 2);
      const tx = x - HELI_POD.x;
      const ty = y - HELI_POD.y;
      b.add(new THREE.CircleGeometry(0.036, 10), HOLE, [tx, ty, s * (half + 0.003)], [0, s > 0 ? 0 : Math.PI, 0]);
      if (s > 0) b.add(new THREE.TorusGeometry(0.037, 0.004, 4, 10), STEEL, [tx, ty, half + 0.002]);
    }
  }
  return b.build();
}

function minigunBarrels() {
  const b = new PartsBuilder();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const x = Math.cos(a) * 0.044;
    const y = Math.sin(a) * 0.044;
    b.tube([x, y, 0.14], [x, y, 0.91], 0.014, '#4a4c4e', 0.013, 7);
    b.add(new THREE.CircleGeometry(0.008, 6), HOLE, [x, y, 0.912]);
  }
  for (const z of [0.27, 0.6, 0.85]) b.tube([0, 0, z - 0.014], [0, 0, z + 0.014], 0.066, '#5f6264', 0.066, 12);
  b.tube([0, 0, 0.1], [0, 0, 0.2], 0.07, '#3a3c3d', 0.062, 12);
  return b.build();
}
function minigunBody(side) {
  return () => {
    const b = new PartsBuilder();
    b.box(0.12, 0.14, 0.3, 0, 0, 0, '#2b2d2e');
    b.tube([0, 0, 0.08], [0, 0, 0.16], 0.078, '#3a3c3d', 0.078, 12);
    b.tube([-side * 0.14, 0.02, -0.05], [-side * 0.02, 0.02, -0.05], 0.05, '#4a4c4e', 0.05, 10); // motor
    b.box(0.05, 0.1, 0.12, side * 0.08, -0.03, 0.0, '#1d1e1f'); // ventana de expulsión
    // Canaleta de la cinta hasta la barra
    b.box(0.06, 0.06, 0.16, -side * 0.03, 0.09, -0.1, '#4a4632');
    return b.build();
  };
}

const _im = new THREE.Matrix4();
/** Cuánto asoma la punta del cohete cargado y cuánto se esconde vacío el tubo (m). */
const ROCKET_OUT = 0.11;
const ROCKET_IN = -0.1;
/** En el tubo el cohete se dibuja más corto: entero asomaba por detrás del lanzador al hundirse. */
const ROCKET_TUBE_Z = 0.7;

/**
 * Miniguns y lanzacohetes del Little Bird en el pivote `gun` (cabecea con la puntería; las medidas, en ejes del
 * vehículo). Los doce cohetes son instancias de una malla (una llamada de dibujo).
 * @param {THREE.Object3D} gun
 * @param {import('../../../shared/vehicleWeapons.js').VehicleMount} mount
 */
export function addHeliWeapons(gun, mount) {
  const at = new THREE.Vector3(...mount.gun).negate();
  const mz = mount.weaponMuzzles[0][0];
  const count = mount.weaponMuzzles[1].length;
  for (const side of [1, -1]) {
    const body = partsMesh(`minigunBody${side}`, minigunBody(side), `minigunBody_${side > 0 ? 'L' : 'R'}`);
    body.position.set(side * mz[0], mz[1], mz[2] - 0.92).add(at);
    const barrels = partsMesh('minigunBarrels', minigunBarrels, `minigun_${side > 0 ? 'L' : 'R'}`);
    barrels.position.copy(body.position);
    gun.add(body, barrels);
    const p = partsMesh('rocketPod', podGeo, `rocketPod_${side > 0 ? 'L' : 'R'}`);
    p.position.set(side * HELI_POD.x, HELI_POD.y, HELI_POD.z).add(at);
    gun.add(p);
  }
  const rockets = new THREE.InstancedMesh(partsGeo('heliRocketTube', () => heliRocketGeo(true)), partsMaterial(), count);
  rockets.name = 'heliRockets';
  rockets.frustumCulled = false;
  rockets.position.copy(at);
  for (let k = 0; k < count; k++) poseHeliRocket(rockets, k, 1);
  gun.add(rockets);
}

/**
 * Cohete `k` en su tubo: push 1 = puesto (asoma la punta), 0 = hundido; < 0 = disparado (no se dibuja).
 * @param {any} rockets InstancedMesh
 */
export function poseHeliRocket(rockets, k, push) {
  if (push <= 0) {
    _im.makeScale(0, 0, 0);
  } else {
    const p = rocketTube(k);
    _im.makeScale(1, 1, ROCKET_TUBE_Z);
    _im.setPosition(p[0], p[1], p[2] + ROCKET_IN + (ROCKET_OUT - ROCKET_IN) * push);
  }
  rockets.setMatrixAt(k, _im);
  rockets.instanceMatrix.needsUpdate = true;
}

/** Punta del cohete `k` cargado en el marco de `heliRockets` (de ahí sale en vuelo). */
export function heliRocketAt(k, out) {
  const p = rocketTube(k);
  return out.set(p[0], p[1], p[2] + ROCKET_OUT);
}
