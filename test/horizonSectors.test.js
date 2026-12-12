// Paisaje de fondo por sectores: los mismos triángulos que el anillo entero, pero solo se dibuja lo que cae en cámara
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import * as THREE from 'three';

register(new URL('../tools/perf/loader.mjs', import.meta.url));
const { horizonLandscapeMethods } = await import('../client/js/world/horizonLandscape.js');
const { setTextureLimits } = await import('../client/js/core/textureBudget.js');

function build(preset) {
  setTextureLimits(preset);
  const world = { scene: new THREE.Scene(), ...horizonLandscapeMethods };
  world.buildHorizonLandscape({ seed: 7, getTerrainHeightAt: (x, z) => 5 + Math.sin(x * 0.02) * 3 + z * 0.01 });
  setTextureLimits(null);
  world.scene.updateMatrixWorld();
  return world;
}
const vertices = (w) => w.horizonLandscape.children.reduce((n, m) => n + m.geometry.attributes.position.count, 0);

test('horizonte: cubre los 360° sin huecos entre sectores y, mirando a un lado, se dibuja menos de la mitad', () => {
  const w = build(null);
  assert.equal(vertices(w), 360 * 56 * 2 * 3);
  // Cada ángulo del borde interior está en algún sector (los trozos se tocan)
  const seen = new Set();
  for (const m of w.horizonLandscape.children) {
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) seen.add(Math.round((Math.atan2(p.getZ(i), p.getX(i)) * 180) / Math.PI + 360) % 360);
    assert.ok(Number.isFinite(m.geometry.boundingSphere.radius) && m.frustumCulled);
  }
  assert.equal(seen.size, 360);
  const cam = new THREE.PerspectiveCamera(72, 844 / 390, 0.06, 1150);
  for (let a = 0; a < 8; a++) {
    cam.rotation.set(0, (a * Math.PI) / 4, 0);
    cam.updateMatrixWorld();
    const f = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const drawn = w.horizonLandscape.children.filter((m) => f.intersectsObject(m));
    assert.ok(drawn.length >= 4 && drawn.length <= 8, `${drawn.length} sectores`);
  }
});

test('horizonte del teléfono: la mitad o menos de vértices; al rehacerlo no se acumulan', () => {
  const w = build({ cheapMaterials: true });
  assert.ok(vertices(w) <= 240 * 30 * 6);
  w.buildHorizonLandscape({ seed: 8, getTerrainHeightAt: () => 4 });
  assert.equal(w.scene.children.length, 1);
});
