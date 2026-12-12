// tools/measure_item_clip.mjs
// Cuánto atraviesan el cuerpo y el suelo las cosas que se llevan puestas (tools/lib/itemClip.mjs), por personaje y estado.
// Uso: node tools/measure_item_clip.mjs [--json salida.json] [--detalle] [--dir <carpeta con otros GLB>] [ids...]
import fs from 'node:fs';
import path from 'node:path';
import { fileOverrides, loadAvatars } from './lib/avatarNode.mjs';
import { sweepItems } from './lib/itemClip.mjs';
import { CHARACTER_VARIANTS } from '../client/js/player/characterModels.js';

const args = process.argv.slice(2);
const take = (n, v) => {
  const i = args.indexOf(n);
  return i < 0 ? null : args.splice(i, v ? 2 : 1)[v ? 1 : 0];
};
const json = take('--json', true);
const detail = take('--detalle');
const dir = take('--dir', true);
if (dir) for (const f of fs.readdirSync(dir)) if (f.endsWith('.glb')) fileOverrides.set(f, path.resolve(dir, f));
const ids = args.length ? args : ['base', ...CHARACTER_VARIANTS.map((v) => v.id)];
const create = await loadAvatars();
const { syncShieldProp } = await import('../client/js/player/shieldProp.js');
/** Lo que se lleva en cada pasada: [etiqueta, opciones de sweepItems]. */
const LOADS = [
  ['carabina a la espalda', { weapon: 'pistol', owned: ['assault_rifle'] }],
  ['francotirador, pistola y escudo', { weapon: 'assault_rifle', owned: ['sniper', 'pistol'], shield: true }],
  ['lanzacohetes y escudo', { weapon: 'smg', owned: ['rocket_launcher'], shield: true }],
  ['escudo con pistola', { weapon: 'pistol', owned: ['assault_rifle'], shield: true }],
  ['escudo con machete', { weapon: 'fists', owned: [], shield: true }]
];
const all = {};
for (const id of ids) {
  all[id] = {};
  for (const [label, o] of LOADS) {
    const avatar = create('T', 0, false, null, id);
    const r = sweepItems(avatar, { ...o, syncShield: syncShieldProp });
    avatar.dispose?.();
    all[id][label] = r;
    for (const [item, states] of Object.entries(r)) {
      const rows = Object.entries(states).sort((a, b) => b[1].depth - a[1].depth);
      const [s, w] = rows[0];
      const low = Object.entries(states).sort((a, b) => a[1].low - b[1].low)[0];
      console.log(`${id.padEnd(12)} ${label.padEnd(33)} ${item.padEnd(20)} ${(w.depth * 100).toFixed(1).padStart(5)} cm (${s}, ${w.part}) · más bajo ${(low[1].low * 100).toFixed(0)} cm (${low[0]})`);
      if (detail) console.log(`        ${rows.map(([n, x]) => `${n} ${(x.depth * 100).toFixed(0)}`).join(', ')}`);
    }
  }
}
if (json) fs.writeFileSync(json, JSON.stringify(all, null, 1));
