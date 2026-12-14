// Tope de FPS con una hora límite (client/js/core/framePacer.js): la media sale en el tope con pantallas de 60 a 165 Hz
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFramePacer } from '../client/js/core/framePacer.js';

/** FPS dibujados en `seconds` s de rAF a `hz` con un tope de `cap` (con un poco de ruido en las marcas). */
function rate(hz, cap, seconds = 10) {
  const pacer = createFramePacer();
  const dt = 1000 / hz;
  let drawn = 0;
  for (let i = 0; i < hz * seconds; i++) {
    const t = i * dt + ((i * 7919) % 13) / 13 * 0.4 - 0.2;
    if (pacer.due(t, cap > 0 ? 1000 / cap : 0)) drawn++;
  }
  return drawn / seconds;
}

test('la media de fotogramas dibujados es el tope (o la pantalla si es más lenta)', () => {
  for (const [hz, cap, want] of [[60, 30, 30], [60, 45, 45], [60, 60, 60], [75, 30, 30], [75, 45, 45], [75, 60, 60], [144, 30, 30], [144, 45, 45], [144, 60, 60], [60, 0, 60], [144, 0, 144],
    [60, 90, 60], [60, 144, 60], [75, 90, 75], [90, 60, 60], [90, 90, 90], [120, 45, 45], [120, 60, 60], [120, 90, 90], [120, 120, 120], [144, 90, 90], [144, 120, 120], [144, 144, 144],
    [165, 30, 30], [165, 60, 60], [165, 90, 90], [165, 120, 120], [165, 144, 144], [165, 0, 165]]) {
    const got = rate(hz, cap);
    assert.ok(Math.abs(got - want) <= 1, `${hz} Hz, tope ${cap}: ${got} FPS (esperado ${want})`);
  }
});

test('tras un tirón se vuelve a sincronizar sin dibujar de golpe los atrasados', () => {
  const pacer = createFramePacer();
  const cap = 1000 / 30;
  let t = 0;
  for (let i = 0; i < 60; i++) pacer.due((t += 1000 / 60), cap);
  t += 500; // medio segundo sin rAF
  let burst = 0;
  for (let i = 0; i < 4; i++) if (pacer.due((t += 1000 / 60), cap)) burst++;
  assert.ok(burst <= 2, `${burst} dibujos seguidos tras el tirón`);
});

test('con el tope puesto la simulación avanza el tiempo real, también a pocos FPS (sin cámara lenta)', async () => {
  const { createCappedClock } = await import('../client/js/core/framePacer.js');
  const { frameDeltas, MAX_SIM_FRAME_DT } = await import('../client/js/core/loop.js');
  // rAF cada `every` ms (60 Hz o un equipo a 12 FPS) con tope de 30 y de 45
  for (const [every, cap] of [[1000 / 60, 30], [1000 / 60, 45], [83, 30], [140, 45]]) {
    const clock = createCappedClock(createFramePacer(), MAX_SIM_FRAME_DT);
    let t = 0;
    let sim = 0;
    let drawnDt = 0;
    for (let i = 0; i < 600; i++) {
      const d = frameDeltas(every / 1000);
      t += every;
      const step = clock.step(t, d.dt, d.simDt, 1000 / cap, i === 0);
      if (step) { sim += step.simDt; drawnDt += step.dt; }
    }
    const real = (600 * every) / 1000;
    assert.ok(Math.abs(sim - real) < 0.3, `rAF cada ${every.toFixed(1)} ms, tope ${cap}: simulado ${sim.toFixed(2)} s de ${real.toFixed(2)} s`);
    assert.ok(drawnDt > 0);
  }
});

test('main.js: el tope usa el reloj con los dos tiempos y renderFrame recibe el de la simulación', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8');
  assert.match(src, /cappedClock\.step\(now, dt, simDt, fpsCapMs/);
  assert.match(src, /renderFrame\(frameDt, elapsed, frameSimDt\)/);
});

test('parejo (teléfonos): siempre el mismo número de refrescos por fotograma, con cualquier pantalla', () => {
  for (const [hz, cap, want] of [[60, 30, 30], [60, 60, 60], [90, 30, 30], [90, 45, 45], [90, 60, 45], [120, 30, 30], [120, 60, 60], [120, 45, 40], [144, 30, 28.8], [144, 60, 48], [165, 60, 55]]) {
    const pacer = createFramePacer({ even: () => true });
    const drawn = [];
    for (let i = 0; i < hz * 8; i++) {
      const t = (i * 1000) / hz + (((i * 7919) % 13) / 13) * 0.4 - 0.2;
      if (pacer.due(t, 1000 / cap)) drawn.push(i);
    }
    const tail = drawn.slice(Math.floor(drawn.length / 2)); // ya con la frecuencia estimada
    const gaps = new Set(tail.slice(1).map((v, i) => v - tail[i]));
    assert.equal(gaps.size, 1, `${hz} Hz, tope ${cap}: ${[...gaps]}`);
    assert.ok(Math.abs(hz / [...gaps][0] - want) < 0.5, `${hz} Hz, tope ${cap}: ${hz / [...gaps][0]}`);
  }
});
