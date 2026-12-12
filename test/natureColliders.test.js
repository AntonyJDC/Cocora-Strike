// test/natureColliders.test.js
// La colisión de la vegetación va donde está el tronco del modelo (que no siempre es su centro) y gira con él.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { generateCocoraMap } from '../shared/mapData.js';
import { NATURE_TRUNKS, natureTrunk, modelToWorldXZ, fallenLogBox, FALLEN_LOG } from '../shared/map/natureColliders.js';
import { addOrientedBox } from '../shared/map/orientedBox.js';

test('vegetación: el punto del modelo gira y escala igual que la instancia que dibuja el cliente', () => {
  for (const rotY of [0, 0.7, 2.1, 4.4]) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(10, 0, -5), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, 0)), new THREE.Vector3(1.3, 1.3, 1.3));
    const v = new THREE.Vector3(-0.39, 1, 0.58).applyMatrix4(m);
    const p = modelToWorldXZ(-0.39, 0.58, 10, -5, 1.3, rotY);
    assert.ok(Math.abs(p.x - v.x) < 1e-9 && Math.abs(p.z - v.z) < 1e-9, `rotY ${rotY}`);
  }
});

test('vegetación: cada árbol, palma, guadua y plátano del mapa tiene su tronco donde está en el modelo', () => {
  const map = generateCocoraMap(7);
  const cyl = map.colliders.allColliders.filter((c) => c.type === 'cylinder' && (c.tag === 'tree_trunk' || c.tag === 'palm_trunk'));
  for (const key of Object.keys(NATURE_TRUNKS)) {
    const list = map.props[key];
    assert.ok(list.length > 0, key);
    for (const p of list) {
      const t = natureTrunk(key, p.x, p.z, p.scale, p.rotY);
      const hit = cyl.find((c) => Math.hypot(c.x - t.x, c.z - t.z) < 1e-6 && Math.abs(c.r - t.r) < 1e-6);
      assert.ok(hit, `${key} en (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`);
    }
  }
  // El plátano: su tallo no está en el centro del modelo (antes la colisión iba ahí y el tallo se atravesaba)
  const pl = map.props.plantains[0];
  const t = natureTrunk('plantains', pl.x, pl.z, pl.scale, pl.rotY);
  assert.ok(Math.hypot(t.x - pl.x, t.z - pl.z) > 0.5);
});

test('vegetación: ningún árbol flota en pendiente (la base va a la cota más baja bajo su tronco)', () => {
  // Antes la altura se tomaba en el centro del modelo: en pendiente el lado de abajo del tronco quedaba en el aire
  // (hasta 1.2 m en árboles de selva y guadua)
  for (const seed of [7, 202859]) {
    const map = generateCocoraMap(seed);
    for (const key of Object.keys(NATURE_TRUNKS)) {
      for (const p of map.props[key]) {
        const t = natureTrunk(key, p.x, p.z, p.scale, p.rotY);
        let low = map.getTerrainHeightAt(t.x, t.z);
        for (let a = 0; a < 16; a++) {
          const ang = (a / 16) * Math.PI * 2;
          low = Math.min(low, map.getTerrainHeightAt(t.x + Math.sin(ang) * t.r, t.z + Math.cos(ang) * t.r));
        }
        assert.ok(p.y - low < 0.15, `${key} (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) flota ${(p.y - low).toFixed(2)} m`);
      }
    }
  }
});

test('rocas del cauce: llegan al lecho del río (no flotan bajo el agua)', () => {
  const map = generateCocoraMap(7);
  const midRiver = map.props.riverCobbles.filter((r) => map.isInWater(r.x, r.y + 0.3, r.z));
  assert.ok(midRiver.length > 0);
  for (const r of midRiver) assert.ok(r.y - map.getTerrainHeightAt(r.x, r.z) < 0.05, `(${r.x.toFixed(1)}, ${r.z.toFixed(1)})`);
});

test('cuevas: la roca de la boca y los pilares del arco tienen colisión', () => {
  const map = generateCocoraMap(7);
  for (const cv of map.caves) {
    const halfW = cv.width * 0.5;
    const halfL = cv.length * 0.5;
    const s = Math.sin(cv.yaw);
    const c = Math.cos(cv.yaw);
    // Puntos locales (lx, lz) donde el cliente dibuja roca a la altura del cuerpo (client/js/world/structures.js)
    for (const [lx, lz] of [[halfW + 0.6, halfL + 0.6], [-(halfW + 0.6), halfL + 0.6], [halfW + 1.15, halfL + 0.9], [-(halfW + 1.15), halfL + 0.9]]) {
      const x = cv.x + s * lz + c * lx;
      const z = cv.z + c * lz - s * lx;
      const y = cv.floorY + 1.0;
      const hit = map.colliders.queryNear(x, z, 0.5).some((o) => o.type === 'cylinder' && o.minY <= y && o.maxY >= y && Math.hypot(o.x - x, o.z - z) <= o.r);
      assert.ok(hit, `${cv.name}: roca sin colisión en local (${lx.toFixed(1)}, ${lz.toFixed(1)})`);
    }
  }
});

test('vegetación: el tronco caído se cubre con cajas que siguen su eje, sin paredes anchas a los lados', () => {
  for (const rotY of [0, Math.PI / 2, 0.08]) {
    const boxes = [];
    const fake = { addBox: (minX, maxX, minY, maxY, minZ, maxZ) => boxes.push({ minX, maxX, minZ, maxZ }) };
    const lb = fallenLogBox(0, 0, 1, rotY);
    addOrientedBox(fake, lb.cx, lb.cz, lb.halfLong, lb.halfWide, lb.yaw, 0, lb.top, true, 'fallen_log');
    assert.ok(boxes.length >= 1);
    // Puntos del eje del tronco (girados como la instancia) dentro de alguna caja
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      const p = modelToWorldXZ(
        FALLEN_LOG.ax + (FALLEN_LOG.bx - FALLEN_LOG.ax) * t,
        FALLEN_LOG.az + (FALLEN_LOG.bz - FALLEN_LOG.az) * t,
        0, 0, 1, rotY
      );
      assert.ok(boxes.some((b) => p.x >= b.minX - 1e-6 && p.x <= b.maxX + 1e-6 && p.z >= b.minZ - 1e-6 && p.z <= b.maxZ + 1e-6), `rotY ${rotY} t=${t}`);
    }
    // Menos área que la caja anterior, con el ancho de todo el modelo (1.9 × 0.6 de semiejes)
    const area = boxes.reduce((a, b) => a + (b.maxX - b.minX) * (b.maxZ - b.minZ), 0);
    const old = [];
    addOrientedBox({ addBox: (minX, maxX, minY, maxY, minZ, maxZ) => old.push((maxX - minX) * (maxZ - minZ)) }, 0, 0, 1.9, 0.6, rotY, 0, 1, true, 'x');
    const oldArea = old.reduce((a, b) => a + b, 0);
    assert.ok(area < oldArea * 0.85, `área ${area.toFixed(2)} frente a ${oldArea.toFixed(2)}`);
  }
});
