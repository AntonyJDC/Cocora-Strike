// Clips de la Universal Animation Library (Quaternius, CC0) en el soldado: nadar avanzando y reacción al recibir un
// impacto (tools/build_ual_anims.mjs -> soldier_ual.anim.glb; soldierClips.js, soldierAnimGraph.js, hitReaction.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { pickSoldierClip, SOLDIER_CLIPS, SOLDIER_NODES, SWIM_FWD_CLIP_SPEED } from '../client/js/player/soldierClips.js';
import { createSoldierAnimGraph } from '../client/js/player/soldierAnimGraph.js';
import { torsoAdditiveClip, hitReactionClipName, HIT_TORSO_BONES } from '../client/js/player/hitReaction.js';
import { PLAYER_STATE, MOVE_MODE, SWIM_CONFIG } from '../shared/config.js';

const pick = (state, mode, opts) => ({ ...pickSoldierClip({}, state, mode, opts) });

test('nadar: avanzando usa la brazada, quieto o despacio flota de pie', () => {
  const fwd = pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM, { horizSpeed: SWIM_CONFIG.swimSpeed });
  assert.equal(fwd.clip, SOLDIER_CLIPS.swimFwd);
  assert.equal(fwd.node, SOLDIER_NODES.swimFwd);
  assert.equal(SWIM_FWD_CLIP_SPEED, SWIM_CONFIG.swimSpeed);
  assert.ok(Math.abs(fwd.rate - 1) < 1e-9, 'a velocidad normal, brazada a ritmo 1');
  const fast = pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM_FAST, { horizSpeed: SWIM_CONFIG.swimSprintSpeed });
  assert.ok(Math.abs(fast.rate - SWIM_CONFIG.swimSprintSpeed / SWIM_CONFIG.swimSpeed) < 1e-9, 'más rápido, brazada más rápida');
  assert.equal(pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM, { horizSpeed: 0.3 }).clip, SOLDIER_CLIPS.swim);
  assert.equal(pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM_IDLE, { horizSpeed: 2 }).clip, SOLDIER_CLIPS.swim);
  assert.equal(pick(PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM).clip, SOLDIER_CLIPS.swim, 'sin velocidad conocida: de pie');
});

function rig(withUal) {
  const root = new THREE.Object3D();
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  root.add(hips);
  const names = [SOLDIER_CLIPS.idle, SOLDIER_CLIPS.walk, SOLDIER_CLIPS.run, SOLDIER_CLIPS.crouch, SOLDIER_CLIPS.jump, SOLDIER_CLIPS.swim, SOLDIER_CLIPS.dead, SOLDIER_CLIPS.slide];
  if (withUal) names.push(SOLDIER_CLIPS.swimFwd);
  const clips = new Map(names.map((n, i) => [n, new THREE.AnimationClip(n, 1, [new THREE.NumberKeyframeTrack('Hips.position[x]', [0, 1], [i, i + 1])])]));
  const mixer = new THREE.AnimationMixer(root);
  return { mixer, clips, graph: createSoldierAnimGraph(mixer, clips) };
}

test('grafo: la brazada es su propio estado y, sin el archivo de la librería, nada de pie', () => {
  const c = pickSoldierClip({}, PLAYER_STATE.SWIMMING, MOVE_MODE.SWIM, { horizSpeed: 3 });
  const a = rig(true);
  a.graph.apply(c);
  a.graph.update(0.5);
  assert.equal(a.graph.node, SOLDIER_NODES.swimFwd);
  assert.ok(a.mixer.existingAction(a.clips.get(SOLDIER_CLIPS.swimFwd)).weight > 0.99);
  const b = rig(false);
  b.graph.apply(c);
  b.graph.update(0.5);
  assert.equal(b.graph.node, SOLDIER_NODES.swim);
});

test('impacto: en la cabeza o en el cuerpo, cada uno con su clip', () => {
  assert.equal(hitReactionClipName(true), SOLDIER_CLIPS.hitHead);
  assert.equal(hitReactionClipName(false), SOLDIER_CLIPS.hitChest);
});

test('impacto: solo el torso y como suma sobre la pose (primer fotograma = sin cambio)', () => {
  const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0, 0));
  const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.4, 0.2, 0));
  const clip = new THREE.AnimationClip('ual_hit_chest', 0.4, [
    new THREE.QuaternionKeyframeTrack('Spine01.quaternion', [0, 0.4], [...q0.toArray(), ...q1.toArray()]),
    new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', [0, 0.4], [...q0.toArray(), ...q1.toArray()]),
    new THREE.QuaternionKeyframeTrack('RightArm.quaternion', [0, 0.4], [...q0.toArray(), ...q1.toArray()]),
    new THREE.VectorKeyframeTrack('Hips.position', [0, 0.4], [0, 1, 0, 0, 0.9, 0])
  ]);
  const add = torsoAdditiveClip(clip);
  assert.deepEqual(add.tracks.map((t) => t.name), ['Spine01.quaternion']);
  assert.ok(HIT_TORSO_BONES.includes('Spine01') && !HIT_TORSO_BONES.includes('LeftUpLeg') && !HIT_TORSO_BONES.includes('RightArm'));
  const v = add.tracks[0].values;
  const first = new THREE.Quaternion().fromArray(v, 0);
  assert.ok(first.angleTo(new THREE.Quaternion()) < 1e-6, 'empieza sin mover el torso');
  const last = new THREE.Quaternion().fromArray(v, 4);
  const expected = q0.clone().invert().multiply(q1);
  assert.ok(last.angleTo(expected) < 1e-3, 'luego, el giro desde el primer fotograma (Float32)');
  assert.equal(clip.tracks.length, 4, 'no toca el clip original');
});
