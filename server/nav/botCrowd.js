// server/nav/botCrowd.js
// Movimiento de los bots con Detour Crowd (docs/superpowers/specs/2026-12-11-bots-detour-crowd-design.md).
// Cada bot en tierra es un agente de una multitud sobre la malla de la partida: Detour mantiene su corredor de ruta,
// esquiva a los otros bots y nunca sale de la zona caminable. La física del servidor sigue mandando sobre la posición:
// el bot camina hacia un «cebo» (posición del agente + su velocidad × CROWD_LEAD_S) y, si se separa mucho de su agente
// (empujón, atropello, caída), el agente se teletransporta al bot.

import { Crowd } from '@recast-navigation/core';
import { PLAYER_RADIUS } from '../../shared/config.js';

/** El bot apunta a la posición del agente adelantada este tiempo (s). */
export const CROWD_LEAD_S = 0.3;
/** Separación bot-agente (m) a partir de la cual el agente se teletransporta al bot: horizontal y vertical. */
export const CROWD_DRIFT_M = 1;
export const CROWD_DRIFT_Y = 1.5;
/** Nuevo objetivo para el agente si el del bot se movió más que esto (m) o pasó este tiempo (ms). */
export const CROWD_RETARGET_M = 4;
export const CROWD_RETARGET_MS = 3000;
/**
 * Bloqueo: si durante este número de ticks seguidos el bot avanza menos del 25 % de lo que se le pidió (algo que no
 * está en la malla lo frena: una valla, una puerta, otro jugador), se avisa durante CROWD_BLOCKED_MS para que esquive
 * con su sonda local y el agente vuelve a donde está el bot (replanifica desde ahí).
 */
export const CROWD_STUCK_TICKS = 8;
export const CROWD_BLOCKED_MS = 900;
/**
 * Si se bloquea CROWD_GIVEUP_STREAK veces seguidas (cada una antes de CROWD_STREAK_MS de la anterior), deja la
 * multitud durante CROWD_GIVEUP_MS: la malla dice que puede pasar y la física no (un escalón más alto de lo que sube el
 * bot, una baranda), así que usa su ruta de siempre un rato.
 */
export const CROWD_GIVEUP_STREAK = 3;
export const CROWD_STREAK_MS = 3000;
export const CROWD_GIVEUP_MS = 3000;
/**
 * Agente parado (< 0,2 m/s) a más de CROWD_IDLE_FAR_M del objetivo durante CROWD_IDLE_TICKS ticks: el objetivo no se
 * alcanza por la malla (otra isla, fuera de ella). Deja la multitud CROWD_GIVEUP_MS y usa su ruta de siempre (recto
 * con la esquiva local), como antes de la multitud.
 */
export const CROWD_IDLE_FAR_M = 2;
export const CROWD_IDLE_TICKS = 10;
/** Agentes como máximo (bots de una partida, con margen). */
export const CROWD_MAX_AGENTS = 48;

const AGENT_PARAMS = Object.freeze({
  radius: PLAYER_RADIUS,
  height: 1.8,
  maxAcceleration: 30,
  maxSpeed: 6,
  collisionQueryRange: 3,
  pathOptimizationRange: 12,
  separationWeight: 2
});

/** DT_CROWDAGENT_STATE_INVALID: el agente no está sobre ningún polígono de la malla. */
const AGENT_STATE_INVALID = 0;
/** Estado del objetivo del agente (DT_CROWDAGENT_TARGET_*): falló o tiene ruta (no está pidiéndola ni esperándola). */
const TARGET_NONE = 0;
const TARGET_FAILED = 1;
const TARGET_VALID = 2;

/** ¿El agente quedó lejos del bot al colocarlo (el bot no está sobre la malla)? */
function offMesh(agent, bot) {
  if (agent.state() === AGENT_STATE_INVALID) return true;
  const p = agent.position();
  return Math.hypot(p.x - bot.x, p.z - bot.z) > CROWD_DRIFT_M || Math.abs(p.y - bot.y) > CROWD_DRIFT_Y;
}

export class BotCrowd {
  /**
   * @param {{ seed?: number, navMesh: any }} nav malla de la partida (server/nav/navService.js)
   * @param {{ maxAgents?: number }} [opts]
   */
  constructor(nav, opts = {}) {
    this.nav = nav;
    this.seed = nav.seed;
    this.crowd = new Crowd(nav.navMesh, { maxAgents: opts.maxAgents ?? CROWD_MAX_AGENTS, maxAgentRadius: 0.6 });
    // Como las rutas de botNav: objetivos en un piso alto o algo fuera de la malla se buscan en una caja amplia
    this.crowd.navMeshQuery.defaultQueryHalfExtents = { x: 3, y: 6, z: 3 };
    /** @type {Map<string, { agent: any, goal: { x: number, z: number } | null, goalAt: number, maxSpeed: number, used: boolean, yaw: number }>} */
    this.entries = new Map();
    /** Bots que dejaron la multitud un rato: id -> hasta cuándo (ms) */
    this.giveUpUntil = new Map();
    /** Por qué se dejó la multitud (para depurar y medir) */
    this.stats = { offMesh: 0, blocked: 0, idle: 0, blockedHint: 0 };
  }

  get size() {
    return this.entries.size;
  }

  /**
   * Dirección (yaw, como el del jugador: atan2(dx, dz)) y velocidad (m/s) con que debe caminar el bot este tick.
   * @param {{ id: string, x: number, y: number, z: number }} bot
   * @param {{ x: number, y: number, z: number }} goal
   * @param {number} maxSpeed
   * @param {number} now ms
   * @returns {{ yaw: number, speed: number, blocked: boolean } | null} blocked: lleva un rato sin avanzar; que esquive
   *   con su sonda local hacia `yaw`. null: el bot no está sobre la malla (un tejado, una roca): que use su ruta de
   *   siempre este tick
   */
  steer(bot, goal, maxSpeed, now) {
    const until = this.giveUpUntil.get(bot.id);
    if (until !== undefined) {
      if (now < until) return null;
      this.giveUpUntil.delete(bot.id);
    }
    const pos = { x: bot.x, y: bot.y, z: bot.z };
    let e = this.entries.get(bot.id);
    if (!e) {
      const agent = this.crowd.addAgent(pos, { ...AGENT_PARAMS, maxSpeed });
      if (offMesh(agent, bot)) {
        this.crowd.removeAgent(agent);
        this.stats.offMesh++;
        return null;
      }
      e = { agent, goal: null, goalAt: 0, maxSpeed, used: true, yaw: 0, lastX: bot.x, lastZ: bot.z, lastAt: now, lastSpeed: 0, stuckTicks: 0, blockedUntil: 0, blockStreak: 0, lastBlockAt: -Infinity, idleTicks: 0 };
      this.entries.set(bot.id, e);
    } else {
      const p = e.agent.position();
      if (Math.hypot(p.x - bot.x, p.z - bot.z) > CROWD_DRIFT_M || Math.abs(p.y - bot.y) > CROWD_DRIFT_Y) {
        e.agent.teleport(pos);
        e.goal = null; // el teletransporte reinicia el corredor: se vuelve a pedir el objetivo
        if (offMesh(e.agent, bot)) {
          this.remove(bot.id);
          this.stats.offMesh++;
          return null;
        }
      }
    }
    e.used = true;
    // ¿Avanzó lo que se le pidió en el tick anterior?
    const expected = e.lastSpeed * Math.max(0, now - e.lastAt) / 1000;
    if (expected > 0.05) {
      const moved = Math.hypot(bot.x - e.lastX, bot.z - e.lastZ);
      e.stuckTicks = moved < expected * 0.25 ? e.stuckTicks + 1 : 0;
    }
    if (e.stuckTicks >= CROWD_STUCK_TICKS) {
      e.stuckTicks = 0;
      e.blockStreak = now - e.lastBlockAt < CROWD_STREAK_MS ? e.blockStreak + 1 : 1;
      e.lastBlockAt = now;
      if (e.blockStreak >= CROWD_GIVEUP_STREAK) {
        this.stats.blocked++;
        return this.giveUp(bot.id, now);
      }
      this.stats.blockedHint++;
      e.blockedUntil = now + CROWD_BLOCKED_MS;
      e.agent.teleport(pos);
      e.goal = null;
    }
    if (e.maxSpeed !== maxSpeed) {
      e.agent.updateParameters({ maxSpeed: Math.max(0.1, maxSpeed) });
      e.maxSpeed = maxSpeed;
    }
    if (!e.goal || Math.hypot(goal.x - e.goal.x, goal.z - e.goal.z) > CROWD_RETARGET_M || now - e.goalAt > CROWD_RETARGET_MS) {
      e.agent.requestMoveTarget({ x: goal.x, y: goal.y, z: goal.z });
      e.goal = { x: goal.x, z: goal.z };
      e.goalAt = now;
    }
    // Cebo: donde estará el agente dentro de CROWD_LEAD_S
    const p = e.agent.position();
    const v = e.agent.velocity();
    const tx = p.x + v.x * CROWD_LEAD_S - bot.x;
    const tz = p.z + v.z * CROWD_LEAD_S - bot.z;
    const far = Math.hypot(tx, tz);
    const agentSpeed = Math.hypot(v.x, v.z);
    // Parado lejos del objetivo: inalcanzable por la malla
    // (mientras pide o espera la ruta, quieto es normal: no cuenta)
    const ts = e.agent.raw.targetState;
    const settled = ts === TARGET_VALID || ts === TARGET_FAILED || ts === TARGET_NONE;
    e.idleTicks = settled && agentSpeed < 0.2 && Math.hypot(goal.x - p.x, goal.z - p.z) > CROWD_IDLE_FAR_M ? e.idleTicks + 1 : 0;
    if (e.idleTicks >= CROWD_IDLE_TICKS) {
      this.stats.idle++;
      return this.giveUp(bot.id, now);
    }
    let speed = 0;
    if (far >= 0.05 || agentSpeed >= 0.05) {
      e.yaw = Math.atan2(tx, tz);
      // A la velocidad del agente, o algo más si se quedó atrás (sin pasar del máximo del bot)
      speed = Math.min(maxSpeed, Math.max(agentSpeed, far / CROWD_LEAD_S));
    }
    e.lastX = bot.x;
    e.lastZ = bot.z;
    e.lastAt = now;
    e.lastSpeed = speed;
    return { yaw: e.yaw, speed, blocked: now < e.blockedUntil };
  }

  /**
   * Avanza la multitud un tick y quita los agentes que no se usaron en él (bot muerto, en vehículo, nadando...).
   * @param {number} dt s
   * @param {number} _now ms
   */
  update(dt, _now) {
    for (const [id, e] of this.entries) {
      if (e.used) e.used = false;
      else this.remove(id);
    }
    if (this.entries.size > 0) this.crowd.update(dt);
  }

  /**
   * Deja la multitud CROWD_GIVEUP_MS (quita su agente). @returns {null}
   * @param {string} id
   * @param {number} now
   */
  giveUp(id, now) {
    this.remove(id);
    this.giveUpUntil.set(id, now + CROWD_GIVEUP_MS);
    return null;
  }

  /** @param {string} id */
  remove(id) {
    const e = this.entries.get(id);
    if (!e) return;
    this.crowd.removeAgent(e.agent);
    this.entries.delete(id);
  }

  destroy() {
    this.entries.clear();
    this.giveUpUntil.clear();
    this.crowd.destroy();
  }
}
