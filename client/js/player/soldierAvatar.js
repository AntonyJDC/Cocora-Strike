// client/js/player/soldierAvatar.js
// Avatar de soldado con esqueleto (modelo Meshy del repo CocoraStrike, 24 huesos) que sustituye al antiguo avatar
// de piezas geométricas. Mantiene EXACTAMENTE la API pública que usan el jugador local, la red y los bots:
//   root, parachute, weapons, animate(...), setWeapon, setOpacity, setHealth, triggerDamageFlash,
//   triggerFireEffect, getMuzzleWorldPosition, dispose.
// La animación usa un grafo de Animouse sobre THREE.AnimationMixer (ver soldierAnimGraph.js): blend trees de
// locomoción (idle-caminar-correr) y de agachado mezclados por la velocidad, estados de salto, nado, deslizar y
// muerte con fundidos, golpes superpuestos y una pose de apuntado en la parte superior con arma de fuego.

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { PLAYER_STATE, MOVE_MODE, WEAPONS, DEPLOY_CONFIG, EXPLOSIVES, healDurationMs } from '/shared/mapData.js';
import { loadCocoraGltf, releaseCocoraScene, isSharedCocoraResource, markSharedCocoraResource, toToonMaterial } from '../world/cocoraAssets.js';
import { prepareAvatarMaterialsForFade, applyAvatarOpacity, applyActiveWeaponVisibility, readMuzzleWorldPosition, useAvatarCullSphere } from './avatarPerf.js';
import { attachAvatarMatrices } from './avatarMatrices.js';
import { pickSoldierClip, SOLDIER_CLIPS, SOLDIER_NODES, IDLE_LOOK_AFTER_S, IDLE_LOOK_DURATION_S } from './soldierClips.js';
import { createSoldierAnimGraph } from './soldierAnimGraph.js';
import { FOOT_IK, createFootIKState, updateFootIK } from './footIK.js';
import { solveTwoBoneIK, rotateBoneWorld, swingElbowToPole, protractToReach } from './boneIK.js';
import { applyDownedPose } from './downedPose.js';
import { reviveYawFor, reviveLeanAfterLook } from './reviveTarget.js';
import { reviveShiftGoal, stepReviveShiftToward } from '../../../shared/revive.js';
import { vehicleBase, VEHICLE_TYPES } from '../../../shared/vehicles.js';
import { mountForSeat } from '../../../shared/vehicleWeapons.js';
import { setM2LegFold } from './m2Legs.js';
import { TP_MEASURED_SUPPORT, SUPPORT_REACH, tpSupportOf, tpSupportTarget, tpSupportWarmTasks, stepReloadHandMix, reloadHandOnForend } from './tpSupport.js';
import { driveKindFor, handGrips } from '../world/vehicleControls.js';
import { sampleReloadMotion, createReloadSample } from './reloadMotion.js';
import { createAerodynamicFallState, stepAerodynamicFallPose } from './animation.js';
import { readRestPose, retargetClipsToBody } from './clipRetarget.js';
import { torsoAdditiveClip, hitReactionClipName } from './hitReaction.js';
import { parseEmoteField, EMOTES } from '/shared/emotes.js';
import { createSmokeFx } from './smokeFx.js';
import { DEPLOY_PROPS, createDeployProp, createMortarRound, setDeployElevation, kickDeployProp, stepDeployProp } from './deployProps.js';
import { lobElevationDeg } from '/shared/heavyFlight.js';
import { sampleRocketReload, sampleTubeReload, createRocketSample } from './fpArmsClips.js';
import { rocketShown, createRocketShown } from './rocketLoad.js';
import { clampMountPitch } from './m2Mount.js';
import { FLINCH_SEC, sampleDeployHands, sampleTripodReload } from './deployHands.js';
import { attachFingerHands, releaseFingerHands } from './handModel.js';
import { BASE_CHARACTER_FILE, CHARACTER_VARIANTS, CHARACTER_VARIANT_INDEX, AUTO_VARIANT_COUNT, resolveCharacterId } from './characterModels.js';
import { GRIP_POSES, createHandRig, applyHandGrip, pickGripPoses, measureFistGrip, FINGER_BONE_SUFFIXES } from './handGrip.js';
import { sampleDetonatorGesture, createDetonatorGestureSample } from './detonatorGesture.js';
import { createDetonatorModel, setDetonatorState, disposeExplosiveModel } from '../world/explosiveModels.js';
import { createTpHeal } from './tpHeal.js';
import { emoteLayerTarget, emoteAllowsLayer, stepEmoteBlend } from './emoteLayers.js';
import { createTpInteract, TP_STANCE } from './tpInteract.js';
import { carryBesideShield, carryClassOf, carryPoseOf, selectCarryPose, createCarryState, blendCarry, carryBlendTau, carryWeight, carryLagTau, carrySwayScale, carryDrawLift, carrySway, CARRY_FIRE_HOLD_S, CARRY_DRAW_S, CARRY_DRAW_DIP } from './tpCarry.js';
import { tpStockOf } from './tpSupport.js';
import { shieldHoldPose, shieldFistFrame } from './shieldCarry.js';
import { setBackOverShield, liftBack, SWIM_LIFT, measureHolsterFit, createHolsterRig, pickHolstered, syncHolsters, holsterShown, HOLSTER_ORDER, HOLSTER_SPOTS } from './tpHolster.js';

const SOLDIER_HEIGHT_M = 1.78;
/** Giro del modelo para que mire a +Z (frente del avatar en el juego). */
const SOLDIER_YAW = 0;
/**
 * Respaldo del agarre si no se puede medir la palma: empuñadura respecto a la muñeca (hueso RightHand), en metros y
 * en ejes del avatar con la pose de apuntado. Normalmente el arma se monta en el centro de la palma medido en la malla.
 */
const GRIP_OFFSET_M = new THREE.Vector3(0, -0.03, 0.07);
/**
 * Banco de tropa de CH-47 y AC-130 (medido en sus constructores, metros desde el punto de anclaje del jugador en
 * el piso): cara superior de la lona a 0.477 m y respaldo 0.329 m por detrás.
 */
export const TROOP_SEAT = Object.freeze({ seatTopY: 0.477, backZ: -0.329 });
/**
 * Calibración del soldado sentado (medida sobre la malla con piel):
 * - GLUTE_DEPTH: de la articulación de la cadera a la cara inferior de glúteo/muslo con el muslo horizontal.
 * - BACK_FROM_HIP: de la articulación de la cadera a la espalda (chaleco) en Z.
 * - BACK_GAP: holgura entre espalda y respaldo; SIT_LEAN: inclinación del tronco hacia el respaldo (rad).
 * - ANKLE_H / TOE_H: altura del tobillo y de la punta del pie sobre el piso con la bota plana.
 */
const GLUTE_DEPTH = 0.084;
const BACK_FROM_HIP = -0.139;
const BACK_GAP = 0.02;
const SIT_LEAN = 0.07;
const ANKLE_H = 0.157;
const TOE_H = 0.05;
/** Pantorrilla algo adelantada respecto a la vertical (rad): rodilla a ~93-97° con este banco. */
const SHIN_FWD = 0.1;
/** Inclinación del tronco hacia los mandos al conducir (rad sobre la del asiento): moto y bici, hacia el manubrio. */
const DRIVE_LEAN = Object.freeze({ wheel: 0.05, bar: 0.4, heli: 0.08 });
/**
 * Asiento del conductor (m desde sus pies, que van a SEATED_FEET_BELOW_SEAT bajo el asiento; ver applySeatedPose). Moto
 * y bici: cara de arriba del sillín del modelo (world/vehicleModels.js) y sin respaldo, la cadera justo sobre el punto
 * del asiento (con el banco de tropa quedaba 17 cm detrás y no llegaba al manubrio).
 */
const DRIVER_SEATS = Object.freeze({
  moto: Object.freeze({ seatTopY: 0.58, backZ: BACK_FROM_HIP - BACK_GAP }),
  bicycle: Object.freeze({ seatTopY: 0.52, backZ: BACK_FROM_HIP - BACK_GAP - 0.05 }),
  // Hummer y helicóptero: el conductor, 8 cm delante del respaldo (al borde del cojín, como se conduce)
  hummer: Object.freeze({ seatTopY: TROOP_SEAT.seatTopY, backZ: TROOP_SEAT.backZ + 0.08 }),
  helicopter: Object.freeze({ seatTopY: TROOP_SEAT.seatTopY, backZ: TROOP_SEAT.backZ + 0.08 })
});
/** Lo más que se adelanta además el tronco si las manos aún no llegan a los mandos (rad). */
const DRIVE_LEAN_MAX = 0.6;
/**
 * Manubrio (moto y bici) girado: los hombros lo siguen esta fracción de su giro y, si aún no llega, la clavícula del lado
 * de fuera se adelanta hasta DRIVE_PROTRACT rad (boneIK.protractToReach). A tope (±0.55 rad) el puño de fuera queda
 * ~18 cm más adelante y la mano se quedaba corta.
 */
const DRIVE_BAR_FOLLOW = 0.6;
const DRIVE_PROTRACT = 0.35;
const _drvWrist = [new THREE.Vector3(), new THREE.Vector3()];
const _drvHandQ = [new THREE.Quaternion(), new THREE.Quaternion()];
const _drvFingers = { right: 'grip', left: 'grip' };
const LEG_SIDES = [
  { sign: 1, upLeg: 'LeftUpLeg', leg: 'LeftLeg', foot: 'LeftFoot', toe: 'LeftToeBase', arm: 'LeftArm', fore: 'LeftForeArm', hand: 'LeftHand' },
  { sign: -1, upLeg: 'RightUpLeg', leg: 'RightLeg', foot: 'RightFoot', toe: 'RightToeBase', arm: 'RightArm', fore: 'RightForeArm', hand: 'RightHand' }
];
// Dónde y cómo se lleva cada arma (guardia, apuntar, esprint...): tpCarry.js
/**
 * M2 llevada (solo se dispara emplazada: shared/config.js deploy 'tripod'): en brazos, baja y pegada al cuerpo, sin
 * seguir del todo la mirada (tpCarry.js, clase 'hmg'). El modelo tiene el cañón subido M2_BARREL_UP rad en su propio marco
 * (está hecho para apoyarse en el suelo con su trípode); llevada se gira para que el cañón quede a nivel y algo más
 * hacia abajo (M2_CARRY_DOWN), con las patas colgando. La derecha en la empuñadura; la izquierda encima del cajón
 * (M2_CARRY_LEFT, espacio del arma), la palma hacia abajo, como quien carga el arma en brazos. El giro, la empuñadura y
 * el apoyo de encima son del modelo GLB (userData.isEraModel); con la M2 procedural de respaldo solo cambia dónde va.
 */
const M2_BARREL_UP = 0.395;
const M2_CARRY_DOWN = 0.12;
const M2_CARRY_LEFT = new THREE.Vector3(0, 0.15, 0.3);
/** Centro de la empuñadura de pistola de la M2 (espacio del arma; el modelo no trae gripPos: su origen va encima). */
const M2_GRIP = new THREE.Vector3(0, -0.09, 0.075);
const _m2CarryQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), M2_BARREL_UP + M2_CARRY_DOWN);
/** Mano izquierda encima del arma en vez de debajo: la de debajo girada media vuelta alrededor del cañón. */
const _qOverTop = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
const _qNone = new THREE.Quaternion();
/**
 * Reanimar (modo Equipos), con el pecho del compañero caído conocido (setReviveTarget, reviveTarget.js) y a su alcance:
 * de rodillas, girado hacia él e inclinado, la derecha le aprieta el pecho con la palma (REVIVE_PRESS_HZ veces por
 * segundo, REVIVE_PRESS_M) y la izquierda sigue con el botiquín sobre la rodilla levantada, como en el clip. Sin él, o
 * si no llega (la muñeca a más de REVIVE_REACH_TOL del punto con todo inclinado), de rodillas sin más: no aprieta el aire.
 * La inclinación (REVIVE_LEAN) descuenta la que ya da la mirada hacia abajo (la cabeza no se mete en el cuerpo), y si no
 * llega se inclina más desde la cintura (REVIVE_LEAN_EXTRA) y adelanta el hombro (REVIVE_PROTRACT).
 */
const REVIVE_LEAN = 0.55;
const REVIVE_NECK = 0.15;
const REVIVE_LEAN_EXTRA = 0.5;
const REVIVE_PROTRACT = 0.3;
const REVIVE_REACH_TOL = 0.05;
/** Cuánto se atenúa la inclinación de la mirada (arriba/abajo) mientras se reanima: la postura la manda la tarea. */
const REVIVE_LOOK_DAMP = 0.7;
/**
 * Con el compañero conocido, el cuerpo de rodillas gira hacia él (rad/s de la mezcla) de modo que su pecho quede
 * delante de la cadera, que el clip de arrodillarse deja ~27 cm a la izquierda de la raíz (REVIVE_HIP_SIDE, con lo que
 * la palma queda algo hacia dentro).
 */
const REVIVE_TURN_RATE = 5;
const REVIVE_HIP_SIDE = 0.21;
/** Pecho de un caído (para quien lo reanima): sobre el hueso Spine01 tendido, la superficie del chaleco y la mochila. */
const REVIVE_CHEST_ABOVE = 0.1;
const REVIVE_PRESS_HZ = 1.7;
const REVIVE_PRESS_M = 0.025;
/** Palma hacia abajo: la derecha de la empuñadura girada un cuarto de vuelta sobre el frente del avatar. */
const _qPalmDownR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
const _reviveTarget = new THREE.Vector3();
const _reviveLeft = new THREE.Vector3();
/** Huesos que mueve la pose de reanimar (se guarda la del clip para mezclar). */
const REVIVE_BONES = Object.freeze(['Spine01', 'Spine02', 'neck', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'LeftArm', 'LeftForeArm', 'LeftHand']);
const _reviveSaved = REVIVE_BONES.map(() => new THREE.Quaternion());
const _reviveGoal = new THREE.Vector3();
const _reviveLeftQ = new THREE.Quaternion();
/** Acercamiento del cuerpo al reanimar desde lejos (shared/revive.js), temporales. */
const _shiftCur = { x: 0, z: 0 };
const _shiftGoal = { x: 0, z: 0 };
/**
 * Postura del arma en tercera persona (tpCarry.js): giro del arma respecto a la raíz, mano derecha en el mundo,
 * culata, balanceo del paso y entradas de la selección (temporales compartidos: sin asignar por fotograma).
 */
const _qCarry = new THREE.Quaternion();
/** Artillero: cuánto queda el centro del cuerpo detrás de las empuñaduras de la M2 (m) y su desplazamiento (temporal). */
const GUNNER_BACK = 0.36;
const _gunnerShift = { x: 0, z: 0 };
const _qHandW = new THREE.Quaternion();
const _qMountInv = new THREE.Quaternion();
const _carryEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _gripT = new THREE.Vector3();
const _stockT = new THREE.Vector3();
const _stockV = new THREE.Vector3();
const _sway = { x: 0, y: 0, pitch: 0, yaw: 0 };
const _carryIn = { cls: 'rifle', state: '', moveMode: '', speed: 0, ads: false, firing: false, reloading: false, sliding: false, oneShot: false, deployed: false, dead: false, seated: false, driving: false, swimming: false, airborne: false, busy: false, crouching: false };
/** Ciclo de paso (m por ciclo de dos pasos) de caminar y de correr: el balanceo del arma va al ritmo de los pies. */
const GAIT_CYCLE_WALK = 1.87;
const GAIT_CYCLE_RUN = 4.1;
/** Con la animación a saltos (lejos, animLod.js) sin balanceo ni retraso del arma: no se notan y ahorran trabajo. */
const CARRY_DETAIL_MAX_STRIDE = 2;
/** Pivote de vuelo (altura del vientre): el cuerpo gira a su alrededor para descenso controlado sin invertirse. */
const FLIGHT_PIVOT_Y = 1.0;
/**
 * Poses tácticas de manos respecto al cuello (dentro del alcance real de ~0.46 m del brazo para no estirar la malla):
 * - SKYDIVE_HAND: posición Boxman (codos flexionados ~90° a altura de hombros, antebrazos firmes hacia adelante).
 * - SKYDIVE_DIVE_HAND: pegados firmemente a los costados del torso con manos apuntando atrás/arriba en picada.
 * - CHUTE_HAND: levantadas de forma natural sujetando los elevadores del arnés a altura de cabeza/hombros.
 */
const SKYDIVE_HAND = { x: 0.40, y: 0.18, z: 0.22 };
const SKYDIVE_DIVE_HAND = { x: 0.20, y: -0.44, z: -0.06 };
const RAMP_DIVE_HAND = { x: 0.42, y: 0.20, z: 0.24 };
const CHUTE_HAND = { x: 0.21, y: 0.21, z: 0.14 };
/** Seguimiento firme del rumbo de cámara en el aire (1/s), sin giros rezagados que provoquen volteretas. */
const AIR_YAW_FOLLOW = 11.0;
/** Huesos que toma la pose de apuntado (sin columna ni cabeza: el clip original gira el torso). */
const AIM_BONES = ['LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand'];

const FOOT_SIDES = [
  { up: 'LeftUpLeg', leg: 'LeftLeg', foot: 'LeftFoot' },
  { up: 'RightUpLeg', leg: 'RightLeg', foot: 'RightFoot' }
];
/** Desfase (m) por debajo del cual un pie no se corrige. */
const FOOT_IK_EPS_M = 0.01;
/** (x, z, refY) => cota del suelo (terreno, puentes, escaleras y pisos). La fija main.js al cargar el mapa. */
let _groundSampler = null;
export function setSoldierGroundSampler(fn) {
  _groundSampler = typeof fn === 'function' ? fn : null;
}

let _template = null; // { scene, clips: Map<string, AnimationClip>, aimPose: Map<string, Quaternion>, scale, offsetY }
let _loading = null;
/**
 * Cuerpos alternativos (characterModels.js: uniformes del Ejército de Meshy y personajes con el esqueleto de 24 huesos
 * de soldier.glb): reutilizan los clips y la pose de apuntado del soldado base; cada jugador recibe uno según el
 * personaje elegido o, con 'auto', su colorIdx. El que no carga cae al base.
 */
const SOLDIER_VARIANT_FILES = CHARACTER_VARIANTS.map((v) => v.file);
/** @type {Array<{ scene: THREE.Object3D, clips: Map<string, THREE.AnimationClip>, aimPose: Map<string, THREE.Quaternion>, scale: number, offsetY: number, mountQuat: THREE.Quaternion, mountPos: THREE.Vector3 }>} */
let _variants = [];

/** Escala, apoyo en el piso y montaje del arma de un cuerpo con piel (plantilla compartida o variante). */
function buildBodyTemplate(scene, sourceClips, baseRest, emotes = null, ual = null) {
  scene.rotation.y = SOLDIER_YAW;
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene, true);
  const scale = SOLDIER_HEIGHT_M / Math.max(0.01, box.max.y - box.min.y);
  const clips = retargetClipsToBody(sourceClips, scene, baseRest);
  // Gestos (bailes): vienen de otro rig de Meshy, con su propio reposo
  if (emotes) for (const [name, clip] of retargetClipsToBody(emotes.clips, scene, emotes.rest)) clips.set(name, clip);
  // Universal Animation Library (brazada y reacciones a impactos): otro rig, con su propio reposo, como los gestos.
  // Las reacciones se guardan además en versión de torso y suma (hitReaction.js), que es la que se reproduce
  if (ual) {
    for (const [name, clip] of retargetClipsToBody(ual.clips, scene, ual.rest)) clips.set(name, clip);
    for (const name of [SOLDIER_CLIPS.hitChest, SOLDIER_CLIPS.hitHead]) {
      if (clips.has(name)) clips.set(`${name}_torso_add`, torsoAdditiveClip(clips.get(name)));
    }
  }
  // Guardia de apuntado de ESTE cuerpo (primer fotograma del clip de rifle ya adaptado a sus huesos)
  const aimPose = extractPose(clips.get(SOLDIER_CLIPS.aim), AIM_BONES);
  // Sitios de las armas guardadas en el cuerpo (tpHolster.js), medidos en su malla en reposo: antes de la pose de apuntar
  let holsterFit = null;
  try {
    holsterFit = measureHolsterFit(scene, scale);
  } catch (err) {
    console.warn('[soldierAvatar] sin armas guardadas en el cuerpo:', err?.message || err);
  }
  return { scene, clips, aimPose, scale, offsetY: -box.min.y * scale, holsterFit, ...calibrateHandMount(scene, aimPose, scale) };
}


/**
 * Plantilla de cuerpo para un jugador: el personaje elegido en la sala ('base', 'selva', 'oficial', 'montana') o,
 * con 'auto', una variante fija por colorIdx (mismo índice = mismo uniforme en todos los clientes).
 */
export function soldierTemplateFor(colorIdx, character = 'auto') {
  const id = resolveCharacterId(character, colorIdx, _variants.map(Boolean));
  return id === 'base' ? _template : _variants[CHARACTER_VARIANT_INDEX[id]];
}

/**
 * Personaje cuyo cuerpo lleva el jugador (el de soldierTemplateFor: si su variante no cargó, 'base'); antes de cargar
 * (el soldado y sus variantes se publican juntos, preloadSoldierModel), el que le tocará con todas cargadas. Para que
 * la ropa de los brazos de primera persona (fpArmsOutfit.js) sea la misma.
 */
export function soldierCharacterId(colorIdx, character = 'auto') {
  return resolveCharacterId(character, colorIdx, _template ? _variants.map(Boolean) : null);
}

/**
 * Copia del personaje en una pose de reposo (primer tramo del clip de espera) para retratos de la sala: mide
 * SOLDIER_HEIGHT_M, con los pies en y = 0 y mirando a +Z. null si el soldado aún no cargó.
 * @param {string} character id de shared/loadout.js
 */
export function createSoldierPortraitModel(character) {
  const tpl = soldierTemplateFor(0, character);
  if (!tpl) return null;
  const body = cloneSkinned(tpl.scene);
  body.scale.setScalar(tpl.scale);
  body.position.y = tpl.offsetY;
  const idle = tpl.clips.get(SOLDIER_CLIPS.idle);
  if (idle) {
    const mixer = new THREE.AnimationMixer(body);
    mixer.clipAction(idle).play();
    // Sin detener la acción: al detenerla el mezclador devuelve los huesos a la pose de enlace (T)
    mixer.setTime(Math.min(0.6, idle.duration * 0.25));
  }
  const holder = new THREE.Group();
  holder.add(body);
  holder.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
  return holder;
}

/** Con qué se arma la plantilla de un personaje que llega más tarde: clips y reposos, los mismos para todos. */
let _variantSource = null;
/** Cargas en curso o hechas de personajes sueltos (índice de CHARACTER_VARIANTS → promesa). */
const _variantJobs = new Map();

/** Descarga y arma un personaje; null si no se pudo (no impide jugar con los demás). */
async function loadVariant(i) {
  const file = SOLDIER_VARIANT_FILES[i];
  try {
    const g = await loadCocoraGltf(file);
    const { clips, baseRest, emotes, ual } = _variantSource;
    return buildBodyTemplate(g.scene, clips, baseRest, emotes, ual);
  } catch (err) {
    console.warn(`[soldierAvatar] variante no disponible (${file}):`, err?.message || err);
    return null;
  }
}

/**
 * ¿Está ya el cuerpo de este personaje (o se sabe que no cargará)? Mientras no, sus avatares salen con el soldado base:
 * quien los crea los rehace al estar listo (net/network.js, ui/lobbyShowcase.js).
 */
export function isSoldierCharacterReady(character) {
  const i = CHARACTER_VARIANT_INDEX[character];
  return i === undefined || _variants[i] !== undefined;
}

/**
 * Carga un personaje si aún no está: al arrancar solo van los uniformes que reparte 'auto' y el propio; los demás, cuando
 * alguien de la sala lo lleva o al abrir el selector (eran ~20 cuerpos, sus texturas y sus clips en cada carga).
 * @param {string} character id de shared/loadout.js
 * @returns {Promise<void>}
 */
export async function ensureSoldierCharacter(character) {
  const i = CHARACTER_VARIANT_INDEX[character];
  if (i === undefined) return;
  await _loading;
  if (!_variantSource) _variants[i] ??= null; // el soldado no cargó: no habrá variantes
  if (_variants[i] !== undefined) return;
  let job = _variantJobs.get(i);
  if (!job) {
    job = loadVariant(i).then((tpl) => {
      _variants[i] = tpl;
      _variantJobs.delete(i);
    });
    _variantJobs.set(i, job);
  }
  await job;
}

/**
 * Suelta un personaje que nadie lleva (tras dibujar su retrato): geometría, texturas e imágenes. Quien llama se asegura de
 * que ningún avatar lo usa; si alguien lo elige después, se vuelve a cargar (de la caché del navegador).
 */
export function releaseSoldierCharacter(character) {
  const i = CHARACTER_VARIANT_INDEX[character];
  if (i === undefined || i < AUTO_VARIANT_COUNT || !_variants[i]) return;
  releaseCocoraScene(_variants[i].scene);
  _variants[i] = undefined;
}

/**
 * Precarga el soldado, sus clips, los uniformes de 'auto' y los personajes pedidos (una vez). Resuelve a true si quedó
 * listo. Los demás personajes: ensureSoldierCharacter.
 * @param {string[]} [characters]
 */
export function preloadSoldierModel(characters = []) {
  _loading ??= (async () => {
    try {
      const [base, moves, combat, weaponAnims, emoteAnims, ualAnims] = await Promise.all([
        loadCocoraGltf(BASE_CHARACTER_FILE),
        loadCocoraGltf('characters/soldier_moves.anim.glb'),
        loadCocoraGltf('characters/soldier_combat.anim.glb'),
        // Machete, lanzamientos, mina, arrodillarse y cargar armas pesadas (opcional: sin él quedan los de respaldo)
        loadCocoraGltf('characters/soldier_weapons.anim.glb').catch((err) => {
          console.warn('[soldierAvatar] clips de armas no disponibles:', err?.message || err);
          return { animations: [] };
        }),
        // Gestos (bailes; shared/emotes.js). Opcional: sin él no hay bailes
        loadCocoraGltf('characters/emotes.anim.glb').catch((err) => {
          console.warn('[soldierAvatar] gestos no disponibles:', err?.message || err);
          return null;
        }),
        // Brazada y reacciones a impactos (Universal Animation Library). Opcional: sin él se nada de pie y no hay sacudón
        loadCocoraGltf('characters/soldier_ual.anim.glb').catch((err) => {
          console.warn('[soldierAvatar] clips de la Universal Animation Library no disponibles:', err?.message || err);
          return null;
        })
      ]);
      const clips = new Map();
      for (const c of [...base.animations, ...moves.animations, ...combat.animations, ...weaponAnims.animations]) {
        clips.set(c.name, pinRootMotion(c));
      }
      const baseRest = readRestPose(base.scene);
      // Los gestos traen su esqueleto como nodos sueltos (sin piel): son huesos los que se llaman como los del soldado
      const emotes = emoteAnims?.animations.length
        ? { clips: new Map(emoteAnims.animations.map((c) => [c.name, c])), rest: readRestPose(emoteAnims.scene, (o) => baseRest.quats.has(o.name)) }
        : null;
      const ual = ualAnims?.animations.length
        ? { clips: new Map(ualAnims.animations.map((c) => [c.name, c])), rest: readRestPose(ualAnims.scene, (o) => baseRest.quats.has(o.name)) }
        : null;
      const baseTpl = buildBodyTemplate(base.scene, clips, baseRest, emotes, ual);
      // Variantes opcionales: una que falle (null) no impide jugar con las demás (o con el soldado base). Se conserva la
      // posición de cada archivo para que el personaje elegido sea el mismo cuerpo; undefined = aún sin cargar
      _variantSource = { clips, baseRest, emotes, ual };
      const wanted = new Set(characters.map((id) => CHARACTER_VARIANT_INDEX[id]).filter((i) => i !== undefined));
      for (let i = 0; i < AUTO_VARIANT_COUNT; i++) wanted.add(i);
      const list = new Array(SOLDIER_VARIANT_FILES.length).fill(undefined);
      await Promise.all([...wanted].map(async (i) => {
        list[i] = await loadVariant(i);
      }));
      _variants = list;
      // El base se publica con las variantes ya resueltas: entre medias soldierCharacterId (la ropa de los brazos de
      // primera persona) habría resuelto 'base' con las variantes aún sin cargar, distinto del cuerpo que acaba llevando
      _template = baseTpl;
      return true;
    } catch (err) {
      console.warn('[soldierAvatar] no se pudo cargar el soldado:', err?.message || err);
      return false;
    }
  })();
  return _loading;
}

// Calcula una sola vez cómo montar el arma en la mano: con la pose de apuntado aplicada, el cañón (+Z del arma)
// debe quedar hacia el frente del avatar y horizontal. Así no hay que ajustar ángulos a mano por cada rig.
function calibrateHandMount(scene, aimPose, scale) {
  const bones = new Map();
  scene.traverse((o) => { if (o.isBone) bones.set(o.name, o); });
  const hand = bones.get('RightHand');
  if (!hand) return { mountQuat: new THREE.Quaternion(), mountPos: new THREE.Vector3(), palmL: null };
  // Centro de cada palma en el espacio del hueso de la mano (se mide en la pose de reposo, antes de apuntar)
  scene.updateMatrixWorld(true);
  const palmR = measurePalm(scene, hand);
  const palmL = measurePalm(scene, bones.get('LeftHand'));
  const saved = new Map();
  for (const [name, q] of aimPose) {
    const b = bones.get(name);
    if (!b) continue;
    saved.set(b, b.quaternion.clone());
    b.quaternion.copy(q);
  }
  scene.updateMatrixWorld(true);
  const handQuat = hand.getWorldQuaternion(new THREE.Quaternion());
  const handScale = hand.getWorldScale(new THREE.Vector3()).x;
  const inv = handQuat.clone().invert();
  const mountQuat = inv.clone(); // handQuat * mountQuat = identidad (ejes del avatar)
  // Empuñadura en el centro de la palma de ESTE cuerpo (cada malla tiene la mano a otra distancia de la muñeca); sin
  // medida, el desplazamiento fijo: metros del avatar -> unidades de la plantilla -> espacio local del hueso
  const mountPos = palmR ? palmR.clone() : GRIP_OFFSET_M.clone().divideScalar(scale).applyQuaternion(inv).divideScalar(handScale);
  // Orientación de cada mano RESPECTO AL ARMA en la pose de apuntado (el arma calibrada = ejes del avatar): la
  // primera persona la reutiliza para que las palmas envuelvan empuñadura y guardamanos
  const rightHandRel = handQuat.clone();
  const leftHandRel = bones.get('LeftHand') ? bones.get('LeftHand').getWorldQuaternion(new THREE.Quaternion()) : handQuat.clone();
  for (const [b, q] of saved) b.quaternion.copy(q); // la plantilla vuelve a su pose de reposo antes de clonarse
  scene.updateMatrixWorld(true);
  // Mango dentro del puño cerrado (cuerpos con dedos): cuchillo y machete
  const fistR = measureFistGrip(hand, bones, 'Right');
  const fistL = measureFistGrip(bones.get('LeftHand'), bones, 'Left');
  // Manos rígidas (La garra, sin huesos de dedos): el mismo marco medido en la palma, para lo que se sostiene o se toca
  // (curarse, los mandos del vehículo, el asa del escudo): sin él los brazos se quedaban colgando
  const gripR = fistR || rigidFist(hand, palmR);
  const gripL = fistL || rigidFist(bones.get('LeftHand'), palmL);
  return { mountQuat, mountPos, rightHandRel, leftHandRel, palmL, fistR, fistL, gripR, gripL };
}

/**
 * Marco del puño (handGrip.measureFistGrip) de una mano sin dedos: en el reposo en pose A los nudillos siguen la mano y el
 * pulgar mira al frente (+Z del cuerpo).
 * @param {THREE.Bone | undefined} hand
 * @param {THREE.Vector3 | null} palm centro de la palma en el espacio del hueso
 */
function rigidFist(hand, palm) {
  if (!hand || !palm) return null;
  const y = hand.localToWorld(palm.clone()).sub(hand.getWorldPosition(new THREE.Vector3())).normalize();
  const z = new THREE.Vector3(0, 0, 1).addScaledVector(y, -y.z).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).premultiply(hand.getWorldQuaternion(new THREE.Quaternion()).invert());
  return { pos: palm.clone(), quat };
}

/**
 * Centro de la palma: centroide (en la pose de reposo) de los vértices cuyo hueso dominante es `hand`, expresado en
 * el espacio local de ese hueso, así sirve en cualquier pose. null si la malla no tiene vértices de esa mano.
 * @param {THREE.Object3D} scene
 * @param {THREE.Bone | undefined} hand
 */
function measurePalm(scene, hand) {
  if (!hand) return null;
  const sum = new THREE.Vector3();
  const v = new THREE.Vector3();
  let n = 0;
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const idx = o.skeleton.bones.indexOf(hand);
    // Los dedos (huesos hijos de la mano) cuentan como mano: la palma medida es la misma que sin ellos
    const underHand = (b) => {
      for (let p = b?.parent; p; p = p.parent) if (p === hand) return true;
      return false;
    };
    const fingerIdx = new Set(o.skeleton.bones.map((b, i) => (underHand(b) ? i : -1)).filter((i) => i >= 0));
    const { position, skinIndex, skinWeight } = o.geometry.attributes;
    if (idx < 0 || !position || !skinIndex || !skinWeight) return;
    for (let i = 0; i < position.count; i++) {
      let best = -1;
      let bw = 0;
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (w > bw) { bw = w; best = skinIndex.getComponent(i, k); }
      }
      if (best !== idx && !fingerIdx.has(best)) continue;
      v.fromBufferAttribute(position, i);
      o.applyBoneTransform(i, v);
      o.localToWorld(v);
      sum.add(hand.worldToLocal(v));
      n++;
    }
  });
  return n > 0 ? sum.divideScalar(n) : null;
}

const _qHandParent = new THREE.Quaternion();
/** Lleva un hueso (fracción `t`) a una orientación dada en el mundo. */
function slerpBoneToWorldQuat(bone, worldQuat, t) {
  if (!bone?.parent || t <= 0.001) return;
  bone.parent.getWorldQuaternion(_qHandParent).invert().multiply(worldQuat);
  bone.quaternion.slerp(_qHandParent, Math.min(1, t));
}

export function isSoldierModelReady() {
  return _template !== null;
}

const _smokeEmber = new THREE.Vector3();
const _smokeMouth = new THREE.Vector3();
const _smokeFwd = new THREE.Vector3();
const _smokeDir = new THREE.Vector3();

/** Peso del gesto frente a la locomoción (el mixer promedia: 30 frente a ~1 deja el baile casi puro). */
const EMOTE_WEIGHT = 30;
/** Segundos de transición al empezar y al cortar un gesto. */
const EMOTE_FADE_S = 0.25;
/** Peso del gesto por debajo del cual el arma vuelve a la mano al terminarlo (~0,1 s después). */
const EMOTE_WEAPON_BACK_AT = 0.55;

/** Porro (gesto «Echarse un porro»): papel blanco con la punta encendida, ~8 cm. */
function createCigarProp() {
  const g = new THREE.Group();
  g.name = 'cigarProp';
  const paper = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0045, 0.006, 0.075, 8),
    new THREE.MeshStandardMaterial({ color: 0xf1ece0, roughness: 0.9 })
  );
  paper.rotation.x = Math.PI / 2;
  const ember = new THREE.Mesh(
    new THREE.SphereGeometry(0.0065, 8, 6),
    new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0xff3300, emissiveIntensity: 2.2 })
  );
  ember.position.z = 0.04;
  ember.name = 'ember';
  g.add(paper, ember);
  g.userData.ember = ember;
  return g;
}

// Los clips "inplace" aún pueden desplazar la cadera en X/Z: se fija en su posición inicial para que el avatar
// no se separe de su posición de red (la altura sí se conserva: agacharse y caer bajan la cadera).
function pinRootMotion(clip) {
  for (const track of clip.tracks) {
    if (!track.name.endsWith('.position') || !/Hips/i.test(track.name)) continue;
    const v = track.values;
    const x0 = v[0];
    const z0 = v[2];
    for (let i = 0; i < v.length; i += 3) {
      v[i] = x0;
      v[i + 2] = z0;
    }
  }
  return clip;
}

// Primer fotograma de un clip como pose estática por hueso (para la postura de apuntado)
function extractPose(clip, bones) {
  const pose = new Map();
  if (!clip) return pose;
  for (const track of clip.tracks) {
    const [node, prop] = track.name.split('.');
    if (prop !== 'quaternion' || !bones.includes(node)) continue;
    pose.set(node, new THREE.Quaternion().fromArray(track.values, 0));
  }
  return pose;
}

const _lateral = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _flightUp = new THREE.Vector3();
const _upVec = new THREE.Vector3();
const _handPose = { x: 0, y: 0, z: 0 };
const _target = new THREE.Vector3();
const _neckLocal = new THREE.Vector3();
const _euler = new THREE.Euler();
const _yAxisUp = new THREE.Vector3(0, 1, 0);
const _qPitch = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _pA = new THREE.Vector3();
// Escudo antidisturbios levantado (shieldProp.js, shieldCarry.js): temporales de la mano izquierda en el asa
// (+Z adelante, +X la izquierda del jugador): abajo, hacia el centro y adelante, con el codo doblado
const _shieldQ = new THREE.Quaternion();
const _shieldH = new THREE.Vector3();
const _shieldV = new THREE.Vector3();
/** Lo que se adelanta el hombro izquierdo para llegar al asa (rad). */
const SHIELD_PROTRACT = 0.35;
const _pB = new THREE.Vector3();
const _pC = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _fpZeroTp = Object.freeze({ x: 0, y: 0, z: 0 });
const _vB = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _toe = new THREE.Vector3();
const _up = new THREE.Vector3();
const _side = new THREE.Vector3();
const _supShoulder = new THREE.Vector3();
const _supElbow = new THREE.Vector3();
const _supWrist = new THREE.Vector3();
/** Lo que puede girar la clavícula izquierda para que la mano llegue al guardamanos (rad; boneIK.protractToReach). */
const SUPPORT_PROTRACT = 0.3;

// ---------------------------------------------------------------------------------------------------------------
// Poses procedurales compartidas por el jugador y la tripulación de las aeronaves (misma calibración).
// Todas trabajan en el marco `frame` (un Object3D a escala métrica con el origen en el piso y +Z al frente).
// ---------------------------------------------------------------------------------------------------------------

/** Gira `bone` para que su hijo `child` apunte a `target` (mundo); `blend` 0..1. */
function aimBoneAt(bone, child, target, blend = 1) {
  if (!bone || !child || blend <= 0.001) return;
  bone.getWorldPosition(_pA);
  child.getWorldPosition(_pB);
  _vA.subVectors(_pB, _pA);
  _vB.subVectors(target, _pA);
  if (_vA.lengthSq() < 1e-10 || _vB.lengthSq() < 1e-10) return;
  _vA.normalize();
  _vB.normalize();
  const angle = _vA.angleTo(_vB);
  if (angle < 1e-4) return;
  _axis.crossVectors(_vA, _vB);
  if (_axis.lengthSq() < 1e-12) return;
  rotateBoneWorld(bone, _axis.normalize(), angle * blend);
}

/**
 * Rodilla de una pierna de longitudes fijas entre cadera y tobillo (marco local, +Z al frente): queda en el plano
 * vertical que los une, flexionada hacia delante. Si no alcanza, la pierna queda estirada hacia el tobillo.
 */
function solveKnee(hip, ankle, thigh, shin, out) {
  _vA.subVectors(ankle, hip);
  const d = Math.min(_vA.length(), thigh + shin - 1e-4);
  _vA.normalize();
  const a = (thigh * thigh - shin * shin + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, thigh * thigh - a * a));
  // Perpendicular a la pierna hacia el frente (+Z) dentro del plano vertical
  _vB.set(0, 0, 1).addScaledVector(_vA, -_vA.z);
  if (_vB.lengthSq() < 1e-8) _vB.set(0, 0, 1);
  _vB.normalize();
  return out.copy(hip).addScaledVector(_vA, a).addScaledVector(_vB, h);
}

/** Lleva una pierna a rodilla/tobillo dados (coordenadas de `frame`) y deja la bota plana sobre el piso. */
function placeLeg(frame, bones, side, kneeLocal, ankleLocal, blend) {
  const upLeg = bones.get(side.upLeg);
  const leg = bones.get(side.leg);
  const foot = bones.get(side.foot);
  const toe = bones.get(side.toe);
  if (!upLeg || !leg || !foot) return;
  aimBoneAt(upLeg, leg, frame.localToWorld(_pC.copy(kneeLocal)), blend);
  aimBoneAt(leg, foot, frame.localToWorld(_pC.copy(ankleLocal)), blend);
  if (toe) {
    // Punta del pie al frente y a la altura de la suela: bota apoyada sin hundirse ni levantarse
    frame.worldToLocal(foot.getWorldPosition(_pC));
    const footLen = foot.getWorldPosition(_pA).distanceTo(toe.getWorldPosition(_pB));
    const dy = _pC.y - TOE_H;
    const horiz = Math.sqrt(Math.max(0.0001, footLen * footLen - dy * dy));
    _toe.set(_pC.x + side.sign * 0.02, TOE_H, _pC.z + horiz);
    aimBoneAt(foot, toe, frame.localToWorld(_toe), blend);
  }
}

/**
 * Sentado (banco de tropa o butaca de cabina): cadera exactamente sobre el cojín, espalda junto al respaldo, muslos
 * casi paralelos al asiento, rodillas a ~95-100°, botas planas en el piso y manos sobre los muslos o los mandos.
 * Sustituye a la antigua rotación fija de cadera/rodilla sobre el clip, que hundía la pelvis en la lona y doblaba
 * la pierna derecha hacia atrás (el idle tiene una pierna adelantada).
 * @param {{ frame: THREE.Object3D, body: THREE.Object3D, bones: Map<string, THREE.Object3D> }} rig
 * @param {number} blend 0..1
 * @param {{ seatTopY: number, backZ: number, hands?: (THREE.Vector3|null)[] | null }} seat
 */
export function applySeatedPose(rig, blend, seat) {
  if (blend <= 0.01) return;
  const { frame, body, bones } = rig;
  const upL = bones.get('LeftUpLeg');
  const upR = bones.get('RightUpLeg');
  if (!upL || !upR) return;

  // 0) Pelvis de frente: el idle la deja girada (una pierna adelantada); se endereza sobre la vertical
  _up.set(0, 1, 0).transformDirection(frame.matrixWorld);
  frame.worldToLocal(upL.getWorldPosition(_pA));
  frame.worldToLocal(upR.getWorldPosition(_pB));
  rotateBoneWorld(bones.get('Hips'), _up, Math.atan2(_pA.z - _pB.z, _pA.x - _pB.x) * blend);

  // 1) Cadera sobre el cojín y espalda a BACK_GAP del respaldo (corrige la altura medida, no la supone)
  frame.worldToLocal(upL.getWorldPosition(_pA));
  frame.worldToLocal(upR.getWorldPosition(_pB));
  _hip.addVectors(_pA, _pB).multiplyScalar(0.5);
  const targetY = seat.seatTopY + GLUTE_DEPTH;
  const targetZ = seat.backZ + BACK_GAP - BACK_FROM_HIP;
  const bodyScale = body.parent ? body.parent.getWorldScale(_pC).y / frame.getWorldScale(_vA).y : 1;
  body.position.y += ((targetY - _hip.y) * blend) / bodyScale;
  body.position.z += ((targetZ - _hip.z) * blend) / bodyScale;

  // 2) Tronco apoyado en el respaldo
  _side.set(1, 0, 0).transformDirection(frame.matrixWorld);
  rotateBoneWorld(bones.get('Spine01'), _side, -SIT_LEAN * blend);

  // 3) Piernas: muslo hasta la rodilla (pendiente justa para que la pantorrilla baje vertical hasta el tobillo)
  for (const side of LEG_SIDES) {
    const up = bones.get(side.upLeg);
    const leg = bones.get(side.leg);
    const foot = bones.get(side.foot);
    if (!up || !leg || !foot) continue;
    const thigh = up.getWorldPosition(_pA).distanceTo(leg.getWorldPosition(_pB)) / frame.getWorldScale(_vA).y;
    const shin = leg.getWorldPosition(_pA).distanceTo(foot.getWorldPosition(_pB)) / frame.getWorldScale(_vA).y;
    frame.worldToLocal(up.getWorldPosition(_hip));
    const drop = _hip.y - ANKLE_H;
    const shinDown = shin * Math.cos(SHIN_FWD);
    const sinT = Math.max(-0.2, Math.min(0.7, (drop - shinDown) / Math.max(0.05, thigh)));
    const cosT = Math.sqrt(1 - sinT * sinT);
    _knee.set(_hip.x + side.sign * 0.03, _hip.y - thigh * sinT, _hip.z + thigh * cosT);
    _ankle.set(_hip.x + side.sign * 0.05, _knee.y - shinDown, _knee.z + shin * Math.sin(SHIN_FWD));
    placeLeg(frame, bones, side, _knee, _ankle, blend);
  }

  // 4) Manos: a los mandos si los hay, si no apoyadas sobre la mitad de cada muslo
  for (let i = 0; i < LEG_SIDES.length; i++) {
    const side = LEG_SIDES[i];
    const hand = bones.get(side.hand);
    if (!hand) continue;
    const ctrl = seat.hands?.[i];
    if (ctrl) {
      _pC.copy(ctrl);
    } else {
      const up = bones.get(side.upLeg);
      const leg = bones.get(side.leg);
      frame.worldToLocal(up.getWorldPosition(_hip));
      frame.worldToLocal(leg.getWorldPosition(_knee));
      _pC.lerpVectors(_hip, _knee, 0.6);
      _pC.x += side.sign * 0.035;
      _pC.y += 0.1;
      frame.localToWorld(_pC);
    }
    solveTwoBoneIK(bones.get(side.arm), bones.get(side.fore), hand, _pC, blend);
  }
}

/**
 * Artillero de pie en el afuste: rodillas algo flexionadas, pie izquierdo adelantado, tronco inclinado hacia el
 * arma y girado con el afuste, manos en las empuñaduras (siguen pan/tilt) y retroceso en hombros al disparar.
 * @param {{ frame: THREE.Object3D, body: THREE.Object3D, bones: Map<string, THREE.Object3D> }} rig
 * @param {{ gripL: THREE.Vector3, gripR: THREE.Vector3, twist: number, recoil: number }} g
 */
/** Empuñaduras de la torreta de cada modelo de vehículo y asiento (se buscan por nombre una vez). */
const _turretGrips = new WeakMap();
/**
 * Empuñaduras de la M2 de la torreta que maneja quien va en `seat` (nodos gunGrip_left/right[_i] del pivote del arma,
 * world/vehicleModels.js rigMounts) o null si ese asiento no es de artillero.
 * @param {THREE.Object3D} vehicleRoot
 * @param {string} type
 * @param {number} seat
 * @returns {{ gun: THREE.Object3D, left: THREE.Object3D, right: THREE.Object3D } | null}
 */
function turretGripsFor(vehicleRoot, type, seat) {
  let bySeat = _turretGrips.get(vehicleRoot);
  if (!bySeat) _turretGrips.set(vehicleRoot, (bySeat = new Map()));
  if (bySeat.has(seat)) return bySeat.get(seat);
  const t = VEHICLE_TYPES[type];
  const i = t?.seats[seat]?.gunner ? mountForSeat(t, seat) : -1;
  const suffix = i > 0 ? `_${i}` : '';
  const gun = i >= 0 ? vehicleRoot.getObjectByName(`gunPivot${suffix}`) : null;
  const left = gun?.getObjectByName(`gunGrip_left${suffix}`);
  const right = gun?.getObjectByName(`gunGrip_right${suffix}`);
  const out = gun && left && right ? { gun, left, right } : null;
  bySeat.set(seat, out);
  return out;
}

export function applyGunnerPose(rig, g) {
  const { frame, body, bones } = rig;
  const scale = frame.getWorldScale(_vA).y;
  body.position.y -= 0.05 / (body.parent ? body.parent.getWorldScale(_pC).y / scale : 1);
  _side.set(1, 0, 0).transformDirection(frame.matrixWorld);
  _up.set(0, 1, 0).transformDirection(frame.matrixWorld);
  // Torso: se inclina hacia el arma y gira con el afuste (la cadera acompaña un poco, el resto la columna)
  rotateBoneWorld(bones.get('Hips'), _up, g.twist * 0.25);
  rotateBoneWorld(bones.get('Spine01'), _up, g.twist * 0.55);
  rotateBoneWorld(bones.get('Spine01'), _side, 0.17 + g.recoil * 0.02);
  // Piernas: base firme, pie izquierdo adelantado y derecho atrás, botas planas. La rodilla se resuelve con las
  // longitudes reales de muslo y pantorrilla (flexionada hacia el frente) para que el tobillo llegue al piso
  for (const side of LEG_SIDES) {
    const up = bones.get(side.upLeg);
    const leg = bones.get(side.leg);
    const foot = bones.get(side.foot);
    if (!up || !leg || !foot) continue;
    const thigh = up.getWorldPosition(_pA).distanceTo(leg.getWorldPosition(_pB)) / scale;
    const shin = leg.getWorldPosition(_pA).distanceTo(foot.getWorldPosition(_pB)) / scale;
    frame.worldToLocal(up.getWorldPosition(_hip));
    _ankle.set(side.sign * 0.15, ANKLE_H, side.sign > 0 ? 0.12 : -0.12);
    solveKnee(_hip, _ankle, thigh, shin, _knee);
    placeLeg(frame, bones, side, _knee, _ankle, 1);
  }
  // Hombros: sacudida corta con cada pulso de retroceso
  if (g.recoil > 0.001) {
    rotateBoneWorld(bones.get('LeftShoulder'), _side, g.recoil * 0.026);
    rotateBoneWorld(bones.get('RightShoulder'), _side, g.recoil * 0.026);
  }
  solveTwoBoneIK(bones.get('LeftArm'), bones.get('LeftForeArm'), bones.get('LeftHand'), g.gripL, 1);
  solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), bones.get('RightHand'), g.gripR, 1);
}

/**
 * @param {string} name
 * @param {number} colorIdx
 * @param {boolean} isLocal
 * @param {{ createParachute: () => THREE.Object3D, createOverheadPlate: (name: string, hex: string) => THREE.Sprite, colors: string[] }} deps
 */
export function createSoldierAvatar(
  name,
  colorIdx,
  isLocal,
  deps,
  weaponSkins = null,
  character = 'auto',
  parachutePref = 'auto'
) {
  const tpl = soldierTemplateFor(colorIdx, character);
  const accentHex = deps.colors[colorIdx % deps.colors.length];
  const root = new THREE.Group();
  root.name = `avatar_${name}`;

  const body = cloneSkinned(tpl.scene);
  body.scale.setScalar(tpl.scale);
  // root -> flight (pivote a la altura del vientre: planeo, alabeo y giro con retraso) -> body
  const flight = new THREE.Group();
  flight.rotation.order = 'YXZ';
  flight.position.y = FLIGHT_PIVOT_Y;
  const bodyBaseY = tpl.offsetY - FLIGHT_PIVOT_Y;
  body.position.y = bodyBaseY;
  flight.add(body);
  root.add(flight);

  // Material propio por avatar (opacidad de cámara cercana y destello de daño) con la textura compartida y un
  // tinte leve del color del jugador para distinguir a cada uno
  const tint = new THREE.Color(0xffffff).lerp(new THREE.Color(accentHex), 0.22);
  const mats = [];
  const bones = new Map();
  const bindPose = [];
  // Pose que dejó el mixer en el último paso, antes de las capas procedurales (ver graph.update más abajo)
  const mixerPose = [];
  let mixerPoseValid = false;
  body.traverse((o) => {
    if (o.isBone) {
      bones.set(o.name, o);
      bindPose.push([o, o.quaternion.clone(), o.position.clone()]);
      mixerPose.push([o, o.quaternion.clone(), o.position.clone()]);
    }
    if (o.isMesh) {
      o.material = o.material.clone();
      o.material.color.copy(tint);
      o.material.emissive = new THREE.Color(0x000000);
      // La caja de la malla con piel no sigue la animación: esfera fija y holgada (avatarPerf.useAvatarCullSphere)
      if (o.isSkinnedMesh) useAvatarCullSphere(o);
      else o.frustumCulled = false;
      mats.push(o.material);
    }
  });
  // Manos de cinco dedos (guantes) en lugar de la manopla, con el mismo agarre que en primera persona
  const gloves = attachFingerHands(bones, body);
  if (gloves) {
    // Geometría compartida entre los avatares del mismo personaje (handModel.js): no se libera con el avatar
    if (gloves.shared) markSharedCocoraResource(gloves.mesh.geometry);
    gloves.material.color.multiply(tint);
    mats.push(gloves.material);
  }
  const fadeMeshes = prepareAvatarMaterialsForFade(mats, isLocal, root);

  // Armas de época en la mano derecha (mismo contrato que las procedurales: cañón +Z y muzzleTip)
  const rightHand = bones.get('RightHand');
  const leftHand = bones.get('LeftHand');
  const weaponMount = new THREE.Group();
  weaponMount.name = 'weaponMount';
  // Dedos (si el cuerpo los tiene): se cierran sobre lo que sostiene cada mano
  const handRigR = createHandRig(bones, 'Right');
  const handRigL = createHandRig(bones, 'Left');
  if (handRigR) handRigR.five = gloves?.Right || null;
  if (handRigL) handRigL.five = gloves?.Left || null;
  // Los huesos de Meshy heredan la escala de la armadura (p. ej. ×0.01): se compensa con la escala real del
  // hueso para que el arma y el botiquín midan sus metros reales
  root.updateMatrixWorld(true);
  const handScale = rightHand ? rightHand.getWorldScale(new THREE.Vector3()).x : 1;
  weaponMount.scale.setScalar(1 / handScale);
  weaponMount.quaternion.copy(tpl.mountQuat);
  weaponMount.position.copy(tpl.mountPos);
  (rightHand || root).add(weaponMount);
  // Armas con la apariencia elegida por el jugador (sincronizada por red); se pueden cambiar en caliente
  const weapons = deps.createWeapons(weaponSkins);
  const weaponKeys = Object.keys(weapons);
  let currentSkins = { ...(weaponSkins || {}) };
  for (const k of weaponKeys) {
    weapons[k].visible = k === 'fists';
    weaponMount.add(weapons[k]);
  }
  const matrices = attachAvatarMatrices(root, flight, weaponMount); // solo se recalcula lo que cambia (avatarMatrices.js)
  // Armas que lleva y no tiene en la mano, guardadas en el cuerpo (tpHolster.js): espalda, muslo y cinto. owned: lo que
  // lleva (setStowedWeapons; el machete siempre); holsterDirty: recolocar al cambiar de arma o de lo que lleva
  const holster = createHolsterRig(tpl.holsterFit, bones);
  const owned = Object.fromEntries(HOLSTER_ORDER.map((id) => [id, false]));
  const ownsWeapon = (id) => owned[id] === true;
  const holsterWant = { back: null, thigh: null, belt: null };
  const holsterIn = { seated: false, parachute: false, far: false, faded: false };
  let holsterDirty = true;
  /** Recoloca las armas guardadas si cambió algo y decide qué sitios se ven en este estado (sin asignar). */
  function updateHolsters() {
    if (!holster) return;
    if (holsterDirty) {
      holsterDirty = false;
      pickHolstered(ownsWeapon, st.activeWeapon, holsterWant);
      syncHolsters(holster, weapons, weaponMount, holsterWant, st.activeWeapon);
    }
    holsterIn.seated = st.sitBlend > 0.5;
    holsterIn.parachute = st.state === PLAYER_STATE.PARACHUTING;
    holsterIn.far = st.animStride >= 4;
    holsterIn.faded = st.lastAlpha <= 0.25 || st.mountView;
    const lift = st.choice?.node === SOLDIER_NODES.swimFwd ? SWIM_LIFT : 0;
    st.backLift += (lift - st.backLift) * 0.12;
    if (Math.abs(lift - st.backLift) < 2e-3) st.backLift = lift;
    liftBack(holster, st.backLift);
    for (let i = 0; i < HOLSTER_SPOTS.length; i++) {
      const spot = HOLSTER_SPOTS[i];
      const g = holster.groups[spot];
      if (!g) continue;
      const on = !st.downedPose && holsterShown(spot, holsterIn); // abatido: sin armas encima
      if (g.visible !== on) g.visible = on;
    }
  }

  // Reanimando a un compañero (de rodillas): el mismo estuche de curarse, cerrado, en la mano izquierda
  let reviveKit = false;
  // Curarse (tarea 20, tpHeal.js): guardar el arma, vendarse el antebrazo o abrir el botiquín y pincharse, con IK
  const heal = createTpHeal({ root, body, bones, bindPose, fistR: tpl.gripR, fistL: tpl.gripL, makeMat: toToonMaterial, markShared: markSharedCocoraResource });
  // Gesto de la tecla E (tpInteract.js): la izquierda se estira hacia la puerta o el objeto y vuelve; y el mando del dron
  const interact = createTpInteract({ root, bones, leftHand: bones.get('LeftHand'), rightHand: bones.get('RightHand') });
  const _healGrips = { right: 'cup', left: 'relaxed' };
  // Porro en la mano derecha durante ese gesto
  const cigarProp = createCigarProp();
  cigarProp.scale.setScalar(1 / handScale);
  cigarProp.position.copy(tpl.fistR ? tpl.fistR.pos : tpl.mountPos);
  cigarProp.visible = false;
  (rightHand || root).add(cigarProp);
  // Humo del porro (hilo de la punta y bocanadas al exhalar); se crea al primer uso
  let smoke = null;
  const mouthBone = bones.get('headfront') || bones.get('Head') || null;

  // Mortero / tatuco emplazado: el arma plantada en el suelo (una por arma, creada al primer uso), la granada que se
  // carga por la boca y la coreografía de las manos (deployProps.js)
  const deployProps = new Map();
  const deployRounds = new Map();
  const deployHands = { right: new THREE.Vector3(), left: new THREE.Vector3(), round: new THREE.Vector3(), roundVisible: false, roundIn: 0, flinch: 0 };
  const tripodReload = { right: new THREE.Vector3(), left: new THREE.Vector3(), cover: 0, belt: false };
  const deployIn = { mouth: new THREE.Vector3(), axis: new THREE.Vector3(), restR: new THREE.Vector3(), restL: new THREE.Vector3(), dropT: -1, reloadP: -1, loaded: true };
  function deployPropFor(id) {
    if (!deployProps.has(id)) {
      const g = createDeployProp(id, EXPLOSIVES[WEAPONS[id]?.projectile]?.launchAngleDeg ?? 60);
      if (g) {
        g.visible = false;
        root.add(g);
      }
      deployProps.set(id, g);
    }
    return deployProps.get(id);
  }
  function deployRoundFor(kind) {
    if (!deployRounds.has(kind)) {
      const r = createMortarRound(kind);
      root.add(r);
      deployRounds.set(kind, r);
    }
    return deployRounds.get(kind);
  }

  const parachute = deps.createParachute(parachutePref, colorIdx);
  root.add(parachute);
  let overheadPlate = null;
  if (!isLocal) {
    overheadPlate = deps.createOverheadPlate(name, accentHex);
    root.add(overheadPlate);
  }

  // ---------- Animación ----------
  const mixer = new THREE.AnimationMixer(body);
  const actions = new Map();
  for (const [clipName, clip] of tpl.clips) actions.set(clipName, mixer.clipAction(clip));
  const graph = createSoldierAnimGraph(mixer, tpl.clips);
  // Gesto en curso (baile): valor de red "id#n", su acción en el mixer y lo que le queda si no se repite
  const emoteSt = { key: '', def: null, action: null, left: 0 };
  const st = {
    detT: -1, // gesto del detonador (s desde que empezó; -1 = sin gesto)
    detHidKey: null, // arma oculta mientras se ve el detonador y su visibilidad de antes
    detHidVis: true,
    oneShot: null,
    oneShotLeft: 0,
    emoteBlend: 0,
    shieldPose: 'none', // dónde lleva el escudo (shared/shield.js shieldPoseOf)
    backLift: 0, // separación por abajo de lo que va a la espalda (nadando)
    shieldHold: false, // levantado: la izquierda lo sujeta en vez de apoyar el arma
    punchFlip: false,
    // Arma emplazada: 0..1 del montaje (arrodillarse y plantar el arma), tiempo desde que soltó la granada en la
    // boca del tubo (-1: no) y si tiene granada en mano (cargador con munición)
    deployBlend: 0,
    deployDropT: -1,
    // Elevación del tubo del mortero que apunta el artillero local (grados; null: la de su mirada)
    deployElevDeg: null,
    // Sacudida de la M2 en su trípode al disparar (1 al disparar, se apaga sola) y hacia qué lado
    tripodKick: 0,
    // M2 emplazada en primera persona (m2Mount.js): el cuerpo no se dibuja, solo el arma en su trípode
    mountView: false,
    // Trípode plantado de este fotograma (applyDeployHands), para la cámara y los brazos sin buscarlo cada vez
    tripodProp: null,
    tripodKickSide: 1,
    deployLoaded: true,
    aimBlend: 0,
    stillTime: 0, // s de pie y quieto (para el giro de mirar alrededor y la respiración)
    breathT: 0,
    damageFlash: 0,
    lastAlpha: 1,
    fadeMeshes, // avatar local: orden de dibujo según el fundido (avatarPerf.applyAvatarOpacity)
    fadeOrder: -1,
    hideWeaponInAds: false,
    activeWeapon: 'fists',
    state: PLAYER_STATE.GROUND,
    pitch: 0,
    lookYawOffset: 0,
    // Conductor (tarea 16): qué agarra ('wheel' | 'bar' | 'heli') y los puntos de agarre del modelo del vehículo
    driveKind: null,
    driveGrips: null,
    seatGeom: null,
    // Va a los mandos ahora (setVehicleSeat) y mezcla de las manos hacia ellos (al bajar se sueltan con la misma rapidez
    // con que se levanta; mientras, se conservan el último agarre y el último asiento: sin saltos)
    driveActive: false,
    // Artillero de una torreta (Humvee): de pie en la escotilla, el cuerpo con la torreta y las manos en las empuñaduras
    // de la M2 (nodos gunGrip_* de vehicleModels.rigMounts); null si no va en un puesto. gunnerFade: mezcla de las manos
    gunner: null,
    gunnerActive: false,
    gunnerFade: 0,
    driveFade: 0,
    driveType: null,
    driveControls: null,
    lookYawSmooth: 0,
    sitBlend: 0,
    rampBlend: 0,
    flyBlend: 0,
    chuteBlend: 0,
    yawLag: 0,
    yawRate: 0,
    turnTwist: 0,
    lowerYaw: 0,
    walkDir: 1,
    lastParent: null,
    lastYaw: null,
    lastX: null,
    lastY: null,
    lastZ: null,
    velFwd: 0,
    velSide: 0,
    velVert: 0,
    airVy: 0,
    airInputFwd: 0,
    airInputSide: 0,
    hasAirControl: false,
    aero: createAerodynamicFallState(),
    aeroInput: { state: PLAYER_STATE.GROUND, pitch: 0, vy: 0, moveFwd: 0, moveSide: 0, yawRate: 0 },
    clock: Math.random() * 10,
    reloadP: -1,
    reloadHandMix: 0, // mano izquierda: 0 = en su apoyo, 1 = la de la coreografía de la recarga (paso 5 de animate)
    reloadHandWeapon: null, // arma de esa mezcla
    reviving: false, // de rodillas reanimando a un compañero (MOVE_MODE.REVIVING)
    reviveBlend: 0,
    reviveT: 0,
    reviveAt: null, // pecho del compañero en el mundo (setReviveTarget) o null: delante de las rodillas
    reviveYaw: 0, // giro del cuerpo hacia el compañero que se reanima (rad, sobre el de la raíz)
    reviveShiftX: 0, // cuerpo acercado (solo a la vista) al compañero lejano que se reanima (m, marco del pivote de vuelo)
    reviveShiftZ: 0,
    reviveReach: 0, // 0..1: la palma llega al pecho del compañero (con 0, de rodillas sin apretar)
    lookTorsoLean: 0, // inclinación hacia delante que ya puso la mirada en este fotograma (rad; tronco y cuello)
    lookHeadLean: 0,
    // Nivel de detalle de la animación (ver animLod.js): se actualiza cada animStride llamadas con el dt acumulado;
    // animTick arranca desfasado para que los soldados lejanos no se actualicen todos en el mismo fotograma
    animStride: 1,
    animTick: Math.floor(Math.random() * 8),
    animDt: 0,
    // Postura del arma (tpCarry.js): la mezclada, la que se pide, apuntando (jugador local), tiempo que sigue arriba tras
    // disparar, sacar el arma (s desde el cambio; -1 sin cambio), fase del paso, mirada con el retraso del peso del arma
    carry: createCarryState(),
    carryKey: 'ready',
    ads: false,
    fireHold: 0,
    drawT: -1,
    gaitPhase: 0,
    lagPitch: 0,
    lagYaw: 0,
    moveMode: MOVE_MODE.IDLE,
    horizSpeed: 0,
    choice: { clip: SOLDIER_CLIPS.idle, timeScale: 1, loop: true, holdAt: -1, aim: 0, sit: false, skydive: false, parachute: false, rampDive: false }
  };
  const reloadSample = createReloadSample();
  // RPG-7 y Javelin (tarea 18): recarga propia (el cohete por la boca, el cambio de tubo) con las mismas fases que en
  // primera persona (fpArmsClips.js), y el cohete del tubo solo si queda uno (rocketLoad.js)
  const launcherSample = createRocketSample();
  const rocketShownTp = createRocketShown();
  /** Cohete del RPG-7 (pieza 'rocketbullet…' del GLB): asiento, punto de agarre y copia para la mano (como rocketParts del viewmodel). */
  function tpRocketParts(w) {
    const ud = w.userData;
    if (ud.tpRocket !== undefined) return ud.tpRocket;
    let part = null;
    w.traverse((o) => {
      if (!part && /^rocketbullet/i.test(o.name)) part = o;
    });
    if (!part) return (ud.tpRocket = null);
    w.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
    const seat = new THREE.Matrix4().multiplyMatrices(inv, part.matrixWorld);
    const box = new THREE.Box3().setFromObject(part).applyMatrix4(inv);
    const prop = part.clone();
    prop.matrixAutoUpdate = false;
    prop.visible = false;
    w.add(prop);
    const grip = new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.min.z + (box.max.z - box.min.z) * 0.3);
    ud.tpRocket = { part, seat, prop, grip };
    return ud.tpRocket;
  }
  const seatRig = { frame: root, body, bones };
  const footSt = createFootIKState();
  const footPos = [new THREE.Vector3(), new THREE.Vector3()];
  const footTarget = new THREE.Vector3();

  // Pies en el terreno (ver footIK.js): solo cerca de la cámara, en suelo y en locomoción
  function applyFootIK(dt) {
    const sampler = _groundSampler;
    if (!sampler) return;
    const node = st.choice.node;
    const p = root.position;
    const enabled =
      root.parent?.isScene === true &&
      st.state === PLAYER_STATE.GROUND &&
      st.animStride === 1 &&
      st.sitBlend < 0.01 &&
      st.flyBlend < 0.01 &&
      st.chuteBlend < 0.01 &&
      st.deployBlend < 0.01 &&
      (node === SOLDIER_NODES.loco || node === SOLDIER_NODES.crouch);
    if (!enabled && footSt.w < 0.01) return;
    for (let i = 0; i < 2; i++) bones.get(FOOT_SIDES[i].foot)?.getWorldPosition(footPos[i]);
    let rootGround = NaN;
    let gL = NaN;
    let gR = NaN;
    if (enabled) {
      const refY = p.y + FOOT_IK.probeUpM;
      rootGround = sampler(p.x, p.z, refY);
      gL = sampler(footPos[0].x, footPos[0].z, refY);
      gR = sampler(footPos[1].x, footPos[1].z, refY);
    }
    const w = updateFootIK(footSt, dt, enabled, p.y, rootGround, gL, gR);
    if (w < 0.01) return;
    // Suelo plano (la mayor parte del mapa): nada que corregir, no se resuelve el IK (~55 µs por soldado)
    const drop = footSt.drop * w;
    if (drop < -FOOT_IK_EPS_M) body.position.y += drop;
    for (let i = 0; i < 2; i++) {
      if (Math.abs(footSt.off[i] * w) < FOOT_IK_EPS_M && drop >= -FOOT_IK_EPS_M) continue;
      const s = FOOT_SIDES[i];
      footTarget.copy(footPos[i]);
      footTarget.y += footSt.off[i] * w;
      solveTwoBoneIK(bones.get(s.up), bones.get(s.leg), bones.get(s.foot), footTarget, 1);
    }
  }

  /**
   * Postura del arma (tpCarry.js): elige la del estado, mezcla hacia ella con la rapidez de su peso, avanza el gesto de
   * sacarla, el tiempo que sigue arriba tras disparar, el paso (balanceo) y el retraso con que sigue la mirada. Devuelve
   * la postura pedida (la de los brazos: aimBlend va hacia su `arms`).
   * @param {number} dt
   */
  function stepCarry(dt) {
    const spec = WEAPONS[st.activeWeapon];
    const weight = carryWeight(spec?.moveSpeedMult);
    const ci = _carryIn;
    ci.cls = carryClassOf(st.activeWeapon);
    ci.state = st.state;
    ci.moveMode = st.moveMode;
    ci.speed = st.horizSpeed;
    ci.ads = st.ads;
    ci.firing = st.fireHold > 0;
    ci.reloading = st.reloadP >= 0;
    ci.sliding = st.choice.clip === SOLDIER_CLIPS.slide;
    ci.oneShot = Boolean(st.oneShot);
    ci.deployed = Boolean(st.choice.deployed);
    ci.dead = st.choice.clip === SOLDIER_CLIPS.dead;
    ci.seated = Boolean(st.choice.sit);
    ci.driving = (st.driveActive || st.gunnerActive) && st.state === PLAYER_STATE.VEHICLE;
    ci.swimming = st.choice.node === SOLDIER_NODES.swim || st.choice.node === SOLDIER_NODES.swimFwd; // (de pie o a crol)
    ci.airborne = st.state === PLAYER_STATE.SKYDIVING || st.state === PLAYER_STATE.PARACHUTING;
    ci.crouching = st.choice.node === SOLDIER_NODES.crouch;
    // Curándose, reanimando o con el mando del dron, las manos son de esa tarea
    ci.busy = heal.busy() || reviveKit || st.reviving || interact.dronePiloting();
    st.carryKey = selectCarryPose(ci);
    let target = carryPoseOf(ci.cls, st.carryKey);
    if (st.shieldHold) target = carryBesideShield(ci.cls, st.carryKey);
    blendCarry(st.carry, target, dt, carryBlendTau(st.carryKey, weight));
    if (st.fireHold > 0) st.fireHold = Math.max(0, st.fireHold - dt);
    if (st.drawT >= 0) st.drawT = st.drawT + dt > CARRY_DRAW_S ? -1 : st.drawT + dt;
    // Lejos (animación a saltos), sin balanceo ni retraso: la mirada tal cual
    if (st.animStride > CARRY_DETAIL_MAX_STRIDE) {
      st.lagPitch = st.pitch;
      st.lagYaw = 0;
      _sway.x = _sway.y = _sway.pitch = _sway.yaw = 0;
      return target;
    }
    const lag = 1 - Math.exp(-dt / carryLagTau(weight));
    st.lagPitch += (st.pitch - st.lagPitch) * lag;
    // Al girar, el arma se queda un poco atrás (más cuanto más pesa)
    const yawGoal = Math.max(-0.22, Math.min(0.22, -st.yawRate * carryLagTau(weight) * 0.9));
    st.lagYaw += (yawGoal - st.lagYaw) * lag;
    // Balanceo con el paso (al ritmo de los pies: ciclo de caminar a correr según la velocidad)
    const speed = st.state === PLAYER_STATE.GROUND ? st.horizSpeed : 0;
    const cycle = speed <= 1.6 ? GAIT_CYCLE_WALK : speed >= 5.6 ? GAIT_CYCLE_RUN : GAIT_CYCLE_WALK + ((speed - 1.6) / 4) * (GAIT_CYCLE_RUN - GAIT_CYCLE_WALK);
    st.gaitPhase = (st.gaitPhase + (dt * speed * Math.PI * 2) / cycle) % (Math.PI * 2);
    carrySway(st.gaitPhase, st.carry.bob * carrySwayScale(weight) * Math.min(1, speed / 3), _sway);
    return target;
  }

  function playOneShot(clipName, seconds) {
    const action = actions.get(clipName);
    if (!action) return;
    if (st.oneShot && st.oneShot !== action) st.oneShot.fadeOut(0.08);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = false;
    action.setEffectiveWeight(1.6); // domina sobre la locomoción mientras dura el golpe
    action.timeScale = action.getClip().duration / seconds;
    action.fadeIn(0.06).play();
    st.oneShot = action;
    st.oneShotLeft = seconds;
  }

  // Pose procedural sobre la animación: sentarse, caída aerodinámica rígida (2 poses), mirada libre y apuntado IK
  function applyProceduralPose(dt) {
    const k = Math.min(1, dt * 10);
    st.clock += dt;
    // Mientras dura un golpe, lanzamiento o plantar una mina, los brazos son del clip (sin pose de apuntado)
    // (la M2 llevada no se corre "en guardia" como un fusil, con el cañón al cielo: sigue en brazos también corriendo)
    // Bailando (gesto), el clip manda en los brazos: ni guardia ni M2 en brazos
    // (emoteLayers.js: guardia, apoyo medido de la izquierda, M2 en brazos y mano de la recarga cuelgan de aimBlend)
    const emoteOn = Boolean(emoteSt.action);
    st.emoteBlend = stepEmoteBlend(st.emoteBlend, emoteOn, dt);
    // Postura del arma (tpCarry.js) según la clase del arma y el estado; los brazos (aimBlend) van con la suya
    // (con el mando del dron en las manos, sin guardia de apuntado: tpInteract.js)
    const carryTarget = stepCarry(dt);
    st.aimBlend += (emoteLayerTarget('aim', st.oneShot ? 0 : carryTarget.arms, emoteOn) * (interact.dronePiloting() ? 0 : 1) - st.aimBlend) * k;
    st.sitBlend += ((st.choice.sit ? 1 : 0) - st.sitBlend) * k;
    st.rampBlend += ((st.choice.rampDive ? 1 : 0) - st.rampBlend) * Math.min(1, dt * 12);
    // Montaje del arma emplazada al ritmo del servidor (DEPLOY_CONFIG.setupSec); al recogerla, rápido
    const deployWeapon =
      st.choice.deployed && WEAPONS[st.activeWeapon]?.deploy && DEPLOY_PROPS[st.activeWeapon] && emoteAllowsLayer('deploy', emoteOn) ? st.activeWeapon : null;
    st.deployBlend = deployWeapon ? Math.min(1, st.deployBlend + dt / DEPLOY_CONFIG.setupSec) : Math.max(0, st.deployBlend - dt * 3);
    if (st.deployDropT >= 0) {
      st.deployDropT += dt;
      if (st.deployDropT > DEPLOY_CONFIG.dropSec + FLINCH_SEC) st.deployDropT = -1;
    }
    st.lookYawSmooth += (st.lookYawOffset - st.lookYawSmooth) * Math.min(1, dt * 12);

    applyFlight(dt);
    const aero = st.aero;
    st.flyBlend = aero.skydiveWeight;
    st.chuteBlend = aero.chuteWeight;
    const airborneBlend = st.state === PLAYER_STATE.PARACHUTING ? 1 : Math.max(st.flyBlend, st.chuteBlend);

    // Posición vertical limpia (cero oscilación sinusoidal en el tronco durante el descenso)
    body.position.y = bodyBaseY;
    // Artillero: de cara a la torreta y detrás de las empuñaduras (gunnerStance)
    const gunnerYaw = gunnerStance();
    // Reanimar desde lejos: el cuerpo de rodillas se acerca al compañero (solo a la vista, REVIVE_SHIFT_MAX)
    stepReviveShift(dt);
    body.position.x = st.reviveShiftX + _gunnerShift.x;
    body.position.z = st.reviveShiftZ + _gunnerShift.z;
    // Reanimar: el cuerpo de rodillas gira, suave, hacia el compañero caído (su pecho delante de la cadera)
    const yawGoal = reviveYawGoal();
    st.reviveYaw += Math.atan2(Math.sin(yawGoal - st.reviveYaw), Math.cos(yawGoal - st.reviveYaw)) * Math.min(1, dt * REVIVE_TURN_RATE);
    body.rotation.y = st.lowerYaw + st.reviveYaw + gunnerYaw;
    root.updateWorldMatrix(true, true);

    flight.getWorldQuaternion(_qa);
    _lateral.set(1, 0, 0).applyQuaternion(_qa);
    _flightUp.set(0, 1, 0).applyQuaternion(_qa);
    _forward.set(0, 0, 1).applyQuaternion(_qa);
    _upVec.set(0, 1, 0).applyQuaternion(root.getWorldQuaternion(_qb));

    // 1) Sentado en el banco de la bodega: cadera sobre la lona, espalda al respaldo, botas en el piso
    applySeatedPose(seatRig, st.sitBlend, st.seatGeom || TROOP_SEAT);

    // 1a-pre) Enderezar pelvis y hombros en el aire: el clip Idle deja la cadera girada ~45° de lado, lo que al
    //         inclinarse en caída libre provocaba alabeo permanente y volteretas laterales (boca arriba).
    if (airborneBlend > 0.01) {
      const align = Math.min(1, airborneBlend * 1.15);
      const upL = bones.get('LeftUpLeg');
      const upR = bones.get('RightUpLeg');
      if (upL && upR) {
        flight.worldToLocal(upL.getWorldPosition(_pA));
        flight.worldToLocal(upR.getWorldPosition(_pB));
        const hipYawErr = Math.atan2(_pA.z - _pB.z, _pA.x - _pB.x);
        const hipRollErr = Math.atan2(_pA.y - _pB.y, _pA.x - _pB.x);
        rotateBoneWorld(bones.get('Hips'), _flightUp, hipYawErr * align);
        rotateBoneWorld(bones.get('Hips'), _forward, -hipRollErr * align);
      }
      const shL = bones.get('LeftArm');
      const shR = bones.get('RightArm');
      if (shL && shR) {
        flight.worldToLocal(shL.getWorldPosition(_pA));
        flight.worldToLocal(shR.getWorldPosition(_pB));
        const shYawErr = Math.atan2(_pA.z - _pB.z, _pA.x - _pB.x);
        rotateBoneWorld(bones.get('Spine01'), _flightUp, shYawErr * 0.55 * align);
        rotateBoneWorld(bones.get('Spine'), _flightUp, shYawErr * 0.45 * align);
      }
    }

    // 1a) Impulso controlado en el borde de la rampa del avión antes de entrar en planeo
    if (st.rampBlend > 0.01 && st.flyBlend < 0.85) {
      const rb = st.rampBlend * (1 - st.flyBlend);
      rotateBoneWorld(bones.get('Spine01'), _lateral, 0.22 * rb);
      rotateBoneWorld(bones.get('neck'), _lateral, -0.45 * rb);
      rotateBoneWorld(bones.get('LeftUpLeg'), _lateral, 0.32 * rb);
      rotateBoneWorld(bones.get('RightUpLeg'), _lateral, -0.20 * rb);
      rotateBoneWorld(bones.get('LeftLeg'), _lateral, 0.48 * rb);
      rotateBoneWorld(bones.get('RightLeg'), _lateral, 0.56 * rb);
      placeHandsRelativeToNeck(RAMP_DIVE_HAND, rb, 0, 0);
    }

    // 1b) Sistema aerodinámico rígido de dos poses:
    //     - Pose 1 (dive=0): planeo belly-to-earth arqueado, brazos semiflexionados, piernas firmes y vista al horizonte.
    //     - Pose 2 (dive=1): picada head-first vertical, torso recto, brazos pegados a los costados y piernas estiradas.
    if (st.flyBlend > 0.01 && st.state === PLAYER_STATE.SKYDIVING) {
      const dive = aero.diveBlend;
      const micro = Math.sin(aero.windPhase) * 0.008 * (1 - dive * 0.5);

      const arch = -0.22 * (1 - dive) * st.flyBlend;
      rotateBoneWorld(bones.get('Spine02'), _lateral, arch * 0.30);
      rotateBoneWorld(bones.get('Spine01'), _lateral, arch * 0.40);
      rotateBoneWorld(bones.get('Spine'), _lateral, arch * 0.30);

      // Piernas: al ancho de hombros y semiflexionadas hacia arriba (~35° = 0.62 rad) en Modo 2 <-> juntas y rectas en Modo 1
      const thighBack = (0.22 * (1 - dive) + 0.02 * dive) * st.flyBlend;
      const kneeBend = (0.62 * (1 - dive) + 0.04 * dive) * st.flyBlend;
      const legSpread = (0.17 * (1 - dive) + 0.02 * dive) * st.flyBlend;
      const footPoint = (0.32 * (1 - dive) + 0.46 * dive) * st.flyBlend;
      for (let i = 0; i < LEG_SIDES.length; i++) {
        const side = LEG_SIDES[i];
        const tremor = (i === 0 ? micro : -micro) * st.flyBlend;
        rotateBoneWorld(bones.get(side.upLeg), _lateral, thighBack);
        rotateBoneWorld(bones.get(side.upLeg), _forward, side.sign * legSpread);
        rotateBoneWorld(bones.get(side.leg), _lateral, kneeBend + tremor);
        rotateBoneWorld(bones.get(side.foot), _lateral, footPoint);
      }

      // Cabeza firme hacia el horizonte en Modo 2 y hacia el objetivo en tierra en Modo 1
      const neckLift = -aero.headLookUp * 0.56 * st.flyBlend;
      const headLift = -aero.headLookUp * 0.44 * st.flyBlend;
      const airLookTurn = Math.max(-0.26, Math.min(0.26, -aero.asymArm * 0.20)) * st.flyBlend;
      rotateBoneWorld(bones.get('neck'), _lateral, neckLift);
      rotateBoneWorld(bones.get('Head'), _lateral, headLift);
      rotateBoneWorld(bones.get('neck'), _upVec, airLookTurn * 0.45);
      rotateBoneWorld(bones.get('Head'), _upVec, airLookTurn * 0.55);

      _handPose.x = SKYDIVE_HAND.x + (SKYDIVE_DIVE_HAND.x - SKYDIVE_HAND.x) * dive;
      _handPose.y = SKYDIVE_HAND.y + (SKYDIVE_DIVE_HAND.y - SKYDIVE_HAND.y) * dive;
      _handPose.z = SKYDIVE_HAND.z + (SKYDIVE_DIVE_HAND.z - SKYDIVE_HAND.z) * dive;
      placeHandsRelativeToNeck(_handPose, st.flyBlend, micro * 0.5, aero.asymArm * (1 - dive * 0.5));
    }

    // 1c) Paracaídas abierto: postura vertical estricta colgado del arnés, piernas juntas abajo con leve flexión
    //     de rodilla lista para aterrizar y brazos levantados con naturalidad a los elevadores (sin estirar huesos).
    if (st.chuteBlend > 0.01) {
      const cb = st.state === PLAYER_STATE.PARACHUTING ? Math.max(0.75, st.chuteBlend) : st.chuteBlend;
      for (let i = 0; i < LEG_SIDES.length; i++) {
        const side = LEG_SIDES[i];
        rotateBoneWorld(bones.get(side.upLeg), _lateral, -0.10 * cb);
        rotateBoneWorld(bones.get(side.upLeg), _forward, -side.sign * 0.025 * cb);
        rotateBoneWorld(bones.get(side.leg), _lateral, 0.24 * cb);
        rotateBoneWorld(bones.get(side.foot), _lateral, 0.16 * cb);
      }
      placeHandsRelativeToNeck(CHUTE_HAND, cb, 0, aero.asymArm * 0.35);
    }
    // 1d) Pies apoyados en escalones, rampas y laderas
    applyFootIK(dt);

    // 2) Libre movimiento de torso, cuello y cabeza con la mirada (arriba/abajo y giro horizontal)
    const isDead = st.choice.clip === SOLDIER_CLIPS.dead;
    // Bailando, el clip manda en torso y cabeza (la mirada de la cámara no los dobla)
    const lookWeight = isDead ? 0 : Math.max(0, 1 - st.flyBlend) * (1 - st.emoteBlend);
    if (lookWeight > 0.01) {
      const clampedPitch = Math.max(-1.35, Math.min(1.25, st.pitch));
      // Con o sin arma: toda la columna superior y la cabeza acompañan cuando miras hacia arriba o hacia abajo
      // Respiración en reposo (la pose tranquila es un instante fijo del clip Idle): el pecho sube y baja
      const breath = st.choice.node === SOLDIER_NODES.loco && st.stillTime > 0.4
          ? Math.sin(st.breathT * 2.3) * 0.018 * Math.min(1, (st.stillTime - 0.4) / 0.6)
          : 0;
      // (reanimando, la mirada inclina menos: la postura la pone applyReviveHands)
      const reviveDamp = 1 - REVIVE_LOOK_DAMP * st.reviveBlend;
      const torsoPitch = (-clampedPitch * (0.46 + 0.06 * st.aimBlend) * lookWeight * (1 - st.sitBlend * 0.45) + breath) * reviveDamp;
      const headPitch = -clampedPitch * (0.48 - 0.08 * st.aimBlend) * lookWeight * reviveDamp;
      st.lookTorsoLean = torsoPitch;
      st.lookHeadLean = headPitch;
      if (Math.abs(torsoPitch) > 1e-4) {
        rotateBoneWorld(bones.get('Spine02'), _lateral, torsoPitch * 0.24);
        rotateBoneWorld(bones.get('Spine01'), _lateral, torsoPitch * 0.38);
        rotateBoneWorld(bones.get('Spine'), _lateral, torsoPitch * 0.38);
      }
      if (Math.abs(headPitch) > 1e-4) {
        rotateBoneWorld(bones.get('neck'), _lateral, headPitch * 0.45);
        rotateBoneWorld(bones.get('Head'), _lateral, headPitch * 0.55);
      }

      // Contrarrotación del tronco respecto a las piernas (diagonales/giro en sitio) + mirada libre sentado en cabina
      const airborne = Math.max(st.flyBlend, st.chuteBlend);
      const footCounterYaw = -st.lowerYaw * (1 - airborne) * (1 - st.sitBlend);
      const cabinLookYaw = Math.max(-1.15, Math.min(1.15, st.lookYawSmooth)) * st.sitBlend;
      const totalUpperYaw = (footCounterYaw + cabinLookYaw) * lookWeight;
      if (Math.abs(totalUpperYaw) > 1e-4) {
        rotateBoneWorld(bones.get('Spine02'), _upVec, totalUpperYaw * 0.24);
        rotateBoneWorld(bones.get('Spine01'), _upVec, totalUpperYaw * 0.30);
        rotateBoneWorld(bones.get('Spine'), _upVec, totalUpperYaw * 0.24);
        rotateBoneWorld(bones.get('neck'), _upVec, totalUpperYaw * 0.11);
        rotateBoneWorld(bones.get('Head'), _upVec, totalUpperYaw * 0.11);
      }
    }

    // Machete y cuchillos (sin el escudo levantado): la guardia del clip en los dos brazos, sin llevar la mano al punto de
    // la postura (el IK de 3). Con él la hoja quedaba atravesada delante de la cadera, encima de la izquierda abierta;
    // así va en el puño con la hoja arriba y la izquierda recogida delante del cuerpo
    const meleeGuard = st.activeWeapon === 'fists' && !st.shieldHold;
    // 2b) Brazos en guardia (pose del clip de rifle): la izquierda solo con la mano de apoyo en el arma (carry.left)
    if (st.aimBlend > 0.01) {
      const wl = st.aimBlend * 0.85 * (meleeGuard ? 1 : st.carry.left);
      for (const [boneName, q] of tpl.aimPose) {
        const bone = bones.get(boneName);
        if (bone) bone.quaternion.slerp(q, boneName.charCodeAt(0) === 76 ? wl : st.aimBlend * 0.85); // 76 = 'L'
      }
    }

    const weapon = weapons[st.activeWeapon];
    const armed = st.aimBlend > 0.01 && Boolean(weapon) && !meleeGuard && st.flyBlend < 0.2 && st.chuteBlend < 0.2 && st.deployBlend < 0.3;
    // 4-pre) El arma en el puño: cañón (+Z del arma) por los ejes del montaje calibrado y la empuñadura en el hueco del
    //    puño. Cuchillo y machete: el mango atraviesa el puño cerrado y la hoja sale por el lado del pulgar
    const inFist = st.activeWeapon === 'fists' && tpl.fistR;
    weaponMount.quaternion.copy(inFist ? tpl.fistR.quat : tpl.mountQuat);
    _qMountInv.copy(weaponMount.quaternion).invert();
    // Armas de fuego: misma orientación calibrada, con la empuñadura en el hueco del puño (si el cuerpo tiene dedos)
    weaponMount.position.copy(tpl.fistR ? tpl.fistR.pos : tpl.mountPos);
    // y el arma se corre para que su empuñadura de pistola (userData.gripPos) quede dentro de ese puño
    const gripPos = tpl.fistR && !inFist ? weapon?.userData?.gripPos : null;
    if (weapon) {
      // (el giro, la empuñadura y el apoyo de encima son los del modelo GLB; la M2 procedural de respaldo, como siempre)
      const m2 = st.activeWeapon === 'hmg_m2' && Boolean(weapon.userData.isEraModel);
      if (gripPos) weapon.position.copy(gripPos).negate();
      else if (m2 && tpl.fistR) weapon.position.copy(M2_GRIP).applyQuaternion(_m2CarryQ).negate();
      else weapon.position.set(0, 0, 0);
      // M2 llevada: cañón a nivel (el modelo lo tiene subido) y algo hacia abajo, girando en la empuñadura
      weapon.quaternion.copy(m2 ? _m2CarryQ : _qNone);
      // Bípode plegado bajo el cañón; al emplazarla se abre en la primera mitad del montaje (luego se planta la del
      // trípode, abierta hasta el suelo: deployProps.js) y al recogerla se vuelve a plegar
      if (m2) setM2LegFold(weapon, 1 - Math.min(1, st.deployBlend / 0.5));
    }

    if (armed) {
      // 3) Mano derecha (tpCarry.js): giro del arma respecto a la raíz (la mirada que sigue, guardia baja, cruzada al
      //    esprintar, balanceo y retraso del peso) y la muñeca en su punto respecto al cuello o con la culata en el hombro
      const c = st.carry;
      const lift = carryDrawLift(st.drawT);
      const p = c.follow * st.lagPitch;
      _carryEuler.set(-p + c.down + _sway.pitch + CARRY_DRAW_DIP.down * (1 - lift), c.yaw + st.lagYaw + _sway.yaw, c.roll);
      _qCarry.setFromEuler(_carryEuler);
      root.getWorldQuaternion(_qa);
      _qHandW.copy(_qa).multiply(_qCarry).multiply(_qMountInv);
      const neck = bones.get('neck');
      if (neck) root.worldToLocal(neck.getWorldPosition(_neckLocal));
      else _neckLocal.set(0, 1.5, 0);
      // Muñeca respecto al cuello, girando con la parte de la mirada que sigue el arma (mirar arriba sube el arma)
      const gy = c.gy + _sway.y;
      const gz = c.gz;
      _gripT.set(_neckLocal.x + c.gx + _sway.x, _neckLocal.y + gy * Math.cos(p) + gz * Math.sin(p), _neckLocal.z - gy * Math.sin(p) + gz * Math.cos(p));
      _target.copy(_gripT);
      // Culata en el hueco del hombro: la muñeca queda donde la pone el arma girada sobre ella
      const stock = c.sh > 0.01 && weapon && rightHand ? tpStockOf(weapon, st.activeWeapon) : null;
      const shoulder = bones.get('RightArm');
      if (stock && shoulder) {
        root.worldToLocal(shoulder.getWorldPosition(_stockT));
        _stockT.x += c.sx;
        _stockT.y += c.sy;
        _stockT.z += c.sz;
        // muñeca → culata (marco de la raíz): el montaje en la mano y la culata en el arma, con el arma ya girada
        const hs = rightHand.getWorldScale(_vA).x;
        _stockV.copy(weaponMount.position).multiplyScalar(hs).applyQuaternion(_qb.copy(_qCarry).multiply(_qMountInv));
        _vB.set(0, stock.y, stock.z).applyQuaternion(weapon.quaternion).add(weapon.position).applyQuaternion(_qCarry);
        _stockT.sub(_stockV).sub(_vB);
        _target.lerp(_stockT, c.sh);
      }
      // Sacar el arma: la muñeca sube desde abajo
      _target.y += CARRY_DRAW_DIP.y * (1 - lift);
      _target.z += CARRY_DRAW_DIP.z * (1 - lift);
      // Javelin: al cambiar el tubo el lanzador baja del hombro a la cadera y vuelve a subir (fases de sampleTubeReload)
      if (st.activeWeapon === 'javelin' && st.reloadP >= 0) {
        const drop = sampleTubeReload(st.reloadP, _fpZeroTp, launcherSample).drop;
        _target.y -= drop * 1.3;
        _target.z += drop * 0.25;
        _target.x += drop * 0.12;
      }
      root.localToWorld(_target);
      solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), rightHand, _target, st.aimBlend);
    }

    // 4) La MANO se orienta con el arma (y el arma sigue montada en la palma): mano y arma nunca se separan
    if (rightHand && armed && tpl.rightHandRel) slerpBoneToWorldQuat(rightHand, _qHandW, st.aimBlend);

    // 4b) Recarga: el arma se inclina y la mano izquierda va al cargador, lo cambia y acciona el cerrojo
    const fg = weapon?.userData?.forendGripPos;
    const reloading = armed && fg && st.reloadP >= 0;
    // RPG-7: la izquierda baja a por el cohete, lo trae a la boca y lo mete; el del tubo solo se ve si queda uno
    const rk = st.activeWeapon === 'rocket_launcher' && weapon ? tpRocketParts(weapon) : null;
    let rocketPhase = null;
    if (reloading && st.activeWeapon === 'rocket_launcher') {
      const rs = sampleRocketReload(st.reloadP, fg, rk ? rk.grip : fg, launcherSample);
      reloadSample.hand.x = rs.hand.x;
      reloadSample.hand.y = rs.hand.y;
      reloadSample.hand.z = rs.hand.z;
      rocketPhase = rs.rocket;
      _qPitch.setFromEuler(_euler.set(-rs.tiltX * 0.6, 0, rs.tiltZ * 0.6));
      weaponMount.quaternion.multiply(_qPitch);
    } else if (reloading && st.activeWeapon === 'javelin') {
      const rs = sampleTubeReload(st.reloadP, fg, launcherSample);
      reloadSample.hand.x = rs.hand.x;
      reloadSample.hand.y = rs.hand.y;
      reloadSample.hand.z = rs.hand.z;
      _qPitch.setFromEuler(_euler.set(rs.drop * 0.5, 0, -rs.tiltZ * 0.4));
      weaponMount.quaternion.multiply(_qPitch);
    } else if (reloading) {
      sampleReloadMotion(st.activeWeapon, st.reloadP, fg, weapon.userData.muzzleTip?.position, reloadSample, st.reloadPlan);
      _qPitch.setFromEuler(_euler.set(reloadSample.tiltX, 0, reloadSample.tiltZ));
      weaponMount.quaternion.multiply(_qPitch);
    }
    if (rk) {
      const shown = rocketShown(st.deployLoaded ? 1 : 0, rocketPhase, rocketShownTp);
      rk.part.visible = shown.mounted;
      rk.prop.visible = shown.hand;
      if (shown.hand) {
        const h = launcherSample.hand;
        _vA.set(h.x - (rk.grip.x + 0.02), h.y - (rk.grip.y - 0.035), h.z - rk.grip.z);
        rk.prop.matrix.makeTranslation(_vA.x, _vA.y, _vA.z).multiply(rk.seat);
        rk.prop.matrixWorldNeedsUpdate = true; // congelada (matrixAutoUpdate = false): ver core/matrixPolicy.js
      }
    }

    // 5) Mano izquierda en el guardamanos (o sujetando la empuñadura en pistolas): la PALMA va al punto de apoyo
    //    (la muñeca queda detrás según la orientación de la guardia) y la mano se orienta respecto al arma; sin esto
    //    la muñeca caía en el guardamanos y la mano colgaba suelta por debajo
    // Recarga: cuánto manda la coreografía (0 = la mano en su apoyo de reposo)
    // (tpSupport.stepReloadHandMix; al cambiar de arma a media recarga no se sale hacia el punto de la anterior)
    st.reloadHandMix = stepReloadHandMix(st.reloadHandMix, reloading ? st.reloadP : -1, dt, st.reloadHandWeapon === st.activeWeapon);
    st.reloadHandWeapon = st.activeWeapon;
    // (con el peso de la mano de apoyo de la postura: al esprintar con la pistola la izquierda bracea con el clip)
    const leftW = st.aimBlend * st.carry.left;
    if (armed && fg && leftHand && !st.shieldHold && leftW > 0.01) {
      weapon.updateWorldMatrix(true, false);
      const rw = st.reloadHandMix;
      const orientLeft = rw < 1 && tpl.leftHandRel;
      _pA.set(0, 0, 0);
      const m2Top = st.activeWeapon === 'hmg_m2' && Boolean(weapon.userData.isEraModel);
      if (orientLeft) {
        weapon.getWorldQuaternion(_qb);
        if (m2Top) _qb.multiply(_qOverTop);
        _qb.multiply(tpl.leftHandRel);
        if (tpl.palmL) _pA.copy(tpl.palmL).multiplyScalar(leftHand.getWorldScale(_vA).x).applyQuaternion(_qb);
      }
      // Armas largas: apoyo medido en la panza real del guardamanos (tpSupport.js; el forendGripPos genérico quedaba
      // ~5 cm por debajo: la mano flotaba bajo el arma, también en los jugadores remotos). Con el brazo estirado la
      // muñeca no llegaba (M4, AK, AWM, M249, escopeta: 6-20 cm corta): el apoyo retrocede por el cañón hasta donde
      // llega el brazo, sin salir de la panza del guardamanos
      const sup = orientLeft && TP_MEASURED_SUPPORT.has(st.activeWeapon) ? tpSupportOf(weapon, st.activeWeapon) : null;
      if (sup) {
        const upper = bones.get('LeftArm');
        const lower = bones.get('LeftForeArm');
        let reach = 0;
        // El hombro de apoyo se adelanta (gira la clavícula) hacia el punto medido antes de retrocederlo: la mano queda
        // más adelante en el guardamanos, y en la bomba de la escopeta
        tpSupportTarget(sup, weapon, _pA, null, 0, _target);
        protractToReach(bones, 'Left', leftHand, _target, SUPPORT_PROTRACT * leftW * (1 - rw), SUPPORT_REACH);
        if (upper && lower) {
          upper.getWorldPosition(_supShoulder);
          lower.getWorldPosition(_supElbow);
          leftHand.getWorldPosition(_supWrist);
          reach = (_supShoulder.distanceTo(_supElbow) + _supElbow.distanceTo(_supWrist)) * SUPPORT_REACH;
        }
        tpSupportTarget(sup, weapon, _pA, upper && lower ? _supShoulder : null, reach, _target);
      } else weapon.localToWorld(_target.copy(m2Top && orientLeft ? M2_CARRY_LEFT : fg)).sub(_pA);
      // Recarga: de ese apoyo a la mano de la coreografía y de vuelta, sin saltos
      if (rw > 0) _target.lerp(weapon.localToWorld(_vB.copy(reloadSample.hand)), rw);
      solveTwoBoneIK(bones.get('LeftArm'), bones.get('LeftForeArm'), leftHand, _target, leftW);
      if (orientLeft) slerpBoneToWorldQuat(leftHand, _qb, leftW * (1 - rw));
    }

    // 5b) Escudo levantado: la izquierda en el asa, colgado del hombro (sigue al agacharse); shieldProp.js lo dibuja ahí
    if (st.shieldHold && st.flyBlend < 0.2 && st.chuteBlend < 0.2) applyShieldHold();

    // 6) Arma emplazada: plantada delante, manos sacando la granada, llevándola a la boca y soltándola
    applyDeployHands(deployWeapon, dt);

    // 6b) Detonador del C4 (tarea 17): la derecha sube delante del pecho con él, quita el seguro y aprieta
    if (!emoteAllowsLayer('detonator', emoteOn)) st.detT = -1; // bailando no hay detonador en la mano
    applyDetonatorGesture();

    // 6c) Reanimar: las manos en el pecho del compañero
    applyReviveHands(dt);

    // 6c bis) Abatido: a gatas (downedPose.js)
    if (st.downedPose && st.state === PLAYER_STATE.GROUND) applyDownedPose(bones, root, st.downedGait);

    // 6d) Curarse (tpHeal.js): las manos con la venda o el botiquín (de pie, agachado o cuerpo a tierra)
    const healGrips = heal.apply(st.choice.node === SOLDIER_NODES.prone, _healGrips);

    // 6e) Gesto de la tecla E (tpInteract.js): la izquierda hacia la puerta o el objeto a la altura de la postura (no
    // bailando, curándose, cuerpo a tierra ni corriendo); manejando un dron, el mando en las dos manos
    const stance = st.choice.node === SOLDIER_NODES.prone ? TP_STANCE.prone : st.choice.node === SOLDIER_NODES.crouch ? TP_STANCE.crouch : TP_STANCE.stand;
    const interactW = interact.apply(emoteAllowsLayer('interact', emoteOn) && !healGrips && st.state === PLAYER_STATE.GROUND, stance, st.interactSpeed || 0);
    const droneHands = interact.dronePiloting();

    // 7) Dedos cerrados sobre lo que sostiene cada mano
    if (handRigR || handRigL) {
      const deployKind = deployWeapon && st.deployBlend > 0.5 ? WEAPONS[deployWeapon].deploy : null;
      const grips = healGrips || pickGripPoses({
        weapon: st.activeWeapon,
        weaponVisible: weaponMount.visible,
        armed,
        leftOnForend: armed && Boolean(fg) && st.carry.left > 0.5 && reloadHandOnForend(st.reloadHandMix), // (con la mano, no de golpe)
        healing: reviveKit,
        deployed: deployKind,
        holdingRound: deployHands.roundVisible
      });
      // Porro del gesto en la derecha: dedos medio cerrados sobre él (el clip no trae dedos)
      applyHandGrip(handRigR, droneHands ? GRIP_POSES.fist : GRIP_POSES[cigarProp.visible ? 'cup' : grips.right], dt);
      applyHandGrip(handRigL, GRIP_POSES[droneHands ? 'fist' : st.shieldHold ? 'fist' : interactW > 0.5 ? 'relaxed' : grips.left], dt);
    }

    // 7b) Artillero de la torreta: las manos en las empuñaduras de la M2 (siguen a la torreta y al cabeceo del arma)
    const onTurret = st.gunnerActive && st.state === PLAYER_STATE.VEHICLE;
    st.gunnerFade += (emoteLayerTarget('drive', onTurret ? 1 : 0, emoteOn) - st.gunnerFade) * k;
    if (st.gunner && st.gunnerFade > 0.01) applyGunnerHands(dt, st.gunnerFade);
    else if (!onTurret) st.gunner = null;

    // 8) Conductor: manos en los mandos del vehículo (lo último: nada las mueve después)
    const onControls = st.driveActive && st.state === PLAYER_STATE.VEHICLE;
    st.driveFade += (emoteLayerTarget('drive', onControls ? 1 : 0, emoteOn) - st.driveFade) * k;
    if (st.driveKind && st.driveFade > 0.01) applyDriveHands(dt, st.driveFade);
    else if (!st.driveActive) {
      st.driveKind = null;
      st.driveGrips = null;
      st.driveControls = null;
    }
    // El asiento propio (sillín, borde del cojín) hasta que se termina de levantar
    if (!st.driveActive && st.sitBlend < 0.01) st.seatGeom = null;
  }

  /**
   * Artillero de pie en la escotilla: el cuerpo gira con la torreta (de cara a su arma) y se coloca GUNNER_BACK m detrás
   * del punto medio de las empuñaduras (el arma del modelo llega hasta el centro del aro: desde la raíz del asiento la
   * culata le quedaba dentro del pecho). Deja el desplazamiento (marco del pivote de vuelo) en _gunnerShift y devuelve el
   * giro (rad, sobre la raíz, que mira al morro); con la mezcla de las manos (al subir y bajar no salta). 0 sin torreta.
   */
  function gunnerStance() {
    const g = st.gunner;
    _gunnerShift.x = _gunnerShift.z = 0;
    if (!g || st.gunnerFade < 0.001) return 0;
    const w = Math.min(1, st.gunnerFade);
    g.gun.updateWorldMatrix(true, false);
    root.updateWorldMatrix(true, false);
    // +Z del arma en los ejes de la raíz (en horizontal)
    _vA.set(0, 0, 1).transformDirection(g.gun.matrixWorld);
    root.getWorldQuaternion(_qa).invert();
    _vA.applyQuaternion(_qa);
    const yaw = Math.atan2(_vA.x, _vA.z);
    // Punto medio de las empuñaduras en el marco de la raíz
    g.left.getWorldPosition(_pA);
    g.right.getWorldPosition(_pB);
    root.worldToLocal(_pA.add(_pB).multiplyScalar(0.5));
    _gunnerShift.x = (_pA.x - Math.sin(yaw) * GUNNER_BACK) * w;
    _gunnerShift.z = (_pA.z - Math.cos(yaw) * GUNNER_BACK) * w;
    return yaw * w;
  }

  /**
   * Artillero (7b): las dos manos en las empuñaduras de pala de la M2 de la torreta (nodos gunGrip_left/right con el marco
   * del puño, como los mandos del conductor: vehicleModels.gripFrame), codos hacia fuera y abajo, puños cerrados.
   * @param {number} dt
   * @param {number} w
   */
  function applyGunnerHands(dt, w) {
    const g = st.gunner;
    for (let i = 0; i < 2; i++) {
      const grip = i === 0 ? g.left : g.right;
      const fist = i === 0 ? tpl.gripL : tpl.gripR;
      const side = LEG_SIDES[i];
      const hand = bones.get(side.hand);
      const arm = bones.get(side.arm);
      const fore = bones.get(side.fore);
      if (!hand || !arm || !fore) continue;
      grip.updateWorldMatrix(true, false);
      grip.getWorldPosition(_drvWrist[i]);
      grip.getWorldQuaternion(_drvHandQ[i]);
      if (fist) {
        _drvHandQ[i].multiply(_qb.copy(fist.quat).invert());
        _drvWrist[i].sub(_pB.copy(fist.pos).multiplyScalar(hand.getWorldScale(_vA).x).applyQuaternion(_drvHandQ[i]));
      }
      protractToReach(bones, i === 0 ? 'Left' : 'Right', hand, _drvWrist[i], 0.3 * w);
      solveTwoBoneIK(arm, fore, hand, _drvWrist[i], w);
      arm.getWorldPosition(_pC).addScaledVector(_lateral, side.sign * 0.45).addScaledVector(_upVec, -0.55);
      swingElbowToPole(arm, fore, hand, _pC, w);
      if (tpl.gripL && tpl.gripR) slerpBoneToWorldQuat(hand, _drvHandQ[i], w);
    }
    applyHandGrip(handRigR, GRIP_POSES.fist, dt);
    applyHandGrip(handRigL, GRIP_POSES.fist, dt);
  }

  /** Escudo levantado en el espacio del root: panel, codo y muñeca izquierdos (la correa). Lo lee shieldProp.js. */
  const shieldHeld = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3(), valid: false };
  /**
   * Mano izquierda en el asa del escudo levantado (shieldCarry.js): el asa va delante del hombro; el puño cerrado sobre
   * ella con el pulgar arriba, el antebrazo por detrás del panel (por su correa) y el codo abajo y hacia fuera.
   */
  function applyShieldHold() {
    const arm = bones.get('LeftArm');
    const fore = bones.get('LeftForeArm');
    const hand = bones.get('LeftHand');
    if (!arm || !fore || !hand) return;
    root.worldToLocal(arm.getWorldPosition(_shieldV));
    shieldHoldPose(_shieldV, shieldHeld.pos, shieldHeld.quat, _shieldH);
    // Del codo (abajo y fuera) al asa: hacia ahí van los nudillos
    _pA.set(_shieldV.x + 0.2, _shieldV.y - 0.24, _shieldV.z + 0.1);
    shieldFistFrame(shieldHeld.quat, _pB.subVectors(_shieldH, _pA), _qb);
    root.getWorldQuaternion(_shieldQ);
    _qb.premultiply(_shieldQ);
    root.localToWorld(_target.copy(_shieldH));
    const fist = tpl.gripL;
    if (fist) {
      _qb.multiply(_shieldQ.copy(fist.quat).invert());
      _target.sub(_pB.copy(fist.pos).multiplyScalar(hand.getWorldScale(_vA).x).applyQuaternion(_qb));
    } else _target.addScaledVector(_pB.normalize().applyQuaternion(_shieldQ), -0.07); // sin dedos: la palma en el asa
    protractToReach(bones, 'Left', hand, _target, SHIELD_PROTRACT);
    solveTwoBoneIK(arm, fore, hand, _target, 1);
    _pC.set(_shieldV.x + 0.5, _shieldV.y - 0.35, _shieldV.z + 0.15);
    swingElbowToPole(arm, fore, hand, root.localToWorld(_pC), 1);
    if (fist) slerpBoneToWorldQuat(hand, _qb, 1);
    hand.updateWorldMatrix(true, false);
    root.worldToLocal(fore.getWorldPosition(shieldHeld.elbow));
    root.worldToLocal(hand.getWorldPosition(shieldHeld.wrist));
    shieldHeld.valid = true;
  }

  /**
   * Conductor (tarea 16): en la moto y la bici el tronco se inclina hacia el manubrio; cada mano, con el centro de su puño
   * (tpl.fistR / fistL, medido en reposo) en el punto de agarre del modelo y girada con su marco (vehicleModels.gripFrame:
   * el mismo convenio que el puño del soldado), codos hacia fuera y abajo, dedos cerrados. Los agarres son nodos del
   * vehículo tal como se dibuja: siguen al volante, al puño del gas y al cíclico también en los jugadores remotos.
   */
  function applyDriveHands(dt, w) {
    // Dónde va cada muñeca y cómo gira la mano (no depende del cuerpo)
    for (let i = 0; i < 2; i++) {
      const grip = i === 0 ? st.driveGrips.left : st.driveGrips.right;
      const fist = i === 0 ? tpl.gripL : tpl.gripR;
      const hand = bones.get(LEG_SIDES[i].hand);
      // El vehículo se movió en este fotograma después de su último dibujo: su matriz al día antes de leer el agarre
      grip.updateWorldMatrix(true, false);
      grip.getWorldPosition(_drvWrist[i]);
      grip.getWorldQuaternion(_drvHandQ[i]);
      if (fist && hand) {
        _drvHandQ[i].multiply(_qb.copy(fist.quat).invert());
        _drvWrist[i].sub(_pB.copy(fist.pos).multiplyScalar(hand.getWorldScale(_vA).x).applyQuaternion(_drvHandQ[i]));
      }
    }
    // Tronco: la inclinación del vehículo (hacia el manubrio en moto y bici), hombros de frente a los mandos (el clip
    // quieto deja uno atrás) y, si aún no llegan, un poco más adelante. Se inclina desde la cintura (Spine02: en este
    // esqueleto la columna va Hips → Spine02 → Spine01 → Spine → hombros), no solo los hombros
    const spine = bones.get('Spine02') || bones.get('Spine01');
    const upL = bones.get('LeftArm');
    const upR = bones.get('RightArm');
    const lean = DRIVE_LEAN[st.driveKind] || 0;
    if (lean) rotateBoneWorld(spine, _lateral, lean * w);
    if (upL && upR) {
      root.worldToLocal(upL.getWorldPosition(_pA));
      root.worldToLocal(upR.getWorldPosition(_pB));
      let yawErr = Math.atan2(_pA.z - _pB.z, _pA.x - _pB.x);
      if (st.driveKind === 'bar') {
        // Con el manubrio girado, los hombros lo siguen (el de fuera hacia delante)
        root.worldToLocal(_pA.copy(_drvWrist[0]));
        root.worldToLocal(_pB.copy(_drvWrist[1]));
        yawErr -= DRIVE_BAR_FOLLOW * Math.atan2(_pA.z - _pB.z, _pA.x - _pB.x);
      }
      rotateBoneWorld(bones.get('Spine01'), _upVec, yawErr * 0.6 * w);
      rotateBoneWorld(bones.get('Spine'), _upVec, yawErr * 0.4 * w);
      // Hasta tres pasadas: adelantar el tronco también baja los hombros (lejos, con la animación a saltos, ninguna)
      let extra = 0;
      for (let pass = 0; pass < (st.animStride > 1 ? 0 : 3) && spine; pass++) {
        let excess = 0;
        for (let i = 0; i < 2; i++) {
          const s = LEG_SIDES[i];
          const up = i === 0 ? upL : upR;
          const fore = bones.get(s.fore);
          const hand = bones.get(s.hand);
          if (!fore || !hand) continue;
          const reach = up.getWorldPosition(_pA).distanceTo(fore.getWorldPosition(_pB)) + _pB.distanceTo(hand.getWorldPosition(_pC));
          excess = Math.max(excess, _pA.distanceTo(_drvWrist[i]) - reach * 0.97);
        }
        if (excess <= 0) break;
        const torso = spine.getWorldPosition(_pA).distanceTo(upL.getWorldPosition(_pB));
        const a = Math.min(DRIVE_LEAN_MAX - extra, Math.asin(Math.min(1, excess / Math.max(0.2, torso))));
        if (a <= 0) break;
        extra += a;
        rotateBoneWorld(spine, _lateral, a * w);
      }
    }
    for (let i = 0; i < LEG_SIDES.length; i++) {
      const side = LEG_SIDES[i];
      const hand = bones.get(side.hand);
      const arm = bones.get(side.arm);
      const fore = bones.get(side.fore);
      if (!hand || !arm || !fore) continue;
      // Si aún no llega (manubrio a tope), el hombro se adelanta girando la clavícula
      if (st.driveKind === 'bar') protractToReach(bones, i === 0 ? 'Left' : 'Right', hand, _drvWrist[i], DRIVE_PROTRACT * w);
      solveTwoBoneIK(arm, fore, hand, _drvWrist[i], w);
      arm.getWorldPosition(_pC).addScaledVector(_lateral, side.sign * 0.45).addScaledVector(_upVec, -0.55);
      swingElbowToPole(arm, fore, hand, _pC, w);
      if (tpl.gripL && tpl.gripR) slerpBoneToWorldQuat(hand, _drvHandQ[i], w);
    }
    // Dedos: puños cerrados; frenando en moto la derecha a la maneta (en la bici las dos), como en primera persona
    if (st.driveControls) handGrips(st.driveKind, st.driveControls, _drvFingers, st.driveType);
    else _drvFingers.right = _drvFingers.left = 'grip';
    applyHandGrip(handRigR, GRIP_POSES[_drvFingers.right === 'lever' ? 'lever' : 'fist'], dt);
    applyHandGrip(handRigL, GRIP_POSES[_drvFingers.left === 'lever' ? 'lever' : 'fist'], dt);
  }

  /** Arrodillado junto al mortero o el tatuco (el clip de arrodillarse pone las piernas; aquí, arma y manos). */
  function applyDeployHands(weaponId, dt) {
    st.tripodProp = null;
    for (const [id, g] of deployProps) if (g && id !== weaponId) g.visible = false;
    if (!weaponId || st.deployBlend <= 0.01) {
      for (const g of deployProps.values()) if (g) g.visible = false;
      for (const r of deployRounds.values()) r.visible = false;
      return;
    }
    const prop = deployPropFor(weaponId);
    if (!prop) return;
    // Se planta a mitad del montaje: hasta entonces sigue en la mano
    const planted = st.deployBlend > 0.5;
    prop.visible = planted;
    if (planted) weaponMount.visible = false;
    // Apoyada en el terreno (laderas, escalones)
    prop.position.y = 0;
    if (_groundSampler && root.parent?.isScene) {
      root.localToWorld(_pA.set(prop.position.x, 0, prop.position.z));
      const g = _groundSampler(_pA.x, _pA.z, root.position.y + 0.8);
      if (Number.isFinite(g)) prop.position.y = Math.max(-0.35, Math.min(0.35, g - root.position.y));
    }
    // Se baja hasta el suelo (desde la mitad del montaje): no aparece de golpe plantada
    const setT = Math.min(1, Math.max(0, (st.deployBlend - 0.5) / 0.3));
    const setK = setT * setT * (3 - 2 * setT);
    prop.position.y += (1 - setK) * 0.32;

    // Ametralladora en su trípode: el cañón sigue la mirada y las manos van a las empuñaduras
    if (prop.userData.cradle) {
      if (planted) st.tripodProp = prop;
      const hbT = Math.min(1, Math.max(0, (st.deployBlend - 0.45) / 0.55));
      const cradle = prop.userData.cradle;
      // Cada disparo de la .50 sacude el arma en su cuna: golpe atrás y un cabeceo que el trípode devuelve rápido
      st.tripodKick *= Math.exp(-dt * 22);
      const rest = cradle.userData.rest || (cradle.userData.rest = cradle.position.clone());
      cradle.position.copy(rest);
      cradle.position.z -= 0.03 * st.tripodKick;
      cradle.rotation.x = -clampMountPitch(st.pitch) - 0.035 * st.tripodKick;
      cradle.rotation.z = 0.012 * st.tripodKick * st.tripodKickSide;
      // El clip de arrodillarse acaba encorvado: tronco erguido y la cabeza a la altura del alza
      rotateBoneWorld(bones.get('Spine02'), _lateral, -0.3 * hbT);
      rotateBoneWorld(bones.get('Spine01'), _lateral, -0.2 * hbT);
      rotateBoneWorld(bones.get('neck'), _lateral, 0.25 * hbT);
      prop.updateMatrixWorld(true);
      cradle.getWorldQuaternion(_qa);
      let [gripR, gripL] = prop.userData.grips;
      // Recarga: la izquierda abre la tapa y mete la cinta; la derecha monta con la palanca (deployHands.js)
      const belt = prop.userData.belt;
      if (st.reloadP >= 0) {
        sampleTripodReload(st.reloadP, gripR, gripL, tripodReload);
        gripR = tripodReload.right;
        gripL = tripodReload.left;
        // La cinta nueva cuelga de la izquierda mientras la sube a la bandeja
        if (belt) {
          belt.visible = tripodReload.belt;
          if (belt.visible) belt.position.copy(gripL);
        }
      } else if (belt) belt.visible = false;
      // Los agarres que siguen las manos de primera persona (m2Mount / fpMount.js): los mismos puntos
      const hands = prop.userData.hands;
      if (hands) {
        hands.right.position.copy(gripR);
        hands.left.position.copy(gripL);
      }
      solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), rightHand, cradle.localToWorld(_target.copy(gripR)), hbT);
      if (tpl.rightHandRel) slerpBoneToWorldQuat(rightHand, _qb.copy(_qa).multiply(tpl.rightHandRel), hbT);
      solveTwoBoneIK(bones.get('LeftArm'), bones.get('LeftForeArm'), leftHand, cradle.localToWorld(_target.copy(gripL)), hbT);
      if (tpl.leftHandRel) slerpBoneToWorldQuat(leftHand, _qb.copy(_qa).multiply(tpl.leftHandRel), hbT);
      return;
    }

    // Tubo a la elevación de la tabla de tiro: la del punto que apunta el artillero local (setDeployElevation) o, para
    // los demás, la que da su mirada (la cámara del mortero mira el punto desde ~2 m de alto y 4 m detrás)
    const wSpec = WEAPONS[weaponId];
    let el = st.deployElevDeg;
    if (el == null) {
      // (mirando al horizonte o al cielo, el alcance máximo, como deployAim; antes se quedaba en ~106 m)
      const down = Math.min(1.2, Math.max(0.004, -st.pitch));
      el = lobElevationDeg(wSpec.projectile, 2.2 / Math.tan(down) - 4, wSpec);
    }
    // Mientras se planta, el tubo pasa de tumbado (llevado) a la elevación de tiro
    if (el != null) setDeployElevation(prop, 28 + (el - 28) * setK);
    stepDeployProp(prop, dt);

    // Manos y granada (marco del artillero: la raíz del avatar, metros, +Z al frente)
    deployIn.mouth.copy(prop.position).add(prop.userData.mouth);
    deployIn.axis.copy(prop.userData.axis);
    const upR = bones.get('RightUpLeg'), legR = bones.get('RightLeg'), legL = bones.get('LeftLeg');
    if (upR && legR) {
      root.worldToLocal(upR.getWorldPosition(_pA));
      root.worldToLocal(legR.getWorldPosition(_pB));
      deployIn.restR.lerpVectors(_pA, _pB, 0.55).add(_pC.set(-0.02, 0.09, 0.03));
    }
    if (legL) deployIn.restL.copy(root.worldToLocal(legL.getWorldPosition(_pA))).add(_pC.set(0.02, 0.07, 0.02));
    deployIn.dropT = st.deployDropT;
    deployIn.reloadP = st.reloadP >= 0 ? st.reloadP : -1;
    deployIn.loaded = st.deployLoaded;
    sampleDeployHands(deployIn, deployHands);
    const hb = Math.min(1, Math.max(0, (st.deployBlend - 0.45) / 0.55));
    // El clip de arrodillarse termina encorvado mirando al suelo: tronco más erguido y cabeza hacia el tubo
    rotateBoneWorld(bones.get('Spine02'), _lateral, -0.2 * hb);
    rotateBoneWorld(bones.get('Spine01'), _lateral, -0.22 * hb);
    rotateBoneWorld(bones.get('neck'), _lateral, -0.32 * hb);
    if (deployHands.flinch > 0.01) {
      // Al salir la granada: cabeza y espalda agachadas
      rotateBoneWorld(bones.get('Spine01'), _lateral, 0.22 * deployHands.flinch * hb);
      rotateBoneWorld(bones.get('neck'), _lateral, 0.38 * deployHands.flinch * hb);
    }
    solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), rightHand, root.localToWorld(_target.copy(deployHands.right)), hb);
    solveTwoBoneIK(bones.get('LeftArm'), bones.get('LeftForeArm'), leftHand, root.localToWorld(_target.copy(deployHands.left)), hb);
    const round = deployRoundFor(DEPLOY_PROPS[weaponId].round);
    round.visible = planted && deployHands.roundVisible;
    if (round.visible) {
      round.position.copy(deployHands.round).addScaledVector(deployIn.axis, -0.12);
      round.quaternion.setFromUnitVectors(_yAxisUp, deployIn.axis);
    }
  }

  // Manos respecto al cuello en ejes del cuerpo, con ajuste asimétrico al alabear (A/D) y micro-tensión de viento
  function placeHandsRelativeToNeck(hand, blend, flutter, asym = 0) {
    const neck = bones.get('neck');
    if (!neck) return;
    flight.worldToLocal(neck.getWorldPosition(_neckLocal));
    for (const sign of [1, -1]) {
      // Al alabear a la derecha (asym > 0): brazo izquierdo (sign=+1) abre y sube un poco; derecho (sign=-1) se recoge
      const asymX = asym * 0.075;
      const asymY = sign * asym * 0.065;
      const asymZ = -sign * asym * 0.045;
      _target.set(
        _neckLocal.x + sign * hand.x + asymX,
        _neckLocal.y + hand.y + asymY + flutter * sign,
        _neckLocal.z + hand.z + asymZ
      );
      flight.localToWorld(_target);
      const L = sign > 0;
      solveTwoBoneIK(bones.get(L ? 'LeftArm' : 'RightArm'), bones.get(L ? 'LeftForeArm' : 'RightForeArm'), L ? leftHand : rightHand, _target, blend);
    }
  }

  // Detonador en la mano (el de primera persona, algo mayor para que se lea de lejos) en lugar del arma mientras dura
  // el gesto (detonatorGesture.js); el brazo derecho va por IK delante del pecho, un poco por debajo del hombro
  let detMesh = null;
  const detSample = createDetonatorGestureSample();
  /**
   * Oculta el arma `key` mientras se ve el detonador (null = ninguna) y devuelve la que se ocultaba a como estaba antes
   * del gesto (si ya no es la de la mano, oculta: setWeapon la cambió entre medias).
   */
  function hideWeaponForDetonator(key) {
    if (st.detHidKey === key) return;
    const prev = st.detHidKey ? weapons[st.detHidKey] : null;
    if (prev) prev.visible = st.detHidKey === st.activeWeapon ? st.detHidVis : false;
    holsterDirty = true; // (si la de antes ya estaba guardada en el cuerpo, que se vea)
    st.detHidKey = key;
    const w = key ? weapons[key] : null;
    if (w) {
      st.detHidVis = w.visible;
      w.visible = false;
    }
  }

  /**
   * Reanimar (6c), con el pecho del compañero conocido y a su alcance: tronco inclinado sobre él, la derecha con la palma
   * en su pecho apretando a ritmo y la izquierda (con el botiquín) en la rodilla como en el clip. Si no, nada (de
   * rodillas). Solo brazos, manos y tronco: el estuche lo pone tpHeal.js (setRevive).
   * @param {number} dt
   */
  function applyReviveHands(dt) {
    st.reviveBlend += (emoteLayerTarget('revive', st.reviving && st.reviveAt ? 1 : 0, Boolean(emoteSt.action)) - st.reviveBlend) * Math.min(1, dt * 6);
    if (st.reviveBlend < 0.01 || !st.reviveAt) {
      st.reviveT = 0;
      st.reviveReach = 0;
      return;
    }
    st.reviveT += dt;
    const press = 0.5 - 0.5 * Math.cos(st.reviveT * REVIVE_PRESS_HZ * Math.PI * 2);
    // Pose entera (peso 1) sobre la del clip guardada; después se mezcla con su peso (llegar o no se decide con ella)
    for (let i = 0; i < REVIVE_BONES.length; i++) {
      const bone = bones.get(REVIVE_BONES[i]);
      if (bone) _reviveSaved[i].copy(bone.quaternion);
    }
    // La izquierda (botiquín en la rodilla) se queda donde la deja el clip aunque el tronco se incline
    if (leftHand) {
      leftHand.getWorldPosition(_reviveLeft);
      leftHand.getWorldQuaternion(_reviveLeftQ);
    }
    const lean = reviveLeanAfterLook(REVIVE_LEAN, st.lookTorsoLean) + 0.03 * press;
    rotateBoneWorld(bones.get('Spine01'), _lateral, lean * 0.55);
    rotateBoneWorld(bones.get('Spine02'), _lateral, lean * 0.45);
    rotateBoneWorld(bones.get('neck'), _lateral, reviveLeanAfterLook(REVIVE_NECK, st.lookHeadLean));
    root.worldToLocal(_reviveTarget.copy(st.reviveAt));
    _reviveTarget.y -= REVIVE_PRESS_M * press;
    body.getWorldQuaternion(_qa);
    let gap = Infinity;
    if (rightHand && tpl.rightHandRel) {
      _qb.copy(_qa).multiply(_qPalmDownR).multiply(tpl.rightHandRel);
      root.localToWorld(_target.copy(_reviveTarget));
      if (tpl.mountPos) _target.sub(_pA.copy(tpl.mountPos).multiplyScalar(rightHand.getWorldScale(_vA).x).applyQuaternion(_qb));
      // Compañero algo lejos: el tronco se inclina más (desde la cintura) y el hombro se adelanta hasta llegar
      reachReviveTarget(_target);
      solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), rightHand, _target, 1);
      slerpBoneToWorldQuat(rightHand, _qb, 1);
      gap = rightHand.getWorldPosition(_pA).distanceTo(_target);
    }
    if (leftHand) {
      solveTwoBoneIK(bones.get('LeftArm'), bones.get('LeftForeArm'), leftHand, _reviveLeft, 1);
      slerpBoneToWorldQuat(leftHand, _reviveLeftQ, 1);
    }
    // ¿Llega? Si no, de rodillas sin apretar (sin la mano estirada hacia el aire)
    st.reviveReach += ((gap <= REVIVE_REACH_TOL ? 1 : 0) - st.reviveReach) * Math.min(1, dt * 4);
    const w = st.reviveBlend * st.reviveReach;
    if (w < 0.999) {
      for (let i = 0; i < REVIVE_BONES.length; i++) {
        const bone = bones.get(REVIVE_BONES[i]);
        if (bone) bone.quaternion.copy(_qa.copy(_reviveSaved[i]).slerp(bone.quaternion, w));
      }
    }
  }

  /**
   * Reanimar: si la muñeca derecha no llega a `wrist` (mundo), el tronco se inclina más desde la cintura (hasta
   * REVIVE_LEAN_EXTRA rad) y después la clavícula se adelanta (hasta REVIVE_PROTRACT rad).
   * @param {THREE.Vector3} wrist
   */
  function reachReviveTarget(wrist) {
    const spine = bones.get('Spine02') || bones.get('Spine01');
    const up = bones.get('RightArm');
    const fore = bones.get('RightForeArm');
    if (!spine || !up || !fore || !rightHand) return;
    const reach = (up.getWorldPosition(_pA).distanceTo(fore.getWorldPosition(_pB)) + _pB.distanceTo(rightHand.getWorldPosition(_pC))) * 0.97;
    let extra = 0;
    for (let pass = 0; pass < 3; pass++) {
      const excess = up.getWorldPosition(_pA).distanceTo(wrist) - reach;
      if (excess <= 0.005) break;
      const torso = spine.getWorldPosition(_pB).distanceTo(_pA);
      const a = Math.min(REVIVE_LEAN_EXTRA - extra, Math.asin(Math.min(1, excess / Math.max(0.2, torso))));
      if (a <= 0) break;
      extra += a;
      rotateBoneWorld(spine, _lateral, a);
      spine.updateMatrixWorld(true);
    }
    protractToReach(bones, 'Right', rightHand, wrist, REVIVE_PROTRACT);
  }

  /**
   * Giro del cuerpo (rad, sobre la raíz) para quedar de cara al pecho del compañero que se reanima, o 0 (desde donde
   * está el cuerpo: acercado con stepReviveShift).
   */
  function reviveYawGoal() {
    if (!st.reviving || !st.reviveAt || !emoteAllowsLayer('reviveTurn', Boolean(emoteSt.action))) return 0;
    root.updateWorldMatrix(true, false);
    root.worldToLocal(_reviveGoal.copy(st.reviveAt));
    return reviveYawFor(_reviveGoal.x - st.reviveShiftX, _reviveGoal.z - st.reviveShiftZ, REVIVE_HIP_SIDE);
  }

  /**
   * Reanimar desde lejos: acerca (suave) el cuerpo de rodillas hacia el pecho del compañero lo que haga falta para que
   * la mano llegue, como mucho REVIVE_SHIFT_MAX m (shared/revive.js: el servidor mueve igual su caja de impacto); sin
   * reanimar (o bailando), vuelve a la raíz. Muerto o fuera del suelo, a 0 de golpe (un cuerpo no se desliza).
   * @param {number} dt
   */
  function stepReviveShift(dt) {
    const grounded = st.state === PLAYER_STATE.GROUND && st.choice?.clip !== SOLDIER_CLIPS.dead;
    _shiftGoal.x = _shiftGoal.z = 0;
    if (grounded && st.reviving && st.reviveAt && emoteAllowsLayer('reviveTurn', Boolean(emoteSt.action))) {
      flight.updateWorldMatrix(true, false);
      flight.worldToLocal(_reviveGoal.copy(st.reviveAt));
      reviveShiftGoal(0, 0, _reviveGoal.x, _reviveGoal.z, _shiftGoal);
    }
    _shiftCur.x = st.reviveShiftX;
    _shiftCur.z = st.reviveShiftZ;
    stepReviveShiftToward(_shiftCur, _shiftGoal, dt, grounded);
    st.reviveShiftX = _shiftCur.x;
    st.reviveShiftZ = _shiftCur.z;
  }

  function applyDetonatorGesture() {
    // Muerto, en un vehículo o fuera del suelo: el gesto se corta
    if (st.detT >= 0 && (st.state !== PLAYER_STATE.GROUND || st.choice?.clip === SOLDIER_CLIPS.dead)) st.detT = -1;
    const g = sampleDetonatorGesture(st.detT, detSample);
    if (g.done) {
      if (detMesh?.visible) detMesh.visible = false;
      hideWeaponForDetonator(null);
      return;
    }
    if (!detMesh) {
      detMesh = createDetonatorModel();
      detMesh.scale.setScalar(1.35);
      detMesh.rotation.set(-1.1, 0, 0);
      detMesh.position.set(0, 0.03, 0.02);
      weaponMount.add(detMesh);
    }
    detMesh.visible = g.blend > 0.2;
    hideWeaponForDetonator(detMesh.visible ? st.activeWeapon : null);
    setDetonatorState(detMesh, g.safety, g.press);
    const shoulder = bones.get('RightArm');
    if (!shoulder || !rightHand) return;
    root.worldToLocal(shoulder.getWorldPosition(_target));
    // Delante del pecho a la altura del hombro (bien a la vista), algo hacia el centro; al apretar baja un poco
    _target.set(_target.x * 0.55, _target.y - 0.06 - 0.02 * g.press, _target.z + 0.4);
    root.localToWorld(_target);
    solveTwoBoneIK(bones.get('RightArm'), bones.get('RightForeArm'), rightHand, _target, g.blend);
  }

  // Controlador aerodinámico de vuelo + orientación direccional de piernas en tierra
  function applyFlight(dt) {
    if (st.lastParent !== root.parent) {
      st.lastParent = root.parent;
      st.lastX = null;
      st.lastY = null;
      st.lastZ = null;
      st.lastYaw = null;
      st.yawRate = 0;
    }

    const yaw = root.rotation.y;
    let yawDelta = 0;
    if (st.lastYaw !== null && dt > 1e-5) {
      yawDelta = Math.atan2(Math.sin(yaw - st.lastYaw), Math.cos(yaw - st.lastYaw));
      st.yawLag -= yawDelta;
      const instRate = Math.max(-8, Math.min(8, yawDelta / dt));
      st.yawRate += (instRate - st.yawRate) * Math.min(1, dt * 10);
    } else {
      st.yawRate *= Math.exp(-10 * dt);
    }
    st.lastYaw = yaw;

    // Velocidad 3D en ejes del avatar (respaldo automático para remotos/bots y locomoción en suelo)
    const x = root.position.x;
    const y = root.position.y;
    const z = root.position.z;
    if (st.lastX !== null && dt > 1e-5) {
      const vx = (x - st.lastX) / dt;
      const vy = (y - st.lastY) / dt;
      const vz = (z - st.lastZ) / dt;
      const s = Math.sin(yaw);
      const c = Math.cos(yaw);
      const fwd = vx * s + vz * c;
      const side = vx * c - vz * s; // +side = izquierda (+X), -side = derecha (-X)
      const vLerp = Math.min(1, dt * 8);
      st.velFwd += (fwd - st.velFwd) * vLerp;
      st.velSide += (side - st.velSide) * vLerp;
      st.velVert += (vy - st.velVert) * vLerp;
    } else {
      st.velFwd *= 0.85;
      st.velSide *= 0.85;
      st.velVert *= 0.85;
    }
    st.lastX = x;
    st.lastY = y;
    st.lastZ = z;

    // Actualizar el estado aerodinámico unificado (planeo <-> picada <-> transición al paracaídas)
    const ai = st.aeroInput;
    ai.state = st.state;
    ai.pitch = st.pitch;
    ai.vy = st.hasAirControl ? st.airVy : st.velVert;
    ai.moveFwd = st.hasAirControl ? st.airInputFwd : Math.max(-1, Math.min(1, (st.velFwd - 7.0) / 14.0));
    ai.moveSide = st.hasAirControl ? st.airInputSide : Math.max(-1, Math.min(1, -st.velSide / 14.0));
    ai.yawRate = st.yawRate;
    const aero = stepAerodynamicFallPose(st.aero, ai, dt);

    const airborne = st.state === PLAYER_STATE.PARACHUTING ? 1 : Math.max(aero.skydiveWeight, aero.chuteWeight);
    st.yawLag *= st.state === PLAYER_STATE.SKYDIVING ? Math.exp(-AIR_YAW_FOLLOW * dt) : 0;
    st.yawLag = Math.max(-0.14, Math.min(0.14, st.yawLag));

    const ramp = st.rampBlend * (1 - airborne);
    flight.rotation.x = aero.bodyPitch * airborne + ramp * 0.50;
    flight.rotation.z = aero.bankRoll * airborne;
    // En paracaídas yaw=0 estricto; en caída libre acotado a ±8° para evitar acople Euler YXZ -> roll
    flight.rotation.y = st.state === PLAYER_STATE.SKYDIVING ? st.yawLag * aero.skydiveWeight : 0;

    if (parachute.visible) {
      parachute.scale.setScalar(aero.canopyInflate);
      parachute.rotation.z = -aero.bankRoll * 0.8;
      parachute.rotation.x = Math.max(-0.14, Math.min(0.14, aero.bodyPitch * 0.5));
    }

    // En tierra: las piernas se orientan hacia el vector de avance (diagonales/lateral/atrás) y acompañan giros en sitio
    // Deslizando, muerto o cuerpo a tierra: las piernas siguen al cuerpo (sin girarlas hacia el avance)
    // (de pie en la escotilla de la torreta, el vehículo lleva al artillero: las piernas no se giran hacia el avance)
    const isSlidingOrDead =
      st.choice.clip === SOLDIER_CLIPS.slide || st.choice.clip === SOLDIER_CLIPS.dead || st.choice.node === SOLDIER_NODES.prone || st.state === PLAYER_STATE.VEHICLE;
    if (airborne < 0.05 && st.sitBlend < 0.05 && !isSlidingOrDead && st.rampBlend < 0.05) {
      const hSpeed = Math.hypot(st.velFwd, st.velSide);
      let targetLowerYaw = 0;
      if (hSpeed > 0.45) {
        st.turnTwist *= Math.exp(-10 * dt);
        if (st.velFwd < -0.35) {
          st.walkDir = -1;
          targetLowerYaw = Math.max(-0.78, Math.min(0.78, Math.atan2(-st.velSide, -st.velFwd)));
        } else {
          st.walkDir = 1;
          targetLowerYaw = Math.max(-0.78, Math.min(0.78, Math.atan2(st.velSide, Math.max(0.45, st.velFwd))));
        }
      } else {
        st.walkDir = 1;
        st.turnTwist = Math.max(-0.52, Math.min(0.52, (st.turnTwist - yawDelta) * Math.exp(-5.5 * dt)));
        targetLowerYaw = st.turnTwist;
      }
      st.lowerYaw += (targetLowerYaw - st.lowerYaw) * Math.min(1, dt * 12);
    } else {
      st.walkDir = 1;
      st.turnTwist = 0;
      st.lowerYaw *= Math.exp(-12 * dt);
    }
  }

  const tmpWorldVec = new THREE.Vector3();
  const muzzleWorldOut = new THREE.Vector3();

  return {
    root,
    parachute,
    weapons,
    overheadPlate,
    isSoldier: true,
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(body);
      releaseFingerHands(gloves); // geometría de las manos compartida (handModel.js): se suelta, no se libera aquí
      heal.dispose(); // venda, rollo, estuche e inyector: geometrías y materiales compartidos (healProps.js)
      interact.dispose(); // mando del dron (propio de este avatar)
      // Detonador: geometría y materiales de la plantilla compartidos; el testigo es propio de la copia
      if (detMesh) disposeExplosiveModel(detMesh);
      deps.disposeParachute?.(parachute);
      parachute.removeFromParent();
      root.traverse((child) => {
        if (child.isSprite && child.material?.map) {
          child.material.map.dispose();
          child.material.dispose();
          return;
        }
        // Textura de huesos (three la crea en el primer dibujo): el esqueleto del cuerpo y el de los guantes son de esta
        // copia. Sin esto quedaban 2 texturas por soldado que se iba (bots de cada partida, dobles de la repetición)
        if (child.isSkinnedMesh) child.skeleton?.dispose();
        if (child.geometry && !isSharedCocoraResource(child.geometry) && !deps.isSharedWeaponGeometry?.(child.geometry)) {
          child.geometry.dispose();
        }
      });
      for (const m of mats) m.dispose();
      cigarProp.traverse((o) => o.material?.dispose());
      smoke?.dispose();
    },
    setOpacity(alpha = 1.0, hideWeapon = false) {
      applyAvatarOpacity(st, mats, weaponMount, reviveKit || heal.hidesWeapon(), alpha, hideWeapon);
    },
    setWeapon(weaponId) {
      const prev = st.activeWeapon;
      st.activeWeapon = applyActiveWeaponVisibility(weapons, weaponKeys, st.activeWeapon, weaponId);
      // Cambio de arma: la nueva sale desde abajo (tpCarry.js CARRY_DRAW_S), sin aparecer de golpe en su sitio
      if (st.activeWeapon !== prev) {
        st.drawT = 0;
        st.fireHold = 0;
        // La que se guarda va a su sitio del cuerpo y la que se saca sale de él (tpHolster.js)
        holsterDirty = true;
      }
    },
    /**
     * Armas que lleva el jugador (las que no tiene en la mano se ven guardadas en el cuerpo: tpHolster.js). El registro
     * del snapshot `unlockedWeapons` ({ id: true }) o el inventario local ({ id: { unlocked } }). Solo recoloca si cambió.
     * @param {Record<string, boolean | { unlocked?: boolean }> | null} list
     */
    setStowedWeapons(list) {
      for (let i = 0; i < HOLSTER_ORDER.length; i++) {
        const id = HOLSTER_ORDER[i];
        const v = list ? list[id] : false;
        const has = id === 'fists' || v === true || (typeof v === 'object' && v !== null && v.unlocked === true);
        if (owned[id] !== has) {
          owned[id] = has;
          holsterDirty = true;
        }
      }
    },
    /**
     * Apuntando con la mira: el arma sube a la cara con la rapidez de su peso (tpCarry.js). El jugador local, con el clic
     * derecho; los demás, con el campo `ads` del snapshot (shared/snapshotCodec.js) y en la repetición, el grabado.
     * @param {boolean} on
     */
    setAds(on) {
      st.ads = Boolean(on);
    },
    /** Postura del arma que se pide ahora (tpCarry.js: 'ready', 'aim', 'sprint'...; pruebas y depuración). */
    get carryPose() {
      return st.carryKey;
    },
    /** Medidas pendientes del apoyo de las armas largas (tpSupport.js), una función por arma: calentamiento en la sala. */
    supportWarmTasks() {
      return tpSupportWarmTasks(weapons);
    },
    /**
     * Asiento en un vehículo (tarea 16): el conductor lleva las manos a los mandos del modelo (volante, manubrio, cíclico
     * y colectivo) y guarda el arma; los pasajeros, como siempre. null (o sin agarres) al bajar.
     * @param {THREE.Object3D | null} vehicleRoot modelo del vehículo (world/vehicleModels.js)
     * @param {string} [type]
     * @param {number} [seat]
     */
    setVehicleSeat(vehicleRoot, type, seat) {
      if (vehicleRoot) st.detT = -1; // al subir se guarda el detonador
      // Dentro de un blindado de cadenas (tanque) no se ve a nadie: sentado ahí, el torso asomaba por el techo
      const inHull = Boolean(vehicleRoot && VEHICLE_TYPES[type]?.tracked);
      if (inHull !== st.inHull) {
        st.inHull = inHull;
        body.visible = !inHull && !st.mountView;
      }
      // Artillero de una torreta: sus empuñaduras (al bajar se conservan mientras las manos se sueltan)
      const gunner = vehicleRoot ? turretGripsFor(vehicleRoot, type, seat) : null;
      if (gunner) st.gunner = gunner;
      st.gunnerActive = Boolean(gunner);
      const kind = vehicleRoot ? driveKindFor(type, seat) : null;
      const grips = kind ? vehicleRoot.userData.parts?.grips : null;
      const ok = Boolean(grips?.left && grips.right);
      st.driveActive = ok;
      // Al bajar se conservan el último agarre y el asiento mientras las manos se sueltan (applyProceduralPose)
      if (!ok) return;
      st.driveKind = kind;
      st.driveGrips = grips;
      st.driveType = type;
      st.driveControls = vehicleRoot.userData.controls || null;
      st.seatGeom = DRIVER_SEATS[vehicleBase(type)] || null;
    },
    /** Desfase horizontal de mirada (rad) respecto al rumbo base del avatar (usado sentado en la bodega del avión). */
    setLookYawOffset(offsetRad = 0) {
      st.lookYawOffset = Number.isFinite(offsetRad) ? offsetRad : 0;
    },
    /** Cambia la apariencia de las armas (solo reconstruye las ranuras que cambiaron). */
    setWeaponSkins(skins) {
      if (!skins) return;
      for (const k of weaponKeys) {
        if (currentSkins[k] === skins[k] && weapons[k]) continue;
        if (weapons[k]) deps.disposeWeapon?.(weapons[k]);
        weapons[k] = deps.createWeapon ? deps.createWeapon(k, skins[k]) : deps.createWeapons(skins)[k];
        weapons[k].visible = k === st.activeWeapon;
        weaponMount.add(weapons[k]);
        // Soldado lejano sin sombra: el arma nueva tampoco la proyecta (recuerda la suya para cuando se acerque)
        if (st.castShadows === false) {
          weapons[k].traverse((o) => {
            if (!o.isMesh) return;
            o.userData.castShadowBase = o.castShadow;
            o.castShadow = false;
          });
        }
      }
      currentSkins = { ...skins };
      holsterDirty = true; // los modelos nuevos, a su sitio
    },
    setHealth(hp, maxHp = 100) {
      overheadPlate?.userData.renderPlate(hp, maxHp);
    },
    triggerDamageFlash() {
      st.damageFlash = 0.14;
    },
    /**
     * Sacudón del torso al recibir un impacto (hitReaction.js): en la cabeza o en el cuerpo. Se suma a lo que esté
     * haciendo; muerto no (cae con su clip).
     * @param {boolean} [isHeadshot]
     */
    triggerHitReaction(isHeadshot = false) {
      if (st.state === PLAYER_STATE.DEAD) return;
      const action = actions.get(`${hitReactionClipName(isHeadshot)}_torso_add`);
      if (!action) return;
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = false;
      action.setEffectiveWeight(1);
      action.play();
    },
    triggerFireEffect(suppressed = false) {
      st.stillTime = 0; // disparar interrumpe el reposo (no mira alrededor justo después)
      // Desde la guardia baja el arma sube a apuntar un rato (tpCarry.js)
      if (st.activeWeapon !== 'fists' && st.activeWeapon !== 'throwable') st.fireHold = CARRY_FIRE_HOLD_S;
      // Mortero o tatuco emplazado: suelta la granada en la boca del tubo
      if (st.deployBlend > 0.5 && WEAPONS[st.activeWeapon]?.deploy === 'mortar') {
        st.deployDropT = 0;
        return;
      }
      let fl = weapons[st.activeWeapon]?.userData?.muzzleFlash;
      // Ametralladora emplazada: el fogonazo del arma del trípode (la de la mano está oculta)
      for (const g of deployProps.values()) {
        if (g?.visible && g.userData.muzzleFlash) {
          fl = g.userData.muzzleFlash;
          st.tripodKick = 1;
          st.tripodKickSide = Math.random() < 0.5 ? -1 : 1;
        }
      }
      if (fl && st.activeWeapon !== 'fists' && !suppressed) {
        fl.userData.baseScale ??= fl.scale.x;
        // Mirando por el alza de la M2 el fogonazo es más pequeño: no tapa el blanco
        fl.scale.setScalar(fl.userData.baseScale * (0.8 + Math.random() * 0.45) * (st.mountView ? 0.5 : 1));
        fl.rotation.z = Math.random() * Math.PI * 2;
        fl.visible = true;
        st.flashUntil = performance.now() + 45;
        st.flashMesh = fl;
      }
      if (st.activeWeapon === 'fists') {
        st.punchFlip = !st.punchFlip;
        if (actions.has(SOLDIER_CLIPS.macheteSlash)) {
          // Machete o cuchillo: tajo diagonal y hachazo de arriba abajo, alternados
          playOneShot(st.punchFlip ? SOLDIER_CLIPS.macheteSlash : SOLDIER_CLIPS.macheteChop, st.punchFlip ? 0.6 : 0.62);
        } else {
          playOneShot(st.punchFlip ? SOLDIER_CLIPS.punchRight : SOLDIER_CLIPS.punchLeft, 0.42);
        }
      }
    },
    /** Con qué se cura ('bandage' | 'medkit': healingItem del snapshot o el del jugador local; tpHeal.js). */
    setHealItem(item) {
      heal.setItem(item);
    },
    /** Al cortarse la curación, lo que dijo el servidor: true curó, false la cortó sin gastar el objeto (tpHeal.js). */
    setHealDone(done) {
      heal.setServerDone(done);
    },
    /** Gesto de la tecla E en tercera persona (tpInteract.js: 'door' | 'flip' | 'loot' | 'gift' | 'crate'). */
    playInteract(kind) {
      interact.play(kind);
    },
    /** Dónde lleva el escudo ('front' | 'back' | 'none'; shieldProp.js): la izquierda en el asa, o el arma larga por fuera. */
    setShieldPose(pose) {
      if (st.shieldPose === pose) return;
      st.shieldPose = pose;
      st.shieldHold = pose === 'front';
      shieldHeld.valid = false;
      setBackOverShield(holster, pose === 'back');
    },
    /** Escudo levantado tal como quedó este fotograma ({ pos, quat, elbow, wrist } en el root) o null. */
    shieldHold() {
      return shieldHeld.valid ? shieldHeld : null;
    },
    /** Grupo de la espalda donde cuelga el escudo (o null sin huesos). */
    shieldMount() {
      return holster?.shield || null;
    },
    /** Maneja un dron (snapshot 'drone', o el propio): el mando en las manos y el arma guardada (tpInteract.js). */
    setDroneControl(on) {
      interact.setDrone(on);
    },
    /** Quita la venda puesta (partida nueva, reaparecer; al morir se quita sola). */
    clearBandage() {
      heal.clearBandage();
    },
    /** Crea ya la venda, el rollo, el estuche y el inyector (avatares de muestra: avatarWarmUp.js). */
    prepareHeal() {
      heal.prepare();
    },
    /** Saca el detonador del C4 y lo pulsa (EXPLOSIVE_DETONATOR; también el propio en tercera persona). */
    triggerDetonator() {
      st.detT = 0;
    },
    /**
     * Gesto de lanzar un explosivo por encima del hombro, o de agacharse a plantarlo (minas).
     * @param {string} [kind] tipo de explosivo (EXPLOSIVES[...].kind)
     */
    triggerThrow(kind = 'frag') {
      if (kind === 'mine' && actions.has(SOLDIER_CLIPS.placeMine)) playOneShot(SOLDIER_CLIPS.placeMine, 1.5);
      else if (actions.has(SOLDIER_CLIPS.throwOverhand)) playOneShot(SOLDIER_CLIPS.throwOverhand, 0.95);
      else playOneShot(SOLDIER_CLIPS.punchRight, 0.5);
    },
    /** Mortero o tatuco emplazado: ¿tiene granada para cargar? (sin ella, manos en reposo). */
    setDeployLoaded(loaded) {
      st.deployLoaded = Boolean(loaded);
    },
    /**
     * Reanimando: pecho del compañero caído en el mundo (el cuerpo se gira hacia él y, si llega, la palma le aprieta) o
     * null (de rodillas sin más). Lo dan network.js y main.js (reviveTarget.syncReviveTarget).
     * @param {THREE.Vector3 | null} worldPos
     */
    /** Abatido y sin remate encima: a gatas (downedPose.js). */
    setDowned(on) {
      st.downedPose = Boolean(on);
      if (on) st.downedGait ??= { phase: 0 };
    },
    setReviveTarget(worldPos) {
      if (!worldPos) {
        st.reviveAt = null;
        return;
      }
      st.reviveAt ??= new THREE.Vector3();
      st.reviveAt.copy(worldPos);
    },
    /**
     * Pecho de este avatar tendido (caído en modo Equipos), donde aprieta quien lo reanima: la superficie sobre el
     * tronco (out, mundo).
     * @param {THREE.Vector3} out
     */
    getReviveChest(out) {
      const spine = bones.get('Spine01') || bones.get('Spine');
      if (spine) spine.updateWorldMatrix(true, false);
      if (spine) spine.getWorldPosition(out);
      else root.getWorldPosition(out);
      out.y += spine ? REVIVE_CHEST_ABOVE : 0.3;
      return out;
    },
    /** M2 emplazada en primera persona: el cuerpo (y lo que lleva) no se dibuja; el arma en su trípode, sí. */
    setMountView(on) {
      on = Boolean(on);
      if (st.mountView === on) return;
      st.mountView = on;
      body.visible = !on && !st.inHull;
    },
    /** Arma en su trípode plantada y visible (M2), o null. */
    getTripodProp() {
      return st.tripodProp;
    },
    /**
     * Ojo del artillero tras el alza de la M2 emplazada, en el mundo (la cámara de primera persona). false si no está.
     * @param {THREE.Vector3} out
     */
    getMountSight(out) {
      const g = this.getTripodProp();
      if (!g?.userData.sightEye) return false;
      g.updateWorldMatrix(true, true);
      g.userData.cradle.localToWorld(out.copy(g.userData.sightEye));
      return true;
    },
    /** Elevación del tubo del mortero emplazado (grados, de la tabla de tiro del punto apuntado); null = por la mirada. */
    setDeployElevation(deg) {
      st.deployElevDeg = Number.isFinite(deg) ? deg : null;
    },
    /**
     * Sale la granada del mortero o del tatuco emplazado: el tubo da el golpe hacia la base. Devuelve la boca y el eje
     * del tubo en el mundo (para el fogonazo y el humo) o false si no está plantado.
     * @param {THREE.Vector3} mouthOut
     * @param {THREE.Vector3} axisOut
     */
    triggerDeployBlast(mouthOut, axisOut) {
      for (const g of deployProps.values()) {
        if (g?.visible && g.userData.barrel) {
          kickDeployProp(g);
          root.updateWorldMatrix(true, false);
          mouthOut.copy(g.position).add(g.userData.mouth);
          root.localToWorld(mouthOut);
          axisOut.copy(g.userData.axis).transformDirection(root.matrixWorld);
          return true;
        }
      }
      return false;
    },
    /**
     * Boca del tubo del arma emplazada en el mundo (origen del disparo del mortero). false si no está plantada.
     * @param {THREE.Vector3} out
     */
    getDeployMuzzleWorldPosition(out) {
      for (const g of deployProps.values()) {
        if (g?.visible) {
          root.updateWorldMatrix(true, false);
          out.copy(g.position).add(g.userData.mouth);
          root.localToWorld(out);
          return true;
        }
      }
      return false;
    },
    /** Cada cuántas llamadas a animate() se recalcula el esqueleto (1 = siempre; ver animLod.js). */
    setAnimationStride(stride) {
      st.animStride = Math.max(1, stride | 0);
    },
    /** Sombra del soldado (lejos se apaga: ver avatarCastsShadow en animLod.js). Solo recorre al cambiar. */
    setCastShadows(on) {
      on = Boolean(on);
      if (st.castShadows === on) return;
      st.castShadows = on;
      root.traverse((o) => {
        if (!o.isMesh) return;
        if (o.userData.castShadowBase === undefined) o.userData.castShadowBase = o.castShadow;
        o.castShadow = on && o.userData.castShadowBase;
      });
    },
    /** Si el soldado proyecta sombra ahora mismo. */
    get castsShadows() {
      return st.castShadows !== false;
    },
    /** Estado de los pies en el terreno (depuración): peso, descenso de cadera y desfase de cada pie. */
    footIK: footSt,
    /** Grafo de animación (depuración y pruebas): nodo actual, estados y máquina de Animouse. */
    animGraph: graph,
    /** visual: la boca donde se ve el fogonazo (avatarPerf.readMuzzleWorldPosition); sin él, el origen del disparo. */
    getMuzzleWorldPosition(fallbackOut, targetOut = muzzleWorldOut, visual = false) {
      // Ametralladora emplazada: la boca del cañón del arma del trípode
      for (const g of deployProps.values()) {
        if (g?.visible && g.userData.muzzleTip) {
          root.updateMatrixWorld(true);
          return ((visual && g.userData.boreTip) || g.userData.muzzleTip).getWorldPosition(targetOut);
        }
      }
      return readMuzzleWorldPosition(root, weapons, st.activeWeapon, tmpWorldVec, targetOut, fallbackOut, visual);
    },
    /** Misma firma que el animador procedural (ver ./animation.js), incluyendo airControl opcional sin asignar memoria. */
    /**
     * Gesto (baile) del jugador: valor de red "id#n" de shared/emotes.js o '' para ninguno. Un valor nuevo lo
     * empieza desde el principio (repetir el mismo gesto cambia n).
     */
    setEmote(value) {
      value = typeof value === 'string' ? value : '';
      if (value === emoteSt.key) return;
      emoteSt.key = value;
      if (emoteSt.action) emoteSt.action.fadeOut(EMOTE_FADE_S);
      emoteSt.action = null;
      emoteSt.def = parseEmoteField(value);
      const action = emoteSt.def ? actions.get(emoteSt.def.clip) : null;
      if (!action) {
        emoteSt.def = null;
        return;
      }
      action.reset();
      action.setLoop(emoteSt.def.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = true;
      action.timeScale = 1;
      // Domina sobre la locomoción del grafo (los pesos del mixer se promedian)
      action.setEffectiveWeight(EMOTE_WEIGHT);
      action.fadeIn(EMOTE_FADE_S).play();
      emoteSt.action = action;
      emoteSt.left = emoteSt.def.loop ? Infinity : emoteSt.def.seconds;
    },
    /**
     * El avatar deja de animarse (oculto: muerto sin cuerpo tendido, en la sala, fuera de la bodega del avión): lo que
     * quedaba del gesto se quita ya, sin fundido. El humo está en el mundo y solo se desvanece al animar (se quedaría
     * quieto en el aire), y el peso del gesto (emoteBlend) guardaría el arma al volver a verse. Al volver, quien lo
     * anima vuelve a dar el gesto con setEmote (el del servidor): `key` se olvida para que empiece de nuevo.
     */
    suspend() {
      smoke?.clear();
      for (const def of EMOTES) actions.get(def.clip)?.stop();
      emoteSt.action = null;
      emoteSt.def = null;
      emoteSt.key = '';
      emoteSt.left = 0;
      st.emoteBlend = 0;
      // El cuerpo acercado al reanimar, en su sitio (stepReviveShift)
      st.reviveShiftX = st.reviveShiftZ = 0;
      cigarProp.visible = false;
      if (cigarProp.userData.ember) cigarProp.userData.ember.visible = false;
    },
    /** Id del gesto que se está viendo (o null). */
    get emoteId() {
      return emoteSt.action ? emoteSt.def.id : null;
    },
    /** Plan de la recarga en curso (táctica, en vacío, cartucho a cartucho...; shared/reloadPlan.js) o null. */
    setReloadPlan(plan) {
      st.reloadPlan = plan || null;
    },
    animate(walkPhase, state, equipped, pitch = 0, moveMode = MOVE_MODE.IDLE, dt = 0.016, isSliding = false, isCrouching = false, isHealing = false, horizSpeed = null, reloadProgress = -1, airControl = null) {
      st.reloadP = reloadProgress;
      st.moveMode = moveMode;
      st.horizSpeed = Number.isFinite(horizSpeed) ? horizSpeed : 0;
      st.reviving = moveMode === MOVE_MODE.REVIVING && state === PLAYER_STATE.GROUND;
      if (st.flashMesh && performance.now() >= st.flashUntil) {
        st.flashMesh.visible = false;
        st.flashMesh = null;
      }
      st.state = state;
      if (airControl) {
        st.hasAirControl = true;
        st.airVy = airControl.vy ?? 0;
        st.airInputFwd = airControl.moveFwd ?? 0;
        st.airInputSide = airControl.moveSide ?? 0;
      } else {
        st.hasAirControl = false;
      }
      parachute.visible = state === PLAYER_STATE.PARACHUTING;
      const healing = Boolean(isHealing && state === PLAYER_STATE.GROUND && !isSliding);
      const inFreefallOrChute = state === PLAYER_STATE.SKYDIVING || state === PLAYER_STATE.PARACHUTING;
      // Reanimando (de rodillas) el botiquín en la mano; curándose, la historia de tpHeal.js
      const reviving = moveMode === MOVE_MODE.REVIVING;
      // Bailando no hay curación ni reanimación en las manos (emoteLayers.js; el gesto no se deja empezar con ellas)
      const healAllowed = emoteAllowsLayer('heal', Boolean(emoteSt.action));
      if (reviveKit !== (healing && reviving && healAllowed)) {
        reviveKit = healing && reviving && healAllowed;
        heal.setRevive(reviveKit);
      }
      heal.step(dt, healing && !reviving && healAllowed, st.choice?.clip === SOLDIER_CLIPS.dead, healDurationMs(heal.item()) / 1000); // (cada objeto la suya)
      if (state !== PLAYER_STATE.GROUND || st.choice?.clip === SOLDIER_CLIPS.dead) interact.cancel();
      interact.step(dt);
      st.interactSpeed = horizSpeed ?? 0;
      // Conduciendo, las manos van en los mandos: el arma, guardada. Bailando (gesto), también: las manos son del clip, y
      // al terminar vuelve cuando los brazos ya salen del baile (emoteBlend), no en la mano aún bailando
      // (y de artillero, en las empuñaduras de la torreta)
      const driving = (st.driveActive || st.gunnerActive) && state === PLAYER_STATE.VEHICLE;
      const emoteHides = Boolean(emoteSt.action) || st.emoteBlend > EMOTE_WEAPON_BACK_AT;
      // Con el mando del dron en las manos (tpInteract.js) el arma también va guardada
      const droneHands = interact.dronePiloting();
      // Nadando, el arma va guardada (a la espalda: no se dibuja en la mano)
      const swimming = state === PLAYER_STATE.SWIMMING || moveMode === MOVE_MODE.SWIM || moveMode === MOVE_MODE.SWIM_FAST || moveMode === MOVE_MODE.SWIM_IDLE || moveMode === MOVE_MODE.SWIMMING;
      weaponMount.visible =
        !reviveKit && !heal.hidesWeapon() && !inFreefallOrChute && !driving && !droneHands && !swimming && !st.hideWeaponInAds && st.lastAlpha > 0.25 && !st.downedPose && !emoteHides;
      updateHolsters();
      // Porro: aparece cuando lo saca del bolsillo y la punta se enciende al prenderlo (tiempos del clip)
      const smoking = Boolean(emoteSt.action && emoteSt.def.prop === 'cigar');
      // Segundos desde que empezó (sigue contando con el clip detenido en su último fotograma)
      const emoteT = smoking ? emoteSt.def.seconds - emoteSt.left : 0;
      cigarProp.visible = smoking && emoteT >= (emoteSt.def.propFrom ?? 0);
      const lit = cigarProp.visible && emoteT >= (emoteSt.def.litFrom ?? 0);
      cigarProp.userData.ember.visible = lit;
      if (smoking || smoke?.puffs) {
        smoke ??= createSmokeFx();
        root.updateMatrixWorld(true);
        if (lit) cigarProp.userData.ember.getWorldPosition(_smokeEmber);
        if (mouthBone) mouthBone.getWorldPosition(_smokeMouth);
        root.getWorldDirection(_smokeFwd);
        _smokeFwd.y = 0;
        _smokeFwd.normalize();
        // Boca: un poco por debajo y por delante del hueso frontal de la cabeza
        _smokeMouth.y -= 0.07;
        _smokeMouth.addScaledVector(_smokeFwd, 0.05);
        // Bocanada en los tramos de exhalar del clip (con la cabeza atrás sale más hacia arriba)
        let exhale = 0;
        for (const [from, to] of (smoking && emoteSt.def.exhales) || []) {
          if (emoteT >= from && emoteT <= to) exhale = Math.min(1, (to - emoteT) / (to - from) + 0.3);
        }
        _smokeDir.copy(_smokeFwd).multiplyScalar(0.75);
        _smokeDir.y = 0.65;
        smoke.update(dt, {
          parent: root.parent,
          lit,
          exhale,
          ember: lit ? _smokeEmber : null,
          mouth: mouthBone ? _smokeMouth : null,
          dir: _smokeDir
        });
      }
      st.pitch = pitch || 0;
      if (state !== PLAYER_STATE.PLANE && state !== PLAYER_STATE.VEHICLE) st.lookYawOffset = 0;

      // Reposo: cuenta el tiempo de pie y quieto (sin disparar, recargar ni girar); tras IDLE_LOOK_AFTER_S mira
      // alrededor una vez y vuelve a esperar
      const standingStill =
        state === PLAYER_STATE.GROUND &&
        !isSliding &&
        !isCrouching &&
        !healing &&
        reloadProgress < 0 &&
        (moveMode === MOVE_MODE.IDLE || moveMode === MOVE_MODE.STAND) &&
        (horizSpeed ?? 0) < 0.15 &&
        Math.abs(st.yawRate) < 0.6;
      st.stillTime = standingStill ? st.stillTime + dt : 0;
      if (st.stillTime >= IDLE_LOOK_AFTER_S + IDLE_LOOK_DURATION_S) st.stillTime = 0;
      st.breathT += dt;
      // Apuntado solo con armas de fuego: con el machete o un explosivo en mano los brazos son del clip
      pickSoldierClip(st.choice, state, moveMode, {
        isSliding,
        isCrouching,
        horizSpeed,
        armed: Boolean(equipped) && equipped !== 'fists' && equipped !== 'throwable' && !heal.busy(),
        idleLook: st.stillTime >= IDLE_LOOK_AFTER_S
      });
      // Artillero de la torreta: de pie en la escotilla (no sentado como los pasajeros)
      if (st.gunnerActive && state === PLAYER_STATE.VEHICLE) st.choice.sit = false;
      graph.apply(st.choice, st.walkDir);

      st.animDt += dt;
      if (++st.animTick >= st.animStride) {
        const stepDt = st.animDt;
        st.animTick = 0;
        st.animDt = 0;
        if (st.detT >= 0) st.detT += stepDt;
        if (emoteSt.action && emoteSt.left !== Infinity) {
          emoteSt.left -= stepDt;
          if (emoteSt.left <= 0) {
            emoteSt.action.fadeOut(EMOTE_FADE_S);
            emoteSt.action = null;
          }
        }
        if (st.oneShot) {
          st.oneShotLeft -= stepDt;
          if (st.oneShotLeft <= 0) {
            st.oneShot.fadeOut(0.12);
            st.oneShot = null;
          }
        }
        // THREE.PropertyMixer solo reescribe un hueso si su valor mezclado cambió: con un clip detenido en su último
        // fotograma (arrodillado, salto, muerte) las capas procedurales del paso anterior se acumularían. Se parte
        // siempre de la pose limpia del mixer.
        if (mixerPoseValid) {
          for (let i = 0; i < mixerPose.length; i++) {
            const entry = mixerPose[i];
            entry[0].quaternion.copy(entry[1]);
            entry[0].position.copy(entry[2]);
          }
        }
        graph.update(stepDt);
        if (inFreefallOrChute) {
          // Partir cada fotograma aéreo de la pose base simétrica (A-pose): impide acumulación de rotaciones y elimina
          // el giro lateral de 45° en la cadera del clip Idle.
          for (let i = 0; i < bindPose.length; i++) {
            const entry = bindPose[i];
            entry[0].quaternion.copy(entry[1]);
            entry[0].position.copy(entry[2]);
          }
        }
        for (let i = 0; i < mixerPose.length; i++) {
          const entry = mixerPose[i];
          entry[1].copy(entry[0].quaternion);
          entry[2].copy(entry[0].position);
        }
        mixerPoseValid = true;
        matrices.pose(applyProceduralPose, stepDt, st.animStride);
      }

      if (st.damageFlash > 0) {
        st.damageFlash -= dt;
        const k = Math.max(0, st.damageFlash / 0.14);
        for (const m of mats) m.emissive.setRGB(0.9 * k, 0.1 * k, 0.08 * k);
      }
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Tripulación de las aeronaves (pilotos y artilleros) con el MISMO soldado jugable: sin armas, nombre ni
// paracaídas, sin mezclador por fotograma (la pose base es el primer fotograma del idle) y con un material
// compartido por rol: una malla con piel = una draw call por tripulante.
// ---------------------------------------------------------------------------------------------------------------
/** Tinte del uniforme por rol (multiplica la textura del camuflado): pilotos con el traje de vuelo más oscuro. */
const CREW_TINTS = Object.freeze({ pilot: 0x8f998c, gunner: 0xffffff });
const _crewMaterials = new Map();

function crewMaterial(role, source) {
  const key = `${role}:${source.uuid}`;
  if (!_crewMaterials.has(key)) {
    const m = source.clone();
    m.color.set(CREW_TINTS[role] ?? 0xffffff);
    _crewMaterials.set(key, m);
  }
  return _crewMaterials.get(key);
}

/**
 * Militar caído (decorado: los que iban en el helicóptero estrellado). El mismo modelo que la tripulación del avión,
 * quieto en el último fotograma de la animación de muerte (tendido en el suelo). Sin colisión ni lógica.
 * @param {number} [variant] 0 o 1: cambia un poco el tono del uniforme
 * @returns {THREE.Group | null} null si el modelo del soldado aún no cargó
 */
export function createFallenSoldier(variant = 0) {
  const tpl = _template;
  if (!tpl) return null;
  const root = new THREE.Group();
  root.name = 'fallen_soldier';
  const body = cloneSkinned(tpl.scene);
  body.scale.setScalar(tpl.scale);
  body.position.y = tpl.offsetY;
  root.add(body);
  const role = variant % 2 ? 'pilot' : 'gunner';
  body.traverse((o) => {
    if (o.isMesh) {
      o.material = crewMaterial(role, o.material);
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false; // la caja de la malla con piel no sigue la pose
    }
  });
  const dead = tpl.clips.get(SOLDIER_CLIPS.dead);
  if (dead) {
    const mixer = new THREE.AnimationMixer(body);
    const action = mixer.clipAction(dead);
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    mixer.update(dead.duration);
    // Liberar el mezclador devuelve el esqueleto a su pose original: se guarda la pose final y se vuelve a poner
    const pose = [];
    body.traverse((o) => {
      if (o.isBone || o === body) pose.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
    });
    mixer.stopAllAction();
    mixer.uncacheRoot(body);
    for (const [o, p, q, sc] of pose) {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(sc);
    }
  }
  root.updateWorldMatrix(true, true);
  return root;
}

/**
 * @param {'pilot'|'gunner'} role
 * @returns {null | { root: THREE.Group, role: string, poseSeated: (seat: object) => void, poseGunner: (g: object) => void }}
 */
export function createCrewSoldier(role = 'gunner') {
  const tpl = _template;
  if (!tpl) return null;
  const root = new THREE.Group();
  root.name = `crew_${role}`;
  const body = cloneSkinned(tpl.scene);
  body.scale.setScalar(tpl.scale);
  body.position.y = tpl.offsetY;
  root.add(body);
  const bones = new Map();
  body.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
    if (o.isMesh) {
      o.material = crewMaterial(role, o.material);
      o.frustumCulled = false; // la caja de la malla con piel no sigue la pose
    }
  });

  // Pose base: primer fotograma del idle (brazos relajados), muestreada una vez
  const idle = tpl.clips.get(SOLDIER_CLIPS.idle);
  if (idle) {
    const mixer = new THREE.AnimationMixer(body);
    const action = mixer.clipAction(idle);
    action.play();
    mixer.update(0);
    action.stop();
    mixer.uncacheRoot(body);
  }
  const base = [];
  for (const b of bones.values()) base.push([b, b.quaternion.clone(), b.position.clone()]);
  const baseY = body.position.y;
  const rig = { frame: root, body, bones };

  function reset() {
    for (const [b, q, p] of base) {
      b.quaternion.copy(q);
      b.position.copy(p);
    }
    body.position.set(0, baseY, 0);
    root.updateWorldMatrix(true, true);
  }

  return {
    root,
    role,
    /** @param {{ seatTopY: number, backZ: number, hands?: (THREE.Vector3|null)[] }} seat */
    poseSeated(seat) {
      reset();
      applySeatedPose(rig, 1, seat);
    },
    /** @param {{ gripL: THREE.Vector3, gripR: THREE.Vector3, twist: number, recoil: number }} g */
    poseGunner(g) {
      reset();
      applyGunnerPose(rig, g);
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Brazos de primera persona sacados del PROPIO soldado: mismos guantes y mangas de camuflado que ven los demás.
// De la malla con piel se conservan solo los triángulos que mueven los huesos de brazo, antebrazo y mano (el resto
// del cuerpo no se dibuja) y las manos se colocan sobre el arma con IK cada fotograma.
// ---------------------------------------------------------------------------------------------------------------
const _fpFistRel = new THREE.Quaternion();
const _fpHandQ = new THREE.Quaternion();
const _fpHandScale = new THREE.Vector3();
const _fpHandOff = new THREE.Vector3();
const FP_ARM_BONES = new Set(
  ['LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand'].concat(
    ...['Left', 'Right'].map((side) => Object.values(FINGER_BONE_SUFFIXES).map((suffix) => `${side}${suffix}`))
  )
);
const _armsGeoCache = new Map();

/**
 * Mangas de primera persona: cada vértice de brazo y antebrazo se acerca al eje de su hueso (FP_SLEEVE_SLIM) en
 * proporción al peso de esos huesos; el guante y los dedos no cambian (los agarres y la palma medida siguen igual).
 * Los brazos de primera persona son algo más grandes que los reales (FP_ARMS_SCALE) para alcanzar el arma: sin esto
 * las mangas del cuerpo de tercera persona tapaban media pantalla.
 */
const FP_SLEEVE_SLIM = 0.58;
const SLEEVE_SEGMENTS = Object.freeze({
  LeftArm: 'LeftForeArm',
  LeftForeArm: 'LeftHand',
  RightArm: 'RightForeArm',
  RightForeArm: 'RightHand'
});
function slimSleevePositions(mesh, posAttr, si, sw, boneNames, isArm) {
  const pos = posAttr.clone();
  const skel = mesh.skeleton;
  const bindInv = mesh.bindMatrixInverse;
  // Origen de cada hueso en el espacio de la geometría (pose de enlace)
  const origin = (name) => {
    const i = boneNames.indexOf(name);
    if (i < 0) return null;
    return new THREE.Vector3().setFromMatrixPosition(skel.boneInverses[i].clone().invert()).applyMatrix4(bindInv);
  };
  const segs = new Map();
  for (const [from, to] of Object.entries(SLEEVE_SEGMENTS)) {
    const a = origin(from);
    const b = origin(to);
    if (a && b && a.distanceToSquared(b) > 1e-8) segs.set(boneNames.indexOf(from), [a, b]);
  }
  // Mano -> segmento de su antebrazo (para el puño de la manga)
  const handForearm = new Map();
  for (const side of ['Left', 'Right']) {
    const s = segs.get(boneNames.indexOf(`${side}ForeArm`));
    if (s) handForearm.set(boneNames.indexOf(`${side}Hand`), s);
  }
  const p = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const seg = new THREE.Line3();
  for (let v = 0; v < pos.count; v++) {
    if (!isArm[v]) continue;
    // Peso de los huesos de manga y el segmento del de más peso
    let wSleeve = 0;
    let best = -1;
    let bestW = 0;
    for (let c = 0; c < 4; c++) {
      const w = sw.getComponent(v, c);
      const bi = si.getComponent(v, c);
      if (!segs.has(bi)) continue;
      wSleeve += w;
      if (w > bestW) {
        bestW = w;
        best = bi;
      }
    }
    p.fromBufferAttribute(pos, v);
    if (best < 0 || wSleeve < 0.5) {
      // Puño de la manga pesado a la mano: detrás de la muñeca (sobre el eje del antebrazo) también se adelgaza
      const fore = handForearm.get(dominantBone(si, sw, v));
      if (!fore) continue;
      seg.set(fore[0], fore[1]);
      if (seg.closestPointToPointParameter(p, false) > 0.98) continue;
      seg.closestPointToPoint(p, true, axis);
      p.sub(axis).multiplyScalar(FP_SLEEVE_SLIM).add(axis);
      pos.setXYZ(v, p.x, p.y, p.z);
      continue;
    }
    const [a, b] = segs.get(best);
    seg.set(a, b);
    seg.closestPointToPoint(p, true, axis);
    const k = 1 - (1 - FP_SLEEVE_SLIM) * Math.min(1, wSleeve);
    p.sub(axis).multiplyScalar(k).add(axis);
    pos.setXYZ(v, p.x, p.y, p.z);
  }
  return pos;
}

function dominantBone(si, sw, v) {
  let best = -1;
  let bestW = -1;
  for (let c = 0; c < 4; c++) {
    const w = sw.getComponent(v, c);
    if (w > bestW) {
      bestW = w;
      best = si.getComponent(v, c);
    }
  }
  return best;
}

function armsOnlyGeometry(mesh) {
  const key = mesh.geometry.uuid;
  if (_armsGeoCache.has(key)) return _armsGeoCache.get(key);
  const g = mesh.geometry;
  const si = g.attributes.skinIndex;
  const sw = g.attributes.skinWeight;
  const boneNames = mesh.skeleton.bones.map((b) => b.name);
  const isArm = new Uint8Array(si.count);
  for (let v = 0; v < si.count; v++) {
    let best = 0;
    let bestW = -1;
    for (let c = 0; c < 4; c++) {
      const w = sw.getComponent(v, c);
      if (w > bestW) {
        bestW = w;
        best = si.getComponent(v, c);
      }
    }
    isArm[v] = FP_ARM_BONES.has(boneNames[best]) ? 1 : 0;
  }
  const src = g.index ? g.index.array : null;
  const triCount = src ? src.length / 3 : si.count / 3;
  const out = [];
  for (let t = 0; t < triCount; t++) {
    const a = src ? src[t * 3] : t * 3;
    const b = src ? src[t * 3 + 1] : t * 3 + 1;
    const c = src ? src[t * 3 + 2] : t * 3 + 2;
    if (isArm[a] && isArm[b] && isArm[c]) out.push(a, b, c);
  }
  const armsGeo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) armsGeo.setAttribute(name, attr);
  // Mangas adelgazadas (copia propia de las posiciones: el cuerpo de tercera persona no cambia)
  armsGeo.setAttribute('position', slimSleevePositions(mesh, g.attributes.position, si, sw, boneNames, isArm));
  armsGeo.setIndex(out);
  armsGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  _armsGeoCache.set(key, armsGeo);
  return armsGeo;
}

/**
 * Brazos del soldado para la escena de primera persona. Devuelve null si el modelo no cargó.
 * El grupo `root` se cuelga de la cámara del viewmodel: el cuello queda justo detrás y debajo de la cámara.
 */
const FP_ARMS_SCALE = 1.12;
const FP_NECK_Y = -0.26;
const FP_NECK_Z = -0.06;

export function createFirstPersonArms(opts = {}) {
  const tpl = _template;
  if (!tpl) return null;
  const body = cloneSkinned(tpl.scene);
  body.scale.setScalar(tpl.scale);
  body.position.y = tpl.offsetY;
  const bones = new Map();
  const mats = [];
  body.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
    if (o.isSkinnedMesh) {
      o.geometry = armsOnlyGeometry(o);
      o.material = o.material.clone();
      o.frustumCulled = false;
      o.castShadow = false;
      mats.push(o.material);
    } else if (o.isMesh) {
      o.visible = false;
    }
  });
  const root = new THREE.Group();
  root.name = 'fpArms';
  root.add(body);
  root.rotation.y = Math.PI; // el soldado mira a +Z; la cámara mira a -Z
  // Brazos de primera persona más largos que los reales (truco habitual de los FPS): el arma se ve a ~0.5-0.9 m
  // de la cámara y un brazo real no llega; solo se ven en la escena de primera persona
  root.scale.setScalar(opts.scale ?? FP_ARMS_SCALE);
  root.updateMatrixWorld(true);
  const neck = bones.get('neck');
  const neckWorld = neck ? neck.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 1.5, 0);
  // El cuello va justo debajo de la cámara y un poco por delante: los hombros quedan fuera del encuadre
  root.position.set(0, (opts.neckY ?? FP_NECK_Y) - neckWorld.y, (opts.neckZ ?? FP_NECK_Z) - neckWorld.z);
  // Pose base de brazos (guardia de apuntado) que se restaura antes de cada IK para que no se acumule
  const base = [];
  for (const [name, q] of tpl.aimPose) {
    const b = bones.get(name);
    if (b) base.push([b, q.clone()]);
  }
  const fingersR = createHandRig(bones, 'Right');
  const fingersL = createHandRig(bones, 'Left');
  // Las mismas manos de cinco dedos que en tercera persona (la malla con piel se dibuja en la escena del arma)
  const gloves = attachFingerHands(bones, body);
  if (gloves) {
    if (gloves.shared) markSharedCocoraResource(gloves.mesh.geometry);
    if (fingersR) fingersR.five = gloves.Right;
    if (fingersL) fingersL.five = gloves.Left;
  }
  return {
    root,
    bones,
    leftHand: bones.get('LeftHand'),
    rightHand: bones.get('RightHand'),
    /** Centro de la palma de cada mano y del puño cerrado (espacio local del hueso) y orientación de cada mano respecto al arma. */
    /** Manos de cinco dedos (handModel.js), null si el cuerpo no tiene dedos. */
    gloves,
    palmR: tpl.mountPos, palmL: tpl.palmL, fistR: tpl.fistR, rightHandRel: tpl.rightHandRel, leftHandRel: tpl.leftHandRel,
    /** Ejes de una mano en su espacio local: hacia las puntas de los dedos (en reposo) y normal de la palma. */
    handAxes(side) {
      const f1 = bones.get(side + 'HandFingers1');
      const along = new THREE.Vector3(0, 1, 0);
      const palm = new THREE.Vector3(0, 0, 1);
      if (f1) { along.applyQuaternion(f1.quaternion); palm.applyQuaternion(f1.quaternion); }
      return { along, palm };
    },
    /**
     * Cierra los dedos (agarres de handGrip.js) sobre el arma.
     * @param {keyof GRIP_POSES} right
     * @param {keyof GRIP_POSES} left
     */
    setGrip(right, left) {
      applyHandGrip(fingersR, GRIP_POSES[right] || GRIP_POSES.relaxed, 0);
      applyHandGrip(fingersL, GRIP_POSES[left] || GRIP_POSES.relaxed, 0);
    },
    resetPose() {
      for (const [b, q] of base) b.quaternion.copy(q);
    },
    /**
     * Orienta las manos como en la pose de apuntado respecto al arma (palmas en empuñadura y guardamanos).
     * @param {THREE.Quaternion} weaponWorldQuat
     * @param {boolean} [leftToo]
     */
    alignHands(weaponWorldQuat, leftToo = true, melee = false) {
      const rightRel = melee && tpl.fistR ? _fpFistRel.copy(tpl.fistR.quat).invert() : tpl.rightHandRel;
      for (const [hand, rel] of [[bones.get('RightHand'), rightRel], [leftToo ? bones.get('LeftHand') : null, tpl.leftHandRel]]) {
        if (!hand || !rel || !hand.parent) continue;
        hand.parent.getWorldQuaternion(_qa).invert();
        _qb.copy(weaponWorldQuat).multiply(rel);
        hand.quaternion.copy(_qa.multiply(_qb));
      }
    },
    /**
     * Dónde va la muñeca derecha para que el arma quede en el puño como en tercera persona: la empuñadura de pistola
     * (userData.gripPos) o el mango del arma blanca dentro del hueco del puño (measureFistGrip). null si el cuerpo no
     * tiene dedos (se usa el agarre de antes).
     * @param {THREE.Object3D} weapon malla del arma de primera persona
     * @param {boolean} melee cuchillo o machete
     * @param {THREE.Vector3} out
     */
    rightWristTarget(weapon, melee, out) {
      const fist = tpl.fistR;
      const hand = bones.get('RightHand');
      if (!fist || !hand) return null;
      weapon.getWorldQuaternion(_fpHandQ).multiply(melee ? _fpFistRel.copy(fist.quat).invert() : tpl.rightHandRel);
      const gp = melee ? null : weapon.userData.gripPos;
      out.set(gp?.x || 0, gp?.y || 0, gp?.z || 0);
      weapon.localToWorld(out);
      hand.getWorldScale(_fpHandScale);
      return out.sub(_fpHandOff.copy(fist.pos).multiplyScalar(_fpHandScale.x).applyQuaternion(_fpHandQ));
    },
    /** Si el cuerpo tiene dedos (puño medido en las dos manos). */
    hasFists: Boolean(tpl.fistR && tpl.fistL),
    /**
     * Pose de una mano cerrada sobre una pieza del arma: el hueco del puño en `centerLocal` (espacio del arma) y el
     * puño orientado como `frameInWeapon` (+Z hacia el pulgar, +Y hacia las puntas de los dedos, en ejes del arma).
     * Devuelve dónde va la muñeca (outPos) y su orientación en el mundo (outQuat); null sin dedos.
     * @param {'Right' | 'Left'} side
     * @param {THREE.Object3D} weapon
     * @param {THREE.Quaternion} frameInWeapon
     * @param {THREE.Vector3} centerLocal
     * @param {THREE.Vector3} outPos
     * @param {THREE.Quaternion} outQuat
     */
    handOnWeapon(side, weapon, frameInWeapon, centerLocal, outPos, outQuat) {
      const fist = side === 'Right' ? tpl.fistR : tpl.fistL;
      const hand = bones.get(`${side}Hand`);
      if (!fist || !hand) return null;
      weapon.getWorldQuaternion(outQuat).multiply(frameInWeapon).multiply(_fpFistRel.copy(fist.quat).invert());
      weapon.localToWorld(outPos.copy(centerLocal));
      hand.getWorldScale(_fpHandScale);
      return outPos.sub(_fpHandOff.copy(fist.pos).multiplyScalar(_fpHandScale.x).applyQuaternion(outQuat));
    },
    /** Orienta la mano en el mundo (después del IK del brazo). Acepta el lado ('Left' / 'Right') o el hueso. */
    setHandWorldQuat(side, worldQuat) {
      const hand = typeof side === 'string' ? bones.get(`${side}Hand`) : side;
      if (!hand?.parent) return;
      hand.parent.getWorldQuaternion(_qa).invert();
      hand.quaternion.copy(_qa.multiply(worldQuat));
    },
    setTint(hex) {
      const tint = new THREE.Color(0xffffff).lerp(new THREE.Color(hex), 0.22);
      for (const m of mats) m.color.copy(tint);
    }
  };
}
