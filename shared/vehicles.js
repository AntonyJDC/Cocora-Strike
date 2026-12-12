// shared/vehicles.js
// Vehículos de tierra (docs/superpowers/specs/2026-12-03-vehiculos-tierra-design.md): tipos con su manejo, plazas,
// dimensiones y vida; puntos de aparición en el mapa; y la geometría de asientos y salidas. Puro (servidor y cliente).
//
// Ejes del vehículo: +Z adelante, +X a la izquierda del conductor, +Y arriba, origen en el suelo bajo el centro.
// Rumbo (heading) 0 = mira a +Z del mundo; se gira sobre +Y como en three.js. Cabeceo positivo = morro arriba;
// alabeo positivo = lado izquierdo (+X) arriba.
// @ts-check

import { PLAYER_RADIUS, PLAYER_HEIGHT } from './config.js';
import { resolveSlidingHorizontal } from './physics/collision.js';

/**
 * @typedef {{ x: number, y: number, z: number, driver: boolean, canShoot: boolean, exitSide: number, facing?: number,
 *   pitchMin?: number, pitchMax?: number, cabin?: boolean, gunner?: boolean }} VehicleSeat
 *   gunner: puesto de una torreta (shared/vehicleWeapons.js): va de pie en la escotilla, con el arma del vehículo;
 *   cabin: asiento dentro de una cabina blindada (no recibe balas salvo mientras dispara por su ventana);
 *   facing: hacia dónde mira el cuerpo sentado respecto al morro (las bancas del helicóptero, hacia fuera);
 *   pitchMin/pitchMax: arco de cabeceo propio al disparar (si no, SEAT_FIRE_ARC).
 * @typedef {{
 *   id: string, name: string, seats: VehicleSeat[], length: number, width: number, height: number,
 *   bodyCircles: { z: number, r: number }[], wheels: { x: number, z: number, r: number }[], wheelBase: number,
 *   maxSpeed: number, maxReverse: number, accel: number, brake: number, steerMax: number, steerAtSpeed: number,
 *   grip: number, handbrakeGrip: number, maxSlope: number, wadeDepth: number, maxHp: number | null,
 *   bulletMult: number, explosiveMult: number, boost: { mult: number, sec: number, cooldownSec: number } | null,
 *   mass: number, suspension: number, hull: VehicleHullBox[], flight?: HelicopterFlight, tailCircles?: { z: number, r: number }[],
 *   base?: string, tracked?: boolean, mounts?: import('./vehicleWeapons.js').VehicleMount[], enterOrder?: number[]
 * }} VehicleType
 *   tracked: de cadenas (tanque): las ruedas son solo apoyos de la física, no se dibujan, y no hay volante;
 *   mounts: torretas y armas del vehículo (shared/vehicleWeapons.js); enterOrder: en qué orden se ocupan los asientos
 *   al subir (si no, el primero libre).
 *   base: tipo del que copia el manejo, el sonido del motor y la postura del conductor (los Humvee de Meshy, del Hummer).
 * @typedef {{ maxSpeed: number, maxBack: number, boostMult: number, accel: number, climb: number, descend: number,
 *   ceiling: number, spoolSec: number, yawRate: number, maxTilt: number, maxRoll: number, fallSpeed: number,
 *   rotorRadius: number, rotorY: number }} HelicopterFlight
 *   Vuelo arcade del helicóptero (shared/physics/helicopterController.js).
 * @typedef {{ x: [number, number], y: [number, number], z: [number, number], glass?: boolean, toRider?: boolean }} VehicleHullBox
 *   Cajas de la carrocería (ejes del vehículo, y desde el suelo) para tiros y explosivos; `glass`: la cabina con
 *   ventanas (los tiros que entran por sus lados van al ocupante de ese asiento; el techo es del vehículo);
 *   `toRider`: lo que le da es para quien va en el asiento 0 (bicicleta).
 */

/** @type {Readonly<Record<string, VehicleType>>} */
const VEHICLE_TYPES_BASE = Object.freeze({
  // Bicicleta: silenciosa y lenta; sin vida propia (los tiros le dan al ciclista)
  bicycle: {
    id: 'bicycle',
    name: 'Bicicleta',
    seats: [{ x: 0, y: 0.95, z: -0.15, driver: true, canShoot: false, exitSide: 1 }],
    length: 1.75,
    width: 0.6,
    height: 1.1,
    bodyCircles: [
      { z: 0.45, r: 0.33 },
      { z: -0.45, r: 0.33 }
    ],
    wheels: [
      { x: 0, z: 0.55, r: 0.34 },
      { x: 0, z: -0.55, r: 0.34 }
    ],
    wheelBase: 1.1,
    maxSpeed: 9,
    maxReverse: 1.5,
    accel: 3.2,
    brake: 7,
    steerMax: 0.62,
    steerAtSpeed: 0.4,
    grip: 9,
    handbrakeGrip: 3,
    maxSlope: 0.42,
    wadeDepth: 0.5,
    maxHp: null,
    bulletMult: 1,
    explosiveMult: 1,
    boost: null,
    mass: 90,
    suspension: 0.06,
    // Cuadro: sin vida propia, el tiro que le da es para el ciclista
    hull: [{ x: [-0.12, 0.12], y: [0.2, 1.05], z: [-0.85, 0.85], toRider: true }]
  },
  // Moto TTR de enduro: rápida, ágil y frágil; el parrillero dispara
  moto: {
    id: 'moto',
    name: 'Moto TTR',
    seats: [
      { x: 0, y: 0.95, z: 0.02, driver: true, canShoot: false, exitSide: 1 },
      { x: 0, y: 1.02, z: -0.5, driver: false, canShoot: true, exitSide: -1 }
    ],
    length: 2.1,
    width: 0.8,
    height: 1.2,
    bodyCircles: [
      { z: 0.55, r: 0.4 },
      { z: -0.55, r: 0.4 }
    ],
    wheels: [
      { x: 0, z: 0.72, r: 0.36 },
      { x: 0, z: -0.68, r: 0.36 }
    ],
    wheelBase: 1.4,
    maxSpeed: 24,
    maxReverse: 2.5,
    accel: 9,
    brake: 14,
    steerMax: 0.55,
    steerAtSpeed: 0.3,
    grip: 7,
    handbrakeGrip: 2.5,
    maxSlope: 0.6,
    wadeDepth: 0.6,
    maxHp: 350,
    bulletMult: 1,
    explosiveMult: 1,
    boost: { mult: 1.3, sec: 2, cooldownSec: 8 },
    mass: 140,
    suspension: 0.12,
    // Motor, depósito y sillín (el piloto va por encima y recibe los tiros que le dan a él)
    hull: [{ x: [-0.2, 0.2], y: [0.28, 0.98], z: [-0.95, 0.95] }]
  },
  // Hummer: pesado, aguanta las balas y no tanto los explosivos; los tres pasajeros disparan por las ventanas
  hummer: {
    id: 'hummer',
    name: 'Hummer',
    seats: [
      { x: 0.45, y: 0.9, z: 0.25, driver: true, canShoot: false, exitSide: 1, cabin: true },
      { x: -0.45, y: 0.9, z: 0.25, driver: false, canShoot: true, exitSide: -1, cabin: true },
      { x: 0.45, y: 0.9, z: -0.85, driver: false, canShoot: true, exitSide: 1, cabin: true },
      { x: -0.45, y: 0.9, z: -0.85, driver: false, canShoot: true, exitSide: -1, cabin: true }
    ],
    length: 4.7,
    width: 2.2,
    height: 1.9,
    bodyCircles: [
      { z: 1.5, r: 1.1 },
      { z: 0.5, r: 1.1 },
      { z: -0.5, r: 1.1 },
      { z: -1.5, r: 1.1 }
    ],
    wheels: [
      { x: 0.9, z: 1.65, r: 0.48 },
      { x: -0.9, z: 1.65, r: 0.48 },
      { x: 0.9, z: -1.65, r: 0.48 },
      { x: -0.9, z: -1.65, r: 0.48 }
    ],
    wheelBase: 3.3,
    maxSpeed: 21,
    maxReverse: 6,
    accel: 6,
    brake: 12,
    steerMax: 0.6,
    steerAtSpeed: 0.35,
    grip: 6,
    handbrakeGrip: 2,
    maxSlope: 0.55,
    wadeDepth: 1.0,
    maxHp: 1500,
    // ~68 tiros de rifle hasta estallar (docs/superpowers/specs/2026-12-09-vehiculos-colisiones-blindaje-design.md)
    bulletMult: 1,
    explosiveMult: 2.5,
    boost: { mult: 1.25, sec: 2.5, cooldownSec: 10 },
    mass: 2400,
    suspension: 0.18,
    // Carrocería baja (capó, puertas) y cabina acristalada (world/vehicleModels.js)
    hull: [
      { x: [-1.0, 1.0], y: [0.35, 1.36], z: [-2.35, 2.3] },
      { x: [-1.0, 1.0], y: [1.36, 1.9], z: [-2.1, 0.95], glass: true }
    ]
  },
  // Helicóptero AH-6 Little Bird: transporte de asalto (docs/superpowers/specs/2026-12-03-helicoptero-design.md).
  // Piloto y copiloto dentro (puertas abiertas), una banca por lado sobre los patines mirando hacia fuera.
  helicopter: {
    id: 'helicopter',
    name: 'Helicóptero AH-6',
    seats: [
      { x: -0.32, y: 0.95, z: 0.55, driver: true, canShoot: false, exitSide: -1, cabin: true },
      { x: 0.32, y: 0.95, z: 0.55, driver: false, canShoot: true, exitSide: 1, pitchMin: -1.1, pitchMax: 0.5, cabin: true },
      { x: 1.05, y: 0.85, z: -0.25, driver: false, canShoot: true, exitSide: 1, facing: Math.PI / 2, pitchMin: -1.1, pitchMax: 0.5 },
      { x: -1.05, y: 0.85, z: -0.25, driver: false, canShoot: true, exitSide: -1, facing: -Math.PI / 2, pitchMin: -1.1, pitchMax: 0.5 }
    ],
    length: 6.2,
    width: 2.5,
    height: 2.7,
    bodyCircles: [
      { z: 0.6, r: 1.0 },
      { z: -0.5, r: 1.0 }
    ],
    tailCircles: [
      { z: -2.4, r: 0.35 },
      { z: -3.6, r: 0.35 }
    ],
    // Apoyos de los patines (para asentarse en el suelo)
    wheels: [
      { x: 0.9, z: 0.9, r: 0.05 },
      { x: -0.9, z: 0.9, r: 0.05 },
      { x: 0.9, z: -0.9, r: 0.05 },
      { x: -0.9, z: -0.9, r: 0.05 }
    ],
    wheelBase: 1.8,
    maxSpeed: 38,
    maxReverse: 0,
    accel: 0,
    brake: 10,
    steerMax: 0,
    steerAtSpeed: 1,
    grip: 8,
    handbrakeGrip: 8,
    maxSlope: 0.5,
    wadeDepth: 1.2,
    maxHp: 1200,
    // ~55 tiros de rifle hasta estallar
    bulletMult: 1,
    explosiveMult: 2,
    boost: null,
    mass: 1400,
    suspension: 0.1,
    // Cabina y botalón de cola (el rotor no recibe tiros). Piloto y copiloto van en la cabina (`cabin`); los de las
    // bancas, expuestos
    hull: [
      { x: [-0.9, 0.9], y: [0.45, 2.3], z: [-1.1, 1.6], glass: true },
      { x: [-0.3, 0.3], y: [1.2, 2.0], z: [-4.6, -1.1] }
    ],
    flight: {
      maxSpeed: 38,
      maxBack: 12,
      boostMult: 1.2,
      accel: 9,
      climb: 8,
      descend: 7,
      ceiling: 110,
      spoolSec: 2.5,
      yawRate: 1.6,
      maxTilt: 0.35,
      maxRoll: 0.4,
      fallSpeed: 14,
      rotorRadius: 3.6,
      rotorY: 2.6
    }
  }
});

/**
 * Tipo del que `type` copia el manejo, el sonido y la postura del conductor (él mismo si no copia de ninguno).
 * @param {string} type
 */
export function vehicleBase(type) {
  return VEHICLE_TYPES[type]?.base ?? type;
}

/**
 * Humvee hecho con Meshy (client/assets/models/vehicles, tools/import_meshy_vehicle.mjs): el manejo, la vida y las
 * plazas del Hummer, con las ruedas y la carrocería medidas en su modelo.
 * @param {string} id
 * @param {string} name
 * @param {Partial<VehicleType>} o
 * @returns {VehicleType}
 */
function meshyHumvee(id, name, o) {
  return Object.freeze({ ...VEHICLE_TYPES_BASE.hummer, id, name, base: 'hummer', ...o });
}

/** Lanzacohetes del Little Bird: eje del de +X (el otro, en −X), frente y radio en que van sus seis tubos (m). */
export const HELI_POD = Object.freeze({ x: 1.22, y: 0.69, z: 0.36, half: 0.44, tubeR: 0.08 });
/**
 * Boca de cada uno de los doce cohetes, por orden de salida: uno de cada lado, tubo a tubo (world/vehicleAmmo.js los
 * dibuja ahí).
 * @type {[number, number, number][]}
 */
const HELI_ROCKET_TUBES = Array.from({ length: 12 }, (_, k) => {
  const side = k % 2 ? -1 : 1;
  const a = ((k >> 1) / 6) * Math.PI * 2 + Math.PI / 6;
  return [side * (HELI_POD.x + Math.cos(a) * HELI_POD.tubeR), HELI_POD.y + Math.sin(a) * HELI_POD.tubeR, HELI_POD.z + HELI_POD.half];
});

/** @type {Readonly<Record<string, VehicleType>>} */
export const VEHICLE_TYPES = Object.freeze({
  ...VEHICLE_TYPES_BASE,
  // Humvee techado con platón: cabina corta (los de atrás van más adelante que en el Hummer)
  humvee: meshyHumvee('humvee', 'Humvee', {
    seats: [
      { x: 0.45, y: 0.9, z: 0.3, driver: true, canShoot: false, exitSide: 1, cabin: true },
      { x: -0.45, y: 0.9, z: 0.3, driver: false, canShoot: true, exitSide: -1, cabin: true },
      { x: 0.45, y: 0.9, z: -0.65, driver: false, canShoot: true, exitSide: 1, cabin: true },
      { x: -0.45, y: 0.9, z: -0.65, driver: false, canShoot: true, exitSide: -1, cabin: true }
    ],
    width: 2.45,
    height: 1.95,
    bodyCircles: [
      { z: 1.5, r: 1.15 },
      { z: 0.5, r: 1.15 },
      { z: -0.5, r: 1.15 },
      { z: -1.5, r: 1.15 }
    ],
    wheels: [
      { x: 1.0, z: 1.72, r: 0.47 },
      { x: -1.0, z: 1.72, r: 0.47 },
      { x: 1.0, z: -1.42, r: 0.47 },
      { x: -1.0, z: -1.42, r: 0.47 }
    ],
    wheelBase: 3.14,
    hull: [
      { x: [-1.1, 1.1], y: [0.35, 1.3], z: [-2.35, 2.35] },
      { x: [-1.05, 1.05], y: [1.3, 1.95], z: [-1.05, 0.8], glass: true }
    ]
  }),
  // Humvee con torreta y M2 en el techo: el artillero (asiento 4) va de pie en la escotilla y la maneja; el conductor
  // solo maneja. Al subir: conductor, luego artillero, luego los pasajeros
  humvee_torreta: meshyHumvee('humvee_torreta', 'Humvee con torreta', {
    seats: [
      ...VEHICLE_TYPES_BASE.hummer.seats,
      { x: 0, y: 1.45, z: -0.85, driver: false, canShoot: false, exitSide: 1, gunner: true }
    ],
    enterOrder: [0, 4, 1, 2, 3],
    mounts: [
      {
        seat: 4, weapons: ['turret_m2'], turret: [0, 1.9, -0.81], gun: [0, 2.4, -0.65], muzzle: [0, 2.49, 0.36],
        eye: [0, 2.85, -1.5], sight: { at: [0, 2.64, -1.46], fov: 42, overlay: 'iron' }, yawArc: Math.PI, pitchMin: -0.3, pitchMax: 0.6, yawRate: 2.4, pitchRate: 1.8
      }
    ],
    width: 2.4,
    height: 2.59,
    bodyCircles: [
      { z: 1.5, r: 1.12 },
      { z: 0.5, r: 1.12 },
      { z: -0.5, r: 1.12 },
      { z: -1.5, r: 1.12 }
    ],
    wheels: [
      { x: 0.91, z: 1.635, r: 0.46 },
      { x: -0.91, z: 1.635, r: 0.46 },
      { x: 0.91, z: -1.61, r: 0.46 },
      { x: -0.91, z: -1.61, r: 0.46 }
    ],
    wheelBase: 3.245,
    hull: [
      { x: [-1.1, 1.1], y: [0.35, 1.3], z: [-2.35, 2.35] },
      { x: [-1.05, 1.05], y: [1.3, 1.85], z: [-2.05, 0.75], glass: true },
      { x: [-0.55, 0.55], y: [1.85, 2.5], z: [-1.4, -0.3] }
    ]
  }),
  // Tanque (tipo T-72): lento y pesado, casi inmune a las balas; quien lo maneja también apunta y dispara el cañón
  // (la torreta sigue su mirada). Va cerrado: dentro no le entran tiros. El cañón sobresale del casco hacia delante
  tanque: meshyHumvee('tanque', 'Tanque', {
    tracked: true,
    seats: [{ x: 0, y: 1.0, z: 0.6, driver: true, canShoot: false, exitSide: 1, cabin: true }],
    mounts: [
      {
        seat: 0, weapons: ['tank_cannon'], turret: [0.05, 1.5, -1.4], gun: [0, 1.65, -0.2], muzzle: [0, 1.63, 4.85],
        // Primera persona: asomado a la escotilla; clic derecho: el periscopio del artillero, al lado del cañón
        eye: [0, 3.0, -3.0], sight: { at: [0.5, 2.3, 0.15], fov: 17, overlay: 'tank' }, yawArc: Math.PI, pitchMin: -0.12, pitchMax: 0.32, yawRate: 0.95, pitchRate: 0.6
      }
    ],
    length: 9.5,
    width: 3.8,
    height: 2.6,
    bodyCircles: [
      { z: 1.3, r: 1.9 },
      { z: -0.4, r: 1.9 },
      { z: -2.1, r: 1.9 },
      { z: -3.0, r: 1.9 }
    ],
    // Las cadenas: cuatro apoyos en los extremos de cada una (no se dibujan ruedas)
    wheels: [
      { x: 1.38, z: 0.9, r: 0.35 },
      { x: -1.38, z: 0.9, r: 0.35 },
      { x: 1.38, z: -3.1, r: 0.35 },
      { x: -1.38, z: -3.1, r: 0.35 }
    ],
    wheelBase: 4.0,
    maxSpeed: 12,
    maxReverse: 5,
    accel: 3,
    brake: 9,
    steerMax: 0.5,
    steerAtSpeed: 0.38,
    grip: 9,
    handbrakeGrip: 4,
    maxSlope: 0.7,
    wadeDepth: 1.4,
    maxHp: 5000,
    // Las balas casi no le hacen nada; los cohetes, los misiles y otro tanque sí
    bulletMult: 0.12,
    explosiveMult: 1.3,
    boost: null,
    mass: 20000,
    suspension: 0.08,
    hull: [
      { x: [-1.9, 1.9], y: [0.15, 1.45], z: [-4.6, 2.2] },
      { x: [-1.4, 1.4], y: [1.45, 2.4], z: [-2.9, 0.1] }
    ]
  }),
  // Camión lanzamisiles: quien lo maneja también apunta y lanza los dos misiles de la rampa (gira sobre la plataforma y
  // se eleva); el copiloto dispara por su ventana. Cabina blindada, carga pesada: lento y torpe
  camion_misiles: meshyHumvee('camion_misiles', 'Camión lanzamisiles', {
    seats: [
      // A la altura de las ventanas de las puertas (con el volante y el tablero delante, tras el parabrisas)
      { x: 0.55, y: 1.8, z: 3.2, driver: true, canShoot: false, exitSide: 1, cabin: true },
      { x: -0.55, y: 1.8, z: 3.2, driver: false, canShoot: true, exitSide: -1, cabin: true }
    ],
    mounts: [
      {
        // Bisagra de la rampa atrás, bajo las toberas (elevada, no se hunden en la plataforma); las bocas, en la punta de
        // cada misil (medidas en el modelo: tools/split_truck_missiles.mjs, inclinado 0.2173 rad)
        seat: 0, weapons: ['truck_missile'], turret: [0.1, 2.2, -2.1], gun: [0.1, 2.4, -4.6], muzzle: [0.642, 3.233, 1.985],
        muzzles: [[0.642, 3.233, 1.985], [-0.664, 3.233, 1.985]], gunRest: 0.2173,
        // Primera persona: la cabina, al volante; clic derecho: la mira de la rampa, entre los dos misiles
        eye: [0.1, 4.7, -6.2], fpSeat: true, sight: { at: [-0.01, 3.3, 2.1], fov: 30, overlay: 'missile' }, yawArc: Math.PI, pitchMin: 0, pitchMax: 0.9, yawRate: 0.8, pitchRate: 0.5
      }
    ],
    length: 10.5,
    width: 3.5,
    height: 4.4,
    bodyCircles: [
      { z: 4.0, r: 1.55 },
      { z: 2.0, r: 1.55 },
      { z: 0.0, r: 1.55 },
      { z: -2.0, r: 1.55 },
      { z: -3.9, r: 1.55 }
    ],
    wheels: [
      { x: 1.28, z: 3.9, r: 0.6 },
      { x: -1.28, z: 3.9, r: 0.6 },
      { x: 1.28, z: -1.14, r: 0.6 },
      { x: -1.28, z: -1.14, r: 0.6 },
      { x: 1.28, z: -2.86, r: 0.6 },
      { x: -1.28, z: -2.86, r: 0.6 }
    ],
    wheelBase: 5.9,
    maxSpeed: 16,
    maxReverse: 5,
    accel: 3.5,
    brake: 9,
    steerMax: 0.45,
    steerAtSpeed: 0.28,
    grip: 6,
    handbrakeGrip: 2.5,
    maxSlope: 0.55,
    wadeDepth: 1.2,
    maxHp: 2600,
    bulletMult: 0.6,
    explosiveMult: 2,
    boost: null,
    mass: 12000,
    suspension: 0.12,
    hull: [
      { x: [-1.45, 1.45], y: [0.5, 2.0], z: [2.4, 5.2] },
      { x: [-1.4, 1.4], y: [2.0, 3.0], z: [2.5, 4.9], glass: true },
      { x: [-1.5, 1.5], y: [0.4, 2.0], z: [-5.2, 2.4] },
      { x: [-1.0, 1.2], y: [2.0, 4.4], z: [-4.8, 0.5] }
    ]
  }),
  // Buggy militar: abierto, ligero y rápido. La ametralladora del techo la maneja un artillero (asiento 2, de pie entre
  // los asientos de delante y la carga), nunca el conductor; el copiloto dispara su arma. Al subir: conductor, artillero
  buggy_militar: meshyHumvee('buggy_militar', 'Buggy militar', {
    seats: [
      { x: 0.33, y: 0.78, z: 0.3, driver: true, canShoot: false, exitSide: 1 },
      { x: -0.33, y: 0.78, z: 0.3, driver: false, canShoot: true, exitSide: -1 },
      { x: 0, y: 1.25, z: -0.45, driver: false, canShoot: false, exitSide: 1, gunner: true }
    ],
    enterOrder: [0, 2, 1],
    mounts: [
      {
        seat: 2, weapons: ['turret_m240'], turret: [0, 1.95, 0.5], gun: [0, 2.15, 0.5], muzzle: [0, 2.19, 1.42],
        eye: [0, 2.55, -0.5], sight: { at: [0, 2.345, -0.4], fov: 44, overlay: 'iron' }, yawArc: Math.PI, pitchMin: -0.35, pitchMax: 0.6, yawRate: 3.2, pitchRate: 2.4
      }
    ],
    length: 3.8,
    width: 1.91,
    height: 2.3,
    bodyCircles: [
      { z: 1.1, r: 0.95 },
      { z: 0, r: 0.95 },
      { z: -1.1, r: 0.95 }
    ],
    wheels: [
      { x: 0.72, z: 1.32, r: 0.36 },
      { x: -0.72, z: 1.32, r: 0.36 },
      { x: 0.72, z: -1.19, r: 0.36 },
      { x: -0.72, z: -1.19, r: 0.36 }
    ],
    wheelBase: 2.51,
    maxSpeed: 25,
    maxReverse: 7,
    accel: 8,
    brake: 13,
    steerMax: 0.62,
    steerAtSpeed: 0.33,
    grip: 6.5,
    handbrakeGrip: 2,
    maxSlope: 0.65,
    wadeDepth: 0.8,
    maxHp: 950,
    bulletMult: 1,
    explosiveMult: 2.5,
    boost: { mult: 1.3, sec: 2.5, cooldownSec: 10 },
    mass: 1100,
    suspension: 0.24,
    hull: [
      { x: [-0.95, 0.95], y: [0.3, 1.0], z: [-1.9, 1.9] },
      { x: [-0.9, 0.9], y: [1.0, 1.85], z: [-1.9, -0.95] },
      { x: [-0.85, 0.85], y: [1.0, 1.95], z: [-0.95, 1.0], glass: true }
    ]
  }),
  // AH-6 de ataque: el vuelo del helicóptero, solo piloto y copiloto (las armas van donde las bancas). El piloto vuela y
  // dispara a la vez: clic izquierdo, las miniguns; clic derecho, los cohetes (uno de cada lado). Las armas van fijas
  // al morro: se apuntan con el helicóptero (y un poco arriba y abajo con la mirada)
  littlebird: Object.freeze({
    ...VEHICLE_TYPES_BASE.helicopter,
    id: 'littlebird',
    name: 'Little Bird armado',
    base: 'helicopter',
    seats: VEHICLE_TYPES_BASE.helicopter.seats.slice(0, 2),
    mounts: /** @type {import('./vehicleWeapons.js').VehicleMount[]} */ ([
      {
        seat: 0, weapons: ['heli_minigun', 'heli_rocket'], turret: null, gun: [0, 0.69, 0.45], muzzle: [0.84, 0.69, 1.37],
        weaponMuzzles: [
          [[0.84, 0.69, 1.37], [-0.84, 0.69, 1.37]],
          HELI_ROCKET_TUBES
        ],
        eye: [-0.32, 1.72, 0.7], fpSeat: true, yawArc: 0, pitchMin: -0.45, pitchMax: 0.12, yawRate: 0, pitchRate: 0.9
      }
    ]),
    maxHp: 1400
  })
});

/**
 * Puntos de aparición (seguros en cualquier semilla: el río no cambia; el servidor corre el vehículo al hueco libre
 * más cercano si un árbol o una casa caen encima). Hummers y Humvees junto a los pueblos con guarnición, motos en caseríos,
 * fincas y puentes, bicicletas en los caminos.
 * @type {ReadonlyArray<{ type: string, x: number, z: number, heading: number }>}
 */
export const VEHICLE_SPAWNS = Object.freeze([
  { type: 'hummer', x: 95, z: 4, heading: Math.PI }, // Salento (borde de la plaza del árbol de Navidad)
  { type: 'hummer', x: 53, z: -189, heading: Math.PI }, // Puesto Vigía Norte
  { type: 'hummer', x: 78, z: 187, heading: 0 }, // Fortín del Sur
  { type: 'humvee_torreta', x: 45, z: -189, heading: Math.PI }, // Puesto Vigía Norte, al lado del Hummer
  { type: 'humvee_torreta', x: 70, z: 187, heading: 0 }, // Fortín del Sur, al lado del Hummer
  { type: 'tanque', x: 61, z: -218, heading: 0 }, // Puesto Vigía Norte (donde estaba el de decorado)
  { type: 'camion_misiles', x: 29, z: 200, heading: 0 }, // Fortín del Sur (donde estaba el de decorado)
  { type: 'buggy_militar', x: 191, z: 9, heading: -Math.PI / 2 }, // Caserío La Quebrada (donde estaba el de decorado)
  { type: 'humvee', x: 200, z: 40, heading: -Math.PI / 2 }, // Caserío La Quebrada
  { type: 'humvee', x: -150, z: 160, heading: Math.PI / 2 }, // Finca El Ocaso
  { type: 'moto', x: 185, z: 28, heading: -Math.PI / 2 }, // Caserío La Quebrada
  { type: 'moto', x: 150, z: -138, heading: -Math.PI / 2 }, // Finca La Palma
  { type: 'moto', x: -147, z: -148, heading: Math.PI / 2 }, // Campamento Maderero
  { type: 'moto', x: -138, z: 146, heading: Math.PI / 2 }, // Finca El Ocaso
  { type: 'moto', x: 22, z: 60, heading: -Math.PI / 2 }, // puente central (orilla este)
  { type: 'moto', x: -28, z: -76, heading: -Math.PI / 2 }, // puente norte (orilla este)
  { type: 'bicycle', x: -128, z: -18, heading: Math.PI / 2 }, // Mirador del Cocora
  { type: 'bicycle', x: -84, z: 58, heading: 0 }, // Bodega del Río
  { type: 'bicycle', x: 140, z: 122, heading: Math.PI }, // Ruinas Andinas
  { type: 'bicycle', x: 56, z: -35, heading: Math.PI / 2 }, // Salento (borde de la plaza del árbol de Navidad)
  { type: 'bicycle', x: -50, z: -64, heading: -Math.PI / 2 }, // entrada este del puente de los terraplenes (z = -64)
  { type: 'helicopter', x: 38, z: -174, heading: Math.PI }, // helipuerto del Puesto Vigía Norte
  { type: 'helicopter', x: 101, z: 173, heading: 0 }, // helipuerto del Fortín del Sur
  { type: 'littlebird', x: -175, z: -111, heading: 0 } // Campamento Maderero (donde estaba el de decorado)
]);

/** Régimen del rotor a tope en el byte del snapshot (0..250; 255 es la marca de escape del binario). */
export const ROTOR_BYTE = 250;

/** Los pies de quien va sentado quedan esta distancia por debajo del asiento (la cadera). */
export const SEATED_FEET_BELOW_SEAT = 0.5;
/** Sentado: ojos y altura del cuerpo sobre los pies (la pose sentada del soldado). */
export const SEATED_EYE_HEIGHT = 1.25;
export const SEATED_HEIGHT = 1.45;
/** Sentado, las piernas quedan dentro o al lado del vehículo: el cuerpo que recibe tiros empieza a esta altura. */
export const SEATED_LEGS = 0.45;
/** Arco de tiro de un pasajero: hasta ±100° de su ventana y de −0,5 a +0,6 rad de cabeceo. */
export const SEAT_FIRE_ARC = Object.freeze({ yaw: (100 * Math.PI) / 180, pitchMin: -0.5, pitchMax: 0.6 });

/**
 * ¿Puede disparar quien va en el asiento `seat` mirando a (yaw, pitch)? El conductor nunca; un pasajero con
 * canShoot, dentro del arco de su ventana (el lado de exitSide: +1 = izquierda del vehículo).
 * @param {VehicleType} type
 * @param {number} seat
 * @param {number} heading rumbo del vehículo
 * @param {number} yaw hacia donde mira (atan2(dx, dz))
 * @param {number} pitch
 */
export function seatCanShoot(type, seat, heading, yaw, pitch) {
  const s = type?.seats[seat];
  if (!s || s.driver || !s.canShoot) return false;
  if (pitch < (s.pitchMin ?? SEAT_FIRE_ARC.pitchMin) || pitch > (s.pitchMax ?? SEAT_FIRE_ARC.pitchMax)) return false;
  // Ventana = +X local (izquierda) por exitSide, en el mundo
  const wx = Math.cos(heading) * s.exitSide;
  const wz = -Math.sin(heading) * s.exitSide;
  const windowYaw = Math.atan2(wx, wz);
  const d = Math.atan2(Math.sin(yaw - windowYaw), Math.cos(yaw - windowYaw));
  return Math.abs(d) <= SEAT_FIRE_ARC.yaw;
}

/**
 * Inverso de vehicleLocalToWorld: un punto del mundo en ejes del vehículo (dir = true: una dirección, sin trasladar).
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {number} wx
 * @param {number} wy
 * @param {number} wz
 * @param {{ x: number, y: number, z: number }} out
 * @param {boolean} [dir]
 */
export function worldToVehicleLocal(veh, wx, wy, wz, out, dir = false) {
  const dx = dir ? wx : wx - veh.x;
  const dy = dir ? wy : wy - veh.y;
  const dz = dir ? wz : wz - veh.z;
  const ch = Math.cos(veh.heading);
  const sh = Math.sin(veh.heading);
  const x1 = dx * ch - dz * sh;
  const z2 = dx * sh + dz * ch;
  const p = -(veh.pitch || 0);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const y1 = dy * cp + z2 * sp;
  const lz = -dy * sp + z2 * cp;
  const r = veh.roll || 0;
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  out.x = x1 * cr + y1 * sr;
  out.y = -x1 * sr + y1 * cr;
  out.z = lz;
  return out;
}

/**
 * Punto del vehículo (ejes del vehículo) en el mundo, con rumbo, cabeceo y alabeo.
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {number} lx
 * @param {number} ly
 * @param {number} lz
 * @param {{ x: number, y: number, z: number }} out
 */
export function vehicleLocalToWorld(veh, lx, ly, lz, out) {
  // Alabeo (sobre Z), luego cabeceo (morro arriba: giro de -pitch sobre X), luego rumbo (sobre Y)
  const r = veh.roll || 0;
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  const x1 = lx * cr - ly * sr;
  const y1 = lx * sr + ly * cr;
  const p = -(veh.pitch || 0);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const y2 = y1 * cp - lz * sp;
  const z2 = y1 * sp + lz * cp;
  const ch = Math.cos(veh.heading);
  const sh = Math.sin(veh.heading);
  out.x = veh.x + x1 * ch + z2 * sh;
  out.y = veh.y + y2;
  out.z = veh.z - x1 * sh + z2 * ch;
  return out;
}

/**
 * Posición del asiento `seat` en el mundo (donde va la cadera del ocupante).
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleType} type
 * @param {number} seat
 * @param {{ x: number, y: number, z: number }} out
 */
export function seatWorldPos(veh, type, seat, out) {
  const s = type.seats[seat] || type.seats[0];
  return vehicleLocalToWorld(veh, s.x, s.y, s.z, out);
}

/**
 * Salidas para bajar del asiento `seat`, en orden de preferencia: su lado, el lado contrario, delante, detrás y por
 * arriba (sobre el techo). `y` de las de suelo = la del vehículo (quien baja busca el suelo).
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleType} type
 * @param {number} seat
 * @param {{ x: number, y: number, z: number }[]} out al menos 5
 * @returns {number}
 */
export function exitCandidates(veh, type, seat, out) {
  const s = type.seats[seat] || type.seats[0];
  const side = type.width / 2 + 0.7;
  const flat = { x: veh.x, y: veh.y, z: veh.z, heading: veh.heading };
  vehicleLocalToWorld(flat, s.exitSide * side, 0, s.z, out[0]);
  vehicleLocalToWorld(flat, -s.exitSide * side, 0, s.z, out[1]);
  vehicleLocalToWorld(flat, 0, 0, type.length / 2 + 0.8, out[2]);
  vehicleLocalToWorld(flat, 0, 0, -(type.length / 2 + 0.8), out[3]);
  vehicleLocalToWorld(flat, s.x, type.height + 0.3, s.z, out[4]);
  return 5;
}

const _exits = [0, 1, 2, 3, 4].map(() => ({ x: 0, y: 0, z: 0 }));

/**
 * Dónde se baja quien va en `seat`: la primera salida de `exitCandidates` con suelo cerca (±1.5 m) y libre de
 * colliders (la resolución deslizante del jugador no la mueve); si ninguna, sobre el techo. Escribe en `out` los pies.
 * @param {any} map
 * @param {{ x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {VehicleType} type
 * @param {number} seat
 * @param {{ x: number, y: number, z: number }} out
 * @returns {boolean} true si sale al suelo, false si sale por arriba
 */
export function findExitPosition(map, veh, type, seat, out) {
  const n = exitCandidates(veh, type, seat, _exits);
  for (let i = 0; i < n - 1; i++) {
    const c = _exits[i];
    const g = map.getGroundHeightAt(c.x, c.z, veh.y + 2);
    if (!(Math.abs(g - veh.y) <= 1.5)) continue;
    const r = resolveSlidingHorizontal(map, c.x, g, c.z, PLAYER_RADIUS, PLAYER_HEIGHT);
    if (Math.hypot(r.x - c.x, r.z - c.z) > 0.05) continue;
    out.x = c.x;
    out.y = g;
    out.z = c.z;
    return true;
  }
  const top = _exits[n - 1];
  out.x = top.x;
  out.y = Math.max(top.y, veh.y + type.height + 0.05);
  out.z = top.z;
  return false;
}
