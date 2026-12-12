// Atajos de las matrices de los soldados: la piel y lo que llevan quedan exactamente donde con el recorrido completo
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { attachAvatarMatrices, installAvatarMatrixPass } from '../client/js/player/avatarMatrices.js';

function soldier(scene, shortcuts) {
  const root = new THREE.Group();
  const rig = new THREE.Group();
  rig.position.y = 1;
  root.add(rig);
  const armature = new THREE.Group();
  armature.scale.setScalar(0.01); // como los cuerpos de Meshy
  rig.add(armature);
  const bones = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
  armature.add(bones[0]);
  bones[0].add(bones[1]);
  bones[1].add(bones[2]);
  for (const b of bones) b.position.y = 40;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([10, 20, 0, 5, 60, 5, -8, 110, 3], 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 2, 1, 0, 0], 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 0.6, 0.4, 0, 0], 4));
  const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  armature.add(skin);
  root.updateMatrixWorld(true);
  skin.bind(new THREE.Skeleton(bones), skin.matrixWorld);
  const mount = new THREE.Group();
  bones[2].add(mount);
  const rifle = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const pistol = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  rifle.position.set(3, 1, 2);
  pistol.visible = false;
  mount.add(rifle, pistol);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  plate.position.y = 2;
  root.add(plate);
  const m = shortcuts ? attachAvatarMatrices(root, rig, mount) : { pose() {} };
  let uploads = 0;
  const sk = skin.skeleton;
  scene.add(root);
  return { root, rig, bones, skin, rifle, pistol, plate, m, draw() { sk.boneTexture ??= { set needsUpdate(_) { uploads++; } }; if (root.visible) sk.update(); }, get uploads() { return uploads; } };
}

/** Lo que hace el vertex shader: modelMatrix · bindMatrixInverse · Σ(huesos) · bindMatrix · v. */
function skinned(s, i) {
  const p = new THREE.Vector4(...new THREE.Vector3().fromBufferAttribute(s.skin.geometry.attributes.position, i).toArray(), 1).applyMatrix4(s.skin.bindMatrix);
  const out = new THREE.Vector4(0, 0, 0, 0);
  for (let k = 0; k < 4; k++) {
    const w = s.skin.geometry.attributes.skinWeight.getComponent(i, k);
    if (!w) continue;
    const m = new THREE.Matrix4().fromArray(s.skin.skeleton.boneMatrices, s.skin.geometry.attributes.skinIndex.getComponent(i, k) * 16);
    out.addScaledVector(p.clone().applyMatrix4(m), w);
  }
  return out.applyMatrix4(s.skin.bindMatrixInverse).applyMatrix4(s.skin.matrixWorld);
}

const near = (a, b, msg) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${msg}: ${a} / ${b}`));

test('soldado animado a saltos: mismo dibujo que recalculando todos los huesos, y el esqueleto solo se sube con pose nueva', () => {
  const sceneA = new THREE.Scene();
  const sceneB = new THREE.Scene();
  installAvatarMatrixPass(sceneA);
  const a = soldier(sceneA, true);
  const b = soldier(sceneB, false);
  for (let f = 0; f < 48; f++) {
    for (const s of [a, b]) {
      s.root.position.set(f * 0.3, Math.sin(f) * 0.2, 80 - f * 0.1);
      s.root.rotation.y = f * 0.07;
      s.plate.scale.setScalar(1 + f * 0.01);
      if (f % 4 === 0) {
        s.bones.forEach((x, i) => x.rotation.set(Math.sin(f + i), 0.2 * i, Math.cos(f * 0.5)));
        s.m.pose(() => {}, 0, 4);
      }
      // Cambio de arma entre dos poses, y una consulta de la boca del cañón a mitad de camino
      if (f === 22) [s.rifle.visible, s.pistol.visible] = [false, true];
      if (f === 13) s.root.updateMatrixWorld(true);
      if (f === 17) s.rifle.getWorldPosition(new THREE.Vector3());
    }
    sceneA.updateMatrixWorld();
    sceneB.updateMatrixWorld();
    a.draw();
    b.draw();
    for (let i = 0; i < 3; i++) near(skinned(a, i).toArray(), skinned(b, i).toArray(), `vértice ${i}, fotograma ${f}`);
    for (const k of ['rifle', 'pistol', 'plate']) if (a[k].visible) near(a[k].matrixWorld.toArray(), b[k].matrixWorld.toArray(), `${k}, fotograma ${f}`);
  }
  assert.equal(b.uploads, 48);
  assert.ok(a.uploads <= 15, `${a.uploads} subidas del esqueleto`);
});

test('fuera de cámara no se recorren los huesos; al volver sale en su sitio, y quien pide un hueso lo tiene al día', () => {
  const scene = new THREE.Scene();
  installAvatarMatrixPass(scene);
  const s = soldier(scene, true);
  s.m.pose(() => {}, 0, 8);
  scene.updateMatrixWorld();
  s.draw();
  s.root.visible = false;
  s.root.position.x = 25;
  s.bones[1].rotation.z = 1;
  s.m.pose(() => {}, 0, 8);
  const before = s.bones[2].matrixWorld.clone();
  scene.updateMatrixWorld();
  assert.deepEqual(s.bones[2].matrixWorld.elements, before.elements);
  assert.equal(s.root.matrixWorld.elements[12], 25);
  const p = s.rifle.getWorldPosition(new THREE.Vector3());
  assert.ok(p.x > 23);
  s.root.visible = true;
  scene.updateMatrixWorld();
  s.draw();
  near(new THREE.Vector3().setFromMatrixPosition(s.rifle.matrixWorld).toArray(), p.toArray(), 'arma');
});

test('los huesos sin nada colgado no se recorren al dibujar; algo que se cuelga después se ve', () => {
  const scene = new THREE.Scene();
  installAvatarMatrixPass(scene);
  const s = soldier(scene, true);
  const toe = new THREE.Bone();
  s.bones[0].add(toe);
  const finger = new THREE.Bone();
  toe.add(finger);
  const s2 = new THREE.Group(); // los huesos se miran al crear: se repite con los nuevos ya puestos
  s2.add(s.rig);
  const m = attachAvatarMatrices(s2, s.rig);
  scene.add(s2);
  const pass = () => { m.pose(() => {}, 0, 1); scene.updateMatrixWorld(); };
  pass();
  assert.deepEqual([s.bones[0], s.bones[1], s.bones[2], toe, finger].map((b) => b.visible), [true, true, true, false, false]);
  const ring = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  finger.add(ring);
  pass();
  const seen = [];
  scene.traverseVisible((o) => seen.push(o));
  assert.ok(seen.includes(ring));
  ring.removeFromParent();
  pass();
  assert.equal(toe.visible, false);
});
