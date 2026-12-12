// La piel de los personajes no se estira en láminas al bailar, correr, nadar, curarse... (tools/lib/skinStretch.mjs):
// el avatar de verdad en Node pasa por los 5 gestos y las posturas del juego y se mide cuánto crece cada triángulo
// respecto a la pose de enlace. Un cuerpo nuevo o rehecho que falle aquí se arregla con tools/fix_skin_weights.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAvatars } from '../tools/lib/avatarNode.mjs';
import { sweepBody, summarizeStretch, bonePart } from '../tools/lib/skinStretch.mjs';
import { CHARACTER_VARIANTS } from '../client/js/player/characterModels.js';

/**
 * Límite de cada cuerpo: [lo más que crece una arista (cm), láminas (triángulos que crecen más de 5 cm y 2.2 veces)],
 * medido tras tools/fix_skin_weights.mjs con algo de margen. Un personaje nuevo tiene el límite común.
 */
const LIMITS = {
  base: [7, 5],
  montana: [16, 40],
  paisa: [20, 65], // 4 mil triángulos: las caras son grandes
  guerrillero: [16, 50], // 4 mil triángulos
  Petro: [16, 65],
  Uribe: [12, 65],
  garra: [16, 20],
  drifter: [20, 30],
  pibe: [16, 40],
  scout: [7, 5],
  ejecutiva: [15, 35],
  novia: [19, 270], // falda larga: se abre con las dos piernas
  operadora: [7, 5]
};
const DEFAULT_LIMIT = [12, 40];

const create = await loadAvatars({ weapons: false });

for (const id of ['base', ...CHARACTER_VARIANTS.map((v) => v.id)]) {
  test(`piel: ${id} no se estira en láminas en los bailes ni en las posturas`, () => {
    const avatar = create('T', 0, false, null, id);
    const r = sweepBody(avatar, { step: 0.4, dt: 1 / 15 });
    const s = summarizeStretch(r);
    // Y no por ablandar los brazos: cada antebrazo sigue siendo suyo (ahí va también la venda de tpHeal.js)
    for (const bone of ['LeftForeArm', 'RightForeArm']) {
      const b = r.body;
      const k = b.names.indexOf(bone);
      let firm = 0;
      for (let i = 0; i < b.n; i++) for (let c = i * 4; c < i * 4 + 4; c++) if (b.J[c] === k && b.W[c] > 0.8) firm++;
      assert.ok(firm >= 15, `${bone}: solo ${firm} vértices firmes`);
    }
    avatar.dispose?.();
    const [cm, sheets] = LIMITS[id] || DEFAULT_LIMIT;
    const worst = s.groups.slice(0, 3).map((g) => `${g.n} en ${g.zone}, hasta ${(g.max * 100).toFixed(1)} cm (${g.pose})`).join('; ');
    assert.ok(s.max * 100 <= cm, `crece ${(s.max * 100).toFixed(1)} cm (límite ${cm}): ${worst}`);
    assert.ok(s.sheets <= sheets, `${s.sheets} láminas (límite ${sheets}): ${worst}`);
  });
}

test('piel: la parte del cuerpo de cada hueso', () => {
  assert.equal(bonePart('LeftForeArm'), 'brazoI');
  assert.equal(bonePart('RightHandThumb1'), 'manoD');
  assert.equal(bonePart('RightShoulder'), 'tronco');
  assert.equal(bonePart('LeftToeBase'), 'piernaI');
  assert.equal(bonePart('Head'), 'cabeza');
  assert.equal(bonePart('Spine02'), 'tronco');
});
