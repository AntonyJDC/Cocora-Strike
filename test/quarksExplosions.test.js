// Explosiones de three.quarks: paradas mientras no hay ninguna partícula (casi toda la partida), sin dejar de funcionar
import './helpers/fpRigHarness.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const THREE = await import('three');
const { createQuarksExplosions } = await import('../client/js/world/quarksExplosions.js');

const steps = (q, sec) => {
  for (let t = 0; t < sec; t += 1 / 60) q.update(1 / 60);
};
const alive = (q) => q.batch.children.length && [...q.batch.systemToBatchIndex.keys()].reduce((n, s) => n + s.particleNum, 0);

test('en reposo no se actualiza ni se dibuja nada; una explosión lo despierta y al acabar se vuelve a parar', () => {
  const scene = new THREE.Scene();
  const q = createQuarksExplosions(scene, {});
  assert.deepEqual(scene.children.map((o) => o.name), ['quarksExplosions'], 'los emisores no cuelgan de la escena del juego');
  assert.equal(q.batch.visible, true, 'arranca visible para el precalentado');
  steps(q, 1);
  assert.equal(q.awake, false);
  assert.equal(q.batch.visible, false);
  q.burst({ kind: 'frag', r: 7, x: 3, y: 1, z: -2 });
  assert.equal(q.batch.visible, true);
  steps(q, 0.3);
  assert.ok(alive(q) > 20, `partículas vivas: ${alive(q)}`);
  const pos = [...q.batch.systemToBatchIndex.keys()].find((s) => s.particleNum > 0).emitter.matrixWorld.elements;
  assert.equal(pos[12], 3, 'el emisor está donde estalló');
  steps(q, 6);
  assert.equal(alive(q), 0);
  assert.equal(q.awake, false);
});

test('un área de fuego o la estela de un cohete no se paran mientras duran', () => {
  const q = createQuarksExplosions(new THREE.Scene(), {});
  steps(q, 1);
  const area = q.startArea({ kind: 'fire', r: 3 }, 0, 0, 0);
  steps(q, 8);
  assert.equal(q.awake, true);
  assert.ok(alive(q) > 5);
  q.endArea(area);
  steps(q, 6);
  assert.equal(q.awake, false);
  const trail = q.startTrail('rocket', 0, 0, 0);
  assert.ok(trail);
  for (let i = 0; i < 60; i++) {
    q.moveTrail(trail, i * 0.5, 2, 0);
    q.update(1 / 60);
  }
  assert.ok(trail.particleNum > 5, 'humo por metro recorrido');
  q.endTrail(trail);
  steps(q, 4);
  assert.equal(q.awake, false);
});
