// shared/map/props.js
// Props del mapa: vegetación orgánica sin cuadrículas, cobertura táctica con colisión deslizante y spawns de fauna.
// @ts-check

import { fitRockCollider, BOULDER_HULL, COBBLE_HULL } from './rockShape.js';
import { natureTrunk, fallenLogBox } from './natureColliders.js';
import { addOrientedBox } from './orientedBox.js';
import {
  fbm2D,
  getRiverCenterWorldX,
  getWaterProfileAt
} from '../math.js';
import {
  LAGOON_CONFIG,
  SURFACE,
  WATER_LEVEL,
  WORLD_HALF,
  WORLD_SIZE
} from '../config.js';

/**
 * Naturaleza orgánica (palmas, cafetos, arbustos, rocas), obstáculos tácticos de cobertura y fauna.
 * @param {object} ctx estado de las secciones anteriores
 * @returns {object} props generados
 */

/**
 * Colisión de una roca con su forma real: inclinada y escalada como se dibuja (ver ./rockShape.js). Antes era un
 * cilindro vertical centrado en la base, más angosto que el modelo y sin tener en cuenta la inclinación: la roca se
 * atravesaba, sobre todo por el lado hacia el que se inclina.
 * @param {number} sink cuánto se hunde el cilindro bajo la base (rocas del cauce: hasta el lecho del río)
 * @param {number[][]} hull contorno del modelo que la dibuja: los peñascos (lista boulders) usan BOULDER_HULL
 */
function addRockCollider(colliders, x, y, z, sx, sy, sz, rotX, rotY, rotZ, sink = 0.5, hull = COBBLE_HULL) {
  const c = fitRockCollider(x, y, z, sx, sy, sz, rotX, rotY, rotZ, undefined, hull);
  colliders.addCylinder(c.x, c.z, c.r, y - sink, c.top, 'boulder');
}

/** Alto del canto rodado del cauce con escala 1 (createRiverCobblePrototypeGeo: base en y=0). */
const RIVER_COBBLE_MODEL_HEIGHT = 0.68;
const TRUNK_BASE_SAMPLES = 8;

/**
 * Altura a la que se planta un árbol: la más baja del terreno bajo su tronco (centro y contorno). Antes se tomaba en
 * el centro del modelo, que no siempre es el tronco: en pendiente el lado de abajo del tronco quedaba en el aire
 * (hasta 1.2 m en los árboles de selva y la guadua).
 * @param {(x: number, z: number) => number} heightAt
 * @param {{ x: number, z: number, r: number }} t tronco (natureTrunk)
 * @param {number} gy altura en el centro del modelo
 */
export function trunkBaseY(heightAt, t, gy) {
  let y = Math.min(gy, heightAt(t.x, t.z));
  for (let i = 0; i < TRUNK_BASE_SAMPLES; i++) {
    const a = (i / TRUNK_BASE_SAMPLES) * Math.PI * 2;
    y = Math.min(y, heightAt(t.x + Math.sin(a) * t.r, t.z + Math.cos(a) * t.r));
  }
  return y;
}

export function buildProps(ctx) {
  const {
    bodegaRio,
    bridges,
    caserioEste,
    coffeeTerraceZones,
    colliders,
    craterInnerR,
    craterX,
    craterZ,
    exclusion,
    fincaOcaso,
    fincaPalma,
    getSlopeAt,
    getSurfaceAt,
    getTerrainHeightAt,
    lumberCamp,
    mirador,
    mountainRuins,
    puestoNorte,
    puestoSur,
    rng,
    salento,
    stealthBushGrid,
    trailSegments,
    wildlifeSpawns,
    seed
  } = ctx;

  // ==================== 6. NATURALEZA 100% ORGÁNICA Y ALEATORIA (CERO PATRONES EN CUADRÍCULA) ====================
  const props = {
    waxPalms: [],
    cloudTrees: [],
    stealthBushes: [],
    coffeeBushes: [],
    ferns: [],
    tallGrass: [],
    boulders: [],
    riverCobbles: [],
    riverFoam: [],
    stoneWalls: [],
    coffeeSacks: [],
    barrels: [],
    woodenCarts: [],
    fences: [],
    fallenLogs: [],
    parkBenchesRustic: [],
    parkBenchesModern: [],
    equestrianTrails: [],
    mossyPaths: [],
    stoneSteps: [],
    streetlightsMountain: [],
    streetlightsTwin: [],
    streetlightsLantern: [],
    // Especies de la beta de Unity (MapGenerator.cs): selva húmeda, palma de selva, guadua junto al agua y plátano
    jungleTrees: [],
    junglePalms: [],
    guadua: [],
    plantains: []
  };

  // Rocas alrededor del cráter de explosión (trinchera natural) y cantos rodados / peñascos erosionados en río y laguna
  const craterColors = ['#57534e', '#65605b', '#4d5359'];
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2 + (rng() - 0.5) * 0.28;
    const rr = craterInnerR + 1.4 + rng() * 1.6;
    const rx = craterX + Math.cos(ang) * rr;
    const rz = craterZ + Math.sin(ang) * rr;
    const ry = getTerrainHeightAt(rx, rz);
    const sz = 1.05 + rng() * 0.85;
    const csx = sz * (0.9 + rng() * 0.22);
    const csy = sz * (0.82 + rng() * 0.28);
    const csz = sz * (0.9 + rng() * 0.22);
    const crx = (rng() - 0.5) * 0.45;
    const cry = rng() * Math.PI * 2;
    const crz = (rng() - 0.5) * 0.45;
    addRockCollider(colliders, rx, ry, rz, csx, csy, csz, crx, cry, crz, 0.5, BOULDER_HULL);
    props.boulders.push({
      x: rx,
      y: ry,
      z: rz,
      scale: sz,
      sx: csx,
      sy: csy,
      sz: csz,
      rotX: crx,
      rotY: cry,
      rotZ: crz,
      colorHex: craterColors[i % craterColors.length]
    });
  }

  const wetRiverRockColors = ['#46525e', '#3e4a56', '#505e6b', '#4b6154'];
  for (let wz = -WORLD_HALF + 18; wz <= LAGOON_CONFIG.mouthStartZ - 8; wz += 13.5) {
    const nearBridge = bridges.some((br) => Math.abs(wz - br.z) < 12);
    if (nearBridge || Math.abs(wz + 250) < 4.5) continue;
    const cx = getRiverCenterWorldX(wz) + (rng() - 0.5) * 9.2;
    const bedY = getTerrainHeightAt(cx, wz);
    const rockScale = 1.35 + rng() * 1.15;
    const emergenceY = Math.max(bedY + 0.15, WATER_LEVEL - 0.18);
    const rsx = rockScale * (0.95 + rng() * 0.22);
    const rsy = rockScale * (0.78 + rng() * 0.22);
    const rsz = rockScale * (0.95 + rng() * 0.22);
    // Desde el lecho hasta la parte que sobresale del agua
    const rrx = (rng() - 0.5) * 0.55;
    const rry = rng() * Math.PI * 2;
    const rrz = (rng() - 0.5) * 0.55;
    // El modelo tiene la base en y=0 (alto 0.68·sy): se apoya en el lecho y se estira lo justo para asomar lo mismo.
    // Antes la base quedaba a la altura del agua y la roca flotaba hasta 2.4 m por encima del fondo
    const drawnSy = rsy + (emergenceY - bedY) / RIVER_COBBLE_MODEL_HEIGHT;
    addRockCollider(colliders, cx, bedY, wz, rsx, drawnSy, rsz, rrx, rry, rrz, 0.4);
    props.riverCobbles.push({
      x: cx,
      y: bedY,
      z: wz,
      scale: rockScale,
      sx: rsx,
      sy: drawnSy,
      sz: rsz,
      rotX: rrx,
      rotY: rry,
      rotZ: rrz,
      colorHex: wetRiverRockColors[Math.floor(rng() * wetRiverRockColors.length)]
    });
    props.riverFoam.push({ x: cx, y: WATER_LEVEL + 0.05, z: wz, scale: rockScale * 0.95, rotY: rng() * Math.PI * 2 });
  }

  // Cantos rodados húmedos y rocas erosionadas bordeando las orillas del río y la desembocadura de la laguna
  for (let i = 0; i < 950 && props.riverCobbles.length < 110; i++) {
    const inLagoonZone = i % 3 === 0;
    const wz = inLagoonZone
      ? LAGOON_CONFIG.mouthStartZ + rng() * (LAGOON_CONFIG.endZ - LAGOON_CONFIG.mouthStartZ)
      : (rng() - 0.5) * (WORLD_SIZE - 44);
    if (Math.abs(wz + 250) < 4.5 || bridges.some((br) => Math.abs(wz - br.z) < 9.5)) continue;
    const side = rng() < 0.5 ? -1 : 1;
    const wpCenter = getWaterProfileAt(getRiverCenterWorldX(wz), wz);
    if (!wpCenter.active) continue;
    const shoreOffset = wpCenter.halfWidth + 0.6 + rng() * 6.8;
    const rx = wpCenter.centerX + side * shoreOffset;
    if (Math.abs(rx) > WORLD_HALF - 16) continue;
    const ry = getTerrainHeightAt(rx, rzSafe(wz));
    if (ry < WATER_LEVEL - 0.15 || getSlopeAt(rx, wz) > 0.72) continue;
    const sz = 0.68 + Math.pow(rng(), 1.3) * 1.65;
    if (!exclusion.canPlace(rx, wz, sz * 0.5 + 0.55)) continue;
    exclusion.register(rx, wz, sz * 0.45 + 0.35);
    const bsx = sz * (0.92 + rng() * 0.28);
    const bsy = sz * (0.72 + rng() * 0.28);
    const bsz = sz * (0.92 + rng() * 0.28);
    const brx = (rng() - 0.5) * 0.85;
    const bry = rng() * Math.PI * 2;
    const brz = (rng() - 0.5) * 0.85;
    addRockCollider(colliders, rx, ry, wz, bsx, bsy, bsz, brx, bry, brz, 0.6);
    props.riverCobbles.push({
      x: rx,
      y: ry,
      z: wz,
      scale: sz,
      sx: bsx,
      sy: bsy,
      sz: bsz,
      rotX: brx,
      rotY: bry,
      rotZ: brz,
      colorHex: wetRiverRockColors[Math.floor(rng() * wetRiverRockColors.length)]
    });
  }

  function rzSafe(val) {
    return val;
  }

  // Cercas de madera con postes de piedra bordeando los senderos principales
  for (let segIdx = 0; segIdx < Math.min(8, trailSegments.length); segIdx++) {
    const [ax, az, bx, bz] = trailSegments[segIdx];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 18) continue;
    const dirX = (bx - ax) / segLen;
    const dirZ = (bz - az) / segLen;
    const perpX = -dirZ;
    const perpZ = dirX;
    const fenceRotY = Math.atan2(dirX, dirZ) + Math.PI * 0.5;
    for (let d = 10; d < segLen - 10; d += 14.5) {
      const side = (Math.floor(d / 14) % 2 === 0) ? 1 : -1;
      const fx = ax + dirX * d + perpX * (side * 4.7);
      const fz = az + dirZ * d + perpZ * (side * 4.7);
      if (getWaterProfileAt(fx, fz).distFromEdge < 8.5) continue;
      const fy = getTerrainHeightAt(fx, fz);
      const surf = getSurfaceAt(fx, fz);
      if (fy <= WATER_LEVEL + 0.9 || surf === SURFACE.TOWN_COBBLESTONE || surf === SURFACE.SCORCHED_EARTH) continue;
      if (getSlopeAt(fx, fz) > 0.45 || !exclusion.canPlace(fx, fz, 1.8)) continue;
      exclusion.register(fx, fz, 1.8);
      // Cerca diagonal: cajas orientadas a lo largo del sendero (antes una sola AABB enorme e invisible)
      addOrientedBox(colliders, fx, fz, 1.76, 0.24, fenceRotY, fy - 0.4, fy + 1.14, false, 'fence');
      props.fences.push({ x: fx, y: fy, z: fz, scale: 1.0, rotY: fenceRotY });
    }
  }

  // ==================== 6A. OBSTÁCULOS TÁCTICOS SÓLIDOS DE COBERTURA (INSTANCEDMESH + COLISIÓN DESLIZANTE) ====================
  // Muros bajos de piedra/adobe, sacos de café apilados, barriles, carretas, cercas y troncos caídos
  const tacticalHubs = [
    { x: salento.x, z: salento.z, r: 58 },
    { x: fincaOcaso.x, z: fincaOcaso.z, r: 34 },
    { x: fincaPalma.x, z: fincaPalma.z, r: 34 },
    { x: bodegaRio.x, z: bodegaRio.z, r: 32 },
    { x: puestoNorte.x, z: puestoNorte.z, r: 28 },
    { x: puestoSur.x, z: puestoSur.z, r: 28 },
    { x: caserioEste.x, z: caserioEste.z, r: 32 },
    { x: lumberCamp.x, z: lumberCamp.z, r: 32 }
  ];

  // 1. Muros bajos de piedra/adobe (3.4m x 1.18m x 0.50m) ideales para cubrirse agachado
  for (let i = 0; i < 1400 && props.stoneWalls.length < 48; i++) {
    const hub = i < 900 ? tacticalHubs[i % tacticalHubs.length] : null;
    const ang = rng() * Math.PI * 2;
    const dist = hub ? 14 + rng() * hub.r : 0;
    const wx = hub ? hub.x + Math.cos(ang) * dist : (rng() - 0.5) * (WORLD_SIZE - 60);
    const wz = hub ? hub.z + Math.sin(ang) * dist : (rng() - 0.5) * (WORLD_SIZE - 60);
    if (getWaterProfileAt(wx, wz).distFromEdge < 7.0) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.8 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.DIRT_TRAIL || getSlopeAt(wx, wz) > 0.42) continue;
    if (!exclusion.canPlace(wx, wz, 2.3)) continue;

    const ewOrient = rng() < 0.5;
    const rotY = (ewOrient ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.14;
    exclusion.register(wx, wz, 2.0);
    addOrientedBox(colliders, wx, wz, 1.7, 0.28, rotY, gy - 0.6, gy + 1.18, false, 'stone_wall');
    props.stoneWalls.push({ x: wx, y: gy, z: wz, scale: 1.0, rotY });
  }

  // 2. Sacos de café apilados (~54 instancias alrededor de fincas, bodegas y Salento)
  for (let i = 0; i < 1400 && props.coffeeSacks.length < 54; i++) {
    const hub = tacticalHubs[i % tacticalHubs.length];
    const ang = rng() * Math.PI * 2;
    const dist = 8 + rng() * (hub.r * 0.85);
    const wx = hub.x + Math.cos(ang) * dist;
    const wz = hub.z + Math.sin(ang) * dist;
    if (getWaterProfileAt(wx, wz).distFromEdge < 6.5) continue;

    const gy = getTerrainHeightAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.8 || getSurfaceAt(wx, wz) === SURFACE.CAVE_ROCK || getSlopeAt(wx, wz) > 0.45) continue;
    if (!exclusion.canPlace(wx, wz, 1.35)) continue;

    const scale = 0.9 + rng() * 0.28;
    exclusion.register(wx, wz, 1.2);
    colliders.addBox(wx - 0.72 * scale, wx + 0.72 * scale, gy - 0.4, gy + 0.96 * scale, wz - 0.58 * scale, wz + 0.58 * scale, true, 'sacks');
    props.coffeeSacks.push({ x: wx, y: gy, z: wz, scale, rotY: rng() * Math.PI * 2 });
  }

  // 3. Barriles de madera y metal (~52 instancias)
  for (let i = 0; i < 1400 && props.barrels.length < 52; i++) {
    const hub = tacticalHubs[i % tacticalHubs.length];
    const ang = rng() * Math.PI * 2;
    const dist = 9 + rng() * (hub.r * 0.9);
    const wx = hub.x + Math.cos(ang) * dist;
    const wz = hub.z + Math.sin(ang) * dist;
    if (getWaterProfileAt(wx, wz).distFromEdge < 6.5) continue;

    const gy = getTerrainHeightAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.8 || getSurfaceAt(wx, wz) === SURFACE.CAVE_ROCK || getSlopeAt(wx, wz) > 0.48) continue;
    if (!exclusion.canPlace(wx, wz, 1.1)) continue;

    const scale = 0.92 + rng() * 0.22;
    exclusion.register(wx, wz, 0.95);
    colliders.addCylinder(wx, wz, 0.44 * scale, gy - 0.4, gy + 1.12 * scale, 'barrel');
    props.barrels.push({ x: wx, y: gy, z: wz, scale, rotY: rng() * Math.PI * 2 });
  }

  // 4. Carretas tradicionales cafeteras (~22 instancias junto a fincas, caseríos y calles)
  for (let i = 0; i < 1000 && props.woodenCarts.length < 22; i++) {
    const hub = tacticalHubs[i % tacticalHubs.length];
    const ang = rng() * Math.PI * 2;
    const dist = 12 + rng() * hub.r;
    const wx = hub.x + Math.cos(ang) * dist;
    const wz = hub.z + Math.sin(ang) * dist;
    if (getWaterProfileAt(wx, wz).distFromEdge < 7.0) continue;

    const gy = getTerrainHeightAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.9 || getSurfaceAt(wx, wz) === SURFACE.CAVE_ROCK || getSlopeAt(wx, wz) > 0.35) continue;
    if (!exclusion.canPlace(wx, wz, 2.2)) continue;

    const ewOrient = rng() < 0.5;
    const rotY = (ewOrient ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.14;
    exclusion.register(wx, wz, 2.0);
    addOrientedBox(colliders, wx, wz, 1.3, 0.78, rotY, gy - 0.4, gy + 1.22, true, 'cart');
    props.woodenCarts.push({ x: wx, y: gy, z: wz, scale: 1.0, rotY });
  }

  // 5. Cercas rurales de madera (~72 instancias bordeando fincas y praderas)
  for (let i = 0; i < 1800 && props.fences.length < 72; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 56);
    const wz = (rng() - 0.5) * (WORLD_SIZE - 56);
    if (getWaterProfileAt(wx, wz).distFromEdge < 7.0) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.8 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.DIRT_TRAIL || surf === SURFACE.TOWN_COBBLESTONE) continue;
    if (getSlopeAt(wx, wz) > 0.48 || !exclusion.canPlace(wx, wz, 2.2)) continue;

    const ewOrient = rng() < 0.5;
    const rotY = (ewOrient ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.12;
    exclusion.register(wx, wz, 1.95);
    addOrientedBox(colliders, wx, wz, 1.82, 0.22, rotY, gy - 0.4, gy + 1.14, false, 'fence');
    props.fences.push({ x: wx, y: gy, z: wz, scale: 1.0, rotY });
  }

  // 6. Troncos caídos musgosos en bosques y claros (~46 instancias)
  for (let i = 0; i < 1600 && props.fallenLogs.length < 46; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 48);
    const wz = (rng() - 0.5) * (WORLD_SIZE - 48);
    if (getWaterProfileAt(wx, wz).distFromEdge < 6.5) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy <= WATER_LEVEL + 0.8 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.TOWN_COBBLESTONE || surf === SURFACE.DIRT_TRAIL) continue;
    if (getSlopeAt(wx, wz) > 0.48 || !exclusion.canPlace(wx, wz, 2.3)) continue;

    const ewOrient = rng() < 0.5;
    const rotY = (ewOrient ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.18;
    // Tronco de CocoraStrikeUnity (fallen_log.glb ajustado): 3.94 m de largo y ~0.68 de grueso con escala 1
    const scale = 0.92 + rng() * 0.25;
    exclusion.register(wx, wz, 2.1);
    // Caja orientada sobre el eje real del tronco, que en el modelo va algo en diagonal (natureColliders.js)
    const lb = fallenLogBox(wx, wz, scale, rotY);
    addOrientedBox(colliders, lb.cx, lb.cz, lb.halfLong, lb.halfWide, lb.yaw, gy - 0.4, gy + lb.top, true, 'fallen_log');
    props.fallenLogs.push({ x: wx, y: gy, z: wz, scale, rotY });
  }

  // Máscara orgánica de bosques densos mezclados con claros abiertos
  const getForestDensity = (wx, wz) => fbm2D((wx + 810) / 92, (wz - 430) / 92, seed + 1777, 3);

  // Cafetales distribuidos de forma orgánica con jitter irregular (cero filas rígidas)
  for (const cz of coffeeTerraceZones) {
    let placed = 0;
    for (let attempt = 0; attempt < 950 && placed < 85; attempt++) {
      const ang = rng() * Math.PI * 2;
      const rad = Math.sqrt(rng()) * (cz.r - 4);
      const wx = cz.x + Math.cos(ang) * rad + (rng() - 0.5) * 2.8;
      const wz = cz.z + Math.sin(ang) * rad + (rng() - 0.5) * 2.8;
      if (getWaterProfileAt(wx, wz).distFromEdge < 7.0) continue;
      const gy = getTerrainHeightAt(wx, wz);
      const surf = getSurfaceAt(wx, wz);
      if (gy <= WATER_LEVEL + 1.0 || surf === SURFACE.DIRT_TRAIL || getSlopeAt(wx, wz) > 0.78) continue;
      if (!exclusion.canPlace(wx, wz, 1.3)) continue;

      exclusion.register(wx, wz, 1.25);
      props.coffeeBushes.push({ x: wx, y: gy, z: wz, scale: 0.75 + rng() * 0.65, rotY: rng() * Math.PI * 2 });
      placed++;
    }
  }

  // Peñascos irregulares andinos con rotación en 3 ejes, escalas orgánicas y variación cromática (gris andino, húmedo, musgoso)
  const andeanGreyTints = ['#8a929d', '#7c8591', '#959da8', '#7e848a'];
  const mossyForestTints = ['#627d59', '#6e8664', '#587252'];
  const wetBankTints = ['#4b5663', '#535f6d', '#495e54'];
  for (let i = 0; i < 2000 && props.boulders.length < 165; i++) {
    const nearWater = i < 340;
    const wz = (rng() - 0.5) * (WORLD_SIZE - 36);
    if (Math.abs(wz + 250) < 4.5) continue;
    let wx;
    if (nearWater) {
      const wpC = getWaterProfileAt(getRiverCenterWorldX(wz), wz);
      if (!wpC.active) continue;
      wx = wpC.centerX + (rng() < 0.5 ? -1 : 1) * (wpC.halfWidth + 3.2 + rng() * 11.5);
    } else {
      wx = (rng() - 0.5) * (WORLD_SIZE - 36);
    }
    if (Math.abs(wx) > WORLD_HALF - 16) continue;

    const wpHere = getWaterProfileAt(wx, wz);
    if (wpHere.active && wpHere.distFromEdge < 1.2) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 0.1 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.TOWN_COBBLESTONE || getSlopeAt(wx, wz) > 0.95) continue;
    const sizeMeters = 0.8 + Math.pow(rng(), 1.35) * 3.7;
    const radius = sizeMeters * 0.5;
    if (!exclusion.canPlace(wx, wz, radius + 0.85)) continue;

    exclusion.register(wx, wz, radius + 0.55);
    // La colisión se pone abajo, con la escala real de cada eje (mismo orden de rng: el mapa no cambia)

    let colorHex;
    if (wpHere.active && wpHere.distFromEdge < 12.0) {
      colorHex = wetBankTints[Math.floor(rng() * wetBankTints.length)];
    } else if (getForestDensity(wx, wz) > 0.42 && gy < 30) {
      colorHex = mossyForestTints[Math.floor(rng() * mossyForestTints.length)];
    } else {
      colorHex = andeanGreyTints[Math.floor(rng() * andeanGreyTints.length)];
    }

    const vsx = sizeMeters * (0.88 + rng() * 0.26);
    const vsy = sizeMeters * (0.80 + rng() * 0.32);
    const vsz = sizeMeters * (0.88 + rng() * 0.26);
    const vrx = (rng() - 0.5) * 0.62;
    const vry = rng() * Math.PI * 2;
    const vrz = (rng() - 0.5) * 0.62;
    addRockCollider(colliders, wx, gy, wz, vsx, vsy, vsz, vrx, vry, vrz, 0.8, BOULDER_HULL);
    props.boulders.push({
      x: wx,
      y: gy,
      z: wz,
      scale: sizeMeters,
      sx: vsx,
      sy: vsy,
      sz: vsz,
      rotX: vrx,
      rotY: vry,
      rotZ: vrz,
      colorHex
    });
  }

  // Palmas de Cera frondosas agrupadas orgánicamente con claros (escala 0.75x a 1.45x, rotación 0..2π)
  for (let i = 0; i < 4200 && props.waxPalms.length < 195; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 42) + (rng() - 0.5) * 6;
    const wz = (rng() - 0.5) * (WORLD_SIZE - 42) + (rng() - 0.5) * 6;
    if (getWaterProfileAt(wx, wz).distFromEdge < 6.5) continue;

    // Agrupación orgánica: favorece bosquecillos densos y deja claros soleados
    const density = getForestDensity(wx, wz);
    if (density < 0.34 && rng() > 0.18) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 1.0 || gy > 44 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.TOWN_COBBLESTONE) continue;
    if (getSlopeAt(wx, wz) > 0.68 || !exclusion.canPlace(wx, wz, 2.8)) continue;

    const scale = 0.75 + rng() * 0.70; // 0.75x a 1.45x
    exclusion.register(wx, wz, 2.55);
    const rotY = rng() * Math.PI * 2;
    // Tronco de la palma de Unity, donde de verdad está en el modelo (natureColliders.js)
    const t = natureTrunk('waxPalms', wx, wz, scale, rotY);
    const by = trunkBaseY(getTerrainHeightAt, t, gy);
    colliders.addCylinder(t.x, t.z, t.r, by - 0.25, by + 16.4 * scale, 'palm_trunk');
    props.waxPalms.push({ x: wx, y: by, z: wz, scale, rotY });
  }

  // Árboles de Bosque de Niebla con agrupación orgánica (escala 0.75x a 1.45x, rotación 0..2π)
  for (let i = 0; i < 4600 && props.cloudTrees.length < 225; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 38) + (rng() - 0.5) * 5;
    const wz = (rng() - 0.5) * (WORLD_SIZE - 38) + (rng() - 0.5) * 5;
    if (getWaterProfileAt(wx, wz).distFromEdge < 5.5) continue;

    const density = getForestDensity(wx + 120, wz - 90);
    if (density < 0.36 && rng() > 0.20) continue;

    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 0.9 || surf === SURFACE.CAVE_ROCK || surf === SURFACE.TOWN_COBBLESTONE) continue;
    if (getSlopeAt(wx, wz) > 0.72 || !exclusion.canPlace(wx, wz, 3.6)) continue;

    const scale = 0.75 + rng() * 0.70; // 0.75x a 1.45x
    exclusion.register(wx, wz, 3.2);
    const rotY = rng() * Math.PI * 2;
    // Tronco del árbol de niebla de Unity con sus raíces (natureColliders.js)
    const t = natureTrunk('cloudTrees', wx, wz, scale, rotY);
    const by = trunkBaseY(getTerrainHeightAt, t, gy);
    colliders.addCylinder(t.x, t.z, t.r, by - 0.25, by + 6.5 * scale, 'tree_trunk');
    props.cloudTrees.push({ x: wx, y: by, z: wz, scale, rotY });
  }

  // Arbustos Altos de Sigilo (escala 0.75x a 1.45x)
  for (let i = 0; i < 4600 && props.stealthBushes.length < 290; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 32);
    const wz = (rng() - 0.5) * (WORLD_SIZE - 32);
    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 0.6 || surf === SURFACE.TOWN_COBBLESTONE || surf === SURFACE.DIRT_TRAIL || surf === SURFACE.CAVE_ROCK) continue;
    if (getSlopeAt(wx, wz) > 0.72 || !exclusion.canPlace(wx, wz, 1.35)) continue;

    const scale = 0.82 + rng() * 0.52;
    exclusion.register(wx, wz, 1.25);
    stealthBushGrid.register(wx, wz, 1.38);
    props.stealthBushes.push({ x: wx, y: gy, z: wz, scale, rotY: rng() * Math.PI * 2 });
  }

  // Helechos gigantes (~230 instancias)
  for (let i = 0; i < 3400 && props.ferns.length < 230; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 30);
    const wz = (rng() - 0.5) * (WORLD_SIZE - 30);
    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 0.35 || surf === SURFACE.TOWN_COBBLESTONE || surf === SURFACE.DIRT_TRAIL || surf === SURFACE.CAVE_ROCK) continue;
    if (getSlopeAt(wx, wz) > 0.8 || !exclusion.canPlace(wx, wz, 1.05)) continue;

    exclusion.register(wx, wz, 0.95);
    props.ferns.push({ x: wx, y: gy, z: wz, scale: 0.75 + rng() * 0.70, rotY: rng() * Math.PI * 2 });
  }

  // Hierba alta y flores silvestres (~310 instancias)
  for (let i = 0; i < 4000 && props.tallGrass.length < 310; i++) {
    const wx = (rng() - 0.5) * (WORLD_SIZE - 28);
    const wz = (rng() - 0.5) * (WORLD_SIZE - 28);
    const gy = getTerrainHeightAt(wx, wz);
    const surf = getSurfaceAt(wx, wz);
    if (gy < WATER_LEVEL + 0.45 || surf === SURFACE.TOWN_COBBLESTONE || surf === SURFACE.DIRT_TRAIL || surf === SURFACE.CAVE_ROCK) continue;
    if (getSlopeAt(wx, wz) > 0.75 || !exclusion.canPlace(wx, wz, 0.8)) continue;

    exclusion.register(wx, wz, 0.75);
    props.tallGrass.push({ x: wx, y: gy, z: wz, scale: 0.75 + rng() * 0.70, rotY: rng() * Math.PI * 2 });
  }

  // 7. Fauna Silvestre Colombiana (con rotación y posiciones orgánicas)
  const placeGroundAnimal = (species, count, riverNear = false) => {
    let placed = 0;
    for (let attempt = 0; attempt < 1300 && placed < count; attempt++) {
      const wz = (rng() - 0.5) * (WORLD_SIZE - 90);
      let wx;
      if (riverNear) {
        const wpC = getWaterProfileAt(getRiverCenterWorldX(wz), wz);
        if (!wpC.active) continue;
        wx = wpC.centerX + (rng() < 0.5 ? -1 : 1) * (wpC.halfWidth + 2.5 + rng() * 11.0);
      } else {
        wx = (rng() - 0.5) * (WORLD_SIZE - 90);
      }
      if (Math.abs(wx) > WORLD_HALF - 20) continue;

      if (!riverNear && Math.hypot(wx - salento.x, wz - salento.z) < 62) continue;
      const gy = getTerrainHeightAt(wx, wz);
      const surf = getSurfaceAt(wx, wz);
      if (gy <= WATER_LEVEL + 0.4 || surf === SURFACE.CAVE_ROCK || getSlopeAt(wx, wz) > 0.58) continue;
      if (!exclusion.canPlace(wx, wz, 2.2)) continue;

      exclusion.register(wx, wz, 1.9);
      wildlifeSpawns.push({ species, x: wx, y: gy, z: wz });
      placed++;
    }
  };

  placeGroundAnimal('bear', 8, false);
  placeGroundAnimal('jaguar', 7, false);
  placeGroundAnimal('capybara', 12, true);

  for (let i = 0; i < 6; i++) {
    const angle = rng() * Math.PI * 2;
    const rad = 85 + rng() * 115;
    const cx = Math.cos(angle) * rad;
    const cz = Math.sin(angle) * rad;
    wildlifeSpawns.push({
      species: 'condor',
      x: cx,
      y: Math.max(58, getTerrainHeightAt(cx, cz) + 36 + rng() * 16),
      z: cz
    });
  }

  // ==================== 8. ELEMENTOS 3D URBANOS Y CAMINOS DEL VALLE DE COCORA ====================
  // 8A. Bancos coloniales de parque y bancos rústicos alrededor de la Plaza de Salento, Fincas, Mirador y Caserío
  const tryPlaceBench = (bx, bz, rotY, modern) => {
    if (getWaterProfileAt(bx, bz).distFromEdge < 6.0) return false;
    const by = getTerrainHeightAt(bx, bz);
    if (by <= WATER_LEVEL + 0.8 || getSlopeAt(bx, bz) > 0.38) return false;
    if (!exclusion.canPlace(bx, bz, 1.3)) return false;
    exclusion.register(bx, bz, 1.25);
    addOrientedBox(colliders, bx, bz, 0.98, 0.34, rotY, by - 0.35, by + 0.52, true, 'bench');
    const targetList = modern ? props.parkBenchesModern : props.parkBenchesRustic;
    targetList.push({ x: bx, y: by, z: bz, scale: 1.0, rotY });
    return true;
  };

  // Plaza central de Salento (alrededor de la fuente fuera del radio de exclusión de casonas)
  for (let k = 0; k < 12 && props.parkBenchesModern.length < 8; k++) {
    const ang = (k / 12) * Math.PI * 2 + 0.25;
    const r = k % 2 === 0 ? 7.4 : 11.8;
    tryPlaceBench(salento.x + Math.cos(ang) * r, salento.z + Math.sin(ang) * r, ang + Math.PI * 0.5, true);
  }
  // Bancos rústicos y de parque en explanadas exteriores de Fincas, Mirador, Caserío y Campamento
  const rusticHubs = [fincaOcaso, fincaPalma, caserioEste, mirador, lumberCamp, bodegaRio];
  for (let i = 0; i < 420 && props.parkBenchesRustic.length < 12; i++) {
    const hub = rusticHubs[i % rusticHubs.length];
    const ang = (i * 2.39996) % (Math.PI * 2);
    const dist = 16.5 + (i % 7) * 3.4;
    const bx = hub.x + Math.cos(ang) * dist;
    const bz = hub.z + Math.sin(ang) * dist;
    tryPlaceBench(bx, bz, ang + Math.PI, false);
  }
  for (let i = 0; i < 220 && props.parkBenchesModern.length < 12; i++) {
    const ang = (i * 1.91986) % (Math.PI * 2);
    const dist = 30 + (i % 6) * 4.5;
    tryPlaceBench(salento.x + Math.cos(ang) * dist, salento.z + Math.sin(ang) * dist, ang + Math.PI, true);
  }

  // 8B. Alumbrado público: farolas dobles en Salento, faroles coloniales en plazas/fincas y postes en senderos/puentes
  const tryPlaceLamp = (list, lx, lz, rotY, rCol, topH, emitLight) => {
    if (getWaterProfileAt(lx, lz).distFromEdge < 6.5) return false;
    const ly = getTerrainHeightAt(lx, lz);
    if (ly <= WATER_LEVEL + 0.9 || getSlopeAt(lx, lz) > 0.42 || !exclusion.canPlace(lx, lz, 0.92)) return false;
    exclusion.register(lx, lz, 0.9);
    colliders.addCylinder(lx, lz, rCol, ly - 0.4, ly + topH, 'streetlight');
    list.push({ x: lx, y: ly, z: lz, scale: 1.0, rotY, emitLight });
    return true;
  };

  // Farolas de doble brazo en plaza y avenidas exteriores de Salento
  for (let i = 0; i < 260 && props.streetlightsTwin.length < 10; i++) {
    const ringR = i < 16 ? 10.2 : 29.0 + (i % 5) * 6.2;
    const ang = (i * 1.5708) + Math.floor(i / 4) * 0.38;
    const lx = salento.x + Math.cos(ang) * ringR;
    const lz = salento.z + Math.sin(ang) * ringR;
    tryPlaceLamp(props.streetlightsTwin, lx, lz, ang, 0.22, 4.4, props.streetlightsTwin.length < 6);
  }

  // Faroles coloniales en Fincas, Caserío, Monumento COCORA y Salento
  for (let i = 0; i < 320 && props.streetlightsLantern.length < 12; i++) {
    const hub = i < 40 ? { x: 4, z: -88 } : rusticHubs[i % rusticHubs.length];
    const ang = (i * 2.0944) + Math.floor(i / 3) * 0.45;
    const dist = i < 40 ? 15.5 + (i % 3) * 2.5 : 16.0 + (i % 6) * 3.8;
    tryPlaceLamp(
      props.streetlightsLantern,
      hub.x + Math.cos(ang) * dist,
      hub.z + Math.sin(ang) * dist,
      ang + Math.PI,
      0.20,
      4.0,
      props.streetlightsLantern.length < 6
    );
  }

  // Farolas rústicas de camino junto a estribos de puentes y senderos principales
  for (const br of bridges) {
    for (const side of [-1, 1]) {
      const lx = br.x + side * (br.totalHalf + 1.8);
      const lz = br.z + (side > 0 ? 3.8 : -3.8);
      const ly = getTerrainHeightAt(lx, lz);
      if (ly <= WATER_LEVEL + 0.9 || !exclusion.canPlace(lx, lz, 0.9)) continue;
      exclusion.register(lx, lz, 0.9);
      colliders.addCylinder(lx, lz, 0.20, ly - 0.4, ly + 4.1, 'streetlight');
      props.streetlightsMountain.push({
        x: lx,
        y: ly,
        z: lz,
        scale: 1.0,
        rotY: side > 0 ? Math.PI : 0,
        emitLight: true
      });
    }
  }
  for (let segIdx = 0; segIdx < Math.min(6, trailSegments.length) && props.streetlightsMountain.length < 18; segIdx++) {
    const [ax, az, bx, bz] = trailSegments[segIdx];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 36) continue;
    const dirX = (bx - ax) / segLen;
    const dirZ = (bz - az) / segLen;
    const perpX = -dirZ;
    const perpZ = dirX;
    for (const frac of [0.32, 0.68]) {
      const lx = ax + dirX * (segLen * frac) + perpX * 4.1;
      const lz = az + dirZ * (segLen * frac) + perpZ * 4.1;
      if (getWaterProfileAt(lx, lz).distFromEdge < 7.5) continue;
      const ly = getTerrainHeightAt(lx, lz);
      if (ly <= WATER_LEVEL + 1.0 || getSlopeAt(lx, lz) > 0.44 || !exclusion.canPlace(lx, lz, 0.95)) continue;
      exclusion.register(lx, lz, 0.9);
      colliders.addCylinder(lx, lz, 0.20, ly - 0.4, ly + 4.1, 'streetlight');
      props.streetlightsMountain.push({
        x: lx,
        y: ly,
        z: lz,
        scale: 1.0,
        rotY: Math.atan2(-perpX, -perpZ),
        emitLight: false
      });
    }
  }

  // 8C. Tramos de sendero ecuestre empedrado, lajas musgosas de jardín y escalinatas de piedra transitables
  for (let segIdx = 0; segIdx < trailSegments.length && props.equestrianTrails.length < 26; segIdx++) {
    const [ax, az, bx, bz] = trailSegments[segIdx];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 24) continue;
    const dirX = (bx - ax) / segLen;
    const dirZ = (bz - az) / segLen;
    const pathYaw = Math.atan2(dirX, dirZ);
    for (let d = 14; d < segLen - 14 && props.equestrianTrails.length < 26; d += 26) {
      const px = ax + dirX * d;
      const pz = az + dirZ * d;
      if (getWaterProfileAt(px, pz).distFromEdge < 9.0) continue;
      const py = getTerrainHeightAt(px, pz);
      const slope = getSlopeAt(px, pz);
      if (py <= WATER_LEVEL + 1.0 || slope > 0.28) continue;
      props.equestrianTrails.push({ x: px, y: py, z: pz, scale: 1.0, rotY: pathYaw });
    }
  }

  const gardenAnchors = [
    [salento.x + 16, salento.z, 0],
    [salento.x - 16, salento.z, 0],
    [fincaOcaso.x, fincaOcaso.z + 9.5, 0],
    [fincaOcaso.x + 10.5, fincaOcaso.z - 2.0, Math.PI * 0.5],
    [fincaPalma.x, fincaPalma.z - 9.5, 0],
    [fincaPalma.x - 10.5, fincaPalma.z + 2.0, Math.PI * 0.5],
    [caserioEste.x, caserioEste.z + 8.5, 0],
    [mirador.x, mirador.z + 7.5, 0],
    [mountainRuins.x, mountainRuins.z - 12.2, 0],
    [4, -88 + 5.6, 0]
  ];
  for (const [gx, gz, rotY] of gardenAnchors) {
    for (const stepOff of [0, 3.3]) {
      const px = gx + Math.sin(rotY) * stepOff;
      const pz = gz + Math.cos(rotY) * stepOff;
      if (getWaterProfileAt(px, pz).distFromEdge < 7.0) continue;
      const py = getTerrainHeightAt(px, pz);
      if (py <= WATER_LEVEL + 0.9 || getSlopeAt(px, pz) > 0.34) continue;
      props.mossyPaths.push({ x: px, y: py, z: pz, scale: 1.0, rotY });
    }
  }

  // Escalinatas de piedra en accesos elevados (Mirador, Ruinas Andinas, Puestos y colina del Monumento COCORA)
  const stepHubs = [
    { x: 4, z: -88, r: 19.5 },
    { x: mirador.x, z: mirador.z, r: 15.5 },
    { x: mountainRuins.x, z: mountainRuins.z, r: 17.5 },
    { x: puestoNorte.x, z: puestoNorte.z, r: 17.5 },
    { x: puestoSur.x, z: puestoSur.z, r: 17.5 }
  ];
  for (let hi = 0; hi < stepHubs.length; hi++) {
    const sh = stepHubs[hi];
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2 + 0.35;
      const sx = sh.x + Math.cos(ang) * sh.r;
      const sz = sh.z + Math.sin(ang) * sh.r;
      if (getWaterProfileAt(sx, sz).distFromEdge < 8.0 || !exclusion.canPlace(sx, sz, 2.2)) continue;
      const uphillYaw = Math.atan2(sh.x - sx, sh.z - sz);
      const sinU = Math.sin(uphillYaw);
      const cosU = Math.cos(uphillYaw);
      const lowY = getTerrainHeightAt(sx - sinU * 1.6, sz - cosU * 1.6);
      const highY = getTerrainHeightAt(sx + sinU * 1.6, sz + cosU * 1.6);
      const baseY = Math.min(lowY, highY) - 0.08;
      if (baseY <= WATER_LEVEL + 0.8 || getSlopeAt(sx, sz) > 0.55) continue;
      exclusion.register(sx, sz, 2.1);
      // 4 peldaños anchos transitables (<= 0.30m de contrahuella por tramo para subida suave del jugador)
      for (let s = 0; s < 4; s++) {
        const localZ = -1.35 + s * 0.9;
        const cxStep = sx + sinU * localZ;
        const czStep = sz + cosU * localZ;
        const topY = baseY + (s + 1) * 0.27;
        // Peldaño girado según la pendiente: ancho 2.64 m (eje local X), huella 0.9 m en la dirección de subida
        addOrientedBox(colliders, cxStep, czStep, 1.32, 0.48, uphillYaw, baseY - 0.35, topY, true, 'stone_steps');
      }
      props.stoneSteps.push({ x: sx, y: baseY, z: sz, scale: 1.0, rotY: uphillYaw });
      break;
    }
  }

  // 8B. Especies de CocoraStrikeUnity (al final: no cambia dónde quedó todo lo anterior). Mismas reglas que
  //    PlaceCategory de MapGenerator.cs, con menos ejemplares (son modelos de ~2 500 triángulos).
  const placeSpecies = (list, max, attempts, opts) => {
    for (let i = 0; i < attempts && list.length < max; i++) {
      const wx = (rng() - 0.5) * (WORLD_SIZE - opts.margin) + (rng() - 0.5) * 6;
      const wz = (rng() - 0.5) * (WORLD_SIZE - opts.margin) + (rng() - 0.5) * 6;
      const edge = getWaterProfileAt(wx, wz).distFromEdge;
      if (edge < opts.waterEdge) continue;
      if (opts.maxWaterDist && edge > opts.maxWaterDist) continue;
      if (opts.density) {
        const d = getForestDensity(wx + opts.density[0], wz + opts.density[1]);
        if (d < opts.density[2] && rng() > opts.density[3]) continue;
      }
      const gy = getTerrainHeightAt(wx, wz);
      const surf = getSurfaceAt(wx, wz);
      if (gy < WATER_LEVEL + opts.minAboveWater || surf === SURFACE.CAVE_ROCK || surf === SURFACE.TOWN_COBBLESTONE) continue;
      if (opts.forbidTrail && surf === SURFACE.DIRT_TRAIL) continue;
      if (getSlopeAt(wx, wz) > opts.maxSlope || !exclusion.canPlace(wx, wz, opts.exclusionR)) continue;
      const scale = opts.scaleMin + rng() * opts.scaleRange;
      exclusion.register(wx, wz, opts.registerR);
      const rotY = rng() * Math.PI * 2;
      const t = natureTrunk(opts.key, wx, wz, scale, rotY);
      const by = trunkBaseY(getTerrainHeightAt, t, gy);
      colliders.addCylinder(t.x, t.z, t.r, by - 0.25, by + opts.trunkH * scale, opts.tag);
      list.push({ x: wx, y: by, z: wz, scale, rotY });
    }
  };
  placeSpecies(props.jungleTrees, 85, 6000, {
    margin: 40, waterEdge: 6, minAboveWater: 1.0, maxSlope: 0.7, exclusionR: 4.2, registerR: 3.8,
    scaleMin: 0.8, scaleRange: 0.6, density: [-260, 190, 0.40, 0.10], key: 'jungleTrees', trunkH: 9, tag: 'tree_trunk'
  });
  placeSpecies(props.junglePalms, 75, 4600, {
    margin: 38, waterEdge: 4, minAboveWater: 0.8, maxSlope: 0.75, exclusionR: 2.4, registerR: 2.2,
    scaleMin: 0.8, scaleRange: 0.5, density: [70, 310, 0.36, 0.18], key: 'junglePalms', trunkH: 11, tag: 'palm_trunk'
  });
  // Guadua: matas a orillas del río y las quebradas
  placeSpecies(props.guadua, 60, 5000, {
    margin: 36, waterEdge: 4, maxWaterDist: 34, minAboveWater: 0.6, maxSlope: 0.7, exclusionR: 3.0, registerR: 2.8,
    scaleMin: 0.8, scaleRange: 0.5, key: 'guadua', trunkH: 8, tag: 'tree_trunk'
  });
  placeSpecies(props.plantains, 60, 2000, {
    margin: 40, waterEdge: 5, minAboveWater: 1.0, maxSlope: 0.55, exclusionR: 1.8, registerR: 1.6,
    scaleMin: 0.8, scaleRange: 0.45, forbidTrail: true, key: 'plantains', trunkH: 3.2, tag: 'tree_trunk'
  });

  return {
    props
  };
}
