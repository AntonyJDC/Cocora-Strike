// test/vehicleTracks.test.js
// Recorrido de las orugas del tanque (client/js/world/vehicleTracks.js): cerrado, apoyado en el suelo bajo las ruedas,
// por fuera de las ruedas de los extremos y con los eslabones a paso igual.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackPath, TANK_TRACK as T } from '../client/js/world/vehicleTracks.js';

test('oruga: recorrido cerrado que envuelve la rueda guía y la motriz y pisa el suelo', () => {
  const path = trackPath(T);
  const at = { z: 0, y: 0, a: 0 };
  const prev = { ...path.at(path.total - 0.02, at) };
  let ground = 0;
  for (let s = 0; s < path.total; s += 0.02) {
    path.at(s, at);
    assert.ok(Math.hypot(at.z - prev.z, at.y - prev.y) < 0.03, `sin saltos en ${s.toFixed(2)}`);
    assert.ok(at.y >= T.thick / 2 - 1e-6, 'nunca bajo el suelo');
    for (const [z, y, r] of [T.front, T.rear]) assert.ok(Math.hypot(at.z - z, at.y - y) >= r - 0.005, 'por fuera de las ruedas');
    if (at.y < T.thick / 2 + 1e-6) ground++;
    Object.assign(prev, at);
  }
  assert.ok(ground * 0.02 > 3.5, 'el tramo de suelo mide lo que separa las ruedas');
  const zs = path.pts.map((p) => p[0]);
  assert.ok(Math.max(...zs) > T.front[0] + T.front[2] && Math.min(...zs) < T.rear[0] - T.rear[2]);
  // Avanzando, por arriba la cadena va hacia delante (+Z) y por el suelo hacia atrás
  const top = path.at(path.total - 0.5, { z: 0, y: 0, a: 0 });
  assert.ok(Math.cos(top.a) > 0.9, 'arriba, hacia delante');
  const paso = path.total / T.links;
  assert.ok(paso > 0.1 && paso < 0.22, `paso del eslabón ${paso.toFixed(3)} m`);
});
