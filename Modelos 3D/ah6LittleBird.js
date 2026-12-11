// Modelos 3D/ah6LittleBird.js
// Helicóptero AH-6 Little Bird de transporte de asalto (adaptado de
// "Modelos 3D/Aviones v1/generate-3d-aircraft-models/src/models/vehicles/AH6LittleBird.ts" sin las armas: aquí
// lleva soldados). Ejes del juego (shared/vehicles.js, tipo `helicopter`): morro hacia +Z, +X a la izquierda del
// piloto, patines apoyados en y = 0. Medidas: fuselaje con botalón de 6,2 m, rotor de 5 palas del radio del tipo.
// - Fuselaje "huevo" cargado de estaciones (createLoftedFuselage) con el morro acristalado, botalón alto y cola en T.
// - Dentro: asientos de piloto (derecha) y copiloto (izquierda), colectivo y cíclico (puntos de agarre de las manos).
// - Fuera: una banca sobre cada patín (bench_L / bench_R) para dos tiradores mirando hacia fuera.
// - Piezas animables por nombre: mainRotor (gira en Y), tailRotor (gira en X), rotorBlur (disco a régimen alto).
// - Armado (tipo `littlebird`): sin bancas; barra de armas bajo el fuselaje con dos miniguns M134 por dentro y dos
//   lanzacohetes de 7 tubos por fuera (medidas del original), en el nodo `gun` (cabecea con la puntería del piloto).

import * as THREE from 'three';
import { getAircraftMaterials, createLoftedFuselage, registerSharedAircraftGeo, registerSharedAircraftMat } from './avionesShared.js';
import { VEHICLE_TYPES } from '../shared/vehicles.js';

const FUS_Y = 1.25;

let _paint = null;
let _dark = null;
function paintMats() {
  if (!_paint) {
    _paint = registerSharedAircraftMat(new THREE.MeshStandardMaterial({ color: 0x2b3029, roughness: 0.62, metalness: 0.28 }));
    _dark = registerSharedAircraftMat(new THREE.MeshStandardMaterial({ color: 0x1a1c1d, roughness: 0.7, metalness: 0.35 }));
  }
  return { paint: _paint, dark: _dark };
}

function geo(g) {
  registerSharedAircraftGeo(g);
  return g;
}

function mesh(parent, g, m, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo(g), m);
  o.position.set(x, y, z);
  o.castShadow = true;
  parent.add(o);
  return o;
}

/** Tubo entre dos puntos. */
function strut(parent, a, b, r, m) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const o = mesh(parent, new THREE.CylinderGeometry(r, r, va.distanceTo(vb), 8), m);
  o.position.copy(va).add(vb).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return o;
}

/**
 * Punto de agarre con su marco (convenio de client/js/world/vehicleModels.js gripFrame): +Z = eje de lo agarrado hacia
 * el pulgar, +Y = hacia donde apuntan los nudillos (en ejes del padre).
 */
function grip(parent, name, x, y, z, knuckles, thumb) {
  const g = new THREE.Object3D();
  g.name = name;
  g.position.set(x, y, z);
  const zz = new THREE.Vector3(...thumb).normalize();
  const yy = new THREE.Vector3(...knuckles);
  yy.addScaledVector(zz, -yy.dot(zz)).normalize();
  g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(yy, zz), yy, zz));
  parent.add(g);
  return g;
}

/**
 * Armas del AH-6 de ataque: la barra bajo el fuselaje y, en el nodo `gun`, dos M134 (6 cañones) por dentro y dos
 * lanzacohetes de 7 tubos por fuera, apuntando a +Z (las bocas, en shared/vehicles.js `littlebird`).
 */
function addWeapons(root, M, dark) {
  const y = FUS_Y - 0.56;
  mesh(root, new THREE.BoxGeometry(2.58, 0.07, 0.34), dark, 0, FUS_Y - 0.46, 0.35);
  const gun = new THREE.Group();
  gun.name = 'gun';
  root.add(gun);
  const metal = M.gunmetal ?? M.burntTitanium ?? dark;
  for (const side of [-1, 1]) {
    // M134: cuerpo, motor y el haz de 6 cañones hasta z = 1,36
    const x = side * 0.84;
    mesh(gun, new THREE.BoxGeometry(0.12, 0.14, 0.3), dark, x, y, 0.45);
    mesh(gun, new THREE.CylinderGeometry(0.05, 0.05, 0.12, 10), metal, x - side * 0.08, y, 0.4).rotation.z = Math.PI / 2;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const b = mesh(gun, new THREE.CylinderGeometry(0.014, 0.014, 0.76, 6), metal, x + Math.cos(a) * 0.044, y + Math.sin(a) * 0.044, 0.98);
      b.rotation.x = Math.PI / 2;
    }
    for (const z of [0.72, 1.3]) mesh(gun, new THREE.CylinderGeometry(0.07, 0.07, 0.03, 12), metal, x, y, z).rotation.x = Math.PI / 2;
    strut(root, [x, FUS_Y - 0.46, 0.45], [x, y + 0.07, 0.45], 0.02, dark);
    // Lanzacohetes M260: tubo de 0,88 m con 7 bocas al frente
    const px = side * 1.22;
    const pod = mesh(gun, new THREE.CylinderGeometry(0.13, 0.13, 0.88, 14), dark, px, y, 0.36);
    pod.rotation.x = Math.PI / 2;
    for (let i = 0; i < 7; i++) {
      const a = (i / 6) * Math.PI * 2;
      const r = i === 6 ? 0 : 0.075;
      const hole = mesh(gun, new THREE.CircleGeometry(0.03, 8), M.burntTitanium ?? metal, px + Math.cos(a) * r, y + Math.sin(a) * r, 0.805);
      hole.castShadow = false;
    }
    strut(root, [px, FUS_Y - 0.46, 0.36], [px, y + 0.13, 0.36], 0.025, dark);
  }
}

/** Pivote con nombre en `parent`. */
function pivot(parent, name, x, y, z) {
  const p = new THREE.Group();
  p.name = name;
  p.position.set(x, y, z);
  parent.add(p);
  return p;
}

/**
 * @param {boolean} [armed] versión de ataque (tipo `littlebird`): armas en lugar de las bancas
 * @returns {THREE.Group}
 */
export function buildLittleBird(armed = false) {
  const t = VEHICLE_TYPES[armed ? 'littlebird' : 'helicopter'];
  const f = t.flight;
  const M = getAircraftMaterials();
  const { paint, dark } = paintMats();
  const root = new THREE.Group();
  root.name = 'ah6';

  // Fuselaje opaco (de la popa al parabrisas) y morro acristalado continuo
  const body = [
    { z: -1.1, halfWidth: 0.26, topHeight: 0.4, bottomHeight: 0.26, yCenter: FUS_Y + 0.14 },
    { z: -0.3, halfWidth: 0.73, topHeight: 0.77, bottomHeight: 0.61, yCenter: FUS_Y },
    { z: 0.6, halfWidth: 0.8, topHeight: 0.8, bottomHeight: 0.66, yCenter: FUS_Y - 0.02 },
    { z: 0.95, halfWidth: 0.74, topHeight: 0.72, bottomHeight: 0.61, yCenter: FUS_Y - 0.05 }
  ];
  const nose = [
    body[3],
    { z: 1.25, halfWidth: 0.6, topHeight: 0.55, bottomHeight: 0.5, yCenter: FUS_Y - 0.11 },
    { z: 1.5, halfWidth: 0.34, topHeight: 0.31, bottomHeight: 0.29, yCenter: FUS_Y - 0.19 },
    { z: 1.6, halfWidth: 0.04, topHeight: 0.04, bottomHeight: 0.03, yCenter: FUS_Y - 0.19 }
  ];
  const hull = mesh(root, createLoftedFuselage(body, 22, [true, false]), paint);
  hull.material = paint;
  const glass = mesh(root, createLoftedFuselage(nose, 22, [false, true]), M.cockpitGlass);
  glass.castShadow = false;
  // Puertas abiertas: marco del hueco a cada lado
  for (const s of [-1, 1]) mesh(root, new THREE.BoxGeometry(0.05, 0.9, 0.06), dark, s * 0.78, FUS_Y + 0.05, 0.05);

  // Interior: piso, asientos de piloto (derecha) y copiloto (izquierda) y los mandos
  mesh(root, new THREE.BoxGeometry(1.3, 0.06, 1.9), M.interior, 0, FUS_Y - 0.58, 0.35);
  for (const s of t.seats.slice(0, 2)) {
    mesh(root, new THREE.BoxGeometry(0.42, 0.09, 0.44), M.cockpitSeatBlack, s.x, s.y - 0.07, s.z - 0.04);
    const back = mesh(root, new THREE.BoxGeometry(0.42, 0.6, 0.08), M.cockpitSeatBlack, s.x, s.y + 0.22, s.z - 0.34);
    back.rotation.x = -0.12;
  }
  const p = t.seats[0];
  // Cíclico entre las rodillas del piloto: pivota en el piso (cyclic) y se inclina con el mando; empuñadura negra arriba
  // (agarre de la derecha: pulgar arriba, nudillos adelante y algo hacia dentro)
  const floorY = FUS_Y - 0.58 + 0.03;
  const cyc = pivot(root, 'cyclic', p.x, floorY, p.z + 0.42);
  strut(cyc, [0, 0, 0], [0, 0.4, 0], 0.016, M.titanium);
  strut(cyc, [0, 0.4, 0], [0, 0.5, 0], 0.021, dark).userData.handOccluder = true;
  grip(cyc, 'grip_R', 0, 0.45, 0, [0.3, 0, 1], [0, 1, 0]);
  // Colectivo a la izquierda del asiento: pivota atrás (collective) y sube por delante; la izquierda en la empuñadura
  // del extremo (pulgar hacia la punta, nudillos hacia fuera y abajo)
  // (empuñadura junto a la rodilla izquierda: mirando un poco hacia abajo, ~25°, se ven las dos manos en los mandos)
  const lever = [0, 0.24, 0.34];
  const col = pivot(root, 'collective', p.x + 0.25, p.y - 0.12, p.z + 0.1);
  strut(col, [0, 0, 0], lever, 0.016, M.titanium);
  const at = (f) => lever.map((v) => v * f);
  strut(col, at(0.68), lever, 0.021, dark).userData.handOccluder = true;
  grip(col, 'grip_L', ...at(0.85), [0.6, -0.8, 0], lever);
  // Pedales (antipar): suben y bajan con el giro
  for (const [s, name] of [[1, 'pedal_L'], [-1, 'pedal_R']]) {
    const ped = pivot(root, name, p.x + s * 0.12, floorY + 0.05, p.z + 0.62);
    ped.userData.z0 = ped.position.z;
    mesh(ped, new THREE.BoxGeometry(0.07, 0.12, 0.025), dark).rotation.x = -0.5;
  }
  // Tablero bajo el parabrisas
  mesh(root, new THREE.BoxGeometry(0.9, 0.12, 0.18), dark, 0, FUS_Y - 0.16, 1.18);

  // Botalón de cola, deriva, estabilizador en T y aleta ventral
  const boom = mesh(root, new THREE.CylinderGeometry(0.1, 0.17, 3.3, 14), paint, 0, FUS_Y + 0.4, -2.65);
  boom.rotation.x = Math.PI / 2;
  mesh(root, new THREE.BoxGeometry(0.06, 1.05, 0.5), paint, 0, FUS_Y + 0.85, -4.2);
  mesh(root, new THREE.BoxGeometry(1.3, 0.05, 0.32), paint, 0, FUS_Y + 1.36, -4.38);
  const ventral = mesh(root, new THREE.BoxGeometry(0.04, 0.55, 0.36), paint, 0, FUS_Y + 0.05, -4.3);
  ventral.rotation.x = -0.35;

  // Turbina: tomas de aire arriba y tobera trasera
  for (const s of [-0.27, 0.27]) mesh(root, new THREE.BoxGeometry(0.2, 0.16, 0.48), dark, s, FUS_Y + 0.72, -0.4);
  const exhaust = mesh(root, new THREE.CylinderGeometry(0.17, 0.21, 0.6, 16), M.burntTitanium, 0, FUS_Y - 0.08, -1.2);
  exhaust.rotation.x = Math.PI / 2 - 0.32;

  // Patines y patas
  for (const sx of [-0.92, 0.92]) {
    const runner = mesh(root, new THREE.CylinderGeometry(0.04, 0.04, 2.6, 10), M.titanium, sx, 0.04, 0.2);
    runner.rotation.x = Math.PI / 2;
    const toe = mesh(root, new THREE.CylinderGeometry(0.04, 0.035, 0.4, 10), M.titanium, sx, 0.12, 1.64);
    toe.rotation.x = 1.12; // punta hacia arriba y adelante
    for (const sz of [-0.55, 0.95]) strut(root, [sx, 0.04, sz], [sx * 0.62, FUS_Y - 0.6, sz], 0.035, dark);
  }

  if (armed) addWeapons(root, M, dark);
  // Bancas exteriores sobre los patines (asientos 2 y 3): tablón, respaldo contra el fuselaje
  for (const [i, name] of armed ? [] : [[2, 'bench_L'], [3, 'bench_R']]) {
    const s = t.seats[i];
    const side = Math.sign(s.x);
    const bench = new THREE.Group();
    bench.name = name;
    root.add(bench);
    mesh(bench, new THREE.BoxGeometry(0.4, 0.06, 1.3), M.nonSlipDeck ?? dark, s.x, s.y - 0.1, s.z);
    mesh(bench, new THREE.BoxGeometry(0.05, 0.42, 1.3), dark, s.x - side * 0.22, s.y + 0.12, s.z);
    for (const dz of [-0.5, 0.5]) strut(bench, [s.x, s.y - 0.12, s.z + dz], [side * 0.92, 0.06, s.z + dz], 0.025, dark);
  }

  // Rotor principal: mástil, cabeza y 5 palas del radio del tipo; disco difuminado para el régimen alto
  const mast = mesh(root, new THREE.CylinderGeometry(0.07, 0.09, f.rotorY - (FUS_Y + 0.8), 10), dark, 0, (f.rotorY + FUS_Y + 0.8) / 2, 0.2);
  mast.castShadow = false;
  const rotor = new THREE.Group();
  rotor.name = 'mainRotor';
  rotor.position.set(0, f.rotorY, 0.2);
  root.add(rotor);
  mesh(rotor, new THREE.CylinderGeometry(0.16, 0.16, 0.14, 12), M.chrome);
  for (let i = 0; i < 5; i++) {
    const holder = new THREE.Group();
    holder.rotation.y = (i / 5) * Math.PI * 2;
    rotor.add(holder);
    mesh(holder, new THREE.BoxGeometry(f.rotorRadius - 0.1, 0.035, 0.2), dark, (f.rotorRadius - 0.1) / 2 + 0.1, 0, 0);
  }
  const blur = new THREE.Mesh(geo(new THREE.CircleGeometry(f.rotorRadius, 40)), M.rotorBlurTemplate);
  blur.name = 'rotorBlur';
  blur.rotation.x = -Math.PI / 2;
  blur.position.set(0, f.rotorY + 0.03, 0.2);
  blur.visible = false;
  root.add(blur);

  // Rotor de cola (lado izquierdo del botalón), 4 palas
  const tail = new THREE.Group();
  tail.name = 'tailRotor';
  tail.position.set(0.16, FUS_Y + 0.42, -4.05);
  root.add(tail);
  const hub = mesh(tail, new THREE.CylinderGeometry(0.07, 0.07, 0.14, 10), M.chrome);
  hub.rotation.z = Math.PI / 2;
  for (let i = 0; i < 4; i++) {
    const holder = new THREE.Group();
    holder.rotation.x = (i / 4) * Math.PI * 2;
    tail.add(holder);
    mesh(holder, new THREE.BoxGeometry(0.025, 0.62, 0.1), M.titanium, 0, 0.33, 0);
  }

  // Luces de navegación
  if (M.navRed && M.navGreen) {
    mesh(root, new THREE.SphereGeometry(0.04, 8, 6), M.navGreen, 0.62, FUS_Y + 0.35, 0.4);
    mesh(root, new THREE.SphereGeometry(0.04, 8, 6), M.navRed, -0.62, FUS_Y + 0.35, 0.4);
  }
  return root;
}
