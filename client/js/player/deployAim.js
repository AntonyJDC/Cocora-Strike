// client/js/player/deployAim.js
// Puntería del mortero y del tatuco emplazados: el artillero señala un punto del terreno con la cámara y se dibuja la
// parábola que seguirá la granada (la misma que lanza el servidor, shared/ballistics.js), cortada donde choque con el
// terreno o una construcción, con el círculo del radio de la explosión en el punto de impacto y la distancia.
// Sin asignaciones por fotograma: buffers y vectores reutilizados.

import * as THREE from 'three';
import { raycastVoxels, EXPLOSIVES, ARMING_CONFIG } from '/shared/mapData.js';
import { solveLobVelocity, lobPointAt, clampLobTarget } from '/shared/ballistics.js';
import { lobElevationDeg, lobArmClear } from '/shared/heavyFlight.js';

const MAX_POINTS = 320;
const STEP_SEC = 0.045;
const MAX_FLIGHT_SEC = 14;
/** Si la granada cae a más de esto del punto pedido, hay algo en medio (muro, techo, ladera). */
const BLOCKED_M = 3;
const COLOR_OK = 0xfde68a;
const COLOR_BLOCKED = 0xf97316;
/** Sin espacio sobre la boca (la granada chocaría antes de armarse): no se dispara. */
const COLOR_NO_ROOM = 0xef4444;

const _camHit = new THREE.Vector3();
const _p0 = { x: 0, y: 0, z: 0 };
const _p1 = { x: 0, y: 0, z: 0 };
const _dir = { x: 0, y: 0, z: 0 };

export class DeployAimPreview {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'deployAim';
    this.group.visible = false;
    this.group.renderOrder = 10;

    const positions = new Float32Array(MAX_POINTS * 3);
    const distances = new Float32Array(MAX_POINTS);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('lineDistance', new THREE.BufferAttribute(distances, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.lineMat = new THREE.LineDashedMaterial({ color: COLOR_OK, dashSize: 0.9, gapSize: 0.55, transparent: true, opacity: 0.95, depthTest: false });
    this.line = new THREE.Line(geo, this.lineMat);
    this.line.frustumCulled = false;
    this.line.renderOrder = 10;

    this.ringMat = new THREE.MeshBasicMaterial({ color: COLOR_OK, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthTest: false });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 56).rotateX(-Math.PI / 2), this.ringMat);
    this.ring.renderOrder = 10;
    this.discMat = new THREE.MeshBasicMaterial({ color: COLOR_OK, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2), this.discMat);
    this.dot = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.32, 20).rotateX(-Math.PI / 2), this.ringMat);
    this.dot.renderOrder = 10;
    this.group.add(this.line, this.disc, this.ring, this.dot);
    scene.add(this.group);

    this.label = typeof document !== 'undefined' ? createLabel() : null;

    /** Punto pedido (para el servidor), impacto previsto y estado */
    this.target = new THREE.Vector3();
    this.impact = new THREE.Vector3();
    this.valid = false;
    this.blocked = false;
    /** Algo corta los primeros metros de la parábola (antes de que se arme la espoleta): no se puede disparar */
    this.noClearance = false;
    this.dist = 0;
    /** Elevación del tubo (grados) para este punto: la tabla de tiro (shared/heavyFlight.js) */
    this.elevationDeg = 60;
    this._v = { x: 0, y: 0, z: 0 };
  }

  hide() {
    this.group.visible = false;
    this.valid = false;
    this.noClearance = false;
    if (this.label) this.label.style.display = 'none';
  }

  /** Mensaje del rótulo sin trayectoria (p. ej. mientras se emplaza). */
  showLabel(text) {
    this.group.visible = false;
    this.valid = false;
    this.noClearance = false;
    if (!this.label) return;
    this.label.textContent = text;
    this.label.style.display = 'block';
  }

  /**
   * @param {object} o
   * @param {THREE.Vector3} o.from boca del tubo (mundo)
   * @param {THREE.Vector3} o.camOrigin
   * @param {THREE.Vector3} o.camDir normalizado
   * @param {any} o.map
   * @param {{ range: number, minRange?: number, projectile: string, name?: string }} o.wSpec
   * @param {number} [o.ammo] granadas que quedan (cargador + reserva)
   */
  update({ from, camOrigin, camDir, map, wSpec, ammo = 0 }) {
    const cfg = EXPLOSIVES[wSpec.projectile];
    if (!cfg || !map) return this.hide();
    const minRange = wSpec.minRange || 0;

    // 1) Punto señalado: donde la mirada toca el terreno; si mira al cielo, el máximo alcance en esa dirección
    const reach = wSpec.range + 80;
    const hit = raycastVoxels(map, camOrigin, camDir, reach);
    if (hit.hit) _camHit.set(hit.point.x, hit.point.y, hit.point.z);
    else _camHit.set(camOrigin.x + camDir.x * reach, camOrigin.y, camOrigin.z + camDir.z * reach);
    const c = clampLobTarget(from, _camHit, minRange, wSpec.range);
    const ty = !c.clamped && hit.hit ? hit.point.y : groundAt(map, c.x, c.z);
    this.target.set(c.x, ty, c.z);
    this.dist = c.dist;

    // 2) La parábola del servidor (ángulo alto de la tabla de tiro), cortada en el primer obstáculo
    this.elevationDeg = lobElevationDeg(wSpec.projectile, c.dist, wSpec) ?? (cfg.launchAngleDeg || 60);
    const v = solveLobVelocity(from, this.target, this.elevationDeg);
    this._v.x = v.x; this._v.y = v.y; this._v.z = v.z;
    const pos = this.line.geometry.attributes.position;
    const lineDist = this.line.geometry.attributes.lineDistance;
    let n = 0;
    let acc = 0;
    _p0.x = from.x; _p0.y = from.y; _p0.z = from.z;
    pos.setXYZ(n, _p0.x, _p0.y, _p0.z);
    lineDist.setX(n++, 0);
    let landed = false;
    for (let t = STEP_SEC; t <= MAX_FLIGHT_SEC && n < MAX_POINTS; t += STEP_SEC) {
      lobPointAt(from, v, t, undefined, _p1);
      const sx = _p1.x - _p0.x, sy = _p1.y - _p0.y, sz = _p1.z - _p0.z;
      const len = Math.hypot(sx, sy, sz);
      _dir.x = sx / len; _dir.y = sy / len; _dir.z = sz / len;
      const h = t > 0.15 ? raycastVoxels(map, _p0, _dir, len) : null;
      const floor = map.getFloorBelowY ? map.getFloorBelowY(_p1.x, Math.max(_p0.y, _p1.y) + 0.3, _p1.z) : groundAt(map, _p1.x, _p1.z);
      if (h && h.hit && h.dist <= len) {
        _p1.x = h.point.x; _p1.y = h.point.y; _p1.z = h.point.z;
        landed = true;
      } else if (_p1.y <= floor && _dir.y < 0) {
        _p1.y = floor;
        landed = true;
      }
      acc += Math.hypot(_p1.x - _p0.x, _p1.y - _p0.y, _p1.z - _p0.z);
      pos.setXYZ(n, _p1.x, _p1.y + 0.05, _p1.z);
      lineDist.setX(n++, acc);
      _p0.x = _p1.x; _p0.y = _p1.y; _p0.z = _p1.z;
      if (landed) break;
    }
    this.impact.set(_p0.x, _p0.y, _p0.z);
    pos.needsUpdate = true;
    lineDist.needsUpdate = true;
    this.line.geometry.setDrawRange(0, n);
    this.blocked = !landed || this.impact.distanceTo(this.target) > BLOCKED_M;
    // Los primeros metros, hasta que se arma la espoleta (ARMING_CONFIG), despejados: si no, la granada sería fallida
    const arm = ARMING_CONFIG[wSpec.projectile];
    this.noClearance = Boolean(arm) && !lobArmClear(map, from, this._v, arm.armM);
    this.valid = !this.noClearance;

    // 3) Círculo de la explosión en el punto de impacto
    const color = this.noClearance ? COLOR_NO_ROOM : this.blocked ? COLOR_BLOCKED : COLOR_OK;
    this.lineMat.color.setHex(color);
    this.ringMat.color.setHex(color);
    this.discMat.color.setHex(color);
    const r = cfg.radius || 5;
    this.ring.scale.setScalar(r);
    this.disc.scale.setScalar(r);
    for (const m of [this.ring, this.disc, this.dot]) m.position.set(this.impact.x, this.impact.y + 0.08, this.impact.z);
    this.group.visible = true;

    if (this.label) {
      const name = wSpec.name || 'Mortero';
      const warn = this.noClearance ? ' · SIN ESPACIO: algo encima de la boca' : this.blocked ? ' · TRAYECTORIA OBSTRUIDA' : c.clamped ? (c.dist >= wSpec.range ? ' · alcance máximo' : ' · alcance mínimo') : '';
      this.label.textContent = `${name}: ${Math.round(c.dist)} m · granadas ${ammo}${warn} · clic izquierdo: disparar · suelta el derecho: recoger`;
      this.label.style.display = 'block';
    }
  }

  dispose() {
    this.group.removeFromParent();
    this.line.geometry.dispose();
    for (const m of [this.ring, this.disc, this.dot]) m.geometry.dispose();
    this.lineMat.dispose();
    this.ringMat.dispose();
    this.discMat.dispose();
    this.label?.remove();
  }
}

function groundAt(map, x, z) {
  return map.getTerrainHeightAt ? map.getTerrainHeightAt(x, z) : map.getGroundHeightAt(x, z, 500);
}

function createLabel() {
  const el = document.createElement('div');
  el.className = 'deploy-aim-label';
  Object.assign(el.style, {
    position: 'fixed', left: '50%', bottom: '19%', transform: 'translateX(-50%)', padding: '6px 14px',
    background: 'rgba(15,23,42,0.72)', color: '#fef3c7', font: '600 14px system-ui, sans-serif', borderRadius: '8px',
    pointerEvents: 'none', zIndex: '40', display: 'none', whiteSpace: 'nowrap', letterSpacing: '0.2px'
  });
  document.body.appendChild(el);
  return el;
}
