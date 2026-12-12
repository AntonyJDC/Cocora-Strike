// Recorte por instancia de la vegetación: solo quedan las plantas en cámara (y las cercanas, por las sombras)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { InstanceCuller } from '../client/js/world/instanceCulling.js';

function row(n) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial(), n);
  const m = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    mesh.setMatrixAt(i, m.makeTranslation(i * 10 - (n * 5), 0, -20));
    mesh.setColorAt(i, new THREE.Color(i / n, 0, 0));
  }
  return mesh;
}

function cameraLooking(x, z) {
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  cam.position.set(0, 1, 0);
  cam.lookAt(x, 1, z);
  cam.updateMatrixWorld();
  return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
}

test('InstanceCuller: compacta las instancias en cámara con sus colores y restaura todo', () => {
  const mesh = row(40);
  const before = mesh.instanceMatrix.array.slice();
  const c = new InstanceCuller(mesh);
  assert.equal(c.cull(cameraLooking(0, -20), { x: 0, y: 1, z: 0 }, 0, 0), true);
  assert.ok(mesh.count > 0 && mesh.count < 40, `visibles: ${mesh.count}`);
  // Cada instancia dibujada es una original intacta, con su color
  const m = new THREE.Matrix4();
  const col = new THREE.Color();
  for (let k = 0; k < mesh.count; k++) {
    mesh.getMatrixAt(k, m);
    const i = Math.round((m.elements[12] + 200) / 10);
    assert.deepEqual([...m.elements], [...before.slice(i * 16, i * 16 + 16)]);
    mesh.getColorAt(k, col);
    assert.ok(Math.abs(col.r - i / 40) < 1e-6);
    assert.ok(Math.abs(m.elements[12]) < 40, 'solo las de delante');
  }
  assert.equal(c.cull(cameraLooking(0, -20), { x: 0, y: 1, z: 0 }, 0, 0), false, 'sin cambios no re-sube');
  c.restore();
  assert.equal(mesh.count, 40);
  assert.deepEqual([...mesh.instanceMatrix.array], [...before]);
});

test('InstanceCuller: mirando hacia atrás solo quedan las cercanas (sombras)', () => {
  const mesh = row(40);
  const c = new InstanceCuller(mesh);
  c.cull(cameraLooking(0, 50), { x: 0, y: 1, z: 0 }, 0, 0);
  assert.equal(mesh.count, 0);
  c.cull(cameraLooking(0, 50), { x: 0, y: 1, z: 0 }, 35, 0);
  const m = new THREE.Matrix4();
  for (let k = 0; k < mesh.count; k++) {
    mesh.getMatrixAt(k, m);
    assert.ok(Math.hypot(m.elements[12], m.elements[14] + 20) <= 37);
  }
  assert.ok(mesh.count > 0);
});

test('por distancia: entre el modelo entero y el sencillo cada instancia se dibuja exactamente una vez', async () => {
  const THREE2 = await import('three');
  const { InstanceCuller: Culler } = await import('../client/js/world/instanceCulling.js');
  const make = () => {
    const m = new THREE2.InstancedMesh(new THREE2.BoxGeometry(), new THREE2.MeshBasicMaterial(), 60);
    for (let i = 0; i < 60; i++) m.setMatrixAt(i, new THREE2.Matrix4().makeTranslation(0, 0, -2 * i - 1));
    return m;
  };
  const [hi, lo] = [make(), make()];
  const cam = new THREE2.PerspectiveCamera(70, 1, 0.1, 500);
  cam.updateMatrixWorld();
  const f = new THREE2.Frustum().setFromProjectionMatrix(new THREE2.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  const eye = { x: 0, y: 0, z: 0 };
  new Culler(hi).cull(f, eye, 0, 0.1, 0, 20);
  new Culler(lo).cull(f, eye, 0, 0.1, 20);
  assert.equal(hi.count, 10);
  assert.equal(hi.count + lo.count, 60);
});
