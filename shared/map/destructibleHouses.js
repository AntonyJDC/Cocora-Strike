// shared/map/destructibleHouses.js
// Casas destructibles por fragmentos: las fincas de "Modelos 3D/Elementos 3D/Casas 3D" horneadas con
// tools/bake_casas_3d.mjs (finca_destructible, finca_modular_v1, finca_modular_v2), las únicas casas del mapa.
// Cada casa se divide en una cuadrícula de fragmentos (la `grid` de su tipo): cada fragmento tiene sus cajas de
// colisión (el proxy voxelizado del GLB partido por la cuadrícula) y el cliente corta la malla por los mismos
// planos. Solo las explosiones destruyen fragmentos (las balas dejan agujeros); los que llegan a 0 se destruyen y
// los que quedan colgando sin apoyo hasta el suelo se caen también. En los vanos de las hojas de puerta quitadas del
// modelo se ponen puertas normales del mapa (map.doors); en los de las ventanas, un vidrio que se rompe solo
// (map.windows) y dos contraventanas que se abren con E (puertas pequeñas). Puertas, vidrios y contraventanas sí
// se rompen a tiros, cada uno por su lado.
// Cliente y servidor ejecutan este mismo código con la misma semilla.
// @ts-check

import { ERA_COLLISION_PROXY } from './eraCollisionProxy.data.js';
import { placeCollisionProxy } from '../physics/collisionProxy.js';
import { WATER_LEVEL } from '../config.js';
import { footprintHeightRange } from './footprint.js';
import { CASAS_3D } from './casas3d.data.js';

export const DH_CELL_HP = 100;
/** Estilo de los vidrios de las ventanas de las casas (los dibuja client/js/world/destructibleHouses.js). */
export const HOUSE_GLASS_STYLE = 'house_glass';
/** Estilo de las contraventanas: puertas pequeñas del mapa (se abren con E y se rompen a tiros). */
export const SHUTTER_STYLE = 'house_shutter';
/** Vida de una contraventana (unos pocos tiros). */
export const SHUTTER_HP = 40;
/** Distancia (m) de las contraventanas por fuera del vidrio. */
const SHUTTER_OFFSET = 0.2;

/**
 * POIs donde se levantan casas destructibles (una por entrada; un POI puede repetirse). Los tipos de casa de
 * casas3d.data.js se reparten en rueda: si hay más tipos que entradas, se sigue dando la vuelta a los POIs para que
 * todas las casas de la carpeta salgan en el mapa.
 */
const HOUSE_POIS = ['salento', 'salento', 'fincaOcaso', 'caserioEste', 'fincaPalma', 'bodegaRio', 'puestoNorte', 'puestoSur', 'lumberCamp'];

/** Botín de cada casa: tipos preferidos de sus puntos (null: el sorteo de botín decide). */
const HOUSE_LOOT = [null, null, 'ammo'];

/**
 * Cuadrícula de fragmentos de ~2 m que cubre un modelo de tamaño dims (base en y = 0, centrado en XZ).
 * @param {number[]} dims
 */
function gridFor(dims) {
  const [w, h, d] = dims;
  const nx = Math.max(2, Math.round(w / 2));
  const ny = Math.max(2, Math.round(h / 2));
  const nz = Math.max(2, Math.round(d / 2));
  const r = (v) => Number(v.toFixed(4));
  return Object.freeze({ x0: r(-w / 2 - 0.05), y0: 0, z0: r(-d / 2 - 0.05), sx: r((w + 0.1) / nx), sy: r((h + 0.05) / ny), sz: r((d + 0.1) / nz), nx, ny, nz });
}


/**
 * Tipos de casa destructible. size: lado mayor (m, igual que ERA_STRUCTURE_MODELS); dims: tamaño del modelo;
 * grid: cuadrícula de fragmentos; doors: hojas de puerta quitadas del modelo [x0, y0, z0, x1, y1, z1] donde se
 * ponen puertas del juego; floorY: altura del piso (la base de las puertas).
 */
export const DH_TYPES = Object.freeze(
  Object.fromEntries(
    Object.entries(CASAS_3D).map(([key, c]) => [
      key,
      Object.freeze({
        key,
        size: Math.max(...c.dims),
        dims: c.dims,
        grid: gridFor(c.dims),
        doors: c.doors,
        windows: c.windows || [],
        doorStyle: 'door_wood_panel',
        // Altura del piso: la base de sus puertas (sin puertas, el suelo)
        floorY: c.doors.length ? Math.min(...c.doors.map((d) => d[1])) : 0
      })
    ])
  )
);

/** Tipo de una casa (por su clave). */
export function dhTypeOf(h) {
  return DH_TYPES[h?.key];
}

/** @param {number} ix @param {number} iy @param {number} iz */
export function dhCellIndex(ix, iy, iz, g) {
  return (iy * g.nz + iz) * g.nx + ix;
}

/** @param {number} c @returns {[number, number, number]} */
export function dhCellCoords(c, g) {
  const ix = c % g.nx;
  const rest = (c - ix) / g.nx;
  const iz = rest % g.nz;
  return [ix, (rest - iz) / g.nz, iz];
}

/** Celda (sin acotar) que contiene un punto local. */
export function dhCellOf(x, y, z, g) {
  const ix = Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.sx)));
  const iy = Math.min(g.ny - 1, Math.max(0, Math.floor((y - g.y0) / g.sy)));
  const iz = Math.min(g.nz - 1, Math.max(0, Math.floor((z - g.z0) / g.sz)));
  return dhCellIndex(ix, iy, iz, g);
}

/** Cuartos de vuelta (0..3) de un giro rotY. */
export function quarterOf(rotY) {
  return ((Math.round(rotY / (Math.PI / 2)) % 4) + 4) % 4;
}

/** Punto local -> mundo (giro por cuartos de vuelta, igual que rotation.y de three y placeCollisionProxy). */
export function dhLocalToWorld(h, x, y, z) {
  const q = quarterOf(h.rotY);
  let wx = x;
  let wz = z;
  if (q === 1) { wx = z; wz = -x; }
  else if (q === 2) { wx = -x; wz = -z; }
  else if (q === 3) { wx = -z; wz = x; }
  return { x: h.x + wx, y: h.y + y, z: h.z + wz };
}

/** Caja local [x0,x1,y0,y1,z0,z1] -> caja de mundo con el mismo giro. */
function boxToWorld(h, b) {
  const a = dhLocalToWorld(h, b[0], b[2], b[4]);
  const c = dhLocalToWorld(h, b[1], b[3], b[5]);
  return [Math.min(a.x, c.x), Math.max(a.x, c.x), a.y, c.y, Math.min(a.z, c.z), Math.max(a.z, c.z)];
}

/** Parte una caja local por los planos de la cuadrícula: devuelve [celda, caja] por trozo. */
function splitBoxByGrid(b, g) {
  /** @type {Array<[number, number[]]>} */
  const out = [];
  const range = (lo, hi, o, s, n) => {
    const a = Math.max(0, Math.floor((lo - o) / s));
    const z = Math.min(n - 1, Math.floor((hi - o - 1e-6) / s));
    return [a, Math.max(a, z)];
  };
  const [ax, bx] = range(b[0], b[1], g.x0, g.sx, g.nx);
  const [ay, by] = range(b[2], b[3], g.y0, g.sy, g.ny);
  const [az, bz] = range(b[4], b[5], g.z0, g.sz, g.nz);
  for (let iy = ay; iy <= by; iy++) {
    const y0 = iy === ay ? b[2] : g.y0 + iy * g.sy;
    const y1 = iy === by ? b[3] : g.y0 + (iy + 1) * g.sy;
    for (let iz = az; iz <= bz; iz++) {
      const z0 = iz === az ? b[4] : g.z0 + iz * g.sz;
      const z1 = iz === bz ? b[5] : g.z0 + (iz + 1) * g.sz;
      for (let ix = ax; ix <= bx; ix++) {
        const x0 = ix === ax ? b[0] : g.x0 + ix * g.sx;
        const x1 = ix === bx ? b[1] : g.x0 + (ix + 1) * g.sx;
        if (x1 - x0 > 1e-4 && y1 - y0 > 1e-4 && z1 - z0 > 1e-4) out.push([dhCellIndex(ix, iy, iz, g), [x0, x1, y0, y1, z0, z1]]);
      }
    }
  }
  return out;
}

/**
 * Levanta las casas destructibles junto a sus POIs: nivela la parcela, registra las cajas de colisión por
 * fragmento, añade sus puertas a ctx.doors, sus vidrios a ctx.windows (con contraventanas en ctx.doors) y su botín.
 * @param {any} ctx contexto de buildStructures
 */
export function placeDestructibleHouses(ctx) {
  const { colliders, exclusion, levelRectPlatform, getTerrainHeightAt, doors, windows, addLootSpawn } = ctx;
  /** @type {any[]} */
  const houses = [];
  let seed = ((ctx.seed ?? 1) * 2246822519 + 97) >>> 0;
  const rng = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const types = Object.keys(DH_TYPES).sort();
  const plan = types.length
    ? Array.from({ length: Math.max(HOUSE_POIS.length, types.length) }, (_, i) => [HOUSE_POIS[i % HOUSE_POIS.length], types[i % types.length]])
    : [];
  for (const [poiKey, typeKey] of plan) {
    const type = DH_TYPES[typeKey];
    const proxy = ERA_COLLISION_PROXY.models[typeKey];
    const poi = ctx[poiKey];
    if (!poi || !type || !proxy) continue;
    const halfW = type.dims[0] * 0.5;
    const halfD = type.dims[2] * 0.5;
    const quarter = Math.floor(rng() * 4);
    const rotY = quarter * (Math.PI / 2);
    const halfX = quarter % 2 === 0 ? halfW : halfD;
    const halfZ = quarter % 2 === 0 ? halfD : halfW;
    const reach = Math.hypot(halfX, halfZ) + 1.5;
    const startAng = rng() * Math.PI * 2;
    let spot = null;
    for (let ring = 0; ring < 6 && !spot; ring++) {
      const r = poi.radius * 0.35 + reach + ring * 6;
      for (let k = 0; k < 16 && !spot; k++) {
        const a = startAng + (k / 16) * Math.PI * 2;
        const x = poi.x + Math.cos(a) * r;
        const z = poi.z + Math.sin(a) * r;
        if (!exclusion.canPlace(x, z, reach)) continue;
        const { lo, hi } = footprintHeightRange(getTerrainHeightAt, x, z, halfX, halfZ);
        if (hi - lo > 3.0 || lo < WATER_LEVEL + 1.2) continue;
        spot = { x, z, y: (lo + hi) * 0.5 };
      }
    }
    if (!spot) continue;
    levelRectPlatform(spot.x, spot.z, halfX + 1.5, halfZ + 1.5, spot.y, 4.0);
    exclusion.register(spot.x, spot.z, reach);

    const h = {
      id: houses.length,
      key: typeKey,
      x: Number(spot.x.toFixed(3)),
      y: Number(spot.y.toFixed(3)),
      z: Number(spot.z.toFixed(3)),
      rotY,
      /** @type {Map<number, any>} celda -> { c, hp, destroyed, colliders, min, max } */
      cells: new Map(),
      doorIds: /** @type {string[]} */ ([]),
      windowIds: /** @type {string[]} */ ([])
    };

    // Cajas del proxy en metros locales, sin los vanos de las puertas y partidas por fragmento
    const carves = [...mergeDoorLeaves(type.doors).map(doorwayCarve), ...type.windows.map(windowCarve)];
    placeCollisionProxy(ERA_COLLISION_PROXY, proxy.boxes, { x: 0, y: 0, z: 0, rotY: 0 }, (x0, x1, y0, y1, z0, z1) => {
      let pieces = [[x0, x1, y0, y1, z0, z1]];
      for (const cv of carves) {
        const next = [];
        for (const b of pieces) subtractBox(b, cv, (piece) => next.push(piece));
        pieces = next;
      }
      for (const [c, sub] of pieces.flatMap((b) => splitBoxByGrid(b, type.grid))) {
        let cell = h.cells.get(c);
        if (!cell) {
          cell = { c, hp: DH_CELL_HP, destroyed: false, colliders: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
          h.cells.set(c, cell);
        }
        const w = boxToWorld(h, sub);
        const walkable = w[3] - w[2] <= 0.6;
        cell.colliders.push(colliders.addBox(w[0], w[1], w[2], w[3], w[4], w[5], walkable, 'house_chunk', { house: h.id, cell: c }, true));
        cell.min[0] = Math.min(cell.min[0], w[0]);
        cell.max[0] = Math.max(cell.max[0], w[1]);
        cell.min[1] = Math.min(cell.min[1], w[2]);
        cell.max[1] = Math.max(cell.max[1], w[3]);
        cell.min[2] = Math.min(cell.min[2], w[4]);
        cell.max[2] = Math.max(cell.max[2], w[5]);
      }
    });

    const q = quarterOf(rotY);
    // Puertas del juego (se abren con E y se derriban a tiros) en los vanos de las hojas quitadas del modelo
    for (const d of mergeDoorLeaves(type.doors)) {
      const [x0, y0, z0, x1, y1, z1] = d;
      const spansX = x1 - x0 >= z1 - z0; // la hoja corre a lo largo de x local (plano de la puerta normal a z)
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      const p = dhLocalToWorld(h, cx, y0, cz);
      const worldAxis = spansX === (q % 2 === 0) ? 'z' : 'x';
      // Hacia afuera: alejándose del centro de la casa por la normal de la hoja
      const n = spansX ? dhLocalToWorld(h, 0, 0, Math.sign(cz) || 1) : dhLocalToWorld(h, Math.sign(cx) || 1, 0, 0);
      const out = worldAxis === 'z' ? Math.sign(n.z - h.z) || 1 : Math.sign(n.x - h.x) || 1;
      const width = Math.max(x1 - x0, z1 - z0);
      const height = y1 - y0;
      const span = width * 0.5 - 0.02;
      const thin = 0.08;
      const colBox =
        worldAxis === 'z'
          ? [p.x - span, p.x + span, p.y, p.y + height, p.z - thin, p.z + thin]
          : [p.x - thin, p.x + thin, p.y, p.y + height, p.z - span, p.z + span];
      const doorId = `door_${doors.length + 1}`;
      const col = colliders.addBox(colBox[0], colBox[1], colBox[2], colBox[3], colBox[4], colBox[5], false, 'door', { doorId });
      doors.push({
        id: doorId,
        x: Number(p.x.toFixed(3)),
        y: Number(p.y.toFixed(3)),
        z: Number(p.z.toFixed(3)),
        axis: worldAxis,
        width: Number(width.toFixed(3)),
        height: Number(height.toFixed(3)),
        depth: 0.13,
        outwardSign: out,
        swingSign: -out,
        style: type.doorStyle,
        house: h.id,
        isBalcony: false,
        isOpen: false,
        hp: 90,
        maxHp: 90,
        destroyed: false,
        collider: col
      });
      h.doorIds.push(doorId);
    }
    // Ventanas: un vidrio que se rompe solo (map.windows) y, si la ventana tenía contraventanas, dos hojas por fuera
    // que se abren con E y se rompen a tiros (map.doors, estilo SHUTTER_STYLE)
    for (const w of type.windows) {
      const [x0, y0, z0, x1, y1, z1, shutters] = w;
      const spansX = x1 - x0 >= z1 - z0;
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      const width = Math.max(x1 - x0, z1 - z0);
      const height = y1 - y0;
      const worldAxis = spansX === (q % 2 === 0) ? 'z' : 'x';
      const n = spansX ? dhLocalToWorld(h, 0, 0, Math.sign(cz) || 1) : dhLocalToWorld(h, Math.sign(cx) || 1, 0, 0);
      const out = worldAxis === 'z' ? Math.sign(n.z - h.z) || 1 : Math.sign(n.x - h.x) || 1;
      const p = dhLocalToWorld(h, cx, y0, cz);
      const box = (px, pz, span, thin) =>
        worldAxis === 'z'
          ? [px - span, px + span, p.y, p.y + height, pz - thin, pz + thin]
          : [px - thin, px + thin, p.y, p.y + height, pz - span, pz + span];
      const winId = `win_${windows.length + 1}`;
      const gb = box(p.x, p.z, width * 0.5, 0.04);
      const col = colliders.addBox(gb[0], gb[1], gb[2], gb[3], gb[4], gb[5], false, 'window', { windowId: winId });
      windows.push({
        id: winId,
        x: Number(p.x.toFixed(3)),
        y: Number(p.y.toFixed(3)),
        z: Number(p.z.toFixed(3)),
        axis: worldAxis,
        width: Number(width.toFixed(3)),
        height: Number(height.toFixed(3)),
        depth: 0.04,
        style: HOUSE_GLASS_STYLE,
        house: h.id,
        broken: false,
        collider: col
      });
      h.windowIds.push(winId);
      if (!shutters) continue;
      // Hojas por fuera del vidrio, colgadas de los lados del vano: la de un lado gira en su borde menor y la del otro
      // en el mayor (hingeMax); las dos abren hacia afuera
      const off = SHUTTER_OFFSET * out;
      const sx = worldAxis === 'x' ? p.x + off : p.x;
      const sz = worldAxis === 'z' ? p.z + off : p.z;
      const leaves = width >= 0.8 ? 2 : 1;
      const leafW = width / leaves;
      for (let k = 0; k < leaves; k++) {
        const along = -width * 0.5 + leafW * (k + 0.5);
        const lx = worldAxis === 'z' ? sx + along : sx;
        const lz = worldAxis === 'x' ? sz + along : sz;
        const hingeMax = leaves === 2 && k === 1;
        const lb = box(lx, lz, leafW * 0.5 - 0.01, 0.04);
        const doorId = `door_${doors.length + 1}`;
        const dcol = colliders.addBox(lb[0], lb[1], lb[2], lb[3], lb[4], lb[5], false, 'door', { doorId });
        doors.push({
          id: doorId,
          x: Number(lx.toFixed(3)),
          y: Number(p.y.toFixed(3)),
          z: Number(lz.toFixed(3)),
          axis: worldAxis,
          width: Number((leafW - 0.02).toFixed(3)),
          height: Number(height.toFixed(3)),
          depth: 0.06,
          outwardSign: out,
          // Hacia afuera: depende del eje y del lado de la bisagra (rotation.y positiva lleva +x hacia -z y +z hacia +x)
          swingSign: worldAxis === 'z' ? (hingeMax ? out : -out) : hingeMax ? -out : out,
          hingeMax,
          style: SHUTTER_STYLE,
          shutter: true,
          window: winId,
          house: h.id,
          isBalcony: false,
          isOpen: false,
          hp: SHUTTER_HP,
          maxHp: SHUTTER_HP,
          destroyed: false,
          collider: dcol
        });
        h.doorIds.push(doorId);
      }
    }

    // Botín dentro de la casa: sitios con piso y techo, sin muebles ni muros encima, bien repartidos
    findLootSpots(h, type, colliders).forEach((p, i) => addLootSpawn(p.x, p.y + 0.02, p.z, HOUSE_LOOT[i] ?? null, true));
    houses.push(h);
  }
  return houses;
}

/**
 * Hasta HOUSE_LOOT.length puntos de botín dentro de una casa (planta baja): sobre el piso de su colisión, con techo
 * encima, sin nada en 1,8 m de alto alrededor y separados entre sí. Determinista (recorre una rejilla fija).
 */
function findLootSpots(h, type, colliders) {
  const base = h.y + type.floorY;
  const [w, , d] = type.dims;
  const cands = [];
  for (let lz = -d / 2 + 0.8; lz <= d / 2 - 0.8; lz += 0.5) {
    for (let lx = -w / 2 + 0.8; lx <= w / 2 - 0.8; lx += 0.5) {
      const p = dhLocalToWorld(h, lx, 0, lz);
      const near = colliders.queryNear(p.x, p.z, 1.2);
      let floor = -Infinity;
      for (const c of near) {
        // Piso: una losa de la casa (hasta ~0,95 m de grueso) cuya cara de arriba está a la altura del piso
        if (c.meta?.house !== h.id || c.maxY - c.minY > 0.95 || c.maxY > base + 0.5 || c.maxY < base - 0.8) continue;
        if (c.minX <= p.x && c.maxX >= p.x && c.minZ <= p.z && c.maxZ >= p.z) floor = Math.max(floor, c.maxY);
      }
      if (!Number.isFinite(floor)) continue;
      let blocked = false;
      let roofed = false;
      for (const c of near) {
        if (c.enabled === false) continue;
        const minX = c.minX ?? c.x - c.r;
        const maxX = c.maxX ?? c.x + c.r;
        const minZ = c.minZ ?? c.z - c.r;
        const maxZ = c.maxZ ?? c.z + c.r;
        if (maxX < p.x - 0.4 || minX > p.x + 0.4 || maxZ < p.z - 0.4 || minZ > p.z + 0.4) continue;
        if (c.maxY > floor + 0.05 && c.minY < floor + 1.8) blocked = true;
        else if (c.meta?.house === h.id && c.minY >= floor + 1.8 && c.minY < floor + 6) roofed = true;
      }
      if (!blocked && roofed) cands.push({ x: p.x, y: floor, z: p.z, r: Math.hypot(lx, lz) });
    }
  }
  const out = [];
  cands.sort((a, b) => a.r - b.r);
  if (cands.length) out.push(cands[0]);
  // Separados 2 m (menos en casas chicas); si no caben todos, se acepta 1 m
  let minSep = Math.min(2.0, Math.max(w, d) / 4);
  while (out.length < HOUSE_LOOT.length) {
    let best = null;
    let bestD = minSep;
    for (const c of cands) {
      const dmin = Math.min(...out.map((o) => Math.hypot(o.x - c.x, o.z - c.z)));
      if (dmin > bestD) {
        bestD = dmin;
        best = c;
      }
    }
    if (!best) {
      if (minSep <= 1) break;
      minSep = 1;
      continue;
    }
    out.push(best);
  }
  return out;
}

/**
 * Volumen que se abre en la colisión en el vano de una puerta [x0, y0, z0, x1, y1, z1] (coordenadas del modelo): la
 * hoja con 5 cm de más a los lados, 15 cm más arriba y medio metro a cada lado del muro. Así el redondeo del proxy
 * (celdas de 25 cm) no deja el paso más angosto que la puerta.
 * @returns {number[]} caja [x0, x1, y0, y1, z0, z1]
 */
function doorwayCarve(d) {
  const [x0, y0, z0, x1, y1, z1] = d;
  const spansX = x1 - x0 >= z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  return spansX
    ? [x0 - 0.05, x1 + 0.05, y0 + 0.02, y1 + 0.15, cz - 0.5, cz + 0.5]
    : [cx - 0.5, cx + 0.5, y0 + 0.02, y1 + 0.15, z0 - 0.05, z1 + 0.05];
}

/** Resta la caja c de la caja b ([x0, x1, y0, y1, z0, z1]) y emite los trozos que quedan. */
function subtractBox(b, c, emit) {
  if (c[1] <= b[0] || c[0] >= b[1] || c[3] <= b[2] || c[2] >= b[3] || c[5] <= b[4] || c[4] >= b[5]) {
    emit(b);
    return;
  }
  const [, , y0, y1] = b;
  let [x0, x1, , , z0, z1] = b;
  if (c[0] > x0) { emit([x0, c[0], y0, y1, z0, z1]); x0 = c[0]; }
  if (c[1] < x1) { emit([c[1], x1, y0, y1, z0, z1]); x1 = c[1]; }
  if (c[4] > z0) { emit([x0, x1, y0, y1, z0, c[4]]); z0 = c[4]; }
  if (c[5] < z1) { emit([x0, x1, y0, y1, c[5], z1]); z1 = c[5]; }
  if (c[2] > y0) emit([x0, x1, y0, c[2], z0, z1]);
  if (c[3] < y1) emit([x0, x1, c[3], y1, z0, z1]);
}

/** Volumen que se abre en la colisión en el vano de una ventana [x0, y0, z0, x1, y1, z1, …]. */
function windowCarve(w) {
  const [x0, y0, z0, x1, y1, z1] = w;
  const spansX = x1 - x0 >= z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  return spansX
    ? [x0 - 0.04, x1 + 0.04, y0, y1, cz - 0.45, cz + 0.45]
    : [cx - 0.45, cx + 0.45, y0, y1, z0 - 0.04, z1 + 0.04];
}

/** Junta hojas de puerta vecinas del mismo vano (puertas dobles) en una sola caja. */
function mergeDoorLeaves(list) {
  /** @type {number[][]} */
  const out = [];
  for (const d of list) {
    const m = out.find(
      (o) =>
        Math.abs(o[1] - d[1]) < 0.05 &&
        Math.abs(o[4] - d[4]) < 0.05 &&
        // misma franja delgada y tocándose por el lado largo
        ((Math.abs(o[2] - d[2]) < 0.06 && Math.abs(o[5] - d[5]) < 0.06 && Math.min(Math.abs(o[3] - d[0]), Math.abs(d[3] - o[0])) < 0.05) ||
          (Math.abs(o[0] - d[0]) < 0.06 && Math.abs(o[3] - d[3]) < 0.06 && Math.min(Math.abs(o[5] - d[2]), Math.abs(d[5] - o[2])) < 0.05))
    );
    if (m) {
      for (let i = 0; i < 3; i++) m[i] = Math.min(m[i], d[i]);
      for (let i = 3; i < 6; i++) m[i] = Math.max(m[i], d[i]);
    } else out.push([...d]);
  }
  return out;
}

/** Distancia de un punto a la caja de mundo de un fragmento. */
export function distanceToCell(cell, x, y, z) {
  const dx = Math.max(cell.min[0] - x, 0, x - cell.max[0]);
  const dy = Math.max(cell.min[1] - y, 0, y - cell.max[1]);
  const dz = Math.max(cell.min[2] - z, 0, z - cell.max[2]);
  return Math.hypot(dx, dy, dz);
}

/**
 * Fragmentos que se caen por haberse quedado sin apoyo: los que ya no están unidos (por caras de la cuadrícula,
 * a través de fragmentos enteros) a uno de la fila del suelo.
 * @param {any} h casa
 * @returns {number[]} celdas que se derrumban (aún no marcadas)
 */
export function findUnsupportedCells(h) {
  const g = dhTypeOf(h).grid;
  const reached = new Set();
  const stack = [];
  for (const cell of h.cells.values()) {
    if (cell.destroyed) continue;
    if (dhCellCoords(cell.c, g)[1] === 0) {
      reached.add(cell.c);
      stack.push(cell.c);
    }
  }
  while (stack.length) {
    const c = /** @type {number} */ (stack.pop());
    const [ix, iy, iz] = dhCellCoords(c, g);
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const nx = ix + dx;
      const ny = iy + dy;
      const nz = iz + dz;
      if (nx < 0 || ny < 0 || nz < 0 || nx >= g.nx || ny >= g.ny || nz >= g.nz) continue;
      const n = dhCellIndex(nx, ny, nz, g);
      if (reached.has(n)) continue;
      const cell = h.cells.get(n);
      if (!cell || cell.destroyed) continue;
      reached.add(n);
      stack.push(n);
    }
  }
  const out = [];
  for (const cell of h.cells.values()) if (!cell.destroyed && !reached.has(cell.c)) out.push(cell.c);
  return out;
}

/** Marca fragmentos destruidos y apaga su colisión (cliente y servidor). */
export function markCellsDestroyed(h, cells) {
  for (const c of cells) {
    const cell = h.cells.get(c);
    if (!cell || cell.destroyed) continue;
    cell.destroyed = true;
    cell.hp = 0;
    for (const col of cell.colliders) col.enabled = false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Geometría (cliente y herramientas): recorte de huecos y partición de triángulos por la cuadrícula.
// Un vértice es un arreglo plano [x, y, z, ...atributos]; se interpolan todos los atributos linealmente.

/** Recorta un polígono convexo por el semiespacio (v[axis] - value) * sign >= 0. */
export function clipPolygon(poly, axis, value, sign) {
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = (a[axis] - value) * sign;
    const db = (b[axis] - value) * sign;
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      const v = new Array(a.length);
      for (let k = 0; k < a.length; k++) v[k] = a[k] + (b[k] - a[k]) * t;
      v[axis] = value;
      out.push(v);
    }
  }
  return out.length >= 3 ? out : null;
}

/** Polígono -> triángulos en abanico. */
function fan(poly, emit) {
  for (let i = 1; i + 1 < poly.length; i++) emit(poly[0], poly[i], poly[i + 1]);
}

/**
 * Parte los triángulos (coordenadas locales del modelo) por la cuadrícula de fragmentos de su tipo de casa.
 * @param {number[][][]} tris triángulos de vértices [x, y, z, ...]
 * @param {(cell: number, a: number[], b: number[], c: number[]) => void} emit
 * @param {any} type tipo de casa (DH_TYPES)
 */
export function fractureTriangles(tris, emit, type) {
  const g = type.grid;
  /** @type {number[][][]} */
  const list = tris;
  const axes = [
    [0, g.x0, g.sx, g.nx],
    [1, g.y0, g.sy, g.ny],
    [2, g.z0, g.sz, g.nz]
  ];
  for (const t of list) {
    /** @type {number[][][]} */
    let polys = [t];
    for (const [axis, o, s, n] of axes) {
      const next = [];
      for (const p of polys) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of p) { lo = Math.min(lo, v[axis]); hi = Math.max(hi, v[axis]); }
        const a = Math.max(0, Math.floor((lo - o) / s));
        const b = Math.min(n - 1, Math.floor((hi - o) / s));
        if (a >= b) { next.push(p); continue; }
        for (let k = a; k <= b; k++) {
          let piece = p;
          if (k > a) piece = piece && clipPolygon(piece, axis, o + k * s, 1);
          if (k < b) piece = piece && clipPolygon(piece, axis, o + (k + 1) * s, -1);
          if (piece) next.push(piece);
        }
      }
      polys = next;
    }
    for (const p of polys) {
      let cx = 0, cy = 0, cz = 0;
      for (const v of p) { cx += v[0]; cy += v[1]; cz += v[2]; }
      const cell = dhCellOf(cx / p.length, cy / p.length, cz / p.length, g);
      fan(p, (a, b, c) => emit(cell, a, b, c));
    }
  }
}
