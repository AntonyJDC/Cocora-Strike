// Repetición al morir: la grabadora guarda lo dibujado de cada jugador (acotado en tiempo y ritmo), interpola entre
// fotogramas y la línea de tiempo frena en cámara lenta alrededor de la muerte
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReplayRecorder, killcamTimeline, povAim, KILLCAM_LEAD_S, REPLAY_HISTORY_S, REPLAY_HZ } from '../client/js/player/replayRecorder.js';
import { DEATH_SCREEN_MS, DEATH_CUT_MS } from '../client/js/ui/deathScreen.js';

test('graba a ritmo acotado e interpola posición y giro', () => {
  const r = createReplayRecorder();
  r.record('a', 0, { x: 0, z: 0, yaw: 3.0, mode: 'walk' }, { name: 'A' });
  r.record('a', 5, { x: 99 }); // demasiado pronto: se ignora
  r.record('a', 100, { x: 10, z: 2, yaw: -3.0, mode: 'sprint' });
  assert.deepEqual(r.range('a'), [0, 100]);
  assert.equal(r.info('a').name, 'A');
  const f = r.makeFrame();
  assert.ok(r.sample('a', 50, f));
  assert.equal(f.x, 5);
  assert.equal(f.z, 1);
  assert.equal(f.mode, 'walk'); // lo discreto, del anterior
  assert.ok(Math.abs(Math.abs(f.yaw) - Math.PI) < 0.01); // gira por el camino corto
  r.sample('a', 500, f);
  assert.equal(f.x, 10); // después del último, se queda ahí
  assert.equal(r.sample('nadie', 0, f), false);
});

test('el anillo guarda solo los últimos segundos', () => {
  const r = createReplayRecorder();
  const step = 1000 / REPLAY_HZ;
  for (let i = 0; i < REPLAY_HZ * 40; i++) r.record('a', i * step, { x: i });
  const [first, last] = r.range('a');
  assert.ok(last - first <= (REPLAY_HISTORY_S + 0.3) * 1000);
  assert.ok(last - first >= REPLAY_HISTORY_S * 1000 - step);
});

test('a pocos FPS el historial también se corta por tiempo', () => {
  const r = createReplayRecorder();
  for (let i = 0; i < 100; i++) r.record('a', i * 1000, { x: i });
  const [first, last] = r.range('a');
  assert.ok(last - first <= REPLAY_HISTORY_S * 1000);
});

test('no interpola un teletransporte', () => {
  const r = createReplayRecorder();
  r.record('a', 0, { x: 0 });
  r.record('a', 100, { x: 300 });
  const f = r.makeFrame();
  r.sample('a', 60, f);
  assert.equal(f.x, 0);
});

test('disparos por tramo y olvido', () => {
  const r = createReplayRecorder();
  r.recordShot(100, { shooterId: 'k', weapon: 'ak' });
  r.recordShot(200, { shooterId: 'k', weapon: 'ak' });
  assert.equal(r.shotsBetween(100, 300).length, 1);
  assert.equal(r.shotsBetween(0, 300).length, 2);
  r.record('a', 0, {});
  r.forget('a');
  assert.equal(r.range('a'), null);
});

test('línea de tiempo: los 10 s antes de la muerte, cámara lenta y remate', () => {
  const tl = killcamTimeline(30000, 0);
  assert.equal(tl.start, 30000 - KILLCAM_LEAD_S * 1000);
  assert.equal(tl.speedAt(tl.start), 1);
  assert.equal(tl.phaseAt(tl.start), 'lead');
  assert.equal(tl.phaseAt(30000), 'slow');
  assert.ok(tl.speedAt(30000) < 0.4);
  assert.equal(tl.phaseAt(tl.end - 1), 'tail');
  assert.ok(tl.end > 30000);
  // Con poca grabación empieza donde empieza la grabación
  assert.equal(killcamTimeline(30000, 29000).start, 29000);
  // Dura unos segundos reales, y lo que falta por ver no se sale de la historia grabada
  let rt = tl.start, real = 0;
  const waited = DEATH_SCREEN_MS + DEATH_CUT_MS; // la pantalla de eliminado va antes
  while (rt < tl.end) {
    rt += 16 * tl.speedAt(rt);
    real += 16;
    const oldestKept = 30000 + waited + real - REPLAY_HISTORY_S * 1000;
    assert.ok(rt >= oldestKept, `a los ${real} ms ya se pisó lo que se está viendo`);
  }
  assert.ok(real > 10000 && real < 15000, `dura ${real} ms`);
});

test('vista del asesino: sigue su mirada y al disparar se alinea con la bala', () => {
  const eye = { x: 0, y: 1.6, z: 0 };
  const shots = [{ t: 1000, endPoint: { x: 10, y: 11.6, z: 0 } }];
  const out = {};
  povAim(0.2, 0, eye, shots, 5000, out); // lejos del disparo: lo grabado
  assert.deepEqual(out, { yaw: 0.2, pitch: 0 });
  povAim(0.2, 0, eye, shots, 1000, out); // en el disparo: hacia donde dio
  assert.ok(Math.abs(out.yaw - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(out.pitch - Math.PI / 4) < 1e-9);
});

test('vehículos: alabeo, dirección y rotor se interpolan; vehículo y asiento del jugador se conservan', () => {
  const r = createReplayRecorder();
  r.record('veh:1', 0, { x: 0, roll: 0, steer: -0.4, rotor: 0 }, { vehicleType: 'moto', vehicleId: '1' });
  r.record('veh:1', 100, { x: 4, roll: 0.2, steer: 0.4, rotor: 1 });
  r.record('p', 0, { veh: '1', seat: 0 });
  const f = r.makeFrame();
  r.sample('veh:1', 50, f);
  assert.equal(f.x, 2);
  assert.ok(Math.abs(f.roll - 0.1) < 1e-9);
  assert.ok(Math.abs(f.steer) < 1e-9);
  assert.equal(f.rotor, 0.5);
  r.sample('p', 0, f);
  assert.equal(f.veh, '1');
  assert.equal(f.seat, 0);
  assert.deepEqual(r.idsWithPrefix('veh:'), ['veh:1']);
});

test('sucesos por tramo y limpieza de pistas viejas', () => {
  const r = createReplayRecorder();
  r.recordEvent(100, { kind: 'explosion', data: { x: 1 } });
  assert.equal(r.eventsBetween(0, 200)[0].data.x, 1);
  assert.equal(r.eventsBetween(100, 200).length, 0);
  r.record('prj:1', 0, { x: 0 });
  const later = REPLAY_HISTORY_S * 1000 + 4000;
  r.record('a', later, { x: 0 });
  r.prune(later);
  assert.equal(r.range('prj:1'), null);
  assert.ok(r.range('a'));
});
