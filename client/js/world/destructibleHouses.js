// client/js/world/destructibleHouses.js
// Fincas destructibles en el cliente (las de "Modelos 3D/Elementos 3D/Casas 3D", horneadas con tools/bake_casas_3d.mjs):
// - La malla de la casa se parte por la cuadrícula de fragmentos de su tipo (shared/map/destructibleHouses.js). Cada
//   casa es UNA malla con un grupo por material y, dentro de cada grupo, los triángulos ordenados por fragmento:
//   destruir un fragmento colapsa solo sus rangos de vértices.
// - Lo destruido sale volando como trozos de la propia malla (con su textura) más cascotes de revoque y teja, cae
//   con física sencilla, se acuesta en el piso y se QUEDA ahí: al asentarse se funde en la malla de escombros de
//   la casa para no sumar llamadas de dibujo.
// - Las puertas y las contraventanas son puertas normales del mapa (structures.js las dibuja con el DoorBatcher); los
//   vidrios de las ventanas se dibujan aquí, todos juntos, y cada uno se oculta por su lado al romperse.
// Mixin de VoxelWorld (usa `this` como el mundo).

import * as THREE from 'three';
import { createCocoraModel, markSharedCocoraResource } from './cocoraAssets.js';
import {
  HOUSE_GLASS_STYLE,
  dhCellCoords,
  dhTypeOf,
  fractureTriangles,
  markCellsDestroyed
} from '/shared/map/destructibleHouses.js';

const GRAVITY = 22;
/** Máximo de trozos con física a la vez (los más viejos se asientan de golpe). */
const MAX_ACTIVE = 160;
/** Tamaño de los sub-trozos en que se rompe un fragmento (m). */
const PIECE = 1.0;

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * Plantillas fracturadas por tipo de casa:
 * { materials, pos, nrm, uv, col|null, groups: [start, count, mat][], ranges: Map<cell, [start, count, mat][]> }
 */
const _templates = new Map();
let _rubbleGeo = null;
let _glassMat = null;
let _rubbleMats = null;

/** Recorta y fractura una sola vez la malla del modelo de un tipo de casa (coordenadas locales normalizadas). */
function fractureTemplate(type) {
  if (_templates.has(type.key)) return _templates.get(type.key);
  const model = createCocoraModel(`era_${type.key}`);
  if (!model) return null;
  model.updateMatrixWorld(true);
  /** @type {THREE.Material[]} */
  const materials = [];
  const matIndex = new Map();
  /** @type {Map<number, Map<number, number[][]>>} material -> celda -> vértices */
  const byMat = new Map();
  let hasColor = false;
  const normalMat = new THREE.Matrix3();
  const n = new THREE.Vector3();
  model.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const U = g.attributes.uv;
    const C = g.attributes.color;
    normalMat.getNormalMatrix(o.matrixWorld);
    // Material de cada triángulo (grupos de la geometría o el único material)
    const groups = g.groups.length ? g.groups : [{ start: 0, count: P.count, materialIndex: 0 }];
    for (const grp of groups) {
      const src = mats[grp.materialIndex ?? 0] || mats[0];
      if (!src) continue;
      // El cargador hace un material por malla: se juntan los iguales (un grupo = una llamada de dibujo)
      const sig = [
        src.name,
        src.map?.uuid,
        src.normalMap?.uuid,
        src.roughnessMap?.uuid,
        src.color?.getHexString(),
        src.transparent,
        src.opacity,
        src.vertexColors
      ].join('|');
      let mi = matIndex.get(sig);
      if (mi === undefined) {
        mi = materials.length;
        matIndex.set(sig, mi);
        // Por dentro de los huecos se ve el revés de los muros: material a doble cara
        const mat = src.clone();
        mat.side = THREE.DoubleSide;
        mat.shadowSide = THREE.FrontSide;
        // La plantilla vive entre mapas (_templates): al rearmar el mapa (world.clearGroup) no se libera, si no su
        // programa se soltaba y se volvía a compilar en el mapa siguiente
        markSharedCocoraResource(mat);
        materials.push(mat);
      }
      const useColor = Boolean(C && src.vertexColors);
      if (useColor) hasColor = true;
      const tris = [];
      for (let i = grp.start; i + 2 < grp.start + grp.count && i + 2 < P.count; i += 3) {
        const tri = [];
        for (let k = 0; k < 3; k++) {
          _v.fromBufferAttribute(P, i + k).applyMatrix4(o.matrixWorld);
          if (N) n.fromBufferAttribute(N, i + k).applyMatrix3(normalMat).normalize();
          else n.set(0, 1, 0);
          tri.push([
            _v.x, _v.y, _v.z, n.x, n.y, n.z,
            U ? U.getX(i + k) : 0, U ? U.getY(i + k) : 0,
            useColor ? C.getX(i + k) : 1, useColor ? C.getY(i + k) : 1, useColor ? C.getZ(i + k) : 1
          ]);
        }
        tris.push(tri);
      }
      let cells = byMat.get(mi);
      if (!cells) byMat.set(mi, (cells = new Map()));
      fractureTriangles(
        tris,
        (cell, a, b, c) => {
          let list = cells.get(cell);
          if (!list) cells.set(cell, (list = []));
          list.push(a, b, c);
        },
        type
      );
    }
    if (g !== o.geometry) g.dispose();
  });
  if (!materials.length) return null;
  let count = 0;
  for (const cells of byMat.values()) for (const l of cells.values()) count += l.length;
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const col = hasColor ? new Float32Array(count * 3) : null;
  const ranges = new Map();
  const groups = [];
  let at = 0;
  for (const mi of [...byMat.keys()].sort((a, b) => a - b)) {
    const groupStart = at;
    for (const [cell, list] of [...byMat.get(mi).entries()].sort((a, b) => a[0] - b[0])) {
      let r = ranges.get(cell);
      if (!r) ranges.set(cell, (r = []));
      r.push([at, list.length, mi]);
      for (const v of list) {
        pos[at * 3] = v[0];
        pos[at * 3 + 1] = v[1];
        pos[at * 3 + 2] = v[2];
        nrm[at * 3] = v[3];
        nrm[at * 3 + 1] = v[4];
        nrm[at * 3 + 2] = v[5];
        uv[at * 2] = v[6];
        uv[at * 2 + 1] = v[7];
        if (col) {
          col[at * 3] = v[8];
          col[at * 3 + 1] = v[9];
          col[at * 3 + 2] = v[10];
        }
        at++;
      }
    }
    groups.push([groupStart, at - groupStart, mi]);
  }
  const tpl = { materials, pos, nrm, uv, col, groups, ranges };
  _templates.set(type.key, tpl);
  return tpl;
}

/**
 * Dirección "delgada" de un trozo (la que queda vertical al acostarse) y su medio grosor en ella. Para trozos de
 * muro o techo es la normal media de sus caras (aunque el plano esté inclinado); si no es plano, el eje más corto
 * de su caja.
 */
function thinDirection(geometry) {
  const P = geometry.attributes.position;
  const sum = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let area = 0;
  const idx = geometry.index;
  const triCount = idx ? idx.count / 3 : P.count / 3;
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(P, i0);
    b.fromBufferAttribute(P, i1).sub(a);
    c.fromBufferAttribute(P, i2).sub(a);
    const n = b.cross(c);
    const len = n.length();
    area += len;
    if (sum.dot(n) < 0) n.negate();
    sum.add(n);
  }
  let dir;
  if (area > 0 && sum.length() > area * 0.6) {
    dir = sum.normalize();
  } else {
    geometry.computeBoundingBox();
    const s = geometry.boundingBox.getSize(new THREE.Vector3());
    dir = s.x <= s.y && s.x <= s.z ? new THREE.Vector3(1, 0, 0) : s.y <= s.z ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < P.count; i++) {
    const d = a.fromBufferAttribute(P, i).dot(dir);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  // El origen de la pieza es su centro: medio grosor medido desde ahí hacia abajo
  return { dir, half: Math.max(0.03, Math.max(hi, -lo)) };
}

function rubbleAssets() {
  if (_rubbleGeo) return;
  _rubbleGeo = new THREE.BoxGeometry(1, 1, 1);
  _rubbleMats = [
    new THREE.MeshStandardMaterial({ color: '#e9e4da', roughness: 0.95 }), // revoque de bahareque
    new THREE.MeshStandardMaterial({ color: '#b5532f', roughness: 0.85 }), // teja de barro
    new THREE.MeshStandardMaterial({ color: '#6b3f26', roughness: 0.9 }) // madera del zócalo
  ];
  // Del módulo, para todos los mapas: que world.clearGroup no los libere
  markSharedCocoraResource(_rubbleGeo);
  for (const m of _rubbleMats) markSharedCocoraResource(m);
}

/** Geometría con los triángulos [start, start+count) de la plantilla, centrada en su centroide. */
function sliceGeometry(tpl, tris) {
  const n = tris.length * 3;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const col = tpl.col ? new Float32Array(n * 3) : null;
  let k = 0;
  const c = new THREE.Vector3();
  for (const t of tris) {
    for (let j = 0; j < 3; j++) {
      const v = t + j;
      pos[k * 3] = tpl.pos[v * 3];
      pos[k * 3 + 1] = tpl.pos[v * 3 + 1];
      pos[k * 3 + 2] = tpl.pos[v * 3 + 2];
      c.x += pos[k * 3];
      c.y += pos[k * 3 + 1];
      c.z += pos[k * 3 + 2];
      nrm.set(tpl.nrm.subarray(v * 3, v * 3 + 3), k * 3);
      uv.set(tpl.uv.subarray(v * 2, v * 2 + 2), k * 2);
      if (col) col.set(tpl.col.subarray(v * 3, v * 3 + 3), k * 3);
      k++;
    }
  }
  c.divideScalar(n);
  for (let i = 0; i < n; i++) {
    pos[i * 3] -= c.x;
    pos[i * 3 + 1] -= c.y;
    pos[i * 3 + 2] -= c.z;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return { geometry: g, center: c };
}

export const destructibleHouseMethods = {
  /** Arma las casas destructibles del mapa (después de fundir los estáticos: tienen lógica propia). */
  buildDestructibleHouses(map) {
    this.dhHouses = [];
    this.dhPieces = [];
    if (!(map.destructibleHouses || []).length) return;
    rubbleAssets();
    const castShadow = this.qualityPreset?.id !== 'baja';
    this.dhGroup = new THREE.Group();
    this.dhGroup.name = 'destructibleHouses';
    this.structuresGroup.add(this.dhGroup);

    for (const h of map.destructibleHouses) {
      const tpl = fractureTemplate(dhTypeOf(h));
      if (!tpl) {
        this.dhHouses.push(null);
        continue;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(tpl.pos.slice(), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(tpl.nrm, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(tpl.uv, 2));
      if (tpl.col) geo.setAttribute('color', new THREE.BufferAttribute(tpl.col, 3));
      for (const [start, count, mi] of tpl.groups) geo.addGroup(start, count, mi);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, tpl.materials);
      mesh.position.set(h.x, h.y, h.z);
      mesh.rotation.y = h.rotY;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.userData.keepSeparate = true;
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      this.dhGroup.add(mesh);
      // Escombros asentados: trozos con textura de la casa (por material) y cascotes de color
      const rubble = { textured: [], blocks: [], texturedMeshes: [], blockMeshes: [], dirty: false };
      this.dhHouses.push({ data: h, tpl, mesh, rubble, hidden: new Set() });
    }
    this.buildHouseGlass(map);
  },

  /**
   * Vidrios de las ventanas de las casas: todos en un InstancedMesh (una llamada de dibujo). Cada uno se registra en
   * windowVisuals con un `glassMesh` cuyo `visible` oculta solo esa instancia (structures.js lo usa al romperse).
   */
  buildHouseGlass(map) {
    const list = (map.windows || []).filter((w) => w.style === HOUSE_GLASS_STYLE);
    if (!list.length) return;
    _glassMat ??= new THREE.MeshStandardMaterial({
      color: '#cfe6ee',
      roughness: 0.06,
      metalness: 0.1,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), _glassMat, list.length);
    inst.name = 'houseGlass';
    inst.renderOrder = 2;
    inst.userData.keepSeparate = true;
    const m = new THREE.Matrix4();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const matrices = list.map((w) =>
      m
        .compose(
          new THREE.Vector3(w.x, w.y + w.height * 0.5, w.z),
          new THREE.Quaternion(),
          w.axis === 'z' ? new THREE.Vector3(w.width, w.height, 0.02) : new THREE.Vector3(0.02, w.height, w.width)
        )
        .clone()
    );
    list.forEach((w, i) => {
      inst.setMatrixAt(i, w.broken ? zero : matrices[i]);
      const glassMesh = {
        get visible() {
          return !w.broken;
        },
        set visible(v) {
          inst.setMatrixAt(i, v ? matrices[i] : zero);
          inst.instanceMatrix.needsUpdate = true;
        }
      };
      this.windowVisuals.set(w.id, { data: w, glassMesh });
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    this.dhGroup.add(inst);
  },

  /**
   * Fragmentos de casa destruidos (evento del servidor o sincronización al unirse).
   * @param {{ house: number, cells: number[], fallen?: number[], x?: number, y?: number, z?: number }} payload
   * @param {boolean} animate false: los escombros aparecen ya en el piso
   */
  applyHouseChunks(payload, animate = true) {
    const entry = this.dhHouses?.[payload.house];
    if (!entry) return;
    const h = entry.data;
    const tpl = entry.tpl;
    const blast = new THREE.Vector3(payload.x ?? h.x, payload.y ?? h.y + 1, payload.z ?? h.z);
    const pos = entry.mesh.geometry.attributes.position;
    const fallen = new Set(payload.fallen || []);
    const all = [...payload.cells, ...(payload.fallen || [])];
    markCellsDestroyed(h, all);
    let changed = false;
    entry.mesh.updateMatrixWorld(true);
    for (const c of all) {
      if (entry.hidden.has(c)) continue;
      entry.hidden.add(c);
      for (const [start, count] of tpl.ranges.get(c) || []) pos.array.fill(0, start * 3, (start + count) * 3);
      changed = true;
      this.spawnCellDebris(entry, c, blast, fallen.has(c), animate);
    }
    if (changed) {
      pos.needsUpdate = true;
      if (animate) this.spawnDoorBreakFX?.(blast.x, blast.y + 0.6, blast.z);
    }
  },

  syncHouseDamage(list = []) {
    for (const [house, cells] of list) this.applyHouseChunks({ house, cells }, false);
  },

  /** Trozos de la malla de un fragmento (sub-rejilla de ~1 m, por material) + cascotes, lanzados lejos del golpe. */
  spawnCellDebris(entry, cell, blast, fell, animate) {
    const tpl = entry.tpl;
    const world = entry.mesh.matrixWorld;
    for (const [start, count, mi] of tpl.ranges.get(cell) || []) {
      const buckets = new Map();
      for (let t = start; t < start + count; t += 3) {
        const cx = (tpl.pos[t * 3] + tpl.pos[t * 3 + 3] + tpl.pos[t * 3 + 6]) / 3;
        const cy = (tpl.pos[t * 3 + 1] + tpl.pos[t * 3 + 4] + tpl.pos[t * 3 + 7]) / 3;
        const cz = (tpl.pos[t * 3 + 2] + tpl.pos[t * 3 + 5] + tpl.pos[t * 3 + 8]) / 3;
        const key = `${Math.floor(cx / PIECE)}:${Math.floor(cy / PIECE)}:${Math.floor(cz / PIECE)}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = []));
        b.push(t);
      }
      for (const tris of buckets.values()) {
        const { geometry, center } = sliceGeometry(tpl, tris);
        // La pieza vive en coordenadas de mundo: girar la geometría con la casa
        geometry.rotateY(entry.data.rotY);
        const wc = center.clone().applyMatrix4(world);
        this.spawnDebrisPiece(geometry, tpl.materials[mi], wc, this.debrisVelocity(wc, blast, fell), animate, entry, true);
      }
    }
    // Cascotes: revoque, teja (fila de arriba) y madera
    const g = dhTypeOf(entry.data).grid;
    const [ix, iy, iz] = dhCellCoords(cell, g);
    const cellCenter = new THREE.Vector3(g.x0 + (ix + 0.5) * g.sx, g.y0 + (iy + 0.5) * g.sy, g.z0 + (iz + 0.5) * g.sz).applyMatrix4(world);
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const mat = iy >= g.ny - 1 && Math.random() < 0.6 ? _rubbleMats[1] : Math.random() < 0.8 ? _rubbleMats[0] : _rubbleMats[2];
      const geo = _rubbleGeo.clone();
      geo.scale(0.18 + Math.random() * 0.35, 0.12 + Math.random() * 0.22, 0.18 + Math.random() * 0.35);
      geo.computeBoundingBox();
      const p = cellCenter.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 1.4));
      this.spawnDebrisPiece(geo, mat, p, this.debrisVelocity(p, blast, fell), animate, entry, false);
    }
  },

  debrisVelocity(p, blast, fell) {
    if (fell) return new THREE.Vector3((Math.random() - 0.5) * 1.6, -0.5 - Math.random(), (Math.random() - 0.5) * 1.6);
    const dir = _v.copy(p).sub(blast);
    const d = dir.length() || 1;
    dir.divideScalar(d);
    const speed = (4 + Math.random() * 5) * Math.max(0.35, 1 - d / 8);
    return new THREE.Vector3(dir.x * speed, Math.max(1.2, dir.y * speed + 2 + Math.random() * 3), dir.z * speed);
  },

  /**
   * Un trozo con física: cae, rebota, se acuesta (su lado más delgado hacia arriba) y se queda en el piso.
   * @param {THREE.BufferGeometry} geometry centrada en el origen
   * @param {THREE.Vector3} worldPos centro del trozo en el mundo
   * @param {any} houseEntry casa dueña (para fundir los escombros asentados) o null (puerta/ventana)
   * @param {boolean} textured usa el material de la casa (se funde en sus escombros con textura)
   */
  spawnDebrisPiece(geometry, material, worldPos, velocity, animate, houseEntry, textured) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = this.qualityPreset?.id !== 'baja';
    mesh.receiveShadow = true;
    mesh.position.copy(worldPos);
    this.dhGroup.add(mesh);
    const { dir: thinDir, half } = thinDirection(geometry);
    const piece = {
      mesh,
      vel: velocity,
      spin: new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 8),
      half,
      thinDir,
      bounces: 0,
      settle: 0,
      target: null,
      floorY: null,
      houseEntry,
      textured
    };
    if (!animate) {
      // Sincronización: directo al piso, cerca de donde estaba
      mesh.position.x += (Math.random() - 0.5) * 1.2;
      mesh.position.z += (Math.random() - 0.5) * 1.2;
      this.restDebrisPiece(piece, true);
      return;
    }
    this.dhPieces.push(piece);
    if (this.dhPieces.length > MAX_ACTIVE) this.restDebrisPiece(this.dhPieces.shift(), true);
  },

  floorBelow(x, y, z) {
    const map = this.mapData;
    if (map?.getFloorBelowY) return map.getFloorBelowY(x, y, z);
    return map?.getTerrainHeightAt ? map.getTerrainHeightAt(x, z) : 0;
  },

  /** Orientación acostada: el eje delgado del trozo apunta hacia arriba, con un giro al azar. */
  flatQuaternion(piece) {
    const from = piece.thinDir.clone().applyQuaternion(piece.mesh.quaternion);
    const flip = from.y < 0 ? -1 : 1;
    const q = new THREE.Quaternion().setFromUnitVectors(from.multiplyScalar(flip), _up);
    return q.multiply(piece.mesh.quaternion);
  },

  restDebrisPiece(piece, snap) {
    const m = piece.mesh;
    if (snap) {
      m.quaternion.copy(this.flatQuaternion(piece));
      const f = this.floorBelow(m.position.x, m.position.y + 0.5, m.position.z);
      m.position.y = f + piece.half;
    }
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    m.updateMatrixWorld(true);
    // Los escombros de la casa se funden en una malla por material (menos llamadas de dibujo)
    if (piece.houseEntry) {
      const r = piece.houseEntry.rubble;
      (piece.textured ? r.textured : r.blocks).push(m);
      r.dirty = true;
      this.dhRubbleDirty = true;
    }
  },

  /** Física de escombros por fotograma. */
  updateDestructibleHouses(dt) {
    const pieces = this.dhPieces;
    if (pieces?.length) {
      const step = Math.min(dt, 1 / 30);
      for (let i = pieces.length - 1; i >= 0; i--) {
        const p = pieces[i];
        const m = p.mesh;
        if (p.target) {
          // Acostándose sobre el piso
          p.settle += step * 5;
          m.quaternion.slerp(p.target, Math.min(1, p.settle));
          m.position.y += (p.floorY + p.half - m.position.y) * Math.min(1, step * 12);
          m.position.x += p.vel.x * step;
          m.position.z += p.vel.z * step;
          p.vel.multiplyScalar(Math.max(0, 1 - step * 8));
          if (p.settle >= 1) {
            m.quaternion.copy(p.target);
            m.position.y = p.floorY + p.half;
            pieces.splice(i, 1);
            this.restDebrisPiece(p, false);
          }
          continue;
        }
        p.vel.y -= GRAVITY * step;
        m.position.addScaledVector(p.vel, step);
        _q.setFromEuler(new THREE.Euler(p.spin.x * step, p.spin.y * step, p.spin.z * step));
        m.quaternion.multiply(_q);
        const floor = this.floorBelow(m.position.x, m.position.y + 0.4, m.position.z);
        if (m.position.y - p.half <= floor && p.vel.y < 0) {
          m.position.y = floor + p.half;
          p.bounces++;
          if (p.bounces >= 2 || Math.abs(p.vel.y) < 3) {
            p.floorY = floor;
            p.target = this.flatQuaternion(p);
            p.vel.y = 0;
          } else {
            p.vel.y *= -0.28;
            p.vel.x *= 0.55;
            p.vel.z *= 0.55;
            p.spin.multiplyScalar(0.4);
          }
        }
        if (m.position.y < floor - 3) {
          // Atravesó algo: al piso de una vez
          pieces.splice(i, 1);
          this.restDebrisPiece(p, true);
        }
      }
    }
    if (this.dhRubbleDirty) {
      this.dhRubbleTimer = (this.dhRubbleTimer || 0) + dt;
      if (this.dhRubbleTimer > 0.4) {
        this.dhRubbleTimer = 0;
        this.dhRubbleDirty = false;
        for (const e of this.dhHouses) if (e?.rubble.dirty) this.rebuildRubble(e);
      }
    }
  },

  /** Funde los escombros asentados de una casa: uno con la textura de la casa y uno por material de cascote. */
  rebuildRubble(entry) {
    const r = entry.rubble;
    r.dirty = false;
    const merge = (meshes, material, old) => {
      if (old) {
        old.removeFromParent();
        old.geometry.dispose();
      }
      if (!meshes.length) return null;
      let count = 0;
      for (const m of meshes) count += m.geometry.attributes.position.count;
      const names = Object.keys(meshes[0].geometry.attributes).filter((n) => meshes.every((m) => m.geometry.attributes[n]));
      const g = new THREE.BufferGeometry();
      const nm = new THREE.Matrix3();
      for (const name of names) {
        const size = meshes[0].geometry.attributes[name].itemSize;
        const arr = new Float32Array(count * size);
        let at = 0;
        for (const m of meshes) {
          const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
          const a = src.attributes[name];
          if (name === 'position') {
            for (let i = 0; i < a.count; i++) {
              _v.fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld);
              arr[at++] = _v.x;
              arr[at++] = _v.y;
              arr[at++] = _v.z;
            }
          } else if (name === 'normal') {
            nm.getNormalMatrix(m.matrixWorld);
            for (let i = 0; i < a.count; i++) {
              _v.fromBufferAttribute(a, i).applyMatrix3(nm).normalize();
              arr[at++] = _v.x;
              arr[at++] = _v.y;
              arr[at++] = _v.z;
            }
          } else {
            for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) arr[at++] = a.getComponent(i, c);
          }
          if (src !== m.geometry) src.dispose();
        }
        g.setAttribute(name, new THREE.BufferAttribute(arr, size));
      }
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const merged = new THREE.Mesh(g, material);
      merged.castShadow = this.qualityPreset?.id !== 'baja';
      merged.receiveShadow = true;
      merged.matrixAutoUpdate = false;
      this.dhGroup.add(merged);
      return merged;
    };
    // Las piezas sueltas ya fundidas salen de la escena (su geometría queda en la malla de escombros)
    const retire = (list) => {
      for (const m of list) {
        if (m.parent) {
          m.removeFromParent();
        }
      }
    };
    const mats = entry.tpl.materials;
    for (let i = 0; i < mats.length; i++) {
      const list = r.textured.filter((m) => m.material === mats[i]);
      if (!list.length && !r.texturedMeshes[i]) continue;
      r.texturedMeshes[i] = merge(list, mats[i], r.texturedMeshes[i]);
      retire(list);
    }
    for (let i = 0; i < _rubbleMats.length; i++) {
      const list = r.blocks.filter((m) => m.material === _rubbleMats[i]);
      r.blockMeshes[i] = merge(list, _rubbleMats[i], r.blockMeshes[i]);
      retire(list);
    }
  }
};
