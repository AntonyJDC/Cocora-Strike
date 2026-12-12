// tools/lib/skinStretch.mjs
// Estiramiento de la piel de un personaje: pasa el cuerpo por los gestos y las posturas del juego con el avatar de
// verdad (avatarNode.mjs) y compara cada arista de cada triángulo con su longitud en la pose de enlace. Los pesos mal
// repartidos por el rigging automático (una axila pesada al costado, una mano al muslo, el pelo al brazo) se ven como
// láminas: triángulos que crecen muchos centímetros; una articulación sana estira 1-3 cm.
import * as THREE from 'three';

/** Un triángulo es una lámina si una arista crece más de SHEET_M metros y a más de SHEET_RATIO veces su longitud. */
export const SHEET_M = 0.05;
export const SHEET_RATIO = 2.2;

const DANCES = [['salsa', 7.9], ['vallenato', 7.9], ['caballito', 10.1], ['porro', 11.2], ['raya', 5.9]];
const G = 'ground';
/**
 * Posturas: [nombre, s de calentamiento, s medidos, (avatar) => void, argumentos de animate]. weapon: el arma en la mano.
 */
const POSES = [
  { name: 'reposo', warm: 0.6, len: 0.4, mode: 'idle' },
  { name: 'correr', warm: 0.5, len: 0.75, mode: 'walk', speed: 4.2 },
  { name: 'esprint', warm: 0.5, len: 0.75, mode: 'sprint', speed: 6.4 },
  { name: 'sin arma', warm: 0.5, len: 0.75, mode: 'sprint', speed: 6.4, weapon: 'fists' },
  { name: 'agachado', warm: 0.6, len: 1, mode: 'crouch_walk', speed: 3, crouch: true },
  { name: 'cuerpo a tierra', warm: 0.8, len: 0.3, mode: 'prone_idle' },
  { name: 'arrastrarse', warm: 0.6, len: 1.2, mode: 'prone_crawl', speed: 1.1 },
  { name: 'nadar', warm: 0.6, len: 1.4, mode: 'swim', state: 'swimming', speed: 3 },
  { name: 'saltar', warm: 0.1, len: 0.8, mode: 'jump' },
  { name: 'deslizar', warm: 0.2, len: 0.6, mode: 'slide', slide: true },
  { name: 'curarse', warm: 0.1, len: 3.5, mode: 'idle', heal: true },
  { name: 'reanimar', warm: 0.4, len: 1.4, mode: 'reviving', heal: true },
  { name: 'apuntar', warm: 0.6, len: 0.2, mode: 'idle', ads: true },
  { name: 'apuntar arriba', warm: 0.6, len: 0.2, mode: 'idle', ads: true, pitch: 0.9 },
  { name: 'apuntar abajo', warm: 0.6, len: 0.2, mode: 'idle', ads: true, pitch: -0.8 },
  { name: 'pistola', warm: 0.6, len: 0.2, mode: 'idle', ads: true, weapon: 'pistol' },
  { name: 'recargar', warm: 0.1, len: 2, mode: 'idle', reload: true },
  { name: 'caída libre', warm: 0.8, len: 0.4, mode: 'fall', state: 'skydiving' },
  { name: 'paracaídas', warm: 0.8, len: 0.3, mode: 'fall', state: 'parachuting' },
  { name: 'sentado', warm: 0.5, len: 0.2, mode: 'vehicle', state: 'vehicle' }
];

/** Parte del cuerpo de un hueso: brazoI/brazoD, manoI/manoD, piernaI/piernaD, tronco, cabeza. */
export function bonePart(name) {
  const s = name.startsWith('Left') ? 'I' : name.startsWith('Right') ? 'D' : '';
  if (/Hand/.test(name)) return `mano${s}`;
  if (/(Arm|ForeArm)$/.test(name)) return `brazo${s}`;
  if (/Shoulder$/.test(name)) return 'tronco';
  if (/(UpLeg|Leg|Foot|ToeBase)$/.test(name)) return `pierna${s}`;
  if (/^(neck|Head|head)/.test(name)) return 'cabeza';
  return 'tronco';
}

/** Malla con piel del cuerpo del avatar y lo necesario para medirla. */
export function bodyOf(avatar) {
  let mesh = null;
  avatar.root.traverse((o) => {
    if (o.isSkinnedMesh && o.geometry.index && o.skeleton.bones.some((b) => b.name === 'Hips') && (!mesh || o.geometry.index.count > mesh.geometry.index.count)) mesh = o;
  });
  const g = mesh.geometry;
  const n = g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) v.fromBufferAttribute(g.attributes.position, i).applyMatrix4(mesh.bindMatrix).toArray(pos, i * 3);
  const J = new Uint16Array(n * 4);
  const W = new Float32Array(n * 4);
  const a = g.attributes.skinIndex, w = g.attributes.skinWeight;
  const t = new THREE.Vector4();
  for (let i = 0; i < n; i++) {
    t.fromBufferAttribute(a, i).toArray(J, i * 4);
    t.fromBufferAttribute(w, i);
    const s = t.x + t.y + t.z + t.w || 1;
    t.multiplyScalar(1 / s).toArray(W, i * 4);
  }
  return { mesh, n, pos, J, W, index: g.index.array, out: new Float32Array(n * 3), names: mesh.skeleton.bones.map((b) => b.name) };
}

/** Vértices en el mundo con la pose actual (b.out). */
export function skinBody(b) {
  const { mesh, n, pos, J, W, out } = b;
  mesh.skeleton.update();
  const M = mesh.skeleton.boneMatrices;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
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
  return out;
}

const edge = (p, a, b) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);

/**
 * Recorre las posturas y acumula por triángulo el mayor crecimiento de una arista (m) y en qué postura.
 * @param {any} avatar createVoxelAvatar
 * @param {{ step?: number, dt?: number, poses?: string[], onSample?: (name: string, t: number, body: any) => void }} [opts] step: s entre medidas; dt: paso de la animación
 */
export function sweepBody(avatar, { step = 0.125, dt = 1 / 30, poses = null, onSample = null } = {}) {
  const b = bodyOf(avatar);
  const idx = b.index;
  const T = idx.length / 3;
  // Escala del enlace al mundo (la armadura va a ×0.01 y el cuerpo se iguala a 1.78 m)
  avatar.root.updateMatrixWorld(true);
  b.mesh.skeleton.update();
  const scale = new THREE.Matrix4().fromArray(b.mesh.skeleton.boneMatrices, 0).getMaxScaleOnAxis();
  const bind = new Float32Array(T * 3);
  for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) bind[t * 3 + e] = edge(b.pos, idx[t * 3 + e], idx[t * 3 + ((e + 1) % 3)]) * scale;
  const grow = new Float32Array(T);
  const ratio = new Float32Array(T);
  const where = new Uint16Array(T);
  const names = [];
  const worstOf = {};
  const sample = (name, t) => {
    avatar.root.updateMatrixWorld(true);
    const p = skinBody(b);
    onSample?.(name, t, b);
    let k = names.indexOf(name);
    if (k < 0) k = names.push(name) - 1;
    let worst = 0;
    for (let f = 0; f < T; f++) {
      let g = 0, r = 0;
      for (let e = 0; e < 3; e++) {
        const len = edge(p, idx[f * 3 + e], idx[f * 3 + ((e + 1) % 3)]);
        const d = len - bind[f * 3 + e];
        if (d > g) {
          g = d;
          r = len / Math.max(bind[f * 3 + e], 0.004);
        }
      }
      if (g > grow[f]) {
        grow[f] = g;
        ratio[f] = r;
        where[f] = k;
      }
      if (g > worst) worst = g;
    }
    worstOf[name] = Math.max(worstOf[name] ?? 0, worst);
  };
  const run = (p) => {
    const weapon = p.weapon || 'assault_rifle';
    avatar.setWeapon(weapon);
    avatar.setAds?.(Boolean(p.ads));
    const total = p.warm + p.len;
    const every = Math.max(1, Math.round(step / dt));
    for (let i = 0; i * dt < total; i++) {
      const t = i * dt;
      avatar.animate(i * 0.2, p.state || G, weapon, p.pitch ?? -0.05, p.mode, dt, Boolean(p.slide), Boolean(p.crouch), Boolean(p.heal), p.speed || 0, p.reload ? Math.min(1, t / total) : -1, null);
      if (t >= p.warm && (i % every === 0)) sample(p.name, t);
    }
    avatar.setAds?.(false);
  };
  const want = (n) => !poses || poses.includes(n);
  for (const p of POSES) if (want(p.name)) run(p);
  const idle = (dt) => avatar.animate(0, G, 'assault_rifle', -0.05, 'idle', dt, false, false, false, 0, -1, null);
  avatar.setWeapon('assault_rifle');
  let seq = 0;
  for (const [id, len] of DANCES) {
    if (!want(id)) continue;
    for (let i = 0; i < 10; i++) idle(1 / 30);
    avatar.setEmote(`${id}#${++seq}`);
    for (let t = 0; t < len; t += step) {
      idle(step);
      if (t > 0.3) sample(id, t);
    }
    avatar.setEmote('');
  }
  return { body: b, bind, grow, ratio, where, names, worstOf, scale };
}

const PLACE = (p, hipY, shoulderY) => (p > shoulderY - 0.3 ? 'alto' : p > hipY - 0.15 ? 'medio' : 'bajo');

/** Resumen del barrido: láminas (número, área), peor crecimiento y grupos por zona (partes que une y altura). */
export function summarizeStretch(r) {
  const { body: b, grow, ratio, where, names, scale } = r;
  const idx = b.index;
  const bones = b.mesh.skeleton.bones;
  const bindY = (n) => {
    const i = b.names.indexOf(n);
    return new THREE.Vector3().setFromMatrixPosition(b.mesh.skeleton.boneInverses[i].clone().invert()).y * scale;
  };
  const hipY = bindY('LeftUpLeg'), shoulderY = bindY('LeftArm');
  const partOfV = (v) => {
    let k = v * 4;
    for (let i = k + 1; i < v * 4 + 4; i++) if (b.W[i] > b.W[k]) k = i;
    return bonePart(bones[b.J[k]].name);
  };
  const groups = new Map();
  let sheets = 0, max = 0, sum = 0;
  for (let f = 0; f < grow.length; f++) {
    if (grow[f] > max) max = grow[f];
    if (!(grow[f] > SHEET_M && ratio[f] > SHEET_RATIO)) continue;
    sheets++;
    sum += grow[f];
    const vs = [idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]];
    const parts = [...new Set(vs.map(partOfV))].sort();
    const y = vs.reduce((s, v) => s + b.pos[v * 3 + 1], 0) / 3 * scale;
    const key = `${parts.join('+')} (${PLACE(y, hipY, shoulderY)})`;
    const g = groups.get(key) || { n: 0, max: 0, pose: '', tri: -1, at: null };
    g.n++;
    if (grow[f] > g.max) Object.assign(g, { max: grow[f], pose: names[where[f]], tri: f, at: [0, 1, 2].map((c) => +((b.pos[vs[0] * 3 + c] * scale).toFixed(2))) });
    groups.set(key, g);
  }
  return { tris: grow.length, sheets, max, sum, groups: [...groups].sort((a, c) => c[1].n * c[1].max - a[1].n * a[1].max).map(([zone, g]) => ({ zone, ...g })), worstOf: r.worstOf };
}

/**
 * Trozos de piel que se quedan flotando: piezas pequeñas de la malla (por posición y pesos) que en el enlace tocan otra
 * y en alguna pose se separan de todas. Devuelve la peor separación (m) y dónde.
 * @param {any} b bodyOf
 * @param {number} scale
 * @param {Float32Array[]} poses vértices en el mundo de algunas poses (skinBody)
 */
export function looseBits(b, scale, poses) {
  const { n, pos, index, J, W } = b;
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (a) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const join = (a, c) => { parent[find(a)] = find(c); };
  const at = new Map();
  for (let v = 0; v < n; v++) {
    const k = `${Math.round(pos[v * 3] * scale * 2e4)},${Math.round(pos[v * 3 + 1] * scale * 2e4)},${Math.round(pos[v * 3 + 2] * scale * 2e4)}`;
    const l = at.get(k) || at.set(k, []).get(k);
    const same = (u) => {
      let d = 0;
      for (let i = 0; i < 4; i++) {
        let w = W[v * 4 + i];
        for (let j = 0; j < 4; j++) if (J[u * 4 + j] === J[v * 4 + i]) w -= W[u * 4 + j];
        d += Math.abs(w);
      }
      return d < 0.5;
    };
    const u = l.find(same);
    if (u !== undefined) join(v, u);
    l.push(v);
  }
  for (let t = 0; t < index.length; t += 3) {
    join(index[t], index[t + 1]);
    join(index[t], index[t + 2]);
  }
  const used = new Set(index);
  const groups = new Map();
  for (const v of used) {
    const r = find(v);
    (groups.get(r) || groups.set(r, []).get(r)).push(v);
  }
  const dist = (q, v, r, s) => {
    let best = Infinity;
    const x = q[v * 3], y = q[v * 3 + 1], z = q[v * 3 + 2];
    for (const u of used) {
      if (find(u) === r) continue;
      const d = (q[u * 3] - x) ** 2 + (q[u * 3 + 1] - y) ** 2 + (q[u * 3 + 2] - z) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best) * s;
  };
  let worst = { gap: 0, at: null, verts: 0 };
  for (const [r, list] of groups) {
    if (list.length > n * 0.05) continue;
    const probe = list.filter((_, i) => i % Math.ceil(list.length / 3) === 0);
    if (Math.min(...probe.map((v) => dist(pos, v, r, scale))) > 0.02) continue;
    for (const q of poses) {
      const gap = Math.min(...probe.map((v) => dist(q, v, r, 1)));
      if (gap > worst.gap) worst = { gap, at: [0, 1, 2].map((k) => +(pos[list[0] * 3 + k] * scale).toFixed(2)), verts: list.length };
    }
  }
  return worst;
}
