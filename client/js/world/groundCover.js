// client/js/world/groundCover.js
// Cobertura vegetal densa del suelo: matas de pasto y flores silvestres alrededor del jugador.
//
// Cubre las superficies de pasto (valle, montaña, terrazas de café) para que no se vea tierra
// desnuda, sin tocar río, orillas, caminos, adoquines, roca ni el interior de construcciones.
// Para que el costo no crezca con el tamaño del mapa:
// - Se genera por bloques de 24 m bajo demanda (máx. 2 bloques por fotograma) y solo cerca del suelo.
// - Solo se dibujan los bloques a menos de ~70 m; más lejos las matas medirían pocos píxeles.
// - Cada bloque es un InstancedMesh (una llamada de dibujo) con el mismo viento en GPU que el
//   resto de la vegetación. No proyecta sombras (sí las recibe).
// - Es puramente visual y determinista por semilla: todos los clientes ven lo mismo.

import { assetUrl } from '../core/assetUrl.js';
import * as THREE from 'three';
import { SURFACE, WATER_LEVEL, WORLD_HALF, createRNG } from '/shared/mapData.js';

const TILE_SIZE = 24;
const VISIBLE_RADIUS = 72; // con todo el detalle; el detalle dinámico lo acorta (setVisibleRadius)
const MIN_RADIUS = 10;
/** Los bloques a más de esto del borde visible se liberan (m): da para ir y volver sin rehacerlos. */
const KEEP_MARGIN = 72;
/**
 * Tiempo por fotograma para armar bloques (ms), en el suelo y bajando en paracaídas (ahí se arma todo lo de alrededor antes de
 * tocar tierra). Uno entero son ~900 consultas al terreno: de dos en dos eran 3-10 ms de golpe al andar.
 */
const BUILD_BUDGET_MS = 2;
const BUILD_BUDGET_AIR_MS = 4;
const MAX_GROUND_CLEARANCE = 45; // por encima de esto (cayendo del avión) no hace falta generar
const GRASS_SPACING = 0.85; // separación media entre matas (con variación)
const BOUNDS_PADDING = 1.5;
const GRASS_SURFACES = new Set([SURFACE.GRASS_VALLEY, SURFACE.GRASS_MOUNTAIN, SURFACE.COFFEE_TERRACE]);

const FLOWER_COLORS = ['#f8fafc', '#facc15', '#ef4444', '#a855f7', '#fb923c', '#f472b6', '#7dd3fc', '#fde047']
  .map((c) => new THREE.Color(c));

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

// Texturas de la cobertura (tools/build_foliage_textures.py). Se precargan antes de armar el mundo; si fallan, el
// pasto y las flores siguen con su forma low-poly de colores por vértice.
const FOLIAGE_TEX = { grass: assetUrl('/assets/textures/foliage/grass_clump.png'), flower: assetUrl('/assets/textures/foliage/wildflower.png') };
const _cardTextures = { grass: null, flower: null };

/** Precarga las texturas de pasto y flores (una vez). */
export async function preloadGroundCoverTextures() {
  const loader = new THREE.TextureLoader();
  await Promise.all(
    Object.entries(FOLIAGE_TEX).map(async ([k, url]) => {
      if (_cardTextures[k]) return;
      try {
        const tex = await loader.loadAsync(url);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        _cardTextures[k] = tex;
      } catch (err) {
        console.warn(`[pasto] textura ${url} no disponible:`, err?.message || err);
      }
    })
  );
}

/** Texturas cargadas: { grass, flower } (null las que fallaron). */
export function getGroundCoverTextures() {
  return _cardTextures;
}

/**
 * Geometría de follaje con color por vértice y normales hacia arriba: se ilumina parejo por ambas caras, como una
 * alfombra (pasto y flores).
 * @param {number[]} positions
 * @param {number[]} colors
 */
function upLitGeometry(positions, colors) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Tarjetas cruzadas (planos verticales que se cortan en el centro) con la textura: n planos de ancho w y alto h.
 * Normales hacia arriba: se iluminan parejo por ambas caras, como el suelo.
 */
function createCrossedCardsGeometry(n, w, h) {
  const pos = [];
  const uv = [];
  const idx = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI;
    const dx = (Math.cos(a) * w) / 2;
    const dz = (Math.sin(a) * w) / 2;
    const o = pos.length / 3;
    pos.push(-dx, 0, -dz, dx, 0, dz, dx, h, dz, -dx, h, -dz);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

// Sin textura: mata de pasto low-poly, 7 hojas triangulares abiertas, base oscura y punta clara
function createGrassClumpGeometry() {
  const positions = [];
  const colors = [];
  const base = new THREE.Color('#2f8a3a');
  const tip = new THREE.Color('#9ddf62');
  const blades = 7;
  for (let i = 0; i < blades; i++) {
    const ang = (i / blades) * Math.PI * 2 + (i % 2) * 0.35;
    const r = 0.05 + (i % 3) * 0.06;
    const h = 0.42 + ((i * 37) % 10) * 0.025;
    const lean = 0.16 + (i % 2) * 0.08;
    const cx = Math.cos(ang) * r;
    const cz = Math.sin(ang) * r;
    const px = -Math.sin(ang) * 0.05; // ancho de la hoja (perpendicular a su dirección)
    const pz = Math.cos(ang) * 0.05;
    positions.push(
      cx - px, 0, cz - pz,
      cx + px, 0, cz + pz,
      cx + Math.cos(ang) * lean, h, cz + Math.sin(ang) * lean
    );
    colors.push(base.r, base.g, base.b, base.r, base.g, base.b, tip.r, tip.g, tip.b);
  }
  return upLitGeometry(positions, colors);
}

// Sin textura: flor silvestre, tallo fino y corola de 5 pétalos; el color de la corola va por instancia
function createFlowerGeometry() {
  const positions = [];
  const colors = [];
  const stem = new THREE.Color('#3f7d2c');
  const white = new THREE.Color('#ffffff');
  // El color por instancia multiplica estos tonos: centro casi blanco para que el pétalo luzca vivo
  const center = new THREE.Color('#fff4d0');
  const headY = 0.66;
  positions.push(-0.012, 0, 0, 0.012, 0, 0, 0, headY, 0);
  colors.push(stem.r, stem.g, stem.b, stem.r, stem.g, stem.b, stem.r, stem.g, stem.b);
  const petals = 5;
  for (let i = 0; i < petals; i++) {
    const a0 = (i / petals) * Math.PI * 2;
    const a1 = a0 + (Math.PI * 2) / petals * 0.55;
    const am = (a0 + a1) / 2;
    // Pétalos en forma de copa (puntas levantadas) para que se vean también de lado
    positions.push(
      0, headY, 0,
      Math.cos(a0) * 0.09, headY + 0.05, Math.sin(a0) * 0.09,
      Math.cos(am) * 0.17, headY + 0.11, Math.sin(am) * 0.17,
      0, headY, 0,
      Math.cos(am) * 0.17, headY + 0.11, Math.sin(am) * 0.17,
      Math.cos(a1) * 0.09, headY + 0.05, Math.sin(a1) * 0.09
    );
    for (let k = 0; k < 6; k++) {
      const c = k === 0 || k === 3 ? center : white;
      colors.push(c.r, c.g, c.b);
    }
  }
  return upLitGeometry(positions, colors);
}

/** Tarjetas cruzadas por mata de pasto (3; en los teléfonos 2): se fija al arrancar, antes de crear el mundo. */
let _grassCards = 3;
export function setGrassCards(n) {
  _grassCards = Math.max(1, Math.min(3, n || 3));
}

/**
 * Orden en que se guardan las matas de un bloque: cualquier principio de la lista queda repartido por todo el bloque, así la
 * densidad se cambia en caliente con solo dibujar menos (InstancedMesh.count).
 * @param {number} n
 * @returns {(i: number) => number} sitio → mata
 */
export function spreadOrder(n) {
  let step = Math.max(1, Math.round(n * 0.618034));
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  while (gcd(step, n) !== 1) step++;
  return (i) => (i * step) % n;
}

export class GroundCover {
  // grassMaterial / flowerMaterial: materiales de follaje con viento (DoubleSide, vertexColors)
  // textured: { grass, flower } true si su material lleva textura (tarjetas cruzadas) en vez de colores por vértice
  constructor(scene, grassMaterial, flowerMaterial, textured = { grass: false, flower: false }) {
    this.group = new THREE.Group();
    this.group.name = 'groundCover';
    this.group.matrixAutoUpdate = false; // en el origen; los bloques de pasto también (finishMesh)
    scene.add(this.group);
    // Pasto: tres tarjetas cruzadas; flor: dos (con la textura, tallo y hojas van dibujados en ella)
    this.grassGeo = textured.grass ? createCrossedCardsGeometry(_grassCards, 0.78, 0.62) : createGrassClumpGeometry();
    this.flowerGeo = textured.flower ? createCrossedCardsGeometry(2, 0.52, 0.66) : createFlowerGeometry();
    this.grassMat = grassMaterial;
    this.flowerMat = flowerMaterial;
    this.tiles = new Map();
    this.map = null;
    this.seed = 0;
    /** Bloque a medio armar: { key, steps } */
    this.building = null;
    /** Parte de las matas y flores que se dibuja (setDensity). */
    this.density = 1;

    // Prototipos ocultos: hacen que renderer.compile() prepare los shaders (instancing + color por
    // instancia) antes de que aparezca el primer bloque, sin tirón al aterrizar.
    this.protoGrass = new THREE.InstancedMesh(this.grassGeo, this.grassMat, 1);
    this.protoFlower = new THREE.InstancedMesh(this.flowerGeo, this.flowerMat, 1);
    this.protoFlower.setColorAt(0, FLOWER_COLORS[0]);
    for (const proto of [this.protoGrass, this.protoFlower]) {
      proto.visible = false;
      proto.receiveShadow = true;
      this.group.add(proto);
    }
  }

  /**
   * Bordes de las tarjetas suavizados por cobertura (alpha to coverage) en vez de recortados en seco: necesita MSAA. Cambia el
   * programa del shader: solo al arrancar.
   */
  setCoverage(on) {
    for (const m of [this.grassMat, this.flowerMat]) if (m.alphaTest > 0) m.alphaToCoverage = on;
  }

  reset(map, seed) {
    for (const tile of this.tiles.values()) this.disposeTile(tile);
    this.tiles.clear();
    this.building = null;
    this.map = map;
    this.seed = seed;
  }

  disposeTile(tile) {
    for (const mesh of [tile.grass, tile.flowers]) {
      if (!mesh) continue;
      this.group.remove(mesh);
      mesh.dispose();
    }
  }

  canGrowAt(x, z) {
    const map = this.map;
    if (Math.abs(x) > WORLD_HALF - 3 || Math.abs(z) > WORLD_HALF - 3) return -Infinity;
    if (!GRASS_SURFACES.has(map.getSurfaceAt(x, z))) return -Infinity;
    if (map.getSlopeAt(x, z) > 0.75) return -Infinity;
    const h = map.getTerrainHeightAt(x, z);
    if (h <= WATER_LEVEL + 0.4) return -Infinity;
    // Algo sólido encima del terreno (piso de una casa, muro, roca, puente): no crece pasto
    if (map.getFloorBelowY(x, h + 2.5, z) > h + 0.08) return -Infinity;
    // Cualquier caja de colisión a la altura del pasto (losas gruesas de las casas, cimientos, muros): tampoco; si no,
    // las matas atraviesan el piso
    for (const c of map.colliders.queryNear(x, z, 0.6)) {
      if (c.type !== 'box' || c.enabled === false || c.maxY <= h + 0.05 || c.minY >= h + 0.9) continue;
      if (x >= c.minX - 0.25 && x <= c.maxX + 0.25 && z >= c.minZ - 0.25 && z <= c.maxZ + 0.25) return -Infinity;
    }
    return h;
  }

  /** Arma un bloque por pasos (generador: cede tras cada fila de matas y cada mancha de flores). */
  *buildTile(tx, tz) {
    const rng = createRNG(this.seed * 31 + (tx + 100) * 7919 + (tz + 100) * 104729);
    const x0 = tx * TILE_SIZE - WORLD_HALF;
    const z0 = tz * TILE_SIZE - WORLD_HALF;
    const grass = [];
    const steps = Math.ceil(TILE_SIZE / GRASS_SPACING);
    for (let iz = 0; iz < steps; iz++) {
      for (let ix = 0; ix < steps; ix++) {
        const x = x0 + (ix + 0.15 + rng() * 0.7) * GRASS_SPACING;
        const z = z0 + (iz + 0.15 + rng() * 0.7) * GRASS_SPACING;
        const h = this.canGrowAt(x, z);
        if (h === -Infinity) continue;
        grass.push(x, h - 0.02, z, rng() * Math.PI * 2, 0.72 + rng() * 0.48);
      }
      yield;
    }

    // Flores en manchas de un color (más algunas sueltas)
    const flowers = [];
    const patches = 3 + Math.floor(rng() * 5);
    for (let p = 0; p < patches; p++) {
      const cx = x0 + rng() * TILE_SIZE;
      const cz = z0 + rng() * TILE_SIZE;
      const color = Math.floor(rng() * FLOWER_COLORS.length);
      const count = 12 + Math.floor(rng() * 20);
      for (let i = 0; i < count; i++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * 2.8;
        const x = cx + Math.cos(a) * r;
        const z = cz + Math.sin(a) * r;
        const h = this.canGrowAt(x, z);
        if (h === -Infinity) continue;
        flowers.push(x, h - 0.02, z, rng() * Math.PI * 2, 0.9 + rng() * 0.45, color);
      }
      yield;
    }
    for (let i = 0; i < 18; i++) {
      const x = x0 + rng() * TILE_SIZE;
      const z = z0 + rng() * TILE_SIZE;
      const h = this.canGrowAt(x, z);
      if (h === -Infinity) continue;
      flowers.push(x, h - 0.02, z, rng() * Math.PI * 2, 0.9 + rng() * 0.45, Math.floor(rng() * FLOWER_COLORS.length));
    }

    const tile = { tx, tz, cx: x0 + TILE_SIZE / 2, cz: z0 + TILE_SIZE / 2, grass: null, flowers: null };
    if (grass.length > 0) {
      const n = grass.length / 5;
      const mesh = new THREE.InstancedMesh(this.grassGeo, this.grassMat, n);
      const at = spreadOrder(n);
      for (let i = 0; i < n; i++) {
        const o = at(i) * 5;
        _p.set(grass[o], grass[o + 1], grass[o + 2]);
        _e.set(0, grass[o + 3], 0);
        _q.setFromEuler(_e);
        const s = grass[o + 4];
        _s.set(s, s * (0.85 + (at(i) % 5) * 0.08), s);
        mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
      }
      tile.grass = this.finishMesh(mesh);
    }
    if (flowers.length > 0) {
      const n = flowers.length / 6;
      const mesh = new THREE.InstancedMesh(this.flowerGeo, this.flowerMat, n);
      const at = spreadOrder(n);
      for (let i = 0; i < n; i++) {
        const o = at(i) * 6;
        _p.set(flowers[o], flowers[o + 1], flowers[o + 2]);
        _e.set(0, flowers[o + 3], 0);
        _q.setFromEuler(_e);
        const s = flowers[o + 4];
        _s.set(s, s, s);
        mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
        mesh.setColorAt(i, FLOWER_COLORS[flowers[o + 5]]);
      }
      tile.flowers = this.finishMesh(mesh);
    }
    return tile;
  }

  finishMesh(mesh) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    mesh.boundingSphere.radius += BOUNDS_PADDING;
    mesh.visible = false;
    mesh.userData.total = mesh.count;
    mesh.count = Math.ceil(mesh.count * this.density);
    mesh.matrixAutoUpdate = false; // instancias en coordenadas de mundo: la malla queda en el origen
    this.group.add(mesh);
    return mesh;
  }

  // Llamar una vez por fotograma con la posición del jugador (pies)
  /** Radio de dibujo del pasto (m): VISIBLE_RADIUS con todo el detalle; menos si el detalle dinámico baja. */
  /** Parte de las matas y flores que se dibuja (0..1), repartidas por igual. En caliente: no rehace nada. */
  setDensity(k) {
    const d = Math.max(0.05, Math.min(1, k));
    if (d === this.density) return;
    this.density = d;
    for (const t of this.tiles.values()) for (const m of [t.grass, t.flowers]) if (m) m.count = Math.ceil(m.userData.total * d);
  }

  setVisibleRadius(r) {
    this.visibleRadius = Math.max(MIN_RADIUS, Math.min(VISIBLE_RADIUS, this.radiusCap ?? Infinity, r));
  }

  update(viewer) {
    if (!this.map || !viewer) return;
    const visibleRadius = this.visibleRadius ?? VISIBLE_RADIUS;
    const groundY = this.map.getTerrainHeightAt(viewer.x, viewer.z);
    const nearGround = viewer.y - groundY < MAX_GROUND_CLEARANCE;

    if (nearGround) {
      // Generar los bloques cercanos que falten, empezando por los más próximos
      const ctx = Math.floor((viewer.x + WORLD_HALF) / TILE_SIZE);
      const ctz = Math.floor((viewer.z + WORLD_HALF) / TILE_SIZE);
      const span = Math.ceil(visibleRadius / TILE_SIZE) + 1;
      const maxTile = Math.ceil((WORLD_HALF * 2) / TILE_SIZE) - 1;
      const until = performance.now() + (viewer.y - groundY > 4 ? BUILD_BUDGET_AIR_MS : BUILD_BUDGET_MS);
      /** Sigue con el bloque a medias. @returns {boolean} si queda tiempo para empezar otro */
      const work = () => {
        while (this.building) {
          const r = this.building.steps.next();
          if (r.done) {
            this.tiles.set(this.building.key, r.value);
            this.building = null;
          }
          if (performance.now() >= until) return false;
        }
        return true;
      };
      let time = work();
      for (let ring = 0; ring <= span && time; ring++) {
        for (let dz = -ring; dz <= ring && time; dz++) {
          for (let dx = -ring; dx <= ring && time; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
            const tx = ctx + dx;
            const tz = ctz + dz;
            if (tx < 0 || tz < 0 || tx > maxTile || tz > maxTile) continue;
            const key = tx * 1000 + tz;
            if (this.tiles.has(key)) continue;
            const cx = tx * TILE_SIZE - WORLD_HALF + TILE_SIZE / 2;
            const cz = tz * TILE_SIZE - WORLD_HALF + TILE_SIZE / 2;
            if (Math.hypot(cx - viewer.x, cz - viewer.z) > visibleRadius + TILE_SIZE) continue;
            this.building = { key, steps: this.buildTile(tx, tz) };
            time = work();
          }
        }
      }
    }

    const showDist = visibleRadius + TILE_SIZE * 0.5;
    for (const [key, tile] of this.tiles) {
      const d = Math.hypot(tile.cx - viewer.x, tile.cz - viewer.z);
      if (d > visibleRadius + KEEP_MARGIN) {
        this.disposeTile(tile);
        this.tiles.delete(key);
        continue;
      }
      const visible = nearGround && d < showDist;
      if (tile.grass) tile.grass.visible = visible;
      if (tile.flowers) tile.flowers.visible = visible;
    }
  }
}
