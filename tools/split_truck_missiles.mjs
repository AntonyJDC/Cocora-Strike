// tools/split_truck_missiles.mjs
// Quita de la rampa del camión lanzamisiles (client/assets/models/vehicles/camion_misiles.glb, nodo `gun`, una sola
// malla de Meshy con los dos misiles fundidos en ella) los triángulos de los misiles y de los pistones partidos entre la
// rampa y la plataforma. El cliente dibuja en su sitio cada misil y los pistones como piezas aparte
// (client/js/world/vehicleAmmo.js: un misil limpio en cada riel, que se va al dispararlo y vuelve al recargar).
// No mueve ni recalcula vértices: la carcasa que queda se ve igual.
//
// Medidas (m, ejes del vehículo, con la rampa como viene en el modelo): se ajusta un cilindro a los triángulos claros de
// cada lado (la pintura blanca de los misiles; la rampa es oscura) y se imprime su eje, su inclinación y su radio:
// son las de client/js/world/vehicleAmmo.js TRUCK_MISSILE y shared/vehicles.js (muzzles, gunRest).
//
// Uso: node tools/split_truck_missiles.mjs [entrada.glb] [salida.glb]
// Origen y licencia del modelo: client/assets/models/CREDITOS.md (no cambia: solo se le quitan triángulos).
import { openVehicleGlb, triNormal } from './lib/vehicleGlb.mjs';

const DEFAULT = 'client/assets/models/vehicles/camion_misiles.glb';
const MARK = 'missilesSplit';
const inPath = process.argv[2] || DEFAULT;
const outPath = process.argv[3] || inPath;
const glb = await openVehicleGlb(inPath);
const { trianglesOf, filterTriangles } = glb;
if (glb.isDone(MARK)) {
  console.log('ya está partido:', inPath);
  process.exit(0);
}

const gun = trianglesOf('gun');
/** Eje de un misil: x = x0 + dx·z, y = y0 + dy·z, radio r. */
function fitMissile(side) {
  const pts = gun.tris
    .filter((q) => q.lum > 0.5 && q.c[0] * side > 0 && q.c[2] > -3.2 && q.c[2] < 0.1)
    .flatMap((q) => q.p)
    .filter((p) => Math.abs(Math.abs(p[0]) - 0.645) < 0.28 && p[1] > 3.3 + 0.2 * (p[2] + 3));
  const radial = (a, p) => Math.hypot(p[0] - (a[0] + a[1] * p[2]), (p[1] - (a[2] + a[3] * p[2])) * Math.cos(Math.atan(a[3])));
  const cost = (a) => pts.reduce((s, p) => s + Math.min(0.0016, (radial(a, p) - a[4]) ** 2), 0);
  let a = [0.645 * side, 0, 4.25, 0.2, 0.215];
  let step = [0.05, 0.02, 0.05, 0.02, 0.02];
  for (let it = 0; it < 300; it++) {
    let better = false;
    for (let k = 0; k < 5; k++) {
      for (const d of [1, -1]) {
        const b = a.slice();
        b[k] += d * step[k];
        if (cost(b) < cost(a)) {
          a = b;
          better = true;
        }
      }
    }
    if (!better) step = step.map((x) => x / 1.6);
  }
  return { a, dist: (p) => radial(a, p) };
}
const missiles = { 1: fitMissile(1), [-1]: fitMissile(-1) };
for (const s of [1, -1]) console.log(`misil ${s > 0 ? 'izquierdo (+X)' : 'derecho (-X)'}: x0 dx y0 dy r =`, missiles[s].a.map((x) => +x.toFixed(4)).join(' '), 'inclinación', Math.atan(missiles[s].a[3]).toFixed(4));

/**
 * De la rampa queda la viga de abajo: fuera todo lo que sube por encima de la panza de los misiles (su piel, sus aletas,
 * los jirones de las abrazaderas pegados a ellos), lo claro (pintura de los misiles y puntas de los pistones) y las
 * aletas de abajo, que asoman a los lados por detrás. El riel, las cunas y las abrazaderas los pone el cliente.
 */
function isBeam(q) {
  const { a } = missiles[q.c[0] > 0 ? 1 : -1];
  if (q.c[2] > -1.1) return false; // las abrazaderas de delante, en jirones
  const top = q.c[2] > -1.6 ? -0.42 : -0.27;
  if (q.p.some((p) => p[1] - (a[2] + a[3] * p[2]) > top)) return false;
  if (q.lum > 0.42) return false;
  return !(q.c[2] < -3.2 && q.p.some((p) => Math.abs(p[0]) > 0.95));
}
console.log('misiles:', filterTriangles(gun, isBeam), 'triángulos quitados de la rampa');
// La otra mitad de los pistones (dos púas que suben de la plataforma)
const turret = trianglesOf('turret');
console.log('pistones:', filterTriangles(turret, (q) => !(q.c[2] > -2.3 && q.p.some((p) => p[1] > 2.42 && Math.abs(p[0]) > 0.55))), 'triángulos quitados de la plataforma');

// Ventanas de la cabina: pintadas de negro en la malla, con el conductor detrás. Fuera: el cliente pone vidrios
// transparentes y el interior (world/vehicleModels.js CABINS.camion_misiles)
const body = trianglesOf('body');
function isWindow(q) {
  const [x, y, z] = q.c;
  // Jirones de los marcos dentro del hueco del parabrisas
  if (Math.abs(x) < 1.12 && y > 2.4 && y < 2.76 && z > 3.7 && z < 4.25) return true;
  if (q.lum > 0.2 || z < 2.85 || z > 4.22 || y < 2.22 || y > 2.95 || Math.abs(x) > 1.3) return false;
  const n = triNormal(q.p);
  return (n[2] > 0.5 && Math.abs(x) < 1.2) || Math.abs(n[0]) > 0.75;
}
console.log('ventanas:', filterTriangles(body, (q) => !isWindow(q)), 'triángulos quitados de la cabina');
// Restos de las abrazaderas que se quedaron en la carrocería, flotando sobre ella
const floating = trianglesOf('body');
console.log('abrazaderas:', filterTriangles(floating, (q) => !(q.c[1] > 3.2 && q.c[2] > -2.5 && q.c[2] < 1.2)), 'triángulos quitados');

await glb.save(outPath, MARK);
console.log('escrito', outPath);
