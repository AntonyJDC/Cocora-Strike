// client/js/world/vehicleTracks.js
// Orugas del tanque: la cadena de eslabones de cada lado corre por su recorrido (rueda guía, suelo, rueda motriz, vuelta
// por arriba) y las ruedas giran con la velocidad de su lado (vehicleReload.trackSpeeds: al girar, la de fuera va más
// deprisa). Dos mallas de instancias (eslabones y ruedas): dos llamadas de dibujo. La malla de Meshy traía las orugas
// pintadas y quietas; tools/split_tank_tracks.mjs las quita. La geometría del recorrido es pura (test/vehicleTracks.test.js).
import * as THREE from 'three';
import { PartsBuilder } from './vehicleParts.js';
import { partsGeo, partsMaterial } from './vehicleAmmo.js';

/** Medidas del tren de rodaje (m, ejes del vehículo): centro a cada lado, ancho, y las ruedas [z, y, r]. */
export const TANK_TRACK = Object.freeze({
  x: 1.4,
  width: 0.46,
  front: Object.freeze([1.42, 0.62, 0.3]),
  rear: Object.freeze([-4.0, 0.62, 0.31]),
  road: Object.freeze([0.72, -0.1, -0.92, -1.74, -2.56, -3.32]),
  roadR: 0.36,
  links: 74,
  thick: 0.045
});

/**
 * Recorrido cerrado de la cadena en el plano (z, y): tangente a la rueda guía y la motriz, plano en el suelo bajo las
 * ruedas. `at(s, out)` da el punto y el ángulo a `s` m de recorrido (hacia delante por arriba, hacia atrás por el suelo).
 * @param {typeof TANK_TRACK} t
 */
export function trackPath(t) {
  const half = t.thick / 2;
  const [fz, fy, fr0] = t.front;
  const [rz, ry, rr0] = t.rear;
  const fr = fr0 + half;
  const rr = rr0 + half;
  const z0 = t.road[0] + t.roadR * 0.35;
  const z1 = t.road[t.road.length - 1] - t.roadR * 0.35;
  /** @type {[number, number][]} */
  const pts = [];
  const arc = (cz, cy, r, a0, a1, n) => {
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      pts.push([cz + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  /** Ángulo del punto de la circunferencia desde el que la recta a (pz, py) es tangente (lado `s`). */
  const tangent = (cz, cy, r, pz, py, s) => {
    const d = Math.hypot(pz - cz, py - cy);
    return Math.atan2(py - cy, pz - cz) + s * Math.acos(Math.min(1, r / d));
  };
  // De arriba de la motriz hacia delante, rueda guía, suelo y rueda motriz
  arc(fz, fy, fr, Math.PI / 2, tangent(fz, fy, fr, z0, half, 1) , 10);
  pts.push([z0, half], [z1, half]);
  let a = tangent(rz, ry, rr, z1, half, -1);
  if (a > 0) a -= Math.PI * 2;
  arc(rz, ry, rr, a, -Math.PI * 1.5, 10);
  // Longitudes acumuladas
  const len = [0];
  for (let i = 1; i <= pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i % pts.length];
    len.push(len[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  const total = len[pts.length];
  return {
    total,
    pts,
    /** @param {number} s @param {{ z: number, y: number, a: number }} out */
    at(s, out) {
      let u = s % total;
      if (u < 0) u += total;
      let lo = 0;
      let hi = pts.length;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (len[mid] <= u) lo = mid;
        else hi = mid;
      }
      const p = pts[lo];
      const q = pts[(lo + 1) % pts.length];
      const seg = len[lo + 1] - len[lo] || 1;
      const k = (u - len[lo]) / seg;
      out.z = p[0] + (q[0] - p[0]) * k;
      out.y = p[1] + (q[1] - p[1]) * k;
      out.a = Math.atan2(q[1] - p[1], q[0] - p[0]);
      return out;
    }
  };
}

const RUBBER = '#1d1d1b';
const STEEL = '#4a4a42';
const PAINT = '#3b3c30';

function linkGeo(t, pitch) {
  return () => {
    const b = new PartsBuilder();
    b.box(t.width, t.thick, pitch * 0.86, 0, 0, 0, STEEL);
    b.box(t.width * 0.9, 0.03, pitch * 0.3, 0, t.thick * 0.7, 0, RUBBER); // garra hacia fuera
    b.box(0.05, 0.07, pitch * 0.4, 0, -0.05, 0, STEEL); // diente guía hacia dentro
    return b.build();
  };
}
/** Rueda de radio 1 y ancho 1 (se escala): goma, disco y pernos que dejan ver el giro. */
function roadWheelGeo() {
  const b = new PartsBuilder();
  const turn = [0, 0, Math.PI / 2];
  b.add(new THREE.CylinderGeometry(1, 1, 1, 20), RUBBER, [0, 0, 0], turn);
  b.add(new THREE.CylinderGeometry(0.78, 0.78, 1.04, 18), PAINT, [0, 0, 0], turn);
  b.add(new THREE.CylinderGeometry(0.28, 0.28, 1.14, 12), STEEL, [0, 0, 0], turn);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.box(1.08, 0.12, 0.36, 0, Math.cos(a) * 0.54, Math.sin(a) * 0.54, STEEL, [-a, 0, 0]);
  }
  return b.build();
}

const _path = trackPath(TANK_TRACK);
const _at = { z: 0, y: 0, a: 0 };
const _im = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _X = new THREE.Vector3(1, 0, 0);

/** Cuelga las orugas (eslabones y ruedas, instancias) del modelo. */
export function addTracks(root) {
  const t = TANK_TRACK;
  const links = new THREE.InstancedMesh(partsGeo('trackLink', linkGeo(t, _path.total / t.links)), partsMaterial(), t.links * 2);
  links.name = 'trackLinks';
  const n = t.road.length + 2;
  const wheels = new THREE.InstancedMesh(partsGeo('trackWheel', roadWheelGeo), partsMaterial(), n * 2);
  wheels.name = 'trackWheels';
  for (const m of [links, wheels]) {
    m.frustumCulled = false;
    m.castShadow = true;
    root.add(m);
  }
  poseTracks(links, wheels, 0, 0);
}

/**
 * Coloca los eslabones y gira las ruedas con lo recorrido por cada oruga (m, + adelante).
 * @param {THREE.InstancedMesh} links
 * @param {THREE.InstancedMesh} wheels
 * @param {number} left
 * @param {number} right
 */
export function poseTracks(links, wheels, left, right) {
  const t = TANK_TRACK;
  const pitch = _path.total / t.links;
  const n = t.road.length + 2;
  for (let side = 0; side < 2; side++) {
    const run = side ? right : left;
    const x = side ? -t.x : t.x;
    // Avanzando, la cadena pasa hacia delante por arriba (el recorrido va así)
    const off = ((run % pitch) + pitch) % pitch;
    for (let i = 0; i < t.links; i++) {
      _path.at(i * pitch + off, _at);
      _p.set(x, _at.y, _at.z);
      // La cara de fuera del eslabón (+Y) a la izquierda del sentido de la marcha del recorrido
      _q.setFromAxisAngle(_X, -_at.a);
      _im.compose(_p, _q, _s.set(1, 1, 1));
      links.setMatrixAt(side * t.links + i, _im);
    }
    for (let i = 0; i < n; i++) {
      const end = i >= t.road.length;
      const w = end ? (i === t.road.length ? t.front : t.rear) : null;
      const r = w ? w[2] : t.roadR - t.thick;
      _p.set(x, w ? w[1] : t.roadR, w ? w[0] : t.road[i]);
      _q.setFromAxisAngle(_X, run / r);
      _im.compose(_p, _q, _s.set(t.width * 0.78, r, r));
      wheels.setMatrixAt(side * n + i, _im);
    }
  }
  links.instanceMatrix.needsUpdate = true;
  wheels.instanceMatrix.needsUpdate = true;
}
