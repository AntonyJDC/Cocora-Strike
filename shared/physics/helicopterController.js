// shared/physics/helicopterController.js
// Vuelo arcade del helicóptero (docs/superpowers/specs/2026-12-03-helicoptero-design.md), compartido por el cliente
// (predicción del piloto) y el servidor (autoridad): determinista y sin three.js. stepVehicle lo llama cuando el tipo
// tiene `flight`, así que asientos, red, daño y reconciliación son los de los vehículos de tierra.
// - Rotor: con piloto (input no nulo y motor) sube a régimen en `spoolSec`; sin él se para en 3 s. Solo sustenta
//   cerca del régimen: hasta entonces no despega, y sin piloto cae (hasta `fallSpeed`).
// - Entradas del piloto: moveZ avanza/retrocede, moveX gira (+ derecha: el rumbo baja, como en tierra), JUMP sube,
//   CROUCH baja, SPRINT avance rápido. Sin teclas mantiene la altura y frena en el aire.
// - Techo: `ceiling` m sobre el terreno. Borde del mapa: WORLD_HALF − 3. A menos de 5 m del suelo baja a 2,5 m/s
//   como mucho, para posarse sin daño.
// - Choques: cabina y botalón (círculos, con su altura) contra casas y troncos; el rotor contra lo que haya a su
//   altura (`ev.rotorStrike`). El suelo (y las azoteas) detiene la caída: `ev.landedSpeed` = velocidad del golpe.
// @ts-check

import { VEHICLE_TYPES } from '../vehicles.js';
import { PLAYER_INPUT_BUTTONS, WORLD_HALF, WATER_LEVEL } from '../config.js';
import { getWaterDepthAt } from './collision.js';
import { pushBodyOut } from './bodyPush.js';

const G = 9.8;
const STEP_UP = 0.45;
/** Respuesta vertical (m/s²) y horizontal en el aire (amortiguación sin teclas). */
const VERTICAL_ACCEL = 14;
const AIR_BRAKE = 1.2;
const SIDE_DAMP = 2.5;
const GROUND_FRICTION = 6;
const YAW_ACCEL = 8;
const TILT_RATE = 5;
const ROTOR_STOP_SEC = 3;
/** A menos de esta altura sobre el suelo, bajando, no pasa de FLARE_DESCENT m/s (el daño empieza a 4 m/s). */
const FLARE_HEIGHT = 5;
const FLARE_DESCENT = 2.5;
/** El rotor sustenta del 80 % de régimen al 100 %. */
const LIFT_FROM = 0.8;
/** Cuerpo y botalón: alturas sobre los patines. */
const BODY_Y0 = 0.3;
const BODY_H = 2.1;
const TAIL_Y0 = 1.2;
const TAIL_H = 0.8;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step));

/**
 * Un paso de vuelo (lo llama stepVehicle, que ya puso a cero `ev`).
 * @param {import('./vehicleController.js').VehicleState} veh
 * @param {{ moveX?: number, moveZ?: number, buttons?: number } | null} input
 * @param {number} dt
 * @param {any} map
 * @param {ReturnType<typeof import('./vehicleController.js').createVehicleEvents>} ev
 */
export function stepHelicopter(veh, input, dt, map, ev) {
  const t = VEHICLE_TYPES[veh.type];
  const f = /** @type {import('../vehicles.js').HelicopterFlight} */ (t.flight);
  const piloted = Boolean(input) && veh.engine;
  const buttons = input ? (input.buttons ?? 0) >>> 0 : 0;

  veh.rotor = piloted ? Math.min(1, veh.rotor + dt / f.spoolSec) : Math.max(0, veh.rotor - dt / ROTOR_STOP_SEC);
  const lift = clamp((veh.rotor - LIFT_FROM) / (1 - LIFT_FROM), 0, 1);
  const flying = piloted && lift > 0;

  const throttle = piloted ? clamp(Number.isFinite(input?.moveZ) ? /** @type {number} */ (input?.moveZ) : 0, -1, 1) : 0;
  const turn = piloted ? clamp(Number.isFinite(input?.moveX) ? /** @type {number} */ (input?.moveX) : 0, -1, 1) : 0;
  const up = Boolean(buttons & PLAYER_INPUT_BUTTONS.JUMP);
  const down = Boolean(buttons & PLAYER_INPUT_BUTTONS.CROUCH);
  const boost = Boolean(buttons & PLAYER_INPUT_BUTTONS.SPRINT);

  // --- Vertical: con sustentación sigue la velocidad pedida; sin ella, gravedad hasta la de caída
  if (flying) {
    // Cerca del suelo baja despacio por sí solo (como un piloto que frena antes de posarse): C hasta el suelo no daña
    const below = veh.y - map.getGroundHeightAt(veh.x, veh.z, veh.y + STEP_UP);
    const descend = below < FLARE_HEIGHT ? Math.min(f.descend, FLARE_DESCENT) : f.descend;
    const wantVy = up && !down ? f.climb : down && !up ? -descend : 0;
    veh.vy = approach(veh.vy, wantVy * lift, VERTICAL_ACCEL * dt);
    veh.vy -= G * (1 - lift) * dt;
  } else if (!veh.onGround) {
    veh.vy = Math.max(-f.fallSpeed, veh.vy - G * dt);
  }

  // --- Horizontal en ejes del helicóptero: avance (vf) y lateral (vl, a la izquierda)
  let fx = Math.sin(veh.heading);
  let fz = Math.cos(veh.heading);
  let vf = veh.vx * fx + veh.vz * fz;
  let vl = veh.vx * fz - veh.vz * fx;
  if (flying && !veh.onGround) {
    const want = throttle > 0 ? throttle * f.maxSpeed * (boost ? f.boostMult : 1) : throttle * f.maxBack;
    vf = approach(vf, want * lift, (throttle !== 0 ? f.accel : f.accel * AIR_BRAKE) * dt);
    vl *= Math.exp(-SIDE_DAMP * dt);
  } else if (veh.onGround) {
    const k = Math.exp(-GROUND_FRICTION * dt);
    vf *= k;
    vl *= k;
    // Despegando: con sustentación y Espacio se separa del suelo
    if (flying && up) veh.onGround = false;
  } else {
    // Cayendo sin sustentación: conserva lo que llevaba, con algo de rozamiento del aire
    const k = Math.exp(-0.15 * dt);
    vf *= k;
    vl *= k;
  }

  // --- Giro: en el aire (o despegando) con A/D; en el suelo no
  const wantYaw = flying && !veh.onGround ? -turn * f.yawRate : 0;
  veh.yawRate = approach(veh.yawRate, wantYaw, YAW_ACCEL * dt);
  veh.heading += veh.yawRate * dt;
  fx = Math.sin(veh.heading);
  fz = Math.cos(veh.heading);
  veh.vx = fx * vf + fz * vl;
  veh.vz = fz * vf - fx * vl;
  veh.speed = vf;

  // --- Mover
  const prevY = veh.y;
  veh.x = clamp(veh.x + veh.vx * dt, -(WORLD_HALF - 3), WORLD_HALF - 3);
  veh.z = clamp(veh.z + veh.vz * dt, -(WORLD_HALF - 3), WORLD_HALF - 3);
  veh.y += veh.vy * dt;
  const terrain = map.getTerrainHeightAt ? map.getTerrainHeightAt(veh.x, veh.z) : map.getGroundHeightAt(veh.x, veh.z, veh.y);
  if (veh.y > terrain + f.ceiling) {
    veh.y = terrain + f.ceiling;
    if (veh.vy > 0) veh.vy = 0;
  }

  // --- Choques con casas y troncos (cabina, botalón y rotor)
  resolveCircles(veh, t.bodyCircles, BODY_Y0, BODY_H, map, ev, false);
  if (t.tailCircles) resolveCircles(veh, t.tailCircles, TAIL_Y0, TAIL_H, map, ev, false);
  if (veh.rotor > 0.2) resolveRotor(veh, f, map, ev);

  // --- Suelo (o azotea): se posa y registra el golpe
  const ground = map.getGroundHeightAt(veh.x, veh.z, Math.max(prevY, veh.y) + STEP_UP);
  if (veh.y <= ground) {
    if (!veh.onGround || veh.vy < 0) ev.landedSpeed = Math.max(ev.landedSpeed, -veh.vy);
    veh.y = ground;
    if (veh.vy < 0) veh.vy = 0;
    veh.onGround = !(flying && up);
  } else if (veh.y > ground + 0.05) {
    veh.onGround = false;
  }

  // Agua honda bajo los patines: el motor se ahoga
  if (veh.onGround && veh.engine && veh.y < WATER_LEVEL && getWaterDepthAt(map, veh.x, veh.z) > 0 && WATER_LEVEL - veh.y > t.wadeDepth) {
    veh.engine = false;
    ev.drowned = true;
  }

  // --- Inclinación visual: morro abajo al avanzar, alabeo al girar; en el suelo, nivelado
  const targetPitch = veh.onGround ? 0 : -(vf / f.maxSpeed) * f.maxTilt;
  const targetRoll = veh.onGround ? 0 : clamp(-veh.yawRate / f.yawRate, -1, 1) * f.maxRoll * clamp(Math.abs(vf) / 10 + 0.3, 0, 1);
  const k = 1 - Math.exp(-TILT_RATE * dt);
  veh.pitch += (clamp(targetPitch, -f.maxTilt, f.maxTilt) - veh.pitch) * k;
  veh.roll += (targetRoll - veh.roll) * k;
  veh.flipped = false;
  return ev;
}

/**
 * Saca del obstáculo los círculos (cuerpo o botalón) y quita la velocidad contra él.
 * @param {any} veh
 * @param {{ z: number, r: number }[]} circles
 * @param {number} y0 altura de la base del tramo sobre los patines
 * @param {number} h alto del tramo
 * @param {any} map
 * @param {any} ev
 * @param {boolean} rotor si es el rotor (registra rotorStrike en vez de crashSpeed)
 */
function resolveCircles(veh, circles, y0, h, map, ev, rotor) {
  const base = veh.y + y0;
  pushBodyOut(veh, circles, map, h, () => base, (impact) => {
    // El rotor que roza algo aunque no vaya hacia él: golpe mínimo
    if (rotor) ev.rotorStrike = Math.max(ev.rotorStrike, impact > 0 ? impact : 3);
    else if (impact > 0) ev.crashSpeed = Math.max(ev.crashSpeed, impact);
  });
}

const _rotorCircle = [{ z: 0.2, r: 0 }];
/** Disco del rotor a su altura contra lo que haya ahí (paredes altas, troncos). */
function resolveRotor(veh, f, map, ev) {
  _rotorCircle[0].r = f.rotorRadius;
  resolveCircles(veh, _rotorCircle, f.rotorY - 0.1, 0.25, map, ev, true);
}
