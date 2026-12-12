// tools/lib/bodyAudit.mjs
// Revisión de la malla de un cuerpo: normales al revés, triángulos repetidos en el mismo sitio (parpadeo, z-fighting),
// UV degeneradas (la textura sale como una raya), UV fuera del atlas y triángulos sin área. Pura: recibe los arrays.

/**
 * @param {{ pos: ArrayLike<number>, normal: ArrayLike<number>, uv: ArrayLike<number>, index: ArrayLike<number> }} b metros
 */
export function auditBody({ pos, normal, uv, index }) {
  const T = index.length / 3;
  const key = (v) => `${Math.round(pos[v * 3] * 1e4)},${Math.round(pos[v * 3 + 1] * 1e4)},${Math.round(pos[v * 3 + 2] * 1e4)}`;
  const seen = new Map();
  const out = { tris: T, flipped: [], duplicated: [], smeared: [], empty: 0, outside: 0, smearedArea: 0, flippedArea: 0 };
  for (let t = 0; t < T; t++) {
    const [a, b, c] = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]];
    const e1 = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]);
    const e2 = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(...n);
    const area = len / 2;
    if (area < 1e-9) {
      out.empty++;
      continue;
    }
    // Las normales de los tres vértices miran hacia el lado contrario de la cara
    if ([a, b, c].every((v) => n[0] * normal[v * 3] + n[1] * normal[v * 3 + 1] + n[2] * normal[v * 3 + 2] < -0.2 * len)) {
      out.flipped.push(t);
      out.flippedArea += area;
    }
    const k = [key(a), key(b), key(c)].sort().join('|');
    if (seen.has(k)) out.duplicated.push(t);
    else seen.set(k, t);
    const uvArea = Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1])) / 2;
    // Menos de 1 texel de 1024 para más de 1 cm² de piel
    if (area > 1e-4 && uvArea < 1 / (1024 * 1024)) {
      out.smeared.push(t);
      out.smearedArea += area;
    }
    if ([a, b, c].some((v) => uv[v * 2] < -0.001 || uv[v * 2] > 1.001 || uv[v * 2 + 1] < -0.001 || uv[v * 2 + 1] > 1.001)) out.outside++;
  }
  return out;
}

/**
 * Arregla lo que encuentra auditBody en un cuerpo: da la vuelta a las caras con las normales al revés (salían oscuras),
 * quita las repetidas y devuelve su textura a las UV en raya (los cortes de build_meshy_character.mjs les daban la UV de
 * un solo punto): cada esquina toma la UV de otro vértice en el mismo sitio, la combinación con la densidad de textura
 * más parecida a la del resto.
 * @param {{ pos: ArrayLike<number>, normal: ArrayLike<number>, uv: ArrayLike<number>, index: ArrayLike<number> }} b metros
 * @returns {{ index: Uint32Array, added: Array<[number, number]>, flipped: number, removed: number, unsmeared: number }}
 *   added: vértices nuevos [del que copia todo, del que copia la UV], numerados tras los que había
 */
export function cleanBody(b) {
  const { pos, uv } = b;
  const a = auditBody(b);
  const index = Uint32Array.from(b.index);
  for (const t of a.flipped) [index[t * 3 + 1], index[t * 3 + 2]] = [index[t * 3 + 2], index[t * 3 + 1]];
  const n = pos.length / 3;
  const len3 = (p, q) => Math.hypot(pos[p * 3] - pos[q * 3], pos[p * 3 + 1] - pos[q * 3 + 1], pos[p * 3 + 2] - pos[q * 3 + 2]);
  const len2 = (p, q) => Math.hypot(uv[p * 2] - uv[q * 2], uv[p * 2 + 1] - uv[q * 2 + 1]);
  const smeared = new Set(a.smeared);
  // Densidad de textura mediana (UV por metro) y los vértices de triángulos sanos en cada sitio
  const dens = [];
  const at = new Map();
  const key = (v) => `${Math.round(pos[v * 3] * 1e4)},${Math.round(pos[v * 3 + 1] * 1e4)},${Math.round(pos[v * 3 + 2] * 1e4)}`;
  for (let t = 0; t < index.length / 3; t++) {
    if (smeared.has(t)) continue;
    const l = len3(index[t * 3], index[t * 3 + 1]);
    if (l > 0.002) dens.push(len2(index[t * 3], index[t * 3 + 1]) / l);
    for (let e = 0; e < 3; e++) {
      const v = index[t * 3 + e];
      const k = key(v);
      const s = at.get(k) || at.set(k, new Set()).get(k);
      s.add(v);
    }
  }
  dens.sort((x, y) => x - y);
  const D = dens[dens.length >> 1] || 1;
  const added = [];
  const made = new Map();
  let unsmeared = 0;
  for (const t of a.smeared) {
    const vs = [0, 1, 2].map((e) => index[t * 3 + e]);
    const opts = vs.map((v) => [v, ...(at.get(key(v)) || [])]);
    let best = null;
    for (const p of opts[0]) {
      for (const q of opts[1]) {
        for (const r of opts[2]) {
          const c = [p, q, r];
          let err = 0;
          for (let e = 0; e < 3; e++) {
            const f = (e + 1) % 3;
            err += Math.abs(Math.log((len2(c[e], c[f]) + 1e-5) / (len3(vs[e], vs[f]) * D + 1e-5)));
          }
          if (!best || err < best.err) best = { err, c };
        }
      }
    }
    if (best.err > 3.5) continue; // ninguna combinación está en la misma isla: se queda con su color liso
    for (let e = 0; e < 3; e++) {
      const u = best.c[e];
      if (u === vs[e]) continue;
      const k = `${vs[e]}_${u}`;
      let d = made.get(k);
      if (d === undefined) {
        made.set(k, (d = n + added.length));
        added.push([vs[e], u]);
      }
      index[t * 3 + e] = d;
    }
    unsmeared++;
  }
  const drop = new Set(a.duplicated);
  const kept = index.filter((_, i) => !drop.has(Math.floor(i / 3)));
  return { index: kept, added, flipped: a.flipped.length, removed: drop.size, unsmeared };
}
