// server/room/teams.js
// Modo Equipos: bandos en la sala, partida por rondas (equipo contra equipo), zona de combate que se cierra (o fija,
// según la sala) y revivir a los aliados caídos junto a su cuerpo. La configuración (y su validación) está en shared/teamMode.js.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  WEAPONS,
  THROWABLE_WEAPON_ID,
  SWIM_CONFIG,
  GAME_PHASE,
  MOVE_MODE,
  PLAYER_STATE,
  STORM_STATE,
  WORLD_HALF,
  createRNG,
  isSwimmingAt,
  getWaterDepthAt
} from '../../shared/mapData.js';
import {
  TEAMS,
  TEAM_IDS,
  ZONE_SIZES,
  TEAM_ZONE_DPS,
  teamStormPhases,
  advanceTeamStorm,
  TEAM_ROUND_STATE,
  DEFAULT_TEAM_CONFIG,
  sanitizeTeamConfig,
  isTeamId,
  isAlly,
  timeoutRoundWinner,
  assignMissingTeams
} from '../../shared/teamMode.js';
import { S2C, quantize } from '../../shared/protocol.js';
import { PRACTICE_OWN_RESERVE } from './explosives.js';
import { isAttachmentLoot } from './loot.js';
import { TICK_DT } from './constants.js';
import { DOWNED_BLEEDOUT_SEC, DOWNED_GRACE_MS, DOWNED_HP } from '../../shared/downed.js';
import { reviveChestXZ, reviveShiftGoal, stepReviveShiftToward } from '../../shared/revive.js';

const _chest = { x: 0, z: 0 };
const _shiftGoal = { x: 0, z: 0 };
const _shift = { x: 0, z: 0 };

/** Pausa entre rondas (marcador en pantalla) y antes de la pantalla final. */
export const ROUND_INTERMISSION_MS = 5000;
/** Segundos de caída y de llegar a la zona que se suman al reloj de la ronda cuando se salta del avión. */
export const PLANE_LANDING_SEC = 20;
/** Distancia máxima (m) al cuerpo del aliado para revivirlo. */
export const REVIVE_RANGE = 2.6;
/**
 * Un bot empieza a revivir a esta distancia (m) del cuerpo del aliado: el pecho del caído queda a ~0.25 m de su raíz,
 * así que la mano de quien reanima llega sin moverse (soldierAvatar applyReviveHands). En el último tramo de su ruta y a
 * menos de BOT_REVIVE_SLOW_M frena a BOT_REVIVE_ARRIVE_SPEED (bots.js), y si no logra acercarse más (un obstáculo)
 * empieza tras BOT_REVIVE_STUCK_MS dentro de 0.75·REVIVE_RANGE. Nunca se mete en agua de nadar para revivir: cerca, si el
 * cuerpo o su próximo paso están en ella, empieza desde donde está; lejos, ese cuerpo no se busca.
 */
export const BOT_REVIVE_START_M = 0.9;
export const BOT_REVIVE_SLOW_M = 2.5;
export const BOT_REVIVE_ARRIVE_SPEED = 2.4;
const BOT_REVIVE_RUN_SPEED = 7.2;
const BOT_REVIVE_STUCK_MS = 1500;
/** Cuerpo en el agua: el bot llega a su punto de la orilla (reviveSpotFor) a esta distancia (m). */
const BOT_REVIVE_SPOT_M = 0.4;
/** Quieto junto al cuerpo sin poder revivirlo: lo deja tras BOT_REVIVE_GIVE_UP_MS, durante BOT_REVIVE_SKIP_MS. */
const BOT_REVIVE_GIVE_UP_MS = 1000;
const BOT_REVIVE_SKIP_MS = 8000;
/** ¿Este botín es un arma (o explosivo)? */
export function isWeaponLoot(type) {
  return Boolean(WEAPONS[type]) || type === THROWABLE_WEAPON_ID || type === 'melee';
}

/** Tope de bots que rellenan los bandos. */
const MAX_TEAM_BOTS = 14;

/**
 * Dos bases opuestas en tierra firme, a `baseDistance` una de otra, cerca del centro del valle.
 * @param {import('../../shared/mapGen.js').CocoraMap} map
 * @param {() => number} rng
 * @param {{ baseDistance: number }} zone
 */
export function findTeamBases(map, rng, zone) {
  const dry = (x, z) => {
    if (Math.abs(x) > WORLD_HALF - 25 || Math.abs(z) > WORLD_HALF - 25) return false;
    const y = map.getGroundHeightAt(x, z);
    return !isSwimmingAt(map, x, y, z) && getWaterDepthAt(map, x, z) < 0.3;
  };
  let best = null;
  for (let i = 0; i < 60; i++) {
    // Mapa completo: el centro va cerca del medio del valle para que las bases (muy separadas) quepan
    const r = zone.fullMap ? rng() * 40 : i < 40 ? 30 + rng() * 110 : rng() * 200;
    const a = rng() * Math.PI * 2;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const dir = rng() * Math.PI * 2;
    const hx = (Math.cos(dir) * zone.baseDistance) / 2;
    const hz = (Math.sin(dir) * zone.baseDistance) / 2;
    const A = { x: cx + hx, z: cz + hz };
    const B = { x: cx - hx, z: cz - hz };
    if (!dry(A.x, A.z) || !dry(B.x, B.z) || !dry(cx, cz)) continue;
    const dy = Math.abs(map.getGroundHeightAt(A.x, A.z) - map.getGroundHeightAt(B.x, B.z));
    // Se prefieren bases a alturas parecidas (ninguno empieza con ventaja de terreno)
    if (!best || dy < best.dy) best = { dy, center: { x: cx, z: cz }, A, B };
    if (dy < 6) break;
  }
  if (!best) {
    const h = zone.baseDistance / 2;
    best = { dy: 0, center: { x: 0, z: 0 }, A: { x: h, z: 0 }, B: { x: -h, z: 0 } };
  }
  return { center: best.center, A: best.A, B: best.B };
}

/**
 * Puestos de salida de un bando: en filas detrás de su base, mirando hacia el otro bando.
 * @param {{ x: number, z: number }} base
 * @param {{ x: number, z: number }} enemyBase
 * @param {number} count
 */
export function teamSpawnSlots(base, enemyBase, count) {
  const dx = enemyBase.x - base.x;
  const dz = enemyBase.z - base.z;
  const len = Math.hypot(dx, dz) || 1;
  const fx = dx / len;
  const fz = dz / len;
  const yaw = Math.atan2(fx, fz);
  const PER_ROW = 4;
  const out = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / PER_ROW);
    const inRow = Math.min(PER_ROW, count - row * PER_ROW);
    const side = (i % PER_ROW) - (inRow - 1) / 2;
    out.push({
      x: base.x - fz * side * 2.4 - fx * row * 2.6,
      z: base.z + fx * side * 2.4 - fz * row * 2.6,
      yaw
    });
  }
  return out;
}

export const teamsMethods = {
  /** Configuración del modo Equipos (el anfitrión la cambia en la sala). */
  setTeamConfig(raw) {
    if (this.phase !== GAME_PHASE.LOBBY) return;
    this.teamConfig = sanitizeTeamConfig(raw, this.teamConfig || DEFAULT_TEAM_CONFIG);
    this.broadcastLobbyState();
  },

  /** Un jugador elige bando (null = sin bando: se reparte al empezar). */
  setPlayerTeam(socketId, team) {
    if (this.phase !== GAME_PHASE.LOBBY) return;
    const p = this.players.get(socketId);
    if (!p || p.isBot) return;
    p.teamPref = isTeamId(team) ? team : null;
    this.broadcastLobbyState();
  },

  /** El anfitrión cambia de bando a otro jugador. */
  moveToTeam(byId, targetId, team) {
    if (!this.isHost(byId) || this.phase !== GAME_PHASE.LOBBY) return false;
    const p = this.players.get(targetId);
    if (!p || p.isBot) return false;
    p.teamPref = isTeamId(team) ? team : null;
    this.broadcastLobbyState();
    return true;
  },

  /** Humanos de la sala que juegan (los que entraron a mitad de partida también: se suman en la siguiente ronda). */
  teamHumans() {
    return Array.from(this.players.values()).filter((p) => !p.isBot && !p.isDummy);
  },

  /**
   * Inicia una partida del modo Equipos: arma el mapa, reparte bandos, rellena con bots si se pidió y empieza la
   * primera ronda. Los bots de la sala (Battle Royale) se quitan: los de cada bando se crean aquí.
   */
  startTeamMatch() {
    if (this.phase === GAME_PHASE.PLAYING) return;
    const cfg = (this.teamConfig = sanitizeTeamConfig(this.teamConfig || DEFAULT_TEAM_CONFIG));
    this.practice = false;
    this.removePracticeDummies?.();
    this.botDifficulty = cfg.botDifficulty;
    for (const [id, p] of this.players.entries()) if (p.isBot) this.players.delete(id);

    const humans = this.teamHumans();
    for (const p of humans) {
      p.spectating = false;
      p.team = p.teamPref || null;
    }
    const count = assignMissingTeams(humans);
    if (cfg.fillBots) {
      for (const t of TEAM_IDS) {
        for (let n = count[t]; n < cfg.teamSize; n++) {
          if (this.countBots() >= MAX_TEAM_BOTS) break;
          const bot = this._spawnOneBot({ ignoreCap: true });
          if (!bot) break;
          bot.team = t;
          bot.teamBot = true;
        }
      }
    }
    // Sin rivales (nadie en un bando) no hay partida: un bot hace de rival
    for (const t of TEAM_IDS) {
      if (!Array.from(this.players.values()).some((p) => p.team === t)) {
        const bot = this._spawnOneBot({ ignoreCap: true });
        if (bot) {
          bot.team = t;
          bot.teamBot = true;
        }
      }
    }

    this.beginMatchMap();
    this.plane = null;

    const zone = ZONE_SIZES[cfg.zone];
    const rng = createRNG(this.seed + 131);
    const bases = findTeamBases(this.map, rng, zone);
    this.teamMatch = {
      config: cfg,
      bases,
      zone,
      round: 0,
      score: { A: 0, B: 0 },
      roundState: TEAM_ROUND_STATE.FIGHTING,
      roundEndsAt: 0,
      intermissionUntil: 0,
      lastRoundWinner: null,
      roundRng: createRNG(this.seed + 7)
    };
    this.startTeamRound();
  },

  countBots() {
    let n = 0;
    for (const p of this.players.values()) if (p.isBot && !p.isDummy) n++;
    return n;
  },

  /**
   * Zona de combate de la ronda, centrada entre las bases. Si la sala eligió tiempo de cierre, se cierra por tramos
   * (shared/teamMode.js: teamStormPhases) y su temporizador cuenta hasta el siguiente cambio; si no, queda fija y el
   * temporizador es el reloj de la ronda.
   */
  createTeamZone() {
    const { bases, zone, config } = this.teamMatch;
    const phases = teamStormPhases(config, zone);
    this.teamMatch.stormPhases = phases;
    return {
      centerX: bases.center.x,
      centerZ: bases.center.z,
      radius: zone.radius,
      startRadius: zone.radius,
      targetRadius: phases[0]?.targetRadius ?? zone.radius,
      phaseIndex: 0,
      state: STORM_STATE.WAITING,
      timer: phases.length ? phases[0].waitSec : config.roundTimeSec || 0,
      dps: phases[0]?.dps ?? TEAM_ZONE_DPS
    };
  },

  /** Nueva ronda: todos vivos en su base, con el armamento elegido; el botín y los explosivos se reponen. */
  startTeamRound() {
    const tm = this.teamMatch;
    const cfg = tm.config;
    tm.round += 1;
    tm.roundState = TEAM_ROUND_STATE.FIGHTING;
    tm.lastRoundWinner = null;
    const now = Date.now();
    tm.roundEndsAt = cfg.roundTimeSec > 0 ? now + cfg.roundTimeSec * 1000 : 0;
    // Como en Battle Royale: el avión cruza por encima de la zona de combate y cada uno salta cuando quiere
    // (el reloj de la ronda descuenta el vuelo y la caída)
    this.plane = cfg.planeDrop
      ? this.createMatchPlane(tm.roundRng, { x: tm.bases.center.x, z: tm.bases.center.z, half: Math.min(tm.zone.radius + 45, WORLD_HALF + 30) })
      : null;
    if (this.plane && tm.roundEndsAt) tm.roundEndsAt += Math.round((this.plane.maxDuration + PLANE_LANDING_SEC) * 1000);

    this.storm = this.createTeamZone();
    this.stormDamageAccum = 0;
    this.resetExplosives();
    this.resetDrones();
    this.resetBridges();
    // Vehículos enteros y en sus puntos en cada ronda (quien iba sentado se baja antes de volver a su base)
    this.resetVehicles();
    this.loot.clear();
    this.wildlife.clear();
    if (cfg.loot) {
      this.spawnInitialLoot(); // botín al azar en cada ronda
      this.spawnZoneLoot(tm.bases.center, tm.zone.radius);
      this.filterTeamLoot();
    }
    if (cfg.wildlife) this.spawnInitialWildlife(tm.roundRng);

    // Quien llegó a mitad de partida entra en esta ronda, en el bando con menos gente
    assignMissingTeams(Array.from(this.players.values()).filter((p) => !p.isDummy));

    let seat = 0;
    for (const t of TEAM_IDS) {
      // Quien salió a la sala abandonó: no vuelve en las rondas siguientes
      const members = Array.from(this.players.values()).filter((p) => p.team === t && !p.isDummy && !p.leftMatch);
      const slots = teamSpawnSlots(tm.bases[t], tm.bases[t === 'A' ? 'B' : 'A'], members.length);
      members.forEach((p, i) => {
        this.resetForTeamRound(p, slots[i]);
        if (!this.plane) return;
        this.boardPlane(p, seat++);
        // Los bots saltan en la mitad central del vuelo, para caer cerca de la zona
        if (p.isBot && p.ai) p.ai.jumpDelay = this.plane.maxDuration * (0.3 + tm.roundRng() * 0.4);
      });
    }

    this.tickEncoder?.reset();
    this.sendSelfStates({ force: true });
    this.io.emit(S2C.GAME_STARTED, {
      matchId: this.nextMatchId(),
      seed: this.seed,
      plane: this.plane,
      storm: this.storm,
      ...this.serializeWorldState(),
      players: this.serializePlayers(),
      botDifficulty: this.botDifficulty,
      practice: false,
      teams: this.serializeTeamMatch(),
      // Inventario completo al aparecer (el snapshot solo dice qué armas hay, no sus cargadores)
      practiceLoadouts: this.practiceLoadouts()
    });
  },

  /** Resumen del modo para el cliente (marcador, ronda, bandos y opciones). */
  serializeTeamMatch() {
    const tm = this.teamMatch;
    if (!tm) return null;
    return {
      round: tm.round,
      score: { ...tm.score },
      config: { ...tm.config },
      roundTimeLeftMs: tm.roundEndsAt ? Math.max(0, tm.roundEndsAt - Date.now()) : 0,
      bases: {
        A: { x: quantize(tm.bases.A.x, 1), z: quantize(tm.bases.A.z, 1) },
        B: { x: quantize(tm.bases.B.x, 1), z: quantize(tm.bases.B.z, 1) }
      }
    };
  },

  /** Con «solo esta arma» o «solo machete» no hay armas ni explosivos en el suelo (sí munición y curas). */
  filterTeamLoot() {
    const mode = this.teamMatch.config.weapons;
    if (mode === 'loot' || mode === 'all') return;
    for (const [id, item] of this.loot.entries()) {
      if (item.type === 'gift') {
        // Regalos: sin las armas de adentro (y fuera si no les queda nada)
        // Sin armas, sus miras y silenciadores sobran
        item.contents = (item.contents || []).filter((e) => !isWeaponLoot(e.type) && !isAttachmentLoot(e.type));
        if (!item.contents.length && !item.opened) this.loot.delete(id);
      } else if (isWeaponLoot(item.type)) this.loot.delete(id);
    }
  },

  /** Deja al jugador listo para la ronda en su puesto de salida. */
  resetForTeamRound(p, slot) {
    const cfg = this.teamMatch.config;
    let x = slot?.x ?? 0;
    let z = slot?.z ?? 0;
    let y = this.map.getGroundHeightAt(x, z);
    const base = this.teamMatch.bases[p.team] || { x, z };
    for (let k = 0; k < 6 && isSwimmingAt(this.map, x, y, z); k++) {
      x = (x + base.x) / 2;
      z = (z + base.z) / 2;
      y = this.map.getGroundHeightAt(x, z);
    }
    // Curándose al empezar la ronda: cuenta como cortada para los demás (healEnd, playerActions.noteHealEnd)
    if (p.healingUntil > 0) this.noteHealEnd(p, 'cancel');
    Object.assign(p, {
      x,
      y,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: slot?.yaw ?? 0,
      pitch: 0,
      alive: true,
      spectating: false,
      hp: cfg.startHp,
      maxHp: cfg.startHp,
      placement: 0,
      state: PLAYER_STATE.GROUND,
      onGround: true,
      moveMode: MOVE_MODE.IDLE,
      seatIndex: 0,
      cabinDisembarkStartAt: 0,
      cabinProgress: 0,
      isSliding: false,
      isCrouching: false,
      isProne: false,
      isVaulting: false,
      isSwimming: false,
      breath: SWIM_CONFIG.maxBreath,
      drownDamageAccum: 0,
      fallPeakY: y,
      airPeakY: y,
      lastAlertedById: null,
      alertedUntil: 0,
      stunnedUntil: 0,
      fireDamageAccum: 0,
      burningUntil: 0,
      healingUntil: 0,
      healingItem: null,
      reloadingUntil: 0,
      reloadWeapon: null,
      deathPos: null,
      downed: false,
      downedUntil: 0,
      downedBy: null,
      reviving: null,
      reviveShiftX: 0,
      reviveShiftZ: 0,
      // Sin baile de la ronda anterior (ni el pedido en espera)
      emote: '',
      emoteUntil: 0,
      emotePending: null
    });
    // Las bajas cuentan para toda la partida (no se reinician entre rondas)
    if (this.teamMatch.round === 1) p.kills = 0;
    if (!p.isBot && p.preferredSkins) p.weaponSkins = { ...p.preferredSkins };
    this.applyTeamLoadout(p);
    this.resetSilence(p);
    if (p.isBot && p.ai) {
      p.ai.targetPoint = null;
      p.ai.spottedTargetId = null;
      p.ai.cachedTargetId = null;
      p.ai.stuckTimer = 0;
      p.ai.evadeUntil = 0;
      p.ai.slideUntil = 0;
      p.ai.nextDecisionAt = 0;
      p.ai.reviveNearId = null;
      p.ai.reviveNearSince = 0;
      p.ai.reviveHoldSince = 0;
      p.ai.reviveHoldId = null;
    }
  },

  /** Armamento de salida según la opción elegida. */
  applyTeamLoadout(p) {
    const mode = this.teamMatch.config.weapons;
    p.weapons = this.createFreshWeaponsMap();
    p.throwables = {};
    p.equipped = 'fists';
    p.reserveAmmo = 24;
    p.medkits = 0;
    p.bandages = 1;
    p.armor = 0;
    p.shield = 0;
    p.attachments = {}; // «Arsenal completo» los da todos (givePracticeArsenal); el cliente los recibe en GAME_STARTED
    p.fullArsenal = false;
    if (mode === 'all') {
      this.givePracticeArsenal(p);
      p.reserveAmmo = 360;
      p.medkits = 2;
      p.bandages = 3;
      for (const [id, spec] of Object.entries(WEAPONS)) {
        if (spec.ownReserve && p.weapons[id]) p.weapons[id].reserve = Math.min(PRACTICE_OWN_RESERVE, 6);
      }
      p.equipped = p.weapons.assault_rifle ? 'assault_rifle' : 'fists';
    } else if (WEAPONS[mode] && mode !== 'fists' && p.weapons[mode]) {
      const spec = WEAPONS[mode];
      const slot = p.weapons[mode];
      slot.unlocked = true;
      slot.mag = spec.magSize || 0;
      if (spec.ownReserve) slot.reserve = Math.max(4, (spec.magSize || 1) * 4);
      p.reserveAmmo = Math.max(60, (spec.magSize || 10) * 5);
      p.equipped = mode;
      p.bandages = 2;
    }
  },

  /** Reloj, zona, revividas y fin de la pausa entre rondas. Se llama en cada tick en lugar de la tormenta. */
  updateTeamMatch(dt, now) {
    const tm = this.teamMatch;
    if (!tm) return;
    if (tm.roundState === TEAM_ROUND_STATE.INTERMISSION) {
      if (now >= tm.intermissionUntil) {
        const cfg = tm.config;
        if (tm.score.A >= cfg.roundsToWin || tm.score.B >= cfg.roundsToWin) this.finishTeamMatch();
        else this.startTeamRound();
      }
      return;
    }
    // Reloj de la ronda (con la zona fija lo muestra el temporizador de la zona; si se cierra, el marcador de equipos)
    const closing = tm.stormPhases?.length > 0;
    // La zona no empieza a cerrarse mientras haya gente en el avión o cayendo
    const airborne = Array.from(this.players.values()).some(
      (p) => p.alive && !p.isDummy && (p.state === PLAYER_STATE.PLANE || p.state === PLAYER_STATE.SKYDIVING || p.state === PLAYER_STATE.PARACHUTING)
    );
    if (closing && !airborne) advanceTeamStorm(this.storm, tm.stormPhases, dt, STORM_STATE);
    if (tm.roundEndsAt) {
      if (!closing) this.storm.timer = Math.max(0, (tm.roundEndsAt - now) / 1000);
      if (now >= tm.roundEndsAt) {
        this.endTeamRound(timeoutRoundWinner(Array.from(this.players.values()).filter((p) => !p.spectating && !p.isDummy)), 'time');
        return;
      }
    }
    // Fuera de la zona de combate se pierde vida
    this.stormDamageAccum += dt;
    while (this.stormDamageAccum >= 1.0) {
      this.stormDamageAccum -= 1.0;
      for (const p of this.players.values()) {
        if (!p.alive || p.spectating || p.isDummy || p.state !== PLAYER_STATE.GROUND) continue; // en el aire, no
        if (Math.hypot(p.x - this.storm.centerX, p.z - this.storm.centerZ) > this.storm.radius) {
          this.damagePlayer(p, Math.max(1, Math.round(this.storm.dps || TEAM_ZONE_DPS)), null, 'storm', false);
        }
      }
    }
    this.updateDowned(now);
    this.updateRevives(now);
  },

  /** Comprueba si un bando se quedó sin nadie en pie (fin de la ronda). */
  checkTeamRound() {
    const tm = this.teamMatch;
    if (!tm || tm.roundState !== TEAM_ROUND_STATE.FIGHTING || this.phase !== GAME_PHASE.PLAYING) return;
    const alive = { A: 0, B: 0 };
    for (const p of this.players.values()) {
      if (p.alive && !p.downed && !p.spectating && !p.isDummy && isTeamId(p.team)) alive[p.team] += 1;
    }
    if (alive.A > 0 && alive.B > 0) return;
    // Sin nadie en pie no queda quién los levante: los abatidos de ese bando mueren
    for (const p of this.players.values()) {
      if (p.alive && p.downed && alive[p.team] === 0) this.eliminatePlayer(p, null, 'bleed');
    }
    this.endTeamRound(alive.A > 0 ? 'A' : alive.B > 0 ? 'B' : null, 'elimination');
  },

  /**
   * Fin de una ronda: punto para el ganador (null = empate, nadie suma) y pausa con el marcador.
   * @param {'A'|'B'|null} winner
   * @param {'elimination'|'time'} reason
   */
  endTeamRound(winner, reason) {
    const tm = this.teamMatch;
    if (!tm || tm.roundState !== TEAM_ROUND_STATE.FIGHTING) return;
    if (winner) tm.score[winner] += 1;
    tm.roundState = TEAM_ROUND_STATE.INTERMISSION;
    tm.lastRoundWinner = winner;
    tm.intermissionUntil = Date.now() + ROUND_INTERMISSION_MS;
    for (const p of this.players.values()) p.reviving = null;
    const cfg = tm.config;
    this.io.emit(S2C.TEAM_ROUND_OVER, {
      round: tm.round,
      winner,
      winnerLabel: winner ? TEAMS[winner].label : null,
      reason,
      score: { ...tm.score },
      matchOver: tm.score.A >= cfg.roundsToWin || tm.score.B >= cfg.roundsToWin,
      nextInMs: ROUND_INTERMISSION_MS
    });
  },

  /** Fin de la partida: pantalla final con el bando ganador y las bajas de cada uno. */
  finishTeamMatch() {
    const tm = this.teamMatch;
    const winner = tm.score.A === tm.score.B ? null : tm.score.A > tm.score.B ? 'A' : 'B';
    const ranking = Array.from(this.players.values())
      .filter((p) => !p.isDummy && isTeamId(p.team))
      .map((p) => ({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        kills: p.kills,
        team: p.team,
        placement: winner ? (p.team === winner ? 1 : 2) : 1
      }))
      .sort((a, b) => a.placement - b.placement || b.kills - a.kills);
    const best = ranking.find((r) => r.team === winner) || ranking[0] || null;
    this.announceGameOver({
      winnerId: best ? best.id : null,
      winnerName: winner ? `Equipo ${TEAMS[winner].label}` : 'Empate',
      winnerKills: winner ? ranking.filter((r) => r.team === winner).reduce((s, r) => s + r.kills, 0) : 0,
      ranking,
      teams: { winner, score: { ...tm.score }, labels: { A: TEAMS.A.label, B: TEAMS.B.label } }
    });
  },

  /** El modo Equipos terminó (vuelta a la sala): fuera los bots de los bandos. */
  clearTeamMatch() {
    if (!this.teamMatch) return;
    this.teamMatch = null;
    for (const [id, p] of this.players.entries()) {
      if (p.teamBot) this.players.delete(id);
      p.team = null;
      p.deathPos = null;
      p.reviving = null;
      p.downed = false;
      p.downedBy = null;
    }
  },

  /**
   * Meta de un bot del modo Equipos cuando no ve enemigos: revivir a un compañero caído cercano (quieto junto al
   * cuerpo mientras lo revive) o avanzar hacia el enemigo vivo más cercano. null = que deambule como siempre.
   */
  botTeamGoal(bot) {
    const tm = this.teamMatch;
    if (!tm || tm.roundState !== TEAM_ROUND_STATE.FIGHTING) return null;
    if (tm.config.revive) {
      if (bot.reviving) return { kind: 'revive', goal: { x: bot.x, z: bot.z }, speed: 0 };
      const ai = bot.ai || (bot.ai = {});
      const now = Date.now();
      let body = null;
      let spot = null;
      let bodyDist = 70;
      for (const p of this.players.values()) {
        if (!p.alive || !p.downed || p.leftMatch || !p.deathPos || !isAlly(bot, p)) continue;
        // Uno que no pudo revivir hace poco (atascado junto al agua): lo deja un rato
        if (ai.reviveSkipId === p.id && now < ai.reviveSkipUntil) continue;
        let taken = false;
        for (const o of this.players.values()) if (o.reviving?.targetId === p.id) taken = true;
        if (taken) continue;
        const d = Math.hypot(p.deathPos.x - bot.x, p.deathPos.z - bot.z);
        if (d >= bodyDist) continue;
        // Dónde revivirlo sin nadar: junto al cuerpo o, si está en agua de nadar, en la orilla más cercana a él (sin
        // orilla al alcance, no se busca). Depende solo del cuerpo: la decisión no cambia mientras el bot camina
        const s = this.reviveSpotFor(p);
        if (!s) continue;
        bodyDist = d;
        body = p;
        spot = s;
      }
      if (body) {
        // Se acerca hasta BOT_REVIVE_START_M del cuerpo (la mano llega al pecho; antes empezaba a ~1.95 m y se quedaba
        // de rodillas sin tocarlo) o a su punto de la orilla; si algo no le deja acercarse más, empieza igual tras
        // BOT_REVIVE_STUCK_MS cerca
        const near = bodyDist <= REVIVE_RANGE * 0.75;
        if (!near || ai.reviveNearId !== body.id) {
          ai.reviveNearId = near ? body.id : null;
          ai.reviveNearSince = Date.now();
          ai.reviveNearBest = bodyDist;
        } else if (bodyDist < ai.reviveNearBest - 0.05) {
          ai.reviveNearBest = bodyDist;
          ai.reviveNearSince = Date.now();
        }
        const stuck = near && now - ai.reviveNearSince >= BOT_REVIVE_STUCK_MS;
        const spotDist = Math.hypot(spot.x - bot.x, spot.z - bot.z);
        // Llegó: junto al cuerpo, o a su punto de la orilla (cuerpo en el agua)
        const arrived = spot.wet ? spotDist <= BOT_REVIVE_SPOT_M : bodyDist <= BOT_REVIVE_START_M;
        // Cerca y con el cuerpo o el próximo paso hacia el punto en agua de nadar: desde donde está (no se mete en el agua)
        const water = near && !arrived && (spot.wet || this.reviveStepSwims(bot, spot, BOT_REVIVE_ARRIVE_SPEED));
        if ((arrived || stuck || water) && this.startRevive(bot, body)) {
          ai.reviveNearId = null;
          ai.reviveHoldSince = 0;
          return { kind: 'revive', goal: { x: bot.x, z: bot.z }, speed: 0 };
        }
        if (water || arrived) {
          // Quieto sin poder revivir (nadando, o el cuerpo muy por debajo de la orilla): tras BOT_REVIVE_GIVE_UP_MS lo
          // deja un rato (BOT_REVIVE_SKIP_MS) y sigue con lo demás
          // La espera es por cuerpo: una vieja (otro cuerpo, ya revivido o de otra ronda) no cuenta
          if (ai.reviveHoldId !== body.id) {
            ai.reviveHoldId = body.id;
            ai.reviveHoldSince = 0;
          }
          ai.reviveHoldSince ||= now;
          if (now - ai.reviveHoldSince < BOT_REVIVE_GIVE_UP_MS) return { kind: 'revive', goal: { x: bot.x, z: bot.z }, speed: 0 };
          ai.reviveSkipId = body.id;
          ai.reviveSkipUntil = now + BOT_REVIVE_SKIP_MS;
          ai.reviveHoldSince = 0;
          ai.reviveNearId = null;
        } else {
          ai.reviveHoldSince = 0;
          // Al llegar (último tramo de la ruta, bots.js), despacio: no se pasa del cuerpo en un tick
          return {
            kind: 'revive',
            goal: this.resolveRiverCrossingWaypoint(bot.x, bot.z, spot.x, spot.z),
            speed: BOT_REVIVE_RUN_SPEED,
            arrive: { dist: spot.wet ? spotDist : bodyDist, within: BOT_REVIVE_SLOW_M, speed: BOT_REVIVE_ARRIVE_SPEED }
          };
        }
      }
    }
    let enemy = null;
    let enemyDist = Infinity;
    for (const p of this.players.values()) {
      if (!p.alive || p.spectating || p.isDummy || !isTeamId(p.team) || p.team === bot.team) continue;
      const d = Math.hypot(p.x - bot.x, p.z - bot.z);
      if (d < enemyDist) {
        enemyDist = d;
        enemy = p;
      }
    }
    if (!enemy) return null;
    // Cada bot se abre un poco hacia un lado (fijo por bot) para no avanzar todos en fila india
    const ai = bot.ai || {};
    ai.flankOffset ??= (Math.random() - 0.5) * 18;
    const dx = enemy.x - bot.x;
    const dz = enemy.z - bot.z;
    const len = Math.hypot(dx, dz) || 1;
    const k = Math.min(1, enemyDist / 40);
    const gx = enemy.x + (-dz / len) * ai.flankOffset * k;
    const gz = enemy.z + (dx / len) * ai.flankOffset * k;
    return { kind: 'hunt', goal: this.resolveRiverCrossingWaypoint(bot.x, bot.z, gx, gz), speed: 6.6 };
  },

  /**
   * Dónde se pone un bot para revivir a `body` sin nadar: junto al cuerpo (`wet` false) o, con el cuerpo en agua de
   * nadar, el punto seco más cercano a él dentro de 0.75·REVIVE_RANGE y a menos de 2.5 m de altura (`wet` true); null si
   * no hay. Se calcula una vez por cuerpo (queda en el caído hasta que cambia su deathPos).
   * @param {any} body
   * @returns {{ x: number, y: number, z: number, wet: boolean } | null}
   */
  reviveSpotFor(body) {
    const dp = body.deathPos;
    const c = body.reviveSpotCache;
    if (c && c.x === dp.x && c.z === dp.z) return c.spot;
    let spot = null;
    if (!isSwimmingAt(this.map, dp.x, dp.y, dp.z)) spot = { x: dp.x, y: dp.y, z: dp.z, wet: false };
    else {
      const maxR = REVIVE_RANGE * 0.75;
      for (let r = 0.5; r <= maxR + 1e-6 && !spot; r += 0.25) {
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          const x = dp.x + Math.sin(a) * r;
          const z = dp.z + Math.cos(a) * r;
          const y = this.map.getGroundHeightAt(x, z, dp.y + 2.5);
          if (!Number.isFinite(y) || Math.abs(y - dp.y) > 2.5 || isSwimmingAt(this.map, x, y, z)) continue;
          spot = { x, y, z, wet: true };
          break;
        }
      }
    }
    body.reviveSpotCache = { x: dp.x, z: dp.z, spot };
    return spot;
  },

  /**
   * ¿El próximo paso del bot hacia `to` (a `speed` m/s durante un tick) está en agua de nadar?
   * @param {any} bot
   * @param {{ x: number, z: number }} to
   * @param {number} speed
   */
  reviveStepSwims(bot, to, speed) {
    const dx = to.x - bot.x;
    const dz = to.z - bot.z;
    const d = Math.hypot(dx, dz) || 1;
    const step = Math.min(d, speed * TICK_DT);
    const nx = bot.x + (dx / d) * step;
    const nz = bot.z + (dz / d) * step;
    return isSwimmingAt(this.map, nx, this.map.getGroundHeightAt(nx, nz, bot.y), nz);
  },

  // ---------------------------------------------------------------- Revivir aliados

  /** ¿Puede `reviver` empezar (o seguir) a revivir a `target`? */
  canRevive(reviver, target) {
    const tm = this.teamMatch;
    if (!tm || tm.roundState !== TEAM_ROUND_STATE.FIGHTING || !tm.config.revive) return false;
    if (!reviver || !target || !reviver.alive || reviver.downed || reviver.state !== PLAYER_STATE.GROUND || reviver.spectating) return false;
    if (!target.alive || !target.downed || target.leftMatch || !target.deathPos || !this.players.has(target.id) || !isAlly(reviver, target)) return false;
    if (reviver.isSwimming) return false;
    const d = Math.hypot(reviver.x - target.deathPos.x, reviver.z - target.deathPos.z);
    return d <= REVIVE_RANGE && Math.abs(reviver.y - target.deathPos.y) <= 2.5;
  },

  /** Mantener/soltar la tecla de revivir junto al cuerpo de un aliado. */
  handleTeamRevive(socketId, { targetId, active }) {
    const p = this.players.get(socketId);
    if (!p || !this.teamMatch) return;
    if (!active) {
      this.cancelRevive(p);
      return;
    }
    this.startRevive(p, this.players.get(targetId));
  },

  startRevive(reviver, target) {
    if (!this.canRevive(reviver, target)) return false;
    if (reviver.reviving?.targetId === target.id) return true;
    // Uno a la vez por cuerpo
    for (const other of this.players.values()) {
      if (other !== reviver && other.reviving?.targetId === target.id) return false;
    }
    if (reviver.healingUntil > 0) this.cancelHealForPlayer(reviver);
    if (reviver.emote || reviver.emotePending) this.stopEmote(reviver); // reanimar corta el baile (y el pedido)
    const now = Date.now();
    const ms = this.teamMatch.config.reviveSec * 1000;
    reviver.reviving = { targetId: target.id, startAt: now, endsAt: now + ms };
    this.io.emit(S2C.TEAM_REVIVE_STATE, { reviverId: reviver.id, targetId: target.id, active: true, ms });
    return true;
  },

  cancelRevive(reviver) {
    if (!reviver?.reviving) return;
    const targetId = reviver.reviving.targetId;
    reviver.reviving = null;
    this.io.emit(S2C.TEAM_REVIVE_STATE, { reviverId: reviver.id, targetId, active: false });
  },

  updateRevives(now) {
    for (const p of this.players.values()) {
      const rv = p.reviving;
      if (rv) {
        const target = this.players.get(rv.targetId);
        if (!this.canRevive(p, target)) {
          this.cancelRevive(p);
        } else if (now >= rv.endsAt) {
          p.reviving = null;
          this.reviveParticipant(target, p);
        }
      }
      this.updateReviveShift(p, TICK_DT);
    }
  },

  /**
   * Caja de impacto de quien reanima desde lejos: se acerca al pecho del caído como se dibuja su cuerpo de rodillas
   * (shared/revive.js; cliente: soldierAvatar stepReviveShift), con el mismo ritmo; sin reanimar vuelve a la raíz, y
   * muerto o fuera del suelo, a 0 de golpe. Lo usa intersectRayPlayer (combat.js) y lo guarda el historial de la
   * compensación de latencia (lagCompensation.js).
   * @param {any} p
   * @param {number} dt
   */
  updateReviveShift(p, dt) {
    const target = p.reviving ? this.players.get(p.reviving.targetId) : null;
    const grounded = p.alive && p.state === PLAYER_STATE.GROUND;
    if (grounded && target?.deathPos) {
      reviveChestXZ(target.deathPos, target.yaw || 0, _chest);
      reviveShiftGoal(p.x, p.z, _chest.x, _chest.z, _shiftGoal);
    } else {
      if (!p.reviveShiftX && !p.reviveShiftZ) return;
      _shiftGoal.x = _shiftGoal.z = 0;
    }
    _shift.x = p.reviveShiftX || 0;
    _shift.z = p.reviveShiftZ || 0;
    stepReviveShiftToward(_shift, _shiftGoal, dt, grounded);
    p.reviveShiftX = _shift.x;
    p.reviveShiftZ = _shift.z;
  },

  /** El abatido se levanta donde está, con la vida que da la opción de revivir. */
  reviveParticipant(target, reviver) {
    const cfg = this.teamMatch.config;
    Object.assign(target, {
      hp: Math.min(target.maxHp || cfg.startHp, cfg.reviveHp),
      downed: false,
      downedUntil: 0,
      downedBy: null,
      deathPos: null,
      equipped: target.equippedBeforeDown || 'fists',
      isProne: false,
      moveMode: MOVE_MODE.IDLE,
      burningUntil: 0,
      fireDamageAccum: 0
    });
    this.io.emit(S2C.TEAM_REVIVED, {
      playerId: target.id,
      playerName: target.name,
      reviverId: reviver?.id || null,
      reviverName: reviver?.name || '',
      x: target.x,
      y: target.y,
      z: target.z,
      hp: target.hp,
      maxHp: target.maxHp,
      equipped: target.equipped
    });
  },

  // ---------------------------------------------------------------- Abatidos (shared/downed.js)

  /**
   * Deja abatido a quien se quedó sin vida, si se puede: con «Revivir», en tierra firme y con algún compañero en pie que
   * pueda levantarlo. Devuelve false si debe morir ya.
   */
  knockDown(victim, attacker, sourceName) {
    const tm = this.teamMatch;
    if (!tm?.config.revive || victim.downed || victim.leftMatch || sourceName === 'quit' || sourceName === 'drown') return false;
    if (victim.state !== PLAYER_STATE.GROUND && victim.state !== PLAYER_STATE.VEHICLE) return false;
    const standing = [...this.players.values()].some((p) => p !== victim && p.alive && !p.downed && !p.spectating && isAlly(victim, p));
    if (!standing) return false;
    if (victim.state === PLAYER_STATE.VEHICLE) this.exitVehicle(victim, { forced: true });
    if (victim.isSwimming) return false; // en agua honda no se puede arrastrar
    if (victim.reviving) this.cancelRevive(victim);
    if (victim.healingUntil > 0) this.cancelHealForPlayer(victim);
    if (victim.emote || victim.emotePending) this.stopEmote(victim);
    const now = Date.now();
    Object.assign(victim, {
      downed: true,
      downedUntil: now + DOWNED_BLEEDOUT_SEC * 1000,
      downedGraceUntil: now + DOWNED_GRACE_MS,
      downedBy: { id: attacker?.id || null, source: sourceName },
      deathPos: { x: victim.x, y: victim.y, z: victim.z },
      hp: DOWNED_HP,
      armor: 0,
      shield: 0,
      equippedBeforeDown: victim.equipped,
      equipped: 'fists',
      reloadingUntil: 0,
      reloadWeapon: null,
      isSliding: false,
      isCrouching: false,
      isProne: true,
      moveMode: MOVE_MODE.PRONE_IDLE
    });
    this.io.emit(S2C.TEAM_DOWNED, {
      victimId: victim.id,
      victimName: victim.name,
      attackerId: attacker?.id || null,
      attackerName: attacker?.name || '',
      reason: sourceName,
      ms: DOWNED_BLEEDOUT_SEC * 1000
    });
    this.checkTeamRound();
    return true;
  },

  /** Cuerpo del abatido (se arrastra), reloj de desangrado y muerte si acaba o se hunde en el agua. */
  updateDowned(now) {
    let died = false;
    for (const p of this.players.values()) {
      if (!p.alive || !p.downed) continue;
      p.deathPos = { x: p.x, y: p.y, z: p.z };
      for (const o of this.players.values()) {
        if (o.reviving?.targetId !== p.id) continue;
        p.downedUntil += TICK_DT * 1000; // mientras lo reviven no corre el reloj
        break;
      }
      if (now >= p.downedUntil || p.isSwimming) {
        this.eliminatePlayer(p, null, p.isSwimming ? 'drown' : 'bleed');
        died = true;
      }
    }
    if (died) this.checkWinCondition();
  },

  /** Cuerpo de un muerto y fin de las reanimaciones sobre él. */
  onTeamDeath(victim) {
    victim.deathPos = { x: victim.x, y: victim.y, z: victim.z };
    victim.reviving = null;
    // Quien revivía a este jugador lo deja
    for (const p of this.players.values()) if (p.reviving?.targetId === victim.id) this.cancelRevive(p);
  }
};
