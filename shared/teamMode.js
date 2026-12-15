// shared/teamMode.js
// Modo Equipos (equipo contra equipo por rondas): configuración que elige el anfitrión, su validación y ayudas que
// comparten servidor y cliente. Cada ronda empieza saltando del avión sobre la zona de combate, como en Battle
// Royale (planeDrop, por defecto), o en tierra, en la base de cada equipo; gana la ronda el equipo
// que elimina al otro (o el que tenga más gente en pie cuando se acaba el tiempo) y la partida, el primero en
// ganar `roundsToWin` rondas. A los aliados caídos se les puede revivir junto a su cuerpo.
// @ts-check

import { WEAPONS, BOT_DIFFICULTIES } from './config.js';

/** Los dos bandos. */
export const TEAM_IDS = Object.freeze(/** @type {const} */ (['A', 'B']));

/** Nombre y color de cada bando (el color marca nombres, marcadores y el marcador de rondas). */
export const TEAMS = Object.freeze({
  A: Object.freeze({ id: 'A', label: 'Amarillo', color: '#facc15' }),
  B: Object.freeze({ id: 'B', label: 'Azul', color: '#38bdf8' })
});

/** Tamaños de equipo predefinidos; «personalizada» deja elegir el tamaño (y bandos disparejos). */
export const TEAM_PRESETS = Object.freeze({
  '2v2': Object.freeze({ label: '2 vs 2', teamSize: 2 }),
  '4v4': Object.freeze({ label: '4 vs 4', teamSize: 4 }),
  custom: Object.freeze({ label: 'Personalizada', teamSize: null })
});

export const TEAM_SIZE_MAX = 8;
export const ROUNDS_TO_WIN_OPTIONS = Object.freeze([1, 2, 3, 4, 5, 7]);
/** Duración de cada ronda en segundos (0 = sin límite). */
export const ROUND_TIME_OPTIONS = Object.freeze([60, 120, 180, 300, 600, 0]);
export const REVIVE_SEC_OPTIONS = Object.freeze([2, 3, 4, 6, 8]);
export const REVIVE_HP_OPTIONS = Object.freeze([25, 40, 60, 100]);
export const START_HP_OPTIONS = Object.freeze([100, 150, 200]);

/** Tamaño de la zona de combate: distancia entre las dos bases y radio inicial de la zona segura (m). */
export const ZONE_SIZES = Object.freeze({
  tiny: Object.freeze({ label: 'Muy pequeña', baseDistance: 30, radius: 32 }),
  small: Object.freeze({ label: 'Pequeña', baseDistance: 45, radius: 48 }),
  medium: Object.freeze({ label: 'Mediana', baseDistance: 80, radius: 75 }),
  large: Object.freeze({ label: 'Grande', baseDistance: 130, radius: 115 }),
  // Todo el valle, como en Battle Royale: misma tormenta inicial y bases en lados opuestos del mapa
  full: Object.freeze({ label: 'Mapa completo', baseDistance: 300, radius: 365, fullMap: true })
});

/**
 * Cierre de la zona (tormenta) en cada ronda: espera `stormDelaySec`, después se cierra en tres tramos durante
 * `stormCloseSec` (con pausas cortas entre tramos) hasta `stormFinalRadius`. stormCloseSec = 0: zona fija.
 */
export const STORM_DELAY_OPTIONS = Object.freeze([0, 15, 30, 45, 60, 90, 120]);
export const STORM_CLOSE_OPTIONS = Object.freeze([0, 45, 60, 90, 120, 180, 240, 300]);
export const STORM_FINAL_RADIUS_OPTIONS = Object.freeze([3, 8, 15, 25]);
/** Tramos del cierre: cuánto del recorrido (radio inicial -> final) queda tras cada uno y su daño por segundo. */
const TEAM_STORM_STEPS = Object.freeze([
  Object.freeze({ remain: 0.55, dps: 8 }),
  Object.freeze({ remain: 0.22, dps: 12 }),
  Object.freeze({ remain: 0, dps: 16 })
]);
/** Daño por segundo fuera de la zona una vez cerrada del todo. */
export const TEAM_STORM_CLOSED_DPS = 20;
/** Del tiempo de cierre: lo que dura cada tramo cerrándose y cada pausa entre tramos (3 × 0.25 + 2 × 0.125 = 1). */
const STEP_SHRINK_SHARE = 0.25;
const STEP_PAUSE_SHARE = 0.125;

/** Momento de la ronda: combatiendo o en la pausa con el marcador entre rondas. */
export const TEAM_ROUND_STATE = Object.freeze({ FIGHTING: 'fighting', INTERMISSION: 'intermission' });

/** Daño por segundo fuera de la zona de combate. */
export const TEAM_ZONE_DPS = 8;

/** Armas con las que se puede limitar la partida («solo esta arma»). */
export const TEAM_WEAPON_IDS = Object.freeze(
  ['pistol', 'revolver', 'shotgun', 'smg', 'assault_rifle', 'rifle', 'sniper', 'lmg_m60', 'rocket_launcher'].filter(
    (id) => Boolean(WEAPONS[id])
  )
);

/**
 * Opciones de armamento: 'loot' (se empieza con machete y se busca en el mapa), 'all' (todo el arsenal desde el
 * principio), 'fists' (solo machete) o el id de un arma (todos con esa arma y nada más).
 */
export const TEAM_WEAPON_MODES = Object.freeze(['loot', 'all', 'fists', ...TEAM_WEAPON_IDS]);

/** Nombre legible de una opción de armamento. */
export function teamWeaponLabel(mode) {
  if (mode === 'loot') return 'Las del mapa (botín)';
  if (mode === 'all') return 'Arsenal completo';
  if (mode === 'fists') return 'Solo machete';
  return `Solo ${WEAPONS[mode]?.label || mode}`;
}

export const DEFAULT_TEAM_CONFIG = Object.freeze({
  preset: '4v4',
  teamSize: 4,
  planeDrop: true,
  roundsToWin: 3,
  roundTimeSec: 180,
  friendlyFire: false,
  revive: true,
  reviveSec: 4,
  reviveHp: 40,
  weapons: 'loot',
  loot: true,
  startHp: 100,
  fillBots: true,
  botDifficulty: 'normal',
  zone: 'small',
  stormDelaySec: 30,
  stormCloseSec: 120,
  stormFinalRadius: 8,
  wildlife: false
});

const pick = (v, list, d) => (list.includes(v) ? v : d);

/**
 * Configuración del modo Equipos válida a partir de lo que mande el cliente (lo desconocido toma el valor anterior
 * o el de fábrica).
 * @param {unknown} raw
 * @param {typeof DEFAULT_TEAM_CONFIG} [base]
 */
export function sanitizeTeamConfig(raw, base = DEFAULT_TEAM_CONFIG) {
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === 'object' ? raw : {});
  const preset = Object.hasOwn(TEAM_PRESETS, r.preset) ? r.preset : base.preset;
  const fixed = TEAM_PRESETS[/** @type {keyof typeof TEAM_PRESETS} */ (preset)].teamSize;
  const sizeIn = Number.isInteger(r.teamSize) ? r.teamSize : base.teamSize;
  const bool = (k) => (typeof r[k] === 'boolean' ? r[k] : base[k]);
  return {
    preset,
    teamSize: fixed ?? Math.max(1, Math.min(TEAM_SIZE_MAX, sizeIn)),
    planeDrop: bool('planeDrop'),
    roundsToWin: pick(r.roundsToWin, ROUNDS_TO_WIN_OPTIONS, base.roundsToWin),
    roundTimeSec: pick(r.roundTimeSec, ROUND_TIME_OPTIONS, base.roundTimeSec),
    friendlyFire: bool('friendlyFire'),
    revive: bool('revive'),
    reviveSec: pick(r.reviveSec, REVIVE_SEC_OPTIONS, base.reviveSec),
    reviveHp: pick(r.reviveHp, REVIVE_HP_OPTIONS, base.reviveHp),
    weapons: pick(r.weapons, TEAM_WEAPON_MODES, base.weapons),
    loot: bool('loot'),
    startHp: pick(r.startHp, START_HP_OPTIONS, base.startHp),
    fillBots: bool('fillBots'),
    botDifficulty: typeof r.botDifficulty === 'string' && Object.hasOwn(BOT_DIFFICULTIES, r.botDifficulty)
      ? r.botDifficulty
      : base.botDifficulty,
    zone: Object.hasOwn(ZONE_SIZES, r.zone) ? r.zone : base.zone,
    stormDelaySec: pick(r.stormDelaySec, STORM_DELAY_OPTIONS, base.stormDelaySec ?? DEFAULT_TEAM_CONFIG.stormDelaySec),
    stormCloseSec: pick(r.stormCloseSec, STORM_CLOSE_OPTIONS, base.stormCloseSec ?? DEFAULT_TEAM_CONFIG.stormCloseSec),
    stormFinalRadius: pick(
      r.stormFinalRadius,
      STORM_FINAL_RADIUS_OPTIONS,
      base.stormFinalRadius ?? DEFAULT_TEAM_CONFIG.stormFinalRadius
    ),
    wildlife: bool('wildlife')
  };
}

/**
 * Tramos de cierre de la zona de una ronda: [{ waitSec, shrinkSec, targetRadius, dps }]. Vacío = zona fija.
 * @param {{ stormDelaySec: number, stormCloseSec: number, stormFinalRadius: number }} cfg
 * @param {{ radius: number }} zone
 */
export function teamStormPhases(cfg, zone) {
  const total = cfg.stormCloseSec;
  if (!(total > 0)) return [];
  const finalR = Math.min(cfg.stormFinalRadius, zone.radius * 0.5);
  const span = zone.radius - finalR;
  return TEAM_STORM_STEPS.map((step, i) => ({
    waitSec: i === 0 ? cfg.stormDelaySec : total * STEP_PAUSE_SHARE,
    shrinkSec: total * STEP_SHRINK_SHARE,
    targetRadius: finalR + span * step.remain,
    dps: step.dps
  }));
}

/**
 * Avanza la zona `dt` segundos por sus tramos (centro fijo, entre las dos bases). Muta `storm`:
 * state WAITING (timer = lo que falta para empezar a cerrarse) -> SHRINKING (timer = lo que falta para acabar el
 * tramo) -> ... -> CLOSED. Mismos estados que la tormenta del Battle Royale, así el cliente la dibuja igual.
 * @param {{ radius: number, startRadius: number, targetRadius: number, phaseIndex: number, state: string,
 *   timer: number, dps: number }} storm
 * @param {ReturnType<typeof teamStormPhases>} phases
 * @param {number} dt
 * @param {{ WAITING: string, SHRINKING: string, CLOSED: string }} STATE
 */
export function advanceTeamStorm(storm, phases, dt, STATE) {
  const ph = phases[storm.phaseIndex];
  if (!ph) {
    storm.state = STATE.CLOSED;
    storm.timer = 0;
    storm.dps = TEAM_STORM_CLOSED_DPS;
    return;
  }
  storm.timer -= dt;
  if (storm.state === STATE.WAITING) {
    storm.dps = ph.dps;
    storm.targetRadius = ph.targetRadius;
    if (storm.timer > 0) return;
    storm.state = STATE.SHRINKING;
    storm.startRadius = storm.radius;
    storm.timer += ph.shrinkSec;
  }
  if (storm.state === STATE.SHRINKING) {
    const progress = Math.min(1, Math.max(0, 1 - storm.timer / ph.shrinkSec));
    storm.radius = storm.startRadius + (ph.targetRadius - storm.startRadius) * progress;
    if (storm.timer > 0) return;
    storm.radius = ph.targetRadius;
    storm.phaseIndex += 1;
    const next = phases[storm.phaseIndex];
    if (next) {
      storm.state = STATE.WAITING;
      storm.timer = next.waitSec;
      storm.targetRadius = next.targetRadius;
      storm.dps = next.dps;
    } else {
      storm.state = STATE.CLOSED;
      storm.timer = 0;
      storm.dps = TEAM_STORM_CLOSED_DPS;
    }
  }
}

/** ¿Es un id de bando válido? */
export function isTeamId(t) {
  return t === 'A' || t === 'B';
}

/**
 * ¿Son aliados? (mismo bando y personas distintas). Fuera del modo Equipos nadie tiene bando y nadie es aliado.
 * @param {{ id?: string, team?: string|null }|null|undefined} a
 * @param {{ id?: string, team?: string|null }|null|undefined} b
 */
export function isAlly(a, b) {
  return Boolean(a && b && a.team && a.team === b.team && a.id !== b.id);
}

/**
 * Ganador de una ronda que se acabó por tiempo: el bando con más gente en pie; si empatan, el de más vida sumada;
 * si también empatan, nadie (empate).
 * @param {{ team?: string|null, alive: boolean, downed?: boolean|number, hp: number }[]} players
 * @returns {'A'|'B'|null}
 */
export function timeoutRoundWinner(players) {
  const count = { A: 0, B: 0 };
  const hp = { A: 0, B: 0 };
  for (const p of players) {
    if (!p.alive || p.downed || !isTeamId(p.team)) continue; // un abatido no está en pie
    const t = /** @type {'A'|'B'} */ (p.team);
    count[t] += 1;
    hp[t] += Math.max(0, p.hp);
  }
  if (count.A !== count.B) return count.A > count.B ? 'A' : 'B';
  if (hp.A !== hp.B) return hp.A > hp.B ? 'A' : 'B';
  return null;
}

/**
 * Reparte a quien no tenga bando en el que tenga menos gente (A si empatan). No toca a quien ya eligió.
 * @param {{ team?: string|null }[]} players
 */
export function assignMissingTeams(players) {
  const count = { A: 0, B: 0 };
  for (const p of players) if (isTeamId(p.team)) count[/** @type {'A'|'B'} */ (p.team)] += 1;
  for (const p of players) {
    if (isTeamId(p.team)) continue;
    p.team = count.A <= count.B ? 'A' : 'B';
    count[/** @type {'A'|'B'} */ (p.team)] += 1;
  }
  return count;
}
