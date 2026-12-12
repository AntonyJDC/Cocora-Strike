// Auditoría de una partida completa (rama feat/movil-rendimiento): recursos compartidos que no se liberan al quitar un
// proyectil, el precalentado que nunca deja la partida sin dibujar y lo que se limpia al volver a la sala
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import fs from 'node:fs';

register(new URL('../tools/perf/loader.mjs', import.meta.url).href);
globalThis.document ??= /** @type {any} */ ({ createElement: () => ({ width: 0, height: 0, getContext: () => null }) });
const { createProjectileMesh } = await import('../client/js/world/explosivesFx.js');
const { disposeWeaponMesh } = await import('../client/js/player/weaponVariants.js');

const mainSrc = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Cuerpo de un método del objeto de callbacks de la red en main.js (hasta la siguiente línea «  },»). */
function methodBody(name) {
  const i = mainSrc.indexOf(`  ${name}(`);
  assert.ok(i >= 0, `${name} en main.js`);
  return mainSrc.slice(i, mainSrc.indexOf('\n  },', i));
}

test('quitar un cohete o un Javelin no libera la llama ni la esfera compartidas (bolas de fuego)', () => {
  for (const type of ['rocket', 'javelin', 'mortar']) {
    const m = createProjectileMesh(type);
    const disposed = [];
    m.traverse((o) => o.geometry?.addEventListener('dispose', () => disposed.push(o.geometry.type)));
    disposeWeaponMesh(m);
    assert.deepEqual(disposed, [], `${type}: geometrías compartidas liberadas`);
  }
});

test('volver a la sala suelta el dron y su panel, como al abandonar', () => {
  const body = methodBody('onReturnedToLobby');
  assert.match(body, /droneControl\.reset\(\)/);
  assert.match(body, /world\.syncDrones\(\[\]\)/);
  assert.match(body, /scoreboard\.hide\(\)/);
});

test('el precalentado de la partida dibuja aunque falle el botín o la compilación', () => {
  const i = mainSrc.indexOf('function startMatchWarmUp(');
  const body = mainSrc.slice(i, mainSrc.indexOf('\n}\n', i));
  assert.match(body, /lootSync\.catch\(/);
  assert.match(body, /warmUpGpu\(\)\.catch\(/);
  assert.ok((body.match(/\.catch\(drawAnyway\)/g) || []).length >= 2, 'las dos cadenas terminan en drawAnyway');
});

test('el mapa que se arma en la sala no enciende el dibujo a mitad del precalentado de la partida', () => {
  const i = mainSrc.indexOf('nextMapPending = true;');
  const block = mainSrc.slice(i, mainSrc.indexOf('}, 50);', i));
  assert.match(block, /finally \{\n\s+nextMapPending = false;/);
  assert.match(block, /const token = matchWarmToken;/);
  assert.match(block, /if \(token === matchWarmToken\) gpuReady = true;/);
  assert.doesNotMatch(block, /then\(\(\) => \{ gpuReady = true; \}\)/);
});

test('los mapas de empujones y cajas por jugador se vacían al empezar cada partida', () => {
  const body = methodBody('onGameStarted');
  assert.match(body, /lastShoveAt\.clear\(\)/);
  assert.match(body, /lastCrateBy\.clear\(\)/);
});

test('al quitar un soldado se libera la textura de huesos de sus esqueletos (cuerpo y guantes)', () => {
  const src = fs.readFileSync(new URL('../client/js/player/soldierAvatar.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const i = src.indexOf('    dispose() {\n      mixer.stopAllAction();');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\n    },', i));
  assert.match(body, /if \(child\.isSkinnedMesh\) child\.skeleton\?\.dispose\(\);/);
});

test('casas destructibles: los materiales de la plantilla y de los escombros sobreviven al rearmar el mapa', () => {
  const src = fs.readFileSync(new URL('../client/js/world/destructibleHouses.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /mat\.shadowSide = THREE\.FrontSide;[\s\S]{0,300}markSharedCocoraResource\(mat\);\n\s+materials\.push\(mat\);/);
  assert.match(src, /for \(const m of _rubbleMats\) markSharedCocoraResource\(m\);/);
});

test('rueda de gestos: cerrarla en el mismo instante en que se abre no deja un oyente de teclas puesto', () => {
  const src = fs.readFileSync(new URL('../client/js/ui/emoteWheel.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /clearTimeout\(keyTimer\);/);
  assert.match(src, /if \(onPick === pick\) window\.addEventListener\('keydown', onPickerKey, true\);/);
});

test('escaparate de la sala: una sola sombra de contacto compartida por todos los compañeros', () => {
  const src = fs.readFileSync(new URL('../client/js/ui/lobbyShowcase.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /if \(_shadowRes\) \{\n\s+const mesh = new THREE\.Mesh\(_shadowRes\.geo, _shadowRes\.mat\);/);
});

test('servidor: el icono que pide el navegador no da 404 en la consola', () => {
  const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(src, /app\.get\('\/favicon\.ico', \(req, res\) => res\.status\(204\)\.end\(\)\);/);
});
