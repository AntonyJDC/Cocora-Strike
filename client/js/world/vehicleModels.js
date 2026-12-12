// client/js/world/vehicleModels.js
// Modelos por código de los vehículos de tierra (Hummer, moto TTR de enduro y bicicleta), a escala real y con las
// medidas de shared/vehicles.js: origen en el suelo bajo el centro, +Z adelante, +X a la izquierda del conductor.
// Una plantilla por tipo (geometría y materiales compartidos); cada copia trae sus piezas animables:
//   parts.wheels      — giran sobre su +X con la velocidad (rotation.x)
//   parts.steerPivots — viran sobre +Y con la dirección (rotation.y): ruedas delanteras, horquilla
//   parts.handlebar   — manubrio de la moto y la bici (el mismo pivote de la horquilla), null en el Hummer
//   parts.steeringWheel — volante del Hummer (gira sobre su +Z con la dirección), null en moto y bici
//   parts.grips       — { left, right }: puntos donde el conductor agarra el volante, el manubrio o los mandos del
//                       helicóptero (siguen el giro); su marco dice cómo va la mano (gripFrame)
//   parts.controls    — mandos que se mueven (applyVehicleControls): wheelHandL / wheelHandR (las manos en el aro), throttle (puño
//                       del gas), leverR / leverL (manetas), cyclic, collective, pedalL / pedalR
//   parts.occluders   — mallas que agarran las manos (aro, puños, empuñaduras): tapan los dedos en primera persona
// Los materiales pasan por `configureVehicleModels({ makeMat, markShared })` (el juego usa sus materiales toon).
import * as THREE from 'three';
import { VEHICLE_TYPES } from '../../../shared/vehicles.js';
import { buildLittleBird } from '../../../Modelos 3D/ah6LittleBird.js';
import { WHEEL_TURN_RATIO, wheelHandAngles, throttleTwist, leverPull, cyclicTilt, collectiveLift } from './vehicleControls.js';
import { configureVehicleAmmo, addTruckLauncher, addHeliWeapons, partsMesh } from './vehicleAmmo.js';
import { mergeLooseMeshes, PartsBuilder } from './vehicleParts.js';


export const VEHICLE_MODEL_IDS = Object.freeze(['hummer', 'moto', 'bicycle', 'helicopter', 'humvee', 'humvee_torreta', 'tanque', 'camion_misiles', 'buggy_militar', 'littlebird']);
/**
 * Vehículos con carrocería de Meshy (client/assets/models/vehicles/<id>.glb, tools/import_meshy_vehicle.mjs): la
 * plantilla `vehicle_<id>` de cocoraAssets (COCORA_MODELS). Sin ella (pruebas en Node) se dibujan como el Hummer.
 */
export const MESHY_VEHICLE_IDS = Object.freeze(['humvee', 'humvee_torreta', 'tanque', 'camion_misiles', 'buggy_militar']);

let makeMat = (m) => m;
let markShared = () => {};
/** @type {(key: string) => THREE.Object3D | null} */
let createModel = () => null;
/** @type {((weaponId: string) => any) | null} arma emplazada (player/deployProps.createDeployProp): la M2 de la torreta */
let createDeployed = null;
/** @type {((scale: number) => THREE.Object3D) | null} fogonazo (player/muzzleFlash.createMuzzleFlash) */
let createFlash = null;
/**
 * (createDeployed y createFlash se pasan desde fuera: sus módulos solo cargan en el navegador)
 * @param {{ makeMat?: (m: THREE.Material) => THREE.Material, markShared?: (r: object) => void,
 *   createModel?: (key: string) => THREE.Object3D | null, createDeployed?: (weaponId: string) => any,
 *   createFlash?: (scale: number) => THREE.Object3D }} cfg
 */
export function configureVehicleModels(cfg) {
  if (cfg.makeMat) makeMat = cfg.makeMat;
  if (cfg.markShared) markShared = cfg.markShared;
  if (cfg.createModel) createModel = cfg.createModel;
  if (cfg.createDeployed) createDeployed = cfg.createDeployed;
  if (cfg.createFlash) createFlash = cfg.createFlash;
  configureVehicleAmmo(cfg);
}

const _mats = new Map();
function mat(key, color, opts = {}) {
  if (!_mats.has(key)) {
    const { opacity, ...rest } = opts;
    const m = makeMat(new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.15, ...rest }));
    // Vidrio: se ve a través (desde la cabina en 1ª persona y desde fuera)
    if (opacity != null) {
      m.transparent = true;
      m.opacity = opacity;
      m.depthWrite = false;
    }
    markShared(m);
    _mats.set(key, m);
  }
  return _mats.get(key);
}

/** Caja con su centro en (x, y, z). */
function box(parent, w, h, d, x, y, z, material, rx = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  markShared(g);
  const m = new THREE.Mesh(g, material);
  m.position.set(x, y, z);
  m.rotation.x = rx;
  m.castShadow = true;
  parent.add(m);
  return m;
}

/** Tubo de radio r entre dos puntos. */
function tube(parent, a, b, r, material, seg = 8) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  markShared(g);
  const m = new THREE.Mesh(g, material);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  m.castShadow = true;
  parent.add(m);
  return m;
}

/** Punto de agarre (sin geometría) en `parent`, en (x, y, z). */
function grip(parent, name, x, y, z) {
  const g = new THREE.Object3D();
  g.name = name;
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}

/**
 * Marco de un agarre (el mismo convenio que el puño del soldado, handGrip.measureFistGrip): +Z = eje de lo agarrado
 * saliendo del puño por el lado del pulgar, +Y = hacia donde apuntan los nudillos (de la muñeca a los dedos). Las manos
 * de primera y tercera persona se orientan con él (y lo siguen cuando la pieza gira).
 * @param {THREE.Object3D} node
 * @param {number[]} knuckles en ejes del padre (se quita lo que tenga del eje del pulgar)
 * @param {number[]} thumb en ejes del padre
 */
function gripFrame(node, knuckles, thumb) {
  const z = new THREE.Vector3(...thumb).normalize();
  const y = new THREE.Vector3(...knuckles);
  y.addScaledVector(z, -y.dot(z)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  node.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  return node;
}

/** Radio del aro del volante del Hummer (m). */
const WHEEL_RIM_R = 0.17;

/** Pivote con nombre en `parent`, en (x, y, z). */
function pivotAt(parent, name, x, y, z) {
  const p = new THREE.Group();
  p.name = name;
  p.position.set(x, y, z);
  parent.add(p);
  return p;
}

/**
 * Puños, manetas y puntos de agarre de un manubrio (moto y bici) en el pivote de la dirección: puño de goma de 11 cm a
 * cada lado (el derecho, en la moto, en su pivote: gira con el gas), maneta de freno delante de cada puño (en la moto la
 * izquierda es el embrague) y los agarres en el centro de cada puño, nudillos hacia delante y algo abajo, pulgares hacia
 * dentro.
 * @param {THREE.Object3D} pivot
 * @param {number} halfW media anchura del manubrio (m)
 * @param {number} y altura del manubrio
 * @param {number} z
 * @param {number} r radio del puño
 * @param {boolean} twist puño derecho del acelerador (moto)
 * @param {boolean} leftBrake la maneta izquierda es un freno (bici) y no un embrague
 */
function handlebarGrips(pivot, halfW, y, z, r, twist, leftBrake) {
  const black = mat('motoBlack', '#1f1f20');
  const lever = mat('lever', '#8d9196', { metalness: 0.6, roughness: 0.4 });
  const len = 0.11;
  const gx = halfW - len / 2 - 0.01;
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R';
    const holder = s < 0 && twist ? pivotAt(pivot, 'throttle', -gx, y, z) : pivotAt(pivot, `gripPivot_${side}`, s * gx, y, z);
    const sleeve = tube(holder, [-len / 2, 0, 0], [len / 2, 0, 0], r, black, 10);
    sleeve.userData.handOccluder = true;
    gripFrame(grip(holder, `grip_${side}`, 0, 0, 0), [0, -0.3, 1], [-s, 0, 0]);
    // Maneta: pivota en su soporte junto al puño (hacia dentro) y se extiende hacia fuera por delante del puño
    const perch = s * (gx - len / 2 - 0.012);
    box(pivot, 0.03, 0.025, 0.035, perch, y, z + 0.02, lever);
    const lp = pivotAt(pivot, `lever_${side}`, perch, y, z + 0.035);
    lp.userData.brake = s < 0 || leftBrake;
    box(lp, len + 0.02, 0.01, 0.016, s * ((len + 0.02) / 2 + 0.005), -0.004, 0.025, lever);
  }
}

/**
 * Rueda: neumático y llanta en un grupo que gira sobre +X (parts.wheels), colgado de `parent` en (x, r, z).
 * @param {'car' | 'knobby' | 'bike'} kind
 */
function wheel(parent, x, z, r, width, kind, name) {
  const spin = new THREE.Group();
  spin.name = name;
  spin.position.set(x, r, z);
  parent.add(spin);
  const tire = mat('tire', '#1c1c1b', { roughness: 0.95, metalness: 0 });
  if (kind === 'car') {
    const g = new THREE.CylinderGeometry(r, r, width, 20);
    g.rotateZ(Math.PI / 2);
    markShared(g);
    spin.add(new THREE.Mesh(g, tire));
    const rim = new THREE.CylinderGeometry(r * 0.58, r * 0.58, width + 0.02, 10);
    rim.rotateZ(Math.PI / 2);
    markShared(rim);
    spin.add(new THREE.Mesh(rim, mat('rim', '#6b6f63', { metalness: 0.5, roughness: 0.5 })));
    // Tuercas: se ve que la rueda gira
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      box(spin, width + 0.04, 0.05, 0.05, 0, Math.cos(a) * r * 0.32, Math.sin(a) * r * 0.32, mat('rim', '#6b6f63'));
    }
  } else {
    const tubeR = kind === 'bike' ? 0.022 : 0.065;
    const g = new THREE.TorusGeometry(r - tubeR, tubeR, 8, 28);
    g.rotateY(Math.PI / 2);
    markShared(g);
    spin.add(new THREE.Mesh(g, tire));
    const hub = new THREE.CylinderGeometry(0.05, 0.05, kind === 'bike' ? 0.1 : 0.16, 10);
    hub.rotateZ(Math.PI / 2);
    markShared(hub);
    const metal = mat('spoke', '#a9aca6', { metalness: 0.7, roughness: 0.35 });
    spin.add(new THREE.Mesh(hub, metal));
    const n = kind === 'bike' ? 8 : 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI;
      const s = box(spin, 0.008, (r - tubeR * 2) * 2, 0.008, 0, 0, 0, metal);
      s.rotation.x = a;
    }
  }
  return spin;
}

// ------------------------------------------------------------------- Hummer
/**
 * Volante del conductor (asiento 0) con las manos a las 9 y a las 3, colgado de `root`.
 * @param {THREE.Object3D} root
 * @param {import('../../../shared/vehicles.js').VehicleSeat} drv
 */
function steeringWheelRig(root, drv) {
  const dark = mat('dark', '#2a2c28');
  // Volante a 41 cm de la cadera y 38 cm sobre ella: desde los ojos del conductor (camera.js) asoma abajo de la vista
  const tilt = new THREE.Group();
  tilt.name = 'steeringColumn';
  tilt.position.set(drv.x, drv.y + 0.38, drv.z + 0.41);
  // Como en un coche: la cara del volante mira al pecho del conductor (arriba del aro hacia el parabrisas, abajo hacia
  // él) y la columna baja desde el centro hacia el tablero
  tilt.rotation.x = 0.5;
  root.add(tilt);
  tube(tilt, [0, 0, 0.03], [0, 0, 0.22], 0.025, dark); // columna hacia el tablero, bajo el centro
  const sw = new THREE.Group();
  sw.name = 'steerwheel';
  tilt.add(sw);
  const ringG = new THREE.TorusGeometry(WHEEL_RIM_R, 0.018, 8, 24);
  markShared(ringG);
  const ring = new THREE.Mesh(ringG, mat('wheelGrip', '#4b4a43'));
  ring.userData.handOccluder = true;
  sw.add(ring);
  for (const a of [0, Math.PI, -Math.PI / 2]) {
    const sp = box(sw, 0.16, 0.022, 0.02, Math.cos(a) * 0.085, Math.sin(a) * 0.085, 0, dark);
    sp.rotation.z = a;
  }
  // Manos a las 9 y a las 3 (+X es la izquierda del conductor): cada una en su pivote, que sigue al volante hasta donde
  // llega (vehicleControls.wheelHandAngles: la que sube acompaña más que la que baja). Pulgares por el aro, nudillos
  // atravesando el aro hacia delante
  for (const [s, side] of [[1, 'L'], [-1, 'R']]) {
    const hand = pivotAt(tilt, `wheelHand_${side}`, 0, 0, 0);
    gripFrame(grip(hand, `grip_${side}`, s * WHEEL_RIM_R, 0, 0), [-s * 0.35, 0, 1], [0, 1, 0]);
  }
}

/** @param {string} [id] tipo (los Humvee sin su GLB se dibujan así, con sus ruedas y asientos) */
function buildHummer(id = 'hummer') {
  const t = VEHICLE_TYPES[id];
  const root = new THREE.Group();
  const olive = mat('olive', '#5a6236');
  const dark = mat('dark', '#2a2c28');
  const glass = mat('glass', '#3b4f5c', { roughness: 0.15, metalness: 0.4, opacity: 0.32 });
  const light = mat('light', '#efe6c4', { emissive: new THREE.Color('#5a5440') });
  // Chasis y bajos; bajo el capó, el bloque del motor (la cabina queda hueca: piso a 0,84 m)
  box(root, 1.98, 0.3, 4.3, 0, 0.69, 0, olive);
  box(root, 1.6, 0.18, 3.6, 0, 0.46, 0, dark);
  box(root, 1.98, 0.3, 1.3, 0, 0.99, 1.58, olive);
  // Capó (algo inclinado) y parrilla
  box(root, 2.0, 0.28, 1.32, 0, 1.19, 1.58, olive, -0.04);
  box(root, 1.7, 0.46, 0.08, 0, 0.9, 2.17, dark);
  for (let i = -3; i <= 3; i++) box(root, 0.06, 0.32, 0.04, i * 0.2, 0.92, 2.22, olive);
  box(root, 0.22, 0.12, 0.05, 0.62, 1.0, 2.22, light);
  box(root, 0.22, 0.12, 0.05, -0.62, 1.0, 2.22, light);
  // Defensas
  box(root, 2.12, 0.2, 0.2, 0, 0.58, 2.25, dark);
  box(root, 2.0, 0.18, 0.16, 0, 0.6, -2.27, dark);
  // Cabina: puertas (laterales), trasera y mamparo bajo el parabrisas, marco de ventanas, techo
  for (const x of [-0.96, 0.96]) box(root, 0.08, 0.56, 3.02, x, 1.08, -0.59, olive);
  box(root, 2.0, 0.56, 0.08, 0, 1.08, -2.08, olive);
  box(root, 2.0, 0.5, 0.1, 0, 1.11, 0.9, olive);
  const roofY = t.height - 0.04;
  box(root, 1.95, 0.08, 3.05, 0, roofY, -0.58, olive);
  for (const x of [-0.95, 0.95]) {
    for (const z of [0.9, 0.1, -0.85, -2.05]) box(root, 0.08, 0.5, 0.08, x, 1.6, z, olive);
    box(root, 0.03, 0.44, 0.72, x * 1.005, 1.6, 0.5, glass);
    box(root, 0.03, 0.44, 0.87, x * 1.005, 1.6, -0.375, glass);
    box(root, 0.03, 0.44, 1.12, x * 1.005, 1.6, -1.45, glass);
  }
  // Parabrisas (dos hojas) y luneta
  box(root, 1.86, 0.52, 0.06, 0, 1.6, 0.92, glass, 0.12);
  box(root, 0.06, 0.52, 0.08, 0, 1.6, 0.93, olive, 0.12);
  box(root, 1.9, 0.5, 0.06, 0, 1.6, -2.08, glass);
  // Interior: tablero, asientos (cojín a la altura de la cadera del sentado) y volante del conductor
  const seatMat = mat('seat', '#3a3528');
  // Tablero contra el mamparo del parabrisas (fino: el volante queda delante de él, no hundido)
  box(root, 1.86, 0.2, 0.1, 0, 1.25, 0.83, dark).name = 'dashboard';
  for (const s of t.seats) {
    box(root, 0.5, 0.1, 0.48, s.x, s.y - 0.07, s.z - 0.04, seatMat);
    box(root, 0.5, 0.56, 0.1, s.x, s.y + 0.2, s.z - 0.36, seatMat, -0.12);
  }
  steeringWheelRig(root, t.seats[0]);
  // Pasos de rueda
  for (const x of [-0.96, 0.96]) {
    box(root, 0.36, 0.1, 1.15, x, 1.08, 1.65, dark);
    box(root, 0.36, 0.1, 1.15, x, 1.08, -1.65, dark);
  }
  // Ruedas (delanteras con pivote de dirección)
  const steerPivots = [];
  t.wheels.forEach((w, i) => {
    if (w.z > 0) {
      const pivot = new THREE.Group();
      pivot.name = `steer_${i}`;
      pivot.position.set(w.x, 0, w.z);
      root.add(pivot);
      wheel(pivot, 0, 0, w.r, 0.36, 'car', `wheel_${i}`);
      steerPivots.push(pivot);
    } else {
      wheel(root, w.x, w.z, w.r, 0.36, 'car', `wheel_${i}`);
    }
  });
  return root;
}

// ------------------------------------------------------------------- Humvee de Meshy
/**
 * Parales de la cabina por dentro (x a cada lado, y de abajo arriba, z de cada paral): al GLB se le quitaron las caras
 * interiores de las ventanas (import_meshy_vehicle --see-through) y sin ellos desde dentro se veía el techo flotando.
 */
const MESHY_CABIN_FRAME = Object.freeze({
  humvee: { x: 0.96, y: [1.25, 1.9], z: [0.82, -0.08, -1.08], color: '#3f413e' }
});

/**
 * Carrocería del GLB con sus cuatro ruedas (nodos wheel_<i>, en el orden de t.wheels) colgadas de un eje que gira y,
 * las delanteras, de un pivote de dirección; asientos y volante como en el Hummer (el interior de Meshy no los trae a
 * la medida de la postura sentada).
 * @param {string} id
 */
function buildMeshyHumvee(id) {
  const t = VEHICLE_TYPES[id];
  const body = createModel(`vehicle_${id}`);
  if (!body) return buildHummer(id);
  const root = new THREE.Group();
  root.add(body);
  root.updateMatrixWorld(true);
  const tires = [];
  body.traverse((o) => {
    if (/^wheel_\d+$/.test(o.name)) tires.push(o);
  });
  for (const tire of tires) {
    const i = Number(tire.name.slice(6));
    const w = t.wheels[i];
    tire.name = `tire_${i}`;
    // Eje de la rueda: el origen del nodo es el centro de su caja (la cuantización del GLB lo movió), no el eje
    const spin = new THREE.Group();
    spin.name = `wheel_${i}`;
    if (w.z > 0) {
      const pivot = new THREE.Group();
      pivot.name = `steer_${i}`;
      pivot.position.set(w.x, 0, w.z);
      root.add(pivot);
      spin.position.set(0, w.r, 0);
      pivot.add(spin);
    } else {
      spin.position.set(w.x, w.r, w.z);
      root.add(spin);
    }
    spin.updateMatrixWorld(true);
    spin.attach(tire);
  }
  const seatMat = mat('seat', '#3a3528');
  for (const s of t.seats) {
    if (s.gunner) continue; // el artillero va de pie en la escotilla
    box(root, 0.5, 0.1, 0.48, s.x, s.y - 0.07, s.z - 0.04, seatMat);
    box(root, 0.5, 0.56, 0.1, s.x, s.y + 0.2, s.z - 0.36, seatMat, -0.12);
  }
  const frame = MESHY_CABIN_FRAME[id];
  if (frame) {
    const m = mat(`frame_${id}`, frame.color);
    const h = frame.y[1] - frame.y[0];
    const y = (frame.y[0] + frame.y[1]) / 2;
    for (const z of frame.z) for (const x of [-frame.x, frame.x]) box(root, 0.08, h, 0.1, x, y, z, m);
    // Parabrisas de dos hojas: el paral del medio
    box(root, 0.07, h, 0.06, 0, y, frame.z[0], m);
  }
  steeringWheelRig(root, t.seats[0]);
  rigMounts(root, t);
  return root;
}

/** Separación de las empuñaduras de pala de una M2 (m, de centro a centro / 2). */
const SPADE_HALF_GAP = 0.075;
/** Marco del agarre (deployProps.js, la M2 emplazada): x = (-1, 0, 0), y = nudillos hacia delante, z = pulgar arriba. */
const _spadeBasis = new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
const _gripBox = new THREE.Box3();
const _gripPart = new THREE.Box3();
const _gripInv = new THREE.Matrix4();

/**
 * Agarres de las dos manos detrás del arma de una torreta (la cola de su malla, a media altura), hijos del pivote del
 * cabeceo: { right, left } (la derecha en -X, mirando a +Z).
 * @param {THREE.Object3D} gun pivote del cabeceo
 * @param {THREE.Object3D} gunMesh
 */
export function spadeGrips(gun, gunMesh) {
  gun.updateMatrixWorld(true);
  _gripInv.copy(gun.matrixWorld).invert();
  _gripBox.makeEmpty();
  gunMesh.traverse((o) => {
    const g = /** @type {any} */ (o).geometry;
    if (!g) return;
    if (!g.boundingBox) g.computeBoundingBox();
    _gripBox.union(_gripPart.copy(g.boundingBox).applyMatrix4(o.matrixWorld).applyMatrix4(_gripInv));
  });
  const y = _gripBox.isEmpty() ? 0 : (_gripBox.min.y + _gripBox.max.y) / 2;
  const z = _gripBox.isEmpty() ? -0.4 : _gripBox.min.z + 0.03;
  const hands = {};
  for (const sx of [-1, 1]) {
    const a = new THREE.Object3D();
    a.name = sx < 0 ? 'turret_grip_R' : 'turret_grip_L';
    a.position.set(sx * SPADE_HALF_GAP, y, z);
    a.quaternion.setFromRotationMatrix(_spadeBasis);
    gun.add(a);
    hands[sx < 0 ? 'right' : 'left'] = a;
  }
  return hands;
}

/**
 * Empuñaduras de pala de cada arma de torreta (m, en el pivote del arma con el puesto a 0/0; +X la izquierda del
 * artillero): medidas en la malla `gun` de humvee_torreta.glb (la placa trasera de la M2 va de z −0.95 a −0.90 del
 * vehículo y sus dos asas a x ±0.13, y 2.32). Nudillos hacia fuera y algo adelante, pulgares arriba (al gatillo de mariposa).
 * La ametralladora del buggy (buggy_militar.glb, malla `gun`): el final de atrás a z −0.08..0 del vehículo, las asas a
 * x ±0.14, y ~2.10 (el pivote del arma a 0, 2.15, 0.5).
 */
const TURRET_GRIPS = Object.freeze({
  turret_m2: Object.freeze({ x: 0.13, y: -0.08, z: -0.28 }),
  turret_m240: Object.freeze({ x: 0.14, y: -0.05, z: -0.53 })
});

/**
 * Blindado de Meshy sin ruedas a la vista ni cabina (tanque): la carrocería y su torreta; dentro no se ve a nadie.
 * Sin el GLB (pruebas en Node), un bloque del tamaño del tipo.
 * @param {string} id
 */
function buildMeshyArmored(id) {
  const t = VEHICLE_TYPES[id];
  const root = new THREE.Group();
  const body = createModel(`vehicle_${id}`);
  if (body) root.add(body);
  else box(root, t.width, t.height, t.length, 0, t.height / 2, 0, mat(`armored_${id}`, '#4b5043'));
  rigMounts(root, t);
  return root;
}

/**
 * Torretas del vehículo (shared/vehicleWeapons.js): el nodo `turret` del GLB pasa a girar sobre +Y en su pivote y el
 * `gun` a cabecear sobre +X en el suyo, dentro de la torreta (si la hay): grupos turretPivot y gunPivot (_i desde
 * el segundo puesto); root.userData.mountCount dice cuántos hay (world/vehicles.js los busca por nombre).
 * @param {THREE.Object3D} root
 * @param {import('../../../shared/vehicles.js').VehicleType} t
 */
export function rigMounts(root, t) {
  if (!t.mounts?.length) return;
  root.updateMatrixWorld(true);
  const rig = t.mounts.map((m, i) => {
    const suffix = i ? `_${i}` : '';
    const turretMesh = root.getObjectByName(`turret${suffix}`);
    const gunMesh = root.getObjectByName(`gun${suffix}`);
    let turret = null;
    if (m.turret) {
      turret = new THREE.Group();
      turret.name = `turretPivot${suffix}`;
      turret.position.set(...m.turret);
      root.add(turret);
      turret.updateMatrixWorld(true);
      if (turretMesh) turret.attach(turretMesh);
    }
    const gun = new THREE.Group();
    gun.name = `gunPivot${suffix}`;
    const parent = turret || root;
    gun.position.set(m.gun[0] - (turret ? m.turret[0] : 0), m.gun[1] - (turret ? m.turret[1] : 0), m.gun[2] - (turret ? m.turret[2] : 0));
    parent.add(gun);
    // Lo que retrocede al disparar (vehicleRig.js): el arma, no las empuñaduras
    const recoil = new THREE.Group();
    recoil.name = `gunRecoil${suffix}`;
    gun.add(recoil);
    gun.updateMatrixWorld(true);
    const m2 = m.weapons[0] === 'turret_m2' ? turretM2() : null;
    if (m2) {
      // La M2 del arsenal en lugar de la de la malla de Meshy (una púa sin forma)
      gunMesh?.removeFromParent();
      recoil.add(m2.gun);
      gun.add(m2.box);
    } else if (gunMesh) recoil.attach(gunMesh);
    if (m.weapons[0] === 'truck_missile') addTruckLauncher(root, turret, gun, m);
    if (m.weapons.includes('heli_rocket')) addHeliWeapons(gun, m);
    addMuzzleFlashes(gun, m, m2);
    // Empuñaduras de pala del arma (el artillero en tercera persona: soldierAvatar.js applyGunnerHands)
    const g = m2?.grips ?? TURRET_GRIPS[m.weapons[0]];
    if (g) {
      for (const s of [1, -1]) {
        const side = s > 0 ? 'left' : 'right';
        gripFrame(pivotAt(gun, `gunGrip_${side}${suffix}`, s * g.x, g.y, g.z), [s, 0, 0.5], [0, 1, 0]);
      }
    }
    // Manos del artillero en primera persona (fpMount.js, como la M2 emplazada): agarres en las empuñaduras de pala de la
    // parte de atrás del arma, que cabecean con ella; el cuerpo se orienta con la torreta (solo gira)
    const hands = g && (m2 || m.weapons[0] === 'turret_m240') ? gripAnchors(gun, g) : gunMesh && m.turret && g ? spadeGrips(gun, gunMesh) : null;
    if (hands) (turret || gun).userData.hands = hands;
    return { turret, gun };
  });
  root.userData.mountCount = rig.length;
}

/** Agarres de las dos manos del artillero en primera persona en las empuñaduras medidas del arma (marco de la M2). */
function gripAnchors(gun, g) {
  const hands = {};
  for (const sx of [-1, 1]) {
    const a = new THREE.Object3D();
    a.name = sx < 0 ? 'turret_grip_R' : 'turret_grip_L';
    a.position.set(sx * g.x, g.y, g.z);
    a.quaternion.setFromRotationMatrix(_spadeBasis);
    gun.add(a);
    hands[sx < 0 ? 'right' : 'left'] = a;
  }
  return hands;
}

/** Dónde va la cuna de la M2 respecto al pivote del arma (m): el cajón sobre el pivote y las palas al alcance. */
const M2_AT = Object.freeze({ x: 0, y: 0.04, z: 0.24 });
/**
 * La M2 del arsenal (la misma del trípode: cajón, empuñaduras de pala, mariposa, alza y guion) sin sus patas, con su caja
 * de munición y la horquilla, para la torreta del Humvee. null sin el modelo (pruebas en Node).
 * @returns {{ gun: THREE.Object3D, box: THREE.Object3D, grips: { x: number, y: number, z: number }, muzzle: THREE.Vector3 } | null}
 */
function turretM2() {
  const prop = createDeployed?.('hmg_m2');
  const cradle = prop?.userData.cradle;
  if (!cradle) return null;
  const gun = new THREE.Group();
  gun.name = 'turretM2';
  for (const c of [...cradle.children]) if (c !== prop.userData.belt && !/^m2_grip/.test(c.name)) gun.add(c);
  const drop = [];
  gun.traverse((o) => {
    if (/^m2_leg/.test(o.name) || o.name === 'muzzleFlash') drop.push(o);
  });
  for (const o of drop) o.removeFromParent();
  gun.position.set(M2_AT.x, M2_AT.y, M2_AT.z);
  const r = prop.userData.hands.right.position;
  const box = partsMesh('m2AmmoBox', () => {
    const b = new PartsBuilder();
    // Caja a la izquierda (+X), con su cinta hasta el cajón, y la horquilla que la sujeta a la torreta
    b.box(0.13, 0.2, 0.3, 0.2, -0.08, 0.2, '#4d5136');
    b.box(0.135, 0.02, 0.305, 0.2, 0.03, 0.2, '#3a3d29');
    for (let i = 0; i < 5; i++) b.box(0.035, 0.012, 0.1, 0.145 - i * 0.022, 0.045 + Math.sin((i / 4) * Math.PI) * 0.03, 0.24, '#a98a35');
    for (const s of [-1, 1]) b.box(0.02, 0.16, 0.12, s * 0.075, -0.04, 0.2, '#3b3d37');
    b.box(0.17, 0.025, 0.12, 0, -0.12, 0.2, '#3b3d37');
    b.tube([0, -0.42, 0.2], [0, -0.12, 0.2], 0.035, '#33352f');
    return b.build();
  });
  const at = prop.userData.boreTip || prop.userData.muzzleTip;
  prop.updateMatrixWorld(true);
  const muzzle = new THREE.Vector3(M2_AT.x, M2_AT.y + 0.06, M2_AT.z + 0.75);
  if (at) {
    gun.updateMatrixWorld(true);
    at.getWorldPosition(muzzle);
  }
  return { gun, box, grips: { x: Math.abs(r.x), y: r.y + M2_AT.y, z: r.z + M2_AT.z }, muzzle };
}

/** Fogonazos de las ametralladoras del puesto (ocultos), en sus bocas: mgFlash_0 y, con dos bocas, mgFlash_1. */
const MG_FLASH = Object.freeze({ turret_m2: 2.2, turret_m240: 1.7, heli_minigun: 1.6 });
function addMuzzleFlashes(gun, m, m2) {
  const scale = MG_FLASH[m.weapons[0]];
  if (!scale || !createFlash) return;
  const list = m2 ? [m2.muzzle.toArray()] : (m.weaponMuzzles?.[0] || [m.muzzle]).map((p) => p.map((v, i) => v - m.gun[i]));
  list.forEach((p, i) => {
    const f = createFlash(scale);
    f.name = `mgFlash_${i}`;
    f.position.set(p[0], p[1], p[2]);
    gun.add(f);
  });
}

// ------------------------------------------------------------------- Moto TTR (enduro)
function buildMoto() {
  const t = VEHICLE_TYPES.moto;
  const root = new THREE.Group();
  const red = mat('motoRed', '#c3322b');
  const white = mat('motoWhite', '#e9e8e2');
  const black = mat('motoBlack', '#1f1f20');
  const metal = mat('spoke', '#a9aca6', { metalness: 0.7, roughness: 0.35 });
  const [front, rear] = t.wheels;
  // Rueda trasera, basculante y amortiguador
  wheel(root, 0, rear.z, rear.r, 0.12, 'knobby', 'wheel_1');
  tube(root, [0.07, rear.r, rear.z], [0.07, 0.44, 0.02], 0.025, black);
  tube(root, [-0.07, rear.r, rear.z], [-0.07, 0.44, 0.02], 0.025, black);
  tube(root, [0, 0.5, -0.2], [0, 0.85, -0.05], 0.03, red);
  // Motor, cuadro, depósito, sillín y laterales
  box(root, 0.26, 0.32, 0.42, 0, 0.56, 0.12, black);
  tube(root, [0, 0.42, 0.34], [0, 0.98, 0.52], 0.03, black);
  tube(root, [0, 0.98, 0.5], [0, 0.88, -0.2], 0.028, black);
  box(root, 0.32, 0.22, 0.46, 0, 0.94, 0.3, red);
  box(root, 0.27, 0.09, 0.78, 0, 0.99, -0.22, black);
  box(root, 0.3, 0.2, 0.36, 0, 0.82, -0.12, white);
  // Guardabarros trasero alto y escape
  box(root, 0.18, 0.04, 0.56, 0, 0.92, -0.66, white, 0.25);
  tube(root, [-0.15, 0.5, 0.2], [-0.15, 0.78, -0.55], 0.04, metal);
  // Horquilla, guardabarros delantero, faro y manubrio en el pivote de la dirección
  const pivot = new THREE.Group();
  pivot.name = 'steer_0';
  pivot.position.set(0, 0, front.z);
  root.add(pivot);
  wheel(pivot, 0, 0, front.r, 0.12, 'knobby', 'wheel_0');
  for (const x of [-0.08, 0.08]) tube(pivot, [x, front.r, 0], [x, 1.02, -0.2], 0.026, metal);
  box(pivot, 0.16, 0.04, 0.46, 0, 0.8, 0.06, white, -0.15);
  box(pivot, 0.22, 0.2, 0.08, 0, 1.0, -0.12, white);
  box(pivot, 0.14, 0.1, 0.03, 0, 1.0, -0.08, mat('light', '#efe6c4'));
  tube(pivot, [-t.width / 2 + 0.03, 1.13, -0.22], [t.width / 2 - 0.03, 1.13, -0.22], 0.016, black);
  handlebarGrips(pivot, t.width / 2 - 0.03, 1.13, -0.22, 0.018, true, false);
  tube(pivot, [0, 1.02, -0.2], [0, t.height - 0.02, -0.22], 0.02, black);
  return root;
}

// ------------------------------------------------------------------- Bicicleta
function buildBicycle() {
  const t = VEHICLE_TYPES.bicycle;
  const root = new THREE.Group();
  const frameMat = mat('bikeFrame', '#2e6f9e', { metalness: 0.35, roughness: 0.45 });
  const black = mat('motoBlack', '#1f1f20');
  const metal = mat('spoke', '#a9aca6', { metalness: 0.7, roughness: 0.35 });
  const [front, rear] = t.wheels;
  wheel(root, 0, rear.z, rear.r, 0.04, 'bike', 'wheel_1');
  const bb = [0, 0.3, -0.04];
  const seatTop = [0, 0.86, -0.2];
  const head = [0, 0.84, 0.38];
  const axleR = [0, rear.r, rear.z];
  tube(root, bb, seatTop, 0.018, frameMat);
  tube(root, bb, head, 0.02, frameMat);
  tube(root, seatTop, head, 0.017, frameMat);
  tube(root, bb, axleR, 0.012, frameMat);
  tube(root, seatTop, axleR, 0.011, frameMat);
  // Sillín, bielas y pedales
  tube(root, seatTop, [0, 0.93, -0.23], 0.012, metal);
  box(root, 0.14, 0.05, 0.26, 0, 0.95, -0.22, black);
  tube(root, [-0.07, 0.3, -0.04], [0.07, 0.3, -0.04], 0.02, metal);
  box(root, 0.1, 0.02, 0.06, 0.1, 0.3, 0.12, black);
  box(root, 0.1, 0.02, 0.06, -0.1, 0.3, -0.2, black);
  // Horquilla, manubrio y rueda delantera en el pivote de la dirección
  const pivot = new THREE.Group();
  pivot.name = 'steer_0';
  pivot.position.set(0, 0, front.z);
  root.add(pivot);
  wheel(pivot, 0, 0, front.r, 0.04, 'bike', 'wheel_0');
  for (const x of [-0.04, 0.04]) tube(pivot, [x, front.r, 0], [x * 0.5, head[1], head[2] - front.z], 0.012, frameMat);
  tube(pivot, [0, head[1], head[2] - front.z], [0, 1.04, head[2] - front.z - 0.05], 0.014, metal);
  tube(pivot, [-t.width / 2, 1.04, head[2] - front.z - 0.07], [t.width / 2, 1.04, head[2] - front.z - 0.07], 0.013, metal);
  handlebarGrips(pivot, t.width / 2, 1.04, head[2] - front.z - 0.07, 0.02, false, true);
  tube(pivot, [0, 1.04, head[2] - front.z - 0.07], [0, t.height - 0.015, head[2] - front.z - 0.07], 0.012, metal);
  return root;
}

const BUILDERS = {
  hummer: () => buildHummer(),
  moto: buildMoto,
  bicycle: buildBicycle,
  helicopter: buildLittleBird,
  humvee: () => buildMeshyHumvee('humvee'),
  humvee_torreta: () => buildMeshyHumvee('humvee_torreta'),
  tanque: () => buildMeshyArmored('tanque'),
  camion_misiles: () => buildMeshyHumvee('camion_misiles'),
  buggy_militar: () => buildMeshyHumvee('buggy_militar'),
  littlebird: () => {
    const root = buildLittleBird(true);
    rigMounts(root, VEHICLE_TYPES.littlebird);
    return root;
  }
};
const _templates = new Map();

/** Plantilla lista para clonar: las mallas sueltas unidas por material en cada pieza que se mueve. */
function finishTemplate(root) {
  root.traverse((o) => {
    if (!o.userData.hands) return;
    delete o.userData.hands;
    o.userData.hasHands = true;
  });
  mergeLooseMeshes(root, markShared);
  return root;
}

/**
 * Copia del modelo del tipo `type` (comparte geometría y materiales con la plantilla).
 * @param {string} type
 * @returns {THREE.Group}
 */
export function createVehicleModel(type) {
  if (!_templates.has(type)) _templates.set(type, finishTemplate(BUILDERS[type]()));
  const m = _templates.get(type).clone(true);
  m.name = `vehicle_${type}`;
  const wheels = [];
  const steerPivots = [];
  const grips = { left: null, right: null };
  let steeringWheel = null;
  let mainRotor = null;
  let tailRotor = null;
  let rotorBlur = null;
  const controls = {};
  const occluders = [];
  m.traverse((o) => {
    // Las manos del artillero se enlazan en cada copia (clone pasa userData por JSON: no guarda objetos)
    if (o.userData.hasHands) o.userData.hands = { right: o.getObjectByName('turret_grip_R'), left: o.getObjectByName('turret_grip_L') };
    if (o.name === 'mainRotor') mainRotor = o;
    else if (o.name === 'tailRotor') tailRotor = o;
    else if (o.name === 'rotorBlur') rotorBlur = o;
    if (o.name.startsWith('wheel_')) wheels.push(o);
    else if (o.name.startsWith('steer_')) steerPivots.push(o);
    else if (o.name === 'steerwheel') steeringWheel = o;
    else if (o.name === 'grip_L') grips.left = o;
    else if (o.name === 'grip_R') grips.right = o;
    else if (CONTROL_NAMES[o.name]) controls[CONTROL_NAMES[o.name]] = o;
    if (o.isMesh && o.userData.handOccluder) occluders.push(o);
  });
  m.userData.parts = {
    wheels,
    steerPivots,
    handlebar: steeringWheel || VEHICLE_TYPES[type]?.flight ? null : steerPivots[0] || null,
    steeringWheel,
    grips,
    // Mandos que se mueven (applyVehicleControls) y las piezas que agarran las manos (aro, puños, palancas): el viewmodel
    // las repite solo en profundidad para que tapen los dedos que pasan por detrás
    controls,
    occluders,
    mainRotor,
    tailRotor,
    rotorBlur,
    body: m
  };
  return m;
}

/** Nombre del nodo → clave en parts.controls. */
const CONTROL_NAMES = Object.freeze({
  wheelHand_L: 'wheelHandL',
  wheelHand_R: 'wheelHandR',
  throttle: 'throttle',
  lever_R: 'leverR',
  lever_L: 'leverL',
  cyclic: 'cyclic',
  collective: 'collective',
  pedal_L: 'pedalL',
  pedal_R: 'pedalR'
});

const _tilt = { x: 0, z: 0 };
const _hands = { left: 0, right: 0 };
/** Recorrido de los pedales del helicóptero (m, adelante y atrás). */
const PEDAL_TRAVEL = 0.04;

/**
 * Mueve los mandos del modelo según los mandos suavizados (vehicleControls.js) y el giro de las ruedas: volante (y las
 * manos que lo siguen hasta donde llegan), puño del acelerador, manetas, cíclico, colectivo y pedales.
 * @param {any} parts userData.parts del modelo
 * @param {{ throttle: number, brake: number, cyclicX: number, cyclicZ: number, collective: number, pedal: number }} c
 * @param {number} steer rad de las ruedas (+ derecha)
 */
export function applyVehicleControls(parts, c, steer) {
  const k = parts.controls || {};
  if (parts.steeringWheel) {
    const a = (steer || 0) * WHEEL_TURN_RATIO;
    parts.steeringWheel.rotation.z = a;
    wheelHandAngles(a, _hands);
    if (k.wheelHandL) k.wheelHandL.rotation.z = _hands.left;
    if (k.wheelHandR) k.wheelHandR.rotation.z = _hands.right;
  }
  // Gas: la parte de arriba del puño hacia el piloto (giro negativo sobre +X)
  if (k.throttle) k.throttle.rotation.x = -throttleTwist(c.throttle);
  // Manetas: el extremo de fuera hacia el puño
  if (k.leverR) k.leverR.rotation.y = k.leverR.userData.brake ? -leverPull(c.brake) : 0;
  if (k.leverL) k.leverL.rotation.y = k.leverL.userData.brake ? leverPull(c.brake) : 0;
  if (k.cyclic) {
    cyclicTilt(c.cyclicX, c.cyclicZ, _tilt);
    k.cyclic.rotation.x = _tilt.x;
    k.cyclic.rotation.z = _tilt.z;
  }
  // Colectivo: pivota atrás; subir = el extremo de delante arriba (giro negativo sobre +X)
  if (k.collective) k.collective.rotation.x = -collectiveLift(c.collective);
  // Pedales: a la derecha empuja el derecho
  if (k.pedalL) k.pedalL.position.z = k.pedalL.userData.z0 + c.pedal * PEDAL_TRAVEL;
  if (k.pedalR) k.pedalR.position.z = k.pedalR.userData.z0 - c.pedal * PEDAL_TRAVEL;
}
