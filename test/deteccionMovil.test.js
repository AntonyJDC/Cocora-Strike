// ¿Teléfono o tableta? Decide los controles táctiles, sus ajustes (Táctil, giroscopio, vibración…) y la calidad «movil».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMobileDevice, resolveMobile } from '../client/js/core/autoQuality.js';

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0';
const MOVILES = {
  'teléfono Android (Chrome)': { coarse: true, uaMobile: true, maxTouchPoints: 5, platform: 'Linux armv81', ua: `Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36` },
  'teléfono Android (Firefox, sin userAgentData)': { coarse: true, maxTouchPoints: 5, platform: 'Linux aarch64', ua: 'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0' },
  'tableta Android': { coarse: true, uaMobile: false, maxTouchPoints: 10, platform: 'Linux armv81', ua: `Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Safari/537.36` },
  'tableta Android con «versión de ordenador»': { coarse: true, uaMobile: false, maxTouchPoints: 10, platform: 'Linux x86_64', ua: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36` },
  iPhone: { coarse: true, maxTouchPoints: 5, platform: 'iPhone', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' },
  'iPad (iPadOS se presenta como Mac)': { coarse: true, maxTouchPoints: 5, platform: 'MacIntel', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15' },
  'iPad antiguo': { coarse: true, maxTouchPoints: 5, platform: 'iPad', ua: 'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1' }
};
const WIN = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`;
const ESCRITORIOS = {
  'PC con ratón': { coarse: false, uaMobile: false, maxTouchPoints: 0, platform: 'Win32', ua: WIN },
  'portátil con Windows, pantalla táctil y panel táctil': { coarse: false, uaMobile: false, maxTouchPoints: 10, platform: 'Win32', ua: WIN },
  'convertible con Windows en modo tableta': { coarse: true, uaMobile: false, maxTouchPoints: 10, platform: 'Win32', ua: WIN },
  Mac: { coarse: false, maxTouchPoints: 0, platform: 'MacIntel', ua: MOVILES['iPad (iPadOS se presenta como Mac)'].ua },
  'Linux con ratón y pantalla táctil': { coarse: false, uaMobile: false, maxTouchPoints: 10, platform: 'Linux x86_64', ua: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36` },
  Chromebook: { coarse: true, uaMobile: false, maxTouchPoints: 10, platform: 'Linux x86_64', ua: `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME} Safari/537.36` }
};

test('móvil: teléfonos y tabletas Android, iPhone y iPad', () => {
  for (const [name, env] of Object.entries(MOVILES)) assert.equal(isMobileDevice(env), true, name);
});

test('escritorio: sigue siéndolo, también con pantalla táctil si el puntero principal es el ratón o el panel', () => {
  for (const [name, env] of Object.entries(ESCRITORIOS)) assert.equal(isMobileDevice(env), false, name);
  assert.equal(isMobileDevice({}), false);
});

test('?movil lo pone y ?movil=0 lo quita en cualquier aparato', () => {
  const pc = ESCRITORIOS['PC con ratón'];
  const phone = MOVILES['teléfono Android (Chrome)'];
  for (const search of ['?movil=1', '?x=1&movil']) assert.equal(resolveMobile({ ...pc, search }), true, search);
  assert.equal(resolveMobile({ ...phone, search: '?debug&movil=0' }), false);
  assert.equal(resolveMobile({ ...pc, search: '?debug' }), false);
  assert.equal(resolveMobile({ ...phone, search: '' }), true);
});

test('en el escritorio no se crea nada táctil: main.js solo monta los controles (y con ellos la pestaña Táctil) en el móvil', async () => {
  const fs = await import('node:fs');
  const read = (f) => fs.readFileSync(new URL(`../client/js/${f}`, import.meta.url), 'utf8');
  const main = read('main.js');
  assert.match(main, /const touchControls = isMobileMode\(\)\s*\? createTouchControls/);
  assert.equal(main.match(/createTouchControls\(/g).length, 1);
  assert.match(read('ui/settingsMenu.js'), /data-tab="tactil" hidden/, 'la pestaña nace oculta');
  // Giroscopio, vibración, disparo automático, candado y editor viven solo en touchControls.js
  for (const f of ['ui/settingsMenu.js', 'core/settings.js', 'core/input.js', 'main.js']) assert.doesNotMatch(read(f), /devicemotion|DeviceMotion|sprintLock|haptics/, f);
});
