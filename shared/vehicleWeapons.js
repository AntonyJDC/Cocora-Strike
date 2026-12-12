// shared/vehicleWeapons.js
// Armas de los vehículos: torretas y armas fijas que maneja quien va en su asiento (el artillero del Humvee y del
// buggy, el conductor del tanque y del camión lanzamisiles, el piloto del Little Bird). Puro (servidor y cliente).
//
// Cada tipo de vehículo con armas trae `mounts` (shared/vehicles.js): un puesto por torreta, con el asiento que lo
// maneja, sus armas (clic izquierdo la primera, clic derecho la segunda), los pivotes de giro (torreta sobre +Y, arma
// sobre +X) y la boca. La munición es del vehículo, no del jugador: se recarga sola al vaciarse.
//
// Ángulos del puesto en ejes del vehículo: yaw 0 = hacia el morro (+Z), positivo hacia +X (como el rumbo); pitch
// positivo = arriba.
// @ts-check

import { vehicleLocalToWorld, worldToVehicleLocal } from './vehicles.js';

/**
 * @typedef {{
 *   name: string, kind: 'bullet' | 'projectile', fireRateMs: number, magSize: number, reloadMs: number, range: number,
 *   auto: boolean, sound: string, damage?: number, headshotMult?: number, spread?: number, ballistics?: string,
 *   projectile?: string, tracer?: boolean
 * }} VehicleWeapon
 *   sound: id de arma (shared/config.js WEAPONS) cuyo sonido y fogonazo se usan, o 'cannon'.
 *   ballistics: arma de shared/config.js cuya caída de bala y de daño se usan (kind 'bullet').
 *   projectile: tipo de shared/config.js EXPLOSIVES que lanza (kind 'projectile').
 * @typedef {{
 *   seat: number, weapons: string[], turret: [number, number, number] | null, gun: [number, number, number],
 *   muzzle: [number, number, number], yawArc: number, pitchMin: number, pitchMax: number, yawRate: number,
 *   pitchRate: number, eye: [number, number, number], muzzles?: [number, number, number][], gunRest?: number,
 *   weaponMuzzles?: [number, number, number][][], fpSeat?: boolean,
 *   sight?: { at: [number, number, number], fov: number, overlay: 'tank' | 'missile' | 'iron' }
 * }} VehicleMount
 *   turret: pivote del giro horizontal (null: arma fija al morro, el Little Bird); gun: pivote del cabeceo; muzzle:
 *   boca con el puesto a 0/0; eye: dónde va la cámara de primera persona (gira con la torreta); yawArc: cuánto gira
 *   a cada lado del morro (π: vuelta entera); yawRate/pitchRate: rad/s; muzzles: bocas que se alternan (cohetes a
 *   cada lado), si no `muzzle`; gunRest: cabeceo con que el modelo trae el arma (la rampa del camión, ya elevada):
 *   solo lo usa el dibujo, las bocas se dan con el arma horizontal; weaponMuzzles: las bocas de cada arma del puesto,
 *   que se alternan (el Little Bird: miniguns por dentro, cohetes por fuera), si no `muzzles`; fpSeat: en primera
 *   persona se ve desde el asiento, con las manos en los mandos (camión, Little Bird), no desde `eye`; sight: la mira
 *   del clic derecho (ejes del vehículo con el puesto a 0/0; gira y cabecea con el arma), su campo de visión vertical
 *   (grados) y su dibujo (ui/vehicleSight.js; 'iron': el alza y el guion del arma).
 */

/** @type {Readonly<Record<string, VehicleWeapon>>} */
export const VEHICLE_WEAPONS = Object.freeze({
  // M2 .50 sobre la torreta del Humvee: la del trípode, con más cinta
  turret_m2: {
    name: 'M2 .50 de torreta', kind: 'bullet', fireRateMs: 140, magSize: 100, reloadMs: 5200, range: 360, auto: true,
    sound: 'hmg_m2', ballistics: 'hmg_m2', damage: 25, headshotMult: 1.5, spread: 0.018
  },
  // Ametralladora del buggy (calibre medio, más rápida y menos daño)
  turret_m240: {
    name: 'Ametralladora del buggy', kind: 'bullet', fireRateMs: 95, magSize: 150, reloadMs: 4800, range: 300, auto: true,
    sound: 'lmg_m60', ballistics: 'lmg_m60', damage: 19, headshotMult: 1.5, spread: 0.022
  },
  // Cañón de 125 mm del tanque: un obús cada 3,8 s
  tank_cannon: {
    name: 'Cañón del tanque', kind: 'projectile', fireRateMs: 3800, magSize: 1, reloadMs: 3800, range: 420, auto: false,
    sound: 'cannon', projectile: 'tank_shell'
  },
  // Dos misiles en el lanzador del camión; recargar los dos tarda
  truck_missile: {
    name: 'Misiles del camión', kind: 'projectile', fireRateMs: 900, magSize: 2, reloadMs: 9000, range: 480, auto: false,
    sound: 'rocket_launcher', projectile: 'veh_missile'
  },
  // Little Bird: minigun (clic izquierdo) y cohetes (clic derecho) fijos al morro
  heli_minigun: {
    name: 'Minigun del helicóptero', kind: 'bullet', fireRateMs: 60, magSize: 300, reloadMs: 6000, range: 300, auto: true,
    sound: 'lmg_m60', ballistics: 'lmg_m60', damage: 15, headshotMult: 1.3, spread: 0.03
  },
  heli_rocket: {
    name: 'Cohetes del helicóptero', kind: 'projectile', fireRateMs: 260, magSize: 12, reloadMs: 7000, range: 420, auto: true,
    sound: 'rocket_launcher', projectile: 'heli_rocket'
  }
});

/** Proyectiles de los vehículos (shared/config.js EXPLOSIVES): cuál arma de vehículo los lanza. */
export const VEHICLE_PROJECTILES = Object.freeze(
  Object.fromEntries(Object.entries(VEHICLE_WEAPONS).filter(([, w]) => w.projectile).map(([id, w]) => [w.projectile, id]))
);

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Puesto que maneja quien va en el asiento `seat` (o -1).
 * @param {{ mounts?: VehicleMount[] } | undefined} type
 * @param {number} seat
 */
export function mountForSeat(type, seat) {
  const m = type?.mounts;
  if (!m) return -1;
  for (let i = 0; i < m.length; i++) if (m[i].seat === seat) return i;
  return -1;
}

/**
 * Hacia dónde quiere apuntar el puesto si su artillero mira a (yaw, pitch) del mundo: ángulos del puesto, dentro de
 * sus topes. Con el cabeceo y el alabeo del vehículo, el puesto los compensa hasta donde llega: en una cuesta el arma
 * apunta a donde se mira (sin ellos, el tiro salía desviado lo que se inclinara el vehículo).
 * @param {VehicleMount} mount
 * @param {number} heading rumbo del vehículo
 * @param {number} yaw mirada (mundo)
 * @param {number} pitch mirada (mundo)
 * @param {{ yaw: number, pitch: number, over?: number }} out over: lo que la mirada se pasa de los topes del cabeceo (rad)
 * @param {number} [vehPitch]
 * @param {number} [vehRoll]
 */
export function mountAimTarget(mount, heading, yaw, pitch, out, vehPitch = 0, vehRoll = 0) {
  let y = wrap(yaw - heading);
  let p = pitch;
  if (vehPitch || vehRoll) {
    const c = Math.cos(pitch);
    _tilt.heading = heading;
    _tilt.pitch = vehPitch;
    _tilt.roll = vehRoll;
    worldToVehicleLocal(_tilt, Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c, _l, true);
    y = Math.atan2(_l.x, _l.z);
    p = Math.asin(clamp(_l.y, -1, 1));
  }
  out.yaw = clamp(y, -mount.yawArc, mount.yawArc);
  out.pitch = clamp(p, mount.pitchMin, mount.pitchMax);
  out.over = p - out.pitch;
  return out;
}
const _tilt = { x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0 };

/**
 * Gira el puesto hacia (yaw, pitch) a su velocidad (rad/s). Muta `aim`.
 * @param {{ yaw: number, pitch: number }} aim
 * @param {VehicleMount} mount
 * @param {number} yaw
 * @param {number} pitch
 * @param {number} dt
 */
export function stepMountAim(aim, mount, yaw, pitch, dt) {
  const dy = mount.yawArc >= Math.PI ? wrap(yaw - aim.yaw) : yaw - aim.yaw;
  const sy = mount.yawRate * dt;
  aim.yaw = mount.yawArc >= Math.PI ? wrap(aim.yaw + clamp(dy, -sy, sy)) : clamp(aim.yaw + clamp(dy, -sy, sy), -mount.yawArc, mount.yawArc);
  const sp = mount.pitchRate * dt;
  aim.pitch = clamp(aim.pitch + clamp(pitch - aim.pitch, -sp, sp), mount.pitchMin, mount.pitchMax);
  return aim;
}

/**
 * Un punto del arma (en ejes del vehículo con el puesto a 0/0) con el puesto girado a (yaw, pitch), en ejes del
 * vehículo. Mismo orden que el modelo: el arma cabecea en su pivote y la torreta la lleva al girar.
 * @param {VehicleMount} mount
 * @param {number} yaw
 * @param {number} pitch
 * @param {[number, number, number]} p
 * @param {{ x: number, y: number, z: number }} out
 */
export function mountLocalPoint(mount, yaw, pitch, p, out) {
  const g = mount.gun;
  // Cabeceo sobre el pivote del arma (arriba: +Z hacia +Y)
  const qx = p[0] - g[0];
  const qy = p[1] - g[1];
  const qz = p[2] - g[2];
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  let x = qx + g[0];
  const y = qy * cp + qz * sp + g[1];
  let z = -qy * sp + qz * cp + g[2];
  // Giro sobre el pivote de la torreta (si es fija, no gira)
  const t = mount.turret;
  if (t) {
    const rx = x - t[0];
    const rz = z - t[2];
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    x = rx * cy + rz * sy + t[0];
    z = -rx * sy + rz * cy + t[2];
  }
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/**
 * Mira del puesto (mundo): gira y cabecea con el arma.
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleMount} mount
 * @param {number} yaw
 * @param {number} pitch
 * @param {{ x: number, y: number, z: number }} out
 */
export function mountSightWorld(veh, mount, yaw, pitch, out) {
  mountLocalPoint(mount, yaw, pitch, mount.sight ? mount.sight.at : mount.eye, _a);
  return vehicleLocalToWorld(veh, _a.x, _a.y, _a.z, out);
}

const _a = { x: 0, y: 0, z: 0 };
const _b = { x: 0, y: 0, z: 0 };
const _l = { x: 0, y: 0, z: 0 };

/**
 * Boca (mundo) y dirección del disparo del puesto. `barrel`: cuál de las bocas (cohetes que se alternan); `w`: el
 * arma del puesto (si cada una tiene las suyas).
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleMount} mount
 * @param {number} yaw ángulo del puesto
 * @param {number} pitch
 * @param {{ x: number, y: number, z: number }} origin
 * @param {{ x: number, y: number, z: number }} dir
 * @param {number} [barrel]
 * @param {number} [w]
 */
export function mountMuzzleWorld(veh, mount, yaw, pitch, origin, dir, barrel = 0, w = 0) {
  const list = mount.weaponMuzzles?.[w] || mount.muzzles;
  const m = list ? list[barrel % list.length] : mount.muzzle;
  mountLocalPoint(mount, yaw, pitch, m, _l);
  vehicleLocalToWorld(veh, _l.x, _l.y, _l.z, origin);
  // Dirección: de la boca a un punto un metro más adelante a lo largo del cañón
  mountLocalPoint(mount, yaw, pitch, [m[0], m[1], m[2] + 1], _l);
  vehicleLocalToWorld(veh, _l.x, _l.y, _l.z, _b);
  dir.x = _b.x - origin.x;
  dir.y = _b.y - origin.y;
  dir.z = _b.z - origin.z;
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  dir.x /= len;
  dir.y /= len;
  dir.z /= len;
  return origin;
}

/**
 * Ojo del artillero (mundo): la cámara de primera persona del puesto, que gira con la torreta (no cabecea con el arma).
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleMount} mount
 * @param {number} yaw
 * @param {{ x: number, y: number, z: number }} out
 */
export function mountEyeWorld(veh, mount, yaw, out) {
  mountLocalPoint(mount, yaw, 0, mount.eye, _a);
  return vehicleLocalToWorld(veh, _a.x, _a.y, _a.z, out);
}

/**
 * Munición que se ve (misiles en sus rieles, cohetes en sus tubos): el proyectil `k` (0 = el primero que sale) sigue
 * puesto si con `ammo` de `magSize` aún no se ha disparado. El servidor lanza siempre el primero que queda
 * (nextRound), así todos los clientes quitan el mismo con solo la munición del vehículo, también quien llega después.
 * @param {number} k
 * @param {number} ammo
 * @param {number} magSize
 */
export function roundLoaded(k, ammo, magSize) {
  return k >= magSize - Math.max(0, ammo);
}

/**
 * Qué proyectil sale con `ammo` en el cargador (antes de disparar): 0 el primero.
 * @param {number} ammo
 * @param {number} magSize
 */
export function nextRound(ammo, magSize) {
  return Math.max(0, magSize - ammo);
}

/** Recarga que falta en un byte del snapshot (255 es la marca de escape del binario): RELOAD_BYTE entera, 0 no recarga. */
export const RELOAD_BYTE = 250;

/**
 * @param {number} reloadUntil ms (0 = no recarga)
 * @param {number} now ms
 * @param {number} reloadMs lo que dura entera
 * @returns {number} 0..RELOAD_BYTE (nunca 0 mientras recarga)
 */
export function reloadByte(reloadUntil, now, reloadMs) {
  if (!reloadUntil || !(reloadMs > 0)) return 0;
  return Math.max(1, Math.min(RELOAD_BYTE, Math.ceil(((reloadUntil - now) / reloadMs) * RELOAD_BYTE)));
}

/**
 * Estado inicial de las armas de un vehículo (servidor): ángulo de cada puesto, cargadores llenos.
 * @param {{ mounts?: VehicleMount[] } | undefined} type
 */
export function createMountState(type) {
  return (type?.mounts || []).map((m) => ({
    yaw: 0,
    pitch: 0,
    barrel: 0,
    ammo: m.weapons.map((w) => VEHICLE_WEAPONS[w].magSize),
    reloadUntil: m.weapons.map(() => 0),
    lastShot: m.weapons.map(() => 0)
  }));
}
