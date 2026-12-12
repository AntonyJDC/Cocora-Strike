// client/js/player/soldierAnimGraph.js
// Grafo de animación del soldado con Animouse (máquina de estados + blend trees sobre THREE.AnimationMixer).
//   loco   : LinearBlendTree correr atrás (-5.6) <- caminar atrás (-1.6) <- idle (0) -> caminar (1.6) -> correr (5.6),
//            mezclado por la velocidad real (negativa al retroceder: los clips de reversa son los mismos invertidos).
//            Caminar y correr van en el mismo SyncGroup: los pies quedan en fase durante toda la mezcla.
//   crouch : LinearBlendTree agachado atrás (-1.4) <- pose agachada quieta (0) -> andar agachado (1.4).
//   jump, swim, slide, dead: ClipState (jump/slide/dead de una sola pasada, quedan en el último fotograma).
// Los cambios de nodo son transiciones por evento con fundido; golpes y patadas siguen siendo acciones sueltas del
// mismo mixer (no pertenecen al grafo) que se superponen con más peso mientras duran.

import * as THREE from 'three';
import { AnimationMachine, ClipState, LinearBlendTree } from 'animouse';
import {
  SOLDIER_CLIPS,
  SOLDIER_NODES,
  LOCO_ANCHORS,
  CROUCH_ANCHORS,
  CROUCH_HOLD_CLIP,
  CROUCH_HOLD_AT_S,
  PRONE_HOLD_CLIP,
  PRONE_ANCHORS,
  IDLE_CALM_CLIP
} from './soldierClips.js';

export const GRAPH_FADE_S = 0.18;

const _poseClips = new WeakMap();

/** Clip de 1 s que mantiene la pose de `clip` en el segundo `atSeconds` (se cachea por clip de origen). */
export function createPoseClip(clip, atSeconds, name) {
  let byName = _poseClips.get(clip);
  if (!byName) _poseClips.set(clip, (byName = new Map()));
  const key = `${name}@${atSeconds}`;
  if (byName.has(key)) return byName.get(key);
  const t = Math.min(Math.max(0, atSeconds), clip.duration);
  const tracks = clip.tracks.map((track) => {
    const v = Array.from(track.createInterpolant().evaluate(t));
    return new track.constructor(track.name, [0, 1], [...v, ...v]);
  });
  const pose = new THREE.AnimationClip(name, 1, tracks);
  byName.set(key, pose);
  return pose;
}

const _reversedClips = new WeakMap();

/**
 * El mismo clip reproducido al revés (para retroceder): Animouse no admite timeScale negativo, así que el sentido
 * va en las claves. Cada pista invierte el orden de sus fotogramas y sus tiempos (t' = duración - t).
 */
export function createReversedClip(clip, name = `${clip.name}_reverse`) {
  const cached = _reversedClips.get(clip);
  if (cached) return cached;
  const d = clip.duration;
  const tracks = clip.tracks.map((track) => {
    const n = track.times.length;
    const stride = track.values.length / n;
    const times = new Float32Array(n);
    const values = new track.values.constructor(track.values.length);
    for (let i = 0; i < n; i++) {
      const src = n - 1 - i;
      times[i] = d - track.times[src];
      for (let c = 0; c < stride; c++) values[i * stride + c] = track.values[src * stride + c];
    }
    return new track.constructor(track.name, times, values);
  });
  const rev = new THREE.AnimationClip(name, d, tracks);
  _reversedClips.set(clip, rev);
  return rev;
}

/**
 * @param {THREE.AnimationMixer} mixer
 * @param {Map<string, THREE.AnimationClip>} clips clips del soldado por nombre
 */
export function createSoldierAnimGraph(mixer, clips) {
  const action = (name, loop, clip = clips.get(name)) => {
    if (!clip) throw new Error(`[soldierAnimGraph] falta el clip ${name}`);
    const a = mixer.clipAction(clip);
    a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    a.clampWhenFinished = !loop;
    return a;
  };
  const reversed = (name) => {
    const clip = clips.get(name);
    if (!clip) throw new Error(`[soldierAnimGraph] falta el clip ${name}`);
    return action(`${name}_reverse`, true, createReversedClip(clip));
  };
  const crouchClip = clips.get(SOLDIER_CLIPS.crouch);
  const crouchHold = action(CROUCH_HOLD_CLIP, true, crouchClip && createPoseClip(crouchClip, CROUCH_HOLD_AT_S, CROUCH_HOLD_CLIP));

  // Reposo tranquilo: el primer instante de Idle (es también su último: el giro completo enlaza sin salto)
  const idleClip = clips.get(SOLDIER_CLIPS.idle);
  const idleCalm = action(IDLE_CALM_CLIP, true, idleClip && createPoseClip(idleClip, 0, IDLE_CALM_CLIP));
  const idleLookAction = action(SOLDIER_CLIPS.idle, false);

  const states = {
    [SOLDIER_NODES.loco]: new LinearBlendTree([
      { action: reversed(SOLDIER_CLIPS.run), value: -LOCO_ANCHORS.run },
      { action: reversed(SOLDIER_CLIPS.walk), value: -LOCO_ANCHORS.walk },
      { action: idleCalm, value: LOCO_ANCHORS.idle, isSynchronized: false },
      { action: action(SOLDIER_CLIPS.walk, true), value: LOCO_ANCHORS.walk },
      { action: action(SOLDIER_CLIPS.run, true), value: LOCO_ANCHORS.run }
    ]),
    [SOLDIER_NODES.crouch]: new LinearBlendTree([
      { action: reversed(SOLDIER_CLIPS.crouch), value: -CROUCH_ANCHORS.walk },
      { action: crouchHold, value: CROUCH_ANCHORS.hold, isSynchronized: false },
      { action: action(SOLDIER_CLIPS.crouch, true), value: CROUCH_ANCHORS.walk }
    ]),
    [SOLDIER_NODES.jump]: new ClipState(action(SOLDIER_CLIPS.jump, false)),
    [SOLDIER_NODES.swim]: new ClipState(action(SOLDIER_CLIPS.swim, true)),
    [SOLDIER_NODES.slide]: new ClipState(action(SOLDIER_CLIPS.slide, false)),
    [SOLDIER_NODES.dead]: new ClipState(action(SOLDIER_CLIPS.dead, false)),
    [SOLDIER_NODES.idleLook]: new ClipState(idleLookAction)
  };
  // Brazada (Universal Animation Library, opcional: sin ella se nada de pie con Swim_Idle)
  if (clips.has(SOLDIER_CLIPS.swimFwd)) states[SOLDIER_NODES.swimFwd] = new ClipState(action(SOLDIER_CLIPS.swimFwd, true));
  // Arrodillarse junto al arma emplazada (clip opcional: si no cargó, el agachado quieto hace de reposo)
  if (clips.has(SOLDIER_CLIPS.kneelDown)) states[SOLDIER_NODES.kneel] = new ClipState(action(SOLDIER_CLIPS.kneelDown, false));
  // Cuerpo a tierra (clips opcionales: si no cargaron, hace de reposo el agachado)
  if (clips.has(SOLDIER_CLIPS.proneIdle) && clips.has(SOLDIER_CLIPS.proneCrawl)) {
    const proneHold = action(PRONE_HOLD_CLIP, true, createPoseClip(clips.get(SOLDIER_CLIPS.proneIdle), 0, PRONE_HOLD_CLIP));
    states[SOLDIER_NODES.prone] = new LinearBlendTree([
      { action: reversed(SOLDIER_CLIPS.proneCrawl), value: -PRONE_ANCHORS.crawl },
      { action: proneHold, value: PRONE_ANCHORS.hold, isSynchronized: false },
      { action: action(SOLDIER_CLIPS.proneCrawl, true), value: PRONE_ANCHORS.crawl }
    ]);
  }
  for (const [name, state] of Object.entries(states)) state.name = name;
  const loco = states[SOLDIER_NODES.loco];
  const crouch = states[SOLDIER_NODES.crouch];
  const prone = states[SOLDIER_NODES.prone] || null;
  loco.setBlend(0);
  crouch.setBlend(0);
  prone?.setBlend(0);

  const machine = new AnimationMachine(loco, mixer);
  // Tirarse al suelo dura lo que la transición de la simulación (proneTransitionSec): fundido más largo
  for (const [name, state] of Object.entries(states)) {
    machine.addEventTransition(name, { to: state, duration: name === SOLDIER_NODES.prone ? 0.4 : GRAPH_FADE_S });
  }

  return {
    machine,
    states,
    /**
     * Aplica la elección de pickSoldierClip: { node, blend, rate }. dir = -1 al retroceder: la mezcla pasa a las
     * anclas negativas (clips invertidos) con el mismo ritmo.
     */
    apply(choice, dir = 1) {
      const state =
        states[choice.node] ??
        (choice.node === SOLDIER_NODES.swimFwd ? states[SOLDIER_NODES.swim] : choice.node === SOLDIER_NODES.kneel || choice.node === SOLDIER_NODES.prone ? crouch : loco);
      if (state === loco || state === crouch || state === prone) {
        const blend = (Number.isFinite(choice.blend) ? choice.blend : 0) * (dir < 0 ? -1 : 1);
        if (state.blendValue !== blend) state.setBlend(blend);
      }
      const rate = Number.isFinite(choice.rate) && choice.rate >= 0 ? choice.rate : 1;
      if (state.timeScale !== rate) state.timeScale = rate;
      if (machine.currentState !== state) {
        if (state === states[SOLDIER_NODES.idleLook]) idleLookAction.reset(); // cada vez desde el principio
        machine.handleEvent(state.name);
      }
    },
    /** Avanza el grafo y el mixer (sustituye a mixer.update). */
    update(dt) {
      machine.update(Number.isFinite(dt) && dt > 0 ? dt : 0);
    },
    get node() {
      return machine.currentState.name;
    }
  };
}
