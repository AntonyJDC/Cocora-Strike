// server/room/combat.js
// Combate autoritativo: disparos, impactos, daño, eliminaciones y condición de victoria.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import { buildDeathCrateContents } from '../../shared/crate.js';
import {
  WEAPONS,
  raycastVoxels,
  hasLineOfSight,
  GAME_PHASE,
  PLAYER_STATE,
  WILDLIFE_STATE,
  MOVE_MODE,
  DEPLOY_CONFIG
} from '../../shared/mapData.js';
import { positionAt, resolveRewindTime, vehiclePoseAt } from './lagCompensation.js';
import { rayHitsVehicle } from './vehicles.js';
import { VEHICLE_TYPES, seatCanShoot } from '../../shared/vehicles.js';
import { rayHitsBody, hitboxPoseOf, zoneDamageMult } from '../../shared/hitbox.js';
import { isAlly, TEAM_ROUND_STATE } from '../../shared/teamMode.js';
import { S2C } from '../../shared/protocol.js';
import { isShotSuppressed } from '../../shared/suppressor.js';
import { absorbWithArmor } from '../../shared/armor.js';
import { absorbWithShield, shieldCovers, shieldCoversZone, shieldPoseOf, shieldStopsSource, shieldWearOf } from '../../shared/shield.js';
import { shotSpread } from '../../shared/spread.js';
import { createBulletPath, computeBulletPath, damageFalloffMult } from '../../shared/ballistics.js';

// Trayectoria de bala reutilizable (la sala procesa los disparos de uno en uno: sin asignar memoria por disparo)
const _bulletPath = createBulletPath();
const _segOrigin = { x: 0, y: 0, z: 0 };
const _segDir = { x: 0, y: 0, z: 0 };
const _vehPose = { type: '', x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0 };
const _body = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, pose: 'stand' };
/** El machete es un tajo, no un punto: da con esto (m) de más alrededor del cuerpo. */
const MELEE_REACH_M = 0.22;
/** Los bots apuntan sin compensar la caída de la bala: tiro recto (sin velocidad de boca). */
const _botStraightSpec = { range: 0 };

/**
 * Punto de impacto pedido con un arma emplazada: finito y a una distancia horizontal de la boca del tubo dentro del
 * alcance del arma (con un pequeño margen por redondeo). null si no vale.
 * @param {{x:number,y:number,z:number}} origin
 * @param {{x:number,y:number,z:number}|null|undefined} target
 * @param {{ range: number, minRange?: number }} wSpec
 */
export function sanitizeDeployTarget(origin, target, wSpec) {
  if (!target || !origin) return null;
  const d = Math.hypot(target.x - origin.x, target.z - origin.z);
  if (d < (wSpec.minRange || 0) * 0.9 || d > wSpec.range * 1.02) return null;
  if (Math.abs(target.y - origin.y) > wSpec.range) return null;
  return { x: target.x, y: target.y, z: target.z };
}

/** Dónde lleva el escudo un jugador (shared/shield.js): lo mismo que dibujan los clientes. */
function shieldPoseOfPlayer(p) {
  return shieldPoseOf({
    equipped: p.equipped,
    state: p.state,
    prone: Boolean(p.isProne) || p.moveMode === MOVE_MODE.DIVE,
    swimming: Boolean(p.isSwimming),
    healing: p.healingUntil > Date.now(),
    reviving: Boolean(p.reviving),
    emote: Boolean(p.emote),
    drone: Boolean(p.droneControl)
  });
}

/** Posición horizontal (x, z) del origen del daño, redondeada al cm; null si no hay (tormenta, caída...). */
function damageSourceXZ(src) {
  if (!src || !Number.isFinite(src.x) || !Number.isFinite(src.z)) return null;
  return { x: Math.round(src.x * 100) / 100, z: Math.round(src.z * 100) / 100 };
}

/**
 * Blanco fijado del Javelin (lockOn): punto finito dentro del alcance [minRange, range] que el tirador ve desde los
 * ojos. Si además apunta a un jugador vivo cerca de ese punto, el misil lo persigue (lockId). Sin blanco válido no se
 * dispara: como en CoD, el Javelin no tira sin fijar.
 */
export function sanitizeLockTarget(room, shooter, payload, wSpec) {
  const t = payload?.target;
  if (!t || ![t.x, t.y, t.z].every(Number.isFinite)) return null;
  const eye = { x: shooter.x, y: shooter.y + room.getParticipantEyeHeight(shooter), z: shooter.z };
  const dist = Math.hypot(t.x - eye.x, t.y - eye.y, t.z - eye.z);
  if (dist < (wSpec.minRange || 0) * 0.8 || dist > wSpec.range * 1.05) return null;
  // Se ve desde los ojos (el punto fijado suele estar sobre una superficie: se mira hasta medio metro antes)
  const back = Math.max(0, dist - 0.6) / dist;
  const near = { x: eye.x + (t.x - eye.x) * back, y: eye.y + (t.y - eye.y) * back, z: eye.z + (t.z - eye.z) * back };
  if (!hasLineOfSight(room.map, eye, near, 0.05)) return null;
  const out = { x: t.x, y: t.y, z: t.z, lockId: null };
  const locked = typeof payload.lockId === 'string' ? room.players.get(payload.lockId) : null;
  if (locked && locked.alive && locked.id !== shooter.id && Math.hypot(locked.x - t.x, locked.z - t.z) < 6) out.lockId = locked.id;
  // También un vehículo (el helicóptero, sobre todo): el misil lo persigue
  const veh = !locked && typeof payload.lockId === 'string' ? room.vehicles?.get(payload.lockId) : null;
  if (veh && !veh.destroyedAt && veh.id !== shooter.vehicleId && Math.hypot(veh.x - t.x, veh.y - t.y, veh.z - t.z) < 8) out.lockId = veh.id;
  // Un dron en el aire (no uno propio): el Javelin lo persigue y lo derriba (server/room/drones.js)
  const drone = !out.lockId && typeof payload.lockId === 'string' ? room.drones?.get(payload.lockId) : null;
  if (drone && drone.owner !== shooter.id && Math.hypot(drone.x - t.x, drone.y - t.y, drone.z - t.z) < 14) out.lockId = drone.id;
  return out;
}

export const combatMethods = {
  handleShoot(socketId, payload) {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    const shooter = this.players.get(socketId);
    if (!shooter || !shooter.alive) return;
    if (shooter.isSwimming) return; // nadando el arma va guardada
    if (shooter.emote || shooter.emotePending) this.stopEmote(shooter); // disparar corta el baile (y el pedido)
    if (!payload || !payload.origin || !payload.dir) return;
    if (shooter.state === PLAYER_STATE.VEHICLE) {
      // Desde un vehículo: solo pasajeros con asiento de tiro, hacia fuera por su ventana y sin armas emplazadas
      const veh = this.vehicleOf(shooter);
      const d = payload.dir;
      const len = Math.hypot(d.x || 0, d.y || 0, d.z || 0) || 1;
      if (!veh || veh.destroyedAt || WEAPONS[shooter.equipped]?.deploy) return;
      if (!seatCanShoot(VEHICLE_TYPES[veh.type], shooter.seat, veh.heading, Math.atan2(d.x || 0, d.z || 0), Math.asin(Math.max(-1, Math.min(1, (d.y || 0) / len))))) return;
    } else if (shooter.state !== PLAYER_STATE.GROUND) return;

    // Armas emplazadas (mortero, tatuco, M2): solo con el montaje hecho; los morteros, al punto elegido dentro del alcance
    let aimTarget = null;
    const wSpec = WEAPONS[shooter.equipped];
    if (wSpec?.lockOn && !shooter.isBot) {
      aimTarget = sanitizeLockTarget(this, shooter, payload, wSpec);
      if (!aimTarget) return;
    }
    if (wSpec?.deploy) {
      if (shooter.moveMode !== MOVE_MODE.DEPLOYED) return;
      if ((shooter.deployTimer || 0) < DEPLOY_CONFIG.setupSec * DEPLOY_CONFIG.serverSetupFraction) return;
      if (wSpec.deploy === 'mortar') {
        aimTarget = sanitizeDeployTarget(payload.origin, payload.target, wSpec);
        if (!aimTarget) return;
      }
    }

    if (shooter.healingUntil > 0) {
      this.cancelHealForPlayer(shooter);
    }
    if (shooter.reviving) this.cancelRevive(shooter); // disparar suelta al aliado que se revivía
    shooter.suppressorFitted = payload.sup === true;
    this.executeAuthoritativeShot(shooter, payload.origin, payload.dir, shooter.equipped, 1.0, payload.viewTime, aimTarget, payload.cookMs || 0);
  },

  // viewTime: instante (hora del servidor) en que el tirador veía a los demás; los bots no lo usan.
  // aimTarget (opcional, bots): punto al que apuntan los lanzables y morteros con tiro parabólico
  // cookMs (opcional): tiempo sin seguro de un lanzable cocinable antes de soltarlo
  // vehicleShot (opcional, server/room/vehicleWeapons.js): bala de un arma de vehículo { spec, origin, extra }: sale
  // de la boca de la torreta (ya calculada por el servidor), sin el arma ni la munición del jugador; `extra` va en el
  // SHOT_FIRED (vehículo, arma, munición)
  executeAuthoritativeShot(shooter, rawOrigin, rawDir, weaponId, damageMult = 1.0, viewTime = null, aimTarget = null, cookMs = 0, vehicleShot = null) {
    const now = Date.now();
    if (shooter.isBot && shooter.stunnedUntil > now) return; // aturdido por una granada aturdidora
    const rewindTime = shooter.isBot ? null : resolveRewindTime(viewTime, now);
    const wSpec = vehicleShot ? vehicleShot.spec : WEAPONS[weaponId];
    const wState = vehicleShot ? null : shooter.weapons[weaponId];
    if (!wSpec || (!vehicleShot && (!wState || !wState.unlocked))) return;
    if (wState) {
      // Escopeta cargando cartucho a cartucho: disparar la interrumpe si ya hay alguno dentro
      if (shooter.reloadingUntil > now && !this.interruptShellReload(shooter, weaponId, now)) return;
      if (now - shooter.lastShotAt < wSpec.fireRateMs * 0.82) return;

      if (wSpec.magSize > 0) {
        if (wState.mag <= 0) {
          this.startReloadForPlayer(shooter);
          return;
        }
        wState.mag -= 1;
      }
      shooter.lastShotAt = now;
    }

    const eyeH = this.getParticipantEyeHeight(shooter);
    const expectedOrigin = { x: shooter.x, y: shooter.y + eyeH, z: shooter.z };
    const originDist = Math.hypot(
      (rawOrigin.x ?? expectedOrigin.x) - expectedOrigin.x,
      (rawOrigin.y ?? expectedOrigin.y) - expectedOrigin.y,
      (rawOrigin.z ?? expectedOrigin.z) - expectedOrigin.z
    );

    let origin = expectedOrigin;
    if (vehicleShot) origin = vehicleShot.origin;
    else if (originDist <= 2.1 && hasLineOfSight(this.map, expectedOrigin, rawOrigin, 0.04)) {
      origin = rawOrigin;
    }

    const baseLen = Math.hypot(rawDir.x || 0, rawDir.y || 0, rawDir.z || 0) || 1;
    const baseDir = {
      x: (rawDir.x || 0) / baseLen,
      y: (rawDir.y || 0) / baseLen,
      z: (rawDir.z || 0) / baseLen
    };
    // Pegado a una pared, un cliente antiguo podía mandar la dirección desde la boca del arma (metida en la pared)
    // hacia un punto que quedaba detrás: la bala salía hacia atrás. Nunca se dispara a espaldas de quien dispara.
    if (!shooter.isBot && !vehicleShot && Number.isFinite(shooter.yaw)) {
      const fx = Math.sin(shooter.yaw);
      const fz = Math.cos(shooter.yaw);
      const horiz = Math.hypot(baseDir.x, baseDir.z);
      if (horiz > 0.2 && (baseDir.x * fx + baseDir.z * fz) / horiz < -0.2) {
        baseDir.x = fx * horiz;
        baseDir.z = fz * horiz;
      }
    }

    // Explosivos lanzables y armas de proyectil (lanzacohetes, morteros): no son disparos instantáneos
    if (wSpec.throwable) {
      this.throwExplosive(shooter, origin, baseDir, now, aimTarget, cookMs);
      return;
    }
    if (wSpec.projectile) {
      this.launchHeavyProjectile(shooter, origin, baseDir, wSpec, now, aimTarget);
      this.io.emit(S2C.SHOT_FIRED, {
        shooterId: shooter.id,
        weapon: weaponId,
        origin,
        endPoint: origin,
        extraEnds: [],
        hitPlayer: false,
        mag: wState.mag,
        reserveAmmo: shooter.reserveAmmo
      });
      return;
    }

    if (weaponId !== 'fists') {
      for (const animal of this.wildlife.values()) {
        if (!animal.alive || animal.species !== 'capybara') continue;
        if (Math.hypot(animal.x - shooter.x, animal.z - shooter.z) < 16) {
          animal.aiState = WILDLIFE_STATE.FLEEING;
          animal.pose = 'run';
          animal.fleeFromX = shooter.x;
          animal.fleeFromZ = shooter.z;
          animal.fleeUntil = now + 7000;
        }
      }
      for (const other of this.players.values()) {
        if (other.isBot && other.alive && other.id !== shooter.id && other.state === PLAYER_STATE.GROUND && !isAlly(other, shooter)) {
          if (Math.hypot(other.x - shooter.x, other.z - shooter.z) < 42) {
            other.lastAlertedById = shooter.id;
            other.alertedUntil = now + 4500;
          }
        }
      }
    }

    const pelletCount = wSpec.pellets || 1;
    // Los perdigones los reparte el servidor: al correr, saltar o deslizarse se abren igual que las balas (shared/spread.js)
    const pelletCone = pelletCount > 1 && !vehicleShot ? shotSpread(weaponId, wSpec, {
      speed: Math.hypot(shooter.vx || 0, shooter.vz || 0),
      airborne: shooter.state === PLAYER_STATE.GROUND && shooter.onGround === false,
      sliding: shooter.isSliding,
      crouching: shooter.isCrouching,
      prone: shooter.isProne
    }) : wSpec.spread;
    const playerDamageMap = new Map();
    const animalDamageMap = new Map();
    const vehicleDamageMap = new Map();
    const droneDamageMap = new Map();
    const tracerEnds = [];
    let anyEntityHit = false;

    for (let pIdx = 0; pIdx < pelletCount; pIdx++) {
      let dir = baseDir;
      if (pelletCount > 1) {
        const cone = pelletCone;
        const px = baseDir.x + (Math.random() - 0.5) * cone * 1.8;
        const py = baseDir.y + (Math.random() - 0.5) * cone * 1.4;
        const pz = baseDir.z + (Math.random() - 0.5) * cone * 1.8;
        const plen = Math.hypot(px, py, pz) || 1;
        dir = { x: px / plen, y: py / plen, z: pz / plen };
      }

      // Trayectoria parabólica (caída de bala): el rayo se parte en tramos y se prueba cada uno en orden con el mundo y
      // los blancos (con el mismo rebobinado de latencia). `travelled` = metros recorridos hasta el impacto (caída de daño).
      let pathSpec = wSpec;
      if (shooter.isBot) {
        _botStraightSpec.range = wSpec.range;
        pathSpec = _botStraightSpec;
      }
      computeBulletPath(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, pathSpec, _bulletPath, wSpec.range);
      const pts = _bulletPath.pts;
      let worldHit = null;
      let endPoint = null;
      let hitTarget = null;
      let hitAnimal = null;
      let hitVehicle = null;
      let hitDrone = null;
      let hitZone = null;
      let travelled = 0;

      for (let seg = 0; seg < _bulletPath.count; seg++) {
        const k = seg * 3;
        const sx = pts[k];
        const sy = pts[k + 1];
        const sz = pts[k + 2];
        const ddx = pts[k + 3] - sx;
        const ddy = pts[k + 4] - sy;
        const ddz = pts[k + 5] - sz;
        const segLen = Math.hypot(ddx, ddy, ddz);
        if (segLen < 1e-6) continue;
        _segOrigin.x = sx;
        _segOrigin.y = sy;
        _segOrigin.z = sz;
        _segDir.x = ddx / segLen;
        _segDir.y = ddy / segLen;
        _segDir.z = ddz / segLen;

        const segWorld = raycastVoxels(this.map, _segOrigin, _segDir, segLen);
        let bestDist = segWorld.dist;
        let segEnd = segWorld.point;
        let segTarget = null;
        let segAnimal = null;
        let segZone = null;

        // Vehículos (no el propio): carrocería, o la ventana de un asiento de la cabina
        let segVehicle = null;
        let segWindow = -1;
        if (this.vehicles) {
          for (const veh of this.vehicles.values()) {
            if (veh.destroyedAt || veh.id === shooter.vehicleId) continue;
            const pose = rewindTime === null ? veh : vehiclePoseAt(veh, rewindTime, _vehPose);
            const hit = rayHitsVehicle(pose, _segOrigin, _segDir, bestDist);
            if (hit && hit.dist < bestDist) {
              bestDist = hit.dist;
              segEnd = hit.point;
              segVehicle = veh;
              segWindow = hit.window;
            }
          }
        }

        // Drones en el aire (server/room/drones.js): esferas
        let segDrone = null;
        const droneHit = this.rayHitsDrone?.(_segOrigin, _segDir, bestDist, shooter.id);
        if (droneHit) {
          bestDist = droneHit.dist;
          segEnd = droneHit.point;
          segDrone = droneHit.drone;
          segVehicle = null;
          segWindow = -1;
        }

        for (const target of this.players.values()) {
          if (target.id === shooter.id || !target.alive || target.state === PLAYER_STATE.PLANE || target.spectating) continue;
          // Dentro de una cabina solo se le alcanza por su ventana (abajo)
          if (this.isShieldedOccupant?.(target)) continue;
          const pos = rewindTime === null ? target : positionAt(target, rewindTime);
          const hit = this.intersectRayPlayer(_segOrigin, _segDir, target, bestDist, pos, weaponId === 'fists' ? MELEE_REACH_M : 0);
          if (hit && hit.dist < bestDist) {
            bestDist = hit.dist;
            segEnd = hit.point;
            segTarget = target;
            segAnimal = null;
            segZone = hit.zone;
            segVehicle = null;
            segWindow = -1;
            segDrone = null;
          }
        }

        for (const animal of this.wildlife.values()) {
          if (!animal.alive) continue;
          const aPos = rewindTime === null ? animal : positionAt(animal, rewindTime);
          const hit = this.intersectRayCylinder(
            _segOrigin,
            _segDir,
            aPos.x,
            aPos.y,
            aPos.z,
            animal.radius + 0.14,
            animal.height + 0.12,
            bestDist
          );
          if (hit && hit.dist < bestDist) {
            bestDist = hit.dist;
            segEnd = hit.point;
            segAnimal = animal;
            segTarget = null;
            segZone = null;
            segVehicle = null;
            segWindow = -1;
            segDrone = null;
          }
        }

        // Por una ventana: el tiro es para quien va en ese asiento si está expuesto (sin cabina, o disparando por
        // ella); si no hay nadie o la cabina lo protege, el vidrio blindado es del vehículo
        if (segVehicle && segWindow >= 0) {
          const occ = segVehicle.occupants[segWindow];
          const p = occ ? this.players.get(occ) : null;
          if (p?.alive && !this.isShieldedOccupant?.(p)) {
            segTarget = p;
            segZone = segEnd.y > p.y + 1.05 ? 'head' : 'chest';
            segVehicle = null;
          }
        }

        endPoint = segEnd;
        if (segWorld.hit || segTarget || segAnimal || segVehicle || segDrone || segWindow >= 0) {
          worldHit = segWorld;
          hitTarget = segTarget;
          hitAnimal = segAnimal;
          hitVehicle = segVehicle;
          hitDrone = segDrone;
          hitZone = segZone;
          travelled += bestDist;
          break;
        }
        travelled += segLen;
      }
      if (!endPoint) endPoint = { x: origin.x, y: origin.y, z: origin.z };
      const falloff = damageFalloffMult(wSpec, travelled);

      if (pIdx < 5) tracerEnds.push(endPoint);

      if (hitTarget) {
        anyEntityHit = true;
        const pelletDmg = wSpec.damage * zoneDamageMult(hitZone, wSpec) * damageMult * falloff;
        const prev = playerDamageMap.get(hitTarget) || { dmg: 0, best: 0, zone: hitZone, hitPoint: endPoint };
        prev.dmg += pelletDmg;
        // Con perdigones, la zona que se anuncia es la del que más daño hizo
        if (pelletDmg > prev.best) {
          prev.best = pelletDmg;
          prev.zone = hitZone;
        }
        prev.hitPoint = endPoint;
        playerDamageMap.set(hitTarget, prev);
      } else if (hitDrone) {
        anyEntityHit = true;
        droneDamageMap.set(hitDrone, (droneDamageMap.get(hitDrone) || 0) + wSpec.damage * damageMult * falloff);
      } else if (hitVehicle) {
        anyEntityHit = true;
        const prev = vehicleDamageMap.get(hitVehicle) || 0;
        vehicleDamageMap.set(hitVehicle, prev + wSpec.damage * damageMult * falloff);
      } else if (hitAnimal) {
        anyEntityHit = true;
        const pelletDmg = wSpec.damage * damageMult * falloff;
        const prev = animalDamageMap.get(hitAnimal) || { dmg: 0, hitPoint: endPoint };
        prev.dmg += pelletDmg;
        prev.hitPoint = endPoint;
        animalDamageMap.set(hitAnimal, prev);
      } else if (worldHit && worldHit.hit && worldHit.collider) {
        if (worldHit.collider.tag === 'door' && worldHit.collider.meta?.doorId) {
          const door = this.doorsById.get(worldHit.collider.meta.doorId);
          if (door && !door.destroyed) {
            this.damageDoor(door, Math.max(8, Math.round(wSpec.damage * damageMult)));
          }
        } else if (worldHit.collider.tag === 'window' && worldHit.collider.meta?.windowId) {
          const win = this.windowsById.get(worldHit.collider.meta.windowId);
          if (win && !win.broken) {
            this.shatterWindow(win);
          }
        }
        // Muros de las casas destructibles ('house_chunk'): las balas solo dejan agujeros (los dibuja el cliente); a la
        // estructura solo la destruyen las explosiones (damageHousesByBlast)
      }
    }

    this.io.emit(S2C.SHOT_FIRED, {
      shooterId: shooter.id,
      weapon: vehicleShot ? wSpec.sound : weaponId,
      origin,
      endPoint: tracerEnds[0] || origin,
      extraEnds: tracerEnds.slice(1),
      hitPlayer: anyEntityHit,
      // Silenciado: los demás lo oyen bajo y de cerca, sin fogonazo
      suppressed: !vehicleShot && !shooter.isBot && isShotSuppressed(shooter.attachments, weaponId, shooter.suppressorFitted),
      mag: wState ? wState.mag : 0,
      reserveAmmo: shooter.reserveAmmo,
      ...(vehicleShot ? vehicleShot.extra : null)
    });

    for (const [target, info] of playerDamageMap.entries()) {
      if (target.isBot && !isAlly(target, shooter)) {
        target.lastAlertedById = shooter.id;
        target.alertedUntil = now + 6000;
      }
      this.damagePlayer(target, Math.max(1, Math.round(info.dmg)), shooter, weaponId, info.zone === 'head', info.hitPoint, null, info.zone);
    }

    for (const [animal, info] of animalDamageMap.entries()) {
      this.damageWildlife(animal, Math.max(1, Math.round(info.dmg)), shooter, info.hitPoint);
    }

    for (const [veh, dmg] of vehicleDamageMap.entries()) this.damageVehicle(veh, dmg, shooter.id, 'bullet');
    for (const [drone, dmg] of droneDamageMap.entries()) this.damageDrone(drone, dmg, shooter.id);

    if (wState && wSpec.magSize > 0 && wState.mag === 0 && shooter.reserveAmmo > 0) {
      this.startReloadForPlayer(shooter);
    }
  },

  intersectRayCylinder(origin, dir, cx, cy, cz, hitRadius, height, maxDist) {
    const ox = origin.x - cx;
    const oz = origin.z - cz;
    const a = dir.x * dir.x + dir.z * dir.z;

    let tEnter = 0.1;
    let tExit = maxDist;

    if (a < 1e-8) {
      if (ox * ox + oz * oz > hitRadius * hitRadius) return null;
    } else {
      const b = 2 * (ox * dir.x + oz * dir.z);
      const c = ox * ox + oz * oz - hitRadius * hitRadius;
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;

      const sqrtDisc = Math.sqrt(disc);
      const t1 = (-b - sqrtDisc) / (2 * a);
      const t2 = (-b + sqrtDisc) / (2 * a);
      if (t2 < 0.1 || t1 > maxDist) return null;
      tEnter = Math.max(0.1, t1);
      tExit = Math.min(maxDist, t2);
    }

    if (Math.abs(dir.y) < 1e-8) {
      if (origin.y < cy - 0.08 || origin.y > cy + height + 0.08) return null;
    } else {
      let ty1 = (cy - 0.08 - origin.y) / dir.y;
      let ty2 = (cy + height + 0.08 - origin.y) / dir.y;
      if (ty1 > ty2) { const tmp = ty1; ty1 = ty2; ty2 = tmp; }
      tEnter = Math.max(tEnter, ty1);
      tExit = Math.min(tExit, ty2);
      if (tEnter > tExit) return null;
    }

    if (tEnter < 0.1 || tEnter > maxDist) return null;

    return {
      dist: tEnter,
      point: {
        x: origin.x + dir.x * tEnter,
        y: origin.y + dir.y * tEnter,
        z: origin.z + dir.z * tEnter
      }
    };
  },

  // pos: posición a usar para el objetivo (por defecto la actual; con compensación de latencia, la rebobinada). Quien
  // reanima desde lejos tiene la caja acercada al caído como se dibuja su cuerpo de rodillas (sx, sz: teams.js
  // updateReviveShift; rebobinada con el historial). El cuerpo: cápsulas según la postura (shared/hitbox.js)
  intersectRayPlayer(origin, dir, target, maxDist, pos = target, inflate = 0) {
    const now = pos === target;
    _body.x = pos.x + ((now ? target.reviveShiftX : pos.sx) || 0);
    _body.y = pos.y;
    _body.z = pos.z + ((now ? target.reviveShiftZ : pos.sz) || 0);
    _body.yaw = pos.yaw ?? target.yaw ?? 0;
    _body.pitch = pos.pitch ?? target.pitch ?? 0;
    _body.pose = (now ? null : pos.pose) || hitboxPoseOf(target);
    const hit = rayHitsBody(origin, dir, _body, maxDist, inflate);
    if (!hit) return null;
    return {
      dist: hit.dist,
      point: { x: origin.x + dir.x * hit.dist, y: origin.y + dir.y * hit.dist, z: origin.z + dir.z * hit.dist },
      zone: hit.zone,
      isHeadshot: hit.zone === 'head'
    };
  },

  // sourcePos: de dónde vino el daño (explosión, animal) para el indicador de dirección; por defecto, el atacante
  // zone: dónde dio la bala (shared/hitbox.js); null si no es un tiro
  damagePlayer(victim, amount, attacker, sourceName, isHeadshot = false, hitPoint = null, sourcePos = null, zone = null) {
    if (!victim.alive || this.phase !== GAME_PHASE.PLAYING || amount <= 0) return;
    // Recién abatido: la misma ráfaga no lo remata (abandonar sí cuenta)
    if (victim.downed && sourceName !== 'quit' && Date.now() < victim.downedGraceUntil) return;
    if ((victim.emote || victim.emotePending) && !victim.isDummy) this.stopEmote(victim); // un golpe corta el baile (y el pedido)
    const tm = this.teamMatch;
    if (tm) {
      if (tm.roundState !== TEAM_ROUND_STATE.FIGHTING) return; // entre rondas nadie recibe daño
      // Sin fuego aliado, los compañeros no se hacen daño (el daño propio, p. ej. una granada, sí cuenta)
      if (!tm.config.friendlyFire && attacker && attacker.id !== victim.id && isAlly(attacker, victim)) return;
      if (victim.reviving) this.cancelRevive(victim);
    }

    // Escudo antidisturbios (shared/shield.js): las balas y los machetazos que llegan por su lado los para él
    const from = attacker && attacker.id !== victim.id ? attacker : null;
    const shieldPose = (victim.shield || 0) > 0 ? shieldPoseOfPlayer(victim) : 'none';
    const shieldCovered = Boolean(from) && shieldStopsSource(sourceName) && shieldCoversZone(shieldPose, zone, Boolean(victim.isCrouching || victim.isSliding)) && shieldCovers(victim, from.x, from.z, shieldPose);
    const blocked = absorbWithShield(victim.shield, amount, shieldCovered, shieldWearOf(sourceName));
    victim.shield = blocked.shield;
    // Una explosión no la para, pero si llega por su lado lo gasta
    if (sourceName === 'explosion' && sourcePos && shieldCovers(victim, sourcePos.x, sourcePos.z, shieldPose)) {
      victim.shield = Math.max(0, victim.shield - amount);
      blocked.broke = victim.shield <= 0;
    }
    const shieldHit = Math.round(blocked.absorbed);
    amount = blocked.damage;
    if (shieldHit > 0) isHeadshot = false; // el visor también para el tiro a la cabeza

    // Blindaje: las balas al cuerpo lo gastan primero (la cabeza, las explosiones y el resto van directo a la salud)
    const shield = absorbWithArmor(victim.armor, amount, sourceName, isHeadshot);
    victim.armor = shield.armor;
    const armorHit = shield.absorbed;
    amount = shield.damage;
    victim.hp = Math.max(0, victim.hp - amount);
    // Muñeco de práctica: muestra el impacto y vuelve a vida completa (nunca cae)
    const dummyHp = victim.hp;
    if (victim.isDummy) victim.hp = victim.maxHp;

    this.io.emit(S2C.PLAYER_DAMAGED, {
      targetId: victim.id,
      targetName: victim.name,
      attackerId: attacker ? attacker.id : null,
      damage: amount,
      armorDamage: armorHit,
      armor: victim.armor,
      shieldDamage: shieldHit || undefined,
      shield: victim.shield || 0,
      shieldBroken: blocked.broke || undefined,
      hp: dummyHp,
      maxHp: victim.maxHp,
      isHeadshot,
      zone: zone || undefined,
      source: sourceName,
      hitPoint: hitPoint || { x: victim.x, y: victim.y + 1.1, z: victim.z },
      from: damageSourceXZ(sourcePos || attacker)
    });

    if (victim.hp <= 0 && !victim.isDummy) {
      // Modo Equipos con revivir: cae abatido en vez de morir (teams.js)
      if (tm && this.knockDown(victim, attacker, sourceName)) return;
      this.eliminatePlayer(victim, attacker, sourceName);
      this.checkWinCondition();
    }
  },

  /** Muerte definitiva: estado, baja, caja o cuerpo y aviso. Quien llama comprueba después si la partida terminó. */
  eliminatePlayer(victim, attacker, sourceName) {
    const tm = this.teamMatch;
    // Abatido que muere sin que otro lo remate (se desangra, la zona...): la baja es de quien lo tumbó
    if (victim.downed && (!attacker || attacker.id === victim.id) && sourceName !== 'quit' && victim.downedBy) {
      attacker = this.players.get(victim.downedBy.id) || null;
      sourceName = victim.downedBy.source;
    }
    victim.downed = false;
    victim.downedBy = null;
    victim.hp = 0;
    const aliveBefore = this.getAliveCount();
    const wasInPlane = victim.state === PLAYER_STATE.PLANE;
    // Muere dentro de un vehículo: el cuerpo cae junto a él y el asiento queda libre
    if (victim.state === PLAYER_STATE.VEHICLE) this.exitVehicle(victim, { forced: true });
    victim.alive = false;
    victim.isSliding = false;
    victim.isCrouching = false;
    victim.isProne = false;
    if (victim.healingUntil > 0) this.noteHealEnd(victim, 'cancel');
    victim.healingUntil = 0;
    victim.healingItem = null;
    victim.state = PLAYER_STATE.DEAD;
    victim.placement = aliveBefore;

    // Matar a un compañero (con fuego aliado) no cuenta como baja
    if (attacker && attacker.id && attacker.id !== victim.id && this.players.has(attacker.id) && !isAlly(attacker, victim)) {
      attacker.kills += 1;
      // Bono por baja (modo TEST): el Halcón MQ-X (shared/drones.js)
      this.onDroneKillBonus?.(attacker);
    }

    // Caja militar con todo lo que llevaba (shared/crate.js); quien abandona desde el avión no deja nada
    // En el modo Equipos el caído conserva lo suyo (se le puede revivir) y su cuerpo queda para ello
    if (tm) this.onTeamDeath(victim);
    else if (!(sourceName === 'quit' && wasInPlane)) {
      this.spawnCrate(buildDeathCrateContents(victim), victim.x, victim.y, victim.z, { ownerName: victim.name });
    }

    let killerLabel = attacker ? attacker.name : 'La Tormenta';
    if (sourceName === 'bear') killerLabel = 'Oso de Anteojos';
    else if (sourceName === 'jaguar') killerLabel = 'Jaguar Colombiano';
    else if (sourceName === 'fall') killerLabel = 'Caída de Altura';
    else if (sourceName === 'drown') killerLabel = 'El Río Quindío';
    else if (!attacker && sourceName === 'explosion') killerLabel = 'Una explosión';
    else if (!attacker && sourceName === 'fire') killerLabel = 'El fuego';
    else if (sourceName === 'quit') killerLabel = 'Abandonó la partida';
    else if (!attacker && sourceName === 'vehicle') killerLabel = 'Un vehículo';

    this.io.emit(S2C.PLAYER_ELIMINATED, {
      victimId: victim.id,
      victimName: victim.name,
      killerId: attacker ? attacker.id : null,
      killerName: killerLabel,
      reason: sourceName,
      teamKill: tm && attacker ? isAlly(attacker, victim) : undefined,
      // Tu puesto y entre cuántos, para la pantalla de eliminado (en Equipos no hay puesto individual)
      placement: tm ? undefined : victim.placement,
      total: tm ? undefined : [...this.players.values()].filter((p) => !p.spectating && !p.isDummy).length
    });
  },

  getAliveCount() {
    let count = 0;
    for (const p of this.players.values()) {
      if (p.alive && !p.spectating && !p.isDummy) count++;
    }
    return count;
  },

  checkWinCondition() {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    // Modo Equipos: la ronda acaba cuando un bando se queda sin nadie en pie
    if (this.teamMatch) {
      this.checkTeamRound();
      return;
    }

    const aliveList = Array.from(this.players.values()).filter((p) => p.alive && !p.spectating && !p.isDummy);
    // En partida libre se termina solo cuando no queda nadie vivo
    if (this.practice ? aliveList.length === 0 : aliveList.length <= 1) this.finishMatch(aliveList[0] || null);
    else this.endMatchIfNoHumans();
  },

  /** Humanos que juegan esta partida (sin bots, muñecos ni quien entró a mitad solo a mirar). */
  matchHumans() {
    return [...this.players.values()].filter((p) => !p.isBot && !p.isDummy && !p.spectating);
  },

  /**
   * Una partida sin humanos no sigue con los bots solos: termina ya (con su GAME_OVER, cuenta para las estadísticas).
   * - Battle Royale y práctica: cuando ya no queda ningún humano en pie (cayeron o salieron a la sala). Gana el bot
   *   vivo con más bajas.
   * - Equipos: cuando todos salieron a la sala (un caído vuelve en la ronda siguiente o lo reviven).
   * Salir a la sala es abandonar (handleForfeit). Si además nadie la está mirando, la sala vuelve enseguida
   * (returnToLobbyIfUnwatched).
   * @returns {boolean} si la terminó
   */
  endMatchIfNoHumans() {
    if (this.phase !== GAME_PHASE.PLAYING) return false;
    const humans = this.matchHumans();
    if (this.teamMatch) {
      if (humans.some((p) => !p.leftMatch)) return false;
      this.finishTeamMatch();
      return true;
    }
    if (humans.some((p) => p.alive)) return false;
    let winner = null;
    for (const p of this.players.values()) {
      if (p.alive && !p.spectating && !p.isDummy && (!winner || p.kills > winner.kills)) winner = p;
    }
    this.finishMatch(winner);
    return true;
  },

  /** Partida terminada que ya no mira ningún humano (todos salieron a la sala): la sala vuelve sin esperar. */
  returnToLobbyIfUnwatched() {
    if (this.phase !== GAME_PHASE.ENDED) return;
    if (this.matchHumans().every((p) => p.leftMatch)) this.resetToLobby(false);
  },

  /** Fin de la partida (Battle Royale o práctica): fase, ranking y GAME_OVER. */
  finishMatch(winner) {
    if (winner) winner.placement = 1;

    const ranking = Array.from(this.players.values())
      .filter((p) => !p.spectating && !p.isDummy)
      .map((p) => ({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        kills: p.kills,
        // Varios vivos (la partida terminó sin humanos): el ganador primero, el resto detrás en el mismo puesto
        placement: p === winner ? 1 : p.alive ? 2 : p.placement || 99
      }))
      .sort((a, b) => a.placement - b.placement || b.kills - a.kills);

    this.announceGameOver({
      winnerId: winner ? winner.id : null,
      winnerName: winner ? winner.name : 'Nadie',
      winnerKills: winner ? winner.kills : 0,
      ranking
    });
  }
};
