// test/pingMeter.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPingMeter, pingLevel, PING_EVERY_MS, PING_LOST_MS } from '../client/js/net/pingMeter.js';

function rig() {
  let now = 0;
  let online = true;
  const asked = [];
  const shown = [];
  const meter = createPingMeter({
    clock: () => now,
    send: (reply) => {
      if (online) asked.push(reply);
      return online;
    },
    onUpdate: (ms, level) => shown.push([ms, level])
  });
  return {
    asked,
    shown,
    tick: (ms) => { now += ms; meter.tick(); },
    /** Pregunta y la respuesta llega `ms` después. */
    ask(ms) { now += PING_EVERY_MS; meter.tick(); now += ms; asked.at(-1)(); },
    net: (v) => { online = v; }
  };
}

test('ping: pregunta cada dos segundos y enseña la menor de las últimas, sin bailar por un mensaje suelto', () => {
  const r = rig();
  r.ask(20);
  assert.deepEqual(r.shown.at(-1), [20, 'good']);
  r.ask(24);
  r.ask(300);
  assert.deepEqual(r.shown.at(-1), [20, 'good'], 'un pico aislado no cambia la cifra');
  r.ask(290);
  r.ask(280);
  assert.deepEqual(r.shown.at(-1), [280, 'bad'], 'si sigue, sí');
  const n = r.asked.length;
  r.tick(500);
  assert.equal(r.asked.length, n, 'no pregunta antes de tiempo');
});

test('ping: sin respuesta la cifra va subiendo, y una respuesta muy vieja no cuenta', () => {
  const r = rig();
  r.ask(20);
  r.tick(PING_EVERY_MS);
  const old = r.asked.at(-1);
  r.tick(500);
  assert.deepEqual(r.shown.at(-1), [20, 'good'], 'todavía puede llegar');
  r.tick(1000);
  assert.deepEqual(r.shown.at(-1), [1500, 'bad']);
  r.tick(PING_LOST_MS);
  const n = r.shown.length;
  old();
  assert.equal(r.shown.length, n);
  r.asked.at(-1)();
  assert.equal(r.shown.length, n + 1, 'y vuelve a preguntar');
});

test('ping: sin conexión no hay cifra, y al volver empieza de cero', () => {
  const r = rig();
  r.ask(20);
  r.net(false);
  r.tick(PING_EVERY_MS);
  assert.deepEqual(r.shown.at(-1), [null, 'bad']);
  r.net(true);
  r.ask(90);
  assert.deepEqual(r.shown.at(-1), [90, 'ok']);
  assert.equal(pingLevel(60), 'good');
});
