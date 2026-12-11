// server/validation.js
// Validación de los mensajes que llegan del cliente y límite de frecuencia por socket.
// Cada sanitizador devuelve un payload limpio o null si el mensaje debe descartarse.

import { sanitizePing } from '../shared/pings.js';
import { BOT_DIFFICULTIES, PLAYER_STATE, TRANSPORT_AIRCRAFT_TYPES, WEAPONS, EXPLOSIVES } from '../shared/mapData.js';
import { C2S } from '../shared/protocol.js';
import { sanitizeWeaponSkins } from '../shared/weaponVariants.js';
import { sanitizeLoadout } from '../shared/loadout.js';
import { sanitizeTeamConfig, isTeamId } from '../shared/teamMode.js';

/** Bando: 'A', 'B' o null (sin bando). undefined si no vale. */
function teamOrNull(v) {
  if (v === null) return null;
  return isTeamId(v) ? v : undefined;
}

const MAX_ID_LENGTH = 64;
const MAX_COORD = 10000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function optionalFinite(v) {
  return finite(v) && Math.abs(v) <= MAX_COORD ? v : undefined;
}

function optionalBool(v) {
  return typeof v === 'boolean' ? v : undefined;
}

function vec3(v) {
  if (!isObject(v)) return null;
  const { x, y, z } = v;
  if (![x, y, z].every((n) => finite(n) && Math.abs(n) <= MAX_COORD)) return null;
  return { x, y, z };
}

function id(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH) return v;
  return null;
}

// Caracteres de control, de ancho cero y de control bidireccional (por código numérico).
const INVISIBLE_RANGES = [[0x00, 0x1f], [0x7f, 0x7f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
const isInvisible = (code) => INVISIBLE_RANGES.some(([a, b]) => code >= a && code <= b);

// Quita caracteres invisibles; el servidor además recorta a 16 caracteres.
export function sanitizeName(v) {
  if (typeof v !== 'string') return '';
  // Se recorta antes de partir en caracteres: un nombre de 500 mil caracteres costaba ~30 ms de Array.from
  return Array.from(v.slice(0, 256)).filter((ch) => !isInvisible(ch.codePointAt(0))).join('').slice(0, 32);
}

/** Largo máximo de un mensaje del chat de la sala. */
export const CHAT_MAX_LENGTH = 160;

/** Texto del chat: sin caracteres invisibles, espacios colapsados y recortado. Vacío = no se envía. */
export function sanitizeChatText(v) {
  if (typeof v !== 'string') return '';
  const clean = Array.from(v.slice(0, CHAT_MAX_LENGTH * 4)).filter((ch) => !isInvisible(ch.codePointAt(0))).join('');
  return Array.from(clean.replace(/\s+/g, ' ').trim()).slice(0, CHAT_MAX_LENGTH).join('');
}

function botConfig(p) {
  const out = {};
  if (typeof p.botDifficulty === 'string' && Object.hasOwn(BOT_DIFFICULTIES, p.botDifficulty)) {
    out.botDifficulty = p.botDifficulty;
  }
  if (finite(p.botCount)) out.botCount = clamp(Math.round(p.botCount), 0, 8);
  if (typeof p.aircraftType === 'string' && TRANSPORT_AIRCRAFT_TYPES.includes(p.aircraftType)) {
    out.aircraftType = p.aircraftType;
  }
  return out;
}

const INPUT_STATES = new Set([
  PLAYER_STATE.GROUND,
  PLAYER_STATE.VEHICLE,
  PLAYER_STATE.SKYDIVING,
  PLAYER_STATE.PARACHUTING,
  PLAYER_STATE.PLANE,
  PLAYER_STATE.SWIMMING
]);

export const sanitizers = {
  [C2S.JOIN_LOBBY]: (p) => ({ name: sanitizeName(isObject(p) ? p.name : '') }),

  [C2S.CONFIGURE_BOTS]: (p) => (isObject(p) ? botConfig(p) : null),
  // Expulsar / pasar el anfitrión: id de socket de otro jugador
  [C2S.KICK_PLAYER]: (p) => (isObject(p) && typeof p.targetId === 'string' && p.targetId.length > 0 && p.targetId.length <= MAX_ID_LENGTH ? { targetId: p.targetId } : null),
  [C2S.TRANSFER_HOST]: (p) => (isObject(p) && typeof p.targetId === 'string' && p.targetId.length > 0 && p.targetId.length <= MAX_ID_LENGTH ? { targetId: p.targetId } : null),

  // Gesto (baile): id corto de shared/emotes.js (el manejador comprueba que exista) o null para cortarlo
  [C2S.PLAYER_EMOTE]: (p) => {
    if (!isObject(p)) return null;
    if (p.id === null) return { id: null };
    if (!(typeof p.id === 'string' && p.id.length > 0 && p.id.length <= 24)) return null;
    // seq: último paso de entrada del cliente al pedirlo (shared/emotes.js); sin él (clientes anteriores), como antes
    return Number.isSafeInteger(p.seq) && p.seq >= 0 ? { id: p.id, seq: p.seq } : { id: p.id };
  },

  // Marca: tipo conocido, punto finito, nombre corto sin caracteres de control (shared/pings.js)
  [C2S.PLAYER_PING]: (p) => sanitizePing(p),

  [C2S.START_GAME]: (p) => {
    if (!isObject(p)) return { autoFillBots: false };
    return { autoFillBots: p.autoFillBots === true, practice: p.practice === true, teams: p.teams === true, ...botConfig(p) };
  },

  // Modo Equipos
  [C2S.SET_TEAM]: (p) => {
    if (!isObject(p)) return null;
    const team = teamOrNull(p.team);
    return team === undefined ? null : { team };
  },
  [C2S.MOVE_TEAM]: (p) => {
    if (!isObject(p) || typeof p.targetId !== 'string' || p.targetId.length === 0 || p.targetId.length > MAX_ID_LENGTH) return null;
    const team = teamOrNull(p.team);
    return team === undefined ? null : { targetId: p.targetId, team };
  },
  // La configuración completa se valida contra las opciones de shared/teamMode.js (lo desconocido se descarta)
  [C2S.SET_TEAM_CONFIG]: (p) => (isObject(p) && isObject(p.config) ? { config: sanitizeTeamConfig(p.config) } : null),
  [C2S.TEAM_REVIVE]: (p) => {
    if (!isObject(p) || typeof p.targetId !== 'string' || p.targetId.length === 0 || p.targetId.length > MAX_ID_LENGTH) return null;
    return { targetId: p.targetId, active: p.active === true };
  },

  [C2S.PLAYER_INPUT]: (p) => {
    if (!isObject(p)) return null;
    let steps;
    if (Array.isArray(p.steps) && p.steps.length > 0 && p.steps.length <= 12) {
      const cleanSteps = [];
      for (let i = 0; i < p.steps.length; i++) {
        const s = p.steps[i];
        if (!isObject(s)) continue;
        const seq = typeof s.seq === 'number' && Number.isInteger(s.seq) && s.seq > 0 ? s.seq : null;
        if (seq === null) continue;
        cleanSteps.push({
          seq,
          moveX: finite(s.moveX) ? clamp(s.moveX, -1.5, 1.5) : 0,
          moveZ: finite(s.moveZ) ? clamp(s.moveZ, -1.5, 1.5) : 0,
          yaw: finite(s.yaw) && Math.abs(s.yaw) <= MAX_COORD ? s.yaw : 0,
          pitch: finite(s.pitch) ? clamp(s.pitch, -1.45, 1.45) : 0,
          buttons: typeof s.buttons === 'number' && Number.isFinite(s.buttons) ? (s.buttons >>> 0) & 0xff : 0
        });
      }
      if (cleanSteps.length > 0) steps = cleanSteps;
    }

    const out = {
      x: optionalFinite(p.x),
      y: optionalFinite(p.y),
      z: optionalFinite(p.z),
      yaw: optionalFinite(p.yaw),
      pitch: optionalFinite(p.pitch),
      animWalk: optionalFinite(p.animWalk),
      onGround: optionalBool(p.onGround),
      isSliding: optionalBool(p.isSliding),
      isCrouching: optionalBool(p.isCrouching),
      isVaulting: optionalBool(p.isVaulting),
      isSwimming: optionalBool(p.isSwimming),
      // Modos como 'crouch_walk', 'swimming' o 'swim_idle' llevan guion bajo
      moveMode: typeof p.moveMode === 'string' && /^[a-z_]{1,16}$/.test(p.moveMode) ? p.moveMode : undefined,
      state: typeof p.state === 'string' && INPUT_STATES.has(p.state) ? p.state : undefined,
      steps
    };
    // La posición solo cuenta si llega completa
    if (out.x === undefined || out.y === undefined || out.z === undefined) {
      out.x = out.y = out.z = undefined;
    }
    return out;
  },

  [C2S.PLAYER_SLIDE]: (p) => ({ active: isObject(p) && p.active === true }),

  // Apariencia de armas: solo ranuras y variantes del catálogo (shared/weaponVariants.js)
  [C2S.SET_WEAPON_SKINS]: (p) => (isObject(p) ? { skins: sanitizeWeaponSkins(p.skins) } : null),
  // Personaje y arma inicial elegidos en la sala (solo valores del catálogo, shared/loadout.js)
  // level: nivel del perfil local (solo cosmético, se ve en la sala)
  [C2S.SET_LOADOUT]: (p) =>
    isObject(p) ? { loadout: sanitizeLoadout(p), level: finite(p.level) ? clamp(Math.round(p.level), 1, 999) : 1 } : null,
  // Tipo de explosivo lanzable a poner en mano (solo los que existen en el catálogo)
  // Detonador del C4: sin datos (el servidor sabe qué cargas son del jugador)
  [C2S.PLAYER_DETONATE]: () => ({}),
  [C2S.PLAYER_SELECT_THROWABLE]: (p) =>
    isObject(p) && typeof p.type === 'string' && Object.hasOwn(EXPLOSIVES, p.type) ? { type: p.type } : null,

  [C2S.PLAYER_SHOOT]: (p) => {
    if (!isObject(p)) return null;
    const origin = vec3(p.origin);
    const dir = vec3(p.dir);
    if (!origin || !dir) return null;
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (len < 1e-6) return null;
    // viewTime: hora del servidor que veía el tirador (el servidor la acota al rebobinar)
    const viewTime = finite(p.viewTime) ? p.viewTime : null;
    // cookMs: lanzables cocinados (el servidor lo acota a la mecha de cada tipo)
    const cookMs = finite(p.cookMs) ? clamp(p.cookMs, 0, 20000) : 0;
    // target: punto del terreno elegido con un mortero emplazado (el servidor acota el alcance)
    const target = p.target === undefined ? null : vec3(p.target);
    // lockId: jugador o vehículo ('veh_N') fijado por el Javelin (el servidor comprueba que siga vivo y cerca del punto); antes se perdía
    // aquí y el misil nunca perseguía al blanco
    const lockId = typeof p.lockId === 'string' && p.lockId.length > 0 && p.lockId.length <= 64 ? p.lockId : null;
    // sup: el tirador lleva el silenciador puesto (el servidor comprueba que lo tenga y que el arma lo admita)
    return { origin, dir: { x: dir.x / len, y: dir.y / len, z: dir.z / len }, viewTime, cookMs, target, lockId, sup: p.sup === true };
  },

  [C2S.PLAYER_SWITCH_WEAPON]: (p) => {
    if (!isObject(p) || typeof p.weapon !== 'string') return null;
    return p.weapon === 'fists' || Object.hasOwn(WEAPONS, p.weapon) ? { weapon: p.weapon } : null;
  },

  [C2S.PLAYER_HEAL]: (p) => {
    const itemType = isObject(p) ? p.itemType : undefined;
    return { itemType: itemType === 'bandage' ? 'bandage' : 'medkit' };
  },

  [C2S.LOBBY_CHAT]: (p) => {
    const text = isObject(p) ? sanitizeChatText(p.text) : '';
    return text ? { text } : null;
  },

  [C2S.PLAYER_PICKUP]: (p) => {
    const lootId = isObject(p) ? id(p.lootId) : null;
    return lootId === null ? null : { lootId };
  },

  // Vehículos: subir y enderezar llevan el id del vehículo
  [C2S.VEHICLE_ENTER]: (p) => {
    const vehicleId = isObject(p) ? id(p.vehicleId) : null;
    return vehicleId === null ? null : { vehicleId };
  },
  [C2S.VEHICLE_FLIP]: (p) => {
    const vehicleId = isObject(p) ? id(p.vehicleId) : null;
    return vehicleId === null ? null : { vehicleId };
  },
  // Arma del puesto: cuál (0 o 1), hacia dónde apunta y qué instante veía
  [C2S.VEHICLE_FIRE]: (p) => {
    if (!isObject(p)) return null;
    const dir = vec3(p.dir);
    return { w: p.w === 1 ? 1 : 0, dir: dir && Math.hypot(dir.x, dir.y, dir.z) > 1e-6 ? dir : null, viewTime: finite(p.viewTime) ? p.viewTime : null };
  },

  // Saquear la caja de un jugador caído: sin este saneador el mensaje llegaba sin datos y no se podía tomar nada
  [C2S.CRATE_TAKE]: (p) => {
    if (!isObject(p)) return null;
    const lootId = id(p.lootId);
    const index = p.index === 'all' ? 'all' : Number.isInteger(p.index) && p.index >= 0 && p.index < 256 ? p.index : null;
    return lootId === null || index === null ? null : { lootId, index };
  },

  [C2S.PLAYER_INTERACT_DOOR]: (p) => {
    const doorId = isObject(p) ? id(p.doorId) : null;
    return doorId === null ? null : { doorId };
  },

  [C2S.PLAYER_BREAK_WINDOW]: (p) => {
    const windowId = isObject(p) ? id(p.windowId) : null;
    return windowId === null ? null : { windowId };
  },

  // Drones (server/room/drones.js)
  [C2S.DRONE_USE]: (p) => {
    const type = isObject(p) ? p.type : null;
    return type === 'atlas' || type === 'halcon' ? { type } : null;
  },
  [C2S.DRONE_INPUT]: (p) => {
    if (!isObject(p)) return null;
    const n = (v, lim) => (finite(v) ? clamp(v, -lim, lim) : 0);
    return { mx: n(p.mx, 1), mz: n(p.mz, 1), up: n(p.up, 1), yaw: n(p.yaw, 1000), pitch: n(p.pitch, 2) };
  },
  [C2S.DRONE_FIRE]: (p) => {
    if (!isObject(p) || !isObject(p.dir)) return null;
    const weapon = ['missile', 'gbu', 'bt500'].includes(p.weapon) ? p.weapon : null;
    const { x, y, z } = p.dir;
    if (!weapon || !finite(x) || !finite(y) || !finite(z)) return null;
    return { weapon, dir: { x: clamp(x, -1, 1), y: clamp(y, -1, 1), z: clamp(z, -1, 1) } };
  },

};

// Mensajes por segundo permitidos (ráfaga = rate * burstSeconds).
// El cliente envía player_input cada 45 ms (~22/s); el arma más rápida dispara cada ~70 ms.
export const RATE_LIMITS = {
  [C2S.PLAYER_INPUT]: 40,
  [C2S.PLAYER_SHOOT]: 30,
  [C2S.PLAYER_SLIDE]: 6,
  [C2S.SET_WEAPON_SKINS]: 4,
  [C2S.SET_LOADOUT]: 6,
  [C2S.PLAYER_SELECT_THROWABLE]: 10,
  [C2S.PLAYER_DETONATE]: 4,
  [C2S.PLAYER_JUMP]: 6,
  [C2S.PLAYER_RELOAD]: 6,
  [C2S.PLAYER_SWITCH_WEAPON]: 12,
  [C2S.PLAYER_HEAL]: 6,
  [C2S.PLAYER_CANCEL_HEAL]: 6,
  [C2S.PLAYER_PICKUP]: 15,
  [C2S.CRATE_TAKE]: 15,
  [C2S.VEHICLE_ENTER]: 4,
  [C2S.VEHICLE_EXIT]: 4,
  [C2S.VEHICLE_SEAT]: 4,
  [C2S.VEHICLE_FLIP]: 6,
  // La minigun del helicóptero dispara cada 60 ms (~17/s)
  [C2S.VEHICLE_FIRE]: 30,
  [C2S.PLAYER_DROP_WEAPON]: 4,
  [C2S.LOBBY_CHAT]: 2,
  [C2S.PLAYER_INTERACT_DOOR]: 8,
  [C2S.PLAYER_BREAK_WINDOW]: 10,
  [C2S.DRONE_USE]: 6,
  [C2S.DRONE_INPUT]: 40,
  [C2S.DRONE_FIRE]: 8,
  [C2S.JOIN_LOBBY]: 3,
  [C2S.CONFIGURE_BOTS]: 6,
  [C2S.ADD_BOT]: 6,
  [C2S.CLEAR_BOTS]: 4,
  [C2S.START_GAME]: 2,
  [C2S.RESET_LOBBY]: 2,
  [C2S.PLAYER_FORFEIT]: 2,
  [C2S.KICK_PLAYER]: 3,
  [C2S.TRANSFER_HOST]: 3,
  [C2S.PRACTICE_DUMMIES_HERE]: 2,
  [C2S.PLAYER_EMOTE]: 4,
  [C2S.PLAYER_PING]: 3,
  [C2S.SET_TEAM]: 6,
  [C2S.MOVE_TEAM]: 8,
  [C2S.SET_TEAM_CONFIG]: 8,
  [C2S.TEAM_REVIVE]: 8
};

/** Tamaño máximo de un mensaje del cliente (bytes). El mayor de verdad (entradas, aspecto de las armas) es de ~2 KB;
 * con el 1 MB de Socket.IO por defecto un cliente hacía parsear y sanear megas por mensaje antes del límite de ritmo. */
export const MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;

/**
 * Manejador de un mensaje del cliente: límite de ritmo, saneado del contenido y errores aislados. Un error del
 * saneador o del manejador se registra y no sale de aquí: Socket.IO llama a los oyentes desde process.nextTick, así que
 * una excepción que escapara cerraría el servidor (no hay process.on('uncaughtException')).
 * @param {{ event: string, limiter: { allow: (event: string) => boolean }, sanitize?: ((raw: any) => any) | null,
 *   handler: (payload: any) => void, onError?: (err: unknown) => void }} o
 * @returns {(raw: any) => void}
 */
export function guardedHandler({ event, limiter, sanitize = null, handler, onError = () => {} }) {
  return (raw) => {
    if (!limiter.allow(event)) return;
    try {
      const payload = sanitize ? sanitize(raw) : undefined;
      if (sanitize && payload === null) return;
      handler(payload);
    } catch (err) {
      onError(err);
    }
  };
}

export class RateLimiter {
  constructor(limits = RATE_LIMITS, burstSeconds = 1.5, now = () => Date.now()) {
    this.limits = limits;
    this.burstSeconds = burstSeconds;
    this.now = now;
    this.buckets = new Map();
  }

  allow(event) {
    const rate = this.limits[event];
    if (!rate) return true;
    const t = this.now();
    const capacity = rate * this.burstSeconds;
    let b = this.buckets.get(event);
    if (!b) {
      b = { tokens: capacity, last: t };
      this.buckets.set(event, b);
    }
    b.tokens = Math.min(capacity, b.tokens + ((t - b.last) / 1000) * rate);
    b.last = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

// Velocidad horizontal máxima creíble por estado (m/s), con margen sobre la real:
// suelo (sprint/slide en bajada ~13-16), paracaídas ~18.5, caída libre ~23.5.
export const MAX_HORIZONTAL_SPEED = {
  ground: 20,
  parachuting: 26,
  skydiving: 32
};

// Presupuesto de movimiento: acumula distancia permitida con el tiempo (tope de 0.6 s)
// para tolerar paquetes que llegan agrupados, sin permitir teletransportes.
export function consumeMoveBudget(p, state, distance, now = Date.now()) {
  const speed = MAX_HORIZONTAL_SPEED[state] ?? MAX_HORIZONTAL_SPEED.ground;
  const cap = speed * 0.6 + 1.0;
  if (p.moveBudget === undefined || p.moveBudgetAt === undefined) {
    p.moveBudget = cap;
  } else {
    p.moveBudget = Math.min(cap, p.moveBudget + ((now - p.moveBudgetAt) / 1000) * speed);
  }
  p.moveBudgetAt = now;
  const allowed = Math.min(distance, Math.max(0, p.moveBudget));
  p.moveBudget -= allowed;
  return allowed;
}
