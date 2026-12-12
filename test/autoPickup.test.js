// Móvil: recoger al pasar por encima cuando la casilla está vacía (client/js/core/autoPickup.js) y las opciones del
// panel del arma (client/js/ui/weaponPanel.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_PICKUP_DROPPED_MS, AUTO_PICKUP_EVERY_MS, createAutoPickup, fillsEmptySlot } from '../client/js/core/autoPickup.js';
import { weaponHasOptions, weaponPanelItems } from '../client/js/ui/weaponPanel.js';
import { iconSvg } from '../client/js/ui/icons.js';

const has = (...ids) => Object.fromEntries(ids.map((id) => [id, { unlocked: true }]));
const who = (over = {}) => ({ id: 'yo', x: 0, z: 0, free: true, weapons: has('fists'), sights: {}, suppressorOwned: false, ...over });
const loot = (type, over = {}) => ({ id: `l_${type}`, type, x: 0.5, z: 0, ...over });

test('recoger al pasar: solo armas de un grupo vacío, nunca cambia la que se lleva', () => {
  assert.equal(fillsEmptySlot(loot('rifle'), who()), true);
  assert.equal(fillsEmptySlot(loot('pistol'), who()), true);
  assert.equal(fillsEmptySlot(loot('pistol'), who({ weapons: has('fists', 'rifle') })), true, 'el otro grupo sigue vacío');
  assert.equal(fillsEmptySlot(loot('assault_rifle'), who({ weapons: has('fists', 'rifle') })), false);
  assert.equal(fillsEmptySlot(loot('rifle'), who({ weapons: has('fists', 'rifle') })), false, 'ni la misma');
  assert.equal(fillsEmptySlot(loot('revolver'), who({ weapons: has('pistol') })), false);
  for (const type of ['crate', 'gift', 'melee', 'armor', 'drone_atlas', 'throwable']) assert.equal(fillsEmptySlot(loot(type), who()), false, type);
  assert.equal(fillsEmptySlot(null, who()), false);
});

test('recoger al pasar: miras y silenciador solo si valen para un arma que no tiene', () => {
  const rifle = { weapons: has('fists', 'rifle') };
  assert.equal(fillsEmptySlot(loot('sight_x4'), who()), false, 'sin arma no');
  assert.equal(fillsEmptySlot(loot('sight_x4'), who(rifle)), true);
  assert.equal(fillsEmptySlot(loot('sight_x4'), who({ ...rifle, sights: { red_dot: true } })), false, 'ya lleva una que vale');
  assert.equal(fillsEmptySlot(loot('sight_x4'), who({ weapons: has('pistol') })), false, 'no vale para la pistola');
  assert.equal(fillsEmptySlot(loot('sight_red_dot'), who({ weapons: has('pistol') })), true);
  assert.equal(fillsEmptySlot(loot('suppressor'), who(rifle)), true);
  assert.equal(fillsEmptySlot(loot('suppressor'), who({ ...rifle, suppressorOwned: true })), false);
  assert.equal(fillsEmptySlot(loot('suppressor'), who({ weapons: has('rocket_launcher') })), false);
});

test('recoger al pasar: al alcance de los pies, con las manos libres y un aviso por segundo', () => {
  const a = createAutoPickup();
  assert.equal(a.want(loot('rifle', { x: 3 }), who(), 0), false, 'lejos');
  assert.equal(a.want(loot('rifle'), who({ free: false }), 0), false, 'curándose, nadando, en un vehículo…');
  assert.equal(a.want(loot('rifle'), who(), 0), true);
  for (let t = 16; t < AUTO_PICKUP_EVERY_MS; t += 16) assert.equal(a.want(loot('rifle'), who(), t), false);
  assert.equal(a.want(loot('rifle'), who(), AUTO_PICKUP_EVERY_MS), true, 'el servidor no contestó: otra vez');
  assert.equal(a.want(loot('pistol'), who(), 20), true, 'otro objeto tiene su propia cuenta');
});

test('recoger al pasar: lo que acabas de soltar no vuelve solo a la mano', () => {
  const a = createAutoPickup();
  const mine = loot('rifle', { droppedBy: 'yo' });
  assert.equal(a.want(mine, who(), 1000), false);
  assert.equal(a.want(mine, who(), 1000 + AUTO_PICKUP_DROPPED_MS - 1), false);
  assert.equal(a.want(mine, who(), 1000 + AUTO_PICKUP_DROPPED_MS), true);
  assert.equal(a.want(loot('smg', { droppedBy: 'otro' }), who(), 1000), true, 'lo de otro, sí');
});

test('panel del arma: solo lo que se puede hacer, con la mira montada marcada', () => {
  const ak = { equipped: 'rifle', sights: { red_dot: true, x4: true, night: false }, suppressorOwned: true, suppressorOn: false };
  const items = weaponPanelItems(ak, { sight: 'x4', canDrop: true });
  assert.deepEqual(items.map((i) => i.id || i.act), ['iron', 'red_dot', 'x4', 'suppressor', 'drop']);
  assert.deepEqual(items.filter((i) => i.on).map((i) => i.id || i.act), ['x4']);
  for (const i of items) assert.ok(iconSvg(i.icon), i.icon);
  assert.equal(weaponHasOptions(ak), true);
  // Pistola con miras que no le valen: solo soltarla, y sin marca en la ranura
  const gun = { equipped: 'revolver', sights: { x4: true }, suppressorOwned: false };
  assert.deepEqual(weaponPanelItems(gun, { sight: 'iron', canDrop: true }).map((i) => i.act), ['drop']);
  assert.equal(weaponHasOptions(gun), false);
  assert.deepEqual(weaponPanelItems({ equipped: 'fists' }, { sight: 'iron', canDrop: false }), [], 'con el machete no se abre');
});
