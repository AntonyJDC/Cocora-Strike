// Escopeta y M249 en tercera persona (tpCarry.js): la culata va en el hueco del hombro al apuntar y en guardia, así el
// arma queda lo más pegada al cuerpo posible y la mano izquierda llega a la bomba (el modelo la trae ~10 cm más adelante
// que una 870 de verdad) y al guardamanos de la M249; antes se acercaban con un punto fijo por arma (RIFLE_HOLD_BY_WEAPON).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { carryPoseOf, carryClassOf } from '../client/js/player/tpCarry.js';

const src = fs.readFileSync(new URL('../client/js/player/soldierAvatar.js', import.meta.url), 'utf8');

test('escopeta y M249: la culata al hombro (medida en la malla) al apuntar; la escopeta también en guardia', () => {
  assert.equal(carryPoseOf(carryClassOf('shotgun'), 'aim').sh, 1);
  assert.equal(carryPoseOf(carryClassOf('shotgun'), 'ready').sh, 1);
  assert.equal(carryPoseOf(carryClassOf('lmg_m60'), 'aim').sh, 1);
  assert.ok(carryPoseOf(carryClassOf('lmg_m60'), 'ready').sh > 0, 'la M249 en guardia, entre la cadera y el hombro');
  assert.match(src, /tpStockOf\(weapon, st\.activeWeapon\)/, 'la culata se mide en el modelo (tpSupport.tpStockOf)');
  assert.doesNotMatch(src, /RIFLE_HOLD_BY_WEAPON/);
});
