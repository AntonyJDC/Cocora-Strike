// tools/open_buggy_hatch.mjs
// Abre en el techo del buggy militar (client/assets/models/vehicles/buggy_militar.glb, de Meshy) el hueco donde va de pie
// el artillero: quita el fardo que había justo detrás de la ametralladora y los travesaños del centro, que le cruzaban el
// cuerpo y tapaban la vista en primera persona. El cliente pone un marco alrededor (world/vehicleCabins.js, hatch).
//
// Uso: node tools/open_buggy_hatch.mjs [entrada.glb] [salida.glb]
// Origen y licencia del modelo: client/assets/models/CREDITOS.md (no cambia: solo se le quitan triángulos).
import { openVehicleGlb } from './lib/vehicleGlb.mjs';

const DEFAULT = 'client/assets/models/vehicles/buggy_militar.glb';
const MARK = 'hatchOpen';
const inPath = process.argv[2] || DEFAULT;
const outPath = process.argv[3] || inPath;
const glb = await openVehicleGlb(inPath);
if (glb.isDone(MARK)) {
  console.log('ya está abierto:', inPath);
  process.exit(0);
}
/** Cajas que se vacían (m, ejes del vehículo): [x0, x1, y0, y1, z0, z1], por el centro de cada triángulo. */
const CUT = [
  [-0.34, 0.34, 1.7, 2.35, -0.92, 0.02], // hueco del artillero
  [-0.3, 0.3, 2.0, 2.4, -0.95, 0.3] // el fardo, hasta el arma
];
const inBox = (p, b) => p[0] > b[0] && p[0] < b[1] && p[1] > b[2] && p[1] < b[3] && p[2] > b[4] && p[2] < b[5];
const body = glb.trianglesOf('body');
console.log('techo:', glb.filterTriangles(body, (q) => !CUT.some((b) => inBox(q.c, b))), 'triángulos quitados');
await glb.save(outPath, MARK);
console.log('escrito', outPath);
