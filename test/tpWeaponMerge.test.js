// Armas de los soldados fundidas y nivel de detalle por tamaño en pantalla
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { register } from 'node:module';

// Los módulos del cliente importan '/shared/…' como en el navegador
register(new URL('../tools/perf/loader.mjs', import.meta.url));
const { mergeHeldWeapon } = await import('../client/js/player/tpWeaponMerge.js');
const { avatarLodLevel, soldierPixels, simplifiedGeometry, syncAvatarLod, prepareAvatarLods, lodGeometry, AVATAR_LOD_PX } = await import('../client/js/player/avatarLod.js');

const box = new THREE.BoxGeometry(0.1, 0.1, 0.1);
const steel = new THREE.MeshToonMaterial();
const glass = new THREE.MeshBasicMaterial();
function rifle() {
  const w = new THREE.Group();
  const parts = new THREE.Group();
  parts.position.z = 0.2;
  w.add(parts);
  const add = (p, mat, x, opts = {}) => { const m = new THREE.Mesh(box, mat); m.position.x = x; m.castShadow = true; Object.assign(m, opts); p.add(m); return m; };
  add(parts, steel, 0.1, { name: 'magazine' });
  add(parts, steel, 0.4);
  add(w, steel, -0.3);
  add(w, glass, 0).userData.isOptic = true;
  add(w, glass, 0.02).userData.isOptic = true;
  const flash = add(w, glass, 1, { visible: false });
  const tip = new THREE.Object3D();
  tip.position.set(0, 0, 0.9);
  parts.add(tip);
  w.userData = { muzzleTip: tip, muzzleFlash: flash, gripPos: new THREE.Vector3(0, 0, 0.1) };
  return w;
}
const bounds = (w) => new THREE.Box3().setFromObject(w);

test('arma de un soldado: una malla por material en el mismo sitio, con su boca y su fogonazo, y compartida entre soldados', () => {
  const ref = rifle();
  const a = mergeHeldWeapon(rifle(), 'rifle');
  const b = mergeHeldWeapon(rifle(), 'rifle');
  const meshes = (w) => { const l = []; w.traverseVisible((o) => { if (o.isMesh) l.push(o); }); return l; };
  assert.equal(meshes(a).length, 2, 'acero y mira');
  assert.deepEqual(bounds(a).min.toArray().map((v) => +v.toFixed(5)), bounds(ref).min.toArray().map((v) => +v.toFixed(5)));
  assert.deepEqual(bounds(a).max.toArray().map((v) => +v.toFixed(5)), bounds(ref).max.toArray().map((v) => +v.toFixed(5)));
  assert.deepEqual(meshes(a).map((m) => m.geometry), meshes(b).map((m) => m.geometry), 'la misma geometría');
  assert.equal(meshes(a).filter((m) => m.userData.isOptic).length, 1);
  assert.ok(meshes(a).every((m) => m.castShadow));
  assert.ok(Math.abs(a.userData.muzzleTip.getWorldPosition(new THREE.Vector3()).z - 1.1) < 1e-6);
  assert.ok(a.userData.muzzleFlash.parent);
  const m2 = rifle();
  assert.equal(mergeHeldWeapon(m2, 'hmg_m2'), m2);
  assert.equal(meshes(m2).length, 5, 'la M2 abre sus patas: sin fundir');
});

test('nivel según los píxeles en pantalla: de cerca siempre entero; con la mira un soldado lejano también', () => {
  const at = (d, fov, h) => avatarLodLevel(soldierPixels(d, fov, h), 0);
  assert.equal(at(8, 72, 1080), 0);
  assert.equal(at(8, 72, 390), 1);
  assert.equal(at(4, 72, 390), 0);
  assert.equal(at(120, 72, 1080), 3);
  assert.equal(at(40, 72, 1080), 2);
  assert.equal(at(120, 8, 1080), 0, 'con una mira de aumento');
  // Histéresis en el borde
  assert.equal(avatarLodLevel(AVATAR_LOD_PX[0] * 1.05, 1), 1);
  assert.equal(avatarLodLevel(AVATAR_LOD_PX[0] * 1.05, 0), 0);
});

test('la malla sencilla usa los mismos vértices (misma piel y textura) con muchos menos triángulos', async () => {
  await MeshoptSimplifier.ready;
  const base = new THREE.TorusKnotGeometry(1, 0.35, 160, 24);
  const g = simplifiedGeometry(base, { ratio: 0.35, error: 0.05 });
  assert.equal(g.attributes.position, base.attributes.position);
  assert.ok(g.index.count < base.index.count * 0.45 && g.index.count > 0);
  assert.ok([...g.index.array].every((i) => i < base.attributes.position.count));
});

test('el nivel se aplica al cuerpo y a las armas (también guardadas) y de cerca vuelve la malla entera; sin guantes ni cuchillo lejos', async () => {
  const { markSharedCocoraResource } = await import('../client/js/world/cocoraAssets.js');
  const shared = markSharedCocoraResource(new THREE.TorusKnotGeometry(1, 0.35, 160, 24));
  const own = new THREE.TorusKnotGeometry(1, 0.3, 160, 24);
  const root = new THREE.Group();
  const mesh = (g, name) => { const m = new THREE.Mesh(g, steel); m.name = name; root.add(m); return m; };
  const [body, gun, sail, gloves, knife] = [mesh(shared, 'char1'), mesh(shared, 'ak'), mesh(own, 'vela'), mesh(box, 'gloveHands'), mesh(box, 'machete')];
  gun.visible = false;
  const avatar = { root, weapons: { fists: knife } };
  prepareAvatarLods(avatar);
  // (los niveles se calculan a ratos: lo que tarde la máquina, no un tiempo fijo)
  for (let i = 0; i < 100 && !lodGeometry(shared, 2); i++) await new Promise((r) => setTimeout(r, 50));
  syncAvatarLod(avatar, 30);
  assert.equal(knife.layers.mask, 1, 'el cuchillo, hasta los 20 px');
  syncAvatarLod(avatar, 15);
  assert.ok(body.geometry.index.count < shared.index.count * 0.3);
  assert.equal(gun.geometry, body.geometry, 'la guardada, también');
  assert.equal(sail.geometry, own, 'la geometría propia de un soldado no se toca');
  assert.equal(gloves.layers.mask + knife.layers.mask, 0);
  syncAvatarLod(avatar, 300);
  assert.equal(body.geometry, shared);
  assert.equal(gun.geometry, shared);
  assert.equal(gloves.layers.mask & knife.layers.mask, 1);
});
