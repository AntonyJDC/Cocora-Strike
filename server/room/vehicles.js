// server/room/vehicles.js
// Vehículos de tierra en la partida (docs/superpowers/specs/2026-12-03-vehiculos-tierra-design.md): aparecen en sus
// puntos fijos, se sube con E (el conductor primero), se baja por el lado libre, B pasa al siguiente asiento libre y
// un vehículo volcado se endereza manteniendo E. El conductor lo mueve con sus entradas (stepPlayer delega en
// stepVehicle al procesar su cola, server/room/playerActions.js); sin conductor, este módulo lo simula solo (frena
// hasta parar, cae por cuestas). Métodos mezclados en GameRoom.

import { PLAYER_STATE, PLAYER_RADIUS, PLAYER_HEIGHT, PLAYER_INPUT_BUTTONS } from '../../shared/config.js';
import { isAlly } from '../../shared/teamMode.js';
import { S2C } from '../../shared/protocol.js';
import {
  VEHICLE_TYPES,
  VEHICLE_SPAWNS,
  seatWorldPos,
  findExitPosition,
  worldToVehicleLocal,
  SEATED_FEET_BELOW_SEAT,
  ROTOR_BYTE
} from '../../shared/vehicles.js';
import { createVehicleState, stepVehicle, createVehicleEvents } from '../../shared/physics/vehicleController.js';
import { resolveSlidingHorizontal } from '../../shared/physics/collision.js';
import { POIS } from '../../shared/map/pois.data.js';
import { SIM_DT } from '../../shared/config.js';
import { mountReloadByte } from './vehicleWeapons.js';

/** Distancia máxima (m) del jugador a la carrocería para subir y para enderezar. */
export const VEHICLE_ENTER_RANGE = 2.5;
export const VEHICLE_FLIP_RANGE = 3;
/** Enderezar: segundos manteniendo E (el cliente avisa cada 0.25 s). */
export const VEHICLE_FLIP_HOLD_SEC = 1.5;
const FLIP_MSG_SEC = 0.25;
/** Bajar en marcha: a partir de esta velocidad (m/s) duele, tanto por m/s de más. */
const SAFE_EXIT_SPEED = 8;
const EXIT_DAMAGE_PER_MS = 6;

/** Carcasa de un vehículo destruido: se retira a los 20 s (como en el cliente, world/vehicles.js). */
export const VEHICLE_CARCASS_MS = 20000;
/** Explosión al destruirse: radio y daño máximo (la onda de shared EXPLOSIVES, applyBlast); el helicóptero, 8 m. */
export const VEHICLE_BLAST = Object.freeze({ radius: 6, damage: 110 });
const HELI_BLAST = Object.freeze({ radius: 8, damage: 130 });
export const VEHICLE_BLAST_RADIUS = Object.freeze({ helicopter: HELI_BLAST.radius, default: VEHICLE_BLAST.radius });
/** Bajar de un helicóptero a más de esta altura sobre el suelo = caída libre (con paracaídas). */
const BAIL_OUT_HEIGHT = 6;

/** Choques: a partir de esta velocidad perdida (m/s) el vehículo se daña, tanto por m/s (la moto ×1,5). */
export const CRASH_SAFE_SPEED = 6;
export const CRASH_DAMAGE_PER_MS = 18;
/** Atropellos: a partir de esta velocidad relativa (m/s) duele, tanto por m/s; medio segundo entre golpes. */
/** Un pasajero de cabina que dispara por su ventana queda expuesto este tiempo tras su último tiro (ms). */
export const CABIN_EXPOSED_MS = 1500;
export const RUNOVER_SAFE_SPEED = 4;
export const RUNOVER_DAMAGE_PER_MS = 9;
const RUNOVER_COOLDOWN_MS = 500;

/** Piloto sin conexión (server/connections.js): sin teclas el helicóptero caería a plomo; bajando, frena y se posa. */
const AWAY_PILOT_INPUT = Object.freeze({ moveX: 0, moveZ: 0, buttons: PLAYER_INPUT_BUTTONS.CROUCH });

const _seat = { x: 0, y: 0, z: 0 };
const _lo = { x: 0, y: 0, z: 0 };
const _ld = { x: 0, y: 0, z: 0 };
const _exit = { x: 0, y: 0, z: 0 };
const _ev = createVehicleEvents();

/** Práctica: un vehículo de cada tipo junto a la plaza de Salento. */
// Mirando hacia la plaza (−X): detrás quedan las casas del costado este
const PRACTICE_EXTRA = [
  // Al borde de la plaza de Salento: en el centro está el árbol de Navidad gigante (ramas y raíces hasta ~36 m)
  { type: 'hummer', dx: -6, dz: 39, heading: -Math.PI / 2 },
  { type: 'moto', dx: 2, dz: 39, heading: -Math.PI / 2 },
  { type: 'bicycle', dx: 7, dz: 39, heading: -Math.PI / 2 },
  // Para probar la torreta (conductor y artillero)
  { type: 'humvee_torreta', dx: -15, dz: 39, heading: -Math.PI / 2 },
  // Helicóptero en el claro al suroeste de la plaza (despejado en cualquier semilla: test/helicopter.test.js)
  { type: 'helicopter', dx: -34, dz: -34, heading: 0 }
];

/** Distancia horizontal del punto (x, z) a la carrocería (círculos del cuerpo) del vehículo. */
function distanceToBody(veh, x, z) {
  const t = VEHICLE_TYPES[veh.type];
  const fx = Math.sin(veh.heading);
  const fz = Math.cos(veh.heading);
  let best = Infinity;
  for (const c of t.bodyCircles) best = Math.min(best, Math.hypot(x - (veh.x + fx * c.z), z - (veh.z + fz * c.z)) - c.r);
  return best;
}

/**
 * Rayo contra la carrocería del vehículo (cajas de su tipo, orientadas con rumbo, cabeceo y alabeo).
 * window: asiento cuya ventana atravesó (lados, parabrisas o luneta de la cabina acristalada), o −1 (carrocería/techo).
 * face: eje de la cara de entrada (0 x, 1 y, 2 z, en ejes del vehículo) y faceSign su sentido (normal hacia fuera).
 * @param {{ type: string, x: number, y: number, z: number, heading: number, pitch?: number, roll?: number }} veh
 * @param {{ x: number, y: number, z: number }} origin
 * @param {{ x: number, y: number, z: number }} dir unitaria
 * @param {number} maxDist
 * @returns {{ dist: number, point: { x: number, y: number, z: number }, window: number, face: number, faceSign: number } | null}
 */
export function rayHitsVehicle(veh, origin, dir, maxDist) {
  const t = VEHICLE_TYPES[veh.type];
  if (!t || !t.hull.length) return null;
  worldToVehicleLocal(veh, origin.x, origin.y, origin.z, _lo);
  worldToVehicleLocal(veh, dir.x, dir.y, dir.z, _ld, true);
  let best = null;
  for (const box of t.hull) {
    let tmin = 0;
    let tmax = maxDist;
    let face = -1; // eje de la cara de entrada: 0 x, 1 y, 2 z
    const axes = [box.x, box.y, box.z];
    const o = [_lo.x, _lo.y, _lo.z];
    const d = [_ld.x, _ld.y, _ld.z];
    let miss = false;
    for (let i = 0; i < 3 && !miss; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        if (o[i] < axes[i][0] || o[i] > axes[i][1]) miss = true;
        continue;
      }
      let t1 = (axes[i][0] - o[i]) / d[i];
      let t2 = (axes[i][1] - o[i]) / d[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      if (t1 > tmin) {
        tmin = t1;
        face = i;
      }
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) miss = true;
    }
    // Desde dentro (face −1) no cuenta: quien va dentro dispara hacia fuera
    if (miss || face < 0 || (best && tmin >= best.dist)) continue;
    let window = box.toRider ? 0 : -1;
    if (box.glass && face !== 1) {
      const lx = o[0] + d[0] * tmin;
      const lz = o[2] + d[2] * tmin;
      window = windowSeat(t, face, lx, lz, box);
    }
    best = {
      dist: tmin,
      point: { x: origin.x + dir.x * tmin, y: origin.y + dir.y * tmin, z: origin.z + dir.z * tmin },
      window,
      face,
      faceSign: d[face] > 0 ? -1 : 1 // la cara de entrada mira contra el rayo
    };
  }
  return best;
}

/**
 * Asiento al que corresponde la ventana atravesada (cara x: lado; cara z: fila delantera o trasera). Si el tipo tiene
 * asientos de cabina, solo cuentan esos (las bancas del helicóptero van fuera de la cabina).
 */
function windowSeat(type, face, lx, lz, box) {
  let seat = -1;
  let bestD = Infinity;
  const anyCabin = type.seats.some((s) => s.cabin);
  const inside = type.seats.filter((s) => !anyCabin || s.cabin);
  const front = lz > (box.z[0] + box.z[1]) / 2;
  const rowZ = front ? Math.max(...inside.map((s) => s.z)) : Math.min(...inside.map((s) => s.z));
  for (let i = 0; i < type.seats.length; i++) {
    const s = type.seats[i];
    if (anyCabin && !s.cabin) continue;
    if (Math.sign(s.x) !== Math.sign(lx)) continue;
    const d = face === 0 ? Math.abs(s.z - lz) : Math.abs(s.z - rowZ);
    if (d < bestD) {
      bestD = d;
      seat = i;
    }
  }
  return seat;
}

/** Daño al vehículo por perder `speed` m/s contra algo (pared, árbol, otro vehículo); el helicóptero ×25 por m/s. */
export function crashDamage(type, speed) {
  const perMs = VEHICLE_TYPES[type]?.flight ? 25 : CRASH_DAMAGE_PER_MS;
  return Math.max(0, speed - CRASH_SAFE_SPEED) * perMs * (type === 'moto' ? 1.5 : 1);
}

/** Golpe vertical al posarse (solo el helicóptero): max(0, vy − 4) × 40. */
export function landingDamage(type, vy) {
  return VEHICLE_TYPES[type]?.flight ? Math.max(0, vy - 4) * 40 : 0;
}

/** Centro del círculo i del cuerpo del vehículo (en el mundo, plano XZ). */
function circleCenter(veh, c, out) {
  out.x = veh.x + Math.sin(veh.heading) * c.z;
  out.z = veh.z + Math.cos(veh.heading) * c.z;
  return out;
}
const _ca = { x: 0, z: 0 };
const _cb = { x: 0, z: 0 };

export const vehiclesMethods = {
  /** Saca los vehículos de la partida (o de la ronda) en sus puntos, corridos al hueco libre más cercano. */
  resetVehicles() {
    // Nadie sigue sentado en un vehículo que ya no existe
    for (const p of this.players.values()) {
      if (p.state === PLAYER_STATE.VEHICLE) p.state = PLAYER_STATE.GROUND;
      p.vehicleId = null;
      p.seat = -1;
    }
    this.vehicles = new Map();
    this.nextVehicleId = 1;
    const spots = VEHICLE_SPAWNS.map((s) => ({ ...s }));
    if (this.practice) {
      const sal = POIS.salento;
      for (const e of PRACTICE_EXTRA) spots.push({ type: e.type, x: sal.x + e.dx, z: sal.z + e.dz, heading: e.heading });
    }
    for (const s of spots) {
      const at = this.findVehicleSpot(s.type, s.x, s.z, s.heading);
      const id = `veh_${this.nextVehicleId++}`;
      const veh = createVehicleState(s.type, at.x, this.spawnGroundY(at.x, at.z), at.z, s.heading);
      // El primer paso asienta el vehículo en el suelo (cabeceo y alabeo del terreno)
      for (let i = 0; i < 30; i++) stepVehicle(veh, null, SIM_DT, this.map, _ev);
      veh.vx = veh.vz = veh.vy = veh.speed = 0;
      this.vehicles.set(id, Object.assign(veh, { id, occupants: VEHICLE_TYPES[s.type].seats.map(() => null), destroyedAt: 0, lastDamagerId: null, flipBy: null, flipLastAt: 0 }));
      this.initVehicleMounts?.(veh);
    }
  },

  /** Suelo para aparecer: el terreno o lo que haya a ras (no un techo ni un cimiento alto). */
  spawnGroundY(x, z) {
    return this.map.getGroundHeightAt(x, z, this.map.getTerrainHeightAt(x, z) + 0.6);
  },

  /**
   * Hueco libre (sin casas, árboles ni rocas bajo la carrocería) más cercano a (x, z), en anillos de 2 m hasta 14 m.
   * @returns {{ x: number, z: number }}
   */
  findVehicleSpot(type, x, z, heading) {
    const t = VEHICLE_TYPES[type];
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const free = (px, pz) => {
      const y = this.spawnGroundY(px, pz);
      for (const c of t.bodyCircles) {
        const cx = px + fx * c.z;
        const cz = pz + fz * c.z;
        const r = resolveSlidingHorizontal(this.map, cx, y + 0.07, cz, c.r + 0.3, t.height);
        if (Math.hypot(r.x - cx, r.z - cz) > 0.01) return false;
      }
      // Helicóptero: nada alto (árbol, palma, muro) bajo el disco del rotor, con 2,4 m de margen
      if (t.flight?.rotorRadius && !this.rotorClear(px, pz, y, t.flight.rotorRadius + 2.4)) return false;
      return this.map.getSlopeAt(px, pz) < 0.35;
    };
    if (free(x, z)) return { x, z };
    for (let rad = 2; rad <= 14; rad += 2) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const px = x + Math.cos(a) * rad;
        const pz = z + Math.sin(a) * rad;
        if (free(px, pz)) return { x: px, z: pz };
      }
    }
    return { x, z };
  },

  /** ¿Ningún colisionador de más de 1 m sobre el suelo `y` a menos de `radius` (en planta) de (x, z)? */
  rotorClear(x, z, y, radius) {
    for (const c of this.map.colliders.queryNear(x, z, radius + 2)) {
      if (c.enabled === false || (c.maxY ?? Infinity) <= y + 1) continue;
      const cx = c.x ?? (c.minX + c.maxX) / 2;
      const cz = c.z ?? (c.minZ + c.maxZ) / 2;
      const r = c.r ?? Math.hypot((c.maxX - c.minX) / 2, (c.maxZ - c.minZ) / 2);
      if (Math.hypot(cx - x, cz - z) - r < radius) return false;
    }
    return true;
  },

  /**
   * Daño a un vehículo según su blindaje (balas ×bulletMult, explosivos ×explosiveMult, choques ×1). Sin vida propia
   * (bicicleta) o ya destruido: nada. A cero, se destruye. Devuelve el daño aplicado.
   * @param {any} veh
   * @param {number} amount
   * @param {string | null} attackerId
   * @param {'bullet' | 'explosive' | 'antitank' | 'crash'} kind antitank: el daño ya es contra vehículos (vehicleDamage)
   */
  damageVehicle(veh, amount, attackerId, kind) {
    const t = VEHICLE_TYPES[veh.type];
    if (!t?.maxHp || veh.destroyedAt || !(amount > 0)) return 0;
    const dmg = amount * (kind === 'bullet' ? t.bulletMult : kind === 'explosive' ? t.explosiveMult : 1);
    veh.hp = Math.max(0, veh.hp - dmg);
    if (attackerId) veh.lastDamagerId = attackerId;
    if (veh.hp <= 0) this.destroyVehicle(veh);
    return dmg;
  },

  /** Explota: mueren los de dentro (la baja es de quien lo dañó por última vez) y la onda alcanza 6 m. */
  destroyVehicle(veh, now = Date.now()) {
    if (veh.destroyedAt) return;
    veh.destroyedAt = now;
    veh.hp = 0;
    veh.engine = false;
    const attacker = veh.lastDamagerId ? this.players.get(veh.lastDamagerId) || null : null;
    for (const id of [...veh.occupants]) {
      const p = id ? this.players.get(id) : null;
      if (p?.alive) this.damagePlayer(p, 9999, attacker, 'vehicle', false, null, veh);
      else if (p) this.exitVehicle(p, { forced: true });
    }
    // Un helicóptero derribado en el aire cae ardiendo y explota al tocar el suelo (updateVehicles)
    if (VEHICLE_TYPES[veh.type].flight && !veh.onGround) {
      veh.pendingBlast = true;
      return;
    }
    this.explodeVehicle(veh, now);
  },

  /** La explosión de un vehículo destruido, donde está (onda de 6 m; el helicóptero 8 m). */
  explodeVehicle(veh, now = Date.now()) {
    veh.pendingBlast = false;
    const blast = VEHICLE_TYPES[veh.type].flight ? HELI_BLAST : VEHICLE_BLAST;
    const attacker = veh.lastDamagerId ? this.players.get(veh.lastDamagerId) || null : null;
    const cy = veh.y + 0.8;
    this.io.emit(S2C.VEHICLE_DESTROYED, { id: veh.id, type: veh.type, x: veh.x, y: cy, z: veh.z, r: blast.radius });
    this.applyBlast?.(veh.x, cy, veh.z, blast, attacker, now);
  },

  /** El vehículo perdió `speed` m/s contra el mundo (stepVehicle: ev.crashSpeed): se daña. */
  onVehicleCrash(veh, speed) {
    const dmg = crashDamage(veh.type, speed);
    if (dmg > 0) this.damageVehicle(veh, dmg, null, 'crash');
  },

  /** Daños de un paso de simulación: choques, el golpe al posarse (helicóptero) y el rotor contra algo (×2). */
  onVehicleStepEvents(veh, ev) {
    if (ev.crashSpeed > 0) this.onVehicleCrash(veh, ev.crashSpeed);
    if (ev.rotorStrike > 0) {
      const dmg = Math.max(crashDamage(veh.type, ev.rotorStrike), 40) * 2;
      this.damageVehicle(veh, dmg, null, 'crash');
    }
    if (ev.landedSpeed > 0) {
      const dmg = landingDamage(veh.type, ev.landedSpeed);
      if (dmg > 0) this.damageVehicle(veh, dmg, null, 'crash');
    }
  },

  /**
   * Choque de un cuerpo (jugador, bot o animal: cilindro de `radius` × `height`) con la carrocería de `veh`. Siempre lo
   * saca del cuerpo; si el vehículo se le echa encima a más de RUNOVER_SAFE_SPEED, lo lanza hacia el lado de la
   * trayectoria (y algo hacia arriba) para que no quede arrastrado delante, y devuelve el daño del atropello (0 si no
   * hay atropello o si el mismo vehículo ya lo golpeó hace menos de RUNOVER_COOLDOWN_MS).
   * @returns {number}
   */
  ramBody(veh, t, e, radius, height, now) {
    if (e.y > veh.y + t.height || e.y + height < veh.y + 0.1) return 0;
    if (Math.abs(e.x - veh.x) > t.length && Math.abs(e.z - veh.z) > t.length) return 0;
    // Círculo del cuerpo más metido en el cuerpo
    let best = null;
    let bestPen = 0;
    for (const c of t.bodyCircles) {
      circleCenter(veh, c, _ca);
      const d = Math.hypot(e.x - _ca.x, e.z - _ca.z);
      const pen = c.r + radius - d;
      if (pen > bestPen) {
        bestPen = pen;
        best = { x: _ca.x, z: _ca.z, r: c.r, d };
      }
    }
    if (!best) return 0;
    // Fuera del cuerpo, hacia donde estaba (o hacia el lado si quedó en el centro)
    const nx = best.d > 1e-4 ? (e.x - best.x) / best.d : Math.cos(veh.heading);
    const nz = best.d > 1e-4 ? (e.z - best.z) / best.d : -Math.sin(veh.heading);
    e.x = best.x + nx * (best.r + radius + 0.02);
    e.z = best.z + nz * (best.r + radius + 0.02);
    // Lo que el vehículo se le echa encima (no lo que corre él contra el vehículo: un vehículo parado no atropella)
    if (Math.hypot(veh.vx, veh.vz) <= RUNOVER_SAFE_SPEED) return 0;
    const vRel = Math.max(0, (veh.vx - (e.vx || 0)) * nx + (veh.vz - (e.vz || 0)) * nz);
    if (vRel <= RUNOVER_SAFE_SPEED) return 0;
    if (e._runoverBy === veh.id && now < (e._runoverUntil || 0)) return 0;
    e._runoverBy = veh.id;
    e._runoverUntil = now + RUNOVER_COOLDOWN_MS;
    // Lanzado hacia el lado de la trayectoria en que estaba (la izquierda del vehículo si iba justo en el centro),
    // al borde del círculo: así el vehículo sigue de largo y no lo arrastra pegado al parachoques
    const lx = Math.cos(veh.heading);
    const lz = -Math.sin(veh.heading);
    const side = (e.x - veh.x) * lx + (e.z - veh.z) * lz < -1e-3 ? -1 : 1;
    e.x = best.x + side * lx * (best.r + radius + 0.05);
    e.z = best.z + side * lz * (best.r + radius + 0.05);
    const lateral = Math.max(3, 0.6 * vRel);
    e.vx = side * lx * lateral + 0.3 * veh.vx;
    e.vz = side * lz * lateral + 0.3 * veh.vz;
    e.vy = Math.min(4, vRel * 0.2);
    e.onGround = false;
    return Math.round((vRel - RUNOVER_SAFE_SPEED) * RUNOVER_DAMAGE_PER_MS);
  },

  /**
   * Choques entre vehículos y con los jugadores a pie, cada tick. A pie: se aparta al jugador de la carrocería y,
   * con más de 4 m/s de diferencia, el atropello duele (la baja es del conductor; un aliado del modo Equipos no se
   * hace daño) y lo empuja con el vehículo. Entre vehículos: se separan según su masa, pierden la velocidad con que
   * se acercaban y los dos se dañan (la baja, del conductor del otro).
   */
  vehicleCollisions(now = Date.now()) {
    if (!this.vehicles || this.vehicles.size === 0) return;
    const list = [];
    for (const v of this.vehicles.values()) if (!v.destroyedAt) list.push(v);

    for (const veh of list) {
      const t = VEHICLE_TYPES[veh.type];
      const driver = veh.occupants[0] ? this.players.get(veh.occupants[0]) || null : null;
      for (const p of this.players.values()) {
        if (!p.alive || p.spectating || (p.state !== PLAYER_STATE.GROUND && p.state !== PLAYER_STATE.SWIMMING)) continue;
        const dmg = this.ramBody(veh, t, p, PLAYER_RADIUS, PLAYER_HEIGHT, now);
        if (dmg <= 0) continue;
        if (this.teamMatch && driver && isAlly(driver, p)) continue;
        this.damagePlayer(p, dmg, driver && driver.id !== p.id ? driver : null, 'runover', false, null, veh);
      }
      // Animales: el mismo choque; la baja es del conductor
      if (this.wildlife) {
        for (const a of this.wildlife.values()) {
          if (!a.alive) continue;
          const dmg = this.ramBody(veh, t, a, a.radius, a.height, now);
          if (dmg > 0) this.damageWildlife(a, dmg, driver, { x: a.x, y: a.y + a.height * 0.5, z: a.z });
        }
      }
    }

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const ta = VEHICLE_TYPES[a.type];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const tb = VEHICLE_TYPES[b.type];
        if (Math.hypot(a.x - b.x, a.z - b.z) > (ta.length + tb.length) / 2 + 0.5) continue;
        if (Math.abs(a.y - b.y) > Math.max(ta.height, tb.height)) continue;
        // El par de círculos más metido
        let pen = 0;
        let nx = 0;
        let nz = 0;
        for (const ca of ta.bodyCircles) {
          circleCenter(a, ca, _ca);
          for (const cb of tb.bodyCircles) {
            circleCenter(b, cb, _cb);
            const d = Math.hypot(_cb.x - _ca.x, _cb.z - _ca.z);
            const p = ca.r + cb.r - d;
            if (p > pen) {
              pen = p;
              nx = d > 1e-4 ? (_cb.x - _ca.x) / d : Math.sin(a.heading);
              nz = d > 1e-4 ? (_cb.z - _ca.z) / d : Math.cos(a.heading);
            }
          }
        }
        if (pen <= 0) continue;
        const ia = 1 / ta.mass;
        const ib = 1 / tb.mass;
        const wa = ia / (ia + ib);
        const wb = ib / (ia + ib);
        a.x -= nx * pen * wa;
        a.z -= nz * pen * wa;
        b.x += nx * pen * wb;
        b.z += nz * pen * wb;
        // Velocidad con que se acercan (a lo largo de la normal): se pierde (choque casi plástico)
        const vn = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
        if (vn >= 0) continue;
        const closing = -vn;
        const jImp = (1.1 * closing) / (ia + ib);
        a.vx -= nx * jImp * ia;
        a.vz -= nz * jImp * ia;
        b.vx += nx * jImp * ib;
        b.vz += nz * jImp * ib;
        a.speed = a.vx * Math.sin(a.heading) + a.vz * Math.cos(a.heading);
        b.speed = b.vx * Math.sin(b.heading) + b.vz * Math.cos(b.heading);
        const dmgA = crashDamage(a.type, closing);
        const dmgB = crashDamage(b.type, closing);
        const driverA = a.occupants[0] || null;
        const driverB = b.occupants[0] || null;
        if (dmgA > 0) this.damageVehicle(a, dmgA, driverB, 'crash');
        if (dmgB > 0) this.damageVehicle(b, dmgB, driverA, 'crash');
      }
    }
  },

  /**
   * Ocupante protegido por la cabina blindada: va en un asiento `cabin` y no está disparando (su último tiro fue hace
   * más de CABIN_EXPOSED_MS). El conductor no dispara, así que siempre está protegido. Las balas y la onda de los
   * explosivos se las lleva el vehículo; los de dentro mueren cuando estalla.
   */
  isShieldedOccupant(p, now = Date.now()) {
    if (p.state !== PLAYER_STATE.VEHICLE) return false;
    const veh = this.vehicleOf(p);
    const seat = veh ? VEHICLE_TYPES[veh.type].seats[p.seat] : null;
    if (!seat?.cabin) return false;
    return !(seat.canShoot && now - (p.lastShotAt || 0) < CABIN_EXPOSED_MS);
  },

  /**
   * Cada tick: los vehículos sin conductor se simulan solos y todos llevan a sus ocupantes en el asiento. Un conductor que
   * perdió la red, o que calla (isUnattended), no manda pasos: cuenta como si no estuviera (si no, el vehículo se quedaba clavado con su velocidad y
   * atropellaba a quien lo tocara).
   */
  updateVehicles(dt, now = Date.now()) {
    if (!this.vehicles) return;
    for (const veh of this.vehicles.values()) {
      if (veh.destroyedAt && now - veh.destroyedAt > VEHICLE_CARCASS_MS) {
        this.vehicles.delete(veh.id);
        continue;
      }
      const seated = veh.occupants[0] ? this.players.get(veh.occupants[0]) : null;
      const driver = seated && this.isUnattended(seated) ? null : seated;
      if (!driver && (Math.abs(veh.speed) > 0.01 || !veh.onGround || Math.hypot(veh.vx, veh.vz) > 0.01 || veh.rotor > 0)) {
        const n = Math.max(1, Math.round(dt / SIM_DT));
        for (let i = 0; i < n; i++) {
          const landing = seated && !veh.onGround && !veh.destroyedAt && VEHICLE_TYPES[veh.type].flight;
          stepVehicle(veh, landing ? AWAY_PILOT_INPUT : null, dt / n, this.map, _ev);
          this.onVehicleStepEvents(veh, _ev);
        }
        if (veh.pendingBlast && veh.onGround) this.explodeVehicle(veh, now);
      } else if (!driver && veh.onGround) {
        // Parado en el suelo: sin restos de la suspensión (si no, viajaba en cada tick del world_tick)
        veh.vy = 0;
      }
    }
    // Choques entre vehículos y con quien va a pie; después, cada ocupante a su asiento
    this.vehicleCollisions(now);
    for (const veh of this.vehicles.values()) {
      for (let s = 0; s < veh.occupants.length; s++) {
        const p = veh.occupants[s] ? this.players.get(veh.occupants[s]) : null;
        if (!p) continue;
        this.placeInSeat(p, veh, s);
      }
    }
  },

  /** Pone al ocupante en su asiento (pies por debajo de la cadera) con la velocidad del vehículo. */
  placeInSeat(p, veh, seat) {
    seatWorldPos(veh, VEHICLE_TYPES[veh.type], seat, _seat);
    p.x = _seat.x;
    p.y = _seat.y - SEATED_FEET_BELOW_SEAT;
    p.z = _seat.z;
    p.vx = veh.vx;
    p.vy = veh.vy;
    p.vz = veh.vz;
  },

  /** El vehículo que ocupa `p` (o null). */
  vehicleOf(p) {
    return p?.vehicleId && this.vehicles ? this.vehicles.get(p.vehicleId) || null : null;
  },

  /** E junto a un vehículo: sube al asiento del conductor si está libre; si no, al primer asiento libre. */
  handleVehicleEnter(socketId, vehicleId) {
    const p = this.players.get(socketId);
    const veh = this.vehicles?.get(vehicleId);
    if (!p || !veh || !p.alive || p.state !== PLAYER_STATE.GROUND || p.isSwimming) return false;
    if (veh.destroyedAt || veh.flipped) return false;
    if (distanceToBody(veh, p.x, p.z) > VEHICLE_ENTER_RANGE || Math.abs(p.y - veh.y) > 2.5) return false;
    // Orden de subida del tipo (el artillero antes que los pasajeros), si no el primero libre
    const order = VEHICLE_TYPES[veh.type].enterOrder;
    const seat = order ? order.find((s) => veh.occupants[s] === null) ?? -1 : veh.occupants.indexOf(null);
    if (seat < 0) return false;
    veh.occupants[seat] = p.id;
    p.state = PLAYER_STATE.VEHICLE;
    p.vehicleId = veh.id;
    p.seat = seat;
    // Se sube con las manos libres: se cancela lo que estuviera haciendo
    p.isSliding = false;
    p.isCrouching = false;
    p.isProne = false;
    p.isSwimming = false;
    p.reloadingUntil = 0;
    p.reloadWeapon = null;
    if (p.healingUntil > 0) this.cancelHealForPlayer?.(p);
    if (p.emote || p.emotePending) this.stopEmote?.(p); // subirse corta el baile (y el pedido)
    this.placeInSeat(p, veh, seat);
    return true;
  },

  /** E dentro: se baja. */
  handleVehicleExit(socketId) {
    const p = this.players.get(socketId);
    if (!p || p.state !== PLAYER_STATE.VEHICLE) return false;
    return this.exitVehicle(p, { forced: false });
  },

  /**
   * Baja a `p` del vehículo por el lado libre (o por arriba). forced: al morir o desconectarse (sin daño).
   * @param {any} p
   * @param {{ forced: boolean }} opts
   */
  exitVehicle(p, { forced }) {
    const veh = this.vehicleOf(p);
    const seat = p.seat;
    p.state = PLAYER_STATE.GROUND;
    p.vehicleId = null;
    p.seat = -1;
    if (!veh) return true;
    if (veh.occupants[seat] === p.id) veh.occupants[seat] = null;
    findExitPosition(this.map, veh, VEHICLE_TYPES[veh.type], seat, _exit);
    p.x = _exit.x;
    p.y = _exit.y;
    p.z = _exit.z;
    const speed = Math.hypot(veh.vx, veh.vz);
    p.vx = veh.vx * 0.5;
    p.vz = veh.vz * 0.5;
    p.vy = 0;
    p.onGround = false;
    // Desde un helicóptero en el aire: caída libre, con la opción de abrir el paracaídas (y sin daño por la velocidad)
    const clearance = p.y - this.map.getGroundHeightAt(p.x, p.z, p.y + 0.5);
    if (VEHICLE_TYPES[veh.type].flight && clearance > BAIL_OUT_HEIGHT && p.alive) {
      p.state = PLAYER_STATE.SKYDIVING;
      p.currentGroundClearance = clearance;
      p.jumpStartAltitude = clearance;
      p.vy = veh.vy;
      return true;
    }
    if (!forced && speed > SAFE_EXIT_SPEED && p.alive) {
      this.damagePlayer(p, Math.round((speed - SAFE_EXIT_SPEED) * EXIT_DAMAGE_PER_MS), null, 'fall');
    }
    return true;
  },

  /** B dentro: pasa al siguiente asiento libre (en orden, dando la vuelta). */
  handleVehicleSeat(socketId) {
    const p = this.players.get(socketId);
    const veh = this.vehicleOf(p);
    if (!veh || !p.alive) return false;
    const n = veh.occupants.length;
    // En el orden de subida del tipo (Humvee con torreta: del volante a la torreta), si no en el de los asientos
    const order = VEHICLE_TYPES[veh.type].enterOrder || veh.occupants.map((_, i) => i);
    const at = order.indexOf(p.seat);
    for (let k = 1; k < n; k++) {
      const s = order[(at + k) % n];
      if (veh.occupants[s] !== null) continue;
      veh.occupants[p.seat] = null;
      veh.occupants[s] = p.id;
      p.seat = s;
      this.placeInSeat(p, veh, s);
      return true;
    }
    return false;
  },

  /**
   * Mantener E junto a un vehículo volcado (el cliente avisa cada 0.25 s): con 1.5 s seguidos del mismo jugador se
   * endereza en su sitio.
   */
  handleVehicleFlip(socketId, vehicleId, now = Date.now()) {
    const p = this.players.get(socketId);
    const veh = this.vehicles?.get(vehicleId);
    if (!p || !veh || !p.alive || !veh.flipped || veh.destroyedAt || p.state !== PLAYER_STATE.GROUND) return false;
    // Lejos: no cuenta y, si era quien lo estaba enderezando, vuelve a empezar
    if (distanceToBody(veh, p.x, p.z) > VEHICLE_FLIP_RANGE) {
      if (veh.flipBy === p.id) veh.flipT = 0;
      return false;
    }
    if (veh.flipBy !== p.id || now - veh.flipLastAt > FLIP_MSG_SEC * 2.5 * 1000) veh.flipT = 0;
    veh.flipBy = p.id;
    veh.flipLastAt = now;
    veh.flipT += FLIP_MSG_SEC;
    const done = veh.flipT + 1e-6 >= VEHICLE_FLIP_HOLD_SEC;
    // Quién empuja (los demás ven sus manos en el vehículo y oyen el golpe)
    this.io?.emit(S2C.VEHICLE_FLIP_PUSH, { vehicleId: veh.id, playerId: p.id, done });
    if (!done) return false;
    veh.flipped = false;
    veh.flipT = 0;
    veh.roll = 0;
    veh.pitch = 0;
    veh.vx = veh.vz = veh.vy = veh.speed = 0;
    veh.y = this.map.getGroundHeightAt(veh.x, veh.z, veh.y + 2);
    return true;
  }
};

/** Valor redondeado a milímetros (lo que cabe exacto en las columnas del snapshot). */
const q3 = (v) => Math.round(v * 1000) / 1000;

/** Fila del snapshot de un vehículo (shared/snapshotCodec.js: VEHICLE_FIELDS). */
export function serializeVehicle(v, now = Date.now()) {
  return {
    id: v.id,
    type: v.type,
    x: q3(v.x),
    y: q3(v.y),
    z: q3(v.z),
    heading: q3(v.heading),
    pitch: q3(v.pitch),
    roll: q3(v.roll),
    vx: q3(v.vx),
    vy: q3(v.vy),
    vz: q3(v.vz),
    speed: q3(v.speed),
    steer: q3(v.steer),
    hp: Math.round(v.hp),
    occupants: v.occupants.some(Boolean) ? v.occupants.map((o) => o || '').join(',') : '',
    // Régimen del rotor en un byte (0..250; 255 es la marca de escape del binario): el cliente lo divide entre 250
    rotor: Math.round(Math.min(1, Math.max(0, v.rotor || 0)) * ROTOR_BYTE),
    // Primer puesto de armas (torreta): hacia dónde apunta y cuánta munición le queda a su primera arma
    tyaw: v.mounts?.length ? q3(v.mounts[0].yaw) : 0,
    tpitch: v.mounts?.length ? q3(v.mounts[0].pitch) : 0,
    tammo: v.mounts?.length ? v.mounts[0].ammo[0] : 0,
    // La segunda arma (cohetes del Little Bird) y lo que les falta de recarga a las dos: los misiles que se ven
    tammo2: v.mounts?.length ? Math.min(250, v.mounts[0].ammo[1] ?? 0) : 0,
    treload: mountReloadByte(v, 0, now),
    treload2: mountReloadByte(v, 1, now),
    flags: (v.engine ? 1 : 0) | (v.flipped ? 2 : 0) | (v.destroyedAt ? 4 : 0) | (v.onGround ? 8 : 0)
  };
}

vehiclesMethods.serializeVehicles = function serializeVehicles() {
  if (!this.vehicles || this.vehicles.size === 0) return null;
  const out = this._vehRows || (this._vehRows = []);
  out.length = 0;
  const now = Date.now();
  for (const v of this.vehicles.values()) out.push(serializeVehicle(v, now));
  return out;
};
