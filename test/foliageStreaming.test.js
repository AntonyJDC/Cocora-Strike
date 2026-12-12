// Streaming de vegetación por distancia (portado de PropStreamer.cs) y LOD de árboles
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOLIAGE_TIERS, altitudeRadiusScale, tileDetailLevel } from '../client/js/world/foliageStreaming.js';

test('foliageStreaming: el pasto solo se dibuja cerca y no crece con la altura', () => {
  const t = FOLIAGE_TIERS.ground;
  assert.equal(tileDetailLevel(t, 50, 0, 0, 0, 1.7), 1);
  assert.equal(tileDetailLevel(t, 400, 0, 0, 0, 1.7), 0);
  // En caída libre el pasto lejano sigue oculto (mide menos de un píxel)
  assert.equal(tileDetailLevel(t, 400, 0, 0, 0, 180), 0);
});

test('foliageStreaming: un bloque cuenta como cercano si su borde lo está (media diagonal)', () => {
  const t = FOLIAGE_TIERS.ground;
  const edge = t.radius + t.tileSize * 0.7072;
  assert.equal(tileDetailLevel(t, edge - 1, 0, 0, 0, 0), 1);
  assert.equal(tileDetailLevel(t, edge + 1, 0, 0, 0, 0), 0);
});

test('foliageStreaming: las coberturas se ven a distancia de francotirador y más lejos desde el aire', () => {
  const t = FOLIAGE_TIERS.cover;
  assert.ok(t.radius >= 300, 'muros, sacos y rocas deben verse al menos a 300 m');
  assert.equal(tileDetailLevel(t, 300, 0, 0, 0, 1.7), 1);
  assert.equal(tileDetailLevel(t, 600, 0, 0, 0, 1.7), 0);
  assert.equal(tileDetailLevel(t, 600, 0, 0, 0, 200), 1);
});

test('foliageStreaming: palmas y árboles nunca desaparecen, pasan a LOD lejos', () => {
  const t = FOLIAGE_TIERS.tall;
  assert.equal(tileDetailLevel(t, 60, 0, 0, 0, 1.7), 1);
  assert.equal(tileDetailLevel(t, 900, 0, 0, 0, 1.7), 2);
  // Desde el avión (200 m de altura) incluso los árboles justo debajo usan el modelo simple
  assert.equal(tileDetailLevel(t, 0, 0, 0, 0, 200 + t.tileSize), 2);
});

test('foliageStreaming: el radio crece con la altura sobre el suelo solo por encima de 30 m', () => {
  assert.equal(altitudeRadiusScale(0), 1);
  assert.equal(altitudeRadiusScale(30), 1);
  assert.equal(altitudeRadiusScale(130), 2);
  assert.equal(altitudeRadiusScale(-5), 1);
});

test('teléfonos: el detalle completo solo donde algo del bloque queda cerca de verdad', () => {
  const forest = FOLIAGE_TIERS.forest; // bloques de 128 m, detalle hasta 30 m
  const at = (x, z, tight) => tileDetailLevel(forest, 0, 0, x, z, 0, 0.3, 170, tight);
  assert.equal(at(95, 0, 0), 1, 'con el centro más media diagonal, entero a 95 m');
  assert.equal(at(95, 0, 0.6), 2, 'el borde está a 31 m: sencillo');
  assert.equal(at(80, 0, 0.6), 1, 'el borde está a 16 m');
  assert.equal(at(10, 20, 0.4), 1, 'dentro del bloque, siempre entero');
  assert.equal(at(400, 0, 0.6), 0);
});
