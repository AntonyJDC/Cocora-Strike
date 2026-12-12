// Escalones de detalle (client/js/core/detailScaler.js); quién los mueve: test/frameGovernor.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { msaaSamplesFor } from '../client/js/core/detailScaler.js';

test('el antialiasing es lo primero que se recorta', () => {
  assert.equal(msaaSamplesFor(1, 4), 4);
  assert.equal(msaaSamplesFor(0.75, 4), 2);
  assert.equal(msaaSamplesFor(0.5, 4), 0);
  assert.equal(msaaSamplesFor(0.75, 0), 0, 'sin MSAA en el preset no se añade');
});
