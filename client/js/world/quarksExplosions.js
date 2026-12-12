// client/js/world/quarksExplosions.js
// Explosiones con three.quarks (docs/superpowers/specs/2026-12-11-explosiones-quarks-design.md): bola de fuego con
// textura, humo que sube y se abre, chispas con estela y tierra levantada. Solo con el renderizador WebGL; en WebGPU
// explosivesFx.js sigue con sus efectos de siempre.
//
// Los sistemas se crean una vez, en un pool por capa (POOL por capa); cada explosión toma el siguiente de cada capa, lo
// coloca, ajusta tamaño/cantidad según el plan (explosionPlan.js) y lo reinicia. Un BatchedRenderer los dibuja a todos.
// La textura (hoja de 2x2: dos bocanadas de humo, llama y brillo) se dibuja por código al arrancar: sin archivos.

import * as THREE from 'three';
import { BatchedRenderer, ParticleSystem, RenderMode } from 'three.quarks';
import {
  ConstantValue,
  IntervalValue,
  ConstantColor,
  Vector4,
  Vector3 as QVector3,
  SphereEmitter,
  ConeEmitter,
  PointEmitter,
  HemisphereEmitter,
  SizeOverLife,
  ColorOverLife,
  RotationOverLife,
  SpeedOverLife,
  PiecewiseBezier,
  Bezier,
  Gradient,
  ApplyForce
} from 'quarks.core';
import { explosionPlan, areaPlan, trailPlan } from './explosionPlan.js';

/** Sistemas por capa (explosiones simultáneas antes de reutilizar el más viejo). */
const POOL = 4;
/** Estelas (cohetes y Javelin en vuelo a la vez) y áreas (molotov y humo a la vez) antes de reutilizar la más vieja. */
const TRAIL_POOL = 8;
const AREA_POOL = 4;
/** Chorros de humo de las armas de los vehículos (fogonazo del cañón, rebufo del misil) a la vez. */
const JET_POOL = 6;
/** Cada cuánto se mira si ya no queda ninguna partícula viva (s): entonces no se actualiza ni se recorre nada. */
const IDLE_CHECK_SEC = 0.5;
/** Baldosas de la hoja de textura (2x2). */
const TILE = Object.freeze({ smokeA: 0, smokeB: 1, fire: 2, glow: 3 });

/** Hoja de 256x256 con 4 dibujos blancos (el color lo pone cada partícula). */
function makeSheetTexture() {
  const S = 256;
  const H = S / 2;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d');
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const blob = (cx, cy, r, a) => {
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    grd.addColorStop(0, `rgba(255,255,255,${a})`);
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
  };
  // Humo: una base suave y muchas bocanadas solapadas, más densas en el centro
  for (const [ox, oy] of [[0, 0], [H, 0]]) {
    blob(ox + H / 2, oy + H / 2, H * 0.42, 0.55);
    for (let i = 0; i < 40; i++) {
      const ang = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * H * 0.26;
      blob(ox + H / 2 + Math.cos(ang) * d, oy + H / 2 + Math.sin(ang) * d, H * (0.1 + rnd() * 0.14), 0.25 + rnd() * 0.2);
    }
  }
  // Llama: núcleo brillante con lenguas irregulares
  blob(H / 2, H + H / 2, H * 0.44, 0.7);
  for (let i = 0; i < 24; i++) {
    const ang = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd()) * H * 0.24;
    blob(H / 2 + Math.cos(ang) * d, H + H / 2 + Math.sin(ang) * d, H * (0.1 + rnd() * 0.14), 0.45 + rnd() * 0.35);
  }
  blob(H / 2, H + H / 2, H * 0.22, 1);
  // Brillo (chispas): punto pequeño muy brillante
  blob(H + H / 2, H + H / 2, H * 0.45, 1);
  blob(H + H / 2, H + H / 2, H * 0.15, 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Emisor de un chorro: partículas hacia una dirección del mundo con apertura (el emisor no se gira: three.quarks usa su
 * giro también al dibujar y encoge las partículas).
 */
class JetEmitter {
  constructor() {
    this.type = 'jet';
    this.dir = new QVector3(0, 0, 1);
    this.spread = 0.2;
    this.along = 0.5;
  }
  update() {}
  initialize(p) {
    const s = this.spread;
    p.velocity.set(this.dir.x + (Math.random() - 0.5) * 2 * s, this.dir.y + (Math.random() - 0.5) * 2 * s, this.dir.z + (Math.random() - 0.5) * 2 * s);
    p.velocity.normalize().multiplyScalar(p.startSpeed);
    const a = Math.random() * this.along;
    p.position.set(this.dir.x * a, this.dir.y * a, this.dir.z * a);
  }
  toJSON() {
    return { type: 'jet' };
  }
  clone() {
    return new JetEmitter();
  }
}

const curve = (a, b, c, d) => new PiecewiseBezier([[new Bezier(a, b, c, d), 0]]);
const gradient = (stops, alphas) => new Gradient(stops.map(([r, g, b, t]) => [new QVector3(r, g, b), t]), alphas);

/**
 * @param {THREE.Scene} scene
 * @param {{ lowDetail?: boolean, particleScale?: number }} [opts] calidad (explosionPlan.js: cuántas partículas)
 */
export function createQuarksExplosions(scene, opts = {}) {
  const batch = new BatchedRenderer();
  batch.name = 'quarksExplosions';
  scene.add(batch);
  // Los emisores no se dibujan y sus matrices se ponen a mano: van en una escena propia (three.quarks exige que cuelguen de
  // una) para que el juego no recorra 40 objetos en cada fotograma
  const emitters = new THREE.Scene();
  emitters.matrixWorldAutoUpdate = false;
  const texture = makeSheetTexture();
  const additive = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const normal = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
  // Llamas del molotov: mezcla normal (de día la aditiva se pierde contra el cielo y el suelo claros)
  const fireMat = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
  // renderOrder 2: después de los quemados y la onda de polvo (transparentes que se dibujan en el orden de la escena)
  const common = { looping: false, autoDestroy: false, worldSpace: true, uTileCount: 2, vTileCount: 2, renderOrder: 2 };

  /** @type {Record<string, () => ParticleSystem>} */
  const makers = {
    // Bola de fuego: llamas que salen rápido, crecen y pasan de amarillo blanco a naranja y rojo oscuro
    fireball: () =>
      new ParticleSystem({
        ...common,
        duration: 0.8,
        shape: new SphereEmitter({ radius: 0.4, thickness: 1 }),
        startLife: new IntervalValue(0.35, 0.7),
        startSpeed: new IntervalValue(2, 5),
        startSize: new IntervalValue(2.6, 4.6),
        startRotation: new IntervalValue(0, Math.PI * 2),
        startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
        startTileIndex: new ConstantValue(TILE.fire),
        emissionOverTime: new ConstantValue(0),
        emissionBursts: [{ time: 0, count: new ConstantValue(18), cycle: 1, interval: 0.01, probability: 1 }],
        material: additive,
        renderMode: RenderMode.BillBoard,
        behaviors: [
          new ColorOverLife(gradient([[1, 0.97, 0.8, 0], [1, 0.62, 0.2, 0.3], [0.7, 0.2, 0.05, 0.7], [0.25, 0.08, 0.03, 1]], [[1, 0], [1, 0.35], [0, 1]])),
          new SizeOverLife(curve(0.8, 1.2, 1.4, 1.5)),
          new RotationOverLife(new IntervalValue(-1.5, 1.5)),
          new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(3))
        ]
      }),
    // Humo oscuro que sube, se abre y se aclara
    smoke: () =>
      new ParticleSystem({
        ...common,
        duration: 3.5,
        shape: new HemisphereEmitter({ radius: 0.6, thickness: 1 }),
        startLife: new IntervalValue(2, 3.5),
        startSpeed: new IntervalValue(0.6, 2),
        startSize: new IntervalValue(2.8, 4.6),
        startRotation: new IntervalValue(0, Math.PI * 2),
        startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
        startTileIndex: new IntervalValue(TILE.smokeA, TILE.smokeB + 0.999),
        emissionOverTime: new ConstantValue(0),
        emissionBursts: [{ time: 0.05, count: new ConstantValue(14), cycle: 1, interval: 0.01, probability: 1 }],
        material: normal,
        renderMode: RenderMode.BillBoard,
        behaviors: [
          new ColorOverLife(gradient([[0.16, 0.14, 0.13, 0], [0.26, 0.25, 0.24, 0.5], [0.42, 0.42, 0.42, 1]], [[0, 0], [0.92, 0.06], [0.7, 0.45], [0, 1]])),
          new SizeOverLife(curve(0.45, 1.1, 1.6, 2)),
          new RotationOverLife(new IntervalValue(-0.4, 0.4)),
          new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(1.2))
        ]
      }),
    // Chispas incandescentes con estela (estiradas por su velocidad) y gravedad
    sparks: () =>
      new ParticleSystem({
        ...common,
        duration: 1,
        shape: new SphereEmitter({ radius: 0.2, thickness: 1 }),
        startLife: new IntervalValue(0.4, 0.9),
        startSpeed: new IntervalValue(8, 14),
        startSize: new IntervalValue(0.12, 0.26),
        startColor: new ConstantColor(new Vector4(1, 0.85, 0.5, 1)),
        startTileIndex: new ConstantValue(TILE.glow),
        emissionOverTime: new ConstantValue(0),
        emissionBursts: [{ time: 0, count: new ConstantValue(26), cycle: 1, interval: 0.01, probability: 1 }],
        material: additive,
        renderMode: RenderMode.StretchedBillBoard,
        rendererEmitterSettings: { speedFactor: 0.09, lengthFactor: 1 },
        behaviors: [
          new ColorOverLife(gradient([[1, 0.95, 0.7, 0], [1, 0.45, 0.1, 1]], [[1, 0], [1, 0.6], [0, 1]])),
          new ApplyForce(new QVector3(0, -1, 0), new ConstantValue(14))
        ]
      }),
    // Tierra y piedritas levantadas que caen
    debris: () =>
      new ParticleSystem({
        ...common,
        duration: 1.5,
        shape: new HemisphereEmitter({ radius: 0.5, thickness: 1 }),
        startLife: new IntervalValue(0.9, 1.4),
        startSpeed: new IntervalValue(3, 7),
        startSize: new IntervalValue(0.15, 0.4),
        startRotation: new IntervalValue(0, Math.PI * 2),
        startColor: new ConstantColor(new Vector4(0.33, 0.27, 0.2, 1)),
        startTileIndex: new ConstantValue(TILE.smokeA),
        emissionOverTime: new ConstantValue(0),
        emissionBursts: [{ time: 0, count: new ConstantValue(16), cycle: 1, interval: 0.01, probability: 1 }],
        material: normal,
        renderMode: RenderMode.BillBoard,
        behaviors: [
          new ColorOverLife(gradient([[0.33, 0.27, 0.2, 0], [0.4, 0.34, 0.27, 1]], [[1, 0], [1, 0.7], [0, 1]])),
          new ApplyForce(new QVector3(0, -1, 0), new ConstantValue(11))
        ]
      })
  };

  // Estela del cohete / Javelin: humo claro que sale por metro recorrido y se queda atrás, creciendo y aclarándose
  const trailMaker = () =>
    new ParticleSystem({
      ...common,
      looping: true,
      duration: 1,
      shape: new PointEmitter(),
      startLife: new IntervalValue(1, 1.8),
      startSpeed: new IntervalValue(0, 0.4),
      startSize: new IntervalValue(0.6, 0.95),
      startRotation: new IntervalValue(0, Math.PI * 2),
      startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
      startTileIndex: new IntervalValue(TILE.smokeA, TILE.smokeB + 0.999),
      emissionOverTime: new ConstantValue(0),
      emissionOverDistance: new ConstantValue(8),
      material: normal,
      renderMode: RenderMode.BillBoard,
      behaviors: [
        new ColorOverLife(gradient([[0.95, 0.93, 0.9, 0], [0.78, 0.78, 0.78, 1]], [[0.85, 0], [0.45, 0.4], [0, 1]])),
        new SizeOverLife(curve(0.6, 2, 3, 3.6)),
        new RotationOverLife(new IntervalValue(-0.5, 0.5)),
        new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(0.3))
      ]
    });
  // Llamas de un área de fuego (molotov): lenguas que suben y se apagan rápido, sobre un círculo en el suelo
  const flameMaker = () =>
    new ParticleSystem({
      ...common,
      looping: true,
      duration: 1,
      shape: new PointEmitter(),
      startLife: new IntervalValue(0.5, 0.9),
      startSpeed: new IntervalValue(0, 0.3),
      startSize: new IntervalValue(0.9, 1.5),
      startRotation: new IntervalValue(-0.3, 0.3),
      startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
      startTileIndex: new ConstantValue(TILE.fire),
      emissionOverTime: new ConstantValue(20),
      material: fireMat,
      // Estiradas por su velocidad (suben): lenguas altas en vez de bolas
      renderMode: RenderMode.StretchedBillBoard,
      rendererEmitterSettings: { speedFactor: 0.22, lengthFactor: 1 },
      behaviors: [
        new ColorOverLife(gradient([[1, 0.95, 0.6, 0], [1, 0.6, 0.15, 0.45], [0.85, 0.25, 0.05, 1]], [[0, 0], [1, 0.12], [0.85, 0.6], [0, 1]])),
        new SizeOverLife(curve(0.8, 1.15, 0.95, 0.45)),
        new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(7))
      ]
    });
  // Humo que sale de un área (fuego del molotov: oscuro; granada de humo o paquete aéreo: su color)
  const areaSmokeMaker = () =>
    new ParticleSystem({
      ...common,
      looping: true,
      duration: 1,
      shape: new PointEmitter(),
      startLife: new IntervalValue(2.5, 4),
      startSpeed: new IntervalValue(0.2, 0.8),
      startSize: new IntervalValue(1.5, 2.5),
      startRotation: new IntervalValue(0, Math.PI * 2),
      startColor: new ConstantColor(new Vector4(0.8, 0.8, 0.8, 0.8)),
      startTileIndex: new IntervalValue(TILE.smokeA, TILE.smokeB + 0.999),
      emissionOverTime: new ConstantValue(5),
      material: normal,
      renderMode: RenderMode.BillBoard,
      behaviors: [
        new ColorOverLife(gradient([[1, 1, 1, 0], [1, 1, 1, 1]], [[0, 0], [1, 0.15], [0.6, 0.6], [0, 1]])),
        new SizeOverLife(curve(0.6, 1.2, 1.6, 1.9)),
        new RotationOverLife(new IntervalValue(-0.25, 0.25)),
        new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(0.7))
      ]
    });

  // Humo o polvo a chorro: sale rápido, se frena en seco y se abre
  const jetMaker = () =>
    new ParticleSystem({
      ...common,
      duration: 2,
      shape: new JetEmitter(),
      startLife: new IntervalValue(1, 2),
      startSpeed: new IntervalValue(4, 12),
      startSize: new IntervalValue(0.6, 1),
      startRotation: new IntervalValue(0, Math.PI * 2),
      startColor: new ConstantColor(new Vector4(0.8, 0.8, 0.8, 0.8)),
      startTileIndex: new IntervalValue(TILE.smokeA, TILE.smokeB + 0.999),
      emissionOverTime: new ConstantValue(0),
      emissionBursts: [{ time: 0, count: new ConstantValue(12), cycle: 1, interval: 0.01, probability: 1 }],
      material: normal,
      renderMode: RenderMode.BillBoard,
      behaviors: [
        new SpeedOverLife(curve(1, 0.3, 0.08, 0.03)),
        new ColorOverLife(gradient([[1, 1, 1, 0], [1, 1, 1, 1]], [[0.9, 0], [0.75, 0.25], [0, 1]])),
        new SizeOverLife(curve(0.45, 1.5, 2.3, 2.8)),
        new RotationOverLife(new IntervalValue(-0.6, 0.6)),
        new ApplyForce(new QVector3(0, 1, 0), new ConstantValue(0.35))
      ]
    });

  // Chispas de la Claymore: un cono hacia delante (el emisor se orienta a su yaw)
  const coneSparks = () => {
    const s = makers.sparks();
    s.emitterShape = new ConeEmitter({ radius: 0.15, angle: 0.5, thickness: 1 });
    return s;
  };

  /** @type {Record<string, { list: ParticleSystem[], next: number }>} */
  const pools = {};
  const layers = [
    ...Object.entries(makers).map(([k, m]) => [k, m, POOL]),
    ['coneSparks', coneSparks, POOL],
    ['trail', trailMaker, TRAIL_POOL],
    ['jet', jetMaker, JET_POOL],
    ['flames', flameMaker, AREA_POOL],
    ['areaSmoke', areaSmokeMaker, AREA_POOL * 2]
  ];
  for (const [layer, make, size] of layers) {
    const list = [];
    for (let i = 0; i < size; i++) {
      const sys = make();
      sys.pause();
      batch.addSystem(sys);
      emitters.add(sys.emitter);
      list.push(sys);
    }
    pools[layer] = { list, next: 0 };
  }

  // Parado mientras no haya nada vivo (casi toda la partida). Arranca en marcha: así el precalentado ve los lotes
  let awake = true;
  let idleIn = IDLE_CHECK_SEC;
  function wake() {
    awake = true;
    batch.visible = true;
    idleIn = IDLE_CHECK_SEC;
  }
  function anythingAlive() {
    for (const k in pools) for (const sys of pools[k].list) if (sys.particleNum > 0 || (!sys.paused && !sys.emitEnded)) return true;
    return false;
  }

  const _aim = new THREE.Vector3();
  function take(layer, x, y, z) {
    wake();
    const p = pools[layer];
    const sys = p.list[p.next];
    p.next = (p.next + 1) % p.list.length;
    sys.emitter.position.set(x, y, z);
    sys.emitter.quaternion.identity();
    sys.emitter.updateMatrixWorld(true);
    return sys;
  }
  function fire(sys, count, size, life, speed) {
    sys.emissionBursts[0].count = new ConstantValue(count);
    sys.startSize = new IntervalValue(size * 0.6, size);
    sys.startLife = new IntervalValue(life * 0.55, life);
    if (speed) sys.startSpeed = new IntervalValue(speed * 0.5, speed);
    sys.restart();
    sys.play();
  }

  /**
   * Dibuja una explosión. @returns {boolean} false si este tipo sigue con los efectos de siempre (humo, aturdidora,
   * granada fallida).
   * @param {{ kind?: string, r?: number, yaw?: number, x: number, y: number, z: number }} data
   */
  function burst(data) {
    const plan = explosionPlan(data, opts);
    if (!plan) return false;
    const { x, y, z } = data;
    const s = plan.scale;
    const lift = 0.5 * s;
    fire(take('fireball', x, y + lift, z), plan.fireball.count, plan.fireball.size, plan.fireball.life, 4 * s);
    fire(take('smoke', x, y + 0.3, z), plan.smoke.count, plan.smoke.size, plan.smoke.life, 2 * s);
    if (plan.sparks.count > 0) {
      if (plan.sparks.aim) {
        const sys = take('coneSparks', x, y + 0.3, z);
        // El cono emite hacia +Z del emisor: se mira hacia delante (yaw) y algo hacia arriba
        _aim.set(x + plan.sparks.aim.x, y + 0.45, z + plan.sparks.aim.z);
        sys.emitter.lookAt(_aim);
        sys.emitter.updateMatrixWorld(true);
        fire(sys, plan.sparks.count, plan.sparks.size, plan.sparks.life, plan.sparks.speed);
      } else {
        fire(take('sparks', x, y + 0.3, z), plan.sparks.count, plan.sparks.size, plan.sparks.life, plan.sparks.speed);
      }
    }
    if (plan.debris.count > 0) fire(take('debris', x, y + 0.1, z), plan.debris.count, plan.debris.size, plan.debris.life, plan.debris.speed);
    return true;
  }

  /**
   * Chorro de humo o polvo (armas de los vehículos: explosivesFx.vehicleBlast).
   * @param {number} x
   * @param {number} y
   * @param {number} z
   * @param {{x:number,y:number,z:number}} dir unitaria
   * @param {{ count: number, speed: number, spread: number, size: number, life: number, along?: number, color: number[] }} o
   *   color: [r, g, b, a] (0..1)
   */
  function jet(x, y, z, dir, o) {
    const sys = take('jet', x, y, z);
    const e = /** @type {JetEmitter} */ (sys.emitterShape);
    e.dir.set(dir.x, dir.y, dir.z);
    e.spread = o.spread;
    e.along = o.along ?? 0.5;
    sys.startColor = new ConstantColor(new Vector4(o.color[0], o.color[1], o.color[2], o.color[3]));
    const q = opts.particleScale ?? (opts.lowDetail ? 0.5 : 1);
    fire(sys, Math.max(3, Math.round(o.count * q)), o.size, o.life, 0);
    sys.startSpeed = new IntervalValue(o.speed * 0.25, o.speed);
  }

  /** Llamarada breve en una boca (cañón, tobera): unas pocas llamas con textura. @param {number} size m */
  function flare(x, y, z, size) {
    fire(take('fireball', x, y, z), 7, size, 0.16, size * 2.2);
  }

  // ------------------------------------------------------------ estelas
  /**
   * Empieza la estela de un cohete o Javelin en (x, y, z). @returns {ParticleSystem | null} null si el tipo no lleva
   * @param {string} type
   */
  function startTrail(type, x, y, z) {
    const plan = trailPlan(type, opts);
    if (!plan) return null;
    const sys = take('trail', x, y, z);
    // Sin esto, el primer tramo contaría el salto desde donde estaba la estela anterior y dibujaría una raya de humo
    sys.emissionState.previousWorldPos = undefined;
    sys.emissionOverDistance = new ConstantValue(plan.perMeter);
    sys.startLife = new IntervalValue(plan.life * 0.55, plan.life);
    sys.restart();
    sys.play();
    return sys;
  }

  /** Mueve la estela con su proyectil. */
  function moveTrail(sys, x, y, z) {
    if (!sys) return;
    sys.emitter.position.set(x, y, z);
    sys.emitter.updateMatrixWorld(true);
  }

  /** El proyectil ya no está: deja de salir humo (el que hay termina su vida). */
  function endTrail(sys) {
    if (sys && !sys.emitEnded) sys.endEmit();
  }

  // ------------------------------------------------------------ áreas
  /**
   * Áreas activas: su emisor (un punto) salta cada fotograma a un sitio al azar del círculo del área, así las partículas
   * salen repartidas por el suelo. (Tumbar un CircleEmitter girando el emisor encoge y apaga las partículas al
   * dibujarlas: three.quarks usa el giro del emisor también al dibujar.)
   * @type {Array<{ sys: ParticleSystem, x: number, y: number, z: number, radius: number }>}
   */
  const activeAreas = [];

  /** Arranca un sistema de área en el suelo (centro x, y, z; radio del plan). */
  function startAreaLayer(layer, x, y, z, layerPlan, rgb) {
    const sys = take(layer, x, y, z);
    for (let i = activeAreas.length - 1; i >= 0; i--) if (activeAreas[i].sys === sys) activeAreas.splice(i, 1);
    activeAreas.push({ sys, x, y, z, radius: layerPlan.radius });
    sys.emitterShape = new PointEmitter();
    sys.emissionOverTime = new ConstantValue(layerPlan.rate);
    sys.startSize = new IntervalValue(layerPlan.size * 0.6, layerPlan.size);
    sys.startLife = new IntervalValue(layerPlan.life * 0.6, layerPlan.life);
    if (rgb) sys.startColor = new ConstantColor(new Vector4(rgb[0], rgb[1], rgb[2], layer === 'areaSmoke' ? 0.85 : 1));
    sys.restart();
    sys.play();
    return sys;
  }

  /**
   * Empieza un área (fuego del molotov o nube de humo) en el suelo. @returns {ParticleSystem[] | null} sus sistemas
   * (para endArea), o null si el tipo no lleva.
   * @param {{ kind?: string, r?: number, color?: string }} data
   * @param {number} x
   * @param {number} gy altura del suelo
   * @param {number} z
   */
  function startArea(data, x, gy, z) {
    const plan = areaPlan(data, opts);
    if (!plan) return null;
    const list = [];
    // Las llamas nacen a media altura (centradas en el suelo, la mitad quedaba enterrada)
    if (plan.flames) list.push(startAreaLayer('flames', x, gy + plan.flames.size * 0.35, z, plan.flames, null));
    // El humo, a media altura de sus volutas (centradas en el suelo quedaban cortadas en seco por el terreno)
    list.push(startAreaLayer('areaSmoke', x, gy + Math.max(plan.flames ? 1 : 0, plan.smoke.size * 0.35), z, plan.smoke, plan.smoke.color));
    return list;
  }

  /** El área se apaga: dejan de salir partículas (las que hay terminan su vida). */
  function endArea(list) {
    if (!list) return;
    for (const sys of list) {
      if (!sys.emitEnded) sys.endEmit();
      for (let i = activeAreas.length - 1; i >= 0; i--) if (activeAreas[i].sys === sys) activeAreas.splice(i, 1);
    }
  }

  /** @param {number} dt s */
  function update(dt) {
    if (!awake) return;
    idleIn -= dt;
    if (idleIn <= 0) {
      idleIn = IDLE_CHECK_SEC;
      if (!anythingAlive()) {
        awake = false;
        batch.visible = false;
        return;
      }
    }
    for (const a of activeAreas) {
      const ang = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * a.radius;
      a.sys.emitter.position.set(a.x + Math.cos(ang) * d, a.y, a.z + Math.sin(ang) * d);
      a.sys.emitter.updateMatrixWorld(true);
    }
    batch.update(Math.min(dt, 0.1));
  }

  function reset() {
    activeAreas.length = 0;
    for (const p of Object.values(pools)) for (const sys of p.list) sys.stop();
  }

  function dispose() {
    reset();
    for (const p of Object.values(pools)) {
      for (const sys of p.list) {
        batch.deleteSystem(sys);
        sys.emitter.removeFromParent();
        sys.dispose();
      }
    }
    batch.removeFromParent();
    texture.dispose();
    additive.dispose();
    normal.dispose();
    fireMat.dispose();
  }

  return {
    burst, jet, flare, startTrail, moveTrail, endTrail, startArea, endArea, update, reset, dispose, batch,
    /** ¿Hay algo vivo? (pruebas y mediciones) */
    get awake() {
      return awake;
    }
  };
}
