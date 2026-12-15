// Battle Royale: la zona no cuenta mientras quede alguien en el avión o cayendo
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE, STORM_PHASES } from '../shared/mapData.js';

test('la primera espera empieza cuando aterriza el último y ya no se frena', () => {
  const room = new GameRoom({ emit() {}, to: () => ({ emit() {} }) });
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h', emit() {} }, 'h');
  room.startGame({});
  const wait = STORM_PHASES[0].waitSec;
  const p = room.players.get('h');
  for (const state of [PLAYER_STATE.PLANE, PLAYER_STATE.SKYDIVING, PLAYER_STATE.PARACHUTING]) {
    p.state = state;
    room.updateStorm(5);
    assert.equal(room.storm.timer, wait, state);
  }
  for (const o of room.players.values()) o.state = PLAYER_STATE.GROUND;
  room.updateStorm(5);
  assert.equal(room.storm.timer, wait - 5);
  p.state = PLAYER_STATE.PARACHUTING;
  room.updateStorm(5);
  assert.equal(room.storm.timer, wait - 10);
});
