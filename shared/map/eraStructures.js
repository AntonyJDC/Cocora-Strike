// shared/map/eraStructures.js
// Edificaciones de época del repo CocoraStrike (modelos GLB en client/assets/models/structures) colocadas de forma
// determinista alrededor de los Puntos de Interés. La colisión para moverse son las cajas del proxy generado desde
// el GLB (shared/map/eraCollisionProxy.data.js, ver shared/physics/collisionProxy.js): siguen la forma real del
// modelo (porches, aleros, huecos). Si un modelo no tiene proxy se usa una caja del tamaño del modelo.
// Las balas usan la malla exacta con Rapier (shared/physics/rapierWorld.js).
// Cliente y servidor ejecutan este mismo código con la misma semilla, así que la física coincide.
// @ts-check

import { ERA_COLLISION_PROXY } from './eraCollisionProxy.data.js';
import { placeCollisionProxy } from '../physics/collisionProxy.js';
import { addOrientedBox } from './orientedBox.js';
import { CASAS_3D } from './casas3d.data.js';
import { PUENTES_3D } from './puentes3d.data.js';
import { bridgeSectionCuts } from './bridges.js';
import { EVENTOS_3D } from './eventos3d.data.js';

/** Alto final (m, del piso a la punta) de los modelos de evento: el árbol de Navidad mide 100 m. */
export const EVENT_HEIGHTS = Object.freeze({ arbol_navidad: 100 });

/**
 * Modelos cuya colisión para moverse sale solo de algunas piezas (tools/build_collision_proxy.mjs), por nombre de nodo:
 * - solid: pisos que se vuelven cajas (plataformas, escalones de llegada), siempre enteros;
 * - ringRails: baranda circular (la de la copa): una pared delgada continua a su radio donde el modelo la tiene;
 * - rails: barandales y columnas que se vuelven cajas, menos las que quedan sobre un peldaño a la altura de la cabeza;
 * - treads: escaleras: cada peldaño (sus caras de pisar) se vuelve una caja orientada, y por fuera lleva baranda;
 * - cylinders: piezas que se vuelven una pila de cilindros por dentro de su silueta (follaje y tronco), sin tapar las
 *   escaleras;
 * - props: adornos sólidos (cajas), elegidos por el grupo del modelo al que pertenecen;
 * - roots: raíces: celdas de 1 m donde su parte de abajo queda cerca del piso del modelo (`roots` del proxy). El árbol entero daba ~186 000 cajas por las agujas, las luces y los adornos.
 */
export const ERA_PROXY_PARTS = Object.freeze({
  arbol_navidad: {
    solid: /^(Escalones_llegada_copa|Plataforma_copa|Plataforma_estrella|Anillo_paseo_copa|Borde_plataforma_copa|Borde_anillo_copa|Tablones_plataforma)/,
    // Barandales, la columna de la cima y el paseo alrededor de la copa (anillo, sus bordes y los tablones): cajas,
    // salvo encima de los peldaños a la altura de la cabeza (por ahí suben las escaleras)
    rails: /^Tronco_cima/,
    // Baranda de la copa (barras delgadas que la colisión por cubos atrapaba a medias): una pared delgada continua a su
    // radio, tramo a tramo, donde el modelo tiene baranda
    ringRails: /^Barandal_copa$/,
    // Adornos de la copa que no se atraviesan: Papá Noel, los regalos, el letrero, la corona, los bastones, las bancas y
    // las mesas (por grupo del modelo: sus piezas tienen otros nombres)
    props: /^(Papa_Noel|Regalo_\d|Letrero_|Corona_copa|Lazo_corona|Baston_caramelo|Banco_\d|Mesa_\d)/,
    // Peldaños de las escaleras en espiral: una caja orientada por peldaño, con baranda por fuera
    treads: /^Escalera_raiz/,
    cylinders: /^(Nucleo_Follaje|Tronco_central)/,
    // Raíces: dónde bajan cerca del piso (shared/map/buildings.js levanta ahí la tierra para que salgan de ella)
    roots: /^Raices$/
  }
});

/** Grosor máximo (m) de una caja de los modelos de ERA_PROXY_PARTS (plataformas) para pisarla. */
const PARTS_WALKABLE_THICKNESS = 1.2;
/** Grosor máximo (m) de una caja del proxy para tratarla como superficie transitable (piso, porche, techo). */
const PROXY_WALKABLE_THICKNESS = 0.6;

import { WATER_LEVEL } from '../config.js';

/**
 * Proporciones (x, y, z) de cada modelo tal como vienen en el GLB y su lado mayor objetivo en metros.
 * El cliente escala el modelo con la misma regla (lado mayor = size), así que la caja coincide con lo dibujado.
 */
/** Edificaciones a las que se puede trepar (salto sobre obstáculos) y quedarse encima: barriles y refugio. */
export const CLIMBABLE_ERA_KEYS = new Set(['barrels', 'camp_shelter']);

export const ERA_STRUCTURE_MODELS = Object.freeze({
  tienda: { dims: [0.95, 0.55, 0.95], size: 9 },
  church: { dims: [2.0, 1.63, 1.53], size: 15 },
  finca_1f: { dims: [0.95, 0.6, 0.95], size: 11 },
  lab_shack: { dims: [0.95, 0.6, 0.91], size: 7 },
  outpost: { dims: [0.96, 0.86, 0.96], size: 8 },
  warehouse: { dims: [0.96, 0.59, 0.92], size: 13 },
  rural_house: { dims: [0.96, 0.86, 0.79], size: 9 },
  lumber_house: { dims: [0.95, 0.63, 0.89], size: 9 },
  camp_shelter: { dims: [0.93, 0.7, 0.95], size: 6 },
  andean_ruins: { dims: [0.96, 0.51, 0.31], size: 12 },
  barrels: { dims: [0.95, 0.48, 0.77], size: 2.6 },
  colonial_villa: { dims: [10.5, 6.081, 9.469], size: 10.5 },
  stone_cottage: { dims: [8.199, 8.261, 8.6], size: 8.6 },
  hacienda_courtyard: { dims: [12.0, 4.378, 6.917], size: 12.0 },
  terracotta_cottages: { dims: [13.5, 4.331, 5.884], size: 13.5 },
  colonial_park: { dims: [12.838, 2.157, 13.0], size: 13.0 },
  // Casas de "Modelos 3D/Elementos 3D/Casas 3D" (npm run casas): no se colocan aquí sino en destructibleHouses.js,
  // destructibles por fragmentos. Se registran solas desde shared/map/casas3d.data.js.
  ...Object.fromEntries(Object.entries(CASAS_3D).map(([key, c]) => [key, { dims: c.dims, size: Math.max(...c.dims) }])),
  // Puentes de "Modelos 3D/Elementos 3D/Puentes" (npm run puentes): los coloca shared/map/buildings.js en los cruces
  ...Object.fromEntries(Object.entries(PUENTES_3D).map(([key, c]) => [key, { dims: c.dims, size: Math.max(...c.dims) }])),
  // Decorado de eventos de "Modelos 3D/Elementos 3D/Evento Navidad" (npm run eventos): los coloca buildings.js
  ...Object.fromEntries(Object.entries(EVENTOS_3D).map(([key, c]) => {
    // Alto pedido del piso a la punta (el modelo puede tener raíces o follaje por debajo del piso: `ground`)
    const h = /** @type {Record<string, number>} */ (EVENT_HEIGHTS)[key];
    const above = c.dims[1] - (c.ground ?? 0);
    return [key, { dims: c.dims, size: Math.max(...c.dims) * (h ? h / above : 1), ground: c.ground ?? 0 }];
  })),
  // Modelos de CocoraStrikeUnity (tools/import_unity_assets.mjs)
  ruined_house: { dims: [0.95, 0.55, 0.94], size: 10 },
  uh1h_wreck: { dims: [0.96, 0.28, 0.19], size: 14 },
  ah64_wreck: { dims: [0.95, 0.27, 0.77], size: 15 },
  // Vehículos militares de Meshy, de decorado (tools/import_meshy_prop.mjs): lado mayor = largo real en metros
  blackhawk: { dims: [0.95, 0.268, 0.787], size: 17 }
});

/**
 * Huecos que se abren en la colisión de un modelo (coordenadas del modelo sin girar, desde su punto de
 * colocación: [x0, x1, y0, y1, z0, z1] en metros). La voxelización del proxy estrecha las aberturas hasta una celda
 * por lado: la puerta de la casa en ruinas quedaba en ~0,7 m y el jugador (0,76 m de ancho) no podía entrar.
 */
export const ERA_COLLISION_CARVES = Object.freeze({
  ruined_house: [[-0.2, 1.0, 0, 2.3, 3.3, 4.8]]
});

/** Caja local [x0,x1,y0,y1,z0,z1] girada por cuartos de vuelta como placeCollisionProxy, en coordenadas de mundo. */
function carveToWorld(c, p) {
  const q = ((Math.round(p.rotY / (Math.PI / 2)) % 4) + 4) % 4;
  const [x0, x1, y0, y1, z0, z1] = c;
  let minX, maxX, minZ, maxZ;
  if (q === 0) { minX = x0; maxX = x1; minZ = z0; maxZ = z1; }
  else if (q === 1) { minX = z0; maxX = z1; minZ = -x1; maxZ = -x0; }
  else if (q === 2) { minX = -x1; maxX = -x0; minZ = -z1; maxZ = -z0; }
  else { minX = -z1; maxX = -z0; minZ = x0; maxZ = x1; }
  return [p.x + minX, p.x + maxX, p.y + y0, p.y + y1, p.z + minZ, p.z + maxZ];
}

/**
 * Resta la caja `c` de la caja `b` (ambas [x0,x1,y0,y1,z0,z1]) y emite los trozos que quedan (hasta 6).
 * @param {number[]} b @param {number[]} c @param {(...a: number[]) => void} emit
 */
export function subtractBox(b, c, emit) {
  const y0 = b[2];
  const y1 = b[3];
  let [x0, x1, , , z0, z1] = b;
  if (c[1] <= x0 || c[0] >= x1 || c[3] <= y0 || c[2] >= y1 || c[5] <= z0 || c[4] >= z1) {
    emit(x0, x1, y0, y1, z0, z1);
    return;
  }
  if (c[0] > x0) { emit(x0, c[0], y0, y1, z0, z1); x0 = c[0]; }
  if (c[1] < x1) { emit(c[1], x1, y0, y1, z0, z1); x1 = c[1]; }
  if (c[4] > z0) { emit(x0, x1, y0, y1, z0, c[4]); z0 = c[4]; }
  if (c[5] < z1) { emit(x0, x1, y0, y1, c[5], z1); z1 = c[5]; }
  if (c[2] > y0) emit(x0, x1, y0, c[2], z0, z1);
  if (c[3] < y1) emit(x0, x1, c[3], y1, z0, z1);
}

/** Coloca el proxy de un modelo con sus huecos. */
function placeProxyWithCarves(key, proxy, placement, emitBox) {
  // Huecos fijos (ERA_COLLISION_CARVES) y los que calcula el horneado de la colisión (huecos de escalera del árbol)
  const fromProxy = [];
  for (let i = 0; i + 5 < (proxy.carves?.length || 0); i += 6) fromProxy.push(proxy.carves.slice(i, i + 6));
  const carves = [...(ERA_COLLISION_CARVES[key] || []), ...fromProxy].map((c) => carveToWorld(c, placement));
  placeCollisionProxy(ERA_COLLISION_PROXY, proxy.boxes, placement, (x0, x1, y0, y1, z0, z1) => {
    let pieces = [[x0, x1, y0, y1, z0, z1]];
    for (const c of carves) {
      const next = [];
      for (const b of pieces) subtractBox(b, c, (...a) => next.push(a));
      pieces = next;
    }
    for (const b of pieces) emitBox(b[0], b[1], b[2], b[3], b[4], b[5]);
  });
}

/**
 * Cilindros del proxy (follaje y tronco de ERA_PROXY_PARTS): [cx, cz, y0, y1, r, ...] en el espacio del modelo, girados por
 * cuartos de vuelta como las cajas.
 * @param {{ cylinders?: number[] }} proxy
 * @param {{ x: number, y: number, z: number, rotY: number }} p
 * @param {(x: number, z: number, r: number, y0: number, y1: number) => void} emit
 */
function placeProxyCylinders(proxy, p, emit) {
  const c = proxy.cylinders;
  if (!c) return;
  const q = ((Math.round(p.rotY / (Math.PI / 2)) % 4) + 4) % 4;
  for (let i = 0; i < c.length; i += 5) {
    const lx = c[i];
    const lz = c[i + 1];
    const x = q === 0 ? lx : q === 1 ? lz : q === 2 ? -lx : -lz;
    const z = q === 0 ? lz : q === 1 ? -lx : q === 2 ? -lz : lx;
    emit(p.x + x, p.z + z, c[i + 4], p.y + c[i + 2], p.y + c[i + 3]);
  }
}

/** Alto (m) de la baranda de las escaleras del proxy y su grosor. */
const TREAD_RAIL_H = 1.1;
const TREAD_RAIL_HALF = 0.08;

/**
 * Peldaños del proxy (escaleras de ERA_PROXY_PARTS): [cx, cz, yaw, hx, hz, yTop, ...] en el espacio del modelo (el eje
 * local X es radial, hacia afuera). Emite la tabla del peldaño (transitable) y la baranda en su borde exterior.
 * @param {{ treads?: number[] }} proxy
 * @param {{ x: number, y: number, z: number, rotY: number }} p
 * @param {(x: number, z: number, yaw: number, hx: number, hz: number, y0: number, y1: number, walkable: boolean) => void} emit
 */
function placeProxyTreads(proxy, p, emit) {
  const t = proxy.treads;
  if (!t) return;
  const q = ((Math.round(p.rotY / (Math.PI / 2)) % 4) + 4) % 4;
  const rot = (lx, lz) => [q === 0 ? lx : q === 1 ? lz : q === 2 ? -lx : -lz, q === 0 ? lz : q === 1 ? -lx : q === 2 ? -lz : lx];
  // El primer metro de las escaleras va sin baranda: se sube por el costado desde el piso
  let lowest = Infinity;
  for (let i = 5; i < t.length; i += 6) lowest = Math.min(lowest, t[i]);
  for (let i = 0; i < t.length; i += 6) {
    const [x, z] = rot(t[i], t[i + 1]);
    const yaw = t[i + 2] + q * (Math.PI / 2);
    const hx = t[i + 3];
    const hz = t[i + 4];
    const top = p.y + t[i + 5];
    emit(p.x + x, p.z + z, yaw, hx, hz, top - 0.3, top, true);
    if (t[i + 5] < lowest + 1) continue;
    // Baranda: en el borde exterior del peldaño (el eje local X apunta a (cos yaw, -sin yaw))
    const ox = Math.cos(yaw) * (hx + TREAD_RAIL_HALF);
    const oz = -Math.sin(yaw) * (hx + TREAD_RAIL_HALF);
    emit(p.x + x + ox, p.z + z + oz, yaw, TREAD_RAIL_HALF, hz, top, top + TREAD_RAIL_H, false);
  }
}

/**
 * Botín que acompaña a cada edificación de época (antes ninguna tenía): [tipo preferido, lado]. Se coloca pegado al
 * borde de la caja del modelo (a ras del suelo de la parcela nivelada), nunca dentro de sus cajas de colisión.
 */
const ERA_LOOT = Object.freeze({
  camp_shelter: 'bandage',
  andean_ruins: 'revolver',
  ah64_wreck: 'ammo',
  uh1h_wreck: 'ammo',
  colonial_park: 'medkit',
  blackhawk: 'ammo'
});

/**
 * Qué edificaciones van junto a cada POI (por orden de preferencia).
 * @type {Array<[string, string[]]>}
 */
const PLAN = [
  ['salento', ['colonial_park']],
  ['fincaOcaso', ['barrels']],
  ['fincaPalma', ['barrels']],
  ['lumberCamp', ['camp_shelter']],
  ['bodegaRio', ['barrels']],
  ['mountainRuins', ['andean_ruins']],
  ['mirador', ['camp_shelter']],
  // Helicópteros de la beta de Unity junto a los puestos militares (cobertura y punto de referencia)
  ['puestoNorte', ['ah64_wreck']],
  ['puestoSur', ['uh1h_wreck']],
  // Vehículos militares de decorado (al final: no mueven lo que ya se colocaba antes con la misma semilla)
  ['mirador', ['blackhawk']]
];

/**
 * Medidas en metros de la caja del modelo (ancho X, alto, fondo Z) sin girar.
 * @param {string} key
 */
export function eraStructureSize(key) {
  const m = ERA_STRUCTURE_MODELS[key];
  const s = m.size / Math.max(m.dims[0], m.dims[1], m.dims[2]);
  return { w: m.dims[0] * s, h: m.dims[1] * s, d: m.dims[2] * s };
}

/**
 * Coloca las edificaciones: busca en anillos alrededor de cada POI un sitio libre (registro de exclusión), poco
 * inclinado y fuera del agua; nivela la parcela y registra la colisión de caja.
 * @param {any} ctx contexto de buildStructures (colliders, exclusion, levelRectPlatform, getTerrainHeightAt, rng, POIs)
 * @returns {Array<{ key: string, x: number, y: number, z: number, rotY: number, w: number, h: number, d: number }>}
 */
export function placeEraStructures(ctx) {
  const { colliders, exclusion, levelRectPlatform, getTerrainHeightAt } = ctx;
  const out = [];
  let seed = (ctx.seed ?? 1) * 2654435761 >>> 0;
  const rng = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Colocaciones fijas (p. ej. las casas en ruinas de buildings.js): el sitio ya está nivelado y reservado
  for (const f of ctx.fixedEraStructures || []) {
    const { w, h, d } = eraStructureSize(f.key);
    const meta = { era: out.length, key: f.key };
    const proxy = ERA_COLLISION_PROXY.models[f.key];
    if (proxy) {
      // Modelos de ERA_PROXY_PARTS (árbol de Navidad): solo trae pisos y barandas, así que sus losas de hasta
      // PARTS_WALKABLE_THICKNESS m (la plataforma de la copa: 0,6 m) también se pisan
      const walkMax = f.key in ERA_PROXY_PARTS ? PARTS_WALKABLE_THICKNESS : PROXY_WALKABLE_THICKNESS;
      // Puentes: cada caja se corta en los bordes de los tramos destructibles y lleva su tramo en meta
      const cuts = f.bridge !== undefined ? bridgeSectionCuts(f.x, w) : null;
      placeProxyWithCarves(f.key, proxy, { x: f.x, y: f.y, z: f.z, rotY: f.rotY }, (x0, x1, y0, y1, z0, z1) => {
        const walk = y1 - y0 <= walkMax;
        if (!cuts) {
          colliders.addBox(x0, x1, y0, y1, z0, z1, walk, 'era_structure', meta, true);
          return;
        }
        for (let k = 0; k < cuts.length - 1; k++) {
          const a = Math.max(x0, k === 0 ? -Infinity : cuts[k]);
          const b = Math.min(x1, k === cuts.length - 2 ? Infinity : cuts[k + 1]);
          if (b - a < 1e-6) continue;
          colliders.addBox(a, b, y0, y1, z0, z1, walk, 'era_structure', { ...meta, bridge: f.bridge, section: k }, true);
        }
      });
      placeProxyCylinders(proxy, f, (x, z, r, y0, y1) => colliders.addCylinder(x, z, r, y0, y1, 'era_structure', meta));
      placeProxyTreads(proxy, f, (x, z, yaw, hx, hz, y0, y1, walkable) => {
        for (const c of addOrientedBox(colliders, x, z, hx, hz, yaw, y0, y1, walkable, 'era_structure')) c.meta = meta;
      });
      // Baranda de la copa: [cx, cz, yaw, hx, hz, y0, y1, ...] (ver ERA_PROXY_PARTS.ringRails)
      const walls = proxy.walls || [];
      for (let i = 0; i + 6 < walls.length; i += 7) {
        const q = ((Math.round(f.rotY / (Math.PI / 2)) % 4) + 4) % 4;
        const lx = walls[i];
        const lz = walls[i + 1];
        const x = q === 0 ? lx : q === 1 ? lz : q === 2 ? -lx : -lz;
        const z = q === 0 ? lz : q === 1 ? -lx : q === 2 ? -lz : lx;
        for (const c of addOrientedBox(colliders, f.x + x, f.z + z, walls[i + 3], walls[i + 4], walls[i + 2] + q * (Math.PI / 2), f.y + walls[i + 5], f.y + walls[i + 6], false, 'era_structure')) c.meta = meta;
      }
    }
    const placed = { key: f.key, x: f.x, y: f.y, z: f.z, rotY: f.rotY, w, h, d };
    if (f.bridge !== undefined) placed.bridge = f.bridge;
    out.push(placed);
  }
  for (const [poiKey, keys] of PLAN) {
    const poi = ctx[poiKey];
    if (!poi) continue;
    for (const key of keys) {
      const { w, h, d } = eraStructureSize(key);
      const quarter = Math.floor(rng() * 4);
      const rotY = quarter * (Math.PI / 2);
      // Caja alineada a ejes tras el giro (cuartos de vuelta)
      const halfX = (quarter % 2 === 0 ? w : d) * 0.5;
      const halfZ = (quarter % 2 === 0 ? d : w) * 0.5;
      const reach = Math.hypot(halfX, halfZ) + 1.5;
      const startAng = rng() * Math.PI * 2;
      let placed = false;
      for (let ring = 0; ring < 5 && !placed; ring++) {
        const r = poi.radius * 0.75 + reach + ring * 7;
        for (let k = 0; k < 14 && !placed; k++) {
          const a = startAng + (k / 14) * Math.PI * 2;
          const x = poi.x + Math.cos(a) * r;
          const z = poi.z + Math.sin(a) * r;
          if (!exclusion.canPlace(x, z, reach)) continue;
          // Terreno: poco desnivel y por encima del agua
          let lo = Infinity;
          let hi = -Infinity;
          for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
            const gy = getTerrainHeightAt(x + sx * halfX, z + sz * halfZ);
            lo = Math.min(lo, gy);
            hi = Math.max(hi, gy);
          }
          if (hi - lo > 3.2 || lo < WATER_LEVEL + 1.2) continue;
          const y = (lo + hi) * 0.5;
          levelRectPlatform(x, z, halfX + 1.2, halfZ + 1.2, y, 4.0);
          // meta.era: índice en la lista de edificaciones (Rapier agrupa así las cajas de cada una); meta.key: modelo
          // (p. ej. a barriles y refugios se puede trepar con el salto sobre obstáculos, ver physics/vault.js)
          const meta = { era: out.length, key };
          const proxy = ERA_COLLISION_PROXY.models[key];
          // Barriles y refugios: todas sus cajas son transitables (se puede trepar y quedarse encima)
          const climbable = CLIMBABLE_ERA_KEYS.has(key);
          if (proxy) {
            // Solo las cajas delgadas (pisos, porches, techos) son "transitables": el controlador deja subir a ellas
            // caminando si están a menos de ~0.85 m. Las macizas (paredes, cajones) bloquean siempre; se puede caer
            // encima de ellas al saltar (querySupportSurfaceY), pero no meterse a medias.
            placeProxyWithCarves(key, proxy, { x, y, z, rotY }, (x0, x1, y0, y1, z0, z1) => {
              const walkable = climbable || y1 - y0 <= PROXY_WALKABLE_THICKNESS;
              colliders.addBox(x0, x1, y0, y1, z0, z1, walkable, 'era_structure', meta, true);
            });
          } else {
            colliders.addBox(x - halfX, x + halfX, y, y + h, z - halfZ, z + halfZ, true, 'era_structure', meta);
          }
          exclusion.register(x, z, reach);
          if (ctx.addLootSpawn && ERA_LOOT[key]) {
            // Pegado al borde de la caja, mirando al POI, para que quede a la vista y sin tapar por el modelo
            const toPoi = Math.atan2(poi.x - x, poi.z - z);
            const ex = x + Math.sin(toPoi) * (Math.hypot(halfX, halfZ) + 0.9);
            const ez = z + Math.cos(toPoi) * (Math.hypot(halfX, halfZ) + 0.9);
            ctx.addLootSpawn(ex, getTerrainHeightAt(ex, ez) + 0.03, ez, ERA_LOOT[key], false);
          }
          out.push({ key, x, y, z, rotY, w, h, d });
          placed = true;
        }
      }
    }
  }
  return out;
}
