// shared/physics/vehicleController.js
// Física de los vehículos de tierra, compartida por el cliente (predicción) y el servidor (autoridad): determinista,
// sin three.js ni DOM y sin asignar memoria por paso. Modelo arcade "de ruedas que siguen el terreno":
// - la altura del suelo bajo cada rueda da la altura del chasis, el cabeceo y el alabeo (las motos y bicis se ladean
//   en las curvas en vez de seguir la ladera de lado);
// - motor, frenos y reversa sobre la velocidad hacia delante; giro de modelo de bicicleta con el giro máximo que baja
//   con la velocidad y la aceleración lateral limitada por el agarre;
// - el agarre amortigua la velocidad lateral (con freno de mano casi no: derrape);
// - en cuestas por encima de su pendiente máxima pierde tracción y resbala; en el aire, gravedad e impulso (saltos);
// - en agua más honda que su vadeo el motor se ahoga y se detiene.
// Entradas mientras se conduce (otro sentido que al caminar): moveZ = acelerador (+) / freno-reversa (−), moveX =
// dirección (+ derecha), botón JUMP = freno de mano, SPRINT = turbo. input null = sin conductor.
// @ts-check

import { VEHICLE_TYPES } from '../vehicles.js';
import { MOVEMENT_CONFIG, PLAYER_INPUT_BUTTONS, WATER_LEVEL, WORLD_HALF } from '../config.js';
import { getWaterDepthAt } from './collision.js';
import { pushBodyOut } from './bodyPush.js';
import { stepHelicopter } from './helicopterController.js';

/** Gravedad de las pendientes (m/s²; la del salto del jugador es arcade y frenaría de más los vehículos). */
const SLOPE_G = 9.8;
/** Desaceleración rodando sin acelerar (m/s²) y la de un vehículo sin conductor (fracción de su frenada). */
const COAST_DECEL = 1.4;
const DRIVERLESS_BRAKE = 0.35;
/** Rapidez con que el chasis sigue la inclinación del suelo (1/s) y con que gira el volante (rad/s). */
const TILT_RATE = 12;
const STEER_RATE = 3.2;
/** Aceleración lateral máxima por unidad de agarre (m/s² por 1/s de agarre). */
const LAT_PER_GRIP = 1.3;
/** Arrastre en el agua al vadear (1/s). */
const WADE_DRAG = 0.9;
/** Alabeo a partir del cual el vehículo vuelca (rad). */
const FLIP_ROLL = 1.1;
/** Altura que el vehículo sube sin chocar (bordillos, escalones de porche). */
const STEP_UP = 0.45;

/**
 * @typedef {ReturnType<typeof createVehicleState>} VehicleState
 */

/**
 * @param {string} type id de VEHICLE_TYPES
 * @param {number} x
 * @param {number} y suelo bajo el centro
 * @param {number} z
 * @param {number} heading
 */
export function createVehicleState(type, x, y, z, heading) {
  const t = VEHICLE_TYPES[type];
  return {
    type,
    x,
    y,
    z,
    heading,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 0,
    yawRate: 0,
    pitch: 0,
    roll: 0,
    onGround: true,
    steer: 0,
    boostT: 0,
    boostCd: 0,
    flipped: false,
    flipT: 0,
    engine: true,
    hp: t?.maxHp ?? 0,
    wheelSpin: 0,
    // Helicóptero: régimen del rotor 0..1 (helicopterController.js); 0 en los de tierra
    rotor: 0
  };
}

/** Campos internos que no viajan en el snapshot (la reconciliación los retoma tal como estaban). */
export const VEHICLE_CARRY_FIELDS = Object.freeze(['steer', 'boostT', 'boostCd', 'flipT', 'yawRate']);

export function createVehicleEvents() {
  return { crashSpeed: 0, landedSpeed: 0, drowned: false, flippedNow: false, rotorStrike: 0 };
}

/** @param {ReturnType<typeof createVehicleEvents>} ev */
export function resetVehicleEvents(ev) {
  ev.crashSpeed = 0;
  ev.landedSpeed = 0;
  ev.rotorStrike = 0;
  ev.drowned = false;
  ev.flippedNow = false;
  return ev;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

/**
 * Alturas del suelo bajo las ruedas (frente, atrás, izquierda, derecha) y bajo el centro; escribe en `_g`.
 * @param {VehicleState} veh
 * @param {any} t
 * @param {any} map
 */
function sampleGround(veh, t, map) {
  const fx = Math.sin(veh.heading);
  const fz = Math.cos(veh.heading);
  const lx = fz; // izquierda del conductor = (cos h, −sin h)
  const lz = -fx;
  // Suelo que se pisa: hasta un escalón por encima (puentes, rampas, porches); más alto es un obstáculo, no suelo
  const hint = veh.y + STEP_UP;
  let front = 0;
  let back = 0;
  let left = 0;
  let right = 0;
  let nf = 0;
  let nb = 0;
  let nl = 0;
  let nr = 0;
  const wheels = t.wheels;
  for (let i = 0; i < wheels.length; i++) {
    const w = wheels[i];
    const h = map.getGroundHeightAt(veh.x + lx * w.x + fx * w.z, veh.z + lz * w.x + fz * w.z, hint);
    if (w.z >= 0) {
      front += h;
      nf++;
    } else {
      back += h;
      nb++;
    }
    if (w.x > 0.01) {
      left += h;
      nl++;
    } else if (w.x < -0.01) {
      right += h;
      nr++;
    }
  }
  _g.front = front / Math.max(1, nf);
  _g.back = back / Math.max(1, nb);
  _g.twoWheels = nl === 0 || nr === 0;
  _g.left = nl ? left / nl : 0;
  _g.right = nr ? right / nr : 0;
  _g.center = map.getGroundHeightAt(veh.x, veh.z, hint);
  _g.avg = (_g.front + _g.back) / 2;
}
const _g = { front: 0, back: 0, left: 0, right: 0, center: 0, avg: 0, twoWheels: false };

/**
 * Choques del cuerpo (círculos a lo largo del eje) con casas, árboles, rocas y demás colliders del mapa, con la
 * resolución deslizante del jugador: el vehículo sale de lo que pisa y pierde la velocidad contra el obstáculo (se
 * desliza a lo largo). `ev.crashSpeed` = la velocidad perdida contra la superficie.
 * @param {VehicleState} veh
 * @param {any} t
 * @param {any} map
 * @param {ReturnType<typeof createVehicleEvents>} ev
 */
function resolveBodyCollisions(veh, t, map, ev) {
  const circles = t.bodyCircles;
  // Alto del vehículo sobre el escalón que se sube sin chocar
  const h = t.height - (STEP_UP - 0.38);
  pushBodyOut(
    veh,
    circles,
    map,
    h,
    // Pies a la altura del suelo bajo el círculo (rampas y escalones de puentes y porches se suben sin chocar)
    (cx, cz) => Math.max(veh.y, map.getGroundHeightAt(cx, cz, veh.y + STEP_UP)) + STEP_UP - 0.38,
    (impact) => {
      if (impact > ev.crashSpeed) ev.crashSpeed = impact;
    }
  );
}

/**
 * Un paso de simulación del vehículo.
 * @param {VehicleState} veh
 * @param {{ moveX?: number, moveZ?: number, buttons?: number } | null} input
 * @param {number} dt
 * @param {any} map
 * @param {ReturnType<typeof createVehicleEvents>} ev
 */
export function stepVehicle(veh, input, dt, map, ev) {
  resetVehicleEvents(ev);
  const t = VEHICLE_TYPES[veh.type];
  if (!t || !(dt > 0)) return ev;
  if (t.flight) return stepHelicopter(veh, input, dt, map, ev);
  const buttons = input ? (input.buttons ?? 0) >>> 0 : 0;
  const drivable = Boolean(input) && veh.engine && !veh.flipped;
  const throttle = drivable ? clamp(Number.isFinite(input?.moveZ) ? /** @type {number} */ (input?.moveZ) : 0, -1, 1) : 0;
  const steerIn = drivable ? clamp(Number.isFinite(input?.moveX) ? /** @type {number} */ (input?.moveX) : 0, -1, 1) : 0;
  const handbrake = drivable && Boolean(buttons & PLAYER_INPUT_BUTTONS.JUMP);

  // Turbo
  veh.boostCd = Math.max(0, veh.boostCd - dt);
  veh.boostT = Math.max(0, veh.boostT - dt);
  if (drivable && t.boost && buttons & PLAYER_INPUT_BUTTONS.SPRINT && veh.boostCd <= 0 && throttle > 0) {
    veh.boostT = t.boost.sec;
    veh.boostCd = t.boost.cooldownSec;
  }
  const boosting = veh.boostT > 0 && t.boost;
  const maxSpeed = t.maxSpeed * (boosting ? t.boost.mult : 1);
  const accel = t.accel * (boosting ? 1.5 : 1);

  sampleGround(veh, t, map);
  const slopeAlong = Math.atan2(_g.front - _g.back, t.wheelBase);

  // Velocidad hacia delante (vf) y lateral (vl, hacia la izquierda)
  let fx = Math.sin(veh.heading);
  let fz = Math.cos(veh.heading);
  let vf = veh.vx * fx + veh.vz * fz;
  let vl = veh.vx * fz - veh.vz * fx;

  // Agua: profundidad donde está el vehículo (bajo la superficie)
  const depth = veh.y < WATER_LEVEL && getWaterDepthAt(map, veh.x, veh.z) > 0 ? WATER_LEVEL - veh.y : 0;
  if (depth > t.wadeDepth && veh.engine) {
    veh.engine = false;
    ev.drowned = true;
  }

  if (veh.onGround) {
    // Motor y frenos
    if (throttle > 0) {
      if (vf < -0.3) vf = Math.min(0, vf + t.brake * throttle * dt);
      else if (slopeAlong <= t.maxSlope) {
        const room = Math.max(0, 1 - (vf / maxSpeed) * (vf / maxSpeed));
        vf += accel * throttle * room * dt;
      }
    } else if (throttle < 0) {
      if (vf > 0.3) vf = Math.max(0, vf + t.brake * throttle * dt);
      else if (-slopeAlong <= t.maxSlope) {
        const room = Math.max(0, 1 - (vf / t.maxReverse) * (vf / t.maxReverse));
        vf += accel * 0.6 * throttle * room * dt;
      }
    } else {
      const decel = input ? COAST_DECEL : t.brake * DRIVERLESS_BRAKE;
      vf = vf > 0 ? Math.max(0, vf - decel * dt) : Math.min(0, vf + decel * dt);
    }
    if (handbrake) vf = vf > 0 ? Math.max(0, vf - 2.5 * dt) : Math.min(0, vf + 2.5 * dt);
    // Pendiente: la gravedad tira cuesta abajo; sin tracción (cuesta de más) no hay quien lo sujete
    const steep = Math.abs(slopeAlong) > t.maxSlope;
    if (steep || Math.abs(vf) > 0.05 || throttle !== 0 || !input) vf -= SLOPE_G * Math.sin(slopeAlong) * dt;
    // Tope adelante; atrás, el de la reversa salvo resbalando por una cuesta sin tracción
    vf = clamp(vf, steep ? -30 : -t.maxReverse, maxSpeed);
    // Agua: arrastre al vadear; sin motor, se queda
    if (depth > 0) {
      const k = Math.exp(-(veh.engine ? WADE_DRAG * (depth / t.wadeDepth) : 3) * dt);
      vf *= k;
      vl *= k;
    }

    // Dirección: giro máximo que baja con la velocidad; aceleración lateral limitada por el agarre
    const speedFrac = clamp(Math.abs(vf) / t.maxSpeed, 0, 1);
    const steerTarget = steerIn * t.steerMax * (1 - speedFrac * (1 - t.steerAtSpeed));
    veh.steer = approach(veh.steer, steerTarget, STEER_RATE * 2, dt);
    let yawRate = (-vf * Math.tan(veh.steer)) / t.wheelBase;
    const latMax = t.grip * LAT_PER_GRIP * (handbrake ? 1.8 : 1);
    const yawMax = latMax / Math.max(1, Math.abs(vf));
    if (handbrake) yawRate *= 1.6;
    yawRate = clamp(yawRate, -yawMax, yawMax);
    veh.yawRate = yawRate;
    veh.heading += yawRate * dt;
    // La velocidad sigue en el mundo: respecto al rumbo nuevo aparece la lateral, que el agarre come (o no: derrape)
    const vwx = fx * vf + fz * vl;
    const vwz = fz * vf - fx * vl;
    fx = Math.sin(veh.heading);
    fz = Math.cos(veh.heading);
    vf = vwx * fx + vwz * fz;
    vl = vwx * fz - vwz * fx;
    vl *= Math.exp(-(handbrake ? t.handbrakeGrip : t.grip) * dt);
  }

  veh.vx = fx * vf + fz * vl;
  veh.vz = fz * vf - fx * vl;
  veh.speed = vf;
  veh.x += veh.vx * dt;
  veh.z += veh.vz * dt;
  const lim = WORLD_HALF - 3;
  veh.x = clamp(veh.x, -lim, lim);
  veh.z = clamp(veh.z, -lim, lim);
  resolveBodyCollisions(veh, t, map, ev);

  // Vertical: pegado al suelo mientras el suelo no se le escape por debajo (saltos en las lomas)
  sampleGround(veh, t, map);
  const newGround = Math.max(_g.avg, _g.center);
  const g = MOVEMENT_CONFIG.gravity;
  if (veh.onGround) {
    // Velocidad vertical al seguir el suelo, acotada por lo que permite la velocidad (un escalón o el primer paso
    // sobre una ladera no es un salto: parado nunca sale volando)
    const vAbs = Math.abs(vf);
    const followVy = clamp((newGround - veh.y) / dt, -vAbs * 1.2 - 2, vAbs * 1.2);
    if (newGround < veh.y + veh.vy * dt - 0.5 * g * dt * dt - 0.03 && veh.vy > 0.5) {
      // Cresta: sale volando con la velocidad vertical que llevaba
      veh.onGround = false;
      veh.vy -= g * dt;
      veh.y += veh.vy * dt;
    } else {
      veh.vy = followVy;
      veh.y = newGround;
    }
  } else {
    veh.vy -= g * dt;
    veh.y += veh.vy * dt;
    if (veh.y <= newGround) {
      ev.landedSpeed = Math.max(0, -veh.vy);
      veh.y = newGround;
      veh.vy = 0;
      veh.onGround = true;
    }
  }

  // Inclinación: sigue el suelo (las de dos ruedas se ladean en las curvas)
  if (veh.onGround) {
    veh.pitch = approach(veh.pitch, Math.atan2(_g.front - _g.back, t.wheelBase), TILT_RATE, dt);
    let rollTarget;
    if (_g.twoWheels) rollTarget = clamp(Math.atan((-vf * veh.yawRate) / SLOPE_G), -0.6, 0.6);
    else {
      const track = Math.abs(t.wheels[0].x - t.wheels[1].x) || 1;
      rollTarget = Math.atan2(_g.left - _g.right, track);
    }
    veh.roll = approach(veh.roll, rollTarget, TILT_RATE, dt);
    // Vuelco: de lado más allá del límite queda inutilizado (se endereza desde fuera; server/room/vehicles.js)
    if (!veh.flipped && Math.abs(veh.roll) > FLIP_ROLL) {
      veh.flipped = true;
      ev.flippedNow = true;
    }
  } else {
    veh.pitch = approach(veh.pitch, veh.pitch - 0.15, 1.5, dt); // el morro cae poco a poco en el aire
  }

  veh.wheelSpin = (veh.wheelSpin + (vf * dt) / (t.wheels[0]?.r || 0.4)) % (Math.PI * 2);
  if (veh.heading > Math.PI) veh.heading -= Math.PI * 2;
  else if (veh.heading <= -Math.PI) veh.heading += Math.PI * 2;
  return ev;
}
