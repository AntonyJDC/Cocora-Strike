// server/nav/navGeometry.js
// Geometría de entrada de la malla de navegación de los bots (Recast): la misma colisión que el mundo Rapier
// (shared/physics/rapierWorld.js) en forma de triángulos: terreno, mallas de las edificaciones de época y las
// cajas/cilindros del mapa.
// Puertas y ventanas NO entran: los bots abren puertas y rompen ventanas al pasar.

import { buildTerrainTriangles, getEraCollisionMesh } from '../../shared/mapData.js';

/** Configuración de Recast (metros convertidos a celdas en buildNavConfig). */
export const NAV_AGENT = Object.freeze({
  radius: 0.4,
  height: 1.75,
  maxClimb: 0.55,
  maxSlopeDeg: 48,
  cellSize: 0.4,
  cellHeight: 0.2,
  tileSize: 64
});

export function buildNavConfig(agent = NAV_AGENT) {
  const cs = agent.cellSize;
  const ch = agent.cellHeight;
  return {
    cs,
    ch,
    tileSize: agent.tileSize,
    walkableSlopeAngle: agent.maxSlopeDeg,
    walkableHeight: Math.ceil(agent.height / ch),
    // Hacia arriba: con 0.4 m Recast descartaba las escaleras de 34° (en una rampa los vecinos difieren ~0.54 m)
    walkableClimb: Math.ceil(agent.maxClimb / ch),
    walkableRadius: Math.ceil(agent.radius / cs),
    maxEdgeLen: Math.round(12 / cs),
    maxSimplificationError: 1.3,
    minRegionArea: 8,
    mergeRegionArea: 20,
    maxVertsPerPoly: 6,
    detailSampleDist: 6,
    detailSampleMaxError: 1
  };
}

/**
 * Por defecto las edificaciones de época entran con sus CAJAS de colisión (las que usa el movimiento), no con la
 * malla de triángulos de Rapier (la de los disparos): si la navegación y el movimiento usan geometrías distintas,
 * la ruta lleva por donde el bot no puede pasar (se atascaban encima de techos y balcones).
 */
const NO_ERA_MESH = () => null;
export { getEraCollisionMesh as eraTriangleMesh };

// Caja como 10 triángulos (sin la cara de abajo), normales hacia fuera
const BOX_TRIS = [4, 7, 6, 4, 6, 5, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];

/**
 * @param {any} map mapa generado (generateCocoraMap)
 * @param {(key: string) => {positions: ArrayLike<number>, indices: ArrayLike<number>} | null} [eraMesh]
 * @returns {{ positions: Float32Array, indices: Uint32Array, stats: { terrainTris: number, eraTris: number, boxes: number } }}
 */
export function buildNavGeometry(map, eraMesh = NO_ERA_MESH) {
  const terrain = buildTerrainTriangles(map.heightGrid);
  const eras = map.eraStructures || [];
  const cols = map.colliders.allColliders;

  // Primero se cuenta para reservar una sola vez
  const meshes = [];
  let vCount = terrain.positions.length / 3;
  let iCount = terrain.indices.length;
  const meshed = new Set();
  for (let i = 0; i < eras.length; i++) {
    const m = eraMesh(eras[i].key);
    if (!m) continue;
    meshed.add(i);
    meshes.push([eras[i], m]);
    vCount += m.positions.length / 3;
    iCount += m.indices.length;
  }
  const boxes = [];
  for (const col of cols) {
    if (col.tag === 'door' || col.tag === 'window') continue;
    if (col.tag === 'era_structure' && meshed.has(col.meta?.era)) continue;
    if (col.type === 'box') {
      if (col.maxX > col.minX && col.maxY > col.minY && col.maxZ > col.minZ) boxes.push([col.minX, col.minY, col.minZ, col.maxX, col.maxY, col.maxZ]);
    } else if (col.r > 0 && col.maxY > col.minY) {
      boxes.push([col.x - col.r, col.minY, col.z - col.r, col.x + col.r, col.maxY, col.z + col.r]);
    }
  }
  vCount += boxes.length * 8;
  iCount += boxes.length * BOX_TRIS.length;
  const positions = new Float32Array(vCount * 3);
  const indices = new Uint32Array(iCount);
  positions.set(terrain.positions, 0);
  indices.set(terrain.indices, 0);
  let vp = terrain.positions.length;
  let ip = terrain.indices.length;
  let eraTris = 0;

  for (const [e, m] of meshes) {
    const base = vp / 3;
    const c = Math.cos(e.rotY);
    const s = Math.sin(e.rotY);
    for (let k = 0; k < m.positions.length; k += 3) {
      const x = m.positions[k];
      const z = m.positions[k + 2];
      // Misma rotación que el colisionador Rapier (cuaternión de yaw rotY)
      positions[vp++] = e.x + x * c + z * s;
      positions[vp++] = e.y + m.positions[k + 1];
      positions[vp++] = e.z - x * s + z * c;
    }
    for (let k = 0; k < m.indices.length; k++) indices[ip++] = base + m.indices[k];
    eraTris += m.indices.length / 3;
  }

  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const base = vp / 3;
    for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]) {
      positions[vp++] = x;
      positions[vp++] = y;
      positions[vp++] = z;
    }
    for (let k = 0; k < BOX_TRIS.length; k++) indices[ip++] = base + BOX_TRIS[k];
  }

  return { positions, indices, stats: { terrainTris: terrain.indices.length / 3, eraTris, boxes: boxes.length } };
}
