// Nivel de detalle de la animación de soldados remotos y bots
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { animationStride, fovZoomScale, ANIM_LOD_HIDDEN_STRIDE, ANIM_LOD_BASE_FOV } from '../client/js/player/animLod.js';

test('animLod: cerca y visible cada fotograma, lejos cada 2/4/8, fuera de cámara cada 8', () => {
  assert.equal(animationStride(5, true), 1);
  assert.equal(animationStride(28, true), 1);
  assert.equal(animationStride(40, true), 2);
  assert.equal(animationStride(100, true), 4);
  assert.equal(animationStride(300, true), 8);
  assert.equal(animationStride(3, false), ANIM_LOD_HIDDEN_STRIDE);
  assert.equal(animationStride(NaN, true), 1, 'distancia inválida = la más segura');
});

test('animLod: con mira el enemigo lejano cuenta como cercano', () => {
  assert.equal(fovZoomScale(ANIM_LOD_BASE_FOV), 1);
  assert.equal(fovZoomScale(90), 1, 'nunca alarga la distancia');
  const scope4x = fovZoomScale(20);
  assert.ok(scope4x > 0.2 && scope4x < 0.3, `zoom ${scope4x}`);
  assert.equal(animationStride(110, true, scope4x), 1, 'a 110 m con mira x4 se anima cada fotograma');
});

test('animLod: placa de nombre y vida solo de cerca, se desvanece y desaparece lejos', async () => {
  const { overheadPlateOpacity, OVERHEAD_PLATE_FULL_DISTANCE: full, OVERHEAD_PLATE_MAX_DISTANCE: max } =
    await import('../client/js/player/animLod.js');
  assert.equal(overheadPlateOpacity(2), 1);
  assert.equal(overheadPlateOpacity(full), 1);
  const mid = overheadPlateOpacity((full + max) / 2);
  assert.ok(mid > 0.4 && mid < 0.6, `a media transición ${mid}`);
  assert.equal(overheadPlateOpacity(max), 0);
  assert.equal(overheadPlateOpacity(200), 0, 'un rival lejano no se delata');
  assert.equal(overheadPlateOpacity(NaN), 0, 'distancia inválida = oculta');
});

test('placa de nombre: de muy cerca se encoge para no crecer en pantalla', async () => {
  const { overheadPlateScale, OVERHEAD_PLATE_NEAR_DISTANCE: near } = await import('../client/js/player/animLod.js');
  assert.equal(overheadPlateScale(near), 1);
  assert.equal(overheadPlateScale(20), 1);
  assert.equal(overheadPlateScale(near / 4), 0.25, 'a la cuarta parte de distancia, la cuarta parte de tamaño');
  assert.equal(overheadPlateScale(0), 0);
});
