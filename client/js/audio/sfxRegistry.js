// client/js/audio/sfxRegistry.js
// Registro de los sonidos que NO son disparos (lógica pura, sin Web Audio; probado en test/sfxRegistry.test.js):
// - nombres de muestra de cada evento (los archivos los genera tools/build_sfx.mjs con la tabla tools/sound/sfxSources.mjs)
// - explosiones: perfil por tipo de explosivo, curva de distancia, retardo del sonido (343 m/s), fundido entre la toma
//   cercana y la lejana y eco del valle
// - impactos de bala por material, vainas por arma y superficie, mecanismo tras el disparo propio (bombeo, cerrojo)
// - recargas por fases (las del plan de shared/reloadPlan.js: el sonido cae cuando la mano mete el cargador)
// - motores en bucle (régimen -> tono y fundido entre la toma baja y la alta), frenadas, curaciones
// - elección de variante sin repetir la anterior
// Los disparos (shot_*) siguen en shotMix.js: la fase B (Sonniss) solo cambia sus fuentes.

import { MAG_RELOAD_PHASES } from '../../../shared/reloadPlan.js';
import { healCues } from '../player/healTimeline.js';
import { vehicleBase } from '../../../shared/vehicles.js';

/** Velocidad del sonido (m/s): una explosión a 340 m se oye un segundo después de verla. */
export const SPEED_OF_SOUND = 343;
/** Tope del retardo (s): más allá apenas se oye y no debe quedar colgado. */
const MAX_DELAY_S = 2;

// ==================== EXPLOSIONES ====================

/** Curva de distancia de las explosiones: ley inversa suavizada (k < 1) desde ref metros. */
const EXPLOSION_CURVE = Object.freeze({ ref: 12, k: 0.72 });
/** Fundido de la toma cercana a la lejana (m): potencia constante entre los dos extremos. */
const EXPLOSION_XFADE_M = Object.freeze([70, 170]);
/** Eco del valle: nivel bajo el estallido (dB), curva más plana y paso bajo. */
const ECHO = Object.freeze({ db: -13, curve: { ref: 12, k: 0.35 }, lowpass: 900, delay: 0.45, perMeter: 1 / 450, maxExtra: 1.1 });

const P = (id, near, gainDb, extra = {}) => Object.freeze({
  id, near, far: 'exp_far', echo: 'exp_echo', echoDb: ECHO.db, gainDb, pitch: 1, maxHear: 700, curve: EXPLOSION_CURVE, extra: null, ...extra
});
/**
 * Perfiles de explosión: muestra cercana, lejana, eco, nivel relativo a la granada (dB), tono y capa extra (chatarra
 * del vehículo). Los grandes suenan más fuerte; el tatuco (artesanal) algo menos que el mortero.
 */
export const EXPLOSION_PROFILES = Object.freeze({
  grenade: P('grenade', 'exp_grenade', 0),
  pipe: P('pipe', 'exp_grenade', 1.5, { pitch: 0.93 }),
  c4: P('c4', 'exp_heavy', 3),
  claymore: P('claymore', 'exp_claymore', 1),
  rocket: P('rocket', 'exp_rocket', 2),
  javelin: P('javelin', 'exp_heavy', 3, { pitch: 0.97 }),
  mortar: P('mortar', 'exp_mortar', 2),
  tatuco: P('tatuco', 'exp_mortar', 0, { pitch: 1.07 }),
  vehicle: P('vehicle', 'exp_heavy', 3.5, { pitch: 0.92, extra: 'exp_metal' }),
  heavy: P('heavy', 'exp_heavy', 2.5),
  // Dron pequeño (Atlas) derribado o estrellado: un estallido de granada algo más agudo con chatarra encima
  drone: P('drone', 'exp_grenade', 0.5, { pitch: 1.08, extra: 'exp_metal' }),
  // La aturdidora es una carga pequeña: de lejos un estallido seco y corto, nunca el "bum" grave de las demás
  stun: P('stun', 'exp_stun', -1, { maxHear: 350, far: 'exp_stun_far', echoDb: -24 })
});

/** Tipo de explosivo (shared/config.js EXPLOSIVES, o 'vehicle') -> perfil. */
const TYPE_PROFILE = Object.freeze({
  'v2:granada-fragmentacion': 'grenade',
  'v2:bomba-tubo': 'pipe',
  'v2:bomba-mochila': 'c4',
  'glb:landmine': 'claymore',
  'v2:granada-aturdidora': 'stun',
  rocket: 'rocket',
  javelin: 'javelin',
  mortar: 'mortar',
  tatuco: 'tatuco',
  // Armas del Halcón MQ-X (shared/drones.js): el misil como un cohete, las dos bombas como las cargas grandes
  uav_missile: 'rocket',
  uav_gbu12: 'heavy',
  uav_bt500: 'heavy',
  // Armas de los vehículos (shared/vehicleWeapons.js): el obús y el misil como las cargas grandes, el cohete del
  // helicóptero como el del RPG
  tank_shell: 'heavy',
  veh_missile: 'javelin',
  heli_rocket: 'rocket',
  vehicle: 'vehicle',
  // Drones que caen (droneDownType): el Atlas con su perfil; el Halcón, grande y con combustible, como un vehículo
  drone: 'drone',
  drone_halcon: 'vehicle'
});

/**
 * Tipo del evento de explosión de un dron que cae (main.js onDroneDestroyed): 'drone' (el Atlas; el servidor manda el
 * mismo tipo cuando se estrella) o 'drone_halcon'.
 * @param {string | undefined} droneType 'atlas' o 'halcon' (shared/drones.js)
 */
export function droneDownType(droneType) {
  return droneType === 'halcon' ? 'drone_halcon' : 'drone';
}

/**
 * Perfil de una explosión a partir del evento del servidor ({ type, kind, r }). Sin tipo (cañón del avión): por radio.
 * @param {{ type?: string, kind?: string, r?: number } | null | undefined} data
 */
export function explosionProfile(data) {
  const id = TYPE_PROFILE[data?.type] || (data?.kind === 'stun' ? 'stun' : data?.kind === 'mine' ? 'claymore' : null);
  if (id) return EXPLOSION_PROFILES[id];
  return EXPLOSION_PROFILES[(data?.r || 0) >= 8 ? 'heavy' : 'grenade'];
}

/** Atenuación por distancia (dB, <= 0): ley inversa (6 dB por doble de distancia con k = 1) desde ref. */
export function distanceGainDb(distance, { ref, k }) {
  const d = Math.max(ref, Number.isFinite(distance) ? distance : 0);
  return d <= ref ? 0 : -20 * k * Math.log10(d / ref);
}

/** Paso bajo del aire para las explosiones (Hz; 0 = sin filtro): los agudos se pierden con la distancia. */
export function airLowpassHz(distance) {
  if (!(distance > 30)) return 0;
  return Math.max(600, Math.round(20000 * (30 / distance) ** 1.15));
}

/**
 * Capas de una explosión a `distance` m: ganancias lineales de la toma cercana y la lejana (fundido de potencia
 * constante), retardo del sonido, paso bajo de la cercana y eco del valle. null = no se oye.
 * @param {number} distance
 * @param {ReturnType<typeof explosionProfile>} profile
 */
export function explosionLayers(distance, profile) {
  const d = Math.max(0, Number.isFinite(distance) ? distance : 0);
  if (d > profile.maxHear) return null;
  const level = 10 ** ((profile.gainDb + distanceGainDb(d, profile.curve)) / 20);
  const [x0, x1] = EXPLOSION_XFADE_M;
  const x = Math.min(1, Math.max(0, (d - x0) / (x1 - x0)));
  const delay = Math.min(MAX_DELAY_S, d / SPEED_OF_SOUND);
  const echoDb = profile.gainDb + profile.echoDb + distanceGainDb(d, ECHO.curve);
  return {
    delay,
    near: x >= 1 ? 0 : level * Math.cos((x * Math.PI) / 2),
    far: x <= 0 ? 0 : level * Math.sin((x * Math.PI) / 2),
    nearLowpass: airLowpassHz(d),
    farLowpass: d > 250 ? Math.max(500, Math.round((3000 * 250) / d)) : 0,
    echo: {
      delay: delay + ECHO.delay + Math.min(ECHO.maxExtra, d * ECHO.perMeter),
      gain: 10 ** (echoDb / 20),
      lowpass: ECHO.lowpass
    }
  };
}

// ==================== IMPACTOS DE BALA ====================

export const IMPACT_MATERIALS = Object.freeze(['dirt', 'stone', 'wood', 'metal', 'water', 'glass', 'flesh']);

/** Etiqueta del colisionador (shared/map*) -> material del impacto. */
const TAG_MATERIAL = Object.freeze({
  tree_trunk: 'wood', palm_trunk: 'wood', furniture: 'wood', balcony: 'wood', balcony_rail: 'wood', railing: 'wood',
  stair_rail: 'wood', stair_guard: 'wood', upper_floor: 'wood', bridge: 'wood', bridge_ramp: 'wood', bridge_pier: 'wood',
  porch: 'wood', porch_step: 'wood', cart: 'wood', logs: 'wood', fallen_log: 'wood', door: 'wood', lintel: 'wood',
  sill: 'wood', sacks: 'dirt',
  roof: 'metal', era_structure: 'metal', monument_truss: 'metal', vehicle: 'metal',
  window: 'glass'
});
/** Material de pisada del terreno (shared/footstepSurface.js FOOTSTEP) -> material del impacto. */
const TERRAIN_MATERIAL = Object.freeze({ grass: 'dirt', sand: 'dirt', stone: 'stone', wood: 'wood', metal: 'metal', water: 'water' });

/**
 * Material donde pegó la bala.
 * @param {{ flesh?: boolean, water?: boolean, tag?: string | null, terrain?: string | null }} hit
 */
export function impactMaterial(hit) {
  if (hit?.flesh) return 'flesh';
  if (hit?.water) return 'water';
  const tag = hit?.tag ? String(hit.tag) : '';
  if (tag) {
    if (TAG_MATERIAL[tag]) return TAG_MATERIAL[tag];
    if (tag.startsWith('heli') || tag.startsWith('vehicle')) return 'metal';
    return 'stone'; // paredes, cimientos, ruinas, monumento, cuevas...
  }
  return TERRAIN_MATERIAL[hit?.terrain] || 'dirt';
}

export const impactSample = (material) => `imp_${IMPACT_MATERIALS.includes(material) ? material : 'dirt'}`;
/** Hasta dónde se oye un impacto (m) y curva (más dura que la de las explosiones: son sonidos pequeños). */
export const IMPACT_HEAR_M = 55;
export const IMPACT_CURVE = Object.freeze({ ref: 2, k: 0.85 });
/** Probabilidad de rebote silbante (ricochet) según el material. */
export const RICOCHET_CHANCE = Object.freeze({ stone: 0.28, metal: 0.4 });
/** Pasada de bala: a menos de esto (m) del oyente se oye el chasquido (supersónica) o el zumbido (subsónica). */
export const FLYBY_M = 3.5;
const SUBSONIC = new Set(['pistol', 'revolver', 'smg', 'shotgun']);
export const flybySample = (weaponId) => (SUBSONIC.has(weaponId) ? 'flyby_whiz' : 'flyby_crack');

/**
 * Distancia mínima (m) entre el oyente y el tramo de la bala origen -> fin, y la fracción del tramo en ese punto.
 * @returns {{ dist: number, t: number }}
 */
export function closestApproach(o, e, l) {
  const dx = e.x - o.x, dy = e.y - o.y, dz = e.z - o.z;
  const len2 = dx * dx + dy * dy + dz * dz || 1;
  const t = Math.min(1, Math.max(0, ((l.x - o.x) * dx + (l.y - o.y) * dy + (l.z - o.z) * dz) / len2));
  return { dist: Math.hypot(o.x + dx * t - l.x, o.y + dy * t - l.y, o.z + dz * t - l.z), t };
}

// ==================== VAINAS Y MECANISMO ====================

/** Arma -> tipo de vaina (sin entrada: no expulsa al disparar). */
const CASING_KIND = Object.freeze({
  pistol: 'small', smg: 'small', assault_rifle: 'rifle', rifle: 'rifle', sniper: 'rifle', lmg_m60: 'rifle',
  hmg_m2: 'heavy', shotgun: 'shell'
});
/** Tono de la vaina por arma (las más grandes suenan más graves). */
export const CASING_PITCH = Object.freeze({ sniper: 0.82, lmg_m60: 0.95, rifle: 0.93 });
const SOFT = new Set(['grass', 'sand']);
/** Demora del mecanismo antes de expulsar (s): cerrojo y corredera (client/js/world/gunFx.js CASINGS). */
const MECH_DELAY = Object.freeze({ sniper: 0.42, shotgun: 0.27 });
/** Caída de la vaina hasta el suelo desde la altura del arma (s). */
const CASING_FALL_S = 0.5;

/** Muestra de la vaina de `weaponId` cayendo sobre `surface` (FOOTSTEP); null = no suena. */
export function casingSample(weaponId, surface) {
  const kind = CASING_KIND[weaponId];
  if (!kind || surface === 'water') return null;
  return `casing_${kind}${SOFT.has(surface) ? '_soft' : ''}`;
}

export const casingDelaySec = (weaponId) => (MECH_DELAY[weaponId] || 0) + CASING_FALL_S;

/** Mecanismo tras el disparo propio: bombeo de la escopeta, cerrojo del francotirador. */
export function mechanismAfterShot(weaponId) {
  if (weaponId === 'shotgun') return { name: 'mech_shotgun_pump', delay: 0.27 };
  if (weaponId === 'sniper') return { name: 'mech_sniper_bolt', delay: 0.3 };
  return null;
}

/** Explosivos que no llevan anilla ni cuchara (se pegan, se plantan o se encienden con mecha). */
export const NO_PIN_EXPLOSIVES = Object.freeze(['v2:bomba-mochila', 'glb:landmine', 'v2:molotov', 'v2:bomba-tubo']);

// ==================== RECARGAS ====================

/** Piezas de la recarga de cada arma (la táctica no usa `charge`). */
const RELOAD_KITS = Object.freeze({
  pistol: { out: 'rl_pistol_magout', in: 'rl_pistol_magin', charge: 'rl_pistol_slide' },
  smg: { out: 'rl_smg_magout', in: 'rl_smg_magin', charge: 'rl_smg_bolt' },
  assault_rifle: { out: 'rl_ar_magout', in: 'rl_ar_magin', charge: 'rl_ar_charge' },
  rifle: { out: 'rl_ak_magout', in: 'rl_ak_magin', charge: 'rl_ak_charge' },
  sniper: { out: 'rl_sniper_magout', in: 'rl_sniper_magin', charge: 'mech_sniper_bolt' },
  lmg_m60: { open: 'rl_lmg_open', out: 'rl_lmg_boxout', in: 'rl_lmg_boxin', seat: 'rl_lmg_close', charge: 'rl_lmg_charge' },
  hmg_m2: { open: 'rl_lmg_open', in: 'rl_lmg_boxin', seat: 'rl_lmg_close', charge: 'rl_hmg_charge', always: true },
  rocket_launcher: { toMag: 'rl_tube_unlock', in: 'rl_tube_load', seat: 'rl_tube_lock', always: true },
  javelin: { out: 'rl_tube_unlock', in: 'rl_tube_load', seat: 'rl_tube_lock', always: true },
  mortar_60mm: { toMag: 'rl_mortar_round', in: 'rl_tube_load', always: true },
  tatuco: { toMag: 'rl_mortar_round', in: 'rl_tube_load', always: true }
});

/**
 * Sonidos de una recarga en el tiempo (s desde que empieza), según el plan de shared/reloadPlan.js.
 * @param {string} weaponId
 * @param {{ kind: string, durationMs: number, inserts: { at: number }[], pump: boolean, endFrac: number }} plan
 * @returns {{ t: number, name: string }[]}
 */
export function reloadEvents(weaponId, plan) {
  const dur = (plan?.durationMs || 0) / 1000;
  const out = [];
  if (!plan || dur <= 0) return out;
  if (plan.kind === 'shells') {
    for (const ins of plan.inserts) out.push({ t: Math.max(0, ins.at * dur - 0.04), name: 'rl_shell_insert' });
    if (plan.pump) out.push({ t: Math.min(dur, plan.endFrac * dur + 0.06), name: 'mech_shotgun_pump' });
    return out;
  }
  if (plan.kind === 'revolver') {
    const ph = MAG_RELOAD_PHASES.legacy;
    return [
      { t: ph.tiltIn * dur, name: 'rl_revolver_open' },
      { t: 0.33 * dur, name: 'rl_revolver_eject' },
      { t: ph.magIn * dur, name: 'rl_revolver_load' },
      { t: ph.charge * dur, name: 'rl_revolver_close' }
    ];
  }
  const kit = RELOAD_KITS[weaponId];
  if (!kit) return out;
  const ph = MAG_RELOAD_PHASES[plan.kind] || MAG_RELOAD_PHASES.legacy;
  const add = (frac, name) => name && out.push({ t: frac * dur, name });
  add(ph.tiltIn, kit.open);
  add(ph.toMag, kit.toMag);
  add(ph.magOut, kit.out);
  add(ph.magIn, kit.in);
  add(ph.seat, kit.seat);
  if (plan.kind === 'empty' || kit.always) add(ph.charge, kit.charge);
  out.sort((a, b) => a.t - b.t);
  return out;
}

// ==================== MOTORES ====================

/**
 * Bucles de motor: cada uno grabado (sintetizado) a un régimen; en juego se acelera con playbackRate y se funde la
 * toma baja (ralentí, sin carga) con la alta (con carga). El helicóptero: rotor (palas + rotor de cola) y turbina.
 */
export const ENGINE_LOOPS = Object.freeze({
  hummer: { names: { low: 'veh_hummer_low', high: 'veh_hummer_high' }, idleRpm: 750, maxRpm: 3200, gears: 4, gearSpan: 6,
    lowRpm: 900, highRpm: 2200, xfade: [1100, 1900], volume: 0.55, cutoff: [1600, 6500], hearM: 95 },
  moto: { names: { low: 'veh_moto_low', high: 'veh_moto_high' }, idleRpm: 1500, maxRpm: 8500, gears: 5, gearSpan: 5.5,
    lowRpm: 1800, highRpm: 5200, xfade: [2400, 4600], volume: 0.55, cutoff: [2200, 9000], hearM: 85 },
  helicopter: { names: { low: 'veh_heli_rotor', high: 'veh_heli_turbine' }, volume: 0.62, cutoff: [5000, 12000], hearM: 300 }
});

/**
 * Mezcla del motor: régimen, tono y ganancia de cada bucle, nivel y paso bajo.
 * @param {'hummer' | 'moto' | 'helicopter'} type
 * @param {number} speed m/s (con signo)
 * @param {number} load 0..1 acelerador (helicóptero: régimen del rotor)
 * @param {ReturnType<typeof newEngineMix> | null} [out] se escribe aquí (el motor pasa uno por vehículo: sin objetos
 *   nuevos por fotograma); sin él, uno nuevo
 */
export function engineLoopMix(type, speed, load, out = null) {
  const cfg = ENGINE_LOOPS[vehicleBase(type)] || ENGINE_LOOPS.hummer;
  const l = Math.min(1, Math.max(0, load || 0));
  const m = out || newEngineMix();
  if (type === 'helicopter') {
    m.rpm = l;
    m.low.rate = 0.45 + 0.55 * l;
    m.low.gain = 0.85;
    m.high.rate = 0.6 + 0.4 * l;
    m.high.gain = 0.53;
    m.level = cfg.volume * (0.25 + 0.75 * l);
    m.cutoff = cfg.cutoff[0] + (cfg.cutoff[1] - cfg.cutoff[0]) * l;
    return m;
  }
  const s = Math.abs(speed || 0);
  const gear = Math.min(cfg.gears - 1, Math.floor(s / cfg.gearSpan));
  const inGear = Math.min(1, (s - gear * cfg.gearSpan) / cfg.gearSpan);
  const frac = Math.min(1, (gear === 0 ? 0.75 * inGear : 0.4 + 0.5 * inGear) + 0.08 * l);
  const rpm = cfg.idleRpm + (cfg.maxRpm - cfg.idleRpm) * frac;
  const x = Math.min(1, Math.max(0, (rpm - cfg.xfade[0]) / (cfg.xfade[1] - cfg.xfade[0])));
  m.rpm = rpm;
  m.low.rate = rpm / cfg.lowRpm;
  m.low.gain = Math.cos((x * Math.PI) / 2);
  m.high.rate = rpm / cfg.highRpm;
  m.high.gain = Math.sin((x * Math.PI) / 2);
  m.level = cfg.volume * (0.55 + 0.3 * l + 0.15 * Math.min(1, s / 10));
  m.cutoff = cfg.cutoff[0] + (cfg.cutoff[1] - cfg.cutoff[0]) * (0.35 + 0.65 * l);
  return m;
}

/** Objeto de salida de engineLoopMix (uno por vehículo, reutilizado cada fotograma). */
export const newEngineMix = () => ({ rpm: 0, low: { rate: 1, gain: 0 }, high: { rate: 1, gain: 0 }, level: 0, cutoff: 0 });

/**
 * Velocidad suavizada para detectar frenadas (constante de tiempo, s): la de los vehículos remotos llega a escalones
 * con cada snapshot y, derivada fotograma a fotograma, parecía un frenazo cada pocos fotogramas.
 */
export const BRAKE_SMOOTH_TAU = 0.12;

/** Frenada fuerte (chirrido + arrastre): deceleración de 9 a 100 m/s² con algo de velocidad (más es un choque). */
export function brakeTrigger(prevSpeed, speed, dt) {
  const a = Math.abs(prevSpeed || 0);
  const drop = a - Math.abs(speed || 0);
  if (a < 3 || !(dt > 0) || drop >= 5) return false;
  const decel = drop / dt;
  return decel > 9 && decel < 100;
}

// ==================== CURACIÓN ====================

/** Distancia (m) a la que se oye curarse a otro jugador. */
export const HEAL_HEAR_M = 30;

/**
 * Secuencia de la curación: la misma historia que la animación (player/healTimeline.js, tarea 20), así cada sonido
 * cae en su gesto. Venda: tela al guardar el arma y sacar el rollo, una por vuelta, cinta al cortar y al apretar,
 * tela al guardar. Botiquín: tela, cremallera al abrir, tela al sacar el inyector, el inyector, cremallera al cerrar
 * y tela. Escala con la duración (HEAL_CONFIG.durationMs).
 * @param {string} itemType 'bandage' | 'medkit'
 * @param {number} durationMs
 * @returns {{ t: number, name: string, event: string }[]}
 */
export function healEvents(itemType, durationMs = 2000) {
  return healCues(itemType === 'bandage' ? 'bandage' : 'medkit', durationMs);
}

// ==================== GESTOS DE LAS MANOS ====================

/** Distancia (m) a la que se oyen los gestos de las manos de otro jugador (puerta, recoger, regalo, caja, empujar). */
export const INTERACT_HEAR_M = 25;
const IL = (sample, gain, pitch = 1, delay = 0) => Object.freeze({ sample, gain, pitch, delay, beep: 0, dur: 0 });
const IB = (beep, gain, delay, dur = 0.07) => Object.freeze({ sample: null, gain, pitch: 1, delay, beep, dur });
/**
 * Sonidos de los gestos (player/interactTimeline.js INTERACT_CUES; cada uno cae en su momento del gesto), hechos con las
 * muestras que ya hay: la palma contra la hoja (madera grave), el pestillo de la manija (clic del tubo, agudo), la tela
 * al coger algo, el papel del regalo (la cinta que se rasga, aguda, con tela), la tapa de madera de la caja (y su
 * cierre), el golpe contra la chapa al empujar el vehículo, el impulso del Atlas (el silbido del lanzamiento) y el mando
 * del dron: clic y dos pitidos al encenderlo, clic y uno grave al apagarlo. beep: pitido sintetizado (Hz).
 */
export const INTERACT_SOUNDS = Object.freeze({
  door_push: Object.freeze([IL('imp_wood', 0.32, 0.75)]),
  door_latch: Object.freeze([IL('rl_tube_unlock', 0.28, 1.3)]),
  cloth: Object.freeze([IL('heal_cloth', 0.5, 1.05)]),
  paper: Object.freeze([IL('heal_tape', 0.5, 1.35), IL('heal_cloth', 0.3, 1.2, 0.08)]),
  crate_lid: Object.freeze([IL('imp_wood', 0.5, 0.6), IL('rl_lmg_open', 0.2, 0.75, 0.06)]),
  shove: Object.freeze([IL('imp_metal', 0.22, 0.55), IL('heal_cloth', 0.2, 0.9)]),
  whoosh: Object.freeze([IL('throw_whoosh', 0.45, 1.15)]),
  ctrl_on: Object.freeze([IL('detonator_click', 0.3, 1.45), IB(1760, 0.05, 0.07), IB(2349, 0.05, 0.15)]),
  ctrl_off: Object.freeze([IL('detonator_click', 0.28, 1.2), IB(1320, 0.045, 0.05)])
});

// ==================== VARIANTES ====================

/** Índice de variante al azar que no repite la anterior (con una sola, siempre 0). */
export function pickVariant(count, last, rnd = Math.random) {
  if (!(count > 1)) return 0;
  let i = Math.floor(rnd() * (count - 1));
  if (last >= 0 && i >= last) i++;
  return Math.min(count - 1, i);
}

// ==================== CATÁLOGO ====================

/** Todos los nombres de muestra de este registro (tools/build_sfx.mjs debe generarlos; lo comprueba la prueba). */
export const SFX_SAMPLES = Object.freeze([
  // Explosiones
  'exp_grenade', 'exp_heavy', 'exp_rocket', 'exp_mortar', 'exp_claymore', 'exp_stun', 'exp_stun_far', 'exp_far', 'exp_echo',
  'exp_metal',
  // Lanzadores
  'launch_rocket', 'launch_javelin', 'launch_mortar',
  // Explosivos: anilla, cuchara, detonador
  'pin_pull', 'spoon_release', 'detonator_click',
  // Impactos, rebotes y pasadas de bala
  ...IMPACT_MATERIALS.map((m) => `imp_${m}`), 'ricochet', 'flyby_crack', 'flyby_whiz',
  // Vainas
  'casing_small', 'casing_small_soft', 'casing_rifle', 'casing_rifle_soft', 'casing_heavy', 'casing_heavy_soft',
  'casing_shell', 'casing_shell_soft',
  // Mecanismo y recargas
  'mech_shotgun_pump', 'mech_sniper_bolt', 'dry_fire',
  'rl_pistol_magout', 'rl_pistol_magin', 'rl_pistol_slide', 'rl_smg_magout', 'rl_smg_magin', 'rl_smg_bolt',
  'rl_ar_magout', 'rl_ar_magin', 'rl_ar_charge', 'rl_ak_magout', 'rl_ak_magin', 'rl_ak_charge',
  'rl_sniper_magout', 'rl_sniper_magin', 'rl_lmg_open', 'rl_lmg_boxout', 'rl_lmg_boxin', 'rl_lmg_close', 'rl_lmg_charge',
  'rl_hmg_charge', 'rl_shell_insert', 'rl_revolver_open', 'rl_revolver_eject', 'rl_revolver_load', 'rl_revolver_close',
  'rl_tube_unlock', 'rl_tube_load', 'rl_tube_lock', 'rl_mortar_round',
  // Armas blancas
  'melee_swing', 'melee_hit', 'melee_hit_wood', 'melee_hit_metal',
  // Vehículos
  'veh_hummer_low', 'veh_hummer_high', 'veh_moto_low', 'veh_moto_high', 'veh_heli_rotor', 'veh_heli_turbine',
  'veh_skid', 'veh_brake', 'veh_crash',
  // Pasos
  'step_grass', 'step_stone', 'step_wood', 'step_sand', 'step_water', 'step_metal',
  // Curación
  'heal_cloth', 'heal_tape', 'heal_zip', 'heal_inject',
  // Interfaz
  'ui_hit', 'ui_headshot'
]);

// ==================== MEZCLA ====================

/**
 * Compresor del bus de explosiones: suave (3:1, rodilla ancha) y con ataque de 12 ms para que el crack pase entero; une
 * varias explosiones seguidas y evita que empujen al limitador general (que bajaría también pasos y disparos).
 */
export const EXPLOSION_BUS_COMPRESSOR = Object.freeze({ threshold: -14, knee: 8, ratio: 3, attack: 0.012, release: 0.35 });
/** Ganancia tras el compresor de explosiones (recupera EXPLOSION_VOLUME; el limitador general vigila). */
export const EXPLOSION_BUS_GAIN = 10 ** (8 / 20);

/**
 * Volumen de cada familia de efectos en la voz (antes del bus de su categoría). Los archivos van a su sonoridad
 * (tools/sound/sfxSources.mjs) y el manifiesto recupera lo que no cupo bajo el techo; estos valores ponen cada familia
 * en su sitio frente a los disparos (calibrado a la salida del motor: tools/sound/render_sfx_mix.mjs).
 */
export const SFX_MIX = Object.freeze({
  explosion: 0.4,
  launch: 0.7,
  impact: 0.6,
  ricochet: 0.32,
  flyby: 1,
  casing: 0.3,
  mech: 0.5,
  reload: 0.3,
  melee: 0.45,
  engine: 1.5,
  skid: 0.5,
  brake: 0.42,
  crash: 0.8,
  heal: 0.3,
  ui: 0.32,
  pin: 0.25,
  detonator: 0.4,
  stepWalk: 0.38,
  stepSprint: 0.36
});
