// test/vehicleModels.test.js
// Modelos por código de los vehículos: miden lo de su tipo, las ruedas están donde dice la física y las copias
// comparten geometría.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createVehicleModel, mergeStaticParts, VEHICLE_MODEL_IDS, MESHY_VEHICLE_IDS } from '../client/js/world/vehicleModels.js';
import { VEHICLE_TYPES } from '../shared/vehicles.js';
import { driveKindFor } from '../client/js/world/vehicleControls.js';

test('modelos: uno por tipo y miden lo de su tipo (±10 %)', () => {
  assert.deepEqual([...VEHICLE_MODEL_IDS].sort(), Object.keys(VEHICLE_TYPES).sort());
  // Los de Meshy se miden desde su GLB (más abajo): aquí, sin él, se dibuja un respaldo
  for (const id of VEHICLE_MODEL_IDS.filter((k) => !MESHY_VEHICLE_IDS.includes(k))) {
    const t = VEHICLE_TYPES[id];
    const m = createVehicleModel(id);
    // El rotor no cuenta en las medidas del fuselaje (tiene su propio radio)
    for (const k of ['mainRotor', 'rotorBlur']) m.userData.parts[k]?.removeFromParent();
    m.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(m);
    const size = b.getSize(new THREE.Vector3());
    const near = (a, e) => Math.abs(a - e) <= e * 0.1;
    assert.ok(near(size.z, t.length), `${id}: largo ${size.z.toFixed(2)} de ${t.length}`);
    assert.ok(near(size.x, t.width), `${id}: ancho ${size.x.toFixed(2)} de ${t.width}`);
    assert.ok(near(size.y, t.height), `${id}: alto ${size.y.toFixed(2)} de ${t.height}`);
    assert.ok(Math.abs(b.min.y) < 0.03, `${id}: apoya en el suelo (${b.min.y.toFixed(3)})`);
  }
});

test('modelos: las ruedas están donde las pone la física y se pueden girar', () => {
  for (const id of VEHICLE_MODEL_IDS.filter((k) => !VEHICLE_TYPES[k].flight && !VEHICLE_TYPES[k].tracked)) {
    const t = VEHICLE_TYPES[id];
    const m = createVehicleModel(id);
    m.updateMatrixWorld(true);
    const { wheels, steerPivots } = m.userData.parts;
    assert.equal(wheels.length, t.wheels.length, id);
    const v = new THREE.Vector3();
    for (const w of t.wheels) {
      const hit = wheels.find((o) => {
        o.getWorldPosition(v);
        return Math.abs(v.x - w.x) < 0.05 && Math.abs(v.z - w.z) < 0.05 && Math.abs(v.y - w.r) < 0.05;
      });
      assert.ok(hit, `${id}: rueda en (${w.x}, ${w.z})`);
    }
    assert.ok(steerPivots.length >= 1, `${id}: algo que gira con la dirección`);
  }
});

test('modelos: las piezas fijas con el mismo material se dibujan juntas (pocas mallas) y las ruedas siguen girando', () => {
  const meshes = (o) => {
    let n = 0;
    o.traverse((x) => x.isMesh && n++);
    return n;
  };
  for (const [type, max] of [['hummer', 30], ['moto', 25], ['bicycle', 20]]) {
    const m = createVehicleModel(type);
    assert.ok(meshes(m) <= max, `${type}: ${meshes(m)} mallas (máximo ${max})`);
    for (const w of m.userData.parts.wheels) assert.ok(meshes(w) >= 1 && meshes(w) <= 3, `${type}: rueda con ${meshes(w)} mallas`);
  }
});

test('fusión: misma forma en el mundo, sin tocar mallas con nombre ni las que se agarran', () => {
  const mat = new THREE.MeshStandardMaterial();
  const root = new THREE.Group();
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  a.position.set(2, 0, 0);
  const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  b.position.set(-2, 1, 0);
  const named = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  named.name = 'gun';
  const grip = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  grip.userData.handOccluder = true;
  root.add(a, b, named, grip);
  const before = new THREE.Box3().setFromObject(root);
  mergeStaticParts(root);
  const plain = root.children.filter((o) => !o.name && !o.userData.handOccluder);
  assert.equal(plain.length, 1, 'las dos cajas sin nombre quedan en una');
  assert.ok(root.children.includes(named) && root.children.includes(grip));
  assert.ok(new THREE.Box3().setFromObject(root).equals(before), 'ocupan lo mismo');
});

test('modelos: dos copias comparten geometría y materiales', () => {
  const a = createVehicleModel('hummer');
  const b = createVehicleModel('hummer');
  const ga = new Set();
  a.traverse((o) => o.isMesh && ga.add(o.geometry));
  let shared = 0;
  let total = 0;
  b.traverse((o) => {
    if (!o.isMesh) return;
    total++;
    if (ga.has(o.geometry)) shared++;
  });
  assert.ok(total > 5 && shared === total, `${shared} de ${total} mallas comparten geometría`);
});

// (el tanque va de cadenas y quien lo maneja apunta el cañón: sin volante ni agarres)
const WITH_GRIPS = VEHICLE_MODEL_IDS.filter((k) => !VEHICLE_TYPES[k].tracked);

test('modelos: puntos de agarre del conductor (volante del Hummer y manubrios) a cada lado', async () => {
  for (const type of WITH_GRIPS) {
    const m = createVehicleModel(type);
    const { grips, steeringWheel } = m.userData.parts;
    assert.ok(grips.left && grips.right, `${type}: agarres`);
    m.updateMatrixWorld(true);
    const l = grips.left.getWorldPosition(new THREE.Vector3());
    const r = grips.right.getWorldPosition(new THREE.Vector3());
    assert.ok(l.x > r.x, `${type}: +X es la izquierda del conductor`);
    // A la altura del regazo o el pecho de quien va sentado (la cabina del camión va alta)
    const seatY = VEHICLE_TYPES[type].seats[0].y;
    assert.ok(l.y > seatY - 0.15 && l.y < seatY + 0.7, `${type}: altura de las manos ${l.y.toFixed(2)}`);
    assert.equal(Boolean(steeringWheel), driveKindFor(type, 0) === 'wheel', `${type}: volante`);
  }
});

test('modelos: el AH-6 trae rotores (del radio del tipo), agarres del piloto y bancas', () => {
  const m = createVehicleModel('helicopter');
  const { mainRotor, tailRotor, rotorBlur, grips } = m.userData.parts;
  assert.ok(mainRotor && tailRotor && rotorBlur, 'rotor principal, de cola y disco');
  assert.ok(grips.left && grips.right, 'colectivo y cíclico');
  assert.ok(m.getObjectByName('bench_L') && m.getObjectByName('bench_R'), 'bancas');
  m.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(mainRotor);
  const r = VEHICLE_TYPES.helicopter.flight.rotorRadius;
  assert.ok(Math.abs(b.getSize(new THREE.Vector3()).x / 2 - r) < r * 0.1, `radio del rotor ${(b.getSize(new THREE.Vector3()).x / 2).toFixed(2)} de ${r}`);
  assert.ok(Math.abs(b.getCenter(new THREE.Vector3()).y - VEHICLE_TYPES.helicopter.flight.rotorY) < 0.25, 'a la altura del rotor');
});

test('vista: el rotor gira con su régimen (byte del snapshot)', async () => {
  const { createVehicleView } = await import('../client/js/world/vehicles.js');
  const view = createVehicleView(new THREE.Scene());
  const row = { id: 'veh_9', type: 'helicopter', x: 0, y: 20, z: 0, heading: 0, pitch: 0, roll: 0, vx: 0, vy: 0, vz: 0, speed: 0, steer: 0, hp: 1200, occupants: 'a', flags: 9, rotor: 250 };
  view.applySnapshot([row], 1000);
  view.update(0.016, 1000);
  const rot = view.get('veh_9').root.userData.parts.mainRotor;
  const a0 = rot.rotation.y;
  view.update(0.05, 1000);
  assert.ok(Math.abs(rot.rotation.y - a0) > 0.5, 'gira rápido a régimen');
  assert.equal(view.get('veh_9').root.userData.parts.rotorBlur.visible, true);
  view.applySnapshot([{ ...row, rotor: 0 }], 1050);
  view.update(0.05, 1050);
  const a1 = rot.rotation.y;
  view.update(0.05, 1050);
  assert.equal(rot.rotation.y, a1, 'parado no gira');
  assert.equal(view.get('veh_9').root.userData.parts.rotorBlur.visible, false);
});

// ---- Tarea 16: mandos que se mueven y puntos de agarre sobre la geometría de verdad ----
import { applyVehicleControls } from '../client/js/world/vehicleModels.js';
import { createControls, wheelHandAngles, WHEEL_TURN_RATIO, throttleTwist, CYCLIC_TILT } from '../client/js/world/vehicleControls.js';

const wpos = (o) => o.getWorldPosition(new THREE.Vector3());
/** Ejes del marco de agarre (+Z = eje de lo agarrado hacia el pulgar, +Y = hacia donde apuntan los nudillos). */
const axis = (o, x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()));

test('mandos: cada conductor tiene sus piezas móviles', () => {
  const need = { hummer: ['wheelHandL', 'wheelHandR'], moto: ['throttle', 'leverR', 'leverL'], bicycle: ['leverR', 'leverL'], helicopter: ['cyclic', 'collective', 'pedalL', 'pedalR'] };
  for (const [type, keys] of Object.entries(need)) {
    const { controls } = createVehicleModel(type).userData.parts;
    for (const k of keys) assert.ok(controls?.[k]?.isObject3D, `${type}: ${k}`);
  }
});

test('agarres: sobre una pieza que se agarra (aro, puño, palanca), con el pulgar hacia dentro o arriba', () => {
  for (const type of WITH_GRIPS) {
    const m = createVehicleModel(type);
    m.updateMatrixWorld(true);
    const { grips, occluders } = m.userData.parts;
    assert.ok(occluders?.length >= 1, `${type}: piezas que tapan los dedos`);
    for (const side of ['left', 'right']) {
      const g = grips[side];
      const p = wpos(g);
      // Hay una pieza agarrable a menos de 3 cm del centro del puño
      const hit = occluders.some((o) => {
        o.geometry.computeBoundingBox();
        const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
        return b.distanceToPoint(p) < 0.03;
      });
      assert.ok(hit, `${type} ${side}: agarre sobre la geometría`);
      const thumb = axis(g, 0, 0, 1);
      const knuckles = axis(g, 0, 1, 0);
      assert.ok(Math.abs(thumb.dot(knuckles)) < 1e-6, 'marco ortogonal');
      // Manubrio y volante: los pulgares hacia el centro o hacia arriba, nunca hacia fuera
      const out = side === 'left' ? 1 : -1;
      assert.ok(thumb.x * out < 0.2, `${type} ${side}: pulgar no hacia fuera (${thumb.toArray().map((v) => v.toFixed(2))})`);
    }
  }
});

test('Hummer: el volante no se hunde en el tablero y las manos se deslizan a tope', () => {
  const m = createVehicleModel('hummer');
  const { steeringWheel, grips, controls } = m.userData.parts;
  m.updateMatrixWorld(true);
  const dash = m.getObjectByName('dashboard');
  assert.ok(dash, 'tablero con nombre');
  const db = new THREE.Box3().setFromObject(dash);
  const rim = new THREE.Box3().setFromObject(steeringWheel);
  assert.ok(rim.max.z < db.min.z, `aro (z ≤ ${rim.max.z.toFixed(3)}) delante del tablero (z ≥ ${db.min.z.toFixed(3)})`);
  assert.ok(rim.max.y > db.max.y + 0.03, 'la parte de arriba del aro asoma sobre el tablero');
  const c = createControls();
  const l0 = wpos(grips.left);
  applyVehicleControls(m.userData.parts, c, 0.6);
  m.updateMatrixWorld(true);
  assert.ok(Math.abs(steeringWheel.rotation.z - 0.6 * WHEEL_TURN_RATIO) < 1e-9, 'el volante gira tres veces las ruedas');
  const h = wheelHandAngles(0.6 * WHEEL_TURN_RATIO, { left: 0, right: 0 });
  assert.ok(Math.abs(controls.wheelHandL.rotation.z - h.left) < 1e-9 && Math.abs(controls.wheelHandR.rotation.z - h.right) < 1e-9, 'las manos, lo que siguen');
  const l1 = wpos(grips.left);
  assert.ok(l1.y > l0.y + 0.1, 'girando a la derecha la mano izquierda sube por el aro');
});

test('Hummer: volante como en un coche (abajo del aro hacia el conductor, columna bajo el centro)', () => {
  const m = createVehicleModel('hummer');
  const { steeringWheel } = m.userData.parts;
  m.updateMatrixWorld(true);
  const ring = steeringWheel.children.find((o) => o.userData.handOccluder);
  const top = ring.localToWorld(new THREE.Vector3(0, 0.17, 0));
  const bottom = ring.localToWorld(new THREE.Vector3(0, -0.17, 0));
  const hub = steeringWheel.getWorldPosition(new THREE.Vector3());
  assert.ok(bottom.z < top.z - 0.1, `abajo (z ${bottom.z.toFixed(2)}) más cerca del conductor que arriba (z ${top.z.toFixed(2)})`);
  const column = steeringWheel.parent.children.find((o) => o.isMesh);
  column.geometry.computeBoundingBox();
  const cb = column.geometry.boundingBox.clone().applyMatrix4(column.matrixWorld);
  assert.ok(cb.getCenter(new THREE.Vector3()).y < hub.y - 0.03, 'la columna baja desde el centro');
});

test('moto: el puño derecho gira con el gas y la maneta baja al frenar', () => {
  const m = createVehicleModel('moto');
  const { grips, controls } = m.userData.parts;
  const c = createControls();
  m.updateMatrixWorld(true);
  const k0 = axis(grips.right, 0, 1, 0);
  const lever0 = controls.leverR.rotation.y;
  c.throttle = 1;
  c.brake = 1;
  applyVehicleControls(m.userData.parts, c, 0);
  m.updateMatrixWorld(true);
  const k1 = axis(grips.right, 0, 1, 0);
  assert.ok(Math.abs(k0.angleTo(k1) - throttleTwist(1)) < 1e-6, 'la muñeca gira con el puño');
  assert.ok(k1.y > k0.y, 'gas = el puño hacia el piloto (nudillos arriba)');
  assert.notEqual(controls.leverR.rotation.y, lever0, 'maneta del freno');
  assert.equal(controls.leverL.rotation.y, 0, 'sin embrague (el juego no tiene marchas)');
});

test('helicóptero: el cíclico se inclina con el mando y el colectivo sube', () => {
  const m = createVehicleModel('helicopter');
  const { grips, controls } = m.userData.parts;
  m.updateMatrixWorld(true);
  const r0 = wpos(grips.right);
  const l0 = wpos(grips.left);
  const c = createControls();
  c.cyclicX = 1;
  c.collective = 1;
  applyVehicleControls(m.userData.parts, c, 0);
  m.updateMatrixWorld(true);
  assert.ok(Math.abs(controls.cyclic.rotation.x - CYCLIC_TILT) < 1e-9);
  assert.ok(wpos(grips.right).z > r0.z + 0.05, 'cíclico adelante');
  assert.ok(wpos(grips.left).y > l0.y + 0.03, 'colectivo arriba');
  c.cyclicX = 0;
  c.cyclicZ = 1;
  applyVehicleControls(m.userData.parts, c, 0);
  m.updateMatrixWorld(true);
  assert.ok(wpos(grips.right).x < r0.x - 0.05, 'cíclico a la derecha (−X)');
});

test('modelos: los vehículos de Meshy miden lo de su tipo y traen sus cuatro ruedas en el eje de la física', async () => {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  for (const id of MESHY_VEHICLE_IDS) {
    const t = VEHICLE_TYPES[id];
    const doc = await io.read(new URL(`../client/assets/models/vehicles/${id}.glb`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    const box = new THREE.Box3();
    const wheels = new Map();
    for (const node of doc.getRoot().listNodes().filter((n) => n.getMesh())) {
      const m = new THREE.Matrix4().fromArray(node.getWorldMatrix());
      const b = new THREE.Box3();
      const P = node.getMesh().listPrimitives()[0].getAttribute('POSITION');
      for (let i = 0; i < P.getCount(); i++) b.expandByPoint(new THREE.Vector3().fromArray(P.getElement(i, [])).applyMatrix4(m));
      box.union(b);
      if (node.getName().startsWith('wheel_')) wheels.set(Number(node.getName().slice(6)), b);
    }
    const size = box.getSize(new THREE.Vector3());
    const near = (a, e) => Math.abs(a - e) <= e * 0.1;
    assert.ok(near(size.z, t.length) && near(size.x, t.width) && near(size.y, t.height), `${id}: ${size.toArray().map((v) => v.toFixed(2))}`);
    assert.ok(Math.abs(box.min.y) < 0.03, `${id}: apoya en el suelo`);
    if (t.tracked) {
      // De cadenas: sin ruedas, con torreta y cañón aparte para girarlos
      assert.equal(wheels.size, 0, `${id}: sin ruedas`);
      const names = doc.getRoot().listNodes().map((n) => n.getName());
      assert.ok(names.includes('turret') && names.includes('gun'), `${id}: torreta y cañón`);
      continue;
    }
    assert.equal(wheels.size, t.wheels.length, `${id}: ruedas separadas`);
    t.wheels.forEach((w, i) => {
      const c = wheels.get(i).getCenter(new THREE.Vector3());
      assert.ok(Math.abs(c.z - w.z) < 0.08 && Math.abs(c.y - w.r) < 0.08 && Math.sign(c.x) === Math.sign(w.x), `${id}: rueda ${i} en (${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)})`);
    });
  }
});
