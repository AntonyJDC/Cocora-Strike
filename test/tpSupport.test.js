// Mano de apoyo de las armas largas en tercera persona (client/js/player/tpSupport.js, lo que usa soldierAvatar.js en
// el paso 5 de animate): la medida se comparte entre los clones del mismo modelo, una medida mala no se guarda, y el
// apoyo retrocedido por el cañón cae en la panza del guardamanos también con el arma dentro de un padre escalado y girado
// (el avatar: escala del modelo, mano girada).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { tpStockOf, tpSupportOf, tpSupportKey, tpSupportCached, tpSupportTarget, supportBotAt, tpSupportWarmTasks, SUPPORT_PALM_BELOW, stepReloadHandMix, reloadHandOnForend, RELOAD_HAND_OUT } from '../client/js/player/tpSupport.js';

function gun() {
  const g = new THREE.Group();
  const add = (w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial()); m.position.set(x, y, z); g.add(m); };
  add(0.05, 0.07, 0.32, 0, 0.0, 0.05); // cajón z [-0.11, 0.21], panza -0.035
  add(0.03, 0.14, 0.08, 0, -0.1, 0.15); // cargador z [0.11, 0.19], hasta -0.17
  add(0.045, 0.05, 0.3, 0, 0.005, 0.36); // guardamanos z [0.21, 0.51], panza -0.02
  add(0.015, 0.015, 0.16, 0, 0.01, 0.58); // cañón hasta 0.66
  const tip = new THREE.Object3D();
  tip.position.set(0, 0.01, 0.66);
  g.add(tip);
  g.userData.muzzleTip = tip;
  return g;
}

test('tpSupportOf: los clones comparten la medida (clave ranura + geometría) y se guardan datos sueltos', () => {
  const a = gun();
  const b = a.clone();
  assert.equal(tpSupportKey(a, 'assault_rifle'), tpSupportKey(b, 'assault_rifle'));
  assert.notEqual(tpSupportKey(a, 'assault_rifle'), tpSupportKey(a, 'rifle'));
  assert.equal(tpSupportKey(new THREE.Group(), 'rifle'), null);
  const sa = tpSupportOf(a, 'assault_rifle');
  assert.ok(sa);
  assert.ok(tpSupportCached(tpSupportKey(a, 'assault_rifle')));
  assert.equal(tpSupportOf(b, 'assault_rifle'), sa, 'el clon usa la misma medida');
  assert.equal(tpSupportOf(a, 'assault_rifle'), sa);
  // Solo números y una copia de la panza: nada del arma (ni funciones que la retengan)
  assert.ok(sa.bot instanceof Float32Array);
  for (const v of Object.values(sa)) assert.ok(typeof v === 'number' || v instanceof Float32Array);
  assert.equal(a.userData.tpSupport, undefined, 'nada en userData (clone() lo copia por JSON)');
  assert.ok(Math.abs(supportBotAt(sa, sa.z) + 0.02) < 0.004, `panza en el apoyo ${supportBotAt(sa, sa.z)}`);
});

test('tpSupportOf: una medida sin panza bajo el apoyo no se guarda', () => {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.6), new THREE.MeshBasicMaterial());
  m.position.set(0.2, 0, 0.3); // fuera de los rayos (x = -0.02..0.02): no hay panza en ningún z
  g.add(m);
  assert.equal(tpSupportOf(g, 'smg'), null);
  assert.equal(tpSupportCached(tpSupportKey(g, 'smg')), false);
});

/** Arma dentro de un padre escalado y girado (el avatar) y un hombro a `far` m del apoyo, detrás y a la izquierda. */
function scene(scale) {
  const parent = new THREE.Group();
  parent.position.set(4, 1, -2);
  parent.rotation.set(0.3, -0.7, 0.2);
  parent.scale.setScalar(scale);
  const w = gun();
  w.position.set(0.1, 0.2, 0.05);
  w.rotation.set(-0.1, 0.4, 0);
  parent.add(w);
  parent.updateMatrixWorld(true);
  return w;
}

for (const scale of [1, 1.7]) {
  test(`tpSupportTarget: el apoyo retrocede por el cañón y queda en la panza (padre a escala ${scale})`, () => {
    const w = scene(scale);
    const sup = tpSupportOf(w, 'assault_rifle');
    const palm = new THREE.Vector3(0, 0, 0);
    const near = new THREE.Vector3();
    tpSupportTarget(sup, w, palm, null, 0, near);
    const loc = w.worldToLocal(near.clone());
    assert.ok(Math.abs(loc.z - sup.z) < 1e-6 && Math.abs(loc.y - sup.y) < 1e-6, 'sin hombro: el punto medido');
    // Hombro atrás y fuera del arma: llega a un punto intermedio del guardamanos
    const shoulder = w.localToWorld(new THREE.Vector3(-0.18, 0.12, -0.1));
    const back = (sup.z - sup.backZ) / 2;
    const reach = shoulder.distanceTo(w.localToWorld(new THREE.Vector3(0, sup.y, sup.z - back)));
    const out = new THREE.Vector3();
    const t = tpSupportTarget(sup, w, palm, shoulder, reach, out);
    assert.ok(t < 0 && t >= sup.backZ - sup.z - 1e-6, `retrocede dentro del tramo: ${t}`);
    const l = w.worldToLocal(out.clone());
    assert.ok(Math.abs(l.x) < 1e-6, `en el plano del arma: ${l.x}`);
    assert.ok(Math.abs(l.z - (sup.z + t)) < 1e-6, `z del arma: ${l.z} vs ${sup.z + t}`);
    assert.ok(Math.abs(l.y - (supportBotAt(sup, l.z) - SUPPORT_PALM_BELOW)) < 1e-6, `bajo la panza: ${l.y}`);
    // Retrocede lo mismo en metros del arma a cualquier escala (unos 'back' m, salvo la diferencia de altura)
    assert.ok(Math.abs(-t - back) < 0.01, `retroceso ${-t} ≈ ${back}`);
    // Sin pasarse del tope: con un brazo cortísimo se queda en backZ
    const t2 = tpSupportTarget(sup, w, palm, shoulder, 0.01, out);
    assert.ok(Math.abs(sup.z + t2 - sup.backZ) < 1e-6, `tope en backZ: ${sup.z + t2} vs ${sup.backZ}`);
    // La palma se resta en el mundo
    const palm2 = new THREE.Vector3(0.01, -0.02, 0.03);
    const out2 = new THREE.Vector3();
    tpSupportTarget(sup, w, palm2, null, 0, out2);
    assert.ok(out2.clone().add(palm2).distanceTo(near) < 1e-9);
  });
}

test('tpSupportWarmTasks: una medida por arma larga aún sin medir, con las piezas como estaban al pedirla', () => {
  const rifle = gun();
  const extra = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.3, 0.02), new THREE.MeshBasicMaterial());
  extra.position.set(0, -0.2, 0.4); // pieza oculta bajo el guardamanos (no cuenta en la medida)
  extra.visible = false;
  rifle.add(extra);
  const weapons = { pistol: gun(), sniper: rifle };
  const tasks = tpSupportWarmTasks(weapons);
  assert.equal(tasks.length, 1, 'solo el arma larga');
  extra.visible = true; // el calentamiento hace visible todo después de pedirlas
  tasks[0]();
  assert.equal(extra.visible, true, 'vuelve como estaba');
  const s = tpSupportOf(rifle, 'sniper');
  assert.ok(s && Math.abs(supportBotAt(s, s.z) + 0.02) < 0.004, `medida sin la pieza oculta: ${s && supportBotAt(s, s.z)}`);
  assert.equal(tpSupportWarmTasks(weapons).length, 0, 'ya medida');
  assert.equal(tpSupportWarmTasks({ sniper: rifle.clone() }).length, 0, 'un clon del mismo modelo, tampoco');
});

test('stepReloadHandMix: la mano entra y sale de la recarga sin saltos; al cambiar de arma empieza de 0', () => {
  assert.equal(stepReloadHandMix(0, 0, 1 / 60, true), 0, 'al empezar, en su apoyo');
  assert.equal(stepReloadHandMix(0, 1, 1 / 60, true), 0, 'al acabar, en su apoyo');
  assert.equal(stepReloadHandMix(0, 0.5, 1 / 60, true), 1, 'a media recarga, la coreografía');
  // Sin saltos a lo largo del progreso (recarga de 2.5 s a 60 fps)
  let prev = 0;
  for (let p = 0; p <= 1; p += 1 / 150) {
    const m = stepReloadHandMix(prev, p, 1 / 60, true);
    assert.ok(Math.abs(m - prev) < 0.12, `salto en ${p}`);
    prev = m;
  }
  // Recarga cortada: sale en 1/RELOAD_HAND_OUT s
  let m = 1;
  for (let i = 0; i < 5; i++) m = stepReloadHandMix(m, -1, 1 / 60, true);
  assert.ok(m > 0 && m < 1);
  for (let i = 0; i < Math.ceil(60 / RELOAD_HAND_OUT); i++) m = stepReloadHandMix(m, -1, 1 / 60, true);
  assert.equal(m, 0);
  // Otra arma a media recarga: no se sale hacia el punto de la anterior
  assert.equal(stepReloadHandMix(1, -1, 1 / 60, false), 0);
  // Los dedos siguen a la mano (agarre del guardamanos con la mano sobre todo en su apoyo)
  assert.equal(reloadHandOnForend(0.2), true);
  assert.equal(reloadHandOnForend(0.8), false);
});

test('tpStockOf: culata (final de atrás y su altura media) medida una vez y compartida por los clones', () => {
  const a = gun();
  // Culata: z [-0.33, -0.11], de y -0.06 a 0.02 (la parte de atrás, más baja que el cajón)
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.08, 0.22), new THREE.MeshBasicMaterial());
  stock.position.set(0, -0.02, -0.22);
  a.add(stock);
  // Una mira y un fogonazo más atrás no cuentan
  const optic = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.1), new THREE.MeshBasicMaterial());
  optic.position.set(0, 0.1, -0.4);
  optic.userData.isOptic = true;
  a.add(optic);
  const s = tpStockOf(a, 'rifle');
  assert.ok(Math.abs(s.z + 0.33) < 1e-6, `atrás ${s.z}`);
  assert.ok(Math.abs(s.y + 0.02) < 1e-6, `altura media ${s.y}`);
  const b = a.clone();
  assert.equal(tpStockOf(b, 'rifle'), s, 'el clon usa la misma medida');
  assert.equal(tpStockOf(new THREE.Group(), 'rifle'), null, 'sin mallas, sin culata');
});
