// server/room/botTactics.js
// Tácticas de los bots además de moverse y disparar (server/room/bots.js):
//   - esquivar: se apartan corriendo de una granada (o bomba) que cae cerca;
//   - cubrirse para curarse: con poca vida y un enemigo visto hace poco, corren a un sitio que el enemigo no ve y se
//     curan allí agachados (antes se curaban donde estuvieran, a la vista);
//   - vehículos: para un viaje largo (la tormenta, otro pueblo) se suben a una moto, un carro o una bici libre, la
//     conducen hacia allá y se bajan al llegar o al ver a alguien; los difíciles a veces atropellan.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  EXPLOSIVES,
  PLAYER_EYE_HEIGHT,
  PLAYER_STATE,
  MOVE_MODE,
  SIM_DT,
  PLAYER_INPUT_BUTTONS,
  hasLineOfSight,
  isSwimmingAt
} from '../../shared/mapData.js';
import { VEHICLE_TYPES } from '../../shared/vehicles.js';
import { stepVehicle, createVehicleEvents } from '../../shared/physics/vehicleController.js';
import { isAlly } from '../../shared/teamMode.js';
import { ONE_HAND_WEAPON_IDS } from '../../shared/weaponGroups.js';
import { shieldRaisedWith } from '../../shared/shield.js';
import { normalizeAngle } from './constants.js';

/** Cada cuánto (ms) mira si hay una granada cerca. */
const DODGE_CHECK_MS = 200;
/** Lo que corre para apartarse de una granada (ms). */
const DODGE_MS = 1500;
/** Un enemigo visto hace menos de esto (ms) obliga a cubrirse antes de curarse. */
export const COVER_THREAT_MS = 2500;
/** Tiempo máximo (ms) buscando cobertura antes de curarse de todos modos. */
export const COVER_MAX_MS = 3500;
const COVER_RADII = [5, 8.5, 12];
const COVER_ANGLES = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4];

/** Viaje mínimo (m) para que valga la pena subirse a un vehículo. */
export const BOT_VEHICLE_TRIP_M = 75;
/** Distancia máxima (m) a la que un bot va a por un vehículo libre. */
export const BOT_VEHICLE_SEEK_M = 32;
const BOT_VEHICLE_CHECK_MS = 2500;
const BOT_VEHICLE_SEEK_MS = 12000;
const BOT_VEHICLE_ARRIVE_M = 28;
/** Ve a un enemigo a pie a menos de esto (m) conduciendo: se baja a pelear (o lo atropella). */
const BOT_VEHICLE_ENEMY_M = 45;
const BOT_VEHICLE_ENTER_M = 2.4;
/** Se baja cuando el vehículo va más despacio que esto (m/s): sin daño (SAFE_EXIT_SPEED es 8). */
const BOT_VEHICLE_EXIT_SPEED = 3;
/** Con escudo, a menos de esto (m) de un enemigo saca la pistola para llevarlo levantado. */
export const BOT_SHIELD_PISTOL_M = 24;
/** Escudo con menos aguante que esto: ya no vale la pena (vuelve a su arma). */
const BOT_SHIELD_MIN_HP = 40;
const BOT_SHIELD_DECIDE_MS = 1200;
const _ev = createVehicleEvents();
const _input = { moveX: 0, moveZ: 0, buttons: 0 };
const _eye = { x: 0, y: 0, z: 0 };
const _probe = { x: 0, y: 0, z: 0 };
const _probeEntity = { x: 0, y: 0, z: 0 };

export const botTacticsMethods = {
  /**
   * Granada (o bomba con mecha) cerca: correr en dirección contraria. Los fáciles no esquivan; los normales a veces.
   * @returns {boolean} si empezó a esquivar
   */
  botDodgeExplosives(bot, now) {
    const ai = bot.ai;
    if (this.botDifficulty === 'easy' || !this.projectiles?.size) return false;
    if (now < (ai.nextDodgeCheckAt || 0) || now < (ai.evadeUntil || 0)) return false;
    ai.nextDodgeCheckAt = now + DODGE_CHECK_MS;
    for (const pr of this.projectiles.values()) {
      const cfg = EXPLOSIVES[pr.type];
      // Solo lo que rueda y tarda en estallar (granadas, bomba de tubo): un cohete no da tiempo
      if (!cfg || !cfg.bounce || pr.placed || pr.mine || !(cfg.damage > 0)) continue;
      const d = Math.hypot(pr.x - bot.x, pr.z - bot.z);
      if (d > cfg.radius + 1.5 || Math.abs(pr.y - bot.y) > 4) continue;
      ai.dodged ??= new Set();
      if (ai.dodged.has(pr.id)) continue;
      ai.dodged.add(pr.id);
      if (ai.dodged.size > 24) ai.dodged.clear();
      if (this.botDifficulty !== 'hard' && Math.random() > 0.7) continue; // no siempre se dan cuenta
      // Lejos de la granada (si está justo encima, hacia cualquier lado)
      ai.evadeYaw = d > 0.3 ? Math.atan2(bot.x - pr.x, bot.z - pr.z) : Math.random() * Math.PI * 2;
      ai.evadeUntil = now + DODGE_MS;
      ai.navRepathAt = 0;
      return true;
    }
    return false;
  },

  /**
   * Un sitio cercano que el enemigo (desde `threat`) no ve: se prueba en abanico alejándose de él. null si no hay.
   * @param {any} bot
   * @param {{ x: number, y: number, z: number }} threat
   */
  findBotCover(bot, threat) {
    const away = Math.atan2(bot.x - threat.x, bot.z - threat.z);
    _eye.x = threat.x;
    _eye.y = threat.y + PLAYER_EYE_HEIGHT;
    _eye.z = threat.z;
    for (const da of COVER_ANGLES) {
      const a = away + da;
      for (const r of COVER_RADII) {
        const x = bot.x + Math.sin(a) * r;
        const z = bot.z + Math.cos(a) * r;
        const y = this.map.getFloorBelowY(x, bot.y + 3, z);
        if (!Number.isFinite(y) || Math.abs(y - bot.y) > 2.5) continue;
        if (isSwimmingAt(this.map, x, y, z)) continue;
        _probe.x = x;
        _probe.y = y + 1.0; // agachado, el pecho
        _probe.z = z;
        if (!hasLineOfSight(this.map, _eye, _probe, 0.1)) return { x, z };
      }
    }
    return null;
  },

  /** ¿El enemigo (en su última posición vista) ve al bot agachado? */
  botExposedTo(bot, threat) {
    _eye.x = threat.x;
    _eye.y = threat.y + PLAYER_EYE_HEIGHT;
    _eye.z = threat.z;
    _probe.x = bot.x;
    _probe.y = bot.y + 1.0;
    _probe.z = bot.z;
    return hasLineOfSight(this.map, _eye, _probe, 0.1);
  },

  /**
   * ¿Puede empezar a curarse ya? Con un enemigo visto hace poco, primero busca cobertura (ai.coverGoal) y se cura al
   * llegar, al dejar de estar a la vista o si tarda demasiado. Los fáciles se curan donde estén (como antes).
   */
  botReadyToHeal(bot, now) {
    const ai = bot.ai;
    const threat = ai.lastSeen && now - ai.lastSeen.at < COVER_THREAT_MS ? ai.lastSeen : null;
    if (!threat || this.botDifficulty === 'easy') {
      ai.coverGoal = null;
      ai.coverUntil = 0;
      return true;
    }
    // Sin meta (bots.js la suelta al dejar de querer curarse o al empezar a hacerlo): se busca de nuevo. Antes quedaba
    // coverUntil sin coverGoal y ai.coverGoal.x lanzaba en cada tick, que se cortaba y congelaba a todos
    if (!ai.coverUntil || !ai.coverGoal) {
      ai.coverGoal = this.findBotCover(bot, threat);
      ai.coverUntil = now + COVER_MAX_MS;
      ai.navRepathAt = 0;
      if (!ai.coverGoal) {
        // Sin cobertura a mano: se aleja corriendo un poco y se cura
        const away = Math.atan2(bot.x - threat.x, bot.z - threat.z);
        ai.coverGoal = { x: bot.x + Math.sin(away) * 10, z: bot.z + Math.cos(away) * 10 };
        ai.coverUntil = now + 1500;
      }
    }
    const arrived = Math.hypot(ai.coverGoal.x - bot.x, ai.coverGoal.z - bot.z) < 1.4;
    if (arrived || now >= ai.coverUntil || !this.botExposedTo(bot, threat)) {
      ai.coverGoal = null;
      ai.coverUntil = 0;
      return true;
    }
    return false;
  },

  /**
   * Escudo antidisturbios (shared/shield.js): con un enemigo cerca saca la pistola (o el revólver) para llevarlo
   * levantado; lejos, sin enemigo o con el escudo roto, vuelve al arma que tenía. Los fáciles no lo piensan.
   */
  botShieldWeapon(bot, enemy, enemyDist, now) {
    const ai = bot.ai;
    if (this.botDifficulty === 'easy' || now < (ai.nextShieldDecideAt || 0) || bot.reloadingUntil > now) return;
    ai.nextShieldDecideAt = now + BOT_SHIELD_DECIDE_MS;
    const wantsShield = (bot.shield || 0) >= BOT_SHIELD_MIN_HP && enemy && enemyDist < BOT_SHIELD_PISTOL_M;
    if (wantsShield) {
      if (shieldRaisedWith(bot.equipped) && bot.equipped !== 'fists') return;
      const pistol = ONE_HAND_WEAPON_IDS.find((id) => {
        const ws = bot.weapons?.[id];
        return ws?.unlocked && (ws.mag > 0 || (bot.reserveAmmo || 0) > 0);
      });
      if (!pistol) return;
      if (bot.equipped !== 'fists') ai.weaponBeforeShield = bot.equipped;
      bot.equipped = pistol;
      return;
    }
    // Ya no hace falta: de vuelta al arma de antes (si la sigue teniendo)
    const back = ai.weaponBeforeShield;
    if (back && (!enemy || enemyDist > BOT_SHIELD_PISTOL_M + 8 || (bot.shield || 0) <= 0)) {
      ai.weaponBeforeShield = null;
      if (bot.weapons?.[back]?.unlocked && ONE_HAND_WEAPON_IDS.includes(bot.equipped)) bot.equipped = back;
    }
  },

  // ------------------------------------------------------------------------------------------------ vehículos

  /** Vehículo de tierra libre (sin conductor, entero y de pie) más cercano a menos de `maxDist`, o null. */
  findFreeVehicle(x, y, z, maxDist) {
    let best = null;
    let bd = maxDist;
    for (const veh of this.vehicles?.values() || []) {
      const t = VEHICLE_TYPES[veh.type];
      if (!t || t.flight || veh.destroyedAt || veh.flipped || !veh.engine || veh.occupants[0]) continue;
      if (Math.abs(veh.y - y) > 3) continue;
      const d = Math.hypot(veh.x - x, veh.z - z);
      if (d < bd) {
        bd = d;
        best = veh;
      }
    }
    return best;
  },

  /**
   * A pie y sin enemigos cerca: ¿vale la pena ir a por un vehículo? Destino: el centro de la tormenta si está lejos o
   * fuera de la zona, o a veces un pueblo lejano dentro de ella.
   * @returns {{ x: number, z: number } | null} hacia dónde va el vehículo (o null)
   */
  botPlanVehicleTrip(bot, now, outsideSafe) {
    const ai = bot.ai;
    if (now < (ai.nextVehicleCheckAt || 0)) return null;
    ai.nextVehicleCheckAt = now + BOT_VEHICLE_CHECK_MS * (0.7 + Math.random() * 0.6);
    if (bot.hp < 40 || bot.healingUntil > now || !bot.onGround || bot.isSwimming) return null;
    if (ai.lastSeen && now - ai.lastSeen.at < 6000) return null;
    const s = this.storm;
    let goal = null;
    const toCenter = Math.hypot(s.centerX - bot.x, s.centerZ - bot.z);
    if (outsideSafe || toCenter > s.radius * 0.55 + 45) {
      goal = { x: s.centerX, z: s.centerZ };
    } else if (Math.random() < 0.25 && this.map.landmarks?.length) {
      // Un pueblo lejano dentro de la zona segura
      const options = this.map.landmarks.filter(
        (l) => Math.hypot(l.x - s.centerX, l.z - s.centerZ) < s.radius * 0.8 && Math.hypot(l.x - bot.x, l.z - bot.z) > BOT_VEHICLE_TRIP_M
      );
      if (options.length) {
        const l = options[Math.floor(Math.random() * options.length)];
        goal = { x: l.x, z: l.z };
      }
    }
    if (!goal || Math.hypot(goal.x - bot.x, goal.z - bot.z) < BOT_VEHICLE_TRIP_M) return null;
    const veh = this.findFreeVehicle(bot.x, bot.y, bot.z, BOT_VEHICLE_SEEK_M);
    if (!veh) return null;
    ai.vehicleTrip = { id: veh.id, goal, until: now + BOT_VEHICLE_SEEK_MS, stuckT: 0, reverseUntil: 0, stucks: 0, ramId: null, ramUntil: 0, stopping: false };
    return goal;
  },

  /**
   * A pie yendo a por el vehículo: el punto al que caminar, o null si ya no (lo tomó otro, se acabó el tiempo, hay
   * un enemigo). Al llegar se sube (handleVehicleEnter).
   */
  botSeekVehicle(bot, now, nearestEnemy) {
    const ai = bot.ai;
    const trip = ai.vehicleTrip;
    if (!trip || trip.drivingSince) return null;
    const veh = this.vehicles?.get(trip.id);
    if (!veh || veh.destroyedAt || veh.flipped || veh.occupants[0] || now > trip.until || nearestEnemy) {
      ai.vehicleTrip = null;
      return null;
    }
    if (Math.hypot(veh.x - bot.x, veh.z - bot.z) < BOT_VEHICLE_ENTER_M + 0.6 && this.handleVehicleEnter(bot.id, veh.id)) {
      if (bot.seat !== 0) {
        // Se subió de pasajero (alguien se sentó antes al volante): se baja
        this.exitVehicle(bot, { forced: true });
        ai.vehicleTrip = null;
        return null;
      }
      trip.drivingSince = now;
      return null;
    }
    return { x: veh.x, z: veh.z };
  },

  /** Se baja (frena antes si va rápido). */
  botLeaveVehicle(bot, now, cooldownMs = 20000) {
    const ai = bot.ai;
    this.exitVehicle(bot, { forced: false });
    ai.vehicleTrip = null;
    ai.nextVehicleCheckAt = now + cooldownMs;
    ai.navRepathAt = 0;
    bot.moveMode = MOVE_MODE.IDLE;
  },

  /**
   * Bot conduciendo (o de pasajero): calcula la entrada (acelerador, dirección, freno de mano) y da el paso del
   * vehículo como haría el control de un jugador (stepVehicle). Se baja al llegar, al ver a alguien a pie (o lo
   * atropella si es difícil), si se atasca o si el vehículo queda volcado o sin motor.
   */
  updateBotDriving(bot, dt, now, allParticipants) {
    const ai = bot.ai;
    const veh = this.vehicleOf(bot);
    if (!veh) {
      bot.state = PLAYER_STATE.GROUND;
      ai.vehicleTrip = null;
      return;
    }
    const speed = Math.hypot(veh.vx, veh.vz);
    const trip = (ai.vehicleTrip ??= { id: veh.id, goal: { x: this.storm.centerX, z: this.storm.centerZ }, until: 0, stuckT: 0, reverseUntil: 0, stucks: 0, ramId: null, ramUntil: 0, stopping: false, drivingSince: now });
    // De pasajero no conduce: se baja cuando el vehículo va despacio
    if (bot.seat !== 0) {
      if (speed < BOT_VEHICLE_EXIT_SPEED) this.botLeaveVehicle(bot, now);
      return;
    }
    if (veh.flipped || !veh.engine || veh.destroyedAt) trip.stopping = true;

    // La tormenta manda: si el destino quedó fuera, al centro
    const s = this.storm;
    if (Math.hypot(trip.goal.x - s.centerX, trip.goal.z - s.centerZ) > s.radius * 0.85) trip.goal = { x: s.centerX, z: s.centerZ };

    // Enemigos a pie cerca (a 4 Hz): bajarse a pelear o, si es difícil y va rápido, atropellarlo
    if (!trip.stopping && now >= (ai.nextVehicleLookAt || 0)) {
      ai.nextVehicleLookAt = now + 250;
      let enemy = null;
      let ed = BOT_VEHICLE_ENEMY_M;
      for (const o of allParticipants) {
        if (o.id === bot.id || !o.alive || o.state !== PLAYER_STATE.GROUND || o.spectating || isAlly(bot, o)) continue;
        const d = Math.hypot(o.x - bot.x, o.z - bot.z);
        if (d < ed && this.canBotSeeTarget(bot, o, BOT_VEHICLE_ENEMY_M, now)) {
          ed = d;
          enemy = o;
        }
      }
      if (enemy) {
        ai.lastSeen ??= { x: 0, y: 0, z: 0, at: 0 };
        Object.assign(ai.lastSeen, { x: enemy.x, y: enemy.y, z: enemy.z, at: now });
        if (trip.ramId !== enemy.id) {
          const rams = this.botDifficulty === 'hard' ? 0.6 : this.botDifficulty === 'normal' ? 0.3 : 0;
          if (speed > 6 && ed > 10 && Math.random() < rams) {
            trip.ramId = enemy.id;
            trip.ramUntil = now + 4500;
          } else if (!trip.ramId) {
            trip.stopping = true;
          }
        }
      }
    }
    const ramTarget = trip.ramId && now < trip.ramUntil ? this.players.get(trip.ramId) : null;
    if (trip.ramId && (!ramTarget || !ramTarget.alive)) {
      // Pasó el atropello (o se le escapó): se baja a terminar el trabajo
      trip.ramId = null;
      trip.stopping = true;
    }
    const gx = ramTarget ? ramTarget.x : trip.goal.x;
    const gz = ramTarget ? ramTarget.z : trip.goal.z;
    const distGoal = Math.hypot(gx - veh.x, gz - veh.z);
    if (!ramTarget && distGoal < BOT_VEHICLE_ARRIVE_M) trip.stopping = true;

    let throttle = 0;
    let steer = 0;
    let buttons = 0;
    if (trip.stopping) {
      buttons = PLAYER_INPUT_BUTTONS.JUMP; // freno de mano
      if (speed < BOT_VEHICLE_EXIT_SPEED) {
        this.botLeaveVehicle(bot, now);
        return;
      }
    } else if (now < trip.reverseUntil) {
      // Atascado: marcha atrás girando hacia el otro lado
      throttle = -1;
      steer = trip.reverseSteer;
    } else {
      // Hacia el objetivo rodeando lo que tenga delante (los mismos bigotes que a pie, más largos)
      const desired = Math.atan2(gx - veh.x, gz - veh.z);
      _probeEntity.x = veh.x;
      _probeEntity.y = veh.y;
      _probeEntity.z = veh.z;
      const look = Math.min(9, 3 + speed * 0.5);
      const yaw = this.steerWithWhiskers(_probeEntity, desired, look, 1.1).yaw;
      const diff = normalizeAngle(yaw - veh.heading);
      // Dirección + gira a la derecha (baja el rumbo): para subir el rumbo, dirección negativa
      steer = Math.max(-1, Math.min(1, -diff * 2.2));
      throttle = Math.abs(diff) > 1.4 ? 0.35 : 1;
      if (!ramTarget && distGoal < 60) throttle = Math.min(throttle, 0.55);
      // Atasco: acelera y no avanza
      if (throttle > 0.3 && speed < 1.2) trip.stuckT += dt;
      else trip.stuckT = Math.max(0, trip.stuckT - dt);
      if (trip.stuckT > 1.6) {
        trip.stuckT = 0;
        trip.stucks += 1;
        trip.reverseUntil = now + 1200;
        trip.reverseSteer = steer > 0 ? -1 : 1;
        if (trip.stucks >= 4) trip.stopping = true;
      }
      // Turbo en recta (si el vehículo lo tiene)
      if (Math.abs(diff) < 0.2 && distGoal > 80) buttons |= PLAYER_INPUT_BUTTONS.SPRINT;
    }
    _input.moveX = steer;
    _input.moveZ = throttle;
    _input.buttons = buttons;
    const n = Math.max(1, Math.round(dt / SIM_DT));
    for (let i = 0; i < n; i++) {
      stepVehicle(veh, _input, dt / n, this.map, _ev);
      this.onVehicleStepEvents(veh, _ev);
    }
    if (veh.pendingBlast && veh.onGround) this.explodeVehicle(veh, now);
    // Sentado: el asiento lo pone updateVehicles (placeInSeat); mira hacia donde va
    bot.yaw = veh.heading;
    bot.moveMode = MOVE_MODE.IDLE;
    bot.isSliding = false;
    bot.isCrouching = false;
  }
};
