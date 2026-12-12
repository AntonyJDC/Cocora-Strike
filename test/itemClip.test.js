// Lo que los personajes llevan encima en tercera persona no atraviesa su cuerpo (tools/lib/itemClip.mjs): el arma larga de
// la espalda, la pistola del muslo, el machete del cinto y el escudo antidisturbios, a la espalda o levantado, en cada
// estado del juego y con el avatar de verdad. El detalle de todos: node tools/measure_item_clip.mjs --detalle
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAvatars } from '../tools/lib/avatarNode.mjs';
import { sweepItems } from '../tools/lib/itemClip.mjs';
import { CHARACTER_VARIANTS } from '../client/js/player/characterModels.js';

const create = await loadAvatars();
const { syncShieldProp } = await import('../client/js/player/shieldProp.js');

const STATES = ['reposo', 'andar', 'esprint', 'agachado', 'agachado andando', 'cuerpo a tierra', 'arrastrarse', 'deslizar', 'nadar', 'caballito', 'reanimar'];
/** Lo más que puede meterse cada cosa en la piel (cm), en cualquier estado. */
const LIMITS = { back: 6.5, thigh: 5, belt: 8, 'escudo a la espalda': 4.5, 'escudo levantado': 3, 'arma y escudo': 2 };
/** Cuerpos con ropa suelta, donde lo que se lleva entra en la tela: la ruana del paisa y la falda y el velo de la novia. */
const LOOSE = {
  paisa: { back: 14, belt: 14, thigh: 8, 'escudo a la espalda': 16, 'escudo levantado': 38 },
  drifter: { 'escudo a la espalda': 8.5 }, // los talones, al nadar y en el caballito
  novia: { back: 21, belt: 9, 'escudo a la espalda': 24 }
};
/** El escudo no se clava en el suelo (m sobre él). */
const GROUND_M = -0.01;

for (const id of ['base', ...CHARACTER_VARIANTS.map((v) => v.id)]) {
  test(`objetos: ${id} no los atraviesa en ningún estado`, () => {
    const loads = [
      { weapon: 'assault_rifle', owned: ['sniper', 'pistol'], shield: true },
      { weapon: 'pistol', owned: ['assault_rifle'], shield: true, states: STATES.slice(0, 5).concat('deslizar') }
    ];
    const bad = [];
    for (const o of loads) {
      const avatar = create('T', 0, false, null, id);
      const r = sweepItems(avatar, { states: STATES, step: 0.6, dt: 1 / 12, points: 220, ...o, syncShield: syncShieldProp });
      avatar.dispose?.();
      for (const [item, states] of Object.entries(r)) {
        const max = LOOSE[id]?.[item] ?? LIMITS[item];
        for (const [state, w] of Object.entries(states)) {
          if (w.depth * 100 > max) bad.push(`${item} ${state}: ${(w.depth * 100).toFixed(1)} cm en ${w.part} (límite ${max})`);
          if (item.startsWith('escudo') && state !== 'nadar' && w.low < GROUND_M) bad.push(`${item} ${state}: ${(w.low * 100).toFixed(1)} cm bajo el suelo`);
        }
      }
    }
    assert.deepEqual(bad, [], id);
  });
}
