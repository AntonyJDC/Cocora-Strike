import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TERRAIN_PBR_LAYERS, isTerrainPbrEnabled } from '../client/js/world/terrainPbr.js';
import { TERRAIN_LAYERS } from '../client/js/world/terrainSplat.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const texDir = path.join(root, 'client', 'assets', 'textures', 'terrain_pbr');

test('terreno PBR por defecto; ?toon o ?pbr=0 vuelven al toon', () => {
  assert.equal(isTerrainPbrEnabled(''), true);
  assert.equal(isTerrainPbrEnabled('?debug'), true);
  assert.equal(isTerrainPbrEnabled('?pbr'), true);
  assert.equal(isTerrainPbrEnabled('?toon'), false);
  assert.equal(isTerrainPbrEnabled('?debug&toon'), false);
  assert.equal(isTerrainPbrEnabled('?pbr=0'), false);
});

test('terreno PBR: en calidad mínima va el toon (equipos modestos), salvo ?pbr', () => {
  assert.equal(isTerrainPbrEnabled('', 'minima'), false);
  assert.equal(isTerrainPbrEnabled('', 'baja'), true);
  assert.equal(isTerrainPbrEnabled('', 'alta'), true);
  assert.equal(isTerrainPbrEnabled('?pbr', 'minima'), true, 'forzado por la URL');
  assert.equal(isTerrainPbrEnabled('?toon', 'alta'), false);
});

test('mismas capas y teselas que el terreno toon (solo cambia el material)', () => {
  assert.deepEqual(TERRAIN_PBR_LAYERS.map((l) => l.name).sort(), Object.keys(TERRAIN_LAYERS).sort());
  for (const l of TERRAIN_PBR_LAYERS) assert.equal(l.tile, TERRAIN_LAYERS[l.name].tile, l.name);
});

test('el orden de capas coincide con tools/build_terrain_pbr.py y están los 3 mapas de cada una', () => {
  const py = fs.readFileSync(path.join(root, 'tools', 'build_terrain_pbr.py'), 'utf8');
  const order = [...py.matchAll(/^\s+'(\w+)': '\w+',$/gm)].map((m) => m[1]);
  assert.deepEqual(order, TERRAIN_PBR_LAYERS.map((l) => l.name));
  for (const l of TERRAIN_PBR_LAYERS) {
    for (const kind of ['albedo', 'normal', 'orm']) {
      assert.ok(fs.existsSync(path.join(texDir, `${l.name}_${kind}.jpg`)), `${l.name}_${kind}.jpg`);
    }
  }
});

test('las texturas comprimidas (BC1/BC5) se leen enteras y en el orden de capas', async () => {
  const zlib = await import('node:zlib');
  const { parseBcArray } = await import('../client/js/world/terrainPbr.js');
  const py = fs.readFileSync(path.join(root, 'tools', 'build_terrain_pbr_bc.py'), 'utf8');
  const order = JSON.parse(py.match(/^LAYERS = (\[.*\])$/m)[1].replace(/'/g, '"'));
  assert.deepEqual(order, TERRAIN_PBR_LAYERS.map((l) => l.name));
  for (const [kind, size] of [['albedo', 1024], ['normal', 512], ['orm', 512]]) {
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(texDir, `terrain_${kind}.bc.gz`)));
    const a = parseBcArray(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    assert.equal(a.width, size, kind);
    assert.equal(a.layers, TERRAIN_PBR_LAYERS.length, kind);
    assert.equal(a.mipmaps.length, Math.log2(size) + 1, `${kind}: cadena de mipmaps completa`);
    assert.equal(a.mipmaps.at(-1).width, 1, kind);
    const bytes = 32 + a.mipmaps.reduce((s, m) => s + m.data.byteLength, 0);
    assert.equal(bytes, raw.byteLength, `${kind}: sin bytes de más ni de menos`);
  }
});
