// shared/physics/rapierWorld.js
// Mundo de colisión con Rapier (Rust -> WebAssembly, build determinista entre plataformas) construido desde el mapa.
// Lo usan el servidor y el cliente para las consultas (raycasts de disparos, visión de bots y fauna, cámara...),
// con la MISMA geometría en ambos lados:
//  - terreno: heightfield de Rapier, con la misma triangulación que getTerrainHeightAt (no una marcha por pasos)
//  - cajas y cilindros del mapa (muros, techos, puertas, ventanas, troncos...), con su objeto original asociado
//  - edificaciones de época: la malla REAL del GLB que dibuja el cliente (antes, una caja maciza del tamaño del modelo)
//
// Solo consultas: el movimiento usa las cajas del proxy de cada edificación (shared/physics/collisionProxy.js), que
// están en el mapa desde su generación, así que servidor y cliente se mueven igual con o sin Rapier.
// Si Rapier no se inicializó, attachPhysicsWorld no hace nada y raycast.js usa la implementación anterior.
// @ts-check

import { GRID_SIZE, CELL_SIZE } from '../config.js';
import { ERA_STRUCTURE_MODELS } from '../map/eraStructures.js';
import { BRIDGE_SECTIONS, bridgeSectionOfX } from '../map/bridges.js';
import { readGlbTriangles, normalizeLikeCocoraTemplate, simplifyForCollision, ensureGlbDecoder } from './glbMesh.js';

/** Tamaño de celda (m) para simplificar las mallas de colisión de las edificaciones GLB. */
export const ERA_COLLISION_CELL = 0.12;

/** Globales de Node y del navegador (shared/ se verifica solo con la librería estándar de ES). */
const host = /** @type {any} */ (globalThis);
const nowMs = () => (host.performance ? host.performance.now() : Date.now());

/** @type {any} */
let RAPIER = null;
/** @type {Promise<any> | null} */
let initPromise = null;
/** key de edificación -> malla normalizada (espacio del modelo, como lo dibuja el cliente) */
const eraMeshes = new Map();

// Red de seguridad: si un mapa se descarta sin dispose(), liberar su memoria WASM cuando el GC lo recoja
const finalizer = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry((/** @type {any} */ world) => {
    try {
      world.free();
    } catch {
      // ya liberado
    }
  })
  : null;

/**
 * Carga el motor (una sola vez) y las mallas de colisión de las edificaciones.
 * @param {{ loadAsset?: (relativePath: string) => Promise<ArrayBuffer | Uint8Array> }} [options]
 *   loadAsset recibe rutas relativas a client/assets/models (p. ej. 'structures/church.glb')
 */
export function initPhysicsEngine(options = {}) {
  if (!initPromise) {
    initPromise = (async () => {
      const mod = await import('@dimforge/rapier3d-deterministic-compat');
      const R = mod.default ?? mod;
      await R.init();
      if (options.loadAsset) {
        await ensureGlbDecoder(); // los GLB van comprimidos con meshopt (glTF-Transform)
        await Promise.all(
          Object.entries(ERA_STRUCTURE_MODELS).map(async ([key, spec]) => {
            try {
              const data = await options.loadAsset(`structures/${key}.glb`);
              const mesh = normalizeLikeCocoraTemplate(readGlbTriangles(data), spec.size);
              eraMeshes.set(key, simplifyForCollision(mesh, ERA_COLLISION_CELL));
            } catch (err) {
              // Sin la malla se conserva la caja de colisión de siempre para esa edificación
              host.console?.warn(`[physics] sin malla de colisión para ${key}:`, err?.message || err);
            }
          })
        );
      }
      RAPIER = R;
      return R;
    })();
  }
  return initPromise;
}

/** @param {string} key */
export function getEraCollisionMesh(key) {
  return eraMeshes.get(key) || null;
}

/**
 * Alturas del terreno en el orden que espera ColliderDesc.heightfield (matriz por columnas). Con este orden la
 * triangulación de Rapier coincide con getTerrainHeightAt (verificado en test/rapierWorld.test.js).
 * @param {ArrayLike<number>} heightGrid rejilla (GRID_SIZE+1)^2 por filas en Z
 */
export function buildTerrainHeightfield(heightGrid) {
  const V = GRID_SIZE + 1;
  const heights = new Float32Array(V * V);
  for (let i = 0; i < V; i++) {
    for (let j = 0; j < V; j++) heights[i * V + j] = heightGrid[j * V + i];
  }
  return heights;
}

/**
 * Triángulos del terreno con la misma partición que getTerrainHeightAt: cada celda se divide por la diagonal
 * (gx+1, gz)-(gx, gz+1) en (00, 10, 01) y (11, 01, 10). (Referencia para pruebas; el mundo usa el heightfield.)
 * @param {ArrayLike<number>} heightGrid
 */
export function buildTerrainTriangles(heightGrid) {
  const V = GRID_SIZE + 1;
  const positions = new Float32Array(V * V * 3);
  for (let vz = 0; vz < V; vz++) {
    for (let vx = 0; vx < V; vx++) {
      const i = (vz * V + vx) * 3;
      positions[i] = (vx - GRID_SIZE / 2) * CELL_SIZE;
      positions[i + 1] = heightGrid[vz * V + vx];
      positions[i + 2] = (vz - GRID_SIZE / 2) * CELL_SIZE;
    }
  }
  const indices = new Uint32Array(GRID_SIZE * GRID_SIZE * 6);
  let k = 0;
  for (let gz = 0; gz < GRID_SIZE; gz++) {
    for (let gx = 0; gx < GRID_SIZE; gx++) {
      const i00 = gz * V + gx;
      const i10 = i00 + 1;
      const i01 = i00 + V;
      const i11 = i01 + 1;
      indices[k++] = i00; indices[k++] = i01; indices[k++] = i10;
      indices[k++] = i11; indices[k++] = i10; indices[k++] = i01;
    }
  }
  return { positions, indices };
}

/**
 * Crea el mundo Rapier del mapa y lo deja en map.physics (libera el anterior si lo había).
 * No hace nada si el motor no está inicializado.
 * @param {any} map resultado de generateCocoraMap
 * @returns {any} map.physics o null
 */
export function attachPhysicsWorld(map) {
  const steps = attachPhysicsWorldSteps(map);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/**
 * attachPhysicsWorld por pasos (generador): el servidor cede el hilo entre ellos al armar el mapa siguiente en la sala. Quien
 * lo deje a medias llama a su return(): el mundo empezado se libera (la memoria de Rapier no la recoge nadie).
 */
export function* attachPhysicsWorldSteps(map) {
  if (!RAPIER || !map) return null;
  disposePhysicsWorld(map);
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  try {
    return yield* buildPhysicsSteps(map, RAPIER, world);
  } finally {
    if (!map.physics) world.free();
  }
}

/** Llena el mundo con el mapa y lo deja en map.physics. */
function* buildPhysicsSteps(map, R, world) {
  const t0 = nowMs();
  /** @type {Map<number, any>} handle del colisionador Rapier -> colisionador original del mapa (o null) */
  const original = new Map();
  let triangles = 0;

  // Terreno (heightfield centrado en el origen: cubre -WORLD_HALF..WORLD_HALF)
  const terrainCol = world.createCollider(
    R.ColliderDesc.heightfield(GRID_SIZE, GRID_SIZE, buildTerrainHeightfield(map.heightGrid), {
      x: GRID_SIZE * CELL_SIZE,
      y: 1,
      z: GRID_SIZE * CELL_SIZE
    })
  );
  original.set(terrainCol.handle, null);
  triangles += GRID_SIZE * GRID_SIZE * 2;
  yield;

  // Edificaciones de época: malla real. Sus cajas de movimiento (meta.era) no se añaden a Rapier; un impacto
  // devuelve un colisionador representativo con el mismo tag.
  const all = map.colliders.allColliders;
  const meshedEras = new Set();
  const eras = map.eraStructures || [];
  for (let i = 0; i < eras.length; i++) {
    const e = eras[i];
    const mesh = eraMeshes.get(e.key);
    if (!mesh) continue;
    const half = e.rotY * 0.5;
    // Puentes: una malla por tramo destructible (shared/map/bridges.js); al caer un tramo se apaga la suya
    if (e.bridge !== undefined) {
      const bySection = Array.from({ length: BRIDGE_SECTIONS }, () => []);
      const P = mesh.positions;
      const I = mesh.indices;
      for (let t = 0; t < I.length; t += 3) {
        const cx = (P[I[t] * 3] + P[I[t + 1] * 3] + P[I[t + 2] * 3]) / 3;
        bySection[bridgeSectionOfX(0, e.w, cx)].push(I[t], I[t + 1], I[t + 2]);
      }
      const entries = [];
      bySection.forEach((idx, k) => {
        if (!idx.length) {
          entries.push(null);
          return;
        }
        const c = world.createCollider(
          R.ColliderDesc.trimesh(mesh.positions, new Uint32Array(idx)).setTranslation(e.x, e.y, e.z).setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) })
        );
        const entry = { type: 'mesh', tag: 'era_structure', enabled: true, meta: { era: i, key: e.key, bridge: e.bridge, section: k } };
        original.set(c.handle, entry);
        entries.push(entry);
      });
      (map.bridgeRapier ??= new Map()).set(e.bridge, entries);
      meshedEras.add(i);
      triangles += mesh.indices.length / 3;
      continue;
    }
    const desc = R.ColliderDesc.trimesh(mesh.positions, mesh.indices)
      .setTranslation(e.x, e.y, e.z)
      .setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) });
    const c = world.createCollider(desc);
    yield;
    original.set(c.handle, { type: 'mesh', tag: 'era_structure', enabled: true, meta: { era: i, key: e.key } });
    meshedEras.add(i);
    triangles += mesh.indices.length / 3;
  }

  // Cajas y cilindros
  for (let i = 0; i < all.length; i++) {
    if (i % 2000 === 1999) yield;
    const col = all[i];
    if (col.tag === 'era_structure' && meshedEras.has(col.meta?.era)) continue;
    let desc;
    if (col.type === 'box') {
      const hx = (col.maxX - col.minX) * 0.5;
      const hy = (col.maxY - col.minY) * 0.5;
      const hz = (col.maxZ - col.minZ) * 0.5;
      if (!(hx > 0 && hy > 0 && hz > 0)) continue;
      desc = R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(col.minX + hx, col.minY + hy, col.minZ + hz);
    } else {
      const hh = (col.maxY - col.minY) * 0.5;
      if (!(hh > 0 && col.r > 0)) continue;
      desc = R.ColliderDesc.cylinder(hh, col.r).setTranslation(col.x, col.minY + hh, col.z);
    }
    const c = world.createCollider(desc);
    original.set(c.handle, col);
  }

  yield;
  // Sin cuerpos dinámicos: un paso actualiza la estructura de aceleración de las consultas
  world.step();

  const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
  // Puertas y ventanas se desactivan cambiando col.enabled en el colisionador original: se respeta en cada consulta
  const enabledFilter = (/** @type {any} */ collider) => {
    const col = original.get(collider.handle);
    return !col || col.enabled !== false;
  };
  const hitOut = { t: 0, collider: null };
  const normalOut = { t: 0, nx: 0, ny: 1, nz: 0 };

  const physics = {
    engine: 'rapier',
    world,
    stats: {
      colliders: original.size,
      triangles,
      eraMeshes: meshedEras.size,
      buildMs: nowMs() - t0
    },
    /**
     * Primer impacto del rayo (dirección normalizada) hasta maxDist. Devuelve un objeto reutilizado
     * { t, collider } o null. collider es el colisionador original del mapa (null para el terreno).
     */
    raycast(ox, oy, oz, dx, dy, dz, maxDist) {
      ray.origin.x = ox;
      ray.origin.y = oy;
      ray.origin.z = oz;
      ray.dir.x = dx;
      ray.dir.y = dy;
      ray.dir.z = dz;
      const hit = world.castRay(ray, maxDist, true, undefined, undefined, undefined, undefined, enabledFilter);
      if (!hit) return null;
      hitOut.t = hit.timeOfImpact;
      hitOut.collider = original.get(hit.collider.handle) ?? null;
      return hitOut;
    },
    /**
     * Como raycast pero con la normal de la superficie: objeto reutilizado { t, nx, ny, nz } o null.
     * (Granadas: rebote sobre terreno, mallas GLB y cajas; las puertas abiertas no cuentan.)
     */
    raycastNormal(ox, oy, oz, dx, dy, dz, maxDist) {
      ray.origin.x = ox;
      ray.origin.y = oy;
      ray.origin.z = oz;
      ray.dir.x = dx;
      ray.dir.y = dy;
      ray.dir.z = dz;
      const hit = world.castRayAndGetNormal(ray, maxDist, true, undefined, undefined, undefined, undefined, enabledFilter);
      if (!hit) return null;
      normalOut.t = hit.timeOfImpact;
      normalOut.nx = hit.normal.x;
      normalOut.ny = hit.normal.y;
      normalOut.nz = hit.normal.z;
      return normalOut;
    },
    dispose() {
      if (!physics.world) return;
      finalizer?.unregister(physics);
      physics.world.free();
      physics.world = null;
    }
  };
  finalizer?.register(map, world, physics);
  map.physics = physics;
  return physics;
}

/** Libera la memoria WASM del mundo de un mapa (llamar al descartar el mapa). */
export function disposePhysicsWorld(map) {
  if (map?.physics) {
    map.physics.dispose();
    map.physics = null;
  }
}
