// client/js/world/modelMerge.js
// Fundido de modelos GLB por material: una malla (una llamada de dibujo) por material en lugar de una por pieza. Para
// el contenido del evento de Navidad que llegó sin agrupar (árbol de 235 mallas, puentes de 118-158, drones de más de
// 100, regalos de 5-6): ver eventModels.js. Módulo hoja (solo THREE): se prueba en Node.
//
// - Los atributos se pasan a Float32 en el espacio del grupo raíz (los GLB vienen cuantizados: KHR_mesh_quantization,
//   y la escala de cada nodo deshace la cuantización), con normales y tangentes giradas por la matriz normal.
// - Se conserva el índice (memoria: el árbol tiene ~140 mil triángulos) y se invierte el orden de los triángulos de las
//   piezas espejadas (determinante negativo), para que sigan mirando hacia fuera.
// - Las piezas que se mueven o tienen lógica propia (keep) quedan aparte; dentro de ellas se puede fundir por separado.
// - mergeSceneToWorldGeometry: todo el modelo en una sola geometría de mundo (muebles, puertas y ventanas).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _rel = new THREE.Matrix4();
const _nrm = new THREE.Matrix3();
const _v = new THREE.Vector3();

/**
 * Firma de un material para reconocer copias idénticas dentro de un modelo (el puente v1 trae 118 materiales, uno por
 * pieza, casi todos iguales). Solo propiedades que cambian el dibujo.
 * @param {THREE.Material} m
 * @param {{ ignoreColor?: boolean }} [opts] ignoreColor: sin el color base (para pasarlo a los vértices)
 */
export function materialSignature(m, { ignoreColor = false } = {}) {
  const a = /** @type {any} */ (m);
  const tex = (t) => (t ? t.uuid : '-');
  const col = (c) => (c ? c.getHexString() : '-');
  return [
    m.type, ignoreColor ? '*' : col(a.color), col(a.emissive), a.emissiveIntensity ?? '-', a.roughness ?? '-', a.metalness ?? '-',
    tex(a.map), tex(a.normalMap), tex(a.roughnessMap), tex(a.metalnessMap), tex(a.emissiveMap), tex(a.aoMap), tex(a.alphaMap),
    tex(a.gradientMap), a.normalScale ? `${a.normalScale.x},${a.normalScale.y}` : '-',
    m.side, m.transparent, m.opacity, m.alphaTest, m.vertexColors, m.depthWrite, m.depthTest, m.blending,
    a.flatShading ?? '-', a.wireframe ?? '-', a.fog ?? '-', m.polygonOffset
  ].join('|');
}

/**
 * Une en cada malla las copias idénticas de un mismo material (por materialSignature).
 * @param {THREE.Object3D} root
 * @param {{ keepMaterial?: (m: THREE.Material) => boolean }} [opts] materiales que no se unen (p. ej. las luces del
 *   árbol, que titilan por material)
 * @returns {number} materiales distintos que quedan
 */
export function dedupeMaterials(root, { keepMaterial = () => false } = {}) {
  const bySig = new Map();
  const seen = new Set();
  root.traverse((o) => {
    const mesh = /** @type {THREE.Mesh} */ (o);
    if (!mesh.isMesh || Array.isArray(mesh.material) || !mesh.material) return;
    const m = mesh.material;
    if (keepMaterial(m)) {
      seen.add(m);
      return;
    }
    const sig = materialSignature(m);
    const canon = bySig.get(sig);
    if (canon) mesh.material = canon;
    else bySig.set(sig, m);
    seen.add(mesh.material);
  });
  return seen.size;
}

/** Clave de los atributos de una geometría (nombre y tamaño), para fundir solo las que coinciden. */
function attributeKey(g) {
  return Object.keys(g.attributes).sort().map((n) => `${n}:${g.attributes[n].itemSize}`).join(',');
}

/**
 * Funde geometrías de varias mallas en una, en el espacio de `toLocal` (inversa de la matriz de mundo del destino).
 * Todas deben tener los mismos atributos (salvo `color` con bakeColor).
 * @param {THREE.Mesh[]} meshes con la matrixWorld al día
 * @param {THREE.Matrix4} toLocal
 * @param {{ bakeColor?: boolean }} [opts] bakeColor: el color de cada material va a un atributo `color` (rgb, lineal),
 *   para dibujar piezas de distinto color con un solo material vertexColors
 * @returns {THREE.BufferGeometry}
 */
export function mergeMeshGeometries(meshes, toLocal, { bakeColor = false } = {}) {
  const g0 = meshes[0].geometry;
  const names = Object.keys(g0.attributes).filter((n) => !(bakeColor && n === 'color'));
  let vCount = 0;
  let iCount = 0;
  for (const m of meshes) {
    const g = m.geometry;
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  const arrays = {};
  for (const n of names) arrays[n] = new Float32Array(vCount * g0.attributes[n].itemSize);
  const colors = bakeColor ? new Float32Array(vCount * 3) : null;
  const index = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let vo = 0;
  let io = 0;
  for (const m of meshes) {
    const g = m.geometry;
    _rel.multiplyMatrices(toLocal, m.matrixWorld);
    _nrm.getNormalMatrix(_rel);
    const flip = _rel.determinant() < 0;
    const n = g.attributes.position.count;
    for (const name of names) {
      const src = g.attributes[name];
      const dst = arrays[name];
      const size = src.itemSize;
      for (let i = 0; i < n; i++) {
        const o = (vo + i) * size;
        if (name === 'position') {
          _v.fromBufferAttribute(src, i).applyMatrix4(_rel);
          dst[o] = _v.x; dst[o + 1] = _v.y; dst[o + 2] = _v.z;
        } else if (name === 'normal' || name === 'tangent') {
          _v.set(src.getX(i), src.getY(i), src.getZ(i)).applyMatrix3(_nrm).normalize();
          dst[o] = _v.x; dst[o + 1] = _v.y; dst[o + 2] = _v.z;
          if (size === 4) dst[o + 3] = src.getW(i) * (flip ? -1 : 1);
        } else {
          dst[o] = src.getX(i);
          if (size > 1) dst[o + 1] = src.getY(i);
          if (size > 2) dst[o + 2] = src.getZ(i);
          if (size > 3) dst[o + 3] = src.getW(i);
        }
      }
    }
    if (colors) {
      const mat = /** @type {any} */ (m.material);
      const c = mat.color || new THREE.Color(1, 1, 1);
      const vc = mat.vertexColors ? g.attributes.color : null;
      for (let i = 0; i < n; i++) {
        const o = (vo + i) * 3;
        colors[o] = c.r * (vc ? vc.getX(i) : 1);
        colors[o + 1] = c.g * (vc ? vc.getY(i) : 1);
        colors[o + 2] = c.b * (vc ? vc.getZ(i) : 1);
      }
    }
    const idx = g.index;
    const count = idx ? idx.count : n;
    for (let t = 0; t < count; t += 3) {
      const a = idx ? idx.getX(t) : t;
      const b = idx ? idx.getX(t + 1) : t + 1;
      const c = idx ? idx.getX(t + 2) : t + 2;
      index[io++] = vo + a;
      index[io++] = vo + (flip ? c : b);
      index[io++] = vo + (flip ? b : c);
    }
    vo += n;
  }
  for (const n of names) out.setAttribute(n, new THREE.BufferAttribute(arrays[n], g0.attributes[n].itemSize));
  if (colors) out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Funde por material las mallas de `root` (en su espacio), salvo los subárboles `keep`, que quedan como están.
 * Las mallas nuevas cuelgan directamente de `root`; los grupos que quedan vacíos se quitan.
 * @param {THREE.Object3D} root
 * @param {{ keep?: (o: THREE.Object3D) => boolean, minMeshes?: number, colorToVertex?: boolean,
 *           keepMaterial?: (m: THREE.Material) => boolean }} [opts]
 *   minMeshes: fundir solo los materiales con al menos tantas piezas (1 = también las sueltas, para aplanar la
 *   jerarquía). colorToVertex: los materiales que solo se distinguen por el color base (el puente v1 trae 117 tonos de
 *   madera, uno por pieza) se funden en uno con el color en los vértices (mapa × color de vértice = mapa × color: se ve
 *   igual); keepMaterial: materiales que no entran en eso (las luces del árbol titilan por material).
 * @returns {{ before: number, after: number }} mallas antes y después (sin contar las de `keep`)
 */
export function mergeByMaterial(root, { keep = () => false, minMeshes = 2, colorToVertex = false, keepMaterial = () => false } = {}) {
  root.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  let before = 0;
  const visit = (o) => {
    if (o !== root && keep(o)) return;
    const mesh = /** @type {THREE.Mesh} */ (o);
    if (mesh.isMesh && !(/** @type {any} */ (mesh).isSkinnedMesh) && !(/** @type {any} */ (mesh).isInstancedMesh) &&
        !Array.isArray(mesh.material) && mesh.material && !mesh.geometry.morphAttributes.position) {
      before++;
      const byColor = colorToVertex && !keepMaterial(mesh.material) && /** @type {any} */ (mesh.material).color;
      const matKey = byColor ? `c:${materialSignature(mesh.material, { ignoreColor: true })}` : mesh.material.uuid;
      const key = `${matKey}|${attributeKey(mesh.geometry)}|${mesh.castShadow}|${mesh.receiveShadow}|${mesh.renderOrder}|${mesh.visible}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(mesh);
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  let after = 0;
  for (const meshes of buckets.values()) {
    if (meshes.length < minMeshes) {
      after += meshes.length;
      continue;
    }
    const m0 = meshes[0];
    const colors = new Set(meshes.map((m) => /** @type {any} */ (m.material).color?.getHex()));
    const bake = colorToVertex && !keepMaterial(m0.material) && colors.size > 1;
    let material = m0.material;
    if (bake) {
      // Uno compartido por todas las piezas de este grupo: blanco y con el color de cada una en sus vértices
      material = m0.material.clone();
      /** @type {any} */ (material).color.set(0xffffff);
      material.vertexColors = true;
      material.name = `${m0.material.name || 'material'}_colores`;
    }
    const merged = new THREE.Mesh(mergeMeshGeometries(meshes, toLocal, { bakeColor: bake }), material);
    merged.name = `fundido_${m0.material.name || 'material'}`;
    merged.castShadow = m0.castShadow;
    merged.receiveShadow = m0.receiveShadow;
    merged.renderOrder = m0.renderOrder;
    merged.visible = m0.visible;
    for (const m of meshes) m.removeFromParent();
    root.add(merged);
    after++;
  }
  removeEmptyGroups(root, keep);
  return { before, after };
}

/** Quita los grupos sin ninguna malla debajo (salvo los `keep`, que pueden ser pivotes o puntos de anclaje). */
export function removeEmptyGroups(root, keep = () => false) {
  for (let i = root.children.length - 1; i >= 0; i--) {
    const ch = root.children[i];
    if (keep(ch) || /** @type {any} */ (ch).isMesh) continue;
    removeEmptyGroups(ch, keep);
    let hasContent = false;
    ch.traverse((o) => {
      if (o !== ch && (/** @type {any} */ (o).isMesh || keep(o))) hasContent = true;
    });
    if (!hasContent) ch.removeFromParent();
  }
}

/** Mallas (sin contar grupos) de un objeto. */
export function countMeshes(root) {
  let n = 0;
  root.traverse((o) => {
    if (/** @type {any} */ (o).isMesh) n++;
  });
  return n;
}

/** Copia un atributo (cuantizado o no) a Float32: los GLB vienen con KHR_mesh_quantization. */
function toFloatAttribute(attr) {
  const out = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) {
    for (let c = 0; c < attr.itemSize; c++) out[i * attr.itemSize + c] = attr.getComponent(i, c);
  }
  return new THREE.BufferAttribute(out, attr.itemSize);
}

/**
 * Todas las mallas de un modelo en una sola geometría en coordenadas de mundo (posición, normal y UV en Float32; sin UV
 * se rellena con ceros, sin normales se calculan). Para los cargadores que luego la centran y escalan a su manera
 * (elementosAssets.js, openingsAssets.js).
 * @param {THREE.Object3D} root
 * @param {(mesh: THREE.Mesh) => void} [onMesh] por cada malla fundida (p. ej. tomar su textura)
 * @returns {THREE.BufferGeometry | null}
 */
export function mergeSceneToWorldGeometry(root, onMesh) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const src = o.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', toFloatAttribute(src.attributes.position));
    if (src.attributes.normal) g.setAttribute('normal', toFloatAttribute(src.attributes.normal));
    g.setAttribute(
      'uv',
      src.attributes.uv
        ? toFloatAttribute(src.attributes.uv)
        : new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2)
    );
    if (src.index) g.setIndex(Array.from(src.index.array));
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    parts.push(g);
    onMesh?.(o);
  });
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const allIndexed = parts.every((p) => Boolean(p.index));
  return mergeGeometries(allIndexed ? parts : parts.map((p) => (p.index ? p.toNonIndexed() : p)));
}
