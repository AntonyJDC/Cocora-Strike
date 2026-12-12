// tools/lib/skinRepair.mjs
// Repara los pesos de un cuerpo para que la piel no se estire en láminas (tools/fix_skin_weights.mjs). Trabaja con las
// poses reales del juego (las matrices de los huesos en cada instante medido por skinStretch.sweepBody) y sobre la
// superficie soldada (los vértices repetidos en las costuras de UV cuentan como uno y acaban con los mismos pesos):
//
//  1. anatomy: quita los pesos imposibles del rigging automático. Un vértice solo puede pesar al brazo si está a un radio
//     de brazo de su hueso (medido en la cara de fuera) y su normal mira hacia fuera de él (la del costado que el brazo
//     tapa en la pose A mira hacia el brazo); a una pierna, si está por debajo de la cadera y de su lado.
//  2. cutWebs: corta las uniones que no existen (antebrazo con cadera, mano con muslo, rodilla con rodilla), duplicando
//     vértices para que cada triángulo quede entero con un lado, sin agujero (como cutArmBodySeams de 7a42193).
//  3. relax: difunde los pesos alrededor de lo que aún se estira, midiendo con las poses: el salto brusco «esto es del
//     brazo / esto es del costado» se reparte en muchos triángulos y cada uno estira poco (lo que hace una axila).
import * as THREE from 'three';

const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Superficie soldada: p (m × 3, metros), nrm, tri (índices soldados por esquina) y D (pesos densos m × huesos).
 * `src[v]` = un vértice original de cada soldado.
 */
export function makeSurface({ pos, normal, index, J, W, names, scale, joints }) {
  const n = pos.length / 3;
  const bones = names.length;
  const ids = new Map();
  const weld = new Uint32Array(n);
  // Misma posición y pesos parecidos = el mismo punto. Con pesos distintos es un corte hecho a propósito (cutWebs, o
  // cutArmBodySeams de build_meshy_character.mjs): sigue separado
  let m = 0;
  const row = (v) => {
    const r = new Float32Array(bones);
    for (let k = v * 4; k < v * 4 + 4; k++) r[J[k]] += W[k];
    return r;
  };
  for (let v = 0; v < n; v++) {
    const k = `${Math.round(pos[v * 3] * scale * 2e4)},${Math.round(pos[v * 3 + 1] * scale * 2e4)},${Math.round(pos[v * 3 + 2] * scale * 2e4)}`;
    let list = ids.get(k);
    if (!list) ids.set(k, (list = []));
    const r = row(v);
    let hit = list.find((c) => c.r.reduce((a, x, b) => a + Math.abs(x - r[b]), 0) < 0.4);
    if (!hit) list.push((hit = { id: m++, r }));
    weld[v] = hit.id;
  }
  const s = { m, bones, names, scale, joints, weld, tri: new Uint32Array(index.length), p: null, nrm: null, D: null, nb: null };
  s.p = new Float32Array(s.m * 3);
  s.nrm = new Float32Array(s.m * 3);
  s.D = new Float32Array(s.m * bones);
  const cnt = new Uint16Array(s.m);
  for (let v = 0; v < n; v++) {
    const w = weld[v];
    cnt[w]++;
    for (let c = 0; c < 3; c++) {
      s.p[w * 3 + c] = pos[v * 3 + c] * scale;
      s.nrm[w * 3 + c] += normal[v * 3 + c];
    }
    for (let k = v * 4; k < v * 4 + 4; k++) s.D[w * bones + J[k]] += W[k];
  }
  for (let w = 0; w < s.m; w++) {
    for (let b = 0; b < bones; b++) s.D[w * bones + b] /= cnt[w];
    const l = Math.hypot(s.nrm[w * 3], s.nrm[w * 3 + 1], s.nrm[w * 3 + 2]) || 1;
    for (let c = 0; c < 3; c++) s.nrm[w * 3 + c] /= l;
  }
  for (let i = 0; i < index.length; i++) s.tri[i] = weld[index[i]];
  linkNeighbours(s);
  return s;
}

/** Vecinos de cada vértice por las aristas, con su distancia. */
function linkNeighbours(s) {
  const nb = Array.from({ length: s.m }, () => new Map());
  const { p, tri } = s;
  const link = (a, b) => {
    if (a === b) return;
    const d = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    nb[a].set(b, d);
    nb[b].set(a, d);
  };
  for (let t = 0; t < tri.length; t += 3) {
    link(tri[t], tri[t + 1]);
    link(tri[t + 1], tri[t + 2]);
    link(tri[t + 2], tri[t]);
  }
  s.nb = nb.map((x) => [...x]);
}

/**
 * Los 4 mayores pesos de cada vértice soldado, normalizados. Se les resta el quinto: al pasar un hueso del cuarto al
 * quinto puesto entre un vértice y su vecino su peso llega a 0 sin salto (cortar sin más abría láminas en la espalda,
 * donde pesan la columna, los dos hombros y los dos brazos).
 */
export function topWeights(s) {
  const { D, m, bones } = s;
  const J = new Uint16Array(m * 4);
  const W = new Float32Array(m * 4);
  for (let v = 0; v < m; v++) {
    const top = [];
    for (let b = 0; b < bones; b++) {
      const w = D[v * bones + b];
      if (w > 0.002) top.push([w, b]);
    }
    top.sort((a, b) => b[0] - a[0]);
    if (top.length > 4) {
      const fifth = top[4][0];
      top.length = 4;
      for (const x of top) x[0] -= fifth;
      if (top[0][0] <= 0) top[0][0] = 1;
    }
    const sum = top.reduce((q, x) => q + x[0], 0) || 1;
    top.forEach(([w, b], k) => {
      J[v * 4 + k] = b;
      W[v * 4 + k] = w / sum;
    });
  }
  return { J, W };
}

/** Pasa los puntos (metros en el enlace) por las matrices de huesos de una pose (Float32Array de 16 por hueso). */
function skinAll(p, J, W, M, out, scale) {
  const n = p.length / 3;
  for (let i = 0; i < n; i++) {
    const x = p[i * 3] / scale, y = p[i * 3 + 1] / scale, z = p[i * 3 + 2] / scale;
    let ox = 0, oy = 0, oz = 0;
    for (let k = i * 4; k < i * 4 + 4; k++) {
      const w = W[k];
      if (w === 0) continue;
      const m = J[k] * 16;
      ox += w * (M[m] * x + M[m + 4] * y + M[m + 8] * z + M[m + 12]);
      oy += w * (M[m + 1] * x + M[m + 5] * y + M[m + 9] * z + M[m + 13]);
      oz += w * (M[m + 2] * x + M[m + 6] * y + M[m + 10] * z + M[m + 14]);
    }
    out[i * 3] = ox;
    out[i * 3 + 1] = oy;
    out[i * 3 + 2] = oz;
  }
}

/** Crecimiento máximo de una arista por triángulo (m), su proporción y la pose en que ocurre. */
export function stretchOf(s, poses, picks = null) {
  const { p, tri, scale } = s;
  const { J, W } = topWeights(s);
  const T = tri.length / 3;
  const grow = new Float32Array(T);
  const ratio = new Float32Array(T);
  const at = new Int32Array(T).fill(-1);
  const bind = new Float32Array(T * 3);
  const len = (q, a, b) => Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1], q[a + 2] - q[b + 2]);
  for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) bind[t * 3 + e] = len(p, tri[t * 3 + e] * 3, tri[t * 3 + ((e + 1) % 3)] * 3);
  const out = new Float32Array(p.length);
  for (const k of picks || poses.keys()) {
    skinAll(p, J, W, poses[k].M, out, scale);
    for (let t = 0; t < T; t++) {
      const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
      const l0 = len(out, a, b), l1 = len(out, b, c), l2 = len(out, c, a);
      let g = l0 - bind[t * 3], r = l0 / Math.max(0.004, bind[t * 3]);
      if (l1 - bind[t * 3 + 1] > g) [g, r] = [l1 - bind[t * 3 + 1], l1 / Math.max(0.004, bind[t * 3 + 1])];
      if (l2 - bind[t * 3 + 2] > g) [g, r] = [l2 - bind[t * 3 + 2], l2 / Math.max(0.004, bind[t * 3 + 2])];
      if (g > grow[t]) {
        grow[t] = g;
        ratio[t] = r;
        at[t] = k;
      }
    }
  }
  return { grow, ratio, at };
}

/** Coste de un resultado: lo que pasa del límite, con más peso cuanto más se estira. */
export function stretchCost({ grow, ratio }, limit = 0.03) {
  let c = 0;
  for (let t = 0; t < grow.length; t++) if (grow[t] > limit && ratio[t] > 1.6) c += (grow[t] - limit) * Math.min(6, ratio[t]);
  return c;
}

// ---------------------------------------------------------------------------------------------------------------
// Anatomía
// ---------------------------------------------------------------------------------------------------------------

const normalizeRow = (D, o, bones) => {
  let sum = 0;
  for (let b = 0; b < bones; b++) sum += D[o + b];
  if (sum > 0) for (let b = 0; b < bones; b++) D[o + b] /= sum;
};

const HAND_LEN = 0.19;
const SIDES = ['Left', 'Right'];

/** Punto más cercano de una cadena de huesos: { d, seg, t, q } (segmento, avance 0..1 en él y punto). */
function nearestOnChain(v, chain) {
  let best = null;
  const ab = new THREE.Vector3(), q = new THREE.Vector3();
  for (let i = 0; i + 1 < chain.length; i++) {
    ab.copy(chain[i + 1]).sub(chain[i]);
    const t = Math.max(0, Math.min(1, q.copy(v).sub(chain[i]).dot(ab) / (ab.lengthSq() || 1)));
    q.copy(chain[i]).addScaledVector(ab, t);
    const d = q.distanceTo(v);
    if (!best || d < best.d - 1e-6) best = { d, seg: i, t, q: q.clone() };
  }
  return best;
}

/** Reparto suave por altura entre los huesos de la columna (tiendas entre los puntos medios de los huesos). */
function spineShare(y, spine) {
  const out = new Map();
  if (y <= spine[0].y) return new Map([[spine[0].i, 1]]);
  for (let k = 0; k + 1 < spine.length; k++) {
    if (y > spine[k + 1].y) continue;
    const t = (y - spine[k].y) / (spine[k + 1].y - spine[k].y);
    out.set(spine[k].i, 1 - t);
    out.set(spine[k + 1].i, t);
    return out;
  }
  return new Map([[spine[spine.length - 1].i, 1]]);
}

/**
 * Distancias de cada vértice a la superficie aproximada del cuerpo (columna menos 14 cm, piernas menos 8.5 cm) y de cada
 * brazo (cadena hombro-codo-muñeca-dedos menos 5 cm): de quién puede ser una cara que el rigging dejó a medias.
 */
function shellDistances(s) {
  const { p, m, names, joints } = s;
  const P = (n) => joints[names.indexOf(n)];
  const v = new THREE.Vector3();
  const trunk = ['Hips', 'Spine02', 'Spine01', 'Spine', 'neck', 'Head'].map(P);
  const legs = SIDES.map((S) => ['UpLeg', 'Leg', 'Foot'].map((n) => P(S + n)));
  const arms = SIDES.map((S) => {
    const c = ['Arm', 'ForeArm', 'Hand'].map((n) => P(S + n).clone());
    c.push(c[2].clone().add(c[2].clone().sub(c[1]).normalize().multiplyScalar(HAND_LEN)));
    return c;
  });
  const body = new Float32Array(m), arm = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    v.fromArray(p, i * 3);
    body[i] = Math.min(nearestOnChain(v, trunk).d - 0.14, ...legs.map((c) => nearestOnChain(v, c).d - 0.085));
    arm[i] = Math.min(...arms.map((c) => nearestOnChain(v, c).d - 0.05));
  }
  return { body, arm };
}

/**
 * Quita los pesos imposibles (ver la cabecera). Devuelve cuántos vértices cambió.
 * @param {object} s makeSurface
 * @param {{ wideSleeves?: boolean, skirt?: number, armSlack?: number }} [o] wideSleeves: la tela que cuelga lejos del
 *   brazo es manga (la Novia), no se le quita; skirt: ancho (m) de la mezcla entre las dos piernas (falda); cloth: a
 *   más de estos metros del hueso de la pierna, por encima de la rodilla, es tela que cuelga de la cadera (la ruana)
 */
export function anatomy(s, { wideSleeves = false, skirt = 0, cloth = 0, armSlack = 0.05, hair = true } = {}) {
  const { D, p, nrm, m, bones, names, joints } = s;
  const I = (n) => names.indexOf(n);
  const P = (n) => joints[I(n)];
  const v = new THREE.Vector3(), nv = new THREE.Vector3(), out = new THREE.Vector3();
  const spine = ['Hips', 'Spine02', 'Spine01', 'Spine'].map((n, k, a) => ({ i: I(n), y: k + 1 < a.length ? (P(n).y + P(a[k + 1]).y) / 2 : (P(n).y + P('neck').y) / 2 }));
  const arms = SIDES.map((S) => {
    const chain = [P(`${S}Arm`), P(`${S}ForeArm`), P(`${S}Hand`)].map((x) => x.clone());
    chain.push(chain[2].clone().add(chain[2].clone().sub(chain[1]).normalize().multiplyScalar(HAND_LEN)));
    const set = names.map((n, i) => (new RegExp(`^${S}(Arm|ForeArm|Hand)`).test(n) ? i : -1)).filter((i) => i >= 0);
    return { S, chain, set, bones: [I(`${S}Arm`), I(`${S}ForeArm`), I(`${S}Hand`)], sx: Math.sign(chain[0].x - P('Spine').x) };
  });
  const legs = SIDES.map((S) => ({
    S, chain: [P(`${S}UpLeg`), P(`${S}Leg`), P(`${S}Foot`), P(`${S}ToeBase`)].filter(Boolean),
    set: names.map((n, i) => (new RegExp(`^${S}(UpLeg|Leg|Foot|ToeBase)`).test(n) ? i : -1)).filter((i) => i >= 0)
  }));
  const headSet = ['neck', 'Head', 'head_end', 'headfront'].map(I).filter((i) => i >= 0);
  const hipY = Math.min(P('LeftUpLeg').y, P('RightUpLeg').y);
  const sumOf = (o, set) => set.reduce((a, b) => a + D[o + b], 0);
  // Radio del brazo por segmento: en la cara de fuera (la de dentro puede ser el costado pegado a él)
  for (const a of arms) {
    const rs = [[], [], []];
    for (let i = 0; i < m; i++) {
      const o = i * bones;
      if (sumOf(o, a.set) < 0.8) continue;
      v.fromArray(p, i * 3);
      const c = nearestOnChain(v, a.chain);
      out.copy(v).sub(c.q);
      if (c.seg === 0 && c.t < 0.3) continue;
      if (out.x * a.sx > 0.3 * c.d && nv.fromArray(nrm, i * 3).dot(out) > 0) rs[c.seg].push(c.d);
    }
    a.r = rs.map((x, k) => {
      x.sort((q, w) => q - w);
      return x.length > 8 ? Math.min(0.11, Math.max(0.03, x[Math.floor(x.length * 0.8)])) : [0.06, 0.05, 0.05][k];
    });
  }
  const shell = shellDistances(s);
  let changed = 0;
  for (let i = 0; i < m; i++) {
    const o = i * bones;
    v.fromArray(p, i * 3);
    nv.fromArray(nrm, i * 3);
    let touched = false;
    for (const a of arms) {
      const w = sumOf(o, a.set);
      if (w <= 0.001) continue;
      const c = nearestOnChain(v, a.chain);
      out.copy(v).sub(c.q).normalize();
      const r = a.r[c.seg];
      // Cerca del hombro el brazo se abre en el deltoides y la axila: más holgura y sin mirar la normal
      const root = c.seg === 0 ? 1 - smooth(0.15, 0.5, c.t) : 0;
      let cap = 1 - smooth(r * (1.15 + 0.25 * root), r * (1.15 + 0.25 * root) + armSlack, c.d);
      const facing = nv.dot(out);
      const below = c.seg === 0 && c.t < 0.5 ? 1 - root : 1;
      // La mano es ancha y sus dedos miran a todas partes: solo se suelta lo que queda lejos de ella
      if (c.seg === 2 || (c.seg === 1 && c.t > 0.9)) cap = 1 - smooth(0.12, 0.16, c.d);
      // (el forro de una manga también mira hacia el hueso: solo cuenta si ahí puede haber cuerpo)
      else if (c.d > r * 0.5 && shell.body[i] < 0.05) cap *= 1 - below * (1 - smooth(-0.5, 0.15, facing));
      if (wideSleeves && c.seg >= 1) cap = Math.max(cap, 1);
      // El otro lado del cuerpo nunca es de este brazo
      cap *= smooth(-0.02, 0.05, (v.x - P('Spine').x) * a.sx);
      if (w <= cap) continue;
      const extra = w - cap;
      for (const b of a.set) D[o + b] *= cap / w;
      const head = sumOf(o, headSet);
      if (hair && head > 0.05 && v.y > P('Spine').y - 0.1) D[o + I('Head')] += extra;
      else if (v.y > hipY - 0.02) for (const [b, k] of spineShare(v.y, spine)) D[o + b] += extra * k;
      else {
        // Por debajo de la cadera: a la pierna más cercana (muslo que tapaba la mano)
        const near = legs.map((l) => nearestOnChain(v, l.chain));
        const l = near[0].d <= near[1].d ? 0 : 1;
        D[o + I(`${legs[l].S}${['UpLeg', 'Leg', 'Foot'][near[l].seg] || 'Foot'}`)] += extra;
      }
      touched = true;
    }
    // Manga ancha: el bajo que cuelga junto a los dedos (mitad antebrazo, mitad mano) es del antebrazo; con los dedos
    // cerrados se estiraba en hilos
    if (wideSleeves) {
      for (const a of arms) {
        const fore = a.bones[1];
        if (D[o + fore] < 0.15) continue;
        const c = nearestOnChain(v, a.chain);
        if (c.seg !== 2 || c.t < 0.2) continue;
        for (const b of a.set) {
          if (b === fore || b === a.bones[0] || D[o + b] === 0) continue;
          D[o + fore] += D[o + b];
          D[o + b] = 0;
          touched = true;
        }
      }
    }
    // La piel del brazo no pesa a la columna ni a las piernas pasada la axila
    for (const a of arms) {
      const c = nearestOnChain(v, a.chain);
      if (c.seg === 0 && c.t < 0.45) continue;
      if (c.d > a.r[c.seg] * 1.15) continue;
      out.copy(v).sub(c.q).normalize();
      if (nv.dot(out) < 0.35) continue;
      if (sumOf(o, a.set) < 0.5) continue;
      const k = c.seg === 0 ? smooth(0.45, 0.75, c.t) : 1;
      let moved = 0;
      for (let b = 0; b < bones; b++) {
        if (a.set.includes(b) || D[o + b] === 0) continue;
        moved += D[o + b] * k;
        D[o + b] *= 1 - k;
      }
      if (moved > 0.001) {
        D[o + a.bones[c.seg]] += moved;
        touched = true;
      }
    }
    // Piernas: nada por encima de la cadera, y cada lado con la suya
    const lw = legs.map((l) => sumOf(o, l.set));
    if (lw[0] + lw[1] > 0.001) {
      let cap = 1 - smooth(hipY + 0.03, hipY + 0.16, v.y);
      if (cloth) {
        const d = Math.min(...legs.map((l) => nearestOnChain(v, l.chain).d));
        const kneeY = Math.min(legs[0].chain[1].y, legs[1].chain[1].y);
        cap = Math.min(cap, 1 - smooth(cloth, cloth + 0.04, d) * smooth(kneeY - 0.2, kneeY - 0.05, v.y));
      }
      const w = lw[0] + lw[1];
      if (w > cap) {
        for (const l of legs) for (const b of l.set) D[o + b] *= cap / w;
        for (const [b, k] of spineShare(v.y, spine)) D[o + b] += (w - cap) * k;
        touched = true;
      }
      const near = legs.map((l) => nearestOnChain(v, l.chain));
      // Un vértice casi entero de una pierna y cerca de ella se queda como está (el tacón junto al otro pie)
      const main = lw[0] >= lw[1] ? 0 : 1;
      if (!skirt && lw[main] > 0.85 * (lw[0] + lw[1]) && near[main].d < Math.max(0.09, near[1 - main].d * 1.5)) {
        if (touched) normalizeRow(D, o, bones);
        changed += touched;
        continue;
      }
      const half = skirt || 0.02 + 0.05 * smooth(hipY - 0.16, hipY - 0.04, v.y);
      const left = smooth(-half, half, near[1].d - near[0].d);
      const share = [left, 1 - left];
      const now = legs.map((l) => sumOf(o, l.set));
      const tot = now[0] + now[1];
      for (const k of [0, 1]) {
        const max = skirt ? share[k] * tot : Math.min(1, share[k] * 1.0001) * tot;
        if (now[k] <= max + 1e-4) continue;
        const extra = now[k] - max;
        for (const b of legs[k].set) D[o + b] *= max / now[k];
        // Al mismo segmento de la otra pierna
        const other = legs[1 - k];
        const seg = near[1 - k].seg, t = near[1 - k].t;
        const n1 = `${other.S}${['UpLeg', 'Leg', 'Foot'][Math.min(2, seg)]}`;
        const n2 = `${other.S}${['Leg', 'Foot', 'ToeBase'][Math.min(2, seg)]}`;
        const f = smooth(0.85, 1.15, t);
        D[o + I(n1)] += extra * (1 - f);
        if (I(n2) >= 0) D[o + I(n2)] += extra * f;
        else D[o + I(n1)] += extra * f;
        touched = true;
        break;
      }
    }
    if (touched) {
      changed++;
      normalizeRow(D, o, bones);
    }
  }
  return { changed, armRadius: arms.map((a) => a.r.map((x) => +x.toFixed(3))) };
}

/**
 * Piezas sueltas de la malla pegadas al tronco (la mochila, las cartucheras, el radio): rígidas, con el reparto de la
 * columna a la altura de su centro. Dobladas con la espalda se estiraban (el fondo de la mochila se quedaba en la cadera al
 * agacharse). Deja en s.rigid las que ya no toca la difusión.
 */
export function stiffenLoose(s) {
  const { D, m, bones, names, joints, p } = s;
  const I = (n) => names.indexOf(n);
  const P = (n) => joints[I(n)];
  const spine = ['Hips', 'Spine02', 'Spine01', 'Spine'].map((n, k, a) => ({ i: I(n), y: k + 1 < a.length ? (P(n).y + P(a[k + 1]).y) / 2 : (P(n).y + P('neck').y) / 2 }));
  const part = partsOf(s);
  const isHead = names.map((n) => /^(neck|Head|head)/.test(n));
  const seen = new Uint8Array(m);
  s.rigid = new Uint8Array(m);
  const comps = [];
  for (let v = 0; v < m; v++) {
    if (seen[v]) continue;
    const list = [v];
    seen[v] = 1;
    for (let k = 0; k < list.length; k++) for (const [u] of s.nb[list[k]]) if (!seen[u]) {
      seen[u] = 1;
      list.push(u);
    }
    comps.push(list);
  }
  comps.sort((a, b) => b.length - a.length);
  let n = 0;
  for (const list of comps.slice(1)) {
    if (list.length > m * 0.2) continue;
    let torso = 0, head = 0, y = 0;
    for (const v of list) {
      if (part[v] === 5) torso++;
      for (let b = 0; b < bones; b++) if (isHead[b]) head += D[v * bones + b];
      y += p[v * 3 + 1];
    }
    if (torso < list.length * 0.9 || head > list.length * 0.15) continue;
    const share = spineShare(y / list.length, spine);
    for (const v of list) {
      for (let b = 0; b < bones; b++) D[v * bones + b] = share.get(b) || 0;
      s.rigid[v] = 1;
    }
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// Cortes
// ---------------------------------------------------------------------------------------------------------------

/**
 * Trozos que los cortes dejaron sueltos (un pedazo de puño o de codo que se quedaba flotando donde estaba el brazo en el
 * enlace): cada uno vuelve con la pieza con la que comparte más puntos, con sus pesos. Devuelve cuántos volvieron.
 */
export function reattach(s, maxShare = 0.04) {
  const { D, m, bones, p } = s;
  const comp = new Int32Array(m).fill(-1);
  const lists = [];
  for (let v = 0; v < m; v++) {
    if (comp[v] >= 0) continue;
    const list = [v];
    comp[v] = lists.length;
    for (let k = 0; k < list.length; k++) for (const [u] of s.nb[list[k]]) if (comp[u] < 0) {
      comp[u] = lists.length;
      list.push(u);
    }
    lists.push(list);
  }
  const at = new Map();
  for (let v = 0; v < m; v++) {
    if (!s.nb[v].length) continue;
    const k = `${Math.round(p[v * 3] * 2e4)},${Math.round(p[v * 3 + 1] * 2e4)},${Math.round(p[v * 3 + 2] * 2e4)}`;
    (at.get(k) || at.set(k, []).get(k)).push(v);
  }
  const twins = new Map();
  for (const l of at.values()) if (l.length > 1) for (const v of l) twins.set(v, l);
  let n = 0;
  for (let c = 0; c < lists.length; c++) {
    const list = lists[c];
    if (list.length < 2 || list.length > m * maxShare) continue;
    // Piezas mayores con las que comparte puntos
    const shared = new Map();
    for (const v of list) for (const u of twins.get(v) || []) if (lists[comp[u]].length > list.length) shared.set(comp[u], (shared.get(comp[u]) || 0) + 1);
    if (!shared.size) {
      // Esquirla suelta desde el modelo (la punta de un dedo del Vago): con el punto más cercano de otra pieza, rígida
      if (list.length > 40) continue;
      let best = 4e-4, near = -1;
      for (const v of list) {
        for (let u = 0; u < m; u++) {
          if (comp[u] === c || lists[comp[u]].length <= 40) continue;
          const d = (p[u * 3] - p[v * 3]) ** 2 + (p[u * 3 + 1] - p[v * 3 + 1]) ** 2 + (p[u * 3 + 2] - p[v * 3 + 2]) ** 2;
          if (d < best) [best, near] = [d, u];
        }
      }
      if (near < 0) continue;
      for (const v of list) for (let b = 0; b < bones; b++) D[v * bones + b] = D[near * bones + b];
      n++;
      continue;
    }
    const home = [...shared].sort((a, b) => b[1] - a[1])[0][0];
    // Los puntos compartidos toman sus pesos y los de dentro se rellenan por difusión desde ellos
    const set = new Set();
    for (const v of list) {
      const u = (twins.get(v) || []).find((x) => comp[x] === home);
      if (u === undefined) continue;
      for (let b = 0; b < bones; b++) D[v * bones + b] = D[u * bones + b];
      set.add(v);
    }
    for (let it = 0; it < 40 && set.size < list.length; it++) {
      for (const v of list) {
        if (set.has(v)) continue;
        const from = s.nb[v].filter(([u]) => set.has(u));
        if (!from.length) continue;
        for (let b = 0; b < bones; b++) D[v * bones + b] = from.reduce((a, [u]) => a + D[u * bones + b], 0) / from.length;
        set.add(v);
      }
    }
    n++;
  }
  return n;
}

/**
 * Parte que manda en un vértice: 1/2 brazo izquierdo/derecho, 3/4 pierna izquierda/derecha, 5 tronco y cabeza.
 */
function partsOf(s) {
  const { D, m, bones, names } = s;
  const part = names.map((n) => (/^Left(Arm|ForeArm|Hand)/.test(n) ? 1 : /^Right(Arm|ForeArm|Hand)/.test(n) ? 2 : /^Left(UpLeg|Leg|Foot|ToeBase)/.test(n) ? 3 : /^Right(UpLeg|Leg|Foot|ToeBase)/.test(n) ? 4 : 5));
  const out = new Uint8Array(m);
  const sum = new Float64Array(6);
  for (let v = 0; v < m; v++) {
    sum.fill(0);
    for (let b = 0; b < bones; b++) sum[part[b]] += D[v * bones + b];
    let k = 1;
    for (let q = 2; q < 6; q++) if (sum[q] > sum[k]) k = q;
    out[v] = sum[k] > 0 ? k : 5;
  }
  return out;
}

/**
 * Corta los triángulos que unen partes que no se tocan: brazo con pierna o con el tronco por debajo de la axila, y una
 * pierna con la otra por debajo de la entrepierna. El triángulo queda entero con un lado (el brazo o el cuerpo, el que
 * tiene más cerca; entre piernas, el de la mayoría): los vértices del otro se duplican con los pesos de ese lado.
 * @param {object} s makeSurface
 * @param {{ armpitDrop?: number, crotchDrop?: number, extra?: (t: number) => boolean }} [o] extra: triángulos de más
 */
export function cutWebs(s, { armpitDrop = 0.13, crotchDrop = 0.16, legs = true, arms = true, extra = null } = {}) {
  const { names, joints, p, bones } = s;
  const P = (n) => joints[names.indexOf(n)];
  const armY = { 1: P('LeftArm').y - armpitDrop, 2: P('RightArm').y - armpitDrop };
  const crotchY = Math.min(P('LeftUpLeg').y, P('RightUpLeg').y) - crotchDrop;
  const part = partsOf(s);
  const shell = shellDistances(s);
  const dup = new Map();
  const add = [];
  let cut = 0;
  for (let t = 0; t < s.tri.length; t += 3) {
    const vs = [s.tri[t], s.tri[t + 1], s.tri[t + 2]];
    const ps = vs.map((v) => part[v]);
    const arm = ps.find((x) => x < 3);
    let keep = 0;
    const y = (p[vs[0] * 3 + 1] + p[vs[1] * 3 + 1] + p[vs[2] * 3 + 1]) / 3;
    if (arm && arms && ps.some((x) => x >= 3) && (y < armY[arm] || ps.some((x) => x === 3 || x === 4))) {
      // Del lado al que más se acerca (el puño y el codo son del brazo aunque la costura llegue a la cadera)
      const near = vs.reduce((a, v) => a + shell.arm[v] - shell.body[v], 0);
      keep = near < 0 ? arm : ps.find((x) => x >= 3);
    }
    else if (legs && ps.includes(3) && ps.includes(4) && y < crotchY) keep = ps.filter((x) => x === 3).length > ps.filter((x) => x === 4).length ? 3 : 4;
    else if (extra?.(t / 3)) {
      const c = ps.slice().sort((a, b) => ps.filter((x) => x === b).length - ps.filter((x) => x === a).length);
      if (new Set(ps).size > 1) keep = c[0];
    }
    if (!keep) continue;
    const anchor = vs[ps.indexOf(keep)];
    for (let e = 0; e < 3; e++) {
      const other = arm && keep >= 3 ? ps[e] < 3 : ps[e] !== keep;
      if (!other) continue;
      const key = `${vs[e]}_${keep}`;
      let d = dup.get(key);
      if (d === undefined) {
        d = s.m + add.length;
        dup.set(key, d);
        add.push([vs[e], anchor]);
      }
      s.tri[t + e] = d;
    }
    cut++;
  }
  if (!add.length) return { cut: 0, dup: 0 };
  const grown = (arr, size, from) => {
    const a = new Float32Array((s.m + add.length) * size);
    a.set(arr);
    add.forEach((x, k) => a.set(arr.subarray(x[from] * size, x[from] * size + size), (s.m + k) * size));
    return a;
  };
  s.p = grown(s.p, 3, 0);
  s.nrm = grown(s.nrm, 3, 0);
  s.D = grown(s.D, bones, 1);
  if (s.rigid) {
    const r = new Uint8Array(s.m + add.length);
    r.set(s.rigid);
    s.rigid = r;
  }
  s.m += add.length;
  linkNeighbours(s);
  return { cut, dup: add.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Difusión
// ---------------------------------------------------------------------------------------------------------------

/**
 * Límites que la difusión no puede pasar (si no, mete un poco de pierna en el pecho o de brazo en el centro de la espalda
 * y con más de cuatro huesos por vértice la poda a cuatro vuelve a abrir saltos): cuánto puede pesar cada vértice a cada
 * brazo (por distancia a él) y a las piernas (por altura), y el reparto del tronco en la columna por su altura.
 */
function looseCaps(s, { wideSleeves }) {
  const { p, m, names, joints } = s;
  const I = (n) => names.indexOf(n);
  const P = (n) => joints[I(n)];
  const v = new THREE.Vector3();
  const hipY = Math.min(P('LeftUpLeg').y, P('RightUpLeg').y);
  const spine = ['Hips', 'Spine02', 'Spine01', 'Spine'].map((n, k, a) => ({ i: I(n), y: k + 1 < a.length ? (P(n).y + P(a[k + 1]).y) / 2 : (P(n).y + P('neck').y) / 2 }));
  const arm = SIDES.map((S) => {
    const chain = [P(`${S}Arm`), P(`${S}ForeArm`), P(`${S}Hand`)].map((x) => x.clone());
    chain.push(chain[2].clone().add(chain[2].clone().sub(chain[1]).normalize().multiplyScalar(HAND_LEN)));
    const cap = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const c = nearestOnChain(v.fromArray(p, i * 3), chain);
      cap[i] = wideSleeves && c.seg >= 1 ? 1 : 1 - smooth(0.11, 0.21, c.d);
    }
    return { cap, set: names.map((n, i) => (new RegExp(`^${S}(Arm|ForeArm|Hand)`).test(n) ? i : -1)).filter((i) => i >= 0) };
  });
  const leg = { cap: new Float32Array(m), set: names.map((n, i) => (/(UpLeg|Leg|Foot|ToeBase)$/.test(n) ? i : -1)).filter((i) => i >= 0) };
  const share = [];
  for (let i = 0; i < m; i++) {
    const y = p[i * 3 + 1];
    leg.cap[i] = 1 - smooth(hipY + 0.04, hipY + 0.2, y);
    share.push([...spineShare(y, spine)]);
  }
  return { limbs: [...arm, leg], share, spineSet: spine.map((x) => x.i) };
}

/**
 * Vértices que la difusión no toca: el brazo pasada la axila y la pierna pasada la ingle que ya son de su extremidad.
 * En mallas de pocos triángulos (el paisa) el codo y la rodilla doblados también pasan del límite, y difundirlos dejaba
 * el brazo entero mitad brazo y mitad antebrazo, de goma (y sin antebrazo donde poner la venda).
 */
function limbCores(s, { skirt = 0, wideSleeves = false } = {}) {
  const { D, p, m, bones, names, joints } = s;
  const P = (n) => joints[names.indexOf(n)];
  const v = new THREE.Vector3();
  const limbs = [];
  for (const S of SIDES) {
    if (!wideSleeves) limbs.push({ chain: ['Arm', 'ForeArm', 'Hand'].map((n) => P(S + n)), set: names.map((n, i) => (new RegExp(`^${S}(Arm|ForeArm|Hand)`).test(n) ? i : -1)).filter((i) => i >= 0), from: 0.55 });
    if (!skirt) limbs.push({ chain: ['UpLeg', 'Leg', 'Foot'].map((n) => P(S + n)), set: names.map((n, i) => (new RegExp(`^${S}(UpLeg|Leg|Foot|ToeBase)`).test(n) ? i : -1)).filter((i) => i >= 0), from: 0.5 });
  }
  const core = new Uint8Array(m);
  for (let i = 0; i < m; i++) {
    v.fromArray(p, i * 3);
    for (const l of limbs) {
      let w = 0;
      for (const b of l.set) w += D[i * bones + b];
      if (w < 0.92) continue;
      const c = nearestOnChain(v, l.chain);
      if (c.d < 0.11 && (c.seg >= 1 || c.t > l.from)) core[i] = 1;
    }
  }
  return core;
}

/** Aplica los límites al vértice v con fuerza k. */
function applyCaps(D, o, v, caps, k) {
  let extra = 0;
  for (const l of caps.limbs) {
    let w = 0;
    for (const b of l.set) w += D[o + b];
    const over = w - l.cap[v];
    if (over <= 1e-4) continue;
    const f = 1 - (over * k) / w;
    for (const b of l.set) D[o + b] *= f;
    extra += over * k;
  }
  let torso = extra;
  for (const b of caps.spineSet) {
    torso += D[o + b] * k;
    D[o + b] *= 1 - k;
  }
  for (const [b, w] of caps.share[v]) D[o + b] += torso * w;
}

/**
 * Difunde los pesos alrededor de los triángulos estirados hasta que ninguno pase de `limit` o deje de mejorar. Las manos
 * (dedos añadidos) no se tocan.
 * @param {object} s makeSurface (D se modifica)
 * @param {Array<{ name: string, M: Float32Array }>} poses
 */
export function relax(s, poses, { limit = 0.03, rounds = 60, radius = 0.05, maxRadius = 0.16, wideSleeves = false, skirt = 0, log = () => {} } = {}) {
  const caps = looseCaps(s, { wideSleeves });
  const { m, bones, names, tri } = s;
  const isHand = names.map((x) => /Hand/.test(x));
  const fixed = limbCores(s, { skirt, wideSleeves });
  for (let v = 0; v < m; v++) {
    let h = 0;
    for (let b = 0; b < bones; b++) if (isHand[b]) h += s.D[v * bones + b];
    if (h > 0.6 || s.rigid?.[v]) fixed[v] = 1;
  }
  let picks = null, best = Infinity, bestD = null, worse = 0;
  const next = new Float32Array(bones);
  for (let r = 0; r <= rounds; r++) {
    const full = r % 5 === 0;
    const res = stretchOf(s, poses, full ? null : picks);
    if (full) {
      // Las poses que más estiran cada lámina bastan entre medidas completas
      const n = new Map();
      for (let t = 0; t < res.grow.length; t++) if (res.grow[t] > limit * 0.8 && res.at[t] >= 0) n.set(res.at[t], (n.get(res.at[t]) || 0) + res.grow[t]);
      picks = [...n].sort((a, b) => b[1] - a[1]).slice(0, 40).map((x) => x[0]);
      const cost = stretchCost(res, limit);
      log(`    ronda ${r}: coste ${cost.toFixed(3)}`);
      if (cost < best * 0.98) {
        best = cost;
        bestD = s.D.slice();
        worse = 0;
      } else if (++worse >= 3) break;
      if (cost === 0) break;
    }
    // Fuerza por vértice: 1 en la lámina, 0 a `rad` metros por la superficie
    const rad = Math.min(maxRadius, radius + r * 0.004);
    const dist = new Float32Array(m).fill(Infinity);
    let front = [];
    for (let t = 0; t < res.grow.length; t++) {
      if (!(res.grow[t] > limit && res.ratio[t] > 1.6)) continue;
      for (let e = 0; e < 3; e++) {
        const v = tri[t * 3 + e];
        if (dist[v] > 0) {
          dist[v] = 0;
          front.push(v);
        }
      }
    }
    if (!front.length) continue;
    while (front.length) {
      const nextFront = [];
      for (const v of front) {
        for (const [u, d] of s.nb[v]) {
          const q = dist[v] + d;
          if (q < rad && q < dist[u] - 1e-6) {
            dist[u] = q;
            nextFront.push(u);
          }
        }
      }
      front = nextFront;
    }
    const D = s.D;
    for (let it = 0; it < 6; it++) {
      for (let v = 0; v < m; v++) {
        if (!(dist[v] < rad) || fixed[v]) continue;
        const a = 0.6 * (1 - dist[v] / rad);
        next.fill(0);
        let sum = 0;
        for (const [u, d] of s.nb[v]) {
          const w = 1 / Math.max(d, 0.004);
          sum += w;
          for (let b = 0; b < bones; b++) next[b] += w * D[u * bones + b];
        }
        if (!sum) continue;
        for (let b = 0; b < bones; b++) D[v * bones + b] += a * (next[b] / sum - D[v * bones + b]);
        applyCaps(D, v * bones, v, caps, a);
      }
    }
  }
  if (bestD) s.D = bestD;
  return best;
}

/**
 * Todo el arreglo de un cuerpo: anatomía, cortes y difusión (dos pasadas: lo que tras la primera sigue siendo una lámina
 * entre dos partes distintas también se corta).
 * @param {object} s makeSurface
 * @param {Array<{ name: string, M: Float32Array }>} poses
 * @param {{ wideSleeves?: boolean, skirt?: number, anatomy?: boolean, legCuts?: boolean, limit?: number, log?: (m: string) => void }} [o]
 */
export function repairSkin(s, poses, o = {}) {
  const log = o.log || (() => {});
  const say = (tag) => {
    const r = stretchOf(s, poses);
    let n = 0, max = 0;
    for (let t = 0; t < r.grow.length; t++) {
      if (r.grow[t] > 0.05 && r.ratio[t] > 2.2) n++;
      max = Math.max(max, r.grow[t]);
    }
    log(`  ${tag}: peor ${(max * 100).toFixed(1)} cm, ${n} láminas, coste ${stretchCost(r).toFixed(1)}`);
    return r;
  };
  say('antes');
  if (o.anatomy !== false) {
    const a = anatomy(s, o);
    log(`  anatomía: ${a.changed} vértices, radio del brazo ${JSON.stringify(a.armRadius)}`);
  }
  if (o.stiffen !== false) log(`  piezas rígidas: ${stiffenLoose(s)}`);
  const legs = o.legCuts !== false && !o.skirt;
  log(`  cortes: ${JSON.stringify(cutWebs(s, { legs, ...o.cuts }))}, trozos devueltos: ${reattach(s)}`);
  relax(s, poses, { wideSleeves: o.wideSleeves, skirt: o.skirt, limit: o.limit });
  const r = say('difusión');
  const c = cutWebs(s, { legs, ...o.cuts, extra: (t) => r.grow[t] > (o.cutOver ?? 0.07) && r.ratio[t] > 2.5 });
  log(`  cortes: ${JSON.stringify(c)}, trozos devueltos: ${c.cut ? reattach(s) : 0}`);
  if (c.cut) {
    relax(s, poses, { wideSleeves: o.wideSleeves, skirt: o.skirt, limit: o.limit });
    say('final');
  }
  return s;
}
