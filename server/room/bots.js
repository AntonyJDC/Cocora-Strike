// server/room/bots.js
// IA de bots: navegación, visión y toma de decisiones.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import { DOWNED_CRAWL_SPEED } from '../../shared/downed.js';
import {
  SWIM_CONFIG,
  PLAYER_RADIUS,
  PLAYER_EYE_HEIGHT,
  WEAPONS,
  FIREARM_SLOTS,
  HEAVY_WEAPON_IDS,
  THROWABLE_WEAPON_ID,
  EXPLOSIVES,
  BOT_DIFFICULTIES,
  BOT_AI_CONFIG,
  PARACHUTE_CONFIG,
  HEAL_CONFIG,
  healDurationMs,
  DEPLOY_CONFIG,
  computeFallDamage,
  FALL_DAMAGE_CONFIG,
  computeTargetDescentSpeed,
  getRiverCenterWorldX,
  getWaterDepthAt,
  getSwimFloatY,
  isSwimmingAt,
  applyEntitySeparation,
  stepCharacterPhysics,
  senseObstacleAhead,
  hasLineOfSight,
  MOVE_MODE,
  PLAYER_STATE
} from '../../shared/mapData.js';
import { normalizeAngle } from './constants.js';
import { isAlly } from '../../shared/teamMode.js';
import { bodyPoint } from '../../shared/hitbox.js';
import { shieldRaisedWith, SHIELD_FRONT_SPEED } from '../../shared/shield.js';
import { nextNavWaypoint, isFinalNavLeg, NAV_PATHS_PER_TICK, NAV_CORNER_SLOW_M, NAV_CORNER_SPEED } from './botNav.js';
import { BotCrowd } from '../nav/botCrowd.js';

// Armas que un bot empuña y dispara: las de fuego y las pesadas (los lanzables se lanzan aparte)
const BOT_GUN_TYPES = new Set([...FIREARM_SLOTS, ...HEAVY_WEAPON_IDS]);
const BOT_THROW_COOLDOWN_MS = 7000;
const _botEyeVec = { x: 0, y: 0, z: 0 };
const _botTargetProbe = { x: 0, y: 0, z: 0 };
const _botShotOrigin = { x: 0, y: 0, z: 0 };
const _botShotDir = { x: 0, y: 0, z: 0 };
/** Distancias (m) a las que un bot considera lanzar una granada. */
const BOT_GRENADE_MIN_M = 9;
const BOT_GRENADE_MAX_M = 26;
/** Tras perder de vista a un enemigo, durante este tiempo (ms) puede lanzar a su última posición. */
const BOT_GRENADE_LOST_MS = 3000;
const _botAim = { x: 0, y: 0, z: 0 };
/**
 * Dispersión de la puntería de los bots (fracción de la distancia, por la de su dificultad). Con las cápsulas pegadas al
 * cuerpo aciertan lo mismo que antes contra el cilindro ancho (era 0.055).
 */
const BOT_AIM_JITTER = 0.028;
const _steerOut = { yaw: 0, shouldJump: false };
/** Caída que un bot nunca da a propósito (m): casi letal. Las moderadas (un techo de 3 pisos) sí, con su daño. */
const BOT_MAX_VOLUNTARY_DROP_M = FALL_DAMAGE_CONFIG.severeFallHeight * 0.9;
const BOT_LEDGE_PROBE_M = 0.8;
const BOT_LEDGE_PROBE_STEPS = 4;
/** Aterrizaje: intentos para encontrar suelo y altura máxima (m) de lo que haya encima del terreno (techo bajo sí). */
const BOT_LANDING_TRIES = 8;
const BOT_LANDING_MAX_RISE_M = 8;

/** La esquiva local mantiene el lado elegido este tiempo (ms) mientras ese lado siga libre. */
/** Un abatido a la vista cuenta como si estuviera esta distancia más lejos (m). */
const DOWNED_TARGET_PENALTY_M = 1000;

export const WHISKER_KEEP_MS = 600;
const _whiskerOut = { yaw: 0 };

/**
 * Dirección de la esquiva local según las tres sondas (enfrente bloqueada). Sin `memo`, como siempre: el lado libre
 * (o el más despejado). Con `memo` (estado del bot) mantiene el lado elegido WHISKER_KEEP_MS mientras siga libre:
 * contra una esquina las distancias de los dos lados se alternan y sin memoria el bot cambiaba de lado en cada tick.
 * @param {number} desiredYaw
 * @param {{ blocked: boolean, dist: number }} front
 * @param {{ blocked: boolean, dist: number }} left sonda a desiredYaw + 0,7
 * @param {{ blocked: boolean, dist: number }} right sonda a desiredYaw − 0,7
 * @param {{ whiskerSide?: number, whiskerUntil?: number } | null} memo
 * @param {number} now
 */
export function chooseWhiskerYaw(desiredYaw, front, left, right, memo, now) {
  let side;
  const kept = memo && memo.whiskerSide && now < (memo.whiskerUntil || 0) ? memo.whiskerSide : 0;
  if (kept && !(kept > 0 ? left : right).blocked) side = kept;
  else if (!left.blocked && right.blocked) side = 1;
  else if (!right.blocked && left.blocked) side = -1;
  else side = left.dist >= right.dist ? 1 : -1;
  const bothBlocked = left.blocked && right.blocked;
  if (memo && (side !== kept || !kept)) {
    memo.whiskerSide = side;
    memo.whiskerUntil = now + WHISKER_KEEP_MS;
  }
  _whiskerOut.yaw = desiredYaw + side * (bothBlocked ? 1.45 : 0.7);
  return _whiskerOut;
}

export const botsMethods = {
  /**
   * Multitud de Detour (server/nav/botCrowd.js) para la malla de esta partida: una por semilla; al cambiar de malla
   * se destruye la anterior.
   */
  botCrowdFor(nav) {
    if (this._botCrowd && this._botCrowd.nav !== nav) {
      this._botCrowd.destroy();
      this._botCrowd = null;
    }
    if (!this._botCrowd) this._botCrowd = new BotCrowd(nav);
    return this._botCrowd;
  },

  /** Cada tick, tras mover a los jugadores: la multitud avanza y quita los agentes que no se usaron. */
  updateBotCrowd(dt, now = Date.now()) {
    const nav = this.navService?.getNav(this.seed) ?? null;
    if (!nav) return;
    this.botCrowdFor(nav).update(dt, now);
  },

  /**
   * Esquiva local con tres sondas (enfrente, ±0,7 rad). `memo` (el `ai` del bot): recuerda el lado elegido
   * WHISKER_KEEP_MS para no cambiar de lado en cada tick contra una esquina (chooseWhiskerYaw).
   */
  steerWithWhiskers(entity, desiredYaw, lookDist = 3.4, radius = PLAYER_RADIUS, memo = null, now = Date.now()) {
    const front = senseObstacleAhead(this.map, entity.x, entity.y, entity.z, desiredYaw, lookDist, radius);
    if (!front.blocked) {
      _steerOut.yaw = desiredYaw;
      _steerOut.shouldJump = false;
      return _steerOut;
    }
    const left = senseObstacleAhead(this.map, entity.x, entity.y, entity.z, desiredYaw + 0.7, lookDist, radius);
    const right = senseObstacleAhead(this.map, entity.x, entity.y, entity.z, desiredYaw - 0.7, lookDist, radius);
    _steerOut.yaw = chooseWhiskerYaw(desiredYaw, front, left, right, memo, now).yaw;
    _steerOut.shouldJump = front.reason === 'steep' && front.dist < 1.8;
    return _steerOut;
  },

  resolveRiverCrossingWaypoint(x, z, goalX, goalZ) {
    const curRiverX = getRiverCenterWorldX(z);
    const goalRiverX = getRiverCenterWorldX(goalZ);
    const botSide = x - curRiverX;
    const goalSide = goalX - goalRiverX;

    for (const c of this.map.riverCrossings) {
      if (Math.hypot(x - c.x, z - c.z) < 27 && Math.abs(z - c.z) < 4.5) {
        return { x: goalX, z: goalZ };
      }
    }

    if (botSide * goalSide < 0 && Math.abs(botSide) > 6) {
      let bestCross = null;
      let bestScore = Infinity;
      for (const c of this.map.riverCrossings) {
        const score = Math.hypot(c.x - x, c.z - z) + Math.hypot(goalX - c.x, goalZ - c.z) * 0.6;
        if (score < bestScore) {
          bestScore = score;
          bestCross = c;
        }
      }
      if (bestCross) {
        const targetSideOffset = botSide < 0 ? 26 : -26;
        return { x: bestCross.x + targetSideOffset, z: bestCross.z };
      }
    }
    return { x: goalX, z: goalZ };
  },

  /** Presupuesto de rutas de Recast del tick actual (compartido por todos los bots). */
  navBudget() {
    const tick = this.tickCount || 0;
    if (this._navBudgetTick !== tick) {
      this._navBudgetTick = tick;
      this._navBudgetLeft = NAV_PATHS_PER_TICK;
    }
    this._navBudgetObj ??= { spend: () => (this._navBudgetLeft > 0 ? (this._navBudgetLeft--, true) : false) };
    return this._navBudgetObj;
  },

  /**
   * Explosivo de bot contra quien se cubre: a un enemigo a 9-26 m que solo deja ver la cabeza (a cubierto) o, con
   * poca probabilidad, a la vista; o a la última posición de uno que acaba de esconderse. Usa el lanzable que lleve
   * en mano (tiro parabólico de throwExplosive). Los bots fáciles no lo hacen; el lanzamiento a un enemigo a la
   * vista sigue en updateBots.
   */
  maybeThrowBotGrenade(bot, enemy, enemyDist, diffCfg, now, inWater) {
    const ai = bot.ai;
    const cooldown = diffCfg.grenadeCooldownMs || 0;
    // La Claymore no se le tira a nadie (se planta): los bots no la usan (botCanThrow)
    if (cooldown <= 0 || !this.botCanThrow(bot) || inWater || !bot.onGround || bot.healingUntil > now) return;
    if (now < (ai.nextGrenadeAt || 0) || now < (ai.nextThrowAt || 0)) return;
    let target = null;
    if (enemy && enemyDist >= BOT_GRENADE_MIN_M && enemyDist <= BOT_GRENADE_MAX_M) {
      _botShotOrigin.x = bot.x;
      _botShotOrigin.y = bot.y + PLAYER_EYE_HEIGHT;
      _botShotOrigin.z = bot.z;
      _botTargetProbe.x = enemy.x;
      _botTargetProbe.y = enemy.y + this.getParticipantHeight(enemy) * 0.55;
      _botTargetProbe.z = enemy.z;
      const chestVisible = hasLineOfSight(this.map, _botShotOrigin, _botTargetProbe, 0.1);
      if (!chestVisible || Math.random() < 0.004) target = enemy;
    } else if (!enemy && ai.lastSeen && now - ai.lastSeen.at < BOT_GRENADE_LOST_MS) {
      const d = Math.hypot(ai.lastSeen.x - bot.x, ai.lastSeen.z - bot.z);
      if (d >= BOT_GRENADE_MIN_M && d <= BOT_GRENADE_MAX_M && Math.random() < 0.05) target = ai.lastSeen;
    }
    if (!target) return;
    const eye = { x: bot.x, y: bot.y + PLAYER_EYE_HEIGHT, z: bot.z };
    const feet = { x: target.x, y: target.y, z: target.z };
    if (this.throwExplosive(bot, eye, { x: 0, y: 1, z: 0 }, now, feet)) {
      ai.nextGrenadeAt = now + cooldown * (0.7 + Math.random() * 0.6);
      ai.nextThrowAt = now + BOT_THROW_COOLDOWN_MS;
      if (ai.lastSeen) ai.lastSeen.at = 0;
    }
  },

  canBotSeeTarget(bot, other, maxRange, now) {
    const dx = other.x - bot.x;
    const dz = other.z - bot.z;
    const horizDist = Math.hypot(dx, dz);

    let effectiveRange = maxRange;
    if ((other.isCrouching || other.isSliding || other.isProne) && this.map.isConcealedInBush(other.x, other.z)) {
      effectiveRange = Math.min(maxRange, 14);
    }
    if (horizDist > effectiveRange) return false;

    const isAlertedByTarget = bot.lastAlertedById === other.id && now < bot.alertedUntil;
    if (!isAlertedByTarget && horizDist > 6.5) {
      const fwdX = Math.sin(bot.yaw);
      const fwdZ = Math.cos(bot.yaw);
      const cosAng = (dx * fwdX + dz * fwdZ) / (horizDist || 1);
      if (cosAng < -0.3) return false;
    }

    _botEyeVec.x = bot.x;
    _botEyeVec.y = bot.y + PLAYER_EYE_HEIGHT;
    _botEyeVec.z = bot.z;
    const otherHeight = this.getParticipantHeight(other);
    _botTargetProbe.x = other.x;
    _botTargetProbe.y = other.y + otherHeight * 0.62;
    _botTargetProbe.z = other.z;
    // El humo de una granada tapa la visión
    if (this.isLineBlockedBySmoke?.(_botEyeVec, _botTargetProbe)) return false;
    if (hasLineOfSight(this.map, _botEyeVec, _botTargetProbe, 0.1)) {
      return true;
    }
    _botTargetProbe.y = other.y + otherHeight * 0.88;
    return hasLineOfSight(this.map, _botEyeVec, _botTargetProbe, 0.1);
  },

  /**
   * Punto de aterrizaje de un bot: cerca de un lugar de interés y en suelo, no sobre una estructura alta (la copa del
   * árbol de Navidad de la plaza, un techo alto): de ahí solo bajaba tirándose al vacío y moría de la caída.
   */
  pickBotLandingPoint(bot = null) {
    // Modo Equipos: en la base de su bando (dentro de la zona), no en cualquier pueblo del valle
    const tm = this.teamMatch;
    const base = tm?.bases[bot?.team];
    if (base) {
      const spread = Math.min(12, tm.zone.radius * 0.25);
      for (let i = 0; i < BOT_LANDING_TRIES; i++) {
        const pt = { x: base.x + (Math.random() - 0.5) * 2 * spread, z: base.z + (Math.random() - 0.5) * 2 * spread };
        const ground = this.map.getTerrainHeightAt(pt.x, pt.z);
        if (this.map.getTopSolidY(pt.x, pt.z) - ground <= BOT_LANDING_MAX_RISE_M && getWaterDepthAt(this.map, pt.x, pt.z) < 0.3) return pt;
      }
      return { x: base.x, z: base.z };
    }
    const marks = this.map.landmarks;
    let pt = null;
    for (let i = 0; i < BOT_LANDING_TRIES; i++) {
      const poi = marks[Math.floor(Math.random() * marks.length)];
      pt = { x: poi.x + (Math.random() - 0.5) * 60, z: poi.z + (Math.random() - 0.5) * 60 };
      if (this.map.getTopSolidY(pt.x, pt.z) - this.map.getTerrainHeightAt(pt.x, pt.z) <= BOT_LANDING_MAX_RISE_M) return pt;
    }
    return pt;
  },

  /** Bot abatido: se arrastra hacia el compañero en pie más cercano para que lo levante. */
  updateDownedBot(bot, dt, allParticipants) {
    let ally = null;
    let dist = Infinity;
    for (const p of allParticipants) {
      if (p === bot || !p.alive || p.downed || p.spectating || !isAlly(bot, p)) continue;
      const d = Math.hypot(p.x - bot.x, p.z - bot.z);
      if (d < dist) {
        ally = p;
        dist = d;
      }
    }
    const beingRevived = allParticipants.some((p) => p.reviving?.targetId === bot.id);
    const speed = ally && dist > 1.4 && !beingRevived ? DOWNED_CRAWL_SPEED : 0;
    if (speed > 0) bot.yaw = Math.atan2(ally.x - bot.x, ally.z - bot.z);
    const prevX = bot.x;
    const prevZ = bot.z;
    stepCharacterPhysics(this.map, bot, Math.sin(bot.yaw) * speed, Math.cos(bot.yaw) * speed, dt, 22, PLAYER_RADIUS, this.getParticipantHeight(bot));
    bot.isSwimming = isSwimmingAt(this.map, bot.x, bot.y, bot.z);
    bot.adsHeld = false;
    const moved = Math.hypot(bot.x - prevX, bot.z - prevZ) > 0.005;
    if (moved) bot.animWalk += dt * 6;
    bot.moveMode = moved ? MOVE_MODE.PRONE_CRAWL : MOVE_MODE.PRONE_IDLE;
  },

  updateBot(bot, dt, now, allParticipants) {
    const ai = bot.ai;
    if (!ai) return;
    const diffCfg = BOT_DIFFICULTIES[this.botDifficulty] || BOT_DIFFICULTIES.easy;

    if (bot.state === PLAYER_STATE.PLANE) {
      if (this.plane && this.plane.elapsed >= ai.jumpDelay) {
        this.handlePlayerJump(bot.id);
        ai.targetPoint = this.pickBotLandingPoint(bot);
      }
      return;
    }

    if (bot.state === PLAYER_STATE.SKYDIVING || bot.state === PLAYER_STATE.PARACHUTING) {
      // Sin destino (expulsado al final de la ruta): uno nuevo; antes iba al centro, la copa del árbol de Navidad
      ai.targetPoint ??= this.pickBotLandingPoint(bot);
      const tx = ai.targetPoint.x;
      const tz = ai.targetPoint.z;
      const dx = tx - bot.x;
      const dz = tz - bot.z;
      const d = Math.hypot(dx, dz) || 1;
      const hSpeed =
        bot.state === PLAYER_STATE.SKYDIVING
          ? PARACHUTE_CONFIG.freefallHorizontalSpeed * 0.85
          : PARACHUTE_CONFIG.canopyHorizontalSpeed * 0.85;

      bot.yaw = Math.atan2(dx, dz);
      stepCharacterPhysics(this.map, bot, (dx / d) * hSpeed, (dz / d) * hSpeed, dt, 0);

      const targetDescent = computeTargetDescentSpeed(bot.jumpAltitude || PARACHUTE_CONFIG.planeHeightAboveValley, bot.state, 0);
      const currentDesc = Math.max(0, -bot.vy);
      const accel =
        bot.state === PLAYER_STATE.PARACHUTING
          ? PARACHUTE_CONFIG.canopyOpenDecel
          : PARACHUTE_CONFIG.freefallGravityAccel;
      const nextDesc =
        currentDesc < targetDescent
          ? Math.min(targetDescent, currentDesc + accel * dt)
          : Math.max(targetDescent, currentDesc - accel * dt);

      bot.vy = -nextDesc;
      bot.y += bot.vy * dt;
      bot.moveMode = MOVE_MODE.FALL;

      const supportY = this.map.getFloorBelowY(bot.x, bot.y + 1.2, bot.z);
      if (bot.state === PLAYER_STATE.SKYDIVING && bot.y - supportY <= PARACHUTE_CONFIG.autoDeployHeight) {
        bot.state = PLAYER_STATE.PARACHUTING;
        bot.fallPeakY = bot.y;
      }
      if (bot.y <= supportY + 0.16) {
        bot.y = supportY;
        bot.vy = 0;
        bot.onGround = true;
        bot.state = PLAYER_STATE.GROUND;
        bot.fallPeakY = supportY;
        bot.moveMode = MOVE_MODE.IDLE;
        ai.stuckRefX = bot.x;
        ai.stuckRefZ = bot.z;
        ai.stuckTimer = 0;
      }
      return;
    }

    if (bot.downed) {
      this.updateDownedBot(bot, dt, allParticipants);
      return;
    }

    // Conduciendo (o de pasajero): botTactics.js
    if (bot.state === PLAYER_STATE.VEHICLE) {
      this.updateBotDriving(bot, dt, now, allParticipants);
      return;
    }

    if (bot.healingUntil <= 0 && bot.onGround) {
      // Consultar puertas cercanas mediante la grilla espacial (tag === 'door') en vez de iterar doorsById completo
      this.openNearbyClosedDoorsForEntity(bot);
      const wantsHeal = (bot.hp < 60 && bot.medkits > 0) || (bot.hp < 75 && bot.bandages > 0);
      // Con un enemigo visto hace poco, primero a cubierto (botTactics.js: ai.coverGoal); mientras, no se cura
      const readyToHeal = wantsHeal && this.botReadyToHeal(bot, now);
      if (!readyToHeal) {
        if (!wantsHeal) {
          ai.coverGoal = null;
          ai.coverUntil = 0;
        }
      } else if (bot.hp < 60 && bot.medkits > 0) {
        bot.healingItem = 'medkit';
        bot.healingUntil = now + healDurationMs('medkit');
      } else if (bot.hp < 75 && bot.bandages > 0) {
        bot.healingItem = 'bandage';
        bot.healingUntil = now + healDurationMs('bandage');
      }
    }

    // Selección de objetivo y raycasts LOS escalonados por bot a 8 Hz (BOT_AI_CONFIG.visionIntervalMs)
    let nearestEnemy = null;
    let nearestEnemyDist = diffCfg.visionRange;
    if (now >= (ai.nextVisionCheckAt || 0)) {
      ai.nextVisionCheckAt = now + BOT_AI_CONFIG.visionIntervalMs;
      let bestScore = Infinity;
      for (let i = 0; i < allParticipants.length; i++) {
        const other = allParticipants[i];
        if (other.id === bot.id || !other.alive || other.state === PLAYER_STATE.PLANE || other.spectating) continue;
        if (isAlly(bot, other)) continue; // modo Equipos: a los compañeros no se les dispara
        const d = Math.hypot(other.x - bot.x, other.z - bot.z);
        // Primero los que están en pie; a un abatido se le remata cuando no hay otro a la vista
        const score = other.downed ? d + DOWNED_TARGET_PENALTY_M : d;
        if (score < bestScore && d < diffCfg.visionRange && this.canBotSeeTarget(bot, other, diffCfg.visionRange, now)) {
          nearestEnemy = other;
          nearestEnemyDist = d;
          bestScore = score;
        }
      }
      ai.cachedTargetId = nearestEnemy ? nearestEnemy.id : null;
    } else if (ai.cachedTargetId) {
      const cached = this.players.get(ai.cachedTargetId);
      if (cached && cached.alive && cached.state !== PLAYER_STATE.PLANE && !cached.spectating) {
        const d = Math.hypot(cached.x - bot.x, cached.z - bot.z);
        if (d <= diffCfg.visionRange) {
          nearestEnemy = cached;
          nearestEnemyDist = d;
        } else {
          ai.cachedTargetId = null;
        }
      } else {
        ai.cachedTargetId = null;
      }
    }

    if (nearestEnemy) {
      // Última posición vista (para lanzar una granada si se esconde)
      ai.lastSeen ??= { x: 0, y: 0, z: 0, at: 0 };
      ai.lastSeen.x = nearestEnemy.x;
      ai.lastSeen.y = nearestEnemy.y;
      ai.lastSeen.z = nearestEnemy.z;
      ai.lastSeen.at = now;
      if (ai.spottedTargetId !== nearestEnemy.id) {
        ai.spottedTargetId = nearestEnemy.id;
        ai.spottedSince = now;
      }
    } else {
      ai.spottedTargetId = null;
    }

    bot.adsHeld = Boolean(nearestEnemy) && bot.equipped !== 'fists'; // se le ve apuntando, no en guardia baja

    // Una granada cerca: a correr (botTactics.js)
    this.botDodgeExplosives(bot, now);
    if (ai.coverGoal && bot.healingUntil > now) {
      ai.coverGoal = null;
      ai.coverUntil = 0;
    }
    if (nearestEnemy && ai.vehicleTrip && !ai.vehicleTrip.drivingSince) ai.vehicleTrip = null;

    const distToStormCenter = Math.hypot(bot.x - this.storm.centerX, bot.z - this.storm.centerZ);
    const outsideSafe = distToStormCenter > Math.max(14, this.storm.radius * 0.84);

    let desiredGoal = null;
    let moveSpeed = 5.6;

    if (now < ai.evadeUntil) {
      desiredGoal = {
        x: bot.x + Math.sin(ai.evadeYaw) * 12,
        z: bot.z + Math.cos(ai.evadeYaw) * 12
      };
      moveSpeed = 7.8;
    } else if (ai.coverGoal) {
      // Herido: corre a donde el enemigo no lo ve para curarse
      desiredGoal = ai.coverGoal;
      moveSpeed = 7.6;
    } else if (outsideSafe) {
      desiredGoal = this.resolveRiverCrossingWaypoint(bot.x, bot.z, this.storm.centerX, this.storm.centerZ);
      moveSpeed = 8.0;
    } else if (bot.equipped === 'fists' || bot.hp < 55 || bot.reserveAmmo < 12) {
      let bestLoot = null;
      let bestDist = 85;
      for (const item of this.loot.values()) {
        if (Math.abs(item.y - bot.y) > 4.0) continue; // Priorizar suministros accesibles en su nivel actual
        if (item.type === 'gift' && item.opened) continue; // regalo ya abierto: solo decorado
        // La distancia antes que el contenido: casi todo lo del mapa está más lejos que lo mejor encontrado
        const d = Math.hypot(item.x - bot.x, item.z - bot.z);
        if (d >= bestDist) continue;
        // Caja militar o regalo: cuenta lo que lleva dentro (y solo se va a por ella si le sirve, para no quedarse
        // rondando una caja con lo que ya no puede cargar)
        const isCrate = item.type === 'crate' || item.type === 'gift';
        const has = (pred) =>
          item.type === 'crate'
            ? item.contents.some(pred)
            : item.type === 'gift'
            ? item.contents.some((e) => pred({ kind: e.type, type: e.type }))
            : pred({ kind: item.type, type: item.type });
        const isGun = has((e) => BOT_GUN_TYPES.has(e.type));
        const wantsWeapon = bot.equipped === 'fists' && isGun;
        const wantsHeal =
          bot.hp < 65 &&
          ((has((e) => e.kind === 'medkit') && bot.medkits < 3) || (has((e) => e.kind === 'bandage') && bot.bandages < 5));
        const wantsAmmo = bot.reserveAmmo < 15 && has((e) => e.kind === 'ammo');
        if (!wantsWeapon && !wantsHeal && !wantsAmmo && (nearestEnemy || isCrate)) continue;
        bestDist = d;
        bestLoot = item;
      }
      if (bestLoot) {
        desiredGoal = this.resolveRiverCrossingWaypoint(bot.x, bot.z, bestLoot.x, bestLoot.z);
        moveSpeed = 7.4;
      }
    } else if (!nearestEnemy) {
      // Sin enemigos a la vista: explosivos (si no lleva) y armas pesadas que no tenga, si están cerca
      const hasThrowables = Object.values(bot.throwables || {}).some((n) => n > 0);
      let bestLoot = null;
      let bestDist = 45;
      for (const item of this.loot.values()) {
        if (Math.abs(item.y - bot.y) > 4.0) continue;
        if (item.type === 'gift' && item.opened) continue;
        const d = Math.hypot(item.x - bot.x, item.z - bot.z);
        if (d >= bestDist) continue;
        // En un regalo cuenta lo que trae dentro
        const types = item.type === 'gift' ? item.contents.map((e) => e.type) : [item.type];
        const wants = types.some(
          (t) => (t === THROWABLE_WEAPON_ID && !hasThrowables) || (HEAVY_WEAPON_IDS.includes(t) && !bot.weapons[t]?.unlocked)
        );
        if (!wants) continue;
        bestDist = d;
        bestLoot = item;
      }
      if (bestLoot) {
        desiredGoal = this.resolveRiverCrossingWaypoint(bot.x, bot.z, bestLoot.x, bestLoot.z);
        moveSpeed = 7.0;
      }
    }

    if (!desiredGoal && nearestEnemy) {
      const desiredRange =
        bot.equipped === 'fists'
          ? 1.8
          : bot.equipped === 'shotgun'
          ? 11
          : bot.equipped === 'revolver'
          ? 18
          : bot.equipped === 'assault_rifle'
          ? 28
          : bot.equipped === 'sniper'
          ? 48
          : bot.equipped === 'mortar_60mm' || bot.equipped === 'tatuco'
          ? 55
          : bot.equipped === 'hmg_m2'
          ? 36
          : bot.equipped === 'javelin'
          ? 50
          : bot.equipped === 'rocket_launcher' || bot.equipped === 'lmg_m60'
          ? 30
          : 24;
      if (nearestEnemyDist > desiredRange + 5) {
        desiredGoal = this.resolveRiverCrossingWaypoint(bot.x, bot.z, nearestEnemy.x, nearestEnemy.z);
        moveSpeed = 7.2;
      } else {
        if (now > ai.nextDecisionAt) {
          ai.strafeDir = Math.random() < 0.5 ? -1 : 1;
          ai.nextDecisionAt = now + 950 + Math.random() * 900;
        }
        const dx = nearestEnemy.x - bot.x;
        const dz = nearestEnemy.z - bot.z;
        const len = Math.hypot(dx, dz) || 1;
        desiredGoal = {
          x: bot.x + (-dz / len) * ai.strafeDir * 8,
          z: bot.z + (dx / len) * ai.strafeDir * 8
        };
        moveSpeed = 5.2;
      }
    }

    // Modo Equipos sin enemigos a la vista: revivir a un compañero caído (antes que buscar botín) o, si no tiene
    // otra cosa que hacer, ir a buscar al otro bando
    let reviveArrive = null;
    if (!nearestEnemy && this.teamMatch && !outsideSafe) {
      const teamGoal = this.botTeamGoal(bot);
      if (teamGoal && (teamGoal.kind === 'revive' || !desiredGoal)) {
        desiredGoal = teamGoal.goal;
        moveSpeed = teamGoal.speed;
        reviveArrive = teamGoal.arrive || null;
      }
    } else if (nearestEnemy) {
      if (bot.reviving) this.cancelRevive(bot);
      // Un enemigo interrumpe el acercamiento: al volver, la espera de "atascado junto al cuerpo" empieza de cero
      if (ai.reviveNearId) {
        ai.reviveNearId = null;
        ai.reviveNearSince = 0;
      }
    }

    // Viaje largo sin enemigos a la vista: a por un vehículo libre cercano y subirse (botTactics.js)
    if (!nearestEnemy && now >= ai.evadeUntil && !ai.coverGoal && !reviveArrive && !bot.reviving) {
      if (!ai.vehicleTrip && (outsideSafe || !desiredGoal)) this.botPlanVehicleTrip(bot, now, outsideSafe);
      const vehGoal = this.botSeekVehicle(bot, now, nearestEnemy);
      if (bot.state === PLAYER_STATE.VEHICLE) return; // se acaba de subir
      if (vehGoal) {
        desiredGoal = vehGoal;
        moveSpeed = 7.4;
      }
    }

    if (!desiredGoal) {
      if (now > ai.nextDecisionAt) {
        const toCenter = Math.atan2(this.storm.centerX - bot.x, this.storm.centerZ - bot.z);
        ai.wanderAngle = toCenter + (Math.random() - 0.5) * 1.9;
        ai.nextDecisionAt = now + 2200 + Math.random() * 2000;
      }
      desiredGoal = this.resolveRiverCrossingWaypoint(
        bot.x,
        bot.z,
        bot.x + Math.sin(ai.wanderAngle) * 24,
        bot.z + Math.cos(ai.wanderAngle) * 24
      );
      moveSpeed = 5.4;
    }

    // Mortero, tatuco o M2 con un enemigo a tiro: se queda quieto y emplazado (como el jugador) y no dispara hasta montarlo
    const deploySpec = WEAPONS[bot.equipped]?.deploy ? WEAPONS[bot.equipped] : null;
    const botDeploy = Boolean(
      deploySpec && nearestEnemy && bot.onGround && !bot.isSwimming && !outsideSafe && now >= ai.evadeUntil &&
        nearestEnemyDist >= (deploySpec.minRange || 0) && nearestEnemyDist <= deploySpec.range * 0.9
    );
    ai.deployT = botDeploy ? (ai.deployT || 0) + dt : 0;
    if (botDeploy) {
      desiredGoal = { x: bot.x, z: bot.z };
      moveSpeed = 0;
    }

    // Con malla y en tierra firme: Detour Crowd (server/nav/botCrowd.js) da la dirección y la velocidad, rodeando paredes
    // y a los demás bots sin los bandazos de los bigotes. Sin malla (o en el agua): ruta a esquinas + bigotes
    const nav = this.navService?.getNav(this.seed) ?? null;
    const botInSwimWater = isSwimmingAt(this.map, bot.x, bot.y, bot.z);
    const goalY = this.map.getTerrainHeightAt(desiredGoal.x, desiredGoal.z);
    const crowd = nav && !botInSwimWater && moveSpeed > 0 ? this.botCrowdFor(nav) : null;
    if (crowd && reviveArrive && reviveArrive.dist <= reviveArrive.within) moveSpeed = Math.min(moveSpeed, reviveArrive.speed);
    const crowdSteer = crowd ? crowd.steer(bot, { x: desiredGoal.x, y: goalY, z: desiredGoal.z }, moveSpeed, now) : null;
    const waypoint = nav && !crowdSteer ? nextNavWaypoint(ai, bot, desiredGoal, now, nav, goalY, this.navBudget()) : null;
    const steerGoal = waypoint || desiredGoal;
    // Revivir: frena al llegar al cuerpo solo en el último tramo de la ruta (no por la distancia en línea recta a través
    // de una pared)
    if (!crowdSteer && reviveArrive && isFinalNavLeg(ai, waypoint, desiredGoal) && reviveArrive.dist <= reviveArrive.within) {
      moveSpeed = Math.min(moveSpeed, reviveArrive.speed);
    }
    // Frena al llegar a una esquina de la ruta (giro) para no pasarse ni cortar por el borde de una escalera
    if (waypoint && waypoint !== desiredGoal && Math.hypot(waypoint.x - bot.x, waypoint.z - bot.z) < NAV_CORNER_SLOW_M) {
      moveSpeed = Math.min(moveSpeed, NAV_CORNER_SPEED);
    }
    const desiredYaw = crowdSteer ? crowdSteer.yaw : Math.atan2(steerGoal.x - bot.x, steerGoal.z - bot.z);
    if (crowdSteer) moveSpeed = crowdSteer.speed;
    // Si el bot tiene poco aliento en la laguna o el río, prioriza salir suavemente hacia la orilla más cercana
    let targetYaw = desiredYaw;
    if (botInSwimWater && (bot.breath ?? 100) < 55) {
      const riverCenter = getRiverCenterWorldX(bot.z);
      const escapeSide = bot.x >= riverCenter ? 1 : -1;
      targetYaw = Math.atan2(escapeSide * 48, 0);
    }
    // Con ruta de la malla los obstáculos ya están rodeados: los bigotes solo miran hasta la próxima esquina (con 3.4 m
    // detectaban paredes de más allá y desviaban al bot en pisos y pasillos estrechos)
    const lookDist = waypoint ? Math.max(0.8, Math.min(1.6, Math.hypot(waypoint.x - bot.x, waypoint.z - bot.z))) : 3.4;
    let moveYaw = targetYaw;
    let shouldJump = false;
    if (crowdSteer?.blocked) {
      // Algo que no está en la malla lo frena (valla, puerta, otro jugador): esquiva local hacia donde va la multitud
      const steered = this.steerWithWhiskers(bot, crowdSteer.yaw, 1.6, PLAYER_RADIUS, ai, now);
      moveYaw = steered.yaw;
      shouldJump = steered.shouldJump;
    } else if (crowdSteer) {
      // La multitud ya rodea los obstáculos: solo se mira enfrente para saltar un escalón alto (Detour no salta)
      const front = moveSpeed > 0.5 ? senseObstacleAhead(this.map, bot.x, bot.y, bot.z, moveYaw, 1.8, PLAYER_RADIUS) : null;
      if (front?.reason === 'drop') {
        // Fuera de la malla (aterrizó en un techo o en el árbol de Navidad): no se tira al vacío
        const steered = this.steerWithWhiskers(bot, crowdSteer.yaw, 1.8, PLAYER_RADIUS, ai, now);
        moveYaw = steered.yaw;
      } else {
        shouldJump = Boolean(front?.blocked && front.reason === 'steep' && front.dist < 1.8);
      }
    } else {
      const steered = this.steerWithWhiskers(bot, targetYaw, lookDist, PLAYER_RADIUS, ai, now);
      moveYaw = steered.yaw;
      shouldJump = steered.shouldJump;
    }

    if (shouldJump && bot.onGround && !botInSwimWater) {
      bot.vy = 7.6;
      bot.onGround = false;
      bot.fallPeakY = bot.y;
    }

    if (
      this.botDifficulty === 'hard' &&
      bot.onGround &&
      !botInSwimWater &&
      moveSpeed > 7.0 &&
      now > ai.nextSlideAllowedAt &&
      nearestEnemy &&
      Math.random() < 0.02
    ) {
      ai.slideUntil = now + 850;
      ai.nextSlideAllowedAt = now + 4500;
    }
    bot.isSliding = !botInSwimWater && bot.healingUntil <= now && now < ai.slideUntil && bot.onGround;
    if (botInSwimWater) {
      moveSpeed = moveSpeed > 6.5 ? SWIM_CONFIG.swimSprintSpeed : SWIM_CONFIG.swimSpeed;
    } else if (bot.isSliding) {
      moveSpeed = 10.5;
    }
    if (bot.healingUntil > now) moveSpeed *= HEAL_CONFIG.moveSpeedMult || 0.45;
    else if (bot.shield > 0 && !bot.isProne && shieldRaisedWith(bot.equipped)) moveSpeed *= SHIELD_FRONT_SPEED;

    // Borde de un precipicio (la copa del árbol de Navidad, un barranco): ni la esquiva ni el salto de «atascado» lo
    // llevan al vacío; antes, rodeado de bordes, saltaba hacia uno y se mataba
    if (!botInSwimWater && moveSpeed > 0) {
      const ref = bot.onGround ? bot.y : Math.max(bot.y, bot.fallPeakY ?? bot.y);
      // Varios puntos del paso: las gradas y la escalera del árbol tienen huecos entre un tramo y otro
      for (let s = 1; s <= BOT_LEDGE_PROBE_STEPS; s++) {
        const d = (s / BOT_LEDGE_PROBE_STEPS) * BOT_LEDGE_PROBE_M;
        const px = bot.x + Math.sin(moveYaw) * d;
        const pz = bot.z + Math.cos(moveYaw) * d;
        const below = this.map.getFloorBelowY(px, bot.y + 1.0, pz);
        if (ref - below > BOT_MAX_VOLUNTARY_DROP_M && getWaterDepthAt(this.map, px, pz) <= SWIM_CONFIG.swimDepth) {
          moveSpeed = 0;
          break;
        }
      }
    }

    const prevX = bot.x;
    const prevZ = bot.z;
    const wasOnGround = bot.onGround;
    const effH = this.getParticipantHeight(bot);

    stepCharacterPhysics(
      this.map,
      bot,
      Math.sin(moveYaw) * moveSpeed,
      Math.cos(moveYaw) * moveSpeed,
      dt,
      botInSwimWater ? 0 : 22,
      PLAYER_RADIUS,
      effH
    );
    applyEntitySeparation(bot, allParticipants, PLAYER_RADIUS, dt, this.map);
    if (botInSwimWater) {
      bot.y = getSwimFloatY(this.map, bot.x, bot.z);
      bot.vy = 0;
      bot.onGround = true;
    }

    if (!bot.onGround) {
      bot.fallPeakY = wasOnGround ? bot.y : Math.max(bot.fallPeakY, bot.y);
    } else if (!wasOnGround) {
      const waterDepth = getWaterDepthAt(this.map, bot.x, bot.z);
      const fallDmg = waterDepth > SWIM_CONFIG.swimDepth ? 0 : computeFallDamage(bot.fallPeakY - bot.y);
      bot.fallPeakY = bot.y;
      if (fallDmg > 0) this.damagePlayer(bot, fallDmg, null, 'fall', false);
    } else {
      bot.fallPeakY = bot.y;
    }

    // Lanzador sin munición propia: cambia a la mejor arma que tenga
    const eqSpec = WEAPONS[bot.equipped];
    const eqState = bot.weapons?.[bot.equipped];
    if (eqSpec?.ownReserve && eqState && eqState.mag <= 0 && (eqState.reserve || 0) <= 0 && bot.reloadingUntil <= now) {
      let best = 'fists';
      for (const id of BOT_GUN_TYPES) {
        const ws = bot.weapons?.[id];
        if (!ws?.unlocked || id === bot.equipped) continue;
        if (WEAPONS[id].ownReserve && ws.mag + (ws.reserve || 0) <= 0) continue;
        if (best === 'fists' || WEAPONS[id].damage > WEAPONS[best].damage) best = id;
      }
      bot.equipped = best;
    }
    // Con escudo y un enemigo cerca: saca la pistola para llevarlo levantado (botTactics.js)
    this.botShieldWeapon(bot, nearestEnemy, nearestEnemyDist, now);
    this.maybeThrowBotGrenade(bot, nearestEnemy, nearestEnemyDist, diffCfg, now, botInSwimWater);

    if (nearestEnemy && bot.alive && !botInSwimWater && !bot.isSwimming && bot.healingUntil <= now) {
      bot.yaw = Math.atan2(nearestEnemy.x - bot.x, nearestEnemy.z - bot.z);
      const reacted = now - ai.spottedSince >= diffCfg.reactionMs;
      const pauseOver = now >= ai.nextBurstAllowedAt;

      if (reacted && pauseOver && Math.random() < diffCfg.fireChance) {
        const wSpec = WEAPONS[bot.equipped];
        // Al pecho de verdad, en la postura que tenga (shared/hitbox.js)
        bodyPoint(nearestEnemy, 'chest', _botAim);
        const aimTargetY = _botAim.y;
        _botShotOrigin.x = bot.x;
        _botShotOrigin.y = bot.y + PLAYER_EYE_HEIGHT;
        _botShotOrigin.z = bot.z;
        _botTargetProbe.x = _botAim.x;
        _botTargetProbe.y = aimTargetY;
        _botTargetProbe.z = _botAim.z;
        const clearShot = hasLineOfSight(this.map, _botShotOrigin, _botTargetProbe, 0.1);
        const enemyFeet = { x: nearestEnemy.x, y: nearestEnemy.y, z: nearestEnemy.z };
        const canThrow =
          this.botCanThrow(bot) &&
          nearestEnemyDist > 9 &&
          nearestEnemyDist < 30 &&
          now >= (ai.nextThrowAt || 0) &&
          Math.random() < 0.2;

        if (canThrow) {
          // Granada o explosivo con tiro parabólico hacia los pies del enemigo
          ai.nextThrowAt = now + BOT_THROW_COOLDOWN_MS;
          this.throwExplosive(bot, _botShotOrigin, { x: 0, y: 1, z: 0 }, now, enemyFeet);
        } else if (
          wSpec && wSpec.projectile && nearestEnemyDist <= wSpec.range * 0.9 && (clearShot || EXPLOSIVES[wSpec.projectile]?.lob) &&
          (!wSpec.deploy || (ai.deployT || 0) >= DEPLOY_CONFIG.setupSec)
        ) {
          // Lanzacohetes y morteros: el mortero dispara por encima de obstáculos al punto del enemigo
          _botShotDir.x = nearestEnemy.x - _botShotOrigin.x;
          _botShotDir.y = aimTargetY - _botShotOrigin.y;
          _botShotDir.z = nearestEnemy.z - _botShotOrigin.z;
          this.executeAuthoritativeShot(bot, _botShotOrigin, _botShotDir, bot.equipped, diffCfg.damageMult, null, enemyFeet);
          ai.nextBurstAllowedAt = now + diffCfg.burstPauseMs * 2;
        } else if (wSpec && clearShot && nearestEnemyDist <= wSpec.range * 0.85 && (!wSpec.deploy || (ai.deployT || 0) >= DEPLOY_CONFIG.setupSec)) {
          const baseJitter = BOT_AIM_JITTER * diffCfg.spreadMult;
          _botShotDir.x = _botAim.x - _botShotOrigin.x + (Math.random() - 0.5) * baseJitter * nearestEnemyDist;
          _botShotDir.y = aimTargetY - _botShotOrigin.y + (Math.random() - 0.5) * baseJitter * nearestEnemyDist;
          _botShotDir.z = _botAim.z - _botShotOrigin.z + (Math.random() - 0.5) * baseJitter * nearestEnemyDist;
          this.executeAuthoritativeShot(bot, _botShotOrigin, _botShotDir, bot.equipped, diffCfg.damageMult);

          if (Math.random() < 0.35) {
            ai.nextBurstAllowedAt = now + diffCfg.burstPauseMs;
          }
        }
      }
    } else {
      bot.yaw = normalizeAngle(bot.yaw + normalizeAngle(moveYaw - bot.yaw) * Math.min(1, dt * 10));
    }

    // Emplazado no está atascado: quieto a propósito
    if (botDeploy) {
      ai.stuckTimer = 0;
      ai.stuckRefX = bot.x;
      ai.stuckRefZ = bot.z;
    }
    ai.stuckTimer += dt;
    if (ai.stuckTimer >= 1.2) {
      const netAdvance = Math.hypot(bot.x - ai.stuckRefX, bot.z - ai.stuckRefZ);
      if (netAdvance < 0.45) {
        if (bot.onGround) {
          bot.vy = 7.8;
          bot.onGround = false;
          bot.fallPeakY = bot.y;
        }
        const sign = Math.random() < 0.5 ? 1 : -1;
        ai.evadeYaw = normalizeAngle(moveYaw + (0.5 + Math.random() * 0.25) * Math.PI * sign);
        ai.evadeUntil = now + 1200;
        ai.wanderAngle = ai.evadeYaw;
      }
      ai.stuckRefX = bot.x;
      ai.stuckRefZ = bot.z;
      ai.stuckTimer = 0;
      if (netAdvance < 0.45) ai.navRepathAt = 0; // atascado: ruta nueva en el próximo tick
    }

    const movedStep = Math.hypot(bot.x - prevX, bot.z - prevZ);
    bot.animWalk = movedStep > 0.01 ? bot.animWalk + dt * (moveSpeed > 6.5 ? 12 : 8.5) : bot.animWalk;
    bot.moveMode = botDeploy && bot.onGround
      ? MOVE_MODE.DEPLOYED
      : bot.isSliding
      ? MOVE_MODE.SLIDE
      : !bot.onGround
      ? bot.vy > 0.6
        ? MOVE_MODE.JUMP
        : MOVE_MODE.FALL
      : movedStep > 0.01
      ? moveSpeed > 6.5
        ? MOVE_MODE.SPRINT
        : MOVE_MODE.WALK
      : MOVE_MODE.IDLE;
  }
};
