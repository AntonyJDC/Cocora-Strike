// client/js/player/hitReaction.js
// Reacción del avatar al recibir un impacto (S2C.PLAYER_DAMAGED): los clips Hit_Chest / Hit_Head de la Universal
// Animation Library de Quaternius (CC0; soldier_ual.anim.glb) reproducidos solo en el torso y como suma sobre la pose
// del momento (THREE.AdditiveAnimationBlendMode): el sacudón se ve igual corriendo, agachado o apuntando, las piernas
// siguen con la locomoción y los brazos con la guardia del arma.
// Solo depende de three: lo usan soldierAvatar.js y los tests.

import * as THREE from 'three';
import { SOLDIER_CLIPS } from './soldierClips.js';

/** Huesos del torso que mueve la reacción (cadera, piernas y brazos quedan como están). */
export const HIT_TORSO_BONES = Object.freeze(['Spine02', 'Spine01', 'Spine', 'neck', 'Head']);

/** Clip de reacción según dónde entró el impacto. */
export function hitReactionClipName(isHeadshot) {
  return isHeadshot ? SOLDIER_CLIPS.hitHead : SOLDIER_CLIPS.hitChest;
}

/**
 * Copia del clip con solo las rotaciones del torso, convertida en suma respecto a su primer fotograma (empieza y
 * acaba sin mover nada: la reacción parte de la pose del momento).
 * @param {THREE.AnimationClip} clip
 */
export function torsoAdditiveClip(clip) {
  const tracks = clip.tracks
    .filter((t) => t.name.endsWith('.quaternion') && HIT_TORSO_BONES.includes(t.name.slice(0, t.name.lastIndexOf('.'))))
    .map((t) => t.clone());
  const out = new THREE.AnimationClip(`${clip.name}_torso_add`, clip.duration, tracks);
  return THREE.AnimationUtils.makeClipAdditive(out, 0);
}
