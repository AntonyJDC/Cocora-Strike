// Armas guardadas en el cuerpo en tercera persona (client/js/player/tpHolster.js): qué va en cada sitio, cuándo se ve y
// que el mismo modelo pasa del puño a su sitio y vuelve sin copias
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WEAPONS } from '../shared/config.js';
import { HOLSTER_SPOT_OF, HOLSTER_ORDER, holsterSpotOf, pickHolstered, holsterShown, createHolsterRig, syncHolsters, hugProfile } from '../client/js/player/tpHolster.js';

const want = () => ({ back: null, thigh: null, belt: null });
const ownsOf = (...ids) => (id) => ids.includes(id);

test('tpHolster: cada arma tiene su sitio (larga y pesada a la espalda, pistola al muslo, machete al cinto)', () => {
  for (const id of Object.keys(WEAPONS)) assert.ok(id in HOLSTER_SPOT_OF, `sin sitio: ${id}`);
  for (const id of ['smg', 'assault_rifle', 'rifle', 'shotgun', 'sniper', 'lmg_m60', 'hmg_m2', 'rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco']) assert.equal(holsterSpotOf(id), 'back', id);
  assert.equal(holsterSpotOf('pistol'), 'thigh');
  assert.equal(holsterSpotOf('revolver'), 'thigh');
  assert.equal(holsterSpotOf('fists'), 'belt');
  assert.equal(holsterSpotOf('throwable'), null, 'los explosivos van en el chaleco');
  for (const id of HOLSTER_ORDER) assert.ok(holsterSpotOf(id), id);
});

test('tpHolster: se guarda lo que se lleva y no está en la mano (el machete siempre), una por sitio', () => {
  const w = want();
  assert.deepEqual(pickHolstered(ownsOf('assault_rifle', 'pistol'), 'assault_rifle', w), { back: null, thigh: 'pistol', belt: 'fists' });
  assert.deepEqual(pickHolstered(ownsOf('assault_rifle', 'pistol'), 'pistol', w), { back: 'assault_rifle', thigh: null, belt: 'fists' });
  assert.deepEqual(pickHolstered(ownsOf('assault_rifle', 'pistol'), 'fists', w), { back: 'assault_rifle', thigh: 'pistol', belt: null });
  assert.deepEqual(pickHolstered(ownsOf('assault_rifle', 'pistol'), 'throwable', w), { back: 'assault_rifle', thigh: 'pistol', belt: 'fists' });
  assert.deepEqual(pickHolstered(ownsOf(), 'fists', w), { back: null, thigh: null, belt: null }, 'sin nada más');
  assert.equal(pickHolstered(ownsOf('rocket_launcher', 'rifle'), 'fists', w).back, 'rifle', 'una por sitio, por orden');
  assert.equal(pickHolstered(ownsOf('rocket_launcher', 'rifle'), 'rifle', w).back, 'rocket_launcher');
  const out = want();
  assert.equal(pickHolstered(ownsOf('smg'), 'fists', out), out, 'sin asignar');
});

test('tpHolster: cuándo se ve cada sitio', () => {
  const s = { seated: false, parachute: false, far: false, faded: false };
  for (const spot of ['back', 'thigh', 'belt']) assert.equal(holsterShown(spot, s), true);
  assert.equal(holsterShown('back', { ...s, seated: true }), false, 'sentado, la espalda atravesaría el respaldo');
  assert.equal(holsterShown('thigh', { ...s, seated: true }), true);
  assert.equal(holsterShown('back', { ...s, parachute: true }), false, 'con el arnés del paracaídas');
  for (const spot of ['back', 'thigh', 'belt']) {
    assert.equal(holsterShown(spot, { ...s, far: true }), false, 'lejos no se dibuja');
    assert.equal(holsterShown(spot, { ...s, faded: true }), false, 'con la cámara pegada (cuerpo transparente)');
  }
});

test('tpHolster: el mismo modelo pasa del puño a su sitio y vuelve (sin copias), con escala de metros', () => {
  const bone = (name, scale) => { const b = new THREE.Bone(); b.name = name; b.scale.setScalar(scale); return b; };
  const root = new THREE.Group();
  const bones = new Map();
  for (const n of ['Spine01', 'RightUpLeg', 'Hips']) { const b = bone(n, 0.01); bones.set(n, b); root.add(b); }
  const fit = {};
  for (const [spot, b] of [['back', 'Spine01'], ['thigh', 'RightUpLeg'], ['belt', 'Hips']]) fit[spot] = { bone: b, pos: new THREE.Vector3(1, 2, 3), quat: new THREE.Quaternion() };
  const rig = createHolsterRig(fit, bones);
  root.updateMatrixWorld(true);
  const ws = rig.groups.back.getWorldScale(new THREE.Vector3()).x;
  assert.ok(Math.abs(ws - 1) < 1e-9, `escala en metros (${ws})`);
  const mount = new THREE.Group();
  root.add(mount);
  const gun = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.8))); g.children[0].position.z = 0.2; return g; };
  const weapons = { assault_rifle: gun(), pistol: gun(), fists: gun() };
  for (const w of Object.values(weapons)) mount.add(w);
  const w = want();
  pickHolstered(ownsOf('assault_rifle', 'pistol'), 'pistol', w);
  syncHolsters(rig, weapons, mount, w, 'pistol');
  assert.equal(weapons.assault_rifle.parent, rig.groups.back);
  assert.equal(weapons.fists.parent, rig.groups.belt);
  assert.equal(weapons.pistol.parent, mount, 'la de la mano sigue en el puño');
  assert.equal(weapons.assault_rifle.visible, true);
  assert.ok(Math.abs(weapons.assault_rifle.position.z + 0.2) < 1e-6, 'a la espalda, centrada');
  // Cambio a la carabina: sale de la espalda al puño y la pistola va al muslo
  weapons.assault_rifle.position.set(9, 9, 9);
  pickHolstered(ownsOf('assault_rifle', 'pistol'), 'assault_rifle', w);
  syncHolsters(rig, weapons, mount, w, 'assault_rifle');
  assert.equal(weapons.assault_rifle.parent, mount);
  assert.equal(weapons.assault_rifle.visible, true, 'la de la mano se ve');
  assert.equal(weapons.pistol.parent, rig.groups.thigh);
  assert.equal(weapons.pistol.visible, true);
  assert.equal(rig.groups.back.children.length, 0);
  // La que deja de llevarse vuelve al puño oculta
  pickHolstered(ownsOf('assault_rifle'), 'assault_rifle', w);
  syncHolsters(rig, weapons, mount, w, 'assault_rifle');
  assert.equal(weapons.pistol.parent, mount);
  assert.equal(weapons.pistol.visible, false);
  assert.equal(createHolsterRig(null, bones), null);
});

test('tpHolster: el arma guardada sigue el perfil del cuerpo sin atravesarlo y sin dejar hueco de más', () => {
  // Un muslo que se estrecha hacia abajo: la recta se apoya en la cadera y baja con él
  const leg = [[0, 0.2], [0.1, 0.18], [0.2, 0.16], [0.3, 0.14], [0.4, 0.12]];
  const a = hugProfile(leg);
  for (const [t, e] of leg) assert.ok(a.at0 + a.slope * t >= e - 1e-9, `atraviesa en ${t}`);
  assert.ok(Math.abs(a.slope + 0.2) < 0.03, `pendiente ${a.slope}`);
  // Una mochila que sobresale en medio: se apoya en ella
  const pack = [[-0.4, 0.1], [-0.2, 0.12], [0, 0.25], [0.2, 0.12], [0.4, 0.1]];
  const b = hugProfile(pack);
  for (const [t, e] of pack) assert.ok(b.at0 + b.slope * t >= e - 1e-9);
  assert.ok(Math.abs(b.slope) < 0.05 && Math.abs(b.at0 - 0.25) < 0.01);
  // Nunca más inclinada que el límite, y sin puntos no hay sitio
  assert.ok(Math.abs(hugProfile([[0, 0], [0.1, 1]]).slope) <= 0.4 + 1e-9);
  assert.equal(hugProfile([]), null);
});
