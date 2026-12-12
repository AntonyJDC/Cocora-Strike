// client/js/world/vehicleControls.js
// Mandos de los vehículos (tarea 16), puro y sin asignaciones por fotograma: qué agarra el conductor de cada vehículo,
// cuánto acelera, frena o mueve el cíclico y el colectivo (de sus teclas si es el jugador local, del estado del snapshot
// si es otro), y cómo se traduce eso en las piezas del modelo (puño del acelerador, manetas, cíclico, colectivo, pedales,
// las manos que se deslizan en el volante a tope) y en los dedos. Lo usan world/vehicles.js (piezas), el viewmodel
// (manos de primera persona) y el soldado (manos en tercera persona): todos miran los mismos puntos de agarre.
import { VEHICLE_TYPES, vehicleBase } from '../../../shared/vehicles.js';
import { PLAYER_INPUT_BUTTONS } from '../../../shared/config.js';

/** Qué agarra el conductor (asiento 0) de cada tipo: volante, manubrio o los mandos del helicóptero. */
const KIND = Object.freeze({ hummer: 'wheel', moto: 'bar', bicycle: 'bar', helicopter: 'heli' });

/**
 * Agarre del asiento: 'wheel' | 'bar' | 'heli' para el conductor; null para los pasajeros (llevan su arma) y lo que no
 * se conoce.
 * @param {string} type
 * @param {number} seat
 * @returns {'wheel' | 'bar' | 'heli' | null}
 */
export function driveKindFor(type, seat) {
  // De cadenas (tanque): quien lo maneja va dentro, apuntando el cañón; no agarra nada a la vista
  if (seat !== 0 || VEHICLE_TYPES[type]?.tracked) return null;
  return /** @type {any} */ (KIND)[vehicleBase(type)] ?? null;
}

/** El volante del Hummer gira tres veces el ángulo de las ruedas. */
export const WHEEL_TURN_RATIO = 3;
/**
 * Hasta dónde siguen las manos al aro (rad desde las 9 y las 3). A tope el volante gira ~100°: con las manos pegadas
 * los brazos se cruzaban; pasado WHEEL_HAND_KNEE el aro empieza a resbalar bajo las manos (como al girar de verdad sin
 * cruzarlas) y la que sube nunca pasa de WHEEL_HAND_LIMIT (~54°, a las 11 / la 1: su brazo no tapa el centro de la vista).
 */
export const WHEEL_HAND_LIMIT = 0.95;
export const WHEEL_HAND_KNEE = 0.65;

/**
 * Ángulo de las manos en el aro para un giro del volante: pegadas hasta WHEEL_HAND_KNEE y después acercándose al
 * límite (tanh, sin salto de velocidad en la rodilla).
 * @param {number} wheelAngle rad (+ = horario visto por el conductor)
 */
export function wheelHandAngle(wheelAngle, limit = WHEEL_HAND_LIMIT, knee = WHEEL_HAND_KNEE) {
  const a = Math.abs(wheelAngle);
  if (a <= knee) return wheelAngle;
  const room = limit - knee;
  return Math.sign(wheelAngle) * (knee + room * Math.tanh((a - knee) / room));
}

/**
 * La mano que baja por el aro llega menos (rad): la parte de abajo del aro queda más lejos del hombro y con el brazo de
 * arms.glb no llegaba (mano abierta, brazo estirado). Se queda cerca de las 3 / las 9 y el aro resbala bajo ella.
 */
export const WHEEL_HAND_FALL = 0.6;
const WHEEL_HAND_FALL_KNEE = 0.4;

/**
 * Ángulo de cada mano en el aro (+ = horario visto por el conductor, como el volante): la que sube lo acompaña hasta
 * WHEEL_HAND_LIMIT y la que baja hasta WHEEL_HAND_FALL. A la derecha (+) sube la izquierda; a la izquierda, la derecha.
 * @param {number} wheelAngle
 * @param {{ left: number, right: number }} out
 */
export function wheelHandAngles(wheelAngle, out) {
  const rise = wheelHandAngle(wheelAngle);
  const fall = wheelHandAngle(wheelAngle, WHEEL_HAND_FALL, WHEEL_HAND_FALL_KNEE);
  out.left = wheelAngle >= 0 ? rise : fall;
  out.right = wheelAngle >= 0 ? fall : rise;
  return out;
}

/**
 * ¿Va alguien en el asiento 0? (ocupantes del snapshot: ids por asiento unidos con ',', '' = vacío)
 * @param {string | undefined} occupants
 */
export function hasDriver(occupants) {
  return typeof occupants === 'string' && occupants.length > 0 && occupants.charCodeAt(0) !== 44;
}

/** Mandos (0..1 o −1..1) suavizados de un vehículo. */
export function createControls() {
  return { throttle: 0, brake: 0, cyclicX: 0, cyclicZ: 0, collective: 0, pedal: 0 };
}

const clamp1 = (v) => (v > 1 ? 1 : v < -1 ? -1 : v);
const clamp01 = (v) => (v > 1 ? 1 : v < 0 ? 0 : v);

/**
 * Objetivo de los mandos con las teclas del conductor local (vehicleDriving.vehicleInputFromKeys).
 * Tierra: W acelera; S frena si va hacia delante y si no es marcha atrás (gas); Espacio es freno de mano.
 * Helicóptero: W/S cíclico adelante/atrás, A/D cíclico a los lados y pedales, Espacio/C colectivo arriba/abajo.
 * @param {string} type
 * @param {{ moveX: number, moveZ: number, buttons: number }} input
 * @param {number} speed m/s (+ adelante)
 * @param {Record<string, number>} out
 */
export function controlTargetsFromInput(type, input, speed, out) {
  const mx = clamp1(input?.moveX || 0);
  const mz = clamp1(input?.moveZ || 0);
  const buttons = (input?.buttons ?? 0) >>> 0;
  out.throttle = 0;
  out.brake = 0;
  out.cyclicX = 0;
  out.cyclicZ = 0;
  out.collective = 0;
  out.pedal = 0;
  if (VEHICLE_TYPES[type]?.flight) {
    out.cyclicX = mz;
    out.cyclicZ = mx;
    out.pedal = mx;
    out.collective = (buttons & PLAYER_INPUT_BUTTONS.JUMP ? 1 : 0) - (buttons & PLAYER_INPUT_BUTTONS.CROUCH ? 1 : 0);
    return out;
  }
  if (mz > 0) out.throttle = mz;
  else if (mz < 0) {
    if (speed > 0.3) out.brake = -mz;
    else out.throttle = -mz * 0.6;
  }
  if (buttons & PLAYER_INPUT_BUTTONS.JUMP) out.brake = 1;
  return out;
}

/**
 * Objetivo de los mandos de un vehículo ajeno, del estado interpolado (las teclas no viajan): en tierra la aceleración
 * (cambio de velocidad entre fotogramas) da el gas o el freno; en el helicóptero el cabeceo y el alabeo dan el cíclico
 * y la velocidad vertical el colectivo.
 * @param {string} type
 * @param {{ speed: number, pitch?: number, roll?: number, vy?: number }} s
 * @param {number} prevSpeed velocidad del fotograma anterior (NaN = no hay)
 * @param {number} dt s
 * @param {Record<string, number>} out
 */
export function controlTargetsFromState(type, s, prevSpeed, dt, out) {
  out.throttle = 0;
  out.brake = 0;
  out.cyclicX = 0;
  out.cyclicZ = 0;
  out.collective = 0;
  out.pedal = 0;
  const t = VEHICLE_TYPES[type];
  if (!t) return out;
  // Sin nadie a los mandos no se mueven (un vehículo que rueda solo o un helicóptero que cae sin piloto)
  if (s.occupants !== undefined && !hasDriver(s.occupants)) return out;
  if (t.flight) {
    const f = t.flight;
    out.cyclicX = clamp1(-(s.pitch || 0) / f.maxTilt);
    out.cyclicZ = clamp1((s.roll || 0) / f.maxRoll);
    out.pedal = out.cyclicZ;
    const vy = s.vy || 0;
    out.collective = clamp1(vy >= 0 ? vy / f.climb : vy / f.descend);
    return out;
  }
  if (!(dt > 0) || !Number.isFinite(prevSpeed)) return out;
  const speed = s.speed || 0;
  const acc = (speed - prevSpeed) / dt;
  // Hacia donde va: ganar velocidad es gas; perderla más deprisa que el rozamiento, freno
  const dir = speed >= 0 ? 1 : -1;
  const along = acc * dir;
  if (along > t.accel * 0.15) out.throttle = clamp01(along / t.accel);
  else if (along < -t.brake * 0.2 && Math.abs(speed) > 0.3) out.brake = clamp01(-along / t.brake);
  return out;
}

/** Rapidez (1/s) con que cada mando sigue a su objetivo: gas y manetas rápidos, palancas algo más lentas. */
const RATE = Object.freeze({ throttle: 12, brake: 16, cyclicX: 7, cyclicZ: 7, collective: 5, pedal: 6 });
const KEYS = Object.keys(RATE);

/**
 * Acerca los mandos a su objetivo (exponencial, sin pasarse). Sin asignaciones.
 * @param {Record<string, number>} c
 * @param {Record<string, number>} target
 * @param {number} dt
 */
export function stepControls(c, target, dt) {
  if (!(dt > 0)) return c;
  for (let i = 0; i < KEYS.length; i++) {
    const k = KEYS[i];
    c[k] += ((target[k] || 0) - c[k]) * (1 - Math.exp(-RATE[k] * dt));
  }
  return c;
}

/** Giro máximo del puño del acelerador (rad, sobre el eje del manubrio, hacia el piloto). */
export const THROTTLE_TWIST = 0.65;
/** @param {number} throttle 0..1 */
export function throttleTwist(throttle) {
  return clamp01(throttle) * THROTTLE_TWIST;
}

/** Recorrido de las manetas de freno (y embrague) hasta el puño (rad). */
export const LEVER_PULL = 0.32;
/** @param {number} brake 0..1 */
export function leverPull(brake) {
  return clamp01(brake) * LEVER_PULL;
}

/** Inclinación máxima del cíclico (rad). */
export const CYCLIC_TILT = 0.24;
/**
 * Inclinación del cíclico: x = adelante (rotación sobre +X del modelo), z = a la derecha (rotación sobre +Z).
 * @param {number} cyclicX −1..1 (+ adelante)
 * @param {number} cyclicZ −1..1 (+ derecha)
 * @param {{ x: number, z: number }} out
 */
export function cyclicTilt(cyclicX, cyclicZ, out) {
  out.x = clamp1(cyclicX) * CYCLIC_TILT;
  out.z = clamp1(cyclicZ) * CYCLIC_TILT;
  return out;
}

/** Recorrido del colectivo hacia arriba (rad desde su reposo); hacia abajo apenas baja (en vuelo va casi al tope). */
export const COLLECTIVE_LIFT = 0.3;
/** @param {number} collective −1..1 */
export function collectiveLift(collective) {
  const c = clamp1(collective);
  return c >= 0 ? c * COLLECTIVE_LIFT : c * COLLECTIVE_LIFT * 0.4;
}

/** A partir de cuánto freno los dedos van a la maneta. */
const LEVER_FINGERS_AT = 0.3;

/**
 * Dedos de cada mano (agarres de fpGripPoses.js): puño cerrado en el aro, los puños o las palancas ('grip'); en la moto
 * índice y medio de la derecha a la maneta del freno al frenar ('lever'); en la bicicleta, las dos manos (dos frenos).
 * @param {'wheel' | 'bar' | 'heli'} kind
 * @param {{ brake: number }} c
 * @param {{ right: string, left: string }} out
 * @param {string} [type]
 */
export function handGrips(kind, c, out, type) {
  const braking = kind === 'bar' && c.brake > LEVER_FINGERS_AT;
  out.right = braking ? 'lever' : 'grip';
  out.left = braking && type === 'bicycle' ? 'lever' : 'grip';
  return out;
}

/** Segundos que tardan las manos en llegar a los mandos al subir. */
export const DRIVE_ENTER_S = 0.35;
/**
 * Al bajar, las manos sueltan los mandos y bajan fuera de la vista en DRIVE_EXIT_S (primera persona, fpDrive.js); después
 * el arma sube desde abajo con su resorte de sacar.
 */
export const DRIVE_EXIT_S = 0.2;
/**
 * Mezcla de las manos hacia los mandos: sube en DRIVE_ENTER_S al subir; al bajar vuelve a 0 (la salida la lleva
 * stepDriveExit).
 * @param {number} b
 * @param {number} dt
 * @param {boolean} on
 */
export function stepDriveBlend(b, dt, on) {
  return on ? Math.min(1, b + Math.max(0, dt) / DRIVE_ENTER_S) : 0;
}

/**
 * Progreso (0..1) de la salida de las manos al bajar del vehículo: 1 = ya fuera de la vista.
 * @param {number} e
 * @param {number} dt
 */
export function stepDriveExit(e, dt) {
  return Math.min(1, Math.max(0, e) + Math.max(0, dt) / DRIVE_EXIT_S);
}

/**
 * Volver a los mandos a media salida (subir otra vez antes de DRIVE_EXIT_S): la mezcla de subir arranca donde iban las
 * manos al bajar (driveReach es simétrica: las manos están a la misma altura), sin saltar a los mandos. Sin salida en
 * curso (exit < 0), null: la mezcla sigue como estaba.
 * @param {number} exit progreso de la salida (stepDriveExit) o −1
 * @returns {number | null}
 */
export function driveBlendAfterExit(exit) {
  return exit >= 0 ? 1 - Math.min(1, exit) : null;
}

/**
 * Campo de visión de los brazos de conducir al volver a los mandos a media salida: la salida lo llevaba hacia el del
 * arma; al volver, pasa del que llevaba (`from`) al de conducir (`to`) a la vez que las manos suben, de la altura a la
 * que volvieron (`reach0`) a los mandos (reach = 1), en vez de saltar. Sin vuelta en curso (from null), `to`.
 * @param {number | null} from
 * @param {number} to
 * @param {number} reach driveReach de la mezcla de ahora
 * @param {number} reach0 driveReach al volver
 */
export function driveFovOnReturn(from, to, reach, reach0) {
  if (from === null || !Number.isFinite(from) || !(reach0 < 1)) return to;
  const u = clamp01((reach - reach0) / (1 - reach0));
  return from + (to - from) * u;
}

/** Curva de la mezcla (sale y llega suave). @param {number} b */
export function driveReach(b) {
  const t = clamp01(b);
  return t * t * (3 - 2 * t);
}

/**
 * Ojos del conductor en primera persona (m, sobre los del asiento): en moto y bici va inclinado sobre el manubrio, la
 * vista algo más abajo (y 10 cm atrás, lo mínimo con que la bici aún enseña el manubrio) para que el manubrio y las manos asomen abajo al mirar al frente (con 78° de campo
 * vertical quedaban justo fuera). El resto, sin cambios. Solo la cámara del cliente: el servidor no cambia.
 * @param {'wheel' | 'bar' | 'heli' | null} kind
 * @param {{ back: number, down: number }} out
 */
export function driverEyeOffset(kind, out) {
  out.back = kind === 'bar' ? 0.1 : 0;
  out.down = kind === 'bar' ? 0.15 : 0;
  return out;
}
