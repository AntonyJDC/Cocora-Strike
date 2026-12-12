// La velocidad de la cámara llega entera a la vista: sin topes por evento ni por fotograma, sin suavizado y sin depender
// de los FPS (client/js/core/input.js lookDelta con la sensibilidad y la aceleración del táctil).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(new URL(`..${spec}`, import.meta.url).href, ctx);
    return next(spec, ctx);
  }
});
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { inputMethods } = await import('../client/js/core/input.js');
const { LOOK_ACCEL, SENS_SCALE, lookAccelGain, newLookSpeed, touchLookRadPerPx } = await import('../client/js/core/touchLogic.js');

const makePlayer = (over = {}) => ({ yaw: 0, pitch: 0, recoilState: { targetPitch: 0 }, fpRig: { addMouseSway() {} }, aimingZoom: false, viewMode: 'first', camera: { fov: 78 }, lookDelta: inputMethods.lookDelta, ...over });

/** Arrastra `px` en `ms` con los movimientos del dedo a `touchHz`, que el navegador entrega juntos en cada fotograma. */
function swipe({ px, ms, fps, sens = 1, accel = 0, player = makePlayer() }) {
  const st = { ...newLookSpeed(), t: 0 };
  const rad = touchLookRadPerPx(390, sens);
  let last = 0;
  // Con pocos FPS llega un solo pointermove por fotograma (el último); la distancia va desde la última posición
  for (let t = 1000 / fps; t < ms; t += 1000 / fps) step(t);
  step(ms);
  function step(t) {
    const x = (px * t) / ms;
    const gain = lookAccelGain(st, x - last, t, 390, accel);
    player.lookDelta(-(x - last) * gain, 0, rad, 1, false);
    last = x;
  }
  return player.yaw;
}

test('el mismo gesto gira lo mismo a 60, 30, 15 y 10 FPS, a cualquier velocidad y con aceleración', () => {
  for (const sens of [SENS_SCALE.lookSens.min, 1, SENS_SCALE.lookSens.max]) {
    for (const accel of [0, 0.5, 2]) {
      for (const [px, ms] of [[60, 120], [200, 300], [300, 900]]) {
        const ref = swipe({ px, ms, fps: 60, sens, accel });
        for (const fps of [120, 30, 15, 10]) {
          const got = swipe({ px, ms, fps, sens, accel });
          assert.ok(Math.abs(got - ref) <= Math.abs(ref) * (accel ? 0.03 : 1e-9) + 1e-12, `${px} px en ${ms} ms, ${sens}×, aceleración ${accel}, a ${fps} FPS: ${got} frente a ${ref}`);
        }
      }
    }
  }
});

test('sin topes: un solo evento enorme gira entero, y 8× gira 8 veces lo que 1×', () => {
  const one = swipe({ px: 390, ms: 16, fps: 60, sens: 1 });
  assert.ok(Math.abs(one - 3) < 1e-9, `todo el lado corto de una vez: ${one} rad`);
  assert.ok(Math.abs(swipe({ px: 390, ms: 16, fps: 60, sens: 8 }) - 8 * one) < 1e-9);
});

test('al apuntar sigue el zoom de la mira y su propia sensibilidad, también igual a pocos FPS', () => {
  const aim = () => makePlayer({ aimingZoom: true, camera: { fov: 22.9 } });
  const a = swipe({ px: 200, ms: 300, fps: 60, player: aim() });
  const b = swipe({ px: 200, ms: 300, fps: 10, player: aim() });
  assert.ok(Math.abs(a - b) < 1e-9);
  assert.ok(a > 0 && a < swipe({ px: 200, ms: 300, fps: 60 }) * 0.4, 'con una 4x gira menos en el mundo, lo mismo en pantalla');
  assert.ok(LOOK_ACCEL.fast > LOOK_ACCEL.slow);
});

test('3.ª persona táctil: al girar, la cámara da la vuelta en el acto; el resorte solo suaviza andar', async () => {
  const { followTurn } = await import('../client/js/player/camera.js');
  const dirs = (yaw) => ({ right: { x: -Math.cos(yaw), y: 0, z: Math.sin(yaw) }, back: { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) } });
  const at = (yaw, sh, d) => {
    const { right, back } = dirs(yaw);
    return { x: right.x * sh + back.x * d, y: 0, z: right.z * sh + back.z * d };
  };
  const pos = at(0, 0.54, 3.35);
  pos.x += 0.2; // lo que el resorte llevaba de retraso por andar
  const a = dirs(0);
  const b = dirs(1.2);
  followTurn(pos, a.right, a.back, b.right, b.back, 0.54, 3.35);
  const want = at(1.2, 0.54, 3.35);
  assert.ok(Math.abs(pos.x - 0.2 - want.x) < 1e-9 && Math.abs(pos.z - want.z) < 1e-9, 'mismo sitio respecto al jugador, con el retraso de andar intacto');
});
