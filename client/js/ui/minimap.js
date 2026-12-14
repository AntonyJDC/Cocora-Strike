// client/js/ui/minimap.js
// Minimapa táctico 176x176: terreno horneado una vez por mapa en un canvas fuera de pantalla y, cada 50 ms,
// tormenta, barrido de radar, avión y flecha del jugador encima. Fuera de la zona, una línea blanca hasta ella con los metros.

import { WATER_LEVEL, GRID_SIZE, WORLD_HALF, SURFACE, PLAYER_STATE } from '/shared/mapData.js';
import { zoneGuide, nextZoneX, nextZoneZ } from './zoneGuide.js';

/**
 * @param {object} deps
 * @param {HTMLCanvasElement} deps.canvas canvas visible del HUD
 * @param {object} deps.world VoxelWorld (planeMesh)
 * @param {object} deps.localPlayer LocalPlayerController
 * @param {() => object|null} deps.getStormState estado actual de la tormenta
 * @param {() => object|null} deps.getPlaneState estado actual del avión
 */
export function createMinimap({ canvas, world, localPlayer, getStormState, getPlaneState, getAirdrops = null, getPings = null }) {
  const ui = { minimapCanvas: canvas };
  const minimapBg = document.createElement('canvas');
  minimapBg.width = 176;
  minimapBg.height = 176;
  const minimapCtx = ui.minimapCanvas.getContext('2d');

  function bakeMinimapTerrain(mapData) {
    const ctx = minimapBg.getContext('2d');
    const size = minimapBg.width;
    ctx.clearRect(0, 0, size, size);

    const V = GRID_SIZE + 1;
    const cell = size / GRID_SIZE;

    for (let gz = 0; gz < GRID_SIZE; gz += 2) {
      for (let gx = 0; gx < GRID_SIZE; gx += 2) {
        const surf = mapData.surfaceGrid[gz * V + gx];
        const h = mapData.heightGrid[gz * V + gx];

        if (surf === SURFACE.RIVER_BED) ctx.fillStyle = WATER_LEVEL - h > 2.65 ? '#0e8aa8' : '#18b8d4';
        else if (surf === SURFACE.RIVER_SAND) ctx.fillStyle = '#ded09c';
        else if (surf === SURFACE.DIRT_TRAIL) ctx.fillStyle = '#b58250';
        else if (surf === SURFACE.SCORCHED_EARTH) ctx.fillStyle = '#382c25';
        else if (surf === SURFACE.LUMBER_EARTH) ctx.fillStyle = '#8b5e34';
        else if (surf === SURFACE.RUINS_STONE) ctx.fillStyle = '#78716c';
        else if (surf === SURFACE.CAVE_ROCK) ctx.fillStyle = '#475569';
        else if (surf === SURFACE.COFFEE_TERRACE) ctx.fillStyle = '#5a4b2c';
        else if (surf === SURFACE.TOWN_COBBLESTONE) ctx.fillStyle = '#94a3b8';
        else if (surf === SURFACE.ROCK_CLIFF) ctx.fillStyle = '#64748b';
        else if (h >= 24) ctx.fillStyle = '#256035';
        else ctx.fillStyle = '#3ca346';

        ctx.fillRect(gx * cell, gz * cell, Math.ceil(cell * 2), Math.ceil(cell * 2));
      }
    }

    const toPx = (val) => ((val + WORLD_HALF) / (WORLD_HALF * 2)) * size;

    // Puentes arqueados de piedra
    ctx.fillStyle = '#cbd5e1';
    for (const br of mapData.bridges) {
      const bw = Math.max(8, ((br.totalHalf || br.spanHalf) * 2 / (WORLD_HALF * 2)) * size);
      ctx.fillRect(toPx(br.x) - bw * 0.5, toPx(br.z) - 2, bw, 4);
    }

    // Monumento COCORA
    if (mapData.cocoraMonument) {
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(toPx(mapData.cocoraMonument.x) - 5, toPx(mapData.cocoraMonument.z) - 2, 10, 4);
    }

    // Helicóptero estrellado
    if (mapData.helicopterWreck) {
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(toPx(mapData.helicopterWreck.x), toPx(mapData.helicopterWreck.z), 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Retícula sutil tipo radar
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size * 0.5, 0);
    ctx.lineTo(size * 0.5, size);
    ctx.moveTo(0, size * 0.5);
    ctx.lineTo(size, size * 0.5);
    ctx.arc(size * 0.5, size * 0.5, size * 0.30, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Píxeles del lienzo por píxel de pantalla (en el móvil el mapa es la mitad de grande: la cifra, el doble)
  let canvasScale = 1;
  let scaleIn = 0;
  const fontFamily = getComputedStyle(canvas).getPropertyValue('--game-font') || 'sans-serif';

  /** Línea del jugador al borde de la zona. */
  function drawZoneLine(x0, y0, x1, y1) {
    minimapCtx.save();
    minimapCtx.lineCap = 'round';
    minimapCtx.beginPath();
    minimapCtx.moveTo(x0, y0);
    minimapCtx.lineTo(x1, y1);
    minimapCtx.strokeStyle = 'rgba(9, 13, 22, 0.7)';
    minimapCtx.lineWidth = 2.4 * canvasScale + 1.6;
    minimapCtx.stroke();
    minimapCtx.strokeStyle = '#ffffff';
    minimapCtx.lineWidth = 1.5 * canvasScale;
    minimapCtx.stroke();
    minimapCtx.restore();
  }
  /** Los metros, junto a la mitad de la línea y siempre dentro del mapa redondo. */
  function drawZoneMeters(x0, y0, x1, y1, dist, size) {
    const px = Math.round((canvasScale > 1.3 ? 11 : 13) * canvasScale);
    const text = `${Math.max(1, Math.round(dist))} m`;
    minimapCtx.save();
    minimapCtx.font = `700 ${px}px ${fontFamily}`;
    minimapCtx.textAlign = 'center';
    minimapCtx.textBaseline = 'middle';
    const halfW = minimapCtx.measureText(text).width / 2;
    const half = size / 2;
    // A un lado de la línea: el que da hacia el centro del mapa
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    let nx = -(y1 - y0) / len;
    let ny = (x1 - x0) / len;
    let x = (x0 + x1) / 2;
    let y = (y0 + y1) / 2;
    if (nx * (half - x) + ny * (half - y) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const off = 5 + Math.abs(nx) * halfW + Math.abs(ny) * px * 0.6;
    x += nx * off;
    y += ny * off;
    const maxR = half - Math.hypot(halfW, px / 2) - 3;
    const r = Math.hypot(x - half, y - half);
    if (r > maxR) {
      x = half + ((x - half) / r) * maxR;
      y = half + ((y - half) / r) * maxR;
    }
    minimapCtx.lineJoin = 'round';
    minimapCtx.strokeStyle = 'rgba(9, 13, 22, 0.9)';
    minimapCtx.lineWidth = px * 0.28;
    minimapCtx.strokeText(text, x, y);
    minimapCtx.fillStyle = '#ffffff';
    minimapCtx.fillText(text, x, y);
    minimapCtx.restore();
  }

  function drawMinimap(elapsedSec = 0) {
    if (--scaleIn <= 0) {
      scaleIn = 40; // ~2 s: leer el tamaño en pantalla obliga a medir la página
      canvasScale = ui.minimapCanvas.width / (ui.minimapCanvas.clientWidth || ui.minimapCanvas.width);
    }
    const stormState = getStormState();
    const planeState = getPlaneState();
    const size = ui.minimapCanvas.width;
    minimapCtx.drawImage(minimapBg, 0, 0);

    const toMapCoord = (worldVal) => ((worldVal + WORLD_HALF) / (WORLD_HALF * 2)) * size;

    if (stormState) {
      const cx = toMapCoord(stormState.centerX);
      const cz = toMapCoord(stormState.centerZ);
      const r = (stormState.radius / (WORLD_HALF * 2)) * size;
      const tr = (stormState.targetRadius / (WORLD_HALF * 2)) * size;

      // Sombreado púrpura de la tormenta exterior en el minimapa
      minimapCtx.save();
      minimapCtx.beginPath();
      minimapCtx.rect(0, 0, size, size);
      minimapCtx.arc(cx, cz, Math.max(1, r), 0, Math.PI * 2, true);
      minimapCtx.fillStyle = 'rgba(126, 34, 206, 0.36)';
      minimapCtx.fill();
      minimapCtx.restore();

      minimapCtx.strokeStyle = 'rgba(255,255,255,0.65)';
      minimapCtx.lineWidth = 1.2;
      minimapCtx.beginPath();
      minimapCtx.arc(toMapCoord(nextZoneX(stormState)), toMapCoord(nextZoneZ(stormState)), Math.max(1, tr), 0, Math.PI * 2);
      minimapCtx.stroke();

      minimapCtx.strokeStyle = '#c084fc';
      minimapCtx.lineWidth = 2.4;
      minimapCtx.beginPath();
      minimapCtx.arc(cx, cz, Math.max(1, r), 0, Math.PI * 2);
      minimapCtx.stroke();
    }

    // Línea sutil de barrido radar
    const sweepAng = elapsedSec * 1.4;
    minimapCtx.strokeStyle = 'rgba(74, 222, 128, 0.25)';
    minimapCtx.lineWidth = 1.4;
    minimapCtx.beginPath();
    minimapCtx.moveTo(size * 0.5, size * 0.5);
    minimapCtx.lineTo(size * 0.5 + Math.cos(sweepAng) * size * 0.5, size * 0.5 + Math.sin(sweepAng) * size * 0.5);
    minimapCtx.stroke();

    if (planeState && planeState.active && world.planeMesh.visible) {
      const px = toMapCoord(world.planeMesh.position.x);
      const pz = toMapCoord(world.planeMesh.position.z);
      minimapCtx.fillStyle = '#facc15';
      minimapCtx.beginPath();
      minimapCtx.arc(px, pz, 4, 0, Math.PI * 2);
      minimapCtx.fill();
    }

    // Marcas (shared/pings.js): rombo del color de la marca
    const pings = getPings?.();
    if (pings?.length) {
      for (const pg of pings) {
        const px = toMapCoord(pg.x);
        const pz = toMapCoord(pg.z);
        minimapCtx.save();
        minimapCtx.translate(px, pz);
        minimapCtx.rotate(Math.PI / 4);
        minimapCtx.fillStyle = pg.color;
        minimapCtx.strokeStyle = '#111';
        minimapCtx.lineWidth = 1.5;
        minimapCtx.fillRect(-4, -4, 8, 8);
        minimapCtx.strokeRect(-4, -4, 8, 8);
        minimapCtx.restore();
      }
    }

    // Paquete de suministros: punto de caída (cuadro verde que parpadea), cajas en tierra sin vaciar y el C-130
    const airdrops = getAirdrops?.();
    if (airdrops) {
      const blink = 0.55 + 0.45 * Math.sin(elapsedSec * 6);
      const drawCrate = (x, z, alpha) => {
        minimapCtx.fillStyle = `rgba(74, 222, 128, ${alpha})`;
        minimapCtx.strokeStyle = '#052e16';
        minimapCtx.lineWidth = 1.5;
        minimapCtx.fillRect(toMapCoord(x) - 4, toMapCoord(z) - 4, 8, 8);
        minimapCtx.strokeRect(toMapCoord(x) - 4, toMapCoord(z) - 4, 8, 8);
      };
      for (const t of airdrops.pendingTargets()) drawCrate(t.x, t.z, blink);
      for (const item of world.lootItemsData?.values() || []) if (item.airdrop) drawCrate(item.x, item.z, 0.95);
      minimapCtx.fillStyle = '#e5e7eb';
      for (const pl of airdrops.planes()) {
        minimapCtx.beginPath();
        minimapCtx.arc(toMapCoord(pl.x), toMapCoord(pl.z), 3.5, 0, Math.PI * 2);
        minimapCtx.fill();
      }
    }

    // Drones (shared/drones.js): enemigos que vio el Atlas (rojo, parpadean) y los drones en el aire
    if (world.droneSpotted?.size) {
      const a = 0.6 + 0.4 * Math.sin(elapsedSec * 10);
      minimapCtx.fillStyle = `rgba(239, 68, 68, ${a})`;
      minimapCtx.strokeStyle = '#450a0a';
      minimapCtx.lineWidth = 1.2;
      for (const s of world.droneSpotted.values()) {
        minimapCtx.beginPath();
        minimapCtx.arc(toMapCoord(s.x), toMapCoord(s.z), 3.6, 0, Math.PI * 2);
        minimapCtx.fill();
        minimapCtx.stroke();
      }
    }
    if (world.dronesById?.size) {
      for (const d of world.dronesById.values()) {
        minimapCtx.fillStyle = d.type === 'halcon' ? '#f43f5e' : '#38bdf8';
        const x = toMapCoord(d.root.position.x);
        const z = toMapCoord(d.root.position.z);
        minimapCtx.beginPath();
        minimapCtx.moveTo(x, z - 4);
        minimapCtx.lineTo(x + 3.5, z + 3);
        minimapCtx.lineTo(x - 3.5, z + 3);
        minimapCtx.closePath();
        minimapCtx.fill();
      }
    }

    if (localPlayer.active && localPlayer.alive) {
      const mx = toMapCoord(localPlayer.x);
      const mz = toMapCoord(localPlayer.z);
      const guide = localPlayer.state === PLAYER_STATE.PLANE ? null : zoneGuide(stormState, localPlayer.x, localPlayer.z);
      const gx = guide ? toMapCoord(guide.x) : 0;
      const gz = guide ? toMapCoord(guide.z) : 0;
      if (guide) drawZoneLine(mx, mz, gx, gz);
      minimapCtx.save();
      minimapCtx.translate(mx, mz);
      minimapCtx.rotate(-localPlayer.yaw + Math.PI);

      // Cono de visión + Flecha direccional blanca con borde oscuro
      minimapCtx.fillStyle = 'rgba(250, 204, 21, 0.20)';
      minimapCtx.beginPath();
      minimapCtx.moveTo(0, 0);
      minimapCtx.lineTo(-9, -18);
      minimapCtx.lineTo(9, -18);
      minimapCtx.closePath();
      minimapCtx.fill();

      minimapCtx.fillStyle = '#ffffff';
      minimapCtx.strokeStyle = '#090d16';
      minimapCtx.lineWidth = 1.8;
      minimapCtx.beginPath();
      minimapCtx.moveTo(0, -6.5);
      minimapCtx.lineTo(5.2, 5.2);
      minimapCtx.lineTo(0, 2.6);
      minimapCtx.lineTo(-5.2, 5.2);
      minimapCtx.closePath();
      minimapCtx.fill();
      minimapCtx.stroke();
      minimapCtx.restore();
      if (guide) drawZoneMeters(mx, mz, gx, gz, guide.dist, size);
    }
  }

  return { bake: bakeMinimapTerrain, draw: drawMinimap };
}
