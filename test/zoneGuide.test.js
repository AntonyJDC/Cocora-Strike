// test/zoneGuide.test.js
// Línea del minimapa hasta la zona: borde más cercano y metros (client/js/ui/zoneGuide.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { zoneGuide } from '../client/js/ui/zoneGuide.js';
import { GameRoom } from '../server/gameRoom.js';
import { WorldTickDecoder } from '../shared/snapshotCodec.js';
import { STORM_STATE } from '../shared/config.js';

const closing = { state: STORM_STATE.SHRINKING, centerX: 0, centerZ: 0, radius: 300, targetRadius: 100, targetCenterX: 50, targetCenterZ: 0 };

test('zona cerrándose: línea al borde de donde va a quedar, no de donde está ahora', () => {
  assert.deepEqual({ ...zoneGuide(closing, 250, 0) }, { x: 150, z: 0, dist: 100 });
  assert.equal(zoneGuide(closing, 120, 0), null, 'ya dentro del círculo blanco');
  const last = { ...closing, targetRadius: 0 };
  assert.deepEqual({ ...zoneGuide(last, 50, 30) }, { x: 50, z: 0, dist: 30 }, 'la última fase termina en un punto');
});

test('zona en espera: solo si está fuera de ella; sin zona, nada', () => {
  const waiting = { ...closing, state: STORM_STATE.WAITING };
  assert.equal(zoneGuide(waiting, 250, 0), null);
  assert.equal(zoneGuide(waiting, 0, 320).dist, 20);
  // Equipos: el centro no se mueve (no viaja) y la zona cerrada conserva su radio
  const team = { state: STORM_STATE.SHRINKING, centerX: 10, centerZ: 0, radius: 60, targetRadius: 20 };
  assert.equal(zoneGuide(team, 50, 0).dist, 20);
  assert.equal(zoneGuide({ ...team, state: STORM_STATE.CLOSED, radius: 20 }, 50, 0).dist, 20);
  assert.equal(zoneGuide({ ...closing, state: STORM_STATE.CLOSED, radius: 0 }, 50, 30), null);
  assert.equal(zoneGuide(null, 0, 0), null);
});

test('el servidor manda el centro final mientras se cierra, y la línea acaba justo en el borde definitivo', () => {
  const ticks = [];
  const io = { emit: (name, data) => { if (name === 'world_tick') ticks.push(data); }, to: () => io, volatile: null };
  io.volatile = io;
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'a', emit() {}, join() {} }, 'Ana');
  room.startGame({ autoFillBots: false, botCount: 2 });
  const decoder = new WorldTickDecoder();
  const run = (n) => {
    let snap = null;
    for (let i = 0; i < n; i++) room.tick();
    for (const t of ticks.splice(0)) snap = decoder.decode(t) || snap;
    return snap;
  };
  assert.equal(run(10).storm.targetCenterX, undefined, 'en la espera aún no se ha elegido');
  room.storm.dropDone = true; // como si ya hubieran aterrizado todos (server/room/storm.js)
  room.storm.timer = 0.01;
  const { storm } = run(12);
  assert.equal(storm.state, STORM_STATE.SHRINKING);
  assert.ok(Math.abs(storm.targetCenterX - room.storm.targetCenterX) < 0.06);
  const g = { ...zoneGuide(storm, 315, 315) };
  room.storm.timer = 0.01;
  run(2);
  const edge = Math.hypot(g.x - room.storm.centerX, g.z - room.storm.centerZ);
  assert.ok(Math.abs(edge - room.storm.radius) < 0.2, `${edge} frente a ${room.storm.radius}`);
});
