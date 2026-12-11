// test/postFx.test.js
// Postproceso con pmndrs/postprocessing (client/js/core/postFx.js): solo en calidades media y alta, con el ajuste
// «Brillo» encendido (por defecto sí).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postFxConfig } from '../client/js/core/postFx.js';
import { sanitizeSettings } from '../client/js/core/settings.js';

test('postproceso: solo media y alta, con lo que esté encendido en Ajustes', () => {
  assert.deepEqual(postFxConfig('alta', { bloom: true, colorGrade: true }), { bloom: true, grade: true });
  assert.deepEqual(postFxConfig('media', { bloom: false, colorGrade: true }), { bloom: false, grade: true });
  assert.deepEqual(postFxConfig('media', { bloom: true, colorGrade: false }), { bloom: true, grade: false });
  assert.equal(postFxConfig('alta', { bloom: false, colorGrade: false }), null);
  assert.equal(postFxConfig('baja', { bloom: true, colorGrade: true }), null);
  assert.equal(postFxConfig('minima', { bloom: true, colorGrade: true }), null);
});

test('ajustes: el brillo viene encendido y se guarda apagado si se apaga', () => {
  assert.equal(sanitizeSettings({}).bloom, true);
  assert.equal(sanitizeSettings({ bloom: false }).bloom, false);
  assert.equal(sanitizeSettings({ bloom: 'x' }).bloom, true);
});

test('ajustes: el color y la viñeta vienen encendidos y se guardan apagados si se apagan', () => {
  assert.equal(sanitizeSettings({}).colorGrade, true);
  assert.equal(sanitizeSettings({ colorGrade: false }).colorGrade, false);
});
