// tools/measure_skin_stretch.mjs
// Cuánto se estira la piel de cada personaje en los bailes y las posturas del juego (tools/lib/skinStretch.mjs).
// Uso: node tools/measure_skin_stretch.mjs [--paso 0.125] [--dir <carpeta con otros GLB>] [--json salida.json] [ids...]
//   sin ids: todos los de characterModels.js. --dir: los character_*.glb / soldier*.glb de esa carpeta en vez de los del juego.
import fs from 'node:fs';
import path from 'node:path';
import { fileOverrides, loadAvatars } from './lib/avatarNode.mjs';
import { sweepBody, summarizeStretch, looseBits } from './lib/skinStretch.mjs';
import { CHARACTER_VARIANTS } from '../client/js/player/characterModels.js';

const args = process.argv.slice(2);
const opt = (name, def = null) => {
  const i = args.indexOf(name);
  return i < 0 ? def : args.splice(i, 2)[1];
};
const step = Number(opt('--paso', 0.125));
const dir = opt('--dir');
const json = opt('--json');
if (dir) for (const f of fs.readdirSync(dir)) if (f.endsWith('.glb')) fileOverrides.set(f, path.resolve(dir, f));
const ids = args.length ? args : ['base', ...CHARACTER_VARIANTS.map((v) => v.id)];
const create = await loadAvatars();
const out = {};
for (const id of ids) {
  const avatar = create('T', 0, false, null, id);
  // Para los trozos sueltos bastan unas pocas poses, con los brazos en sitios distintos
  const shots = new Map();
  const r = sweepBody(avatar, { step, onSample: (name, t, b) => { if (/esprint|salsa|porro|apuntar$|caballito/.test(name)) shots.set(name, b.out.slice()); } });
  const s = { ...summarizeStretch(r), loose: looseBits(r.body, r.scale, [...shots.values()]) };
  avatar.dispose?.();
  out[id] = s;
  console.log(`${id.padEnd(12)} ${s.tris} tri · peor ${(s.max * 100).toFixed(1)} cm · láminas ${s.sheets} (${(s.sum * 100).toFixed(0)} cm) · suelto ${(s.loose.gap * 100).toFixed(1)} cm${s.loose.at ? ` @${s.loose.at} (${s.loose.verts} vért.)` : ''}`);
  for (const g of s.groups.slice(0, 6)) console.log(`    ${String(g.n).padStart(4)} ${g.zone}  hasta ${(g.max * 100).toFixed(1)} cm (${g.pose}) @${g.at}`);
}
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
