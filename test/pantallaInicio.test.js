// test/pantallaInicio.test.js
// Pantalla completa en el iPhone: solo abriendo el juego desde la pantalla de inicio (core/mobile.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { needsHomeScreenFor } from '../client/js/core/mobile.js';

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Mobile Safari/537.36';

test('iPhone: el aviso sale en Safari y en Chrome, y no si ya se abrió desde su icono ni en Android', () => {
  const q = { canFullscreen: false, standalone: false };
  assert.equal(needsHomeScreenFor({ ...q, ua: SAFARI }), true);
  assert.equal(needsHomeScreenFor({ ...q, ua: CHROME }), true);
  assert.equal(needsHomeScreenFor({ ...q, ua: SAFARI, standalone: true }), false);
  assert.equal(needsHomeScreenFor({ ...q, ua: SAFARI, canFullscreen: true }), false, 'si algún día se puede, como en Android');
  assert.equal(needsHomeScreenFor({ ...q, ua: ANDROID, canFullscreen: true }), false);
});

test('pantalla de inicio: la página y el manifiesto abren sin barras, y sus iconos existen', () => {
  const root = new URL('../client/', import.meta.url);
  const html = fs.readFileSync(new URL('index.html', root), 'utf8');
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  const m = JSON.parse(fs.readFileSync(new URL('manifest.json', root), 'utf8'));
  assert.equal(m.display, 'fullscreen');
  assert.equal(m.orientation, 'landscape');
  const icons = [...m.icons.map((i) => i.src), html.match(/rel="apple-touch-icon" href="([^"]+)"/)[1]];
  for (const src of icons) assert.ok(fs.existsSync(new URL(`.${src}`, root)), src);
});
