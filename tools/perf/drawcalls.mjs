// tools/perf/drawcalls.mjs
// Estima las llamadas de dibujo del mundo SIN navegador: construye VoxelWorld con el mapa real (DOM simulado),
// coloca la cámara en escenarios fijos y cuenta las mallas visibles que pasan el frustum culling (pasada
// principal) y las que proyectan sombra dentro de la cámara de sombras. No incluye jugadores, botín, fauna
// ni modelos GLB (se cargan por red en el navegador), así que es una cota inferior útil para comparar cambios.
// Uso: npm run perf:drawcalls   (la cifra real en partida: abrir el juego con ?perf)
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'loader.mjs')).href);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const noop = () => {};
const ctx = new Proxy({}, { get: (t, k) => k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop: noop }) :
  k === 'getImageData' || k === 'createImageData' ? (x, y, w = 1, h = 1) => ({ data: new Uint8ClampedArray((w || 1) * (h || 1) * 4), width: w, height: h }) :
  k === 'measureText' ? () => ({ width: 10 }) : noop, set: () => true });
const mkCanvas = () => ({ width: 64, height: 64, style: {}, getContext: () => ctx, addEventListener: noop, toDataURL: () => '' });
globalThis.window = { location: { search: '' }, devicePixelRatio: 1, innerWidth: 1920, innerHeight: 1080,
  localStorage: { getItem: () => null, setItem: noop }, addEventListener: noop };
globalThis.document = { createElement: (t) => t === 'canvas' ? mkCanvas() : { style: {}, appendChild: noop, getContext: () => ctx },
  createElementNS: () => mkCanvas(), body: { appendChild: noop } };
globalThis.self = globalThis;

const THREE = await import(pathToFileURL(path.join(ROOT, 'node_modules/three/build/three.module.js')).href);
const { VoxelWorld } = await import(pathToFileURL(path.join(ROOT, 'client/js/world/world.js')).href);
const scene = new THREE.Scene();
const t0 = performance.now();
const world = new VoxelWorld(scene);
const map = world.buildFromSeed(202699);
const buildMs = performance.now() - t0;

const camera = new THREE.PerspectiveCamera(72, 1920 / 1080, 0.06, 1150);
const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), sph = new THREE.Sphere();

function count(cam) {
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
  scene.updateMatrixWorld(true);
  let calls = 0, tris = 0;
  scene.traverseVisible((o) => {
    if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
    if (o.isInstancedMesh && o.count === 0) return;
    if (o.material && !Array.isArray(o.material) && o.material.visible === false) return; // three no lo dibuja
    if (o.frustumCulled && !o.isSprite) {
      if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); sph.copy(o.boundingSphere); }
      else { const g = o.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); sph.copy(g.boundingSphere); }
      sph.applyMatrix4(o.matrixWorld);
      if (!frustum.intersectsSphere(sph)) return;
    }
    calls++;
    if (o.isMesh && o.geometry) {
      const g = o.geometry; const n = (g.index ? g.index.count : g.attributes.position.count) / 3;
      tris += n * (o.isInstancedMesh ? o.count : 1);
    }
  });
  return { calls, tris: Math.round(tris) };
}
function shadowCount() {
  const sl = world.sunLight; sl.updateMatrixWorld(); sl.target.updateMatrixWorld();
  sl.shadow.updateMatrices(sl);
  const f = sl.shadow.getFrustum ? sl.shadow.getFrustum() : null;
  let calls = 0;
  scene.traverseVisible((o) => {
    if (!o.isMesh || !o.castShadow || o.material?.visible === false) return;
    if (o.isInstancedMesh && o.count === 0) return;
    if (o.frustumCulled && f) {
      if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); sph.copy(o.boundingSphere); }
      else { const g = o.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); sph.copy(g.boundingSphere); }
      sph.applyMatrix4(o.matrixWorld); if (!f.intersectsSphere(sph)) return;
    }
    calls++;
  });
  return calls;
}

function scenario(name, x, z, agl, lookX, lookZ, pitch = 0) {
  const g = map.getTerrainHeightAt(x, z);
  const viewer = { x, y: g + agl, z };
  camera.position.set(x, g + agl, z);
  camera.lookAt(x + lookX, g + agl + pitch, z + lookZ);
  for (let i = 0; i < 3; i++) {
    world.update(0.016, 1 + i * 0.016, null, null, viewer);
    world.updateRenderBudget(viewer, camera, 0.3);
  }
  // Disparos y humo: llenar algo el pool para ver el costo de las partículas
  for (let i = 0; i < 40; i++) world._acquireParticle(x, g + 1, z + 5, 0, 1, 0, Object.values(world.poolMats)[i % 4], 2, 0, 1, 0);
  for (let i = 0; i < 6; i++) world._acquireTracer(x, g + 1.5, z, x + 50, g + 2, z + 60, i % 2 === 0);
  world.update(0.016, 2, null, null, viewer);
  const main = count(camera);
  const sh = shadowCount();
  console.log(`${name.padEnd(28)} main=${String(main.calls).padStart(5)}  sombra=${String(sh).padStart(4)}  total≈${String(main.calls + sh).padStart(5)}  tris=${(main.tris / 1e6).toFixed(2)}M  tilesVisibles=${world.foliageVisibleTiles ?? '-'}/${world.foliageTiles?.length ?? '-'}`);
}

console.log(`mundo construido en ${buildMs.toFixed(0)} ms; objetos en escena: ${(() => { let n = 0; scene.traverse(() => n++); return n; })()}`);
// Junto a una finca destructible (las únicas casas del mapa)
const b = map.destructibleHouses[Math.floor(map.destructibleHouses.length / 2)];
scenario('suelo, finca (mirando +x)', b.x - 20, b.z, 1.7, 1, 0);
scenario('suelo, finca (mirando -z)', b.x - 20, b.z, 1.7, 0, -1);
scenario('suelo, valle centro', 0, 0, 1.7, 1, 0.3);
scenario('caída libre 120 m', 40, 40, 120, 1, 1, -60);
scenario('avión 198 m', -150, 0, 198, 1, 0.2, -50);

// ---- desglose del escenario pueblo ----
{
  const g0 = map.getTerrainHeightAt(b.x - 20, b.z);
  camera.position.set(b.x - 20, g0 + 1.7, b.z); camera.lookAt(b.x + 80, g0 + 1.7, b.z);
  camera.updateMatrixWorld(); pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
  const groups = { terrain: world.terrainGroup, structures: world.structuresGroup, foliage: world.foliageGroup, pool: world.poolGroup };
  const tally = new Map(); const kinds = new Map();
  for (const [name, grp] of Object.entries(groups)) {
    grp.traverseVisible((o) => {
      if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
      if (o.isInstancedMesh && o.count === 0) return;
      if (o.material && !Array.isArray(o.material) && o.material.visible === false) return;
      if (o.frustumCulled && !o.isSprite) {
        if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); sph.copy(o.boundingSphere); }
        else { const g = o.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); sph.copy(g.boundingSphere); }
        sph.applyMatrix4(o.matrixWorld); if (!frustum.intersectsSphere(sph)) return;
      }
      tally.set(name, (tally.get(name) || 0) + 1);
      if (name === 'structures') {
        const m = o.material; const why = o.isSprite ? 'sprite' : Array.isArray(m) ? 'multimat' : m.transparent ? 'transparent' : o.userData.keepSeparate ? 'keepSeparate' : (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) ? 'onBeforeRender' : o.isInstancedMesh ? 'instanced' : 'opaco';
        let anc = o; let tag = ''; while (anc && anc !== grp) { if (world.doorVisuals && [...world.doorVisuals.values()].some(d => d.pivot === anc)) tag = 'puerta'; if ([...world.windowVisuals.values()].some(w => w.group === anc)) tag = 'ventana'; anc = anc.parent; }
        const k = `${why}${tag ? ' (' + tag + ')' : ''} · ${o.type} · ${m?.type || ''} ${m?.name || ''}`.trim();
        kinds.set(k, (kinds.get(k) || 0) + 1);
      }
    });
  }
  let other = 0; scene.traverseVisible(o => { if ((o.isMesh||o.isLine||o.isPoints||o.isSprite) && !Object.values(groups).some(g => { let a=o; while(a){ if(a===g) return true; a=a.parent;} return false; })) other++; });
  console.log('desglose pueblo:', Object.fromEntries(tally), 'otros(no culled)=', other);
  console.log([...kinds].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${String(v).padStart(5)}  ${k}`).join('\n'));
}
