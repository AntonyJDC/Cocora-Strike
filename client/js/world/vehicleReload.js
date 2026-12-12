// client/js/world/vehicleReload.js
// Movimiento de las armas de los vehículos, puro (sin THREE; test/vehicleReload.test.js): dónde va cada misil durante la
// recarga, el retroceso del cañón y de las ametralladoras, el balanceo del casco al disparar, el giro de los cañones de
// la minigun y la recarga contada en el cliente. Lo aplica world/vehicleRig.js a las piezas del modelo.
// Sin asignaciones por fotograma: cada función escribe en el objeto que recibe.
import { RELOAD_BYTE } from '../../../shared/vehicleWeapons.js';

const clamp01 = (v) => (v > 1 ? 1 : v < 0 ? 0 : v);
/** 0 antes de `a`, 1 después de `b`, suave en medio. */
export function ramp(p, a, b) {
  const t = clamp01((p - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// ------------------------------------------------------------------- recarga contada en el cliente
/** Lo que se corrige de golpe si la cuenta local se aparta de la del servidor más que esto (fracción de la recarga). */
const RELOAD_SNAP = 0.06;

/**
 * Cuenta de la recarga de un arma: `left` (1 = recién vaciada, 0 = cargada), que baja con el tiempo del cliente y se
 * ajusta con el byte del snapshot (shared/vehicleWeapons.reloadByte). Quien llega a mitad de la recarga la ve por donde va.
 * @returns {{ left: number, ammo: number }}
 */
export function createReloadClock() {
  return { left: 0, ammo: -1 };
}

/**
 * @param {{ left: number, ammo: number }} c
 * @param {number} ammo munición de la fila del snapshot
 * @param {number} byte recarga que falta (0..RELOAD_BYTE)
 * @param {number} reloadSec lo que dura la recarga entera
 * @param {number} dt
 */
export function stepReloadClock(c, ammo, byte, reloadSec, dt) {
  c.ammo = ammo;
  if (!(byte > 0)) {
    c.left = 0;
    return c;
  }
  const target = byte / RELOAD_BYTE;
  if (c.left <= 0 || Math.abs(c.left - target) > RELOAD_SNAP) c.left = target;
  else {
    // Baja con el reloj propio y se acerca a la del servidor sin dar marcha atrás
    c.left = Math.max(0.001, Math.min(c.left, c.left - dt / reloadSec + (target - c.left) * Math.min(1, dt * 2)));
  }
  return c;
}

// ------------------------------------------------------------------- camión lanzamisiles
/**
 * Recarga de la rampa del camión con `p` de 0 (recién vaciada) a 1 (cargada): la rampa baja y se pone recta, se abren las
 * trampillas de la plataforma, dos elevadores suben los misiles con las aletas plegadas, los pasan sobre los rieles y los
 * posan, las aletas se abren, los elevadores se guardan y la rampa vuelve a apuntar.
 * @param {number} p
 * @param {Record<string, number>} out stow (0..1: rampa guardada), door (0..1 abierta), rise (0..1 de la plataforma a la
 *   altura de paso), slide (0..1 del elevador al riel), seat (0..1 posado), fins (0..1 abiertas), arm (0..1 elevador fuera)
 *   y visible (0/1: hay misiles nuevos a la vista)
 */
export function truckReloadPose(p, out) {
  out.stow = ramp(p, 0, 0.18) * (1 - ramp(p, 0.86, 1));
  out.door = ramp(p, 0.1, 0.19) * (1 - ramp(p, 0.84, 0.92));
  out.rise = ramp(p, 0.19, 0.5);
  out.slide = ramp(p, 0.52, 0.68);
  out.seat = ramp(p, 0.68, 0.75);
  out.fins = ramp(p, 0.74, 0.83);
  out.arm = ramp(p, 0.15, 0.2) * (1 - ramp(p, 0.75, 0.86));
  out.visible = p > 0.185 ? 1 : 0;
  return out;
}

/** Avisos de sonido de la recarga de cada arma: [progreso, sonido] (los cohetes del Little Bird, uno por pareja). */
export const RELOAD_CUES = Object.freeze({
  truck_missile: Object.freeze([[0.01, 'hydraulic'], [0.19, 'hydraulic'], [0.52, 'hydraulic'], [0.74, 'lock'], [0.86, 'hydraulic'], [0.995, 'ready']]),
  tank_cannon: Object.freeze([[0.28, 'hydraulic'], [0.5, 'shellIn'], [0.72, 'lock']]),
  turret_m2: Object.freeze([[0.08, 'beltOpen'], [0.42, 'beltIn'], [0.68, 'beltClose'], [0.9, 'ready']]),
  turret_m240: Object.freeze([[0.08, 'beltOpen'], [0.42, 'beltIn'], [0.68, 'beltClose'], [0.9, 'ready']])
});

// ------------------------------------------------------------------- cohetes del Little Bird
/** Cuándo entra cada pareja de cohetes (uno por lado) en la recarga: la primera en ROCKET_FIRST y la última al final. */
const ROCKET_FIRST = 0.08;
const ROCKET_LAST = 0.94;
const ROCKET_PUSH = 0.1;
/**
 * Cuánto asoma el cohete `k` recargando con progreso `p`: 0 = dentro del tubo, sin verse; 1 = en su sitio.
 * @param {number} k
 * @param {number} count cohetes en total (dos por pareja)
 * @param {number} p
 */
export function rocketReloadPush(k, count, p) {
  const pairs = Math.max(1, Math.ceil(count / 2));
  const start = ROCKET_FIRST + (Math.floor(k / 2) / Math.max(1, pairs - 1)) * (ROCKET_LAST - ROCKET_PUSH - ROCKET_FIRST);
  return ramp(p, start, start + ROCKET_PUSH);
}
/** Cuántas parejas han entrado ya (para el golpe de cada una). */
export function rocketPairsIn(count, p) {
  let n = 0;
  for (let k = 0; k < count; k += 2) if (rocketReloadPush(k, count, p) >= 1) n++;
  return n;
}

// ------------------------------------------------------------------- retroceso
/**
 * Retroceso del arma: salta atrás al disparar y vuelve sola a 0. `kickM`: recorrido (m); `outSec`: lo que tarda en
 * llegar atrás; `backSec`: lo que tarda en volver; `rock`: giro que le da al casco (rad/s de golpe).
 * @type {Readonly<Record<string, { kickM: number, outSec: number, backSec: number, rock: number, climb: number }>>}
 */
export const WEAPON_RECOIL = Object.freeze({
  tank_cannon: Object.freeze({ kickM: 0.42, outSec: 0.06, backSec: 1.05, rock: 0.34, climb: 0 }),
  truck_missile: Object.freeze({ kickM: 0.06, outSec: 0.05, backSec: 0.5, rock: 0.12, climb: 0.02 }),
  turret_m2: Object.freeze({ kickM: 0.028, outSec: 0.02, backSec: 0.09, rock: 0.012, climb: 0.006 }),
  turret_m240: Object.freeze({ kickM: 0.018, outSec: 0.018, backSec: 0.065, rock: 0.014, climb: 0.006 }),
  heli_minigun: Object.freeze({ kickM: 0.008, outSec: 0.015, backSec: 0.05, rock: 0, climb: 0 }),
  heli_rocket: Object.freeze({ kickM: 0.02, outSec: 0.03, backSec: 0.16, rock: 0.03, climb: 0 })
});

/**
 * Recorrido del retroceso (0..1) a los `t` s del disparo: atrás de golpe (sale rápido y frena) y vuelta amortiguada, sin
 * pasarse de su sitio.
 * @param {number} t
 * @param {{ outSec: number, backSec: number }} r
 */
export function recoilAt(t, r) {
  if (!(t >= 0) || t >= r.outSec + r.backSec) return 0;
  if (t < r.outSec) {
    const u = t / r.outSec;
    return 1 - (1 - u) * (1 - u);
  }
  const u = (t - r.outSec) / r.backSec;
  return 1 - u * u * (3 - 2 * u);
}

/** Muelle del casco (rad): se balancea al disparar y se para en su sitio. */
const ROCK_OMEGA = 7.5;
const ROCK_ZETA = 0.3;
/** Nunca más que esto (rad). */
export const ROCK_MAX = 0.06;
/** @returns {{ pitch: number, roll: number, vp: number, vr: number }} */
export const createRock = () => ({ pitch: 0, roll: 0, vp: 0, vr: 0 });
/**
 * Golpe del disparo en el casco: el morro sube si se dispara hacia delante y se ladea si se dispara de lado.
 * @param {{ vp: number, vr: number }} k
 * @param {number} yaw hacia dónde apunta el arma respecto al morro
 * @param {number} amount rad/s
 */
export function kickRock(k, yaw, amount) {
  k.vp += Math.cos(yaw) * amount;
  // Disparando hacia +X (la izquierda del vehículo) el retroceso levanta ese lado
  k.vr += Math.sin(yaw) * amount;
}
export function stepRock(k, dt) {
  if (k.pitch === 0 && k.roll === 0 && k.vp === 0 && k.vr === 0) return k;
  // Pasos cortos: estable con fotogramas largos
  let left = Math.min(dt, 0.25);
  while (left > 0) {
    const h = Math.min(left, 1 / 120);
    left -= h;
    k.vp += (-ROCK_OMEGA * ROCK_OMEGA * k.pitch - 2 * ROCK_ZETA * ROCK_OMEGA * k.vp) * h;
    k.vr += (-ROCK_OMEGA * ROCK_OMEGA * k.roll - 2 * ROCK_ZETA * ROCK_OMEGA * k.vr) * h;
    k.pitch = Math.max(-ROCK_MAX, Math.min(ROCK_MAX, k.pitch + k.vp * h));
    k.roll = Math.max(-ROCK_MAX, Math.min(ROCK_MAX, k.roll + k.vr * h));
  }
  if (Math.abs(k.pitch) + Math.abs(k.roll) < 2e-5 && Math.abs(k.vp) + Math.abs(k.vr) < 2e-4) k.pitch = k.roll = k.vp = k.vr = 0;
  return k;
}

// ------------------------------------------------------------------- minigun
/** Régimen de los seis cañones (rad/s): arranca en ~0,25 s y se frena en ~1,2 s. */
export const MINIGUN = Object.freeze({ maxRad: 62, up: 9, down: 2.4, holdSec: 0.14 });
/**
 * @param {number} rate 0..1
 * @param {boolean} firing
 * @param {number} dt
 */
export function stepMinigunSpin(rate, firing, dt) {
  const r = rate + ((firing ? 1 : 0) - rate) * (1 - Math.exp(-(firing ? MINIGUN.up : MINIGUN.down) * dt));
  return r < 0.004 && !firing ? 0 : r;
}

// ------------------------------------------------------------------- orugas
/**
 * Velocidad de cada oruga (m/s) de un vehículo de cadenas que avanza a `speed` y gira a `yawRate` (rad/s, + hacia +X,
 * la izquierda): la de fuera corre más.
 * @param {number} speed
 * @param {number} yawRate
 * @param {number} halfGauge del centro a cada oruga (m)
 * @param {{ left: number, right: number }} out
 */
export function trackSpeeds(speed, yawRate, halfGauge, out) {
  out.left = speed - yawRate * halfGauge;
  out.right = speed + yawRate * halfGauge;
  return out;
}
