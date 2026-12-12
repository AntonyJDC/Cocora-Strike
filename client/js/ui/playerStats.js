// client/js/ui/playerStats.js
// Perfil local del jugador (se guarda en el navegador): partidas, victorias y bajas, y un nivel que sube con la
// experiencia que dan. Solo es cosmético: el servidor no lo usa.

const STORAGE_KEY = 'cocora.stats.v1';
const NICK_KEY = 'cocora.nickname';
const LAST_MATCH_KEY = 'cocora.ultimaPartida';

// Experiencia por partida jugada, por baja y por victoria
const XP_GAME = 20;
const XP_KILL = 35;
const XP_WIN = 150;
// Cada nivel cuesta un poco más que el anterior: xp para llegar al nivel n = LEVEL_STEP * (n - 1)^2
const LEVEL_STEP = 60;

export function loadStats() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return {
      games: Math.max(0, Number(s?.games) | 0),
      wins: Math.max(0, Number(s?.wins) | 0),
      kills: Math.max(0, Number(s?.kills) | 0)
    };
  } catch {
    return { games: 0, wins: 0, kills: 0 };
  }
}

function saveStats(stats) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    /* sin almacenamiento: solo esta sesión */
  }
}

/** Experiencia que da una partida (para la pantalla final). */
export function xpForMatch({ kills = 0, won = false }) {
  const k = Math.max(0, kills | 0);
  return { total: XP_GAME + k * XP_KILL + (won ? XP_WIN : 0), game: XP_GAME, kills: k * XP_KILL, win: won ? XP_WIN : 0 };
}

/** Suma una partida terminada (con las bajas propias y si se ganó). */
export function recordMatch({ kills = 0, won = false }) {
  const s = loadStats();
  s.games += 1;
  s.kills += Math.max(0, kills | 0);
  if (won) s.wins += 1;
  saveStats(s);
  return s;
}

/** @type {string | null} */
let lastMatchEnd = null;
/**
 * ¿Es la primera vez que esta pestaña recibe el final de esta partida? El servidor lo repite a quien vuelve tras un corte,
 * también si el teléfono descartó la página (por eso va en sessionStorage).
 * @param {{ matchId?: number, endedAt?: number }} over GAME_OVER: la hora distingue las partidas de un servidor reiniciado
 */
export function isNewMatchEnd({ matchId, endedAt }) {
  if (matchId === undefined) return true;
  const key = `${matchId}@${endedAt}`;
  let last = lastMatchEnd;
  try {
    last = sessionStorage.getItem(LAST_MATCH_KEY) ?? last;
    sessionStorage.setItem(LAST_MATCH_KEY, key);
  } catch {
    /* sin almacenamiento: solo mientras la página siga abierta */
  }
  lastMatchEnd = key;
  return last !== key;
}

/** Nivel actual y progreso (0..1) hacia el siguiente. */
export function levelOf(stats) {
  const xp = stats.games * XP_GAME + stats.kills * XP_KILL + stats.wins * XP_WIN;
  const level = 1 + Math.floor(Math.sqrt(xp / LEVEL_STEP));
  const from = LEVEL_STEP * (level - 1) ** 2;
  const to = LEVEL_STEP * level ** 2;
  return { level, xp, progress: Math.min(1, (xp - from) / Math.max(1, to - from)) };
}

export function loadNickname() {
  try {
    return (localStorage.getItem(NICK_KEY) || '').slice(0, 16);
  } catch {
    return '';
  }
}

export function saveNickname(name) {
  try {
    localStorage.setItem(NICK_KEY, String(name).slice(0, 16));
  } catch {
    /* sin almacenamiento */
  }
}
