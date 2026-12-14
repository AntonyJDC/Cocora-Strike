// server/room/explosives.js
// Explosivos y armas de proyectil (autoritativo en el servidor):
//   - Lanzables (granadas, bombas, molotov): salen con la dirección de la mira, caen con gravedad, rebotan y detonan por
//     espoleta (o al impactar, el molotov). La Claymore se planta y el C4 se pega y se detona con el detonador
//     (tarea 17: server/room/placedExplosives.js).
//     Los que rebotan usan la física de shared/grenade.js (barrido sobre Rapier, sin patinar ladera abajo) y los de
//     mecha se pueden cocinar: el cliente manda cuánto tiempo los tuvo sin seguro (cookMs).
//   - Proyectiles de armas pesadas: el cohete vuela casi recto y explota al impactar; mortero y tatuco hacen una
//     parábola alta hacia el punto que se apunta.
//   - Efectos: onda expansiva con daño decreciente y línea de visión (frag), aturdimiento (stun), nube que tapa la
//     visión de los bots (smoke) y fuego en el suelo que quema por segundo (fire).
// Los clientes reciben los proyectiles en vuelo en cada world_tick y los efectos como eventos (EXPLOSION,
// AREA_EFFECT, STUNNED). Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  BLAST_ENV_CONFIG,
  EXPLOSIVES,
  EXPLOSIVE_GRAVITY,
  THROWABLE_WEAPON_ID,
  HEAVY_WEAPON_IDS,
  FIREARM_SLOTS,
  PLAYER_STATE,
  ARMING_CONFIG,
  raycastVoxels,
  hasLineOfSight
} from '../../shared/mapData.js';
import { DRONE_TYPES } from '../../shared/drones.js';
import { S2C, quantize } from '../../shared/protocol.js';
import { WEAPONS } from '../../shared/config.js';
import { WEAPON_VARIANTS } from '../../shared/weaponVariants.js';
import { GRENADE_CONFIG, canCookExplosive, fuseLeftAfterCook, stepGrenade } from '../../shared/grenade.js';
import { solveLobVelocity } from '../../shared/ballistics.js';
import { ROCKET_FLIGHT, JAVELIN_LAUNCH, lobElevationDeg, stepFlight } from '../../shared/heavyFlight.js';
import { ATTACHABLE_SIGHT_IDS } from '../../shared/sights.js';
import { VEHICLE_TYPES } from '../../shared/vehicles.js';
import { rayHitsVehicle } from './vehicles.js';
import { claymoreDamageFactor } from '../../shared/placedExplosives.js';
import { bodyXZ } from '../../shared/revive.js';

const _body = { x: 0, z: 0 };

/** Impacto directo de un misil fijado contra un dron: daño × esto (el Atlas cae de uno, el Halcón de dos). */
const JAVELIN_DRONE_MULT = 3;
const MAX_PROJECTILE_LIFE_MS = 20_000;
const REST_SPEED = 1.1; // m/s: por debajo, un lanzable que rebota queda quieto en el suelo
/** Una onda a menos de esto (m) de la carrocería es un impacto directo: todo su daño contra el vehículo. */
const DIRECT_HIT_M = 1.2;
const OWNER_GRACE_MS = 250; // un cohete no choca con quien lo dispara al salir
const THROWABLE_TYPES = WEAPON_VARIANTS[THROWABLE_WEAPON_ID].map((v) => v.id);
/** Lanzable con el que se empieza la partida libre. */
export const PRACTICE_THROWABLE = 'v2:granada-fragmentacion';
/** Práctica: munición común y propia (lanzacohetes, morteros) con la que se empieza y que se rellena al recargar. */
export const PRACTICE_RESERVE_AMMO = 999;
export const PRACTICE_OWN_RESERVE = 99;

const _dir = { x: 0, y: 0, z: 0 };
const _move = { x: 0, y: 0, z: 0 };

// El tiro parabólico vive en shared/ballistics.js (el cliente dibuja la misma curva); se reexporta por compatibilidad
export { solveLobVelocity };

/** Espoleta con seguro (ARMING_CONFIG): se arma a armM m del punto de salida. */
function armFuze(pr) {
  const a = pr && ARMING_CONFIG[pr.type];
  if (a) Object.assign(pr, { armM: a.armM, armX: pr.x, armY: pr.y, armZ: pr.z });
  return pr;
}

/** ¿La espoleta ya se armó? (sin seguro, siempre) */
function fuzeArmed(pr) {
  return !pr.armM || Math.hypot(pr.x - pr.armX, pr.y - pr.armY, pr.z - pr.armZ) >= pr.armM;
}

/** Distancia de un punto a la hoja de una puerta (rectángulo vertical de ancho width y alto height). */
function distanceToDoor(door, x, y, z) {
  const half = (door.width || 1.6) / 2;
  const along = door.axis === 'z' ? x - door.x : z - door.z; // la hoja se extiende en x (axis z) o en z (axis x)
  const across = door.axis === 'z' ? z - door.z : x - door.x;
  const da = Math.max(0, Math.abs(along) - half);
  const dy = Math.max(0, door.y - y, y - (door.y + (door.height || 2.3)));
  return Math.hypot(da, across, dy);
}

export const explosivesMethods = {
  resetExplosives() {
    this.projectiles = new Map();
    this.areaEffects = [];
    this.nextProjectileId = 1;
    this.nextAreaId = 1;
    // Posiciones del tick anterior para el sensor de la Claymore (placedExplosives.js)
    this._sensorPrev = null;
    this._sensorPrevVeh = null;
  },

  spawnProjectile(type, owner, x, y, z, vx, vy, vz, now, gravity = EXPLOSIVE_GRAVITY) {
    if (!this.projectiles) this.resetExplosives();
    const cfg = EXPLOSIVES[type];
    const id = this.nextProjectileId++;
    const pr = {
      id,
      type,
      kind: cfg.kind,
      owner: owner ? owner.id : null,
      x, y, z, vx, vy, vz,
      gravity,
      born: now,
      fuseAt: cfg.fuseMs ? now + cfg.fuseMs : Infinity,
      impact: Boolean(cfg.impact),
      bounce: Boolean(cfg.bounce),
      resting: false,
      mine: false,
      armedAt: Infinity
    };
    this.projectiles.set(id, pr);
    return pr;
  },

  /**
   * Lanza el explosivo que el jugador tiene seleccionado en la ranura de lanzables.
   * @param {object} p participante
   * @param {{x:number,y:number,z:number}} origin ojos / boca
   * @param {{x:number,y:number,z:number}} dir dirección de la mira (normalizada)
   * @param {number} now
   * @param {{x:number,y:number,z:number}|null} [target] punto objetivo (bots): tiro parabólico exacto
   * @param {number} [cookMs] tiempo que se tuvo sin seguro antes de lanzar (solo los cocinables; se acota a la mecha)
   */
  throwExplosive(p, origin, dir, now, target = null, cookMs = 0) {
    const type = p.weaponSkins?.[THROWABLE_WEAPON_ID];
    const cfg = EXPLOSIVES[type];
    const count = p.throwables?.[type] || 0;
    if (!cfg || count <= 0) return false;
    // Claymore: se planta delante (no se lanza); en el aire, nadando o en un vehículo no se puede
    if (cfg.place === 'claymore') {
      const aim = target ? { x: target.x - p.x, y: 0, z: target.z - p.z } : dir;
      if (!this.plantClaymore(p, aim, now, type)) return false;
      p.throwables = { ...p.throwables, [type]: count - 1 };
      this.afterThrowableUsed(p, type, cfg);
      this.io.emit(S2C.PLAYER_THREW, { playerId: p.id, type, placed: true });
      return true;
    }
    p.throwables = { ...p.throwables, [type]: count - 1 };

    let v;
    if (target) {
      v = solveLobVelocity(origin, target, 32);
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed > cfg.throwSpeed * 1.25) {
        const k = (cfg.throwSpeed * 1.25) / speed;
        v = { x: v.x * k, y: v.y * k, z: v.z * k };
      }
    } else {
      // Un poco de elevación sobre la mira: el arco natural de un lanzamiento
      const len = Math.hypot(dir.x, dir.y + 0.16, dir.z) || 1;
      v = { x: (dir.x / len) * cfg.throwSpeed, y: ((dir.y + 0.16) / len) * cfg.throwSpeed, z: (dir.z / len) * cfg.throwSpeed };
    }
    // C4: pegado donde se pone o lanzado suave (se pega donde choca); los bots no tienen detonador (estalla solo)
    if (cfg.place === 'c4') {
      const pr = this.placeOrThrowCharge(p, origin, dir, now, type, target, { x: v.x + (p.vx || 0) * 0.5, y: v.y, z: v.z + (p.vz || 0) * 0.5 });
      // Los bots pulsan su detonador solos al rato (placedExplosives.updatePlaced → detonateChargesOf)
      if (p.isBot) pr.botDetonateAt = now + (cfg.botFuseMs || 2500);
      this.afterThrowableUsed(p, type, cfg);
      this.io.emit(S2C.PLAYER_THREW, { playerId: p.id, type, placed: Boolean(pr.stuck) });
      return true;
    }
    const sx = origin.x + dir.x * 0.45;
    const sy = origin.y + dir.y * 0.45 - 0.1;
    const sz = origin.z + dir.z * 0.45;
    const pr = this.spawnProjectile(type, p, sx, sy, sz, v.x + (p.vx || 0) * 0.5, v.y, v.z + (p.vz || 0) * 0.5, now);
    if (canCookExplosive(cfg)) {
      const fuseLeft = fuseLeftAfterCook(cfg.fuseMs, cookMs);
      pr.fuseAt = now + fuseLeft;
      if (fuseLeft <= 0) this.detonate(pr, now); // cocinada de más: explota en la mano
    }

    this.afterThrowableUsed(p, type, cfg);
    // Los demás ven el gesto (antes no les llegaba nada: el lanzamiento no es un disparo)
    this.io.emit(S2C.PLAYER_THREW, { playerId: p.id, type, placed: false });
    return true;
  },

  /**
   * Tras gastar uno: en la práctica vuelve a la mochila; si se acabó pasa al siguiente (el C4 con cargas puestas se
   * queda: el detonador va en su lugar).
   */
  afterThrowableUsed(p, type, cfg) {
    // En la práctica los explosivos no se acaban: el que se lanza vuelve a la mochila
    if (this.practice && !p.isBot) p.throwables = { ...p.throwables, [type]: cfg.maxCarry };
    // (las que aún vuelan cuentan: al pegarse se detonan con esta misma ranura)
    if (p.throwables[type] <= 0 && !(cfg.remote && this.remoteChargesOf(p.id, type) > 0)) this.selectNextThrowable(p);
  },

  /**
   * Partida libre (para probar): todas las armas desbloqueadas con el cargador lleno, munición de sobra, todos los
   * explosivos y algo de curación. Se elige con 1 (machete), 2 y 3 (una y dos manos: repetir para cambiar) y 4 (bombas).
   */
  givePracticeArsenal(p) {
    // Todo el arsenal a la vez: sin la regla de un arma por grupo (shared/weaponGroups.js)
    p.fullArsenal = true;
    for (const [id, spec] of Object.entries(WEAPONS)) {
      const slot = p.weapons?.[id];
      if (!slot || id === 'fists' || id === THROWABLE_WEAPON_ID) continue;
      slot.unlocked = true;
      slot.mag = spec.magSize || 0;
      if (spec.ownReserve) slot.reserve = PRACTICE_OWN_RESERVE;
    }
    p.reserveAmmo = PRACTICE_RESERVE_AMMO;
    // Todas las miras (el cliente también las activa al empezar la práctica)
    p.attachments = {};
    for (const id of ATTACHABLE_SIGHT_IDS) p.attachments[id] = true;
    p.attachments.suppressor = true;
    p.medkits = Math.max(p.medkits || 0, 5);
    p.bandages = Math.max(p.bandages || 0, 5);
    // Todos los explosivos; el de fragmentación queda en la mano
    for (const t of THROWABLE_TYPES) if (t !== PRACTICE_THROWABLE) this.givePracticeThrowables(p, t);
    this.givePracticeThrowables(p, PRACTICE_THROWABLE);
  },

  /** Partida libre: se empieza con granadas de fragmentación (para probarlas, y el cocinado, sin buscar botín). */
  givePracticeThrowables(p, type = PRACTICE_THROWABLE) {
    const cfg = EXPLOSIVES[type];
    if (!cfg || !p.weapons?.[THROWABLE_WEAPON_ID]) return;
    p.throwables = { ...p.throwables, [type]: cfg.maxCarry };
    p.weapons[THROWABLE_WEAPON_ID].unlocked = true;
    p.weaponSkins = { ...p.weaponSkins, [THROWABLE_WEAPON_ID]: type };
  },

  /** Si se acabó el tipo en mano, pasa al siguiente que quede; si no queda ninguno, guarda la ranura. */
  selectNextThrowable(p) {
    const next = THROWABLE_TYPES.find((t) => (p.throwables?.[t] || 0) > 0);
    if (next) {
      p.weaponSkins = { ...p.weaponSkins, [THROWABLE_WEAPON_ID]: next };
      return;
    }
    if (p.weapons[THROWABLE_WEAPON_ID]) p.weapons[THROWABLE_WEAPON_ID].unlocked = false;
    if (p.equipped === THROWABLE_WEAPON_ID) {
      const best = [...FIREARM_SLOTS, ...HEAVY_WEAPON_IDS].reverse().find((w) => p.weapons[w]?.unlocked);
      p.equipped = best || 'fists';
    }
  },

  /** El jugador elige otro tipo de lanzable (tecla 4 repetida). */
  handleSelectThrowable(socketId, type) {
    const p = this.players.get(socketId);
    if (!p || !p.alive) return;
    if (!THROWABLE_TYPES.includes(type)) return;
    const detonator = EXPLOSIVES[type]?.remote && this.remoteChargesOf(p.id, type) > 0;
    if ((p.throwables?.[type] || 0) <= 0 && !detonator) return;
    p.weaponSkins = { ...p.weaponSkins, [THROWABLE_WEAPON_ID]: type };
  },

  /** Dispara el proyectil de un arma pesada (cohete, mortero, tatuco). */
  launchHeavyProjectile(p, origin, dir, wSpec, now, target = null) {
    const type = wSpec.projectile;
    const cfg = EXPLOSIVES[type];
    if (!cfg) return;
    // Los morteros emplazados lanzan desde la boca del tubo (el origen que manda el cliente, ya validado): así la
    // granada sigue exactamente la parábola que el artillero ve dibujada
    const lead = wSpec.deploy ? 0 : 0.9;
    const sx = origin.x + dir.x * lead;
    const sy = origin.y + dir.y * lead;
    const sz = origin.z + dir.z * lead;
    if (cfg.guided) {
      // Javelin: al blanco fijado (o, para los bots, a lo que apuntan); sale hacia arriba y lo guía steerGuided
      let aim = target;
      if (!aim) {
        const hit = raycastVoxels(this.map, origin, dir, wSpec.range);
        aim = hit.hit ? hit.point : { x: origin.x + dir.x * wSpec.range, y: origin.y + dir.y * wSpec.range, z: origin.z + dir.z * wSpec.range };
      }
      // Lanzamiento suave (shared/heavyFlight.js): sale despacio por delante del tubo, algo hacia arriba, y cae sin motor
      // hasta que enciende el de vuelo (steerGuided)
      const J = JAVELIN_LAUNCH;
      const h = Math.hypot(dir.x, dir.z) || 1;
      const el = Math.asin(Math.max(-1, Math.min(1, dir.y))) + J.ejectPitch;
      const ch = Math.cos(el) * J.ejectSpeed;
      const pr = this.spawnProjectile(type, p, sx, sy, sz, (dir.x / h) * ch, Math.sin(el) * J.ejectSpeed, (dir.z / h) * ch, now, J.ejectGravity);
      const horiz = Math.hypot(aim.x - sx, aim.z - sz);
      Object.assign(pr, {
        guided: true,
        guideStage: 'eject',
        tx: aim.x,
        ty: aim.y,
        tz: aim.z,
        lockId: target?.lockId ?? null,
        startX: sx,
        startZ: sz,
        // Cumbre: apexHeight sobre el más alto de los dos, menos en tiros cortos (que no salga del cuadro)
        apexY: Math.max(sy, aim.y) + Math.min(cfg.apexHeight || 40, 10 + horiz * 0.45)
      });
      armFuze(pr);
      return;
    }
    if (cfg.lob) {
      let aim = target;
      if (!aim) {
        const hit = raycastVoxels(this.map, origin, dir, wSpec.range);
        aim = hit.hit ? hit.point : { x: origin.x + dir.x * wSpec.range, y: origin.y + dir.y * wSpec.range, z: origin.z + dir.z * wSpec.range };
      }
      const spread = cfg.inaccuracy || 0;
      const dist = Math.hypot(aim.x - sx, aim.z - sz);
      const tgt = {
        x: aim.x + (Math.random() - 0.5) * 2 * spread * dist,
        y: aim.y,
        z: aim.z + (Math.random() - 0.5) * 2 * spread * dist
      };
      // Tiro de ángulo alto: más vertical cuanto más cerca (la tabla de tiro de shared/heavyFlight.js)
      const v = solveLobVelocity({ x: sx, y: sy, z: sz }, tgt, lobElevationDeg(type, dist, wSpec) ?? cfg.launchAngleDeg);
      armFuze(this.spawnProjectile(type, p, sx, sy, sz, v.x, v.y, v.z, now));
    } else {
      // Cohete: sale con la carga de lanzamiento y a unos metros enciende el motor (shared/heavyFlight.js)
      const motor = ROCKET_FLIGHT[type] || null;
      const s = motor ? motor.ejectSpeed : cfg.speed || 50;
      const pr = this.spawnProjectile(type, p, sx, sy, sz, dir.x * s, dir.y * s, dir.z * s, now, cfg.gravity ?? EXPLOSIVE_GRAVITY);
      if (motor) Object.assign(pr, { motor, dx: dir.x, dy: dir.y, dz: dir.z });
      armFuze(pr);
    }
  },

  updateExplosives(dt, now) {
    if (!this.projectiles) this.resetExplosives();
    let claymores = false;
    for (const pr of [...this.projectiles.values()]) {
      if (!this.projectiles.has(pr.id)) continue; // ya detonó por otra explosión
      if (pr.placed) {
        // Claymore plantada y C4 pegado (placedExplosives.js): no caducan; estallan por su sensor, el detonador o en cadena
        if (pr.mine) claymores = true;
        this.updatePlaced(pr, now);
        if (this.projectiles.has(pr.id) && now >= pr.fuseAt) this.detonate(pr, now);
        continue;
      }
      if (now - pr.born > MAX_PROJECTILE_LIFE_MS) {
        this.projectiles.delete(pr.id);
        continue;
      }
      if (pr.guided) this.steerGuided(pr, dt);
      // Misil fijado a un dron: explota al alcanzarlo (impacto directo: daño extra, ver JAVELIN_DRONE_MULT)
      const drone = pr.lockId ? this.drones?.get(pr.lockId) : null;
      if (drone && Math.hypot(drone.x - pr.x, drone.y - pr.y, drone.z - pr.z) <= DRONE_TYPES[drone.type].radius + 1.5) {
        // Antes de armarse la espoleta (ARMING_CONFIG) es un tiro fallido: golpe seco, sin daño (impactDetonate)
        if (!fuzeArmed(pr)) {
          this.impactDetonate(pr, now);
          continue;
        }
        const cfgD = EXPLOSIVES[pr.type];
        this.damageDrone(drone, (cfgD?.damage || 100) * JAVELIN_DRONE_MULT, pr.owner);
        pr.x = drone.x;
        pr.y = drone.y;
        pr.z = drone.z;
        this.detonate(pr, now);
        continue;
      }
      if (pr.sticky) this.stepStickyCharge(pr, dt, now);
      else if (!pr.resting) this.stepProjectile(pr, dt, now);
      if (this.projectiles.has(pr.id) && now >= pr.fuseAt) this.detonate(pr, now);
    }
    // El sensor de la Claymore barre el cuerpo desde la posición del tick anterior
    if (claymores) this.rememberSensorPositions();
    else if (this._sensorPrev || this._sensorPrevVeh) this._sensorPrev = this._sensorPrevVeh = null;
    this.updateAreaEffects(dt, now);
  },

  /**
   * Guiado del Javelin (ataque desde arriba): sube hacia un punto alto a un tercio del camino y, al llegar, cae en
   * picada sobre el blanco; si fijó a un jugador, sigue su posición. Gira la velocidad hacia la dirección deseada
   * (no se teletransporta) y acelera hasta su velocidad de crucero.
   */
  steerGuided(pr, dt) {
    const cfg = EXPLOSIVES[pr.type];
    if (pr.guideStage === 'eject') {
      // Sin motor: cae; al encender, sin gravedad y guiado
      if ((pr.flightT || 0) < JAVELIN_LAUNCH.ejectS - 1e-9) return;
      pr.guideStage = 'climb';
      pr.gravity = 0;
    }
    if (pr.lockId) {
      const t = this.players.get(pr.lockId);
      const v = t ? null : this.vehicles?.get(pr.lockId);
      const drone = t || v ? null : this.drones?.get(pr.lockId);
      if (drone) {
        // Dron: lo persigue directo (sin la subida del ataque desde arriba) hacia donde va a estar
        pr.guideStage = 'dive';
        const lead = Math.hypot(drone.x - pr.x, drone.y - pr.y, drone.z - pr.z) / (cfg?.speed || 44);
        pr.tx = drone.x + (drone.vx || 0) * lead;
        pr.ty = drone.y + (drone.vy || 0) * lead;
        pr.tz = drone.z + (drone.vz || 0) * lead;
      } else if (t && t.alive) {
        pr.tx = t.x;
        pr.ty = t.y + 0.9;
        pr.tz = t.z;
      } else if (v && !v.destroyedAt) {
        // En la picada, hacia donde va a estar (a un coche en marcha lo alcanzaba por detrás)
        const lead = pr.guideStage === 'dive' ? Math.min(1.2, Math.hypot(v.x - pr.x, v.y - pr.y, v.z - pr.z) / (cfg?.speed || 44)) : 0;
        pr.tx = v.x + (v.vx || 0) * lead;
        pr.ty = v.y + 1.2 + (v.vy || 0) * lead;
        pr.tz = v.z + (v.vz || 0) * lead;
      }
    }
    const totalH = Math.hypot(pr.tx - pr.startX, pr.tz - pr.startZ) || 1;
    const doneH = Math.hypot(pr.x - pr.startX, pr.z - pr.startZ);
    if (pr.guideStage === 'climb' && (pr.y >= pr.apexY - 2 || doneH >= totalH * 0.45)) pr.guideStage = 'dive';
    let ax;
    let ay;
    let az;
    if (pr.guideStage === 'climb') {
      // Cumbre: a un 35 % del camino, a apexY
      ax = pr.startX + (pr.tx - pr.startX) * 0.35 - pr.x;
      ay = pr.apexY - pr.y;
      az = pr.startZ + (pr.tz - pr.startZ) * 0.35 - pr.z;
    } else {
      ax = pr.tx - pr.x;
      ay = pr.ty - pr.y;
      az = pr.tz - pr.z;
    }
    const al = Math.hypot(ax, ay, az) || 1;
    const speed = Math.hypot(pr.vx, pr.vy, pr.vz) || 1;
    const turn = Math.min(1, (pr.guideStage === 'climb' ? 2.2 : 4.5) * dt);
    let nx = pr.vx / speed + (ax / al - pr.vx / speed) * turn;
    let ny = pr.vy / speed + (ay / al - pr.vy / speed) * turn;
    let nz = pr.vz / speed + (az / al - pr.vz / speed) * turn;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const target = cfg?.speed || 44;
    const newSpeed = Math.min(target, speed + target * 0.9 * dt);
    pr.vx = nx * newSpeed;
    pr.vy = ny * newSpeed;
    pr.vz = nz * newSpeed;
  },

  stepProjectile(pr, dt, now) {
    // Lanzables que rebotan: física compartida a paso fijo (rebotes, rozamiento y reposo sobre Rapier)
    if (pr.bounce && !pr.impact) {
      pr.simAcc = (pr.simAcc || 0) + dt;
      const step = GRENADE_CONFIG.stepDt;
      while (pr.simAcc >= step && !pr.resting) {
        stepGrenade(this.map, pr);
        pr.simAcc -= step;
      }
      if (pr.y < -40) this.projectiles.delete(pr.id);
      return;
    }
    // Parábola exacta (no Euler) o la curva del motor del cohete: el punto de impacto no depende del paso y coincide con
    // la curva que dibuja el cliente (shared/heavyFlight.js)
    stepFlight(pr, dt, _move);
    const mx = _move.x;
    const my = _move.y;
    const mz = _move.z;
    const len = Math.hypot(mx, my, mz);
    if (len < 1e-5) return;
    _dir.x = mx / len;
    _dir.y = my / len;
    _dir.z = mz / len;
    const from = { x: pr.x, y: pr.y, z: pr.z };

    // Impacto directo contra un jugador o un vehículo (cohetes, morteros, molotov)
    if (pr.impact) {
      if (this.vehicles) {
        for (const veh of this.vehicles.values()) {
          if (veh.destroyedAt) continue;
          if (veh.id === this.players.get(pr.owner)?.vehicleId && now - pr.born < OWNER_GRACE_MS) continue;
          const vh = rayHitsVehicle(veh, from, _dir, len);
          if (vh) {
            pr.x = vh.point.x - _dir.x * 0.05;
            pr.y = vh.point.y - _dir.y * 0.05;
            pr.z = vh.point.z - _dir.z * 0.05;
            this.impactDetonate(pr, now);
            return;
          }
        }
      }
      for (const t of this.players.values()) {
        if (!t.alive || t.spectating || t.state === PLAYER_STATE.PLANE) continue;
        if (this.isShieldedOccupant?.(t)) continue;
        if (t.id === pr.owner && now - pr.born < OWNER_GRACE_MS) continue;
        const hit = this.intersectRayPlayer(from, _dir, t, len);
        if (hit) {
          pr.x = hit.point.x;
          pr.y = hit.point.y;
          pr.z = hit.point.z;
          this.impactDetonate(pr, now);
          return;
        }
      }
    }

    const hit = raycastVoxels(this.map, from, _dir, len);
    let onGround;
    let floor;
    if (!hit.hit || hit.dist > len) {
      // Sin construcciones en el camino: el terreno (o un piso) también detiene el proyectil
      const nx = pr.x + mx;
      const ny = pr.y + my;
      const nz = pr.z + mz;
      const ground = this.map.getFloorBelowY(nx, Math.max(pr.y, ny) + 0.3, nz);
      if (ny > ground) {
        pr.x = nx;
        pr.y = ny;
        pr.z = nz;
        if (pr.y < -40) this.projectiles.delete(pr.id);
        return;
      }
      pr.x = nx;
      pr.y = ground + 0.02;
      pr.z = nz;
      floor = ground;
      onGround = true;
    } else {
      pr.x = hit.point.x - _dir.x * 0.05;
      pr.y = hit.point.y - _dir.y * 0.05;
      pr.z = hit.point.z - _dir.z * 0.05;
      floor = this.map.getFloorBelowY(pr.x, pr.y + 0.3, pr.z);
      onGround = Math.abs(floor - hit.point.y) < 0.4 || _dir.y < -0.6;
    }
    if (pr.impact) {
      this.impactDetonate(pr, now);
      return;
    }
    if (pr.kind === 'mine' || !pr.bounce) {
      // Mina y carga satchel: se quedan donde caen
      pr.resting = true;
      pr.y = (onGround ? floor : pr.y) + 0.04;
      pr.vx = pr.vy = pr.vz = 0;
      if (pr.kind === 'mine') {
        const cfg = EXPLOSIVES[pr.type];
        Object.assign(pr, { mine: true, placed: true, yaw: Math.atan2(_dir.x, _dir.z), nx: 0, ny: 1, nz: 0, armedAt: now + (cfg.armMs || 1500), fuseAt: Infinity });
        pr.sensorLen = this.claymoreSensorLength(pr, cfg);
      }
      return;
    }
    if (onGround) {
      pr.vy = Math.abs(pr.vy) * 0.22;
      pr.vx *= 0.32; // la tierra y el pasto frenan mucho: no rueda ladera abajo
      pr.vz *= 0.32;
      if (Math.hypot(pr.vx, pr.vy, pr.vz) < REST_SPEED) {
        pr.resting = true;
        pr.y = floor + 0.05;
        pr.vx = pr.vy = pr.vz = 0;
      }
    } else {
      // Pared: rebota hacia atrás perdiendo energía
      pr.vx = -pr.vx * 0.35;
      pr.vz = -pr.vz * 0.35;
    }
  },

  /**
   * Choque de un proyectil de impacto: estalla si su espoleta ya está armada; las de las armas pesadas (ARMING_CONFIG) se
   * arman a unos metros de la boca y, si chocan antes, son fallidas: se quitan sin estallar ni dañar y los clientes ven
   * un golpe seco (EXPLOSION con kind 'dud').
   */
  impactDetonate(pr, now) {
    if (!fuzeArmed(pr)) {
      this.projectiles.delete(pr.id);
      this.io.emit(S2C.EXPLOSION, { id: pr.id, type: pr.type, kind: 'dud', x: quantize(pr.x, 2), y: quantize(pr.y, 2), z: quantize(pr.z, 2), r: 0 });
      return;
    }
    this.detonate(pr, now);
  },

  detonate(pr, now) {
    if (!this.projectiles.delete(pr.id)) return;
    const cfg = EXPLOSIVES[pr.type];
    const owner = pr.owner ? this.players.get(pr.owner) || null : null;
    const x = pr.x;
    const y = pr.y;
    const z = pr.z;
    this.io.emit(S2C.EXPLOSION, {
      id: pr.id,
      type: pr.type,
      kind: cfg.kind,
      x: quantize(x, 2),
      y: quantize(y, 2),
      z: quantize(z, 2),
      r: cfg.radius,
      // Claymore: hacia dónde va la onda (el cliente orienta el estallido)
      ...(pr.mine ? { yaw: quantize(pr.yaw || 0, 3) } : {})
    });
    if (pr.remote) this.afterChargeGone(pr.owner);
    if (cfg.kind === 'frag' || cfg.kind === 'mine') this.applyBlast(x, y, z, cfg, owner, now, pr.mine ? pr.yaw : null);
    else if (cfg.kind === 'stun') this.applyStun(x, y, z, cfg, now);
    else if (cfg.kind === 'smoke') this.addAreaEffect('smoke', x, y, z, cfg.radius, cfg.durationMs, now, null);
    else if (cfg.kind === 'fire') {
      const floor = this.map.getFloorBelowY ? this.map.getFloorBelowY(x, y + 0.3, z) : y;
      const fy = Number.isFinite(floor) && floor <= y + 0.3 && floor > y - 6 ? floor : y;
      this.addAreaEffect('fire', x, fy, z, cfg.radius, cfg.durationMs, now, owner, cfg.dps);
    }
  },

  /**
   * Onda expansiva: daño decreciente con la distancia y solo si hay línea de visión desde el centro. yaw (Claymore): el
   * daño va al cono de delante y poco alrededor (shared/placedExplosives.claymoreDamageFactor).
   */
  applyBlast(x, y, z, cfg, owner, now, yaw = null) {
    const fall = (dx, dz, d, r) => (yaw === null ? 1 - 0.8 * (d / r) : claymoreDamageFactor(cfg, yaw, dx, dz, d));
    const center = { x, y: y + 0.35, z };
    const r = cfg.radius;
    for (const t of this.players.values()) {
      if (!t.alive || t.spectating || t.state === PLAYER_STATE.PLANE) continue;
      if (this.isShieldedOccupant?.(t)) continue; // dentro de la cabina: la onda se la lleva el vehículo
      // (el cuerpo, acercado si reanima desde lejos: shared/revive.js bodyXZ, como su caja de impacto)
      bodyXZ(t, _body);
      const chest = { x: _body.x, y: t.y + 1.0, z: _body.z };
      const d = Math.hypot(chest.x - center.x, chest.y - center.y, chest.z - center.z);
      if (d > r) continue;
      const k = fall(chest.x - x, chest.z - z, d, r);
      if (k <= 0 || !hasLineOfSight(this.map, center, chest, 0.15)) continue;
      const dmg = Math.max(1, Math.round(cfg.damage * k));
      this.damagePlayer(t, dmg, owner && owner.id !== t.id ? owner : null, 'explosion', false, chest, center);
    }
    // Vehículos: a la distancia de su centro menos media eslora (la onda llega a la carrocería)
    if (this.vehicles) {
      for (const veh of [...this.vehicles.values()]) {
        if (veh.destroyedAt) continue;
        const half = VEHICLE_TYPES[veh.type].length / 2;
        const d = Math.max(0, Math.hypot(veh.x - x, veh.y + 0.8 - center.y, veh.z - z) - half);
        if (d > r) continue;
        const k = fall(veh.x - x, veh.z - z, d, r);
        // Los antitanque tienen su propio daño contra vehículos (shared/config.js vehicleDamage)
        if (k > 0 && cfg.vehicleDamage) this.damageVehicle(veh, cfg.vehicleDamage * (d < DIRECT_HIT_M ? 1 : k), owner ? owner.id : null, 'antitank');
        else if (k > 0) this.damageVehicle(veh, cfg.damage * k, owner ? owner.id : null, 'explosive');
      }
    }
    for (const a of this.wildlife.values()) {
      if (!a.alive) continue;
      const d = Math.hypot(a.x - x, a.y + 0.6 - center.y, a.z - z);
      if (d > r) continue;
      const k = fall(a.x - x, a.z - z, d, r);
      if (k > 0) this.damageWildlife(a, Math.max(1, Math.round(cfg.damage * k)), owner, { x: a.x, y: a.y + 0.6, z: a.z });
    }
    // Lo que esta onda tumba (puertas, vidrios, fragmentos de finca, puentes): cajas para dropUnsupportedCharges
    const gone = [];
    // Puertas: se mide al punto más cercano de la hoja (no a su centro) y la madera cede fácil ante la onda
    const doorReach = r * BLAST_ENV_CONFIG.doorRadiusMult;
    for (const door of this.map.doors || []) {
      if (door.destroyed) continue;
      const d = distanceToDoor(door, x, y, z);
      if (d > doorReach) continue;
      this.damageDoor(door, Math.round(cfg.damage * BLAST_ENV_CONFIG.doorDamageMult * (1 - 0.5 * (d / doorReach))));
      if (door.destroyed && door.collider) gone.push(door.collider);
    }
    for (const win of this.map.windows || []) {
      if (win.broken) continue;
      if (Math.hypot(win.x - x, win.y + win.height * 0.5 - y, win.z - z) <= r * 1.3) {
        this.shatterWindow(win);
        if (win.collider) gone.push(win.collider);
      }
    }
    // Casas destructibles, puentes y drones (server/room/drones.js, server/room/bridges.js): la onda arranca fragmentos
    // de muro, techo y tablones (la Claymore, de metralla dirigida, mucho menos a las estructuras)
    const structCfg = yaw === null ? cfg : { ...cfg, radius: cfg.radius * 0.4 };
    for (const box of this.damageHousesByBlast(x, y, z, structCfg) || []) gone.push(box);
    for (const box of this.damageBridgesByBlast?.(x, y, z, structCfg) || []) gone.push(box);
    this.blastDrones?.(x, y, z, cfg, owner, yaw);
    // Reacción en cadena: otros explosivos dentro del radio detonan también
    for (const other of [...this.projectiles.values()]) {
      if (Math.hypot(other.x - x, other.y - y, other.z - z) <= r * 0.6) other.fuseAt = Math.min(other.fuseAt, now + 120);
    }
    // C4 pegado a un muro, tablón o puerta que esta onda tumbó: cae al piso de abajo (placedExplosives.js). Solo se
    // miran las cargas junto a lo que cayó; si no cayó nada, ninguna
    if (gone.length) this.dropUnsupportedCharges?.(gone);
  },

  applyStun(x, y, z, cfg, now) {
    const center = { x, y: y + 0.35, z };
    for (const t of this.players.values()) {
      if (!t.alive || t.spectating || t.state === PLAYER_STATE.PLANE) continue;
      const eye = { x: t.x, y: t.y + 1.6, z: t.z };
      const d = Math.hypot(eye.x - center.x, eye.y - center.y, eye.z - center.z);
      if (d > cfg.radius || !hasLineOfSight(this.map, center, eye, 0.15)) continue;
      const ms = Math.round(cfg.stunMs * (1 - 0.5 * (d / cfg.radius)));
      t.stunnedUntil = now + ms;
      if (!t.isBot) this.io.to(t.id).emit(S2C.STUNNED, { ms });
    }
  },

  addAreaEffect(kind, x, y, z, r, durationMs, now, owner, dps = 0) {
    const area = { id: this.nextAreaId++, kind, x, y, z, r, until: now + durationMs, owner: owner ? owner.id : null, dps };
    this.areaEffects.push(area);
    this.io.emit(S2C.AREA_EFFECT, {
      id: area.id,
      kind,
      x: quantize(x, 2),
      y: quantize(y, 2),
      z: quantize(z, 2),
      r,
      durationMs
    });
  },

  updateAreaEffects(dt, now) {
    if (!this.areaEffects) return;
    for (let i = this.areaEffects.length - 1; i >= 0; i--) {
      const a = this.areaEffects[i];
      if (now >= a.until) {
        this.areaEffects.splice(i, 1);
        continue;
      }
      if (a.kind !== 'fire') continue;
      const owner = a.owner ? this.players.get(a.owner) || null : null;
      for (const t of this.players.values()) {
        if (!t.alive || t.spectating || t.state !== PLAYER_STATE.GROUND) continue;
        bodyXZ(t, _body);
        if (Math.hypot(_body.x - a.x, _body.z - a.z) > a.r || t.y < a.y - 1.2 || t.y > a.y + 2.2) continue;
        t.inFireAt = now;
        t.burnOwner = a.owner;
        this.burnPlayer(t, a.dps * dt, owner, now);
      }
      // La madera de las puertas también arde
      for (const door of this.map.doors || []) {
        if (door.destroyed || distanceToDoor(door, a.x, a.y + 0.5, a.z) > a.r) continue;
        door.fireAccum = (door.fireAccum || 0) + BLAST_ENV_CONFIG.fireDoorDps * dt;
        if (door.fireAccum >= 10) {
          const n = Math.floor(door.fireAccum);
          door.fireAccum -= n;
          this.damageDoor(door, n);
        }
      }
    }
    // Quien salió del fuego sigue ardiendo un rato (daño menor hasta que se apaga)
    for (const t of this.players.values()) {
      if (!t.burningUntil || now >= t.burningUntil) continue;
      if (!t.alive || t.spectating) {
        t.burningUntil = 0;
        continue;
      }
      if (t.inFireAt === now) continue; // ya quemó este tick dentro del área
      if (t.isSwimming) {
        t.burningUntil = 0; // el agua lo apaga
        continue;
      }
      const owner = t.burnOwner ? this.players.get(t.burnOwner) || null : null;
      this.burnPlayer(t, BLAST_ENV_CONFIG.burnDps * dt, owner, now, false);
    }
  },

  /**
   * Daño de fuego acumulado (entero por golpe) y aviso a los clientes de que el jugador arde (llamas encima).
   * @param {boolean} [refresh] si estar en el fuego renueva el tiempo que seguirá ardiendo
   */
  burnPlayer(t, amount, owner, now, refresh = true) {
    if (refresh) {
      const wasBurning = t.burningUntil > now;
      t.burningUntil = now + BLAST_ENV_CONFIG.burnMs;
      // Aviso con poca frecuencia: al empezar a arder y luego como mucho cada segundo
      if (!wasBurning || now - (t.burnNotifiedAt || 0) > 1000) {
        t.burnNotifiedAt = now;
        this.io.emit(S2C.PLAYER_BURNING, { playerId: t.id, ms: BLAST_ENV_CONFIG.burnMs + 300 });
      }
    }
    t.fireDamageAccum = (t.fireDamageAccum || 0) + amount;
    const n = Math.floor(t.fireDamageAccum);
    if (n >= 1) {
      t.fireDamageAccum -= n;
      this.damagePlayer(t, n, owner && owner.id !== t.id ? owner : null, 'fire', false, null);
    }
  },

  /** ¿El segmento a->b atraviesa alguna nube de humo? (tapa la visión de los bots) */
  isLineBlockedBySmoke(a, b) {
    if (!this.areaEffects || this.areaEffects.length === 0) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz || 1;
    for (const s of this.areaEffects) {
      if (s.kind !== 'smoke') continue;
      const cy = s.y + 1.2; // la nube sube un poco sobre el punto de detonación
      const t = Math.max(0, Math.min(1, ((s.x - a.x) * dx + (cy - a.y) * dy + (s.z - a.z) * dz) / len2));
      const px = a.x + dx * t - s.x;
      const py = a.y + dy * t - cy;
      const pz = a.z + dz * t - s.z;
      if (px * px + py * py + pz * pz <= s.r * s.r) return true;
    }
    return false;
  },

  /** Proyectiles en vuelo para el world_tick: [id, tipo, x, y, z] (los colocados van en serializePlaced). */
  serializeProjectiles() {
    if (!this.projectiles || this.projectiles.size === 0) return [];
    const out = [];
    for (const pr of this.projectiles.values()) {
      if (pr.placed) continue;
      out.push([pr.id, pr.type, quantize(pr.x, 2), quantize(pr.y, 2), quantize(pr.z, 2)]);
    }
    return out;
  }
};
