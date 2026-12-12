// tools/lib/itemClip.mjs
// Cuánto atraviesa el cuerpo (y el suelo) lo que un personaje lleva encima en tercera persona: el arma larga o el
// lanzacohetes a la espalda, la pistola del muslo, el machete del cinto y el escudo (a la espalda o levantado), en cada
// estado del juego y con el avatar de verdad (avatarNode.mjs). La profundidad de un punto es su distancia al vértice más
// cercano de la piel cuando queda por detrás de él (contra su normal).
import * as THREE from 'three';
import { bodyOf, skinBody, bonePart } from './skinStretch.mjs';

const G = 'ground';
/** [nombre, argumentos]: state, mode, speed, crouch, slide, heal, emote, t (s medidos), weapon (en la mano). */
export const CLIP_STATES = Object.freeze([
  ['reposo', { mode: 'idle', t: 0.4 }],
  ['andar', { mode: 'walk', speed: 4.2, t: 0.8 }],
  ['esprint', { mode: 'sprint', speed: 6.4, t: 0.8 }],
  ['agachado', { mode: 'crouch_idle', crouch: true, t: 0.3 }],
  ['agachado andando', { mode: 'crouch_walk', crouch: true, speed: 3, t: 0.9 }],
  ['cuerpo a tierra', { mode: 'prone_idle', t: 0.3 }],
  ['arrastrarse', { mode: 'prone_crawl', speed: 1.1, t: 1.2 }],
  ['saltar', { mode: 'jump', t: 0.6 }],
  ['deslizar', { mode: 'slide', slide: true, t: 0.5 }],
  ['nadar', { mode: 'swim', state: 'swimming', speed: 3, t: 1.2 }],
  ['vehículo', { mode: 'vehicle', state: 'vehicle', t: 0.3 }],
  ['paracaídas', { mode: 'fall', state: 'parachuting', t: 0.3 }],
  ['salsa', { mode: 'idle', emote: 'salsa', t: 4 }],
  ['caballito', { mode: 'idle', emote: 'caballito', t: 5 }],
  ['curarse', { mode: 'idle', heal: true, t: 2 }],
  ['reanimar', { mode: 'reviving', heal: true, t: 1 }]
]);

/** Puntos (mundo) de las mallas visibles de un objeto: vértices y puntos repartidos por las caras grandes. */
export function itemPoints(obj, max = 500) {
  const out = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const flash = obj.userData.muzzleFlash;
  const shown = (o) => {
    for (let p = o; p; p = p.parent) {
      if (!p.visible) return false;
      if (p === obj) return true;
    }
    return true;
  };
  obj.updateWorldMatrix(true, true);
  obj.traverse((o) => {
    if (!o.isMesh || o === flash || o.parent === flash || !shown(o) || o.name === 'shield-strap' || o.parent?.name === 'shield-strap') return;
    const p = o.geometry.attributes.position;
    const idx = o.geometry.index;
    const T = (idx ? idx.count : p.count) / 3;
    const at = (i, v) => v.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
    for (let t = 0; t < T; t++) {
      at(t * 3, a);
      at(t * 3 + 1, b);
      at(t * 3 + 2, c);
      const n = Math.max(1, Math.min(8, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / 0.06)));
      for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) out.push(a.x + ((b.x - a.x) * i + (c.x - a.x) * j) / n, a.y + ((b.y - a.y) * i + (c.y - a.y) * j) / n, a.z + ((b.z - a.z) * i + (c.z - a.z) * j) / n);
    }
  });
  const k = Math.ceil(out.length / 3 / max);
  if (k <= 1) return out;
  return out.filter((_, i) => Math.floor(i / 3) % k === 0);
}

/**
 * Lo que un objeto se mete en la piel: { depth } (m; percentil 98 de sus puntos, para no contar un vértice suelto), part
 * (parte del cuerpo) y low (lo más bajo, m).
 * @param {any} b bodyOf ya posado (skinBody)
 * @param {number[]} pts itemPoints
 * @param {(part: string) => boolean} [skip] partes que no cuentan (la mano que lo sostiene)
 */
export function penetration(b, pts, skip = () => false) {
  const { out: P, n, J, names, mesh } = b;
  if (!b._parts) {
    b._parts = Array.from({ length: n }, (_, i) => bonePart(names[J[i * 4]]));
    const N = mesh.geometry.attributes.normal;
    const nm = new THREE.Matrix3().getNormalMatrix(mesh.bindMatrix);
    const v = new THREE.Vector3();
    b._normal = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize().toArray(b._normal, i * 3);
  }
  // Rejilla de 6 cm con los vértices que cuentan
  const C = 0.06;
  const grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / C)},${Math.floor(y / C)},${Math.floor(z / C)}`;
  const skipped = new Map();
  for (let i = 0; i < n; i++) {
    const part = b._parts[i];
    if (!skipped.has(part)) skipped.set(part, skip(part));
    const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  const M = mesh.skeleton.boneMatrices;
  const depths = [];
  const parts = new Map();
  let low = Infinity;
  for (let q = 0; q < pts.length; q += 3) {
    const x = pts[q], y = pts[q + 1], z = pts[q + 2];
    low = Math.min(low, y);
    let best = Infinity, bi = -1;
    const gx = Math.floor(x / C), gy = Math.floor(y / C), gz = Math.floor(z / C);
    for (let r = 0; r <= 3 && (bi < 0 || r * C < Math.sqrt(best) + C); r++) {
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
        if (Math.max(Math.abs(i), Math.abs(j), Math.abs(k)) !== r) continue;
        const l = grid.get(`${gx + i},${gy + j},${gz + k}`);
        if (!l) continue;
        for (const v of l) {
          const d = (P[v * 3] - x) ** 2 + (P[v * 3 + 1] - y) ** 2 + (P[v * 3 + 2] - z) ** 2;
          if (d < best) [best, bi] = [d, v];
        }
      }
    }
    if (bi < 0 || skipped.get(b._parts[bi])) continue;
    const m = J[bi * 4] * 16;
    const a = b._normal[bi * 3], c = b._normal[bi * 3 + 1], e = b._normal[bi * 3 + 2];
    const nx = M[m] * a + M[m + 4] * c + M[m + 8] * e, ny = M[m + 1] * a + M[m + 5] * c + M[m + 9] * e, nz = M[m + 2] * a + M[m + 6] * c + M[m + 10] * e;
    const l = Math.hypot(nx, ny, nz) || 1;
    const d = Math.sqrt(best);
    const along = ((x - P[bi * 3]) * nx + (y - P[bi * 3 + 1]) * ny + (z - P[bi * 3 + 2]) * nz) / l;
    if (along < -0.5 * d) {
      depths.push(d);
      const part = b._parts[bi];
      parts.set(part, Math.max(parts.get(part) || 0, d));
    }
  }
  depths.sort((a, c) => c - a);
  const skipN = Math.floor(pts.length / 3 * 0.02);
  return { depth: depths[skipN] || 0, part: [...parts].sort((a, c) => c[1] - a[1])[0]?.[0] || '', low };
}

/**
 * Recorre los estados con lo que se lleva y devuelve, por objeto y estado, lo peor: { item: { estado: { depth, part, low } } }.
 * @param {any} avatar createVoxelAvatar
 * @param {{ syncShield?: Function, shield?: boolean, weapon?: string, owned?: string[], states?: string[], step?: number, onSample?: Function }} o
 */
export function sweepItems(avatar, { syncShield = null, shield = false, weapon = 'assault_rifle', owned = [], states = null, step = 0.2, onSample = null } = {}) {
  const b = bodyOf(avatar);
  const res = {};
  const note = (item, state, r) => {
    const s = (res[item] ??= {});
    const w = s[state];
    if (!w || r.depth > w.depth) s[state] = { depth: r.depth, part: r.part, low: Math.min(w?.low ?? Infinity, r.low) };
    else w.low = Math.min(w.low, r.low);
  };
  avatar.setWeapon(weapon);
  avatar.setStowedWeapons?.(Object.fromEntries(owned.map((id) => [id, true])));
  let seq = 0;
  for (const [name, a] of CLIP_STATES) {
    if (states && !states.includes(name)) continue;
    const dt = 1 / 20;
    const warm = a.emote ? 0.5 : 0.7;
    if (a.emote) avatar.setEmote(`${a.emote}#i${++seq}`);
    const every = Math.round(step / dt);
    for (let i = 0; i * dt < warm + a.t; i++) {
      const state = a.state || G;
      avatar.animate(i * 0.2, state, weapon, -0.05, a.mode, dt, Boolean(a.slide), Boolean(a.crouch), Boolean(a.heal), a.speed || 0, -1, null);
      if (syncShield) syncShield(avatar, { hp: shield ? 200 : 0, equipped: weapon, state, alive: true, healing: a.heal, moveMode: a.mode, emote: a.emote });
      if (i * dt < warm || i % every) continue;
      avatar.root.updateMatrixWorld(true);
      skinBody(b);
      onSample?.(name, i * dt, b);
      for (const id of ['assault_rifle', 'sniper', 'rocket_launcher', 'pistol', 'fists']) {
        const w = avatar.weapons[id];
        if (id === weapon || !w?.visible || !w.parent?.name.startsWith('holster_') || !w.parent.visible) continue;
        note(w.parent.name.slice(8), name, penetration(b, itemPoints(w)));
      }
      const sh = avatar._shieldProp;
      if (sh?.visible) {
        const held = sh.parent === avatar.root;
        note(held ? 'escudo levantado' : 'escudo a la espalda', name, penetration(b, itemPoints(sh, 900), held ? (p) => p === 'manoI' || p === 'brazoI' : undefined));
        if (held) {
          const gun = avatar.weapons[weapon];
          if (gun?.visible) note('arma y escudo', name, overlap(itemPoints(gun), sh));
        }
      }
    }
    if (a.emote) {
      avatar.setEmote('');
      for (let i = 0; i < 10; i++) avatar.animate(0, G, weapon, 0, 'idle', dt, false, false, false, 0, -1, null);
    }
  }
  avatar.setStowedWeapons?.({});
  return res;
}

/** Cuántos puntos del arma quedan dentro del panel del escudo o lo cruzan (profundidad en su grosor, m). */
function overlap(pts, shield) {
  const inv = new THREE.Matrix4().copy(shield.matrixWorld).invert();
  const v = new THREE.Vector3();
  let front = 0, back = 0;
  for (let i = 0; i < pts.length; i += 3) {
    v.set(pts[i], pts[i + 1], pts[i + 2]).applyMatrix4(inv);
    if (Math.abs(v.x) > 0.275 || v.y < 0.005 || v.y > 0.915) continue;
    if (v.z > 0.015) front = Math.max(front, v.z);
    if (v.z < -0.015) back = Math.max(back, -v.z);
  }
  // Lo cruza si hay arma a los dos lados del panel dentro de su contorno
  return { depth: Math.min(front, back), part: 'panel', low: Infinity };
}
