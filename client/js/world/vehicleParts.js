// client/js/world/vehicleParts.js
// Piezas de los vehículos unidas en una sola malla con el color en los vértices (una llamada de dibujo por pieza que se
// mueve, o una para todo lo que no se mueve), y la unión de las mallas sueltas de los modelos por código.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _Y = new THREE.Vector3(0, 1, 0);

/** Junta geometrías con su color: `new PartsBuilder().box(...).tube(...).build()`. */
export class PartsBuilder {
  constructor() {
    /** @type {THREE.BufferGeometry[]} */
    this.list = [];
  }

  /**
   * @param {THREE.BufferGeometry} g (se queda con ella)
   * @param {THREE.ColorRepresentation} color
   * @param {number[]} [at]
   * @param {number[]} [rot] Euler XYZ
   */
  add(g, color, at = [0, 0, 0], rot = [0, 0, 0]) {
    g.applyMatrix4(_m.compose(_p.set(at[0], at[1], at[2]), _q.setFromEuler(_e.set(rot[0], rot[1], rot[2])), _s));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const n = g.attributes.position.count;
    _c.set(color);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([_c.r, _c.g, _c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (!g.index) g.setIndex(Array.from({ length: n }, (_, i) => i));
    this.list.push(g);
    return this;
  }

  /** Caja de w×h×d con su centro en (x, y, z). */
  box(w, h, d, x, y, z, color, rot) {
    return this.add(new THREE.BoxGeometry(w, h, d), color, [x, y, z], rot);
  }

  /** Tubo de radio r0 → r1 entre dos puntos. */
  tube(a, b, r0, color, r1 = r0, seg = 10, open = false) {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const g = new THREE.CylinderGeometry(r1, r0, va.distanceTo(vb), seg, 1, open);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_Y, vb.clone().sub(va).normalize()));
    const c = va.add(vb).multiplyScalar(0.5);
    return this.add(g, color, [c.x, c.y, c.z]);
  }

  /** Sólido de revolución sobre +Z: puntos [z, r], de atrás adelante. */
  lathe(points, color, seg = 14, at) {
    const g = new THREE.LatheGeometry(points.map(([z, r]) => new THREE.Vector2(Math.max(r, 1e-4), z)), seg);
    g.rotateX(Math.PI / 2); // el eje +Y del torno pasa a +Z
    return this.add(g, color, at);
  }

  /**
   * Aleta plana: contorno en el plano (z, radio) con grosor, girada `angle` sobre +Z.
   * @param {number[][]} outline [z, r] de cuatro esquinas
   */
  fin(outline, thick, angle, color) {
    const pos = [];
    for (const s of [-1, 1]) for (const [z, r] of outline) pos.push((s * thick) / 2, r, z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    return this.add(flat, color, [0, 0, 0], [0, 0, angle]);
  }

  /** @returns {THREE.BufferGeometry} */
  build() {
    const g = mergeGeometries(this.list, false);
    for (const p of this.list) p.dispose();
    this.list.length = 0;
    g.computeBoundingSphere();
    return g;
  }
}

/** Nodos con nombre (o marcados) que alguien busca o mueve: la unión no los toca. */
const isAnchor = (o) => Boolean(o.name) || Object.keys(o.userData).length > 0;

/**
 * Une las mallas sueltas (sin nombre ni userData ni hijos) de un modelo por código en una por material dentro de su
 * ancestro con nombre más cercano (el pivote con el que se mueven). Mismas caras, muchas menos llamadas de dibujo.
 * @param {THREE.Object3D} root
 * @param {(r: object) => void} [markShared]
 * @returns {{ before: number, after: number }}
 */
export function mergeLooseMeshes(root, markShared = () => {}) {
  root.updateMatrixWorld(true);
  /** @type {Map<THREE.Object3D, Map<string, THREE.Mesh[]>>} */
  const groups = new Map();
  let before = 0;
  root.traverse((o) => {
    const mesh = /** @type {any} */ (o);
    if (!mesh.isMesh) return;
    before++;
    if (mesh.isInstancedMesh || mesh.isSkinnedMesh || Array.isArray(mesh.material) || o.children.length || !o.visible || isAnchor(o)) return;
    let a = o.parent;
    while (a !== root && !isAnchor(a)) a = a.parent;
    if (!groups.has(a)) groups.set(a, new Map());
    const key = `${mesh.material.uuid}|${mesh.castShadow}|${mesh.renderOrder}`;
    const by = groups.get(a);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(mesh);
  });
  let after = before;
  for (const [anchor, by] of groups) {
    const inv = anchor.matrixWorld.clone().invert();
    for (const list of by.values()) {
      if (list.length < 2) continue;
      const keep = ['position', 'normal', 'uv', 'color'].filter((k) => list.every((m) => m.geometry.attributes[k]));
      const parts = list.map((m) => {
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
        return g.applyMatrix4(_m.multiplyMatrices(inv, m.matrixWorld));
      });
      const merged = mergeGeometries(parts, false);
      for (const p of parts) p.dispose();
      if (!merged) continue;
      markShared(merged);
      const out = new THREE.Mesh(merged, list[0].material);
      out.castShadow = list[0].castShadow;
      out.receiveShadow = list[0].receiveShadow;
      out.renderOrder = list[0].renderOrder;
      for (const m of list) m.removeFromParent();
      anchor.add(out);
      after -= list.length - 1;
    }
  }
  // Grupos que se quedaron vacíos (los que llevaban una sola pala, un asiento…)
  const empty = [];
  root.traverse((o) => {
    if (o !== root && !o.children.length && !(/** @type {any} */ (o).isMesh) && !isAnchor(o)) empty.push(o);
  });
  for (const o of empty) o.removeFromParent();
  return { before, after };
}
