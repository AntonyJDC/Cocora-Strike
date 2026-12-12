// Escudo antidisturbios levantado (client/js/player/shieldCarry.js, fpShield.js): la mano en el asa, el antebrazo por la
// correa, sin clavarse en el suelo, y en primera persona sin tapar la mira ni cortar el plano cercano.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readyRig, frame, PLAYER_STATE } from './helpers/fpRigHarness.js';

const { SHIELD_HANDLE, SHIELD_W, SHIELD_H, shieldHoldPose, shieldFistFrame, fitShieldStrap } = await import('../client/js/player/shieldCarry.js');
const { createShieldModel } = await import('../client/js/player/shieldProp.js');

test('asa delante del hombro y el borde de abajo siempre sobre el suelo', () => {
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), handle = new THREE.Vector3();
  for (const y of [1.4, 1.0, 0.5, 0.2]) {
    shieldHoldPose(new THREE.Vector3(0.18, y, 0.05), pos, quat, handle);
    assert.ok(pos.y >= 0.049, `hombro a ${y}: borde a ${pos.y}`);
    assert.ok(handle.z > 0.3, 'delante');
    const back = new THREE.Vector3(...SHIELD_HANDLE).applyQuaternion(quat).add(pos);
    assert.ok(back.distanceTo(handle) < 1e-9, 'el asa es la del modelo');
  }
});

test('puño en el asa: pulgar arriba, nudillos a lo largo del antebrazo, palma hacia el cuerpo', () => {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.05, 0.26, 0));
  const f = shieldFistFrame(q, new THREE.Vector3(-0.2, 0.05, 0.25), new THREE.Quaternion());
  const axis = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(f);
  assert.ok(axis(0, 0, 1).y > 0.95, 'pulgar arriba');
  assert.ok(axis(0, 1, 0).x < -0.5, 'nudillos hacia el centro');
  assert.ok(axis(1, 0, 0).z < -0.5, 'palma hacia el cuerpo');
});

test('la correa rodea el antebrazo y llega al panel; sin antebrazo detrás, no se ve', () => {
  const m = createShieldModel();
  const elbow = new THREE.Vector3(0.2, 0.4, -0.2), wrist = new THREE.Vector3(0, 0.46, -0.1);
  fitShieldStrap(m, elbow, wrist);
  const strap = m.userData.strap;
  assert.ok(strap.visible);
  const on = new THREE.Line3(wrist, elbow).closestPointToPoint(strap.position, true, new THREE.Vector3());
  assert.ok(strap.position.distanceTo(on) < 1e-6, "centrada en el antebrazo");
  assert.ok(strap.position.z >= -0.141, "cerca del panel");
  m.updateMatrixWorld(true);
  for (const tie of strap.userData.ties) {
    const end = tie.localToWorld(new THREE.Vector3(0, 0, 0.5));
    assert.ok(Math.abs(end.z) < 0.05, `la cinta acaba en el panel (${end.z.toFixed(3)})`);
  }
  fitShieldStrap(m, new THREE.Vector3(0.2, 0.4, 0.4), new THREE.Vector3(0, 0.4, 0.3));
  assert.equal(strap.visible, false);
});

test('primera persona: la mano izquierda en el asa, la del pack abajo; baja al recargar y vuelve', async () => {
  const rig = await readyRig();
  await rig.ensurePackArms();
  rig.setWeapon('pistol', true);
  rig.showPack(await rig.whenPackReady('pistol'));
  const info = { state: PLAYER_STATE.GROUND, shield: 200 };
  for (let i = 0; i < 60; i++) frame(rig, info);
  assert.equal(rig.shieldUp, 1);
  const model = rig._shieldModel;
  assert.ok(model.visible);
  rig.scene.updateMatrixWorld(true);
  // El centro del puño izquierdo, en la barra del asa
  const arms = rig.packArms;
  const fist = arms.leftHand.localToWorld(arms.palmL.clone());
  const bar = model.localToWorld(new THREE.Vector3(...SHIELD_HANDLE));
  assert.ok(fist.distanceTo(bar) < 0.03, `puño a ${(fist.distanceTo(bar) * 100).toFixed(1)} cm del asa`);
  assert.ok(model.userData.strap.visible, 'el antebrazo pasa por la correa');
  // Lo opaco no llega al centro de la vista y nada cruza el plano cercano
  const cam = rig.camera;
  const p = new THREE.Vector3();
  for (const x of [-SHIELD_W / 2, 0, SHIELD_W / 2]) {
    for (const y of [0, SHIELD_H * 0.68, SHIELD_H]) {
      p.set(x, y, 0);
      model.localToWorld(p);
      cam.worldToLocal(p);
      assert.ok(p.z < -0.12, `esquina a ${(-p.z).toFixed(2)} m de los ojos`);
      const sx = p.x / (-p.z * Math.tan((cam.fov * Math.PI) / 360) * cam.aspect);
      assert.ok(sx < -0.02, `esquina en ${sx.toFixed(2)} de la pantalla`);
    }
  }
  // La izquierda del pack de la pistola, fuera de la vista
  let left = null;
  rig.activePack.root.traverse((o) => { if (o.isBone && /^L_wrist/.test(o.name)) left = o; });
  assert.ok(cam.worldToLocal(left.getWorldPosition(p)).y < -0.45);
  // Recargando: el escudo baja y vuelve la mano del pack
  for (let i = 0; i < 60; i++) frame(rig, { ...info, reloading: true, reloadProgress: 0.4 });
  assert.equal(rig.shieldUp, 0);
  assert.equal(model.visible, false);
  assert.ok(Math.abs(arms.bones.get('RightShoulder').scale.x - 1) < 1e-9, 'el brazo derecho de arms.glb, de vuelta');
  for (let i = 0; i < 60; i++) frame(rig, info);
  assert.ok(model.visible);
  // Sin escudo o con él a la espalda: nada
  for (let i = 0; i < 60; i++) frame(rig, { ...info, shield: 0 });
  assert.equal(model.visible, false);
});
