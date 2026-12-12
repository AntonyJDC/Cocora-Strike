// Página oculta, visible otra vez y cerrada (client/js/net/pageLifecycle.js): el teléfono congela la pestaña al
// cambiar de aplicación; al volver se reconecta ya si hace falta, y al cerrar el servidor saca al jugador al momento
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installPageLifecycle } from '../client/js/net/pageLifecycle.js';

function fakes({ connected = true, active = true } = {}) {
  const make = () => {
    const l = new Map();
    return {
      hidden: false,
      addEventListener: (t, fn) => l.set(t, fn),
      removeEventListener: (t) => l.delete(t),
      fire: (t, e) => l.get(t)?.(e),
      has: (t) => l.has(t)
    };
  };
  const socket = { connected, active, connects: 0, disconnects: 0, connect() { this.connects++; }, disconnect() { this.disconnects++; this.connected = false; this.active = false; } };
  return { doc: make(), win: make(), socket };
}

test('oculta y visible: avisa con el tiempo oculto y no toca una conexión viva', () => {
  const { doc, win, socket } = fakes();
  let t = 1000;
  const seen = [];
  let hidden = 0;
  installPageLifecycle({ doc, win, socket, now: () => t, onHidden: () => hidden++, onVisible: (ms, rec) => seen.push([ms, rec]) });
  doc.hidden = true;
  doc.fire('visibilitychange');
  t += 30000;
  doc.hidden = false;
  doc.fire('visibilitychange');
  assert.equal(hidden, 1);
  assert.deepEqual(seen, [[30000, false]]);
  assert.equal(socket.connects, 0);
  assert.equal(socket.disconnects, 0, 'ocultar no corta la conexión');
});

test('al volver con la conexión caída y sin reintento en marcha, reconecta ya (si no lo echaron)', () => {
  const { doc, win, socket } = fakes({ connected: false, active: false });
  let kicked = false;
  installPageLifecycle({ doc, win, socket, canReconnect: () => !kicked });
  doc.hidden = true;
  doc.fire('visibilitychange');
  doc.hidden = false;
  doc.fire('visibilitychange');
  assert.equal(socket.connects, 1);
  // Socket.IO ya reintenta: no se duplica
  socket.active = true;
  doc.fire('visibilitychange');
  assert.equal(socket.connects, 1);
  // Echado por el anfitrión: no vuelve solo
  socket.active = false;
  kicked = true;
  doc.fire('visibilitychange');
  assert.equal(socket.connects, 1);
});

test('cerrar o recargar desconecta a propósito; la caché de páginas no, y al volver de ella reconecta', () => {
  const { doc, win, socket } = fakes();
  const lc = installPageLifecycle({ doc, win, socket });
  win.fire('pagehide', { persisted: true });
  assert.equal(socket.disconnects, 0);
  win.fire('pagehide', { persisted: false });
  assert.equal(socket.disconnects, 1);
  win.fire('pageshow', { persisted: true });
  assert.equal(socket.connects, 1);
  lc.dispose();
  assert.equal(doc.has('visibilitychange') || win.has('pagehide') || win.has('pageshow'), false);
});

test('main.js lo instala con el reloj del servidor y el gobernador', () => {
  const src = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8');
  const i = src.indexOf('installPageLifecycle({');
  assert.ok(i > 0);
  const block = src.slice(i, src.indexOf('\n});', i));
  assert.match(block, /socket: net\.socket/);
  assert.match(block, /canReconnect: \(\) => !net\.kicked/);
  assert.match(block, /lastFrameAt = null/);
  assert.match(block, /net\.serverClock\.resync\(\)/);
});
