// Modo Equipos, reanimar (client/js/player/reviveTarget.js): el snapshot dice a quién reanima cada uno; las manos de
// quien reanima van al pecho del compañero caído solo mientras reanima y el otro sigue caído, y su cuerpo de rodillas se
// gira para tener ese pecho delante de la cadera.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { reviveTargetIdOf, reviveChestOf, syncReviveTarget, reviveYawFor, reviveLeanAfterLook } from '../client/js/player/reviveTarget.js';

test('reviveTargetIdOf: el id del compañero, o null (también con los booleanos de servidores anteriores)', () => {
  assert.equal(reviveTargetIdOf('bot_3'), 'bot_3');
  assert.equal(reviveTargetIdOf(7), '7');
  for (const v of [null, undefined, false, true, '', NaN, {}]) assert.equal(reviveTargetIdOf(v), null);
});

/** Quien reanima: guarda lo último que se le dio (copia, como soldierAvatar.setReviveTarget). */
function reviver() {
  return { at: undefined, setReviveTarget(p) { this.at = p ? p.clone() : null; } };
}
function body(x, z, withChest = true) {
  const root = new THREE.Group();
  root.position.set(x, 0, z);
  root.updateMatrixWorld(true);
  const a = { root };
  if (withChest) a.getReviveChest = (out) => out.set(x, 0.38, z + 0.1);
  return a;
}

test('syncReviveTarget: el pecho del caído mientras se le reanima; si no, null', () => {
  const r = reviver();
  assert.equal(syncReviveTarget(r, true, { avatar: body(2, 3), downed: 30 }), true);
  assert.deepEqual(r.at.toArray(), [2, 0.38, 3.1]);
  // Ya revivido, el que reanima dejó de hacerlo, o el compañero se fue / murió del todo (sin entrada)
  assert.equal(syncReviveTarget(r, true, { avatar: body(2, 3), downed: 0 }), false);
  assert.equal(r.at, null);
  r.at = undefined;
  syncReviveTarget(r, false, { avatar: body(2, 3), downed: 30 });
  assert.equal(r.at, null);
  r.at = undefined;
  syncReviveTarget(r, true, null);
  assert.equal(r.at, null);
  // Avatares sin getReviveChest (respaldo): 0.3 m sobre la raíz
  syncReviveTarget(r, true, { avatar: body(-1, 4, false), downed: 30 });
  assert.deepEqual(r.at.toArray(), [-1, 0.3, 4]);
  // Sin avatar o sin setReviveTarget, nada
  assert.equal(syncReviveTarget(r, true, { downed: 30 }), false);
  assert.equal(syncReviveTarget({}, true, { avatar: body(0, 0), downed: 30 }), false);
  assert.equal(reviveChestOf(null, new THREE.Vector3()), null);
});

test('reviveYawFor: el pecho queda delante de la cadera (hipSide a la izquierda) esté donde esté', () => {
  const hip = 0.21;
  for (const [x, z] of [[0, 0.7], [0.8, 0.1], [-0.9, 0.2], [0.1, -0.8], [-0.5, -0.6], [1.5, 1.5]]) {
    const yaw = reviveYawFor(x, z, hip);
    // Punto en el marco del cuerpo girado yaw sobre +Y
    const v = new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
    assert.ok(Math.abs(v.x - hip) < 1e-9, `(${x}, ${z}): x del cuerpo ${v.x}`);
    assert.ok(v.z > 0, `(${x}, ${z}): delante (${v.z})`);
  }
  assert.equal(reviveYawFor(0.02, 0.05, hip), 0, 'encima: sin giro');
  assert.ok(Number.isFinite(reviveYawFor(0.15, 0.05, hip)), 'más cerca que la cadera: sin NaN');
});

test('reviveLeanAfterLook: la inclinación de reanimar descuenta la que ya da la mirada hacia abajo', () => {
  assert.equal(reviveLeanAfterLook(0.55, 0), 0.55);
  assert.equal(reviveLeanAfterLook(0.55, -0.3), 0.55, 'mirando arriba no suma');
  assert.ok(Math.abs(reviveLeanAfterLook(0.55, 0.2) - 0.35) < 1e-12);
  assert.equal(reviveLeanAfterLook(0.55, 0.7), 0, 'mirando al suelo ya inclina de sobra: nada más');
  // Mirada a -1.2 rad con la atenuación de reanimar (0.3 de 0.46·1.2): el total no pasa de la inclinación de reanimar
  const look = 1.2 * 0.46 * 0.3;
  assert.ok(look + reviveLeanAfterLook(0.55, look) <= 0.55 + 1e-12);
});
