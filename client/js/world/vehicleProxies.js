// client/js/world/vehicleProxies.js
// Vehículos aparcados en una malla por material. Cada vehículo son 20-60 piezas sueltas (ruedas, volante, puertas, torreta,
// misiles) y otras tantas llamadas de dibujo, aunque casi todos los del mapa estén parados: con varios a la vista eran más de
// 300 por fotograma, lo que más frena a un teléfono. Uno que lleva un rato quieto y a unos metros se dibuja con sus mismas
// piezas fundidas, en la misma postura: se ve igual. En cuanto se acerca alguien de aquí, se mueve, gira la torreta, dispara,
// se quema o le pegan algo, vuelve el modelo de verdad en ese mismo fotograma.
// Lo que se funde es lo que se ve en ese momento: el misil ya disparado sigue faltando y la torreta queda donde la dejaron.
// Las piezas repetidas (eslabones de oruga, cohetes) no se funden: se dibujan con las matrices del propio modelo. Uno fundido
// se sigue repasando por turnos, por si algo cambió sin aviso (una recarga a medias, un C4 pegado).
// No toca el modelo ni vehicles.js: solo mira sus entradas. Las fundidas se comparten entre los de la misma postura.

import * as THREE from 'three';
import { mergeMeshGeometries, materialSignature } from './modelMerge.js';
import { markSharedCocoraResource } from './cocoraAssets.js';
import { skipMatrixWhileHidden } from '../core/matrixPolicy.js';
import { lodGeometry } from '../player/avatarLod.js';

/** Más cerca que esto (m, con margen), siempre el modelo: se sube, se mira por dentro, se abre. */
const NEAR_M = 14;
const NEAR_MARGIN_M = 3;
/** Tiempo quieto antes de fundirlo. */
const STILL_MS = 1500;
/** Posturas distintas que se funden como mucho (una por tipo y alguna más): lo demás sigue con su modelo. */
const MAX_SHAPES = 16;
/** Largo en píxeles por debajo del cual basta una malla más sencilla. */
const LOD_PX = Object.freeze([140, 50]);

const attributesOf = (g) => Object.keys(g.attributes).sort().map((n) => `${n}${g.attributes[n].itemSize}`).join();
const q = (v) => Math.round(v * 200);

/** ¿El mismo estado? (los parados se repiten en los fotogramas clave con otra hora) */
function sameState(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k in a) {
    if (k === 't' || a[k] === b[k]) continue;
    if (typeof a[k] === 'object' && a[k] && b[k] && JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    return false;
  }
  return true;
}

const _rel = new THREE.Matrix4();

/** Postura, piezas visibles y materiales del modelo (respecto a su raíz), o null si lleva algo que no se puede fundir. */
function shapeOf(root) {
  const out = [];
  let ok = true;
  const visit = (o) => {
    if (!ok || (!o.visible && o !== root)) return;
    const any = /** @type {any} */ (o);
    if (any.isLight || any.isSkinnedMesh || any.isSprite || any.isPoints || any.isLine || Array.isArray(any.material) || o.userData.placedExplosive) {
      ok = false;
      return;
    }
    const p = o.position;
    const r = o.quaternion;
    const s = o.scale;
    if (!o.matrixAutoUpdate) out.push(...o.matrix.elements.map(q));
    else if (o !== root) out.push(q(p.x), q(p.y), q(p.z), q(r.x), q(r.y), q(r.z), q(r.w), q(s.x), q(s.y), q(s.z));
    if (any.isMesh) out.push(`g${any.geometry.id}m${any.material.id}`);
    for (const c of o.children) visit(c);
  };
  visit(root);
  return ok ? out.join() : null;
}

/** Color liso y opaco: las piezas que solo se distinguen por él van juntas, con el color en los vértices. */
const isPlain = (m) => Boolean(m.color) && !m.map && !m.transparent && !m.vertexColors;
/** Su material, uno por clase (el mismo programa que el cuchillo fundido de los soldados, ya compilado). @type {Map<string, THREE.Material>} */
const _plain = new Map();
function plainMaterial(m) {
  const key = materialSignature(m, { ignoreColor: true });
  let out = _plain.get(key);
  if (!out) {
    out = markSharedCocoraResource(m.clone());
    /** @type {any} */ (out).color.set(0xffffff);
    out.vertexColors = true;
    _plain.set(key, out);
  }
  return out;
}

/** Piezas visibles por material. */
function partsByMaterial(root) {
  const groups = new Map();
  root.updateMatrixWorld(true);
  root.traverseVisible((o) => {
    const m = /** @type {any} */ (o);
    if (!m.isMesh || m.isInstancedMesh) return;
    const plain = isPlain(m.material);
    const key = `${plain ? materialSignature(m.material, { ignoreColor: true }) : m.material.id}|${attributesOf(m.geometry)}|${m.castShadow}|${m.receiveShadow}|${m.renderOrder}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  });
  return [...groups.values()];
}

/** @param {THREE.Scene} scene */
export function createVehicleProxies(scene) {
  const group = new THREE.Group();
  group.name = 'vehicleProxies';
  group.matrixAutoUpdate = false;
  scene.add(group);
  /** Postura → mallas fundidas. @type {Map<string, Array<{ geometry: THREE.BufferGeometry, material: THREE.Material, from: any }>>} */
  const shapes = new Map();
  /** @type {Map<any, any>} entrada del vehículo → su ficha */
  const records = new Map();
  /** La que se está fundiendo: un material por fotograma. */
  let building = null;
  let turn = 0;

  function release(e, rec) {
    if (rec.proxy) {
      rec.proxy.removeFromParent();
      rec.proxy = null;
      e.root.visible = true;
    }
  }

  function build(e, shape) {
    const parts = partsByMaterial(e.root); // (deja las matrices al día)
    building = { shape, parts, done: [], inv: new THREE.Matrix4().copy(e.root.matrixWorld).invert() };
  }
  function buildStep() {
    const b = building;
    const meshes = b.parts.shift();
    if (meshes) {
      const [from] = meshes;
      const bake = meshes.some((m) => m.material !== from.material);
      const geometry = markSharedCocoraResource(mergeMeshGeometries(meshes, b.inv, { bakeColor: bake }));
      b.done.push({ geometry, material: bake ? plainMaterial(from.material) : from.material, from });
      return;
    }
    shapes.set(b.shape, b.done);
    building = null;
  }

  function show(e, rec, pieces) {
    const proxy = new THREE.Group();
    proxy.name = 'vehicleProxy';
    proxy.matrixAutoUpdate = false;
    e.root.updateMatrixWorld(true);
    proxy.matrix.copy(e.root.matrix);
    proxy.matrixWorldNeedsUpdate = true;
    for (const { geometry, material, from } of pieces) {
      const m = new THREE.Mesh(geometry, material);
      m.matrixAutoUpdate = false;
      m.castShadow = from.castShadow;
      m.receiveShadow = from.receiveShadow;
      m.renderOrder = from.renderOrder;
      proxy.add(m);
    }
    const inv = new THREE.Matrix4().copy(e.root.matrixWorld).invert();
    e.root.traverseVisible((o) => {
      const from = /** @type {any} */ (o);
      if (!from.isInstancedMesh) return;
      const m = new THREE.InstancedMesh(from.geometry, from.material, 0);
      m.instanceMatrix = from.instanceMatrix; // las del modelo: un cohete gastado sigue escondido
      m.instanceColor = from.instanceColor;
      m.count = from.count;
      m.matrixAutoUpdate = false;
      m.matrix.copy(_rel.multiplyMatrices(inv, from.matrixWorld));
      m.castShadow = from.castShadow;
      m.receiveShadow = from.receiveShadow;
      m.frustumCulled = from.frustumCulled;
      proxy.add(m);
    });
    group.add(proxy);
    rec.proxy = proxy;
    rec.level = 0;
    if (!rec.skips) {
      skipMatrixWhileHidden(e.root);
      rec.skips = true;
    }
    e.root.visible = false;
  }

  return {
    group,
    /**
     * Antes del dibujo, con los vehículos ya colocados.
     * @param {{ forEach: (fn: (e: any) => void) => void }} view vehicleView
     * @param {THREE.PerspectiveCamera} camera
     * @param {number} viewHeightPx alto de la escena en píxeles
     * @param {number} now ms
     */
    update(view, camera, viewHeightPx, now) {
      turn++;
      if (building) buildStep();
      const eye = camera.position;
      const pxPerM = viewHeightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
      let index = 0;
      let count = 0;
      view.forEach(() => { count++; });
      view.forEach((e) => {
        const i = index++;
        let rec = records.get(e);
        if (!rec) records.set(e, (rec = { last: null, since: now, proxy: null, kids: 0, level: 0, skips: false, shape: '' }));
        rec.seen = turn;
        const last = e.states[e.states.length - 1];
        const active = e.burnt || e.predicted || e.mountAim || e.driverInput || !last || e.root.children.length !== rec.kids || !sameState(last, rec.last);
        if (active) {
          rec.since = now;
          rec.kids = e.root.children.length;
        }
        rec.last = last;
        const d = eye.distanceTo(e.root.position);
        if (active || d < NEAR_M + (rec.proxy ? 0 : NEAR_MARGIN_M)) {
          release(e, rec);
          return;
        }
        if (!rec.proxy) {
          // De uno en uno: mirar la postura son ~60 nodos
          if (now - rec.since < STILL_MS || !e.root.visible || turn % Math.max(1, count) !== i || building) return;
          const shape = shapeOf(e.root);
          if (!shape) {
            rec.since = now + 10000;
            return;
          }
          if (shape !== rec.shape) {
            rec.shape = shape; // dos repasos iguales: que no esté a mitad de una recarga o de un balanceo
            return;
          }
          const pieces = shapes.get(shape);
          if (pieces) show(e, rec, pieces);
          else if (shapes.size < MAX_SHAPES) build(e, shape);
          return;
        }
        if (turn % Math.max(1, count) === i && shapeOf(e.root) !== rec.shape) {
          rec.since = now;
          release(e, rec);
          return;
        }
        const px = (pxPerM * 5) / d;
        const level = px < LOD_PX[1] * (rec.level === 2 ? 1.12 : 1) ? 2 : px < LOD_PX[0] * (rec.level >= 1 ? 1.12 : 1) ? 1 : 0;
        if (level === rec.level && !rec.retry) return;
        rec.retry = false;
        for (const m of rec.proxy.children) {
          if (m.isInstancedMesh) continue;
          const base = (m.userData.base ??= m.geometry);
          const g = lodGeometry(base, level);
          if (g) m.geometry = g;
          else rec.retry = true;
        }
        rec.level = level;
      });
      for (const [e, rec] of records) {
        if (rec.seen === turn) continue;
        release(e, rec); // el vehículo ya no está
        records.delete(e);
      }
    },
    /** Vuelve a su modelo ya (la repetición al morir esconde el de verdad). @param {any} e entrada del vehículo */
    release(e) {
      const rec = records.get(e);
      if (rec) release(e, rec);
    },
    /** Vehículos fundidos ahora (depuración y pruebas). */
    get active() {
      return group.children.length;
    }
  };
}
