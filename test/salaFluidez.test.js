// Fluidez de la sala (rama feat/movil-rendimiento): retratos del selector de uno en uno en los momentos libres, la
// armería sin trabajo pesado en el clic y el escaparate quieto con un panel encima y a pixelRatio 1 en el teléfono
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../client/js/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('retratos: asíncronos, de uno en uno con espera libre, PNG con toBlob y compilación en paralelo', () => {
  const src = read('ui/loadoutPortraits.js');
  for (const fn of ['renderCharacterPortraits', 'renderWeaponPortraits', 'renderParachutePortraits']) {
    const i = src.indexOf(`export async function ${fn}(`);
    assert.ok(i > 0, fn);
    const body = src.slice(i, src.indexOf('\n}\n', i));
    assert.match(body, /await idle\(\);/, `${fn}: cede entre retratos`);
    assert.match(body, /await shot\(/, `${fn}: imagen asíncrona`);
    assert.match(body, /onImage\?\.\(id, url\)/, `${fn}: entrega cada uno`);
    assert.doesNotMatch(body, /toDataURL/, `${fn}: sin codificar en el hilo principal`);
  }
  assert.match(src, /canvas\.toBlob\(resolve, 'image\/png'\)/);
  assert.match(src, /await renderer\.compileAsync\(scene, camera\)/);
});

test('main: los retratos van en cola (un renderizador a la vez) y sueltan la imagen anterior', () => {
  const src = read('main.js');
  assert.match(src, /portraitQueue = portraitQueue\.then\(job\)\.catch\(/);
  assert.match(src, /URL\.revokeObjectURL\(prev\)/);
  assert.doesNotMatch(src, /const images = renderCharacterPortraits\(/, 'ya no se dibujan todos en un fotograma');
});
