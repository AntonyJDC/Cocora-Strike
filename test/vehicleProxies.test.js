// Vehículos aparcados fundidos: misma forma y sitio, menos llamadas, y el modelo de verdad en cuanto pasa algo
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import * as THREE from 'three';

register(new URL('../tools/perf/loader.mjs', import.meta.url));
const { createVehicleProxies } = await import('../client/js/world/vehicleProxies.js');

const paint = new THREE.MeshToonMaterial();
const rubber = new THREE.MeshToonMaterial();
const GEO = { body: new THREE.BoxGeometry(2, 1, 4), gun: new THREE.BoxGeometry(0.6, 0.4, 1.6), wheel: new THREE.CylinderGeometry(0.4, 0.4, 0.3, 10) }; // como los clones de una plantilla
function car() {
  const root = new THREE.Group();
  const body = new THREE.Mesh(GEO.body, paint);
  body.position.y = 1;
  root.add(body);
  const turret = new THREE.Group();
  turret.position.set(0, 1.6, 0);
  turret.add(new THREE.Mesh(GEO.gun, paint));
  root.add(turret);
  for (const [x, z] of [[-1, 1.3], [1, 1.3], [-1, -1.3], [1, -1.3]]) {
    const w = new THREE.Mesh(GEO.wheel, rubber);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.4, z);
    root.add(w);
  }
  root.userData.turret = turret;
  return root;
}

function setup(n) {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  scene.add(group);
  const state = (i) => ({ x: i * 6, y: 0, z: -40, heading: i, speed: 0, steer: 0, tyaw: 0, flags: 0, ammo: [1, 1] });
  const entries = Array.from({ length: n }, (_, i) => {
    const root = car();
    root.position.set(i * 6, 0, -40);
    root.rotation.y = i;
    group.add(root);
    return { id: `v${i}`, root, states: [{ t: 0, ...state(i) }], burnt: false, predicted: null };
  });
  const view = { forEach: (fn) => entries.forEach(fn) };
  const proxies = createVehicleProxies(scene);
  const cam = new THREE.PerspectiveCamera(72, 2, 0.1, 1000);
  let now = 0;
  const run = (ms) => { for (const end = now + ms; now < end; now += 33) proxies.update(view, cam, 390, now); scene.updateMatrixWorld(); };
  const drawn = () => { const l = []; scene.traverseVisible((o) => { if (o.isMesh) l.push(o); }); return l; };
  return { scene, entries, proxies, cam, run, drawn, state };
}
const boxOf = (o) => new THREE.Box3().setFromObject(o, true);

test('aparcados y a unos metros: una malla por material en el mismo sitio, compartida entre los de la misma postura', () => {
  const s = setup(5);
  s.run(1000);
  assert.equal(s.drawn().length, 30, 'recién llegados, con su modelo');
  const before = boxOf(s.entries[3].root);
  s.run(3000);
  assert.equal(s.proxies.active, 5);
  const meshes = s.drawn();
  assert.equal(meshes.length, 10, 'dos materiales por vehículo');
  assert.equal(new Set(meshes.map((m) => m.geometry)).size, 2);
  const box = boxOf(s.proxies.group.children.find((p) => Math.abs(p.matrix.elements[12] - 18) < 1e-6));
  for (const k of ['min', 'max']) for (const a of ['x', 'y', 'z']) assert.ok(Math.abs(box[k][a] - before[k][a]) < 0.02, `${k}.${a}`);
  // Otro fotograma clave con lo mismo no lo despierta
  for (const [i, e] of s.entries.entries()) e.states.push({ t: 500, ...s.state(i), ammo: [1, 1] });
  s.run(40);
  assert.equal(s.proxies.active, 5);
});

test('vuelve el modelo en el mismo fotograma al acercarse, moverse, girar la torreta, pegarle algo, quemarse o en la repetición', () => {
  const s = setup(7);
  s.run(4000);
  assert.equal(s.proxies.active, 7);
  const [near, move, turret, stuck, burnt, replay] = s.entries;
  s.cam.position.set(0, 1, -32);
  s.run(33);
  assert.ok(near.root.visible);
  move.states.push({ t: 900, ...s.state(1), speed: 3 });
  turret.states.push({ t: 900, ...s.state(2), tyaw: 0.4 });
  stuck.root.add(new THREE.Object3D());
  burnt.burnt = true;
  s.proxies.release(replay);
  replay.root.visible = false; // lo esconde la repetición
  s.run(33);
  for (const e of [move, turret, stuck, burnt]) assert.ok(e.root.visible, e.id);
  assert.equal(replay.root.visible, false, 'lo que esconde otro no se toca');
  s.entries.splice(6, 1); // se fue del mapa
  s.run(33);
  assert.ok(s.proxies.active <= 1);
});
