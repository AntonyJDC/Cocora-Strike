import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { installMatrixPolicy, freezeMatrices, skipMatrixWhileHidden } from '../client/js/core/matrixPolicy.js';

const worldPos = (o) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);

function setup() {
  const scene = new THREE.Scene();
  installMatrixPolicy(scene);
  return scene;
}

test('la escena ya no fuerza: un objeto congelado sin cambios no recalcula su matriz de mundo', () => {
  const scene = setup();
  const g = freezeMatrices(new THREE.Group());
  const m = new THREE.Mesh();
  m.position.set(1, 2, 3);
  g.add(m);
  freezeMatrices(m);
  scene.add(g);
  scene.updateMatrixWorld();
  let calls = 0;
  const orig = m.matrixWorld.multiplyMatrices;
  m.matrixWorld.multiplyMatrices = function (...a) { calls++; return orig.apply(this, a); };
  scene.updateMatrixWorld();
  scene.updateMatrixWorld();
  assert.equal(calls, 0);
  assert.deepEqual(worldPos(m).toArray(), [1, 2, 3]);
});

test('un objeto congelado que se mueve con updateMatrix() actualiza su mundo y el de sus hijos', () => {
  const scene = setup();
  const g = freezeMatrices(new THREE.Group());
  const m = freezeMatrices(new THREE.Object3D());
  const child = freezeMatrices(new THREE.Object3D());
  child.position.set(0, 1, 0);
  child.updateMatrix();
  m.add(child);
  g.add(m);
  scene.add(g);
  scene.updateMatrixWorld();
  m.position.set(5, 0, 0);
  m.updateMatrix();
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(m).toArray(), [5, 0, 0]);
  assert.deepEqual(worldPos(child).toArray(), [5, 1, 0]);
});

test('los objetos automáticos se siguen actualizando solos bajo un contenedor congelado', () => {
  const scene = setup();
  const g = freezeMatrices(new THREE.Group());
  const auto = new THREE.Object3D();
  g.add(auto);
  scene.add(g);
  scene.updateMatrixWorld();
  auto.position.set(0, 0, 7);
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(auto).toArray(), [0, 0, 7]);
});

test('add(): un objeto congelado que cambia de padre toma la matriz del padre nuevo', () => {
  const scene = setup();
  const a = new THREE.Object3D();
  const b = new THREE.Object3D();
  b.position.set(10, 0, 0);
  scene.add(a, b);
  const item = new THREE.Object3D();
  item.position.set(0, 1, 0);
  freezeMatrices(item);
  a.add(item);
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(item).toArray(), [0, 1, 0]);
  freezeMatrices(b);
  scene.updateMatrixWorld();
  b.add(item);
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(item).toArray(), [10, 1, 0]);
});

test('attach(): un objeto congelado conserva su posición de mundo al cambiar de padre', () => {
  const scene = setup();
  const a = freezeMatrices(new THREE.Object3D());
  const b = new THREE.Object3D();
  b.position.set(4, 0, 0);
  scene.add(a, b);
  freezeMatrices(b);
  const item = new THREE.Object3D();
  item.position.set(1, 2, 3);
  freezeMatrices(item);
  a.add(item);
  scene.updateMatrixWorld();
  b.attach(item);
  scene.updateMatrixWorld();
  const p = worldPos(item);
  assert.ok(p.distanceTo(new THREE.Vector3(1, 2, 3)) < 1e-9, p.toArray().join());
});

test('skipMatrixWhileHidden: oculta no se recorre; al mostrarse se pone al día', () => {
  const scene = setup();
  const plane = skipMatrixWhileHidden(new THREE.Group());
  const part = new THREE.Object3D();
  part.position.set(0, 2, 0);
  plane.add(part);
  scene.add(plane);
  plane.visible = false;
  scene.updateMatrixWorld();
  plane.position.set(100, 0, 0);
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(part).toArray(), [0, 0, 0]); // nunca calculada mientras está oculta
  plane.visible = true;
  scene.updateMatrixWorld();
  assert.deepEqual(worldPos(part).toArray(), [100, 2, 0]);
});
