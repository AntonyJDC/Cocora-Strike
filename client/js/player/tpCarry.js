// client/js/player/tpCarry.js
// Cómo lleva cada arma el soldado en tercera persona (soldierAvatar.js, también lo que ven los demás): una postura por
// clase de arma y por estado (reposo en guardia baja, apuntar, esprintar, cuerpo a tierra, saltar, recargar...) que
// se mezcla en ~0.2 s con la anterior, el peso del arma (más lenta al subir, más retraso y menos balanceo) y el gesto
// de sacar el arma al cambiarla. Módulo puro (sin three): se prueba en Node (test/tpCarry.test.js).
//
// Ejes del avatar: +X su izquierda, +Y arriba, +Z al frente. Ángulos en radianes.
// Cada postura (CarryPose) dice dónde va la mano derecha y cómo se orienta el arma:
//   sh: 0..1, cuánto se apoya la culata en el hueco del hombro (1: la culata en el hombro derecho, el arma gira sobre
//       ella) frente a llevar la muñeca a un punto fijo respecto al cuello (0: pistolas, esprint, armas pesadas...)
//   gx, gy, gz: muñeca respecto al cuello (sh = 0); el punto gira alrededor del cuello con la parte de la mirada que
//       sigue el arma (follow)
//   sx, sy, sz: hueco del hombro respecto al hueso del brazo derecho (sh = 1), donde se apoya la culata
//   down: el cañón por debajo de la mirada (guardia baja; negativo = hacia arriba)
//   follow: parte de la mirada arriba/abajo que sigue el arma (1 = apunta donde se mira)
//   yaw: el cañón girado hacia la izquierda del avatar (cruzado delante del pecho al esprintar)
//   roll: el arma inclinada sobre su cañón (positivo = la parte de arriba hacia la izquierda)
//   left: 0..1, la mano izquierda en el apoyo del arma (0: la izquierda la mueve el clip, p. ej. braceando)
//   arms: 0..1, peso de la capa de brazos (0: brazos del clip, con el arma en la mano tal como la deja el clip)
//   bob: 0..1, balanceo del arma con el paso

/** Clase de cada arma de shared/config.js WEAPONS para su postura. */
export const CARRY_CLASS = Object.freeze({
  pistol: 'handgun',
  revolver: 'handgun',
  smg: 'smg',
  assault_rifle: 'rifle',
  rifle: 'rifle',
  shotgun: 'shotgun',
  sniper: 'sniper',
  lmg_m60: 'lmg',
  hmg_m2: 'hmg',
  rocket_launcher: 'launcher',
  javelin: 'launcher',
  mortar_60mm: 'tube',
  tatuco: 'tube',
  fists: 'melee',
  throwable: 'throwable'
});

/** @param {string} weaponId */
export function carryClassOf(weaponId) {
  return CARRY_CLASS[weaponId] || 'rifle';
}

/** Posturas que puede pedir el estado del jugador (selectCarryPose). */
export const CARRY_POSES = Object.freeze(['ready', 'crouch', 'aim', 'sprint', 'jump', 'slide', 'reload', 'prone', 'crawl', 'stowed', 'clip']);

/** Campos numéricos de una postura (los que se mezclan). */
export const CARRY_FIELDS = Object.freeze(['sh', 'gx', 'gy', 'gz', 'sx', 'sy', 'sz', 'down', 'follow', 'yaw', 'roll', 'left', 'arms', 'bob']);

/**
 * @typedef {{ sh: number, gx: number, gy: number, gz: number, sx: number, sy: number, sz: number, down: number,
 *   follow: number, yaw: number, roll: number, left: number, arms: number, bob: number }} CarryPose
 */

/** Postura neutra (sin capa de brazos): lo que queda al guardar el arma o cuando manda el clip. */
const NEUTRAL = Object.freeze({ sh: 0, gx: -0.13, gy: -0.3, gz: 0.25, sx: 0.04, sy: -0.03, sz: 0.06, down: 0.3, follow: 0.5, yaw: 0, roll: 0, left: 0, arms: 0, bob: 0 });

/** @param {Partial<CarryPose>} base @param {Partial<CarryPose>} [over] @returns {Readonly<CarryPose>} */
const pose = (base, over = {}) => Object.freeze(/** @type {CarryPose} */ ({ ...NEUTRAL, ...base, ...over }));

// ---- Armas largas: culata al hombro; en guardia baja el cañón cae ~25°, al apuntar sigue la mirada entera ----------
// Al apuntar la culata sube y entra hacia la mejilla (la línea de mira cerca del ojo)
const LONG_AIM = { sh: 1, sx: 0.07, sy: 0.0, down: 0, follow: 1, yaw: 0, roll: 0, left: 1, arms: 1, bob: 0.35 };
const LONG_READY = { ...LONG_AIM, sx: 0.04, sy: -0.03, down: 0.42, follow: 0.6, yaw: 0.1, bob: 1 };
// Agachado: el arma algo más alta que de pie (la boca no se acerca al suelo)
const LONG_CROUCH = { ...LONG_READY, down: 0.26, follow: 0.75, bob: 0.7 };
// Esprint: el arma cruzada delante del pecho, la boca arriba a la izquierda, la culata junto a la cadera derecha
const LONG_SPRINT = { sh: 0, gx: -0.12, gy: -0.38, gz: 0.16, down: -0.38, follow: 0, yaw: 1.05, roll: -0.7, left: 1, arms: 1, bob: 1 };
// Cuerpo a tierra: al hombro, a ras de suelo, la mirada a medias (los codos en el suelo)
const LONG_PRONE = { ...LONG_AIM, down: 0.04, follow: 0.45, bob: 0 };
// Arrastrándose: la derecha lleva el arma por la empuñadura delante de la cabeza, la boca hacia delante y a ras de
// suelo; la izquierda bracea con el clip
const LONG_CRAWL = { sh: 0, gx: -0.12, gy: -0.12, gz: 0.32, down: 0.12, follow: 0, yaw: 0.25, roll: -1.0, left: 0, arms: 1, bob: 0.4 };
// Recarga: el arma baja y se acerca al pecho (la coreografía de la izquierda la pone reloadMotion.js)
const LONG_RELOAD = { ...LONG_READY, sh: 0.55, down: 0.3, follow: 0.4, yaw: 0.18, bob: 0.5 };

/** @type {Readonly<Record<string, Readonly<Record<string, Readonly<CarryPose>>>>>} */
export const CARRY_PROFILES = Object.freeze({
  rifle: Object.freeze({
    aim: pose(LONG_AIM),
    ready: pose(LONG_READY),
    crouch: pose(LONG_CROUCH),
    sprint: pose(LONG_SPRINT),
    jump: pose(LONG_READY, { down: 0.3, bob: 0.6 }),
    slide: pose(LONG_READY, { down: 0.2, follow: 0.8 }),
    reload: pose(LONG_RELOAD),
    prone: pose(LONG_PRONE),
    crawl: pose(LONG_CRAWL)
  }),
  smg: Object.freeze({
    aim: pose(LONG_AIM),
    ready: pose(LONG_READY, { down: 0.38 }),
    crouch: pose(LONG_CROUCH),
    sprint: pose(LONG_SPRINT, { gy: -0.32, gz: 0.18 }),
    jump: pose(LONG_READY, { down: 0.3, bob: 0.6 }),
    slide: pose(LONG_READY, { down: 0.2, follow: 0.8 }),
    reload: pose(LONG_RELOAD),
    prone: pose(LONG_PRONE),
    crawl: pose(LONG_CRAWL)
  }),
  shotgun: Object.freeze({
    aim: pose(LONG_AIM),
    ready: pose(LONG_READY, { down: 0.45 }),
    crouch: pose(LONG_CROUCH, { down: 0.3 }),
    sprint: pose(LONG_SPRINT),
    jump: pose(LONG_READY, { down: 0.32, bob: 0.6 }),
    slide: pose(LONG_READY, { down: 0.2, follow: 0.8 }),
    reload: pose(LONG_RELOAD),
    prone: pose(LONG_PRONE),
    crawl: pose(LONG_CRAWL)
  }),
  // Francotirador: más pesado, más bajo en guardia
  sniper: Object.freeze({
    aim: pose(LONG_AIM, { bob: 0.2 }),
    ready: pose(LONG_READY, { down: 0.55, follow: 0.5, bob: 0.7 }),
    crouch: pose(LONG_CROUCH, { down: 0.38, follow: 0.6 }),
    sprint: pose(LONG_SPRINT, { down: -0.5, gy: -0.4 }),
    jump: pose(LONG_READY, { down: 0.45, follow: 0.5, bob: 0.5 }),
    slide: pose(LONG_READY, { down: 0.3, follow: 0.7 }),
    reload: pose(LONG_RELOAD, { down: 0.35 }),
    prone: pose(LONG_PRONE),
    crawl: pose(LONG_CRAWL)
  }),
  // Ametralladora ligera: pesada, a la cadera en guardia (la culata bajo el brazo), al hombro solo al apuntar
  lmg: Object.freeze({
    aim: pose(LONG_AIM, { bob: 0.2 }),
    ready: pose(LONG_READY, { sh: 0.35, gx: -0.12, gy: -0.42, gz: 0.24, down: 0.22, follow: 0.45, yaw: 0.06, bob: 0.6 }),
    crouch: pose(LONG_READY, { sh: 0.5, gx: -0.12, gy: -0.38, gz: 0.24, down: 0.1, follow: 0.6, yaw: 0.06, bob: 0.4 }),
    sprint: pose(LONG_SPRINT, { gy: -0.42, gz: 0.2, down: -0.45, yaw: 0.85 }),
    jump: pose(LONG_READY, { sh: 0.35, gx: -0.12, gy: -0.42, gz: 0.24, down: 0.3, follow: 0.45, bob: 0.4 }),
    slide: pose(LONG_READY, { sh: 0.5, down: 0.25, follow: 0.7 }),
    reload: pose(LONG_RELOAD, { sh: 0.3, gy: -0.36, gz: 0.24 }),
    prone: pose(LONG_PRONE),
    crawl: pose(LONG_CRAWL)
  }),
  // Pistola y revólver: a dos manos en guardia baja (los brazos bajos, la boca hacia el suelo delante), arriba al
  // apuntar; al esprintar, a una mano junto al pecho con la boca hacia arriba
  handgun: Object.freeze({
    aim: pose({ sh: 0, gx: -0.04, gy: -0.14, gz: 0.48, down: 0, follow: 1, left: 1, arms: 1, bob: 0.3 }),
    ready: pose({ sh: 0, gx: -0.05, gy: -0.36, gz: 0.4, down: 0.62, follow: 0.45, left: 1, arms: 1, bob: 0.8 }),
    sprint: pose({ sh: 0, gx: -0.17, gy: -0.24, gz: 0.16, down: -1.2, follow: 0, yaw: 0.25, roll: 0.15, left: 0, arms: 1, bob: 1 }),
    jump: pose({ sh: 0, gx: -0.05, gy: -0.32, gz: 0.4, down: 0.45, follow: 0.5, left: 1, arms: 1, bob: 0.6 }),
    slide: pose({ sh: 0, gx: -0.04, gy: -0.2, gz: 0.45, down: 0.1, follow: 0.9, left: 1, arms: 1 }),
    reload: pose({ sh: 0, gx: -0.06, gy: -0.3, gz: 0.34, down: 0.35, follow: 0.35, yaw: 0.2, left: 1, arms: 1, bob: 0.5 }),
    prone: pose({ sh: 0, gx: -0.05, gy: -0.1, gz: 0.42, down: 0.04, follow: 0.45, left: 1, arms: 1 }),
    crawl: pose({ sh: 0, gx: -0.12, gy: -0.12, gz: 0.3, down: 0.1, follow: 0, yaw: 0.2, roll: -0.9, left: 0, arms: 1, bob: 0.4 })
  }),
  // RPG-7 y Javelin: el tubo al hombro derecho (al lado de la cabeza); en guardia la boca algo baja, al esprintar
  // el tubo inclinado hacia arriba sobre el hombro
  launcher: Object.freeze({
    aim: pose({ sh: 0, gx: -0.22, gy: 0.06, gz: 0.2, down: 0, follow: 1, left: 1, arms: 1, bob: 0.2 }),
    ready: pose({ sh: 0, gx: -0.22, gy: 0.03, gz: 0.18, down: 0.18, follow: 0.55, left: 1, arms: 1, bob: 0.5 }),
    sprint: pose({ sh: 0, gx: -0.22, gy: 0.02, gz: 0.14, down: -0.4, follow: 0, left: 1, arms: 1, bob: 0.7 }),
    jump: pose({ sh: 0, gx: -0.22, gy: 0.03, gz: 0.18, down: 0.1, follow: 0.5, left: 1, arms: 1, bob: 0.4 }),
    slide: pose({ sh: 0, gx: -0.22, gy: 0.03, gz: 0.18, down: 0.05, follow: 0.8, left: 1, arms: 1 }),
    reload: pose({ sh: 0, gx: -0.22, gy: 0.06, gz: 0.2, down: 0, follow: 0.6, left: 1, arms: 1 }),
    prone: pose({ sh: 0, gx: -0.2, gy: 0.0, gz: 0.2, down: 0.04, follow: 0.45, left: 1, arms: 1 }),
    crawl: pose({ sh: 0, gx: -0.2, gy: 0.0, gz: 0.18, down: 0.05, follow: 0, left: 1, arms: 1 })
  }),
  // M2 llevada: en brazos, baja y pegada al cuerpo (soldierAvatar.js M2_CARRY_*), en todos los estados del suelo
  hmg: Object.freeze({
    ready: pose({ sh: 0, gx: -0.12, gy: -0.27, gz: 0.24, down: 0, follow: 0.3, left: 1, arms: 1, bob: 0.4 })
  }),
  // Mortero y tatuco llevados (sin emplazar): el tubo en las dos manos delante del pecho
  tube: Object.freeze({
    ready: pose({ sh: 0, gx: -0.13, gy: -0.3, gz: 0.28, down: 0.35, follow: 0.35, left: 1, arms: 1, bob: 0.6 }),
    sprint: pose({ sh: 0, gx: -0.12, gy: -0.34, gz: 0.2, down: -0.5, follow: 0, yaw: 0.8, roll: -0.4, left: 1, arms: 1, bob: 1 })
  }),
  // Machete y cuchillos: en la derecha, baja delante de la cadera con la hoja hacia delante; la izquierda del clip.
  // Al esprintar y al golpear, los brazos del clip
  melee: Object.freeze({
    ready: pose({ sh: 0, gx: -0.2, gy: -0.52, gz: 0.24, down: -0.35, follow: 0.25, yaw: -0.15, left: 0, arms: 0.85, bob: 0.6 }),
    jump: pose({ sh: 0, gx: -0.22, gy: -0.45, gz: 0.22, down: -0.45, follow: 0.2, yaw: -0.15, left: 0, arms: 0.7, bob: 0.4 })
  }),
  // Explosivos: en la derecha delante del pecho, a punto de lanzar; la izquierda del clip
  throwable: Object.freeze({
    ready: pose({ sh: 0, gx: -0.16, gy: -0.3, gz: 0.27, down: 0.25, follow: 0.3, left: 0, arms: 0.85, bob: 0.6 })
  })
});

/** Postura neutra (brazos del clip). */
const NEUTRAL_POSE = pose({});
/** Posturas que, si la clase no trae la suya, dejan los brazos al clip (el machete o una granada al esprintar, cuerpo a
 * tierra o arrastrándose; el mortero llevado cuerpo a tierra): las demás caen en la de reposo. */
const CLIP_IF_MISSING = new Set(['sprint', 'prone', 'crawl']);
/**
 * Postura de una clase de arma.
 * @param {string} cls clase (carryClassOf)
 * @param {string} key postura (CARRY_POSES)
 * @returns {Readonly<CarryPose>}
 */
export function carryPoseOf(cls, key) {
  if (key === 'stowed' || key === 'clip') return NEUTRAL_POSE;
  const p = CARRY_PROFILES[cls] || CARRY_PROFILES.rifle;
  if (p[key]) return p[key];
  return CLIP_IF_MISSING.has(key) ? NEUTRAL_POSE : p.ready;
}

/**
 * Peso de cada arma (0 ligera .. 1 la M2), de su multiplicador de velocidad en shared/config.js WEAPONS
 * (moveSpeedMult: 1.06 subfusil .. 0.72 M2): más peso, más lenta al subir a apuntar, más retraso al seguir la mirada y
 * menos balanceo.
 * @param {number | undefined} moveSpeedMult
 */
export function carryWeight(moveSpeedMult) {
  const m = Number.isFinite(moveSpeedMult) ? /** @type {number} */ (moveSpeedMult) : 1;
  return Math.max(0, Math.min(1, (1.08 - m) / 0.36));
}

/** Tiempo (s) de subir el arma a apuntar en tercera persona según su peso: 0.14 s el subfusil, ~0.4 s la M2. */
export const carryAdsTime = (weight) => 0.14 + 0.26 * weight;
/** Constante de tiempo (s) del retraso con que el arma sigue la mirada y los giros. */
export const carryLagTau = (weight) => 0.03 + 0.09 * weight;
/** Amplitud relativa del balanceo con el paso (las pesadas se balancean menos). */
export const carrySwayScale = (weight) => 1 - 0.55 * weight;
/** Mezcla entre posturas (s, constante de tiempo: ~0.2 s hasta el 95 %). */
export const CARRY_BLEND_TAU = 0.07;
/** Segundos que el arma sigue arriba (apuntando) tras disparar desde la guardia baja. */
export const CARRY_FIRE_HOLD_S = 1.4;
/** Sacar el arma al cambiarla: dura esto (s) y sube desde abajo. */
export const CARRY_DRAW_S = 0.32;
/** Cuánto baja el arma (rad del cañón y m de la muñeca) al empezar a sacarla. */
export const CARRY_DRAW_DIP = Object.freeze({ down: 0.95, y: -0.16, z: -0.06 });

/**
 * Qué postura toca según el estado. Entradas: { cls, state, moveMode, node, speed, ads, firing, reloading, sliding,
 * oneShot, deployed, dead, seated, driving, swimming, airborne, heal, drone, emote }.
 * - 'stowed': arma guardada (nadando, en el aire con paracaídas o en caída libre, conduciendo): no se dibuja.
 * - 'clip': manda el clip (muerto, golpe o lanzamiento en curso, arma emplazada, curándose, mando del dron, bailando).
 * @param {{ cls: string, state?: string, moveMode?: string, speed?: number, ads?: boolean, firing?: boolean,
 *   reloading?: boolean, sliding?: boolean, oneShot?: boolean, deployed?: boolean, dead?: boolean, seated?: boolean,
 *   driving?: boolean, swimming?: boolean, airborne?: boolean, busy?: boolean, crouching?: boolean }} s
 * @returns {string}
 */
export function selectCarryPose(s) {
  if (s.airborne || s.swimming || s.driving) return 'stowed';
  if (s.dead || s.deployed || s.busy || s.oneShot) return 'clip';
  const m = s.moveMode || 'idle';
  const speed = s.speed || 0;
  // La M2 llevada va en brazos en cualquier estado del suelo menos cuerpo a tierra
  const prone = m === 'prone_crawl' || m === 'prone_idle' || m === 'dive';
  if (s.cls === 'hmg') return prone ? 'clip' : 'ready';
  if (prone) return m === 'prone_crawl' && speed > 0.1 ? 'crawl' : 'prone';
  if (s.seated) return s.ads || s.firing ? 'aim' : 'ready';
  if (s.sliding || m === 'slide') return 'slide';
  if (m === 'jump' || m === 'fall' || m === 'vault') return 'jump';
  if (m === 'sprint' && speed > 3.2 && !s.ads) return 'sprint';
  if (s.reloading) return 'reload';
  if (s.ads || s.firing) return 'aim';
  return m === 'crouch_walk' || m === 'crouch_idle' || s.crouching ? 'crouch' : 'ready';
}

/** Postura actual (mezclada) nueva: la neutra. @returns {CarryPose} */
export function createCarryState() {
  return { ...NEUTRAL };
}

/**
 * Lleva la postura mezclada `cur` hacia `target` (sin asignar memoria): cada campo se acerca con la constante de tiempo
 * `tau` (s). Devuelve `cur`.
 * @param {CarryPose} cur
 * @param {Readonly<CarryPose>} target
 * @param {number} dt
 * @param {number} [tau]
 */
export function blendCarry(cur, target, dt, tau = CARRY_BLEND_TAU) {
  const k = dt > 0 ? 1 - Math.exp(-dt / Math.max(1e-3, tau)) : 0;
  for (let i = 0; i < CARRY_FIELDS.length; i++) {
    const f = CARRY_FIELDS[i];
    cur[f] += (target[f] - cur[f]) * k;
  }
  return cur;
}

/**
 * Constante de tiempo de la mezcla hacia la postura `key` con un arma de peso `weight`: hacia apuntar, la del peso
 * (subir el arma: carryAdsTime ≈ 3·tau); hacia lo demás, CARRY_BLEND_TAU (algo más lenta en las pesadas).
 * @param {string} key
 * @param {number} weight
 */
export function carryBlendTau(key, weight) {
  if (key === 'aim') return carryAdsTime(weight) / 3;
  return CARRY_BLEND_TAU * (1 + 0.5 * weight);
}

/**
 * Sacar el arma: de 0 (abajo) a 1 (en su sitio) a lo largo de CARRY_DRAW_S, con salida suave. `t` = s desde el cambio
 * (< 0: sin cambio en curso).
 * @param {number} t
 */
export function carryDrawLift(t) {
  if (!(t >= 0) || t >= CARRY_DRAW_S) return 1;
  const x = t / CARRY_DRAW_S;
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

/**
 * Balanceo del arma con el paso (sin asignar: escribe en `out` {x, y, pitch, yaw}). phase en rad (un ciclo = dos pasos),
 * amp 0..1 (postura × peso × velocidad).
 * @param {number} phase
 * @param {number} amp
 * @param {{ x: number, y: number, pitch: number, yaw: number }} out
 */
export function carrySway(phase, amp, out) {
  out.y = -0.012 * amp * Math.abs(Math.sin(phase));
  out.x = 0.008 * amp * Math.sin(phase);
  out.pitch = 0.035 * amp * Math.sin(phase * 2 + 0.6);
  out.yaw = 0.03 * amp * Math.sin(phase);
  return out;
}

/** Con el escudo levantado: el arma de una mano, por fuera de su borde derecho (m más a la derecha). */
const SHIELD_GUN_SHIFT = -0.15;
const _besideShield = new Map();
/**
 * Postura de la pistola o el machete con el escudo levantado en la izquierda: a una mano, al lado del borde del escudo;
 * corriendo, deslizándose o sin postura propia (el clip llevaría la derecha a través del panel), como en guardia.
 * @param {string} cls
 * @param {string} key
 * @returns {Readonly<CarryPose>}
 */
export function carryBesideShield(cls, key) {
  const id = `${cls}/${key}`;
  let p = _besideShield.get(id);
  if (!p) {
    const base = carryPoseOf(cls, key);
    if (key === 'clip' || key === 'stowed') p = base;
    else {
      const ready = carryPoseOf(cls, cls === 'melee' ? 'ready' : key === 'sprint' ? 'sprint' : key);
      const src = base.arms > 0 ? base : ready;
      p = Object.freeze({ ...src, gx: Math.min(src.gx, -0.05) + (cls === 'melee' ? 0 : SHIELD_GUN_SHIFT), left: 0, arms: Math.max(src.arms, 1) });
    }
    _besideShield.set(id, p);
  }
  return p;
}
