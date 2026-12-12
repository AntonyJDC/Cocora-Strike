// client/js/player/soldierClips.js
// Qué clip del soldado reproducir según el estado de juego (módulo puro: se prueba en Node).
// La ruta relativa a shared/ funciona en Node y en el navegador (donde ../../../shared/ se resuelve a /shared/).

import { PLAYER_STATE, MOVE_MODE, SWIM_CONFIG } from '../../../shared/config.js';

/** Nombres de los clips tal como vienen en los GLB de Meshy. */
export const SOLDIER_CLIPS = Object.freeze({
  idle: 'Idle',
  walk: 'walking_2_inplace',
  run: 'run_fast_3_inplace',
  crouch: 'Cautious_Crouch_Walk_Forward_inplace',
  jump: 'Jump_Run_inplace',
  swim: 'Swim_Idle',
  dead: 'Dead',
  slide: 'slide_light',
  punchLeft: 'Left_Jab_from_Guard',
  punchRight: 'Right_Jab_from_Guard',
  aim: 'Rifle_Aim_Turn_Right',
  // Armas (soldier_weapons.anim.glb, generados con Meshy: tools/build_weapon_anims.mjs)
  macheteSlash: 'machete_slash',
  macheteChop: 'machete_chop',
  throwOverhand: 'throw_overhand',
  placeMine: 'place_mine',
  kneelDown: 'kneel_down',
  kneelReload: 'kneel_reload',
  carryHeavy: 'carry_heavy',
  // Cuerpo a tierra (soldier_weapons.anim.glb): pose tendida con el fusil y arrastrarse
  proneIdle: 'prone_idle',
  proneCrawl: 'prone_crawl',
  // Universal Animation Library de Quaternius (CC0; soldier_ual.anim.glb, tools/build_ual_anims.mjs): brazada de
  // crol y reacciones a un impacto (en el torso, como suma: hitReaction.js)
  swimFwd: 'ual_swim_fwd',
  hitChest: 'ual_hit_chest',
  hitHead: 'ual_hit_head'
});

/** Velocidades (m/s) a las que los clips de caminar/correr/agachado se ven a ritmo 1:1. */
const WALK_CLIP_SPEED = 1.6;
const RUN_CLIP_SPEED = 5.6;
const CROUCH_CLIP_SPEED = 1.4;
/** Duración (s) de un ciclo de caminar y de correr en el GLB: con la velocidad dan la zancada de cada clip. */
const WALK_CLIP_CYCLE = 1.17;
const RUN_CLIP_CYCLE = 0.73;

/** Nodos del grafo de animación (máquina de estados + blend trees de Animouse, ver soldierAnimGraph.js). */
export const SOLDIER_NODES = Object.freeze({ loco: 'loco', crouch: 'crouch', jump: 'jump', swim: 'swim', swimFwd: 'swimFwd', slide: 'slide', dead: 'dead', kneel: 'kneel', prone: 'prone', idleLook: 'idleLook' });
/**
 * Nadar avanzando: brazada (un ciclo de 1,33 s) a ritmo 1 a la velocidad normal de nado y más rápida al apurar; por
 * debajo de SWIM_FWD_MIN_SPEED (o con SWIM_IDLE) flota de pie con Swim_Idle.
 */
export const SWIM_FWD_CLIP_SPEED = SWIM_CONFIG.swimSpeed;
export const SWIM_FWD_MIN_SPEED = 0.6;
/**
 * Reposo: el clip Idle de Meshy mira y gira el torso de izquierda a derecha sin parar (cabeza ±50°, cadera hasta 40°)
 * y se mezclaba también al arrancar a caminar. De pie y quieto se usa su primer instante como pose tranquila
 * (IDLE_CALM_CLIP, con respiración procedural en el avatar) y el giro completo solo tras IDLE_LOOK_AFTER_S quieto,
 * una vez (dura lo que el clip, IDLE_LOOK_DURATION_S), y vuelve a esperar.
 */
export const IDLE_CALM_CLIP = 'idle_calm';
export const IDLE_LOOK_AFTER_S = 7;
export const IDLE_LOOK_DURATION_S = 4;
/** Cuerpo a tierra: pose quieta (instante 0 de prone_idle) y velocidad (m/s) a la que el arrastre va a ritmo 1:1. */
export const PRONE_HOLD_CLIP = 'prone_hold';
export const PRONE_CRAWL_CLIP_SPEED = 0.375;
export const PRONE_ANCHORS = Object.freeze({ hold: 0, crawl: PRONE_CRAWL_CLIP_SPEED });
/** Ritmo del clip de arrodillarse para que dure lo que el montaje del mortero (1.6 s de clip / 1.1 s de montaje). */
export const KNEEL_CLIP_RATE = 1.6 / 1.1;
/** Pose de agachado quieto: un instante del clip de agachado convertido en clip propio (ancla 0 de su árbol). */
export const CROUCH_HOLD_CLIP = 'crouch_hold';
export const CROUCH_HOLD_AT_S = 0.35;
/** Anclas (m/s) de los árboles 1D: el valor de mezcla es la velocidad horizontal. */
export const LOCO_ANCHORS = Object.freeze({ idle: 0, walk: WALK_CLIP_SPEED, run: RUN_CLIP_SPEED });
export const CROUCH_ANCHORS = Object.freeze({ hold: 0, walk: CROUCH_CLIP_SPEED });

const NODE_OF_CLIP = Object.freeze({
  [SOLDIER_CLIPS.idle]: SOLDIER_NODES.loco,
  [SOLDIER_CLIPS.walk]: SOLDIER_NODES.loco,
  [SOLDIER_CLIPS.run]: SOLDIER_NODES.loco,
  [SOLDIER_CLIPS.crouch]: SOLDIER_NODES.crouch,
  [SOLDIER_CLIPS.jump]: SOLDIER_NODES.jump,
  [SOLDIER_CLIPS.swim]: SOLDIER_NODES.swim,
  [SOLDIER_CLIPS.swimFwd]: SOLDIER_NODES.swimFwd,
  [SOLDIER_CLIPS.slide]: SOLDIER_NODES.slide,
  [SOLDIER_CLIPS.dead]: SOLDIER_NODES.dead
});
const BLEND_OF_CLIP = Object.freeze({ [SOLDIER_CLIPS.walk]: WALK_CLIP_SPEED, [SOLDIER_CLIPS.run]: RUN_CLIP_SPEED, [SOLDIER_CLIPS.crouch]: CROUCH_CLIP_SPEED });

/**
 * Ritmo del árbol de locomoción para que los pies no patinen. Entre caminar y correr los dos clips van en fase
 * (SyncGroup) con un ciclo y una zancada que son la mezcla de ambos; el ritmo es velocidad / (zancada / ciclo).
 */
export function locomotionRate(speed, walkCycle = WALK_CLIP_CYCLE, runCycle = RUN_CLIP_CYCLE) {
  if (!(speed > 0.05)) return 1;
  if (speed <= WALK_CLIP_SPEED) return clampRate(speed / WALK_CLIP_SPEED);
  if (speed >= RUN_CLIP_SPEED) return clampRate(speed / RUN_CLIP_SPEED);
  const t = (speed - WALK_CLIP_SPEED) / (RUN_CLIP_SPEED - WALK_CLIP_SPEED);
  const cycle = (1 - t) * walkCycle + t * runCycle;
  const stride = (1 - t) * WALK_CLIP_SPEED * walkCycle + t * RUN_CLIP_SPEED * runCycle;
  return clampRate((speed * cycle) / stride);
}

function set(out, clip, timeScale = 1, loop = true, holdAt = -1, aim = 0) {
  out.node = NODE_OF_CLIP[clip] ?? SOLDIER_NODES.loco;
  out.blend = BLEND_OF_CLIP[clip] ?? 0;
  out.rate = timeScale;
  out.sit = false;
  out.skydive = false;
  out.parachute = false;
  out.rampDive = false;
  out.deployed = false;
  out.clip = clip;
  out.timeScale = timeScale;
  out.loop = loop;
  out.holdAt = holdAt;
  out.aim = aim;
  return out;
}

const clampRate = (v) => Math.max(0.55, Math.min(1.6, v));
/**
 * Agachado andando: la velocidad del juego (MOVEMENT_CONFIG.crouchSpeed 3.4 m/s, hasta ~3.6 con el subfusil) pide el clip
 * (1.4 m/s a ritmo 1) a ~2.5×; con el tope de 1.6 los pies patinaban un tercio. Hasta CROUCH_RATE_MAX, a la velocidad real.
 */
export const CROUCH_RATE_MAX = 2.6;
const clampCrouchRate = (v) => Math.max(0.55, Math.min(CROUCH_RATE_MAX, v));

/** Locomoción en suelo: un solo nodo (idle-caminar-correr) mezclado por la velocidad real, no por el modo. */
function loco(out, clip, timeScale, speed, aim) {
  set(out, clip, timeScale, true, -1, aim);
  out.blend = speed;
  out.rate = locomotionRate(speed);
  return out;
}

/**
 * Rellena `out` (sin asignar memoria) con { clip, timeScale, loop, holdAt, aim } y, para el grafo de animación,
 * { node, blend, rate }: nodo de la máquina de estados, valor del blend tree (m/s) y ritmo del nodo.
 * - holdAt >= 0: pose congelada en ese segundo del clip (sentado, caída libre, agachado quieto).
 * - aim: 0..1 peso de la pose de apuntado en la parte superior (con arma de fuego).
 * - sit: sentado en la bodega del avión (el avatar dobla las piernas de forma procedural).
 * - skydive / parachute: pose procedural de planeo o de manos en las bandas del paracaídas.
 * - deployed: arrodillado junto a un arma emplazada (mortero, tatuco).
 */
export function pickSoldierClip(out, state, moveMode, { isSliding = false, isCrouching = false, horizSpeed = null, armed = false, idleLook = false } = {}) {
  const speed = horizSpeed ?? 0;
  const aim = armed ? 1 : 0;

  if (state === PLAYER_STATE.DEAD) return set(out, SOLDIER_CLIPS.dead, 1, false);
  if (state === PLAYER_STATE.PLANE) {
    if (moveMode === MOVE_MODE.WALK_CABIN) return set(out, SOLDIER_CLIPS.walk, 1.1);
    if (moveMode === MOVE_MODE.RAMP_JUMP) {
      set(out, SOLDIER_CLIPS.jump, 1.2, false);
      out.rampDive = true;
      return out;
    }
    if (moveMode === MOVE_MODE.STAND) return set(out, SOLDIER_CLIPS.idle);
    set(out, SOLDIER_CLIPS.idle); // sentado en la bodega: idle arriba + piernas dobladas por pose procedural
    out.sit = true;
    return out;
  }
  // En un vehículo: sentado como en la bodega (idle arriba + piernas dobladas)
  if (state === PLAYER_STATE.VEHICLE || moveMode === MOVE_MODE.VEHICLE) {
    set(out, SOLDIER_CLIPS.idle, 0, true, 0);
    out.sit = true;
    return out;
  }
  // Caída libre y paracaídas: clip base congelado (cero balanceo flojo del idle) + pose aerodinámica rígida de
  // dos estados (planeo horizontal belly-to-earth <-> picada vertical head-first) o colgado firme del arnés
  if (state === PLAYER_STATE.SKYDIVING) {
    set(out, SOLDIER_CLIPS.idle, 0, true, 0);
    out.skydive = true;
    return out;
  }
  if (state === PLAYER_STATE.PARACHUTING) {
    set(out, SOLDIER_CLIPS.idle, 0, true, 0);
    out.parachute = true;
    return out;
  }
  if (state === PLAYER_STATE.SWIMMING || moveMode === MOVE_MODE.SWIM || moveMode === MOVE_MODE.SWIM_FAST || moveMode === MOVE_MODE.SWIM_IDLE || moveMode === MOVE_MODE.SWIMMING) {
    if (moveMode !== MOVE_MODE.SWIM_IDLE && speed >= SWIM_FWD_MIN_SPEED) {
      return set(out, SOLDIER_CLIPS.swimFwd, Math.max(0.6, Math.min(1.8, speed / SWIM_FWD_CLIP_SPEED)));
    }
    return set(out, SOLDIER_CLIPS.swim, moveMode === MOVE_MODE.SWIM_FAST ? 1.5 : 1);
  }

  if (isSliding || moveMode === MOVE_MODE.SLIDE) return set(out, SOLDIER_CLIPS.slide, 1, false);
  if (moveMode === MOVE_MODE.JUMP || moveMode === MOVE_MODE.FALL || moveMode === MOVE_MODE.VAULT) return set(out, SOLDIER_CLIPS.jump, 1, false, -1, aim * 0.5);
  // Cuerpo a tierra: árbol propio (pose tendida <-> arrastrarse); sin pose de apuntado de pie encima.
  // La plancha (DIVE) es la misma pose tendida, en el aire, hasta caer al suelo
  if (moveMode === MOVE_MODE.PRONE_CRAWL || moveMode === MOVE_MODE.PRONE_IDLE || moveMode === MOVE_MODE.DIVE) {
    const crawling = moveMode === MOVE_MODE.PRONE_CRAWL && speed > 0.1;
    set(out, crawling ? SOLDIER_CLIPS.proneCrawl : SOLDIER_CLIPS.proneIdle, 1, true, crawling ? -1 : 0, 0);
    out.node = SOLDIER_NODES.prone;
    out.blend = crawling ? speed : 0;
    // El clip avanza 0.375 m por ciclo: a la velocidad del juego (~1.15 m/s) va rápido; se acota para no agitarse
    out.rate = crawling ? Math.max(0.8, Math.min(2.4, speed / PRONE_CRAWL_CLIP_SPEED)) : 1;
    out.timeScale = out.rate;
    return out;
  }
  if (moveMode === MOVE_MODE.CROUCH_WALK) {
    set(out, SOLDIER_CLIPS.crouch, clampCrouchRate(speed / CROUCH_CLIP_SPEED), true, -1, aim);
    out.blend = speed;
    return out;
  }
  // Arrodillado junto al mortero emplazado: clip de arrodillarse (queda en su último fotograma, rodilla en tierra) y
  // manos en el tubo por IK (soldierAvatar.js); sin pose de apuntado
  if (moveMode === MOVE_MODE.DEPLOYED) {
    set(out, SOLDIER_CLIPS.kneelDown, KNEEL_CLIP_RATE, false, -1, 0);
    out.node = SOLDIER_NODES.kneel;
    out.deployed = true;
    return out;
  }
  // Modo Equipos, reviviendo a un aliado: el mismo clip de arrodillarse (rodilla en tierra junto al cuerpo), sin arma
  // emplazada ni pose de apuntado; el botiquín en la mano lo pone el avatar (isHealing)
  if (moveMode === MOVE_MODE.REVIVING) {
    set(out, SOLDIER_CLIPS.kneelDown, KNEEL_CLIP_RATE, false, -1, 0);
    out.node = SOLDIER_NODES.kneel;
    return out;
  }
  if (moveMode === MOVE_MODE.CROUCH_IDLE || (isCrouching && speed < 0.2)) {
    set(out, SOLDIER_CLIPS.crouch, 0, true, CROUCH_HOLD_AT_S, aim);
    out.blend = 0;
    out.rate = 1;
    return out;
  }
  if (moveMode === MOVE_MODE.SPRINT) return loco(out, SOLDIER_CLIPS.run, clampRate(speed / RUN_CLIP_SPEED), speed, 0);
  if (moveMode === MOVE_MODE.WALK) return loco(out, SOLDIER_CLIPS.walk, clampRate(speed / WALK_CLIP_SPEED), speed, aim);
  loco(out, SOLDIER_CLIPS.idle, 1, speed, aim);
  // Quieto un buen rato: una pasada del clip completo (mirar alrededor)
  if (idleLook && speed < 0.15) out.node = SOLDIER_NODES.idleLook;
  return out;
}
