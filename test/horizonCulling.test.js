// Oclusión por relieve: tapa lo que está detrás de una loma y nada más
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HorizonCuller } from '../client/js/world/horizonCulling.js';

// Valle plano con una loma de 30 m de alto entre x = 60 y x = 80 (a lo largo de todo z)
const ridge = (x) => (x >= 60 && x <= 80 ? 30 : 0);
const box = (x0, x1, y0, y1, z0, z1) => ({ minX: x0, maxX: x1, minY: y0, maxY: y1, minZ: z0, maxZ: z1 });

test('horizonte: detrás de la loma se tapa; delante, encima o al lado no', () => {
  const c = new HorizonCuller((x) => ridge(x));
  c.update(0, 1.7, 0);
  assert.equal(c.isOccluded(box(120, 130, 0, 5, -5, 5)), true, 'casa detrás de la loma');
  assert.equal(c.isOccluded(box(30, 40, 0, 5, -5, 5)), false, 'delante de la loma');
  assert.equal(c.isOccluded(box(120, 130, 0, 90, -5, 5)), false, 'torre que asoma por encima');
  assert.equal(c.isOccluded(box(-130, -120, 0, 5, -5, 5)), false, 'del otro lado, sin loma');
  assert.equal(c.isOccluded(box(5, 10, 0, 1, 0, 3)), false, 'muy cerca: nunca');
});

test('horizonte: desde el borde de la loma se ve el otro lado (y lo que tapa el borde, no)', () => {
  const c = new HorizonCuller((x) => ridge(x));
  c.update(79, 31.7, 0);
  assert.equal(c.isOccluded(box(120, 130, 0, 5, -5, 5)), false);
  assert.equal(c.isOccluded(box(-30, -20, 0, 5, -5, 5)), true, 'detrás del borde opuesto de la meseta');
});

test('horizonte: conservador contra un recorrido de rayos exacto en un relieve irregular', () => {
  const h = (x, z) => 18 * Math.sin(x * 0.021) * Math.cos(z * 0.017) + 9 * Math.sin((x + z) * 0.05);
  const c = new HorizonCuller(h);
  const hiddenExact = (eye, b) => {
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) for (const y of [b.maxY]) {
      const px = b.minX + (b.maxX - b.minX) * i / 6;
      const pz = b.minZ + (b.maxZ - b.minZ) * j / 6;
      const d = Math.hypot(px - eye.x, pz - eye.z);
      let blocked = false;
      for (let t = 0.5; t < d; t += 0.5) {
        const k = t / d;
        if (h(eye.x + (px - eye.x) * k, eye.z + (pz - eye.z) * k) > eye.y + (y - eye.y) * k) { blocked = true; break; }
      }
      if (!blocked) return false;
    }
    return true;
  };
  let culled = 0;
  let wrong = 0;
  for (let v = 0; v < 6; v++) {
    const eye = { x: v * 37 - 100, z: v * 23 - 60 };
    eye.y = h(eye.x, eye.z) + 1.7;
    c.update(eye.x, eye.y, eye.z);
    for (let i = 0; i < 120; i++) {
      const x = ((i * 53) % 400) - 200;
      const z = ((i * 97) % 400) - 200;
      const b = box(x, x + 8, h(x + 4, z + 4) - 1, h(x + 4, z + 4) + 6, z, z + 8);
      if (c.isOccluded(b)) {
        culled++;
        if (!hiddenExact(eye, b)) wrong++;
      }
    }
  }
  assert.ok(culled > 20, `ocultos: ${culled}`);
  assert.equal(wrong, 0, 'ningún objeto visible se oculta');
});

test('horizonte: una caja baja y profunda detrás de una loma no se oculta si su fondo asoma', () => {
  // Loma baja (3 m) cerca y un valle que baja lejos: desde 10 m de alto, el fondo lejano de la caja asoma
  const h = (x) => (x >= 20 && x <= 22 ? 3 : x > 22 ? -(x - 22) * 0.3 : 0);
  const c = new HorizonCuller(h);
  c.update(0, 10, 0);
  // Techo de la caja a -12 m: su esquina cercana (x=40) queda tapada, la lejana (x=200) no
  assert.equal(c.isOccluded(box(40, 200, -60, -12, -5, 5)), false);
});

test('horizonte: solo se recalcula al moverse más que el umbral', () => {
  const c = new HorizonCuller(() => 0, { moveThreshold: 1 });
  assert.equal(c.update(0, 2, 0), true);
  assert.equal(c.update(0.3, 2, 0.3), false);
  assert.equal(c.update(2, 2, 0), true);
  assert.equal(c.updates, 2);
});

test('repartido en varios fotogramas acaba en el mismo horizonte, y un salto grande se calcula de una vez', () => {
  const hills = (x, z) => 8 * Math.sin(x / 23) + 6 * Math.cos(z / 31);
  const whole = new HorizonCuller(hills);
  const parts = new HorizonCuller(hills, { dirsPerUpdate: 32 });
  assert.equal(parts.update(0, 20, 0), true, 'el primero, de una vez');
  whole.update(0, 20, 0);
  assert.deepEqual(parts.horizon, whole.horizon);
  const first = parts.horizon;
  // Andando: tres llamadas con el horizonte de antes y a la cuarta el nuevo, desde donde se empezó
  for (let i = 0; i < 3; i++) {
    assert.equal(parts.update(1 + i * 0.1, 20, 0), false);
    assert.equal(parts.horizon, first);
    assert.equal(parts.eye.x, 0);
  }
  assert.equal(parts.update(1.3, 20, 0), true);
  whole.update(1, 20, 0);
  assert.deepEqual(parts.horizon, whole.horizon);
  assert.equal(parts.eye.x, 1);
  // Un salto (reaparecer, dron) no espera
  assert.equal(parts.update(80, 25, -40), true);
  whole.update(80, 25, -40);
  assert.deepEqual(parts.horizon, whole.horizon);
});
