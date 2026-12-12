// shared/map/buildings.js
// Estructuras del mapa: cuevas, puentes, edificios multinivel con puertas/ventanas/interiores, ruinas y POIs especiales.
// @ts-check

import {
  CELL_SIZE,
  GRID_SIZE,
  SURFACE,
  WATER_LEVEL,
  WORLD_HALF
} from '../config.js';
import {
  getRiverCenterWorldX,
  smoothstep
} from '../math.js';
import { addOrientedBox } from './orientedBox.js';
import { ERA_STRUCTURE_MODELS, eraStructureSize, placeEraStructures } from './eraStructures.js';
import { ERA_COLLISION_PROXY } from './eraCollisionProxy.data.js';
import { placeDestructibleHouses } from './destructibleHouses.js';
import { BRIDGE_CROSSINGS, BRIDGE_LAND_OVERLAP, BRIDGE_SECTIONS, bridgeForCrossing, bridgeSectionOfX } from './bridges.js';

/** Radio (m) de la plaza del árbol de Navidad que queda libre (sus ramas y raíces llegan a ~36 m del tronco). */
export const CHRISTMAS_PLAZA_RADIUS = 43;
/** Raíces del árbol: pendiente (m por m) de la tierra que sube a buscarlas y alto máximo (m) del montículo. */
const ROOT_MOUND_SLOPE = 0.4;
const ROOT_MOUND_MAX = 1.5;
/** Cuánto (m) quedan enterradas las raíces: la tierra sube por encima de su parte de abajo. */
const ROOT_BURY = 0.35;

/**
 * Cuevas, puentes, plaza de Salento, pilas de troncos, ruinas andinas, monumento COCORA, helicóptero estrellado,
 * cráter, edificaciones de época y las fincas destructibles (las únicas casas del mapa).
 * @param {object} ctx estado de buildTerrain
 * @returns {object} datos nuevos usados por las secciones siguientes
 */
/**
 * Igual que buildStructuresSteps pero de corrido (servidor y pruebas).
 * @param {any} ctx
 */
export function buildStructures(ctx) {
  const it = buildStructuresSteps(ctx);
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

/**
 * Estructuras como generador: cede (yield) entre secciones para que el navegador no quede congelado al armar el
 * mapa. Mismo orden de cálculo (y del generador aleatorio) que antes: resultado idéntico.
 * @param {any} ctx
 */
export function* buildStructuresSteps(ctx) {
  const {
    addLootSpawn,
    bridges,
    caves,
    colliders,
    exclusion,
    getTerrainHeightAt,
    heightGrid,
    levelRectPlatform,
    logPiles,
    lumberCamp,
    mountainRuins,
    ruins,
    salento,
    surfaceGrid,
    surfaceHeights,
    V
  } = ctx;

  yield;
  // ==================== 2. CUEVAS ROCOSAS EXPLORABLES EN LAS MONTAÑAS ====================
  const caveDefs = [
    { name: 'Cueva del Cóndor', cx: 210, cz: 190, yaw: -2.35, width: 8.6, length: 16.5, loot: ['sniper', 'medkit', 'ammo'] },
    { name: 'Gruta de Morrogacho', cx: -98, cz: -218, yaw: 0.0, width: 8.6, length: 16.0, loot: ['rifle', 'shotgun', 'medkit'] },
    { name: 'Túnel del Farallón', cx: -224, cz: 52, yaw: Math.PI / 2, width: 8.4, length: 16.0, loot: ['sniper', 'smg', 'bandage'] }
  ];

  for (const cd of caveDefs) {
    const sinY = Math.sin(cd.yaw);
    const cosY = Math.cos(cd.yaw);
    const entX = cd.cx + sinY * (cd.length * 0.5 + 2.0);
    const entZ = cd.cz + cosY * (cd.length * 0.5 + 2.0);
    const floorY = Math.max(WATER_LEVEL + 4.5, getTerrainHeightAt(entX, entZ));
    const halfW = cd.width * 0.5;
    const halfL = cd.length * 0.5;
    const clearanceH = 4.1; // 4.1m de altura interior libre (jugador = 1.80m -> jamás choca con el techo)

    // Nivelar el piso interior de la cueva y su explanada de entrada sobre heightGrid
    const rad = halfL + 9;
    const vx0 = Math.max(0, Math.floor((cd.cx - rad + WORLD_HALF) / CELL_SIZE));
    const vx1 = Math.min(GRID_SIZE, Math.ceil((cd.cx + rad + WORLD_HALF) / CELL_SIZE));
    const vz0 = Math.max(0, Math.floor((cd.cz - rad + WORLD_HALF) / CELL_SIZE));
    const vz1 = Math.min(GRID_SIZE, Math.ceil((cd.cz + rad + WORLD_HALF) / CELL_SIZE));

    for (let vz = vz0; vz <= vz1; vz++) {
      const wz = (vz - GRID_SIZE / 2) * CELL_SIZE;
      for (let vx = vx0; vx <= vx1; vx++) {
        const wx = (vx - GRID_SIZE / 2) * CELL_SIZE;
        const dx = wx - cd.cx;
        const dz = wz - cd.cz;
        // Coordenadas locales: lz apunta hacia la entrada (+halfL), lx transversal
        const lz = dx * sinY + dz * cosY;
        const lx = dx * cosY - dz * sinY;

        const overX = Math.max(0, Math.abs(lx) - (halfW + 0.8));
        const overZ = lz < -halfL - 0.8 ? (-halfL - 0.8 - lz) : lz > halfL + 4.5 ? (lz - (halfL + 4.5)) : 0;
        const distOut = Math.hypot(overX, overZ);

        if (distOut <= 0.001) {
          heightGrid[vz * V + vx] = floorY;
          surfaceGrid[vz * V + vx] = SURFACE.CAVE_ROCK;
        } else if (distOut < 5.5 && lz > 0) {
          // Suavizar únicamente hacia la entrada exterior; mantener la ladera alta alrededor del fondo
          const w = smoothstep(1 - distOut / 5.5);
          heightGrid[vz * V + vx] = heightGrid[vz * V + vx] * (1 - w) + floorY * w;
        }
      }
    }

    exclusion.register(cd.cx, cd.cz, halfL + 7.5);
    exclusion.register(entX, entZ, 6.5);

    // Muros laterales y fondo rocoso mediante cilindros superpuestos (permiten orientación libre en cualquier ángulo)
    // Hasta la última roca de la pared (llega a ~halfL + 1 en el cliente: client/js/world/structures.js); antes
    // terminaba en halfL - 0.5 y la roca de la boca de la cueva se atravesaba
    for (let s = -halfL; s <= halfL + 0.5; s += 1.6) {
      for (const side of [-1, 1]) {
        const wx = cd.cx + sinY * s + cosY * (side * (halfW + 0.85));
        const wz = cd.cz + cosY * s - sinY * (side * (halfW + 0.85));
        colliders.addCylinder(wx, wz, 1.15, floorY - 1.0, floorY + 11.5, 'cave_wall');
      }
    }
    // Pilares del arco de la entrada (mismo sitio y tamaño que los dibuja el cliente): no tenían colisión
    for (const side of [-1, 1]) {
      const lx = side * (halfW + 0.6);
      const lz = halfL + 0.6;
      colliders.addCylinder(cd.cx + sinY * lz + cosY * lx, cd.cz + cosY * lz - sinY * lx, 1.5, floorY - 1.0, floorY + 5.4, 'cave_wall');
    }
    for (let lx = -halfW; lx <= halfW; lx += 1.5) {
      const bx = cd.cx - sinY * (halfL + 0.85) + cosY * lx;
      const bz = cd.cz - cosY * (halfL + 0.85) - sinY * lx;
      colliders.addCylinder(bx, bz, 1.2, floorY - 1.0, floorY + 11.5, 'cave_back');
    }

    // Bóveda superior de roca sobre la cueva (minY = floorY + 4.1m para nunca empujar al jugador al techo).
    // Mismo rectángulo orientado que el bloque visual (ancho + 3.4, largo + 2.4, desplazado -0.3 en z local): se
    // descompone en celdas de ~2.4 m rotadas con el yaw, cada una cubierta por su AABB (antes era un cuadrado fijo sin yaw).
    const roofTopY = floorY + 12.2;
    {
      const roofW = cd.width + 3.4;
      const roofL = cd.length + 2.4;
      const nx = Math.max(1, Math.ceil(roofW / 2.4));
      const nz = Math.max(1, Math.ceil(roofL / 2.4));
      const cw = roofW / nx;
      const cl = roofL / nz;
      const ext = 0.5 * (cw * Math.abs(cosY) + cl * Math.abs(sinY));
      const extZ = 0.5 * (cw * Math.abs(sinY) + cl * Math.abs(cosY));
      for (let iz = 0; iz < nz; iz++) {
        const lz = -0.3 - roofL * 0.5 + (iz + 0.5) * cl;
        for (let ix = 0; ix < nx; ix++) {
          const lx = -roofW * 0.5 + (ix + 0.5) * cw;
          const rx = cd.cx + sinY * lz + cosY * lx;
          const rz = cd.cz + cosY * lz - sinY * lx;
          colliders.addBox(rx - ext, rx + ext, floorY + clearanceH, roofTopY, rz - extZ, rz + extZ, true, 'cave_roof');
        }
      }
    }

    // Loot de alto nivel dentro de la cueva
    addLootSpawn(cd.cx - sinY * 3.2, floorY + 0.04, cd.cz - cosY * 3.2, cd.loot[0], true);
    addLootSpawn(cd.cx + cosY * 1.8, floorY + 0.04, cd.cz - sinY * 1.8, cd.loot[1], true);
    addLootSpawn(cd.cx - cosY * 1.8 + sinY * 2.0, floorY + 0.04, cd.cz + sinY * 1.8 + cosY * 2.0, cd.loot[2], true);

    caves.push({
      name: cd.name,
      x: cd.cx,
      z: cd.cz,
      floorY,
      roofTopY,
      clearanceH,
      yaw: cd.yaw,
      width: cd.width,
      length: cd.length
    });
  }

  yield;
  // ==================== 3. PUENTES DE MADERA SOBRE EL RÍO (shared/map/bridges.js) ====================
  // Cada puente es un modelo de "Modelos 3D/Elementos 3D/Puentes" (colocación fija de eraStructures: modelo, cajas
  // de colisión y malla exacta para las balas). La tierra donde empieza el tablero queda a su misma altura:
  // terraplenes desde las orillas (modo 'terraplen') o el cauce angostado en shared/math.js (modo 'angosto').
  ctx.fixedEraStructures = [];
  BRIDGE_CROSSINGS.forEach((crossing, i) => {
    const b = bridgeForCrossing(i);
    if (!b) return;
    const bz = crossing.z;
    const cx = getRiverCenterWorldX(bz);
    const { half, endY, width, step, profile } = b.spec.deck;
    const widthHalf = width * 0.5;
    // Altura del tablero en sus extremos = altura de la tierra por donde se sube
    let deckY;
    if (crossing.mode === 'terraplen') {
      // A la altura de las orillas (tierra a 6 m de cada extremo), sin bajar a menos de 2,4 m sobre el agua
      const banks = (getTerrainHeightAt(cx - half - 6, bz) + getTerrainHeightAt(cx + half + 6, bz)) * 0.5;
      deckY = Math.min(WATER_LEVEL + 6.5, Math.max(WATER_LEVEL + 2.4, banks));
    } else {
      // Cauce angosto: tablero bajo, a 1,6 m del agua, como el de un puente de vereda
      deckY = WATER_LEVEL + 1.6;
    }
    shapeBridgeLand(cx, bz, half, widthHalf, deckY);
    const modelY = deckY - endY;
    // bridge: índice en `bridges` (sus cajas de colisión se parten en tramos destructibles, shared/map/bridges.js)
    ctx.fixedEraStructures.push({ key: b.key, x: cx, y: Number(modelY.toFixed(3)), z: bz, rotY: 0, bridge: bridges.length });
    exclusion.register(cx, bz, half + 6);
    bridges.push({
      x: cx,
      z: bz,
      key: b.key,
      mode: crossing.mode,
      deckY,
      modelY,
      profile,
      profileStep: step,
      spanHalf: half,
      spanFlatHalf: half,
      rampLen: 0,
      totalHalf: half,
      widthHalf,
      leftGround: deckY,
      rightGround: deckY,
      // Tramos destructibles: a lo largo de todo el modelo (eraStructureSize: X sin girar)
      sectionLen: eraStructureSize(b.key).w,
      broken: new Array(BRIDGE_SECTIONS).fill(false)
    });
  });

  /**
   * Tierra a los dos lados de un puente: arriba plana a la altura del tablero desde BRIDGE_LAND_OVERLAP m bajo cada
   * extremo hasta 4 m afuera, con frente empinado hacia el agua, taludes 1:1,5 a los lados y 10 m de transición hasta el
   * terreno natural. Escribe la rejilla de alturas (también dentro del cauce: los terraplenes entran en el río).
   */
  function shapeBridgeLand(cx, bz, half, widthHalf, deckY) {
    const inner = half - BRIDGE_LAND_OVERLAP;
    const outer = half + 4;
    const ramp = 10;
    const topHalfZ = widthHalf + 1.6;
    const reachZ = topHalfZ + 9;
    const vz0 = Math.max(0, Math.floor((bz - reachZ + WORLD_HALF) / CELL_SIZE));
    const vz1 = Math.min(GRID_SIZE, Math.ceil((bz + reachZ + WORLD_HALF) / CELL_SIZE));
    const vx0 = Math.max(0, Math.floor((cx - outer - ramp + WORLD_HALF) / CELL_SIZE));
    const vx1 = Math.min(GRID_SIZE, Math.ceil((cx + outer + ramp + WORLD_HALF) / CELL_SIZE));
    for (let vz = vz0; vz <= vz1; vz++) {
      const wz = vz * CELL_SIZE - WORLD_HALF;
      const dz = Math.abs(wz - bz);
      for (let vx = vx0; vx <= vx1; vx++) {
        const wx = vx * CELL_SIZE - WORLD_HALF;
        const dx = Math.abs(wx - cx);
        // Bajo el centro del puente queda el agua
        if (dx < inner - 8) continue;
        const idx = vz * V + vx;
        const natural = heightGrid[idx];
        // Cuerpo del terraplén: plano arriba, frente empinado hacia el agua (estribo) y taludes a los lados
        const dropX = Math.max(0, inner - dx) / 0.6;
        const dropZ = Math.max(0, dz - topHalfZ) / 1.5;
        const body = deckY - dropX - dropZ;
        let h;
        if (dx <= outer) {
          // Sobre el camino del puente la tierra queda justo a la altura del tablero (se rellena o se rebaja)
          h = dz <= topHalfZ && dx >= inner ? deckY : Math.max(natural, body);
        } else {
          // Transición al terreno natural a lo largo del camino
          const t = Math.min(1, (dx - outer) / ramp);
          const s = t * t * (3 - 2 * t);
          const path = deckY + (natural - deckY) * s;
          h = dz <= topHalfZ ? path : Math.max(natural, Math.min(path, body + (natural - deckY) * s));
        }
        if (Math.abs(h - natural) < 1e-6) continue;
        heightGrid[idx] = h;
        if (h > natural || dz <= topHalfZ) surfaceGrid[idx] = SURFACE.DIRT_TRAIL;
      }
    }
  }

  /** Altura por donde se camina en un puente (su perfil de tablero) o null fuera de los puentes. */
  function evaluateBridgeHeight(wx, wz) {
    for (let i = 0; i < bridges.length; i++) {
      const br = bridges[i];
      if (Math.abs(wz - br.z) > br.widthHalf || Math.abs(wx - br.x) > br.totalHalf) continue;
      // Tramo caído: ahí no hay tablero
      if (br.broken?.[bridgeSectionOfX(br.x, br.sectionLen, wx)]) continue;
      const f = (wx - br.x + br.totalHalf) / br.profileStep;
      const k = Math.max(0, Math.min(br.profile.length - 1, Math.floor(f)));
      const k2 = Math.min(br.profile.length - 1, k + 1);
      const t = Math.max(0, Math.min(1, f - k));
      return br.modelY + br.profile[k] + (br.profile[k2] - br.profile[k]) * t;
    }
    return null;
  }

  /**
   * Raíces del árbol de Navidad fundidas con el suelo: donde una raíz baja cerca del piso, la tierra sube y la deja
   * medio enterrada (ROOT_BURY m por encima de su parte de abajo, con laderas de pendiente ROOT_MOUND_SLOPE), y al pie
   * del tronco hay un ensanche suave. Así las raíces salen de la tierra en vez de quedar apoyadas encima. No se toca el
   * piso donde arrancan las escaleras (el primer peldaño queda a ras). Bajo las raíces el piso es de tierra.
   */
  function growRootMounds(tx, treeY, tz, plazaY) {
    const proxy = /** @type {any} */ (ERA_COLLISION_PROXY.models).arbol_navidad;
    const roots = proxy?.roots;
    if (!roots) return;
    const reach = ROOT_MOUND_MAX / ROOT_MOUND_SLOPE + 1;
    // Arranque de las escaleras: peldaños a menos de 1,5 m del piso
    const lowTreads = [];
    for (let i = 0; i < (proxy.treads?.length || 0); i += 6) {
      if (treeY + proxy.treads[i + 5] - plazaY < 1.5) lowTreads.push([tx + proxy.treads[i], tz + proxy.treads[i + 1]]);
    }
    let maxR = 0;
    for (let i = 0; i < roots.length; i += 3) maxR = Math.max(maxR, Math.hypot(roots[i], roots[i + 1]));
    const R = maxR + reach;
    const vx0 = Math.max(0, Math.floor((tx - R + WORLD_HALF) / CELL_SIZE));
    const vx1 = Math.min(GRID_SIZE, Math.ceil((tx + R + WORLD_HALF) / CELL_SIZE));
    const vz0 = Math.max(0, Math.floor((tz - R + WORLD_HALF) / CELL_SIZE));
    const vz1 = Math.min(GRID_SIZE, Math.ceil((tz + R + WORLD_HALF) / CELL_SIZE));
    for (let vz = vz0; vz <= vz1; vz++) {
      const wz = vz * CELL_SIZE - WORLD_HALF;
      for (let vx = vx0; vx <= vx1; vx++) {
        const wx = vx * CELL_SIZE - WORLD_HALF;
        const r = Math.hypot(wx - tx, wz - tz);
        if (r > R) continue;
        if (lowTreads.some(([sx, sz]) => Math.hypot(wx - sx, wz - sz) < 3)) continue;
        let target = -Infinity;
        let nearRoot = false;
        for (let i = 0; i < roots.length; i += 3) {
          const d = Math.hypot(wx - (tx + roots[i]), wz - (tz + roots[i + 1]));
          if (d > reach) continue;
          if (d < 1.5) nearRoot = true;
          target = Math.max(target, treeY + roots[i + 2] + ROOT_BURY - d * ROOT_MOUND_SLOPE);
        }
        // Ensanche al pie del tronco
        const flare = plazaY + 1.2 * smoothstep(Math.max(0, Math.min(1, 1 - (r - 4) / 8)));
        target = Math.min(plazaY + ROOT_MOUND_MAX, Math.max(target, flare));
        const idx = vz * (GRID_SIZE + 1) + vx;
        if (target > heightGrid[idx]) heightGrid[idx] = target;
        if (nearRoot || r < 11) surfaceGrid[idx] = SURFACE.DIRT_TRAIL;
      }
    }
  }

  yield;
  // ==================== 4. ARQUITECTURA MULTINIVEL (1, 2 Y 3 PISOS) CON TERRAZAS Y CIMIENTOS ====================
  // Plaza Central de Salento con el árbol de Navidad gigante (100 m, "Modelos 3D/Elementos 3D/Evento Navidad/Arbol",
  // npm run eventos): se nivela una explanada amplia a la cota alta natural (cero hundimiento) y el árbol va en el
  // centro como colocación fija de eraStructures (modelo, colisión de sus escaleras, plataformas y follaje, y malla
  // exacta para las balas). Sus ramas y raíces llegan a ~36 m del tronco.
  let salentoPlazaH = WATER_LEVEL + 4.5;
  for (let dz = -36; dz <= 36; dz += 4) {
    for (let dx = -36; dx <= 36; dx += 4) {
      if (dx * dx + dz * dz > 36 * 36) continue;
      salentoPlazaH = Math.max(salentoPlazaH, getTerrainHeightAt(salento.x + dx, salento.z + dz));
    }
  }
  levelRectPlatform(salento.x, salento.z, 40, 40, salentoPlazaH, 10.0, false, SURFACE.TOWN_COBBLESTONE);
  exclusion.register(salento.x, salento.z, CHRISTMAS_PLAZA_RADIUS);
  let christmasTree = null;
  if ('arbol_navidad' in ERA_STRUCTURE_MODELS) {
    const m = /** @type {any} */ (ERA_STRUCTURE_MODELS).arbol_navidad;
    const k = m.size / Math.max(...m.dims);
    const size = eraStructureSize('arbol_navidad');
    // El piso del modelo (donde arrancan el tronco y las escaleras) queda a ras de la plaza; el follaje que cae más
    // abajo queda enterrado
    const groundOffset = (m.ground ?? 0) * k;
    christmasTree = { x: salento.x, y: Number(salentoPlazaH.toFixed(3)), z: salento.z, height: Number((size.h - groundOffset).toFixed(2)) };
    const treeY = Number((salentoPlazaH - groundOffset).toFixed(3));
    (ctx.fixedEraStructures ||= []).push({ key: 'arbol_navidad', x: salento.x, y: treeY, z: salento.z, rotY: 0 });
    growRootMounds(salento.x, treeY, salento.z, salentoPlazaH);
  }
  // Botín al borde de la plaza (fuera de las ramas y raíces del árbol)
  addLootSpawn(salento.x - 40, salentoPlazaH + 0.02, salento.z - 6, 'smg', true);
  addLootSpawn(salento.x + 40, salentoPlazaH + 0.02, salento.z + 6, 'medkit', true);

  // Los edificios del pueblo hechos por código (casas, fincas, iglesia, tiendas, puestos, mirador...) y las casas
  // en ruinas se quitaron: las únicas casas del mapa son las fincas destructibles (destructibleHouses.js).
  yield;
  // --- CAMPAMENTO MADERERO: pilas de troncos ---
  for (const [ox, oz, rot] of [[-15, 9, 0.2], [15, -8, -0.4], [-11, -14, 0.9]]) {
    const lx = lumberCamp.x + ox;
    const lz = lumberCamp.z + oz;
    const ly = getTerrainHeightAt(lx, lz);
    levelRectPlatform(lx, lz, 2.8, 1.8, ly, 3.0, false, SURFACE.LUMBER_EARTH);
    const flatLy = getTerrainHeightAt(lx, lz);
    exclusion.register(lx, lz, 4.8);
    // Pila de troncos (4.1 m de largo x 3.1 m de ancho, ver foliage.js), girada con rot como se dibuja
    addOrientedBox(colliders, lx, lz, 2.05, 1.55, rot, flatLy - 0.8, flatLy + 1.55, true, 'logs');
    logPiles.push({ x: lx, y: flatLy, z: lz, rotY: rot });
    addLootSpawn(lx, flatLy + 1.56, lz, ox < 0 ? 'smg' : 'ammo', true);
  }

  yield;
  // ==================== 5. RUINAS EN CAMPO ABIERTO ====================
  // Ruinas Andinas Precolombinas niveladas sobre terraza de piedra
  {
    const rx = mountainRuins.x;
    const rz = mountainRuins.z;
    let rMaxH = WATER_LEVEL + 4;
    for (let dz = -10; dz <= 10; dz += 4) {
      for (let dx = -10; dx <= 10; dx += 4) {
        rMaxH = Math.max(rMaxH, getTerrainHeightAt(rx + dx, rz + dz));
      }
    }
    levelRectPlatform(rx, rz, 11.5, 11.5, rMaxH, 5.5, false, SURFACE.RUINS_STONE);
    const ry = rMaxH + 0.08;
    exclusion.register(rx, rz, 16);
    colliders.addBox(rx - 10.5, rx + 10.5, ry - 3.0, ry, rz - 10.5, rz + 10.5, true, 'ruins_floor');
    colliders.addBox(rx - 1.6, rx + 1.6, ry, ry + 1.15, rz - 1.1, rz + 1.1, true, 'altar');
    addLootSpawn(rx, ry + 1.16, rz, 'sniper', true);
    addLootSpawn(rx - 3.5, ry + 0.04, rz + 2.5, 'rifle', true);
    addLootSpawn(rx + 3.5, ry + 0.04, rz - 2.5, 'medkit', true);

    const pillars = [];
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const px = rx + Math.cos(ang) * 8.2;
      const pz = rz + Math.sin(ang) * 8.2;
      const ph = i % 2 === 0 ? 4.2 : 2.3;
      colliders.addCylinder(px, pz, 0.55, ry, ry + ph, 'ruin_pillar');
      pillars.push({ x: px, y: ry, z: pz, h: ph });
    }
    ruins.push({ x: rx, y: ry, z: rz, pillars });
  }

  // ==================== 5B. MONUMENTO "COCORA" CON CÓNDOR EN LA COLINA, HELICÓPTERO ESTRELLADO Y CRÁTER ====================
  // 1. Monumento 3D "COCORA" sobre ladera prominente con sendero empedrado y Cóndor Andino posado en la letra "R"
  let cocoraPlazaH = WATER_LEVEL + 6.0;
  for (let dz = -5; dz <= 5; dz += 2.5) {
    for (let dx = -15; dx <= 15; dx += 3) {
      cocoraPlazaH = Math.max(cocoraPlazaH, getTerrainHeightAt(4 + dx, -88 + dz));
    }
  }
  levelRectPlatform(4, -88, 15.5, 5.2, cocoraPlazaH, 5.5, false, SURFACE.TOWN_COBBLESTONE);
  const cocoraMonument = {
    x: 4,
    y: Number((cocoraPlazaH + 0.04).toFixed(3)),
    z: -88,
    yaw: 0, // Mira hacia el Sur (+Z) dominando el valle, el helicóptero y Salento
    width: 26.0,
    letterHeight: 4.4
  };
  exclusion.register(cocoraMonument.x, cocoraMonument.z, 18.5);
  // Basamento escalonado de piedra transitable + colisionadores de letras monumentales C-O-C-O-R-A + cercha trasera
  colliders.addBox(cocoraMonument.x - 13.8, cocoraMonument.x + 13.8, cocoraMonument.y - 2.4, cocoraMonument.y + 0.68, cocoraMonument.z - 2.1, cocoraMonument.z + 2.1, true, 'monument_plinth');
  colliders.addBox(cocoraMonument.x - 11.6, cocoraMonument.x + 11.6, cocoraMonument.y + 0.68, cocoraMonument.y + 4.45, cocoraMonument.z - 0.88, cocoraMonument.z - 0.46, false, 'monument_truss');
  const letterCentersX = [-10.5, -6.3, -2.1, 2.1, 6.3, 10.5];
  for (let li = 0; li < letterCentersX.length; li++) {
    const lx = cocoraMonument.x + letterCentersX[li];
    const extraCondorH = li === 4 ? 2.6 : 0; // Letra "R" sostiene la escultura del Cóndor Andino
    colliders.addBox(lx - 1.55, lx + 1.55, cocoraMonument.y + 0.68, cocoraMonument.y + 0.68 + cocoraMonument.letterHeight + extraCondorH, cocoraMonument.z - 0.65, cocoraMonument.z + 0.65, true, 'monument_letter');
  }
  addLootSpawn(cocoraMonument.x, cocoraMonument.y + 0.70, cocoraMonument.z + 1.5, 'sniper', true);
  addLootSpawn(cocoraMonument.x - 5.2, cocoraMonument.y + 0.04, cocoraMonument.z + 3.4, 'medkit', true);
  addLootSpawn(cocoraMonument.x + 5.2, cocoraMonument.y + 0.04, cocoraMonument.z + 3.4, 'ammo', true);

  // 3. Cráter Profundo de Explosión en el centro del mapa, donde cayó el Apache (trinchera natural con borde quemado)
  const craterX = 2.0;
  const craterZ = 2.0;
  const craterBaseRimY = Math.max(WATER_LEVEL + 3.6, getTerrainHeightAt(craterX, craterZ));
  const craterOuterR = 11.2;
  const craterInnerR = 7.4;
  const craterDepth = 2.65;
  {
    const vx0 = Math.max(0, Math.floor((craterX - craterOuterR - 3 + WORLD_HALF) / CELL_SIZE));
    const vx1 = Math.min(GRID_SIZE, Math.ceil((craterX + craterOuterR + 3 + WORLD_HALF) / CELL_SIZE));
    const vz0 = Math.max(0, Math.floor((craterZ - craterOuterR - 3 + WORLD_HALF) / CELL_SIZE));
    const vz1 = Math.min(GRID_SIZE, Math.ceil((craterZ + craterOuterR + 3 + WORLD_HALF) / CELL_SIZE));
    for (let vz = vz0; vz <= vz1; vz++) {
      const wz = (vz - GRID_SIZE / 2) * CELL_SIZE;
      for (let vx = vx0; vx <= vx1; vx++) {
        const wx = (vx - GRID_SIZE / 2) * CELL_SIZE;
        const dc = Math.hypot(wx - craterX, wz - craterZ);
        if (dc > craterOuterR + 2.5) continue;
        const idx = vz * V + vx;
        if (dc <= craterInnerR) {
          const bowl = Math.cos((dc / craterInnerR) * Math.PI * 0.5);
          heightGrid[idx] = Math.max(WATER_LEVEL + 0.55, craterBaseRimY - bowl * craterDepth);
          surfaceGrid[idx] = SURFACE.SCORCHED_EARTH;
        } else if (dc <= craterOuterR) {
          const rimT = (dc - craterInnerR) / (craterOuterR - craterInnerR);
          const berm = Math.sin(rimT * Math.PI) * 0.92;
          heightGrid[idx] = craterBaseRimY * 0.65 + heightGrid[idx] * 0.35 + berm;
          surfaceGrid[idx] = SURFACE.SCORCHED_EARTH;
        }
      }
    }
  }
  exclusion.register(craterX, craterZ, craterOuterR + 2.0);
  const craterBottomY = getTerrainHeightAt(craterX, craterZ);
  const blastCrater = {
    x: craterX,
    y: Number(craterBottomY.toFixed(3)),
    rimY: Number(craterBaseRimY.toFixed(3)),
    z: craterZ,
    radius: craterOuterR
  };
  // El botín del cráter va con el helicóptero (abajo): en el fondo ahora está el fuselaje
  // 2. Helicóptero de Ataque AH-64D Apache Siniestrado en Llamas (fuselaje blindado + botalón partido + fragmentos), en
  // el cráter del centro del mapa: el fuselaje en el fondo (aplanado) y el botalón de cola arrancado sobre el borde
  const heliFloorR = 6.2;
  const heliFloorY = craterBaseRimY - craterDepth + 0.15;
  {
    const vx0 = Math.max(0, Math.floor((craterX - heliFloorR - 2 + WORLD_HALF) / CELL_SIZE));
    const vx1 = Math.min(GRID_SIZE, Math.ceil((craterX + heliFloorR + 2 + WORLD_HALF) / CELL_SIZE));
    const vz0 = Math.max(0, Math.floor((craterZ - heliFloorR - 2 + WORLD_HALF) / CELL_SIZE));
    const vz1 = Math.min(GRID_SIZE, Math.ceil((craterZ + heliFloorR + 2 + WORLD_HALF) / CELL_SIZE));
    for (let vz = vz0; vz <= vz1; vz++) {
      for (let vx = vx0; vx <= vx1; vx++) {
        const wx = (vx - GRID_SIZE / 2) * CELL_SIZE;
        const wz = (vz - GRID_SIZE / 2) * CELL_SIZE;
        const dc = Math.hypot(wx - craterX, wz - craterZ);
        if (dc > heliFloorR + 2) continue;
        const idx = vz * V + vx;
        const t = Math.max(0, Math.min(1, (dc - heliFloorR) / 2));
        heightGrid[idx] = heliFloorY + (Math.max(heightGrid[idx], heliFloorY) - heliFloorY) * t * t * (3 - 2 * t);
      }
    }
  }
  const heliYaw = 0.52;
  const tailX = craterX - 9.6;
  const tailZ = craterZ + 4.3;
  const helicopterWreck = {
    modelId: 'ah64d',
    x: craterX,
    y: Number(heliFloorY.toFixed(3)),
    z: craterZ,
    yaw: heliYaw,
    tailX,
    tailY: Number(getTerrainHeightAt(tailX, tailZ).toFixed(3)),
    tailZ,
    tailYaw: 1.18,
    atmosphereRadius: 45.0,
    // Dos militares caídos a un costado del fuselaje (iban dentro): [lateral, adelante] respecto al helicóptero y rumbo
    fallen: [
      [-4.0, 2.5, 2.3],
      [-4.5, -1.5, -0.9]
    ].map(([ox, oz, yaw]) => {
      const x = craterX + ox * Math.cos(heliYaw) + oz * Math.sin(heliYaw);
      const z = craterZ - ox * Math.sin(heliYaw) + oz * Math.cos(heliYaw);
      return { x: Number(x.toFixed(3)), y: Number(getTerrainHeightAt(x, z).toFixed(3)), z: Number(z.toFixed(3)), yaw };
    })
  };
  exclusion.register(helicopterWreck.x, helicopterWreck.z, 9.5);
  exclusion.register(helicopterWreck.tailX, helicopterWreck.tailZ, 6.5);
  // Colliders físicos suaves alineados con el AH-64D Apache (escala 2.15x): cobertura sólida en fuselaje, EFABs,
  // morro con M230/TADS, ala izquierda con Hydra/Hellfire, botalón de cola y resto de ala derecha sin atrapar al jugador
  const hSin = Math.sin(helicopterWreck.yaw);
  const hCos = Math.cos(helicopterWreck.yaw);
  const hRightX = hCos;
  const hRightZ = -hSin;
  for (const [lzOff, rad, topH] of [
    [5.10, 0.92, 1.75],
    [3.55, 1.24, 2.25],
    [1.80, 1.48, 2.75],
    [0.10, 1.56, 3.05],
    [-1.65, 1.32, 2.55]
  ]) {
    colliders.addCylinder(
      helicopterWreck.x + hSin * lzOff,
      helicopterWreck.z + hCos * lzOff,
      rad,
      helicopterWreck.y - 0.5,
      helicopterWreck.y + topH,
      'heli_hull'
    );
  }
  // Ala embrionaria izquierda (+X local) con lanzacohetes Hydra-70
  for (const [latOff, wRad, wTop] of [
    [1.85, 0.88, 1.95],
    [3.05, 0.82, 1.75]
  ]) {
    colliders.addCylinder(
      helicopterWreck.x + hRightX * latOff + hSin * 0.3,
      helicopterWreck.z + hRightZ * latOff + hCos * 0.3,
      wRad,
      helicopterWreck.y - 0.4,
      helicopterWreck.y + wTop,
      'heli_wing'
    );
  }
  // Botalón de cola partido + estabilizador vertical + fragmentos mayores en el borde del cráter
  const tSin = Math.sin(helicopterWreck.tailYaw);
  const tCos = Math.cos(helicopterWreck.tailYaw);
  for (const [tlOff, tRad, tTop] of [
    [-2.10, 0.78, 2.25],
    [-0.70, 0.72, 1.65],
    [0.75, 0.76, 1.55],
    [2.05, 0.82, 1.50]
  ]) {
    colliders.addCylinder(
      helicopterWreck.tailX + tSin * tlOff,
      helicopterWreck.tailZ + tCos * tlOff,
      tRad,
      helicopterWreck.tailY - 0.4,
      helicopterWreck.tailY + tTop,
      'heli_tail'
    );
  }
  // Fragmento de ala derecha arrancada (+4.35, +1.95) y capó de turbina (-3.55, -2.65) como cobertura baja
  colliders.addCylinder(
    helicopterWreck.x + 4.35,
    helicopterWreck.z + 1.95,
    1.15,
    helicopterWreck.y - 0.3,
    helicopterWreck.y + 1.15,
    'heli_debris'
  );
  colliders.addCylinder(
    helicopterWreck.x - 3.55,
    helicopterWreck.z - 2.65,
    0.95,
    helicopterWreck.y - 0.3,
    helicopterWreck.y + 0.95,
    'heli_debris'
  );
  addLootSpawn(helicopterWreck.x + 0.6, helicopterWreck.y + 0.05, helicopterWreck.z + 2.4, 'rifle', true);
  addLootSpawn(helicopterWreck.x - 2.4, helicopterWreck.y + 0.05, helicopterWreck.z - 2.2, 'medkit', true);
  addLootSpawn(helicopterWreck.tailX + 1.2, helicopterWreck.tailY + 0.05, helicopterWreck.tailZ + 1.5, 'ammo', true);


  // Edificaciones de época (GLB del repo CocoraStrike) alrededor de los POIs, con colisión de caja
  const eraStructures = placeEraStructures(ctx);
  // Casas de Salento destructibles por fragmentos (destructibleHouses.js), con puerta y ventanas Meshy
  const destructibleHouses = placeDestructibleHouses(ctx);

  // Actualizar acantilados rocosos por pendiente tras todas las nivelaciones de terrazas y cuevas
  for (let gz = 0; gz < GRID_SIZE; gz++) {
    for (let gx = 0; gx < GRID_SIZE; gx++) {
      const h00 = heightGrid[gz * V + gx];
      const h10 = heightGrid[gz * V + (gx + 1)];
      const h01 = heightGrid[(gz + 1) * V + gx];
      const slope = Math.hypot(h10 - h00, h01 - h00) / CELL_SIZE;

      if (slope > 0.68 && h00 > WATER_LEVEL + 1.0 && surfaceGrid[gz * V + gx] !== SURFACE.CAVE_ROCK) {
        surfaceGrid[gz * V + gx] = SURFACE.ROCK_CLIFF;
      }
      surfaceHeights[gz * GRID_SIZE + gx] = Math.max(1, Math.min(255, Math.round(h00)));
    }
  }


  return {
    eraStructures,
    destructibleHouses,
    evaluateBridgeHeight,
    cocoraMonument,
    helicopterWreck,
    christmasTree,
    craterX,
    craterZ,
    craterInnerR,
    blastCrater
  };
}
