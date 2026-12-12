// tools/split_tank_tracks.mjs
// Prepara el tanque (client/assets/models/vehicles/tanque.glb, de Meshy) para moverse de verdad:
//   - quita de la carrocería las orugas y las ruedas, que venían fundidas en ella y quietas: el cliente pone una cadena de
//     eslabones que corre y ruedas que giran (client/js/world/vehicleTracks.js, con las medidas de TANK_TRACK);
//   - endereza el tubo del cañón (nodo `gun`): la simplificación lo dejó torcido y con la sección aplastada. Cada vértice
//     del tubo va a su distancia del eje, sobre la recta por la que sale el obús; conserva sus triángulos y su textura.
//
// Uso: node tools/split_tank_tracks.mjs [entrada.glb] [salida.glb]
// Origen y licencia del modelo: client/assets/models/CREDITOS.md (no cambia).
import { openVehicleGlb } from './lib/vehicleGlb.mjs';

const DEFAULT = 'client/assets/models/vehicles/tanque.glb';
const MARK = 'tracksSplit';
const inPath = process.argv[2] || DEFAULT;
const outPath = process.argv[3] || inPath;
const glb = await openVehicleGlb(inPath);
if (glb.isDone(MARK)) {
  console.log('ya está partido:', inPath);
  process.exit(0);
}

/** Hueco del tren de rodaje a cada lado (m): entre el costado del casco y los faldones, hasta debajo del guardabarros. */
const BAY = { x0: 1.12, x1: 1.72, y1: 0.99, z0: -4.75, z1: 2.1 };
const body = glb.trianglesOf('body');
// Jirones que quedan colgando por debajo de la panza del casco
const scrap = (q) => (q.c[1] < 0.56 && Math.abs(q.c[0]) > 0.86) || q.p.every((p) => p[1] < 0.34) || (q.c[2] > 1.5 && q.c[1] < 0.8 && Math.abs(q.c[0]) > 0.8);
const inBay = (p) => Math.abs(p[0]) > BAY.x0 && Math.abs(p[0]) < BAY.x1 && p[1] < BAY.y1 && p[2] > BAY.z0 && p[2] < BAY.z1;
console.log('orugas:', glb.filterTriangles(body, (q) => !q.p.every(inBay) && !scrap(q)), 'triángulos quitados de la carrocería');

/** Eje del cañón (x, y) y radio del tubo a lo largo de z: camisa, extractor de humos y boca. */
const BORE = { x: 0, y: 1.632, z0: 0.22 };
function radiusAt(z) {
  if (z > 4.62) return 0.104;
  if (z > 2.15 && z < 2.85) return 0.128;
  return 0.112 - 0.012 * Math.min(1, Math.max(0, (z - 0.4) / 4));
}
// La punta, en jirones: el último tramo del tubo lo pone el cliente (world/vehicleAmmo.js tankMuzzle)
const tip = glb.trianglesOf('gun');
console.log('boca:', glb.filterTriangles(tip, (q) => q.p.every((p) => p[2] < 4.45)), 'triángulos quitados');
const gun = glb.trianglesOf('gun');
const pos = gun.prim.getAttribute('POSITION');
const m = gun.node.getWorldMatrix();
// El nodo solo escala y traslada (lo escribió import_meshy_vehicle.mjs): la inversa es directa
const inv = (v) => [0, 1, 2].map((k) => (v[k] - m[12 + k]) / m[k * 5]);
let moved = 0;
for (let i = 0; i < gun.verts.length; i++) {
  const [x, y, z] = gun.verts[i];
  if (z < BORE.z0) continue;
  const a = Math.atan2(y - BORE.y, x - BORE.x);
  const r = radiusAt(z);
  // Del mantelete al tubo, en 25 cm
  const k = Math.min(1, (z - BORE.z0) / 0.25);
  const nx = x + (BORE.x + Math.cos(a) * r - x) * k;
  const ny = y + (BORE.y + Math.sin(a) * r - y) * k;
  pos.setElement(i, inv([nx, ny, z]));
  moved++;
}
console.log('cañón:', moved, 'vértices enderezados');
await glb.save(outPath, MARK);
console.log('escrito', outPath);
