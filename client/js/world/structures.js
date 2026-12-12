// client/js/world/structures.js
// Estructuras y POIs: casas coloniales, puentes, monumento COCORA, helicóptero siniestrado, fusión estática de
// geometrías por material, puertas interactivas/destructibles y ventanas rompibles.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildAH64ApacheWreckSite } from '/Modelos%203D/ah64Wreck.js';
import { isSharedArmasV1Geometry } from '/Modelos%203D/armasV1.js';
import { isSharedAircraftGeometry } from '/Modelos%203D/avionesShared.js';
import {
  MODEL_TEX,
  applyArchitecturalBoxUVs,
  getColonialHouseMaterials,
  buildExternalCocoraSignGroup
} from '/Modelos%203D/cocoraModels.js';
import { createCelToonMaterial, perturbGeometry } from './materials.js';
import { createEraModel } from './eventModels.js';
import { buildFittedWindowGroup, getLoadedDoorPrototypes } from './openingsAssets.js';
import { WindowBatcher } from './windowBatch.js';
import { DoorBatcher } from './doorBatch.js';
import {
  consolidationKey,
  getConsolidatedMaterial,
  consolidatedAttributeNames,
  bakeMaterialAttributes
} from './materialConsolidation.js';
import { HOUSE_GLASS_STYLE } from '/shared/map/destructibleHouses.js';
import { createFallenSoldier, isSoldierModelReady } from '../player/soldierAvatar.js';

/**
 * Funde las mallas de un grupo por material, en coordenadas del propio grupo (para piezas que se animan juntas,
 * como el rotor del helicóptero estrellado: una llamada de dibujo por material en vez de una por pieza).
 * Solo funde materiales simples y opacos con atributos compatibles; el resto queda igual.
 * @param {THREE.Object3D} root
 */
export function mergeSubtreeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  root.traverse((o) => {
    if (o === root || !o.isMesh || o.isInstancedMesh || Array.isArray(o.material) || o.material?.transparent) return;
    const g = o.geometry;
    const names = Object.keys(g.attributes).sort().join(',');
    const key = `${o.material.uuid}|${names}|${o.castShadow}|${o.receiveShadow}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { material: o.material, meshes: [], cast: o.castShadow, receive: o.receiveShadow }));
    b.meshes.push(o);
  });
  const rel = new THREE.Matrix4();
  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const parts = b.meshes.map((m) => {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      rel.multiplyMatrices(inv, m.matrixWorld);
      g.applyMatrix4(rel);
      return g;
    });
    const merged = mergeGeometries(parts);
    for (const g of parts) g.dispose();
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.material);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.receive;
    for (const m of b.meshes) m.removeFromParent();
    root.add(mesh);
  }
  // Grupos que quedaron vacíos
  for (let i = root.children.length - 1; i >= 0; i--) {
    const ch = root.children[i];
    let hasMesh = false;
    ch.traverse((o) => { if (o.isMesh) hasMesh = true; });
    if (!hasMesh && !ch.isMesh) ch.removeFromParent();
  }
}

function zocaloOrBeamMat(beamMat) {
  return beamMat;
}

export const structureMethods = {
  buildCocoraMonument(mon, stoneMat) {
    const signGroup = buildExternalCocoraSignGroup(mon, stoneMat);
    if (signGroup) this.structuresGroup.add(signGroup);
  },

  buildCrashedHelicopter(wreck) {
    this.heliAnimState = buildAH64ApacheWreckSite(
      wreck,
      this.structuresGroup,
      this.addLightAnchor.bind(this)
    );
    // Los militares caídos del mapa anterior (comparten geometría con los avatares: se quitan sin liberar)
    for (const s of this.fallenSoldiers || []) s.removeFromParent();
    this.fallenSoldiers = null;
  },

  /**
   * Militares caídos junto al helicóptero estrellado (map.helicopterWreck.fallen). Se ponen cuando el modelo del
   * soldado ya cargó; hasta entonces el mundo lo vuelve a intentar en cada fotograma.
   */
  placeFallenSoldiers(wreck) {
    if (!isSoldierModelReady()) return;
    this.fallenSoldiers = wreck.fallen.map((f, i) => {
      const s = createFallenSoldier(i);
      if (!s) return null;
      s.position.set(f.x, f.y, f.z);
      s.rotation.y = f.yaw;
      s.updateMatrixWorld(true);
      // Tendidos y quietos: ni el cuerpo ni sus huesos vuelven a moverse
      s.traverse((o) => {
        o.matrixAutoUpdate = false;
        // Como no se mueven, su esfera ya con la pose sirve para recortarlos: antes se dibujaban (20 000 triángulos cada
        // uno) también detrás de la cámara y desde cualquier parte del mapa
        const skin = /** @type {any} */ (o);
        if (skin.isSkinnedMesh) {
          skin.boundingSphere = null;
          skin.computeBoundingSphere();
          skin.frustumCulled = true;
        }
      });
      s.userData.lodAvatar = { root: s };
      // En la escena, no en structuresGroup: comparte geometría y esqueleto con los avatares y no se libera con el mapa
      this.scene.add(s);
      return s;
    }).filter(Boolean);
  },

  /** Igual que buildRealisticStructuresAndPOIsSteps, de corrido. */
  buildRealisticStructuresAndPOIs(map) {
    const steps = this.buildRealisticStructuresAndPOIsSteps(map);
    while (!steps.next().done);
  },

  /** Estructuras del mapa como generador: cede entre secciones y cada 3 edificios (era ~1.6 s seguidos). */
  *buildRealisticStructuresAndPOIsSteps(map) {
    const stoneMat = createCelToonMaterial({ map: MODEL_TEX.stone([1.8, 1.8], 3), color: '#a8b0bc' });
    const darkStoneMat = createCelToonMaterial({ map: MODEL_TEX.rockDiffuse(), color: '#6b7585' });
    const ruinStoneMat = createCelToonMaterial({ map: MODEL_TEX.stone([1.6, 1.6], 7), color: '#8f9aa6' });
    const doorWoodMat = createCelToonMaterial({ map: MODEL_TEX.cedarPlanks([1.2, 1.8]), color: '#a8683a' });
    const beamMat = createCelToonMaterial({ map: MODEL_TEX.cedarPlanks([1.5, 1.0]), color: '#6e4628' });
    const clayRoofMat = createCelToonMaterial({ map: MODEL_TEX.clayRoofTiles([2.0, 2.0]), color: '#e26c40' });
    const goldMat = createCelToonMaterial({ color: '#facc15' }, 0.35);
    const CM = getColonialHouseMaterials();
    for (const sharedMat of Object.values(CM)) {
      if (sharedMat && sharedMat.isMaterial) this.sharedMaterials.add(sharedMat);
    }
    const crystalMat = new THREE.MeshStandardMaterial({
      color: '#fbbf24',
      emissive: '#f59e0b',
      emissiveIntensity: 0.9,
      roughness: 0.2
    });

    // Monumento "COCORA" con Cóndor en la colina y Helicóptero UH-1 Militar Estrellado ("Modelos 3D/")
    this.buildCocoraMonument(map.cocoraMonument, stoneMat);
    this.buildCrashedHelicopter(map.helicopterWreck);

    // La Plaza de Salento tiene el árbol de Navidad gigante (map.christmasTree): se dibuja con las edificaciones de
    // época (addEraStructures) y lo anima updateChristmasTree

    // Los puentes son modelos de "Modelos 3D/Elementos 3D/Puentes": se dibujan con las edificaciones de época
    // (map.eraStructures, addEraStructures)

    // Cuevas Rocosas Explorables
    const caveRockGeo = perturbGeometry(new THREE.DodecahedronGeometry(1.0, 1), 0.22, 141);
    yield;
    for (const cv of map.caves || []) {
      const g = new THREE.Group();
      g.position.set(cv.x, cv.floorY, cv.z);
      g.rotation.y = cv.yaw;

      const halfW = cv.width * 0.5;
      const halfL = cv.length * 0.5;

      for (let lz = -halfL; lz <= halfL; lz += 2.3) {
        for (const side of [-1, 1]) {
          const wallRock = new THREE.Mesh(caveRockGeo.clone(), darkStoneMat);
          wallRock.scale.set(1.9, 3.6, 2.1);
          wallRock.position.set(side * (halfW + 1.15), 2.3, lz);
          wallRock.rotation.y = lz * 0.5 + side;
          wallRock.castShadow = true;
          wallRock.receiveShadow = true;
          g.add(wallRock);
        }
      }
      for (let lx = -halfW - 0.8; lx <= halfW + 0.8; lx += 2.2) {
        const backRock = new THREE.Mesh(caveRockGeo.clone(), darkStoneMat);
        backRock.scale.set(2.2, 4.0, 2.2);
        backRock.position.set(lx, 2.6, -halfL - 1.1);
        backRock.castShadow = true;
        g.add(backRock);
      }

      const vaultThick = cv.roofTopY - (cv.floorY + cv.clearanceH);
      const roofBlock = new THREE.Mesh(
        new THREE.BoxGeometry(cv.width + 3.4, vaultThick, cv.length + 2.4),
        darkStoneMat
      );
      roofBlock.position.set(0, cv.clearanceH + vaultThick * 0.5, -0.3);
      roofBlock.castShadow = true;
      roofBlock.receiveShadow = true;
      g.add(roofBlock);

      for (const side of [-1, 1]) {
        const archPillar = new THREE.Mesh(caveRockGeo.clone(), stoneMat);
        archPillar.scale.set(1.6, 3.2, 1.7);
        archPillar.position.set(side * (halfW + 0.6), 2.2, halfL + 0.6);
        archPillar.castShadow = true;
        g.add(archPillar);
      }
      const archCrown = new THREE.Mesh(caveRockGeo.clone(), stoneMat);
      archCrown.scale.set(halfW + 2.4, 2.1, 2.4);
      archCrown.position.set(0, cv.clearanceH + 1.5, halfL + 0.4);
      g.add(archCrown);

      for (const [sx, sz] of [[-1.8, -2.5], [2.1, 0.5], [-0.5, -5.2], [1.6, 3.2]]) {
        const stal = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.95, 6), stoneMat);
        stal.rotation.x = Math.PI;
        stal.position.set(sx, cv.clearanceH - 0.42, sz);
        g.add(stal);
      }

      for (const [cxOff, czOff] of [[-halfW + 0.45, -2.2], [halfW - 0.45, 1.8]]) {
        const crys = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), crystalMat);
        crys.scale.set(0.7, 1.6, 0.7);
        crys.position.set(cxOff, 0.55, czOff);
        g.add(crys);
      }
      this.addLightAnchor(g, '#fbbf24', 1.45, 18, 1.6, 0, 2.9, -1.2);

      this.structuresGroup.add(g);
    }

    // Casas Destruidas / En Ruinas
    yield;
    for (const rh of map.ruinedHouses || []) {
      const g = new THREE.Group();
      const foundH = Math.max(0.6, rh.floorY - rh.minGroundY);
      const found = new THREE.Mesh(new THREE.BoxGeometry(rh.w + 0.6, foundH, rh.d + 0.6), ruinStoneMat);
      found.position.set(rh.x, rh.floorY - foundH * 0.5, rh.z);
      found.castShadow = true;
      found.receiveShadow = true;
      g.add(found);
      // Las ruinas son el modelo de Unity (edificación de época): aquí solo va el cimiento
      if (rh.glb) {
        this.structuresGroup.add(g);
        continue;
      }

      const weatheredWall = createCelToonMaterial({ map: MODEL_TEX.baharequePlaster([1.6, 1.6]), color: '#dad6ce' });
      const addBrokenWall = (wx, wz, sx, sy, sz) => {
        const wy = rh.floorY + sy * 0.5;
        const m = new THREE.Mesh(
          applyArchitecturalBoxUVs(new THREE.BoxGeometry(sx, sy, sz), wx, wy, wz, 2.2, 2.2),
          weatheredWall
        );
        m.position.set(wx, wy, wz);
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
      };

      addBrokenWall(rh.x - rh.w * 0.25 - 0.5, rh.z + rh.d * 0.5, rh.w * 0.5 - 1.1, 1.85, 0.30);
      addBrokenWall(rh.x + rh.w * 0.25 + 0.6, rh.z + rh.d * 0.5, rh.w * 0.5 - 1.2, 1.15, 0.30);
      addBrokenWall(rh.x - rh.w * 0.18, rh.z - rh.d * 0.5, rh.w * 0.62, 1.35, 0.30);
      addBrokenWall(rh.x - rh.w * 0.5, rh.z - 0.6, 0.30, 2.15, rh.d * 0.62);
      addBrokenWall(rh.x + rh.w * 0.5, rh.z + 0.8, 0.30, 1.05, rh.d * 0.58);

      const collapsedRoof = new THREE.Mesh(new THREE.BoxGeometry(rh.w * 0.44, 0.16, rh.d * 0.48), clayRoofMat);
      collapsedRoof.position.set(rh.x - rh.w * 0.24, rh.floorY + 1.75, rh.z - rh.d * 0.18);
      collapsedRoof.rotation.set(0.28, 0.08, -0.36);
      collapsedRoof.castShadow = true;
      g.add(collapsedRoof);

      for (const [bx, bz, rzAng] of [[-1.5, 1.2, 0.52], [0.8, -1.5, -0.44], [2.0, 1.8, 0.68]]) {
        const brokenBeam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 3.6), beamMat);
        brokenBeam.position.set(rh.x + bx, rh.floorY + 0.85, rh.z + bz);
        brokenBeam.rotation.set(0.38, rzAng, 0.25);
        g.add(brokenBeam);
      }

      const rubble = new THREE.Mesh(caveRockGeo.clone(), ruinStoneMat);
      rubble.scale.set(1.3, 0.75, 1.15);
      rubble.position.set(rh.x + 2.1, rh.floorY + 0.42, rh.z - 1.15);
      rubble.castShadow = true;
      g.add(rubble);

      this.structuresGroup.add(g);
    }
    caveRockGeo.dispose();

    // Ruinas Precolombinas
    yield;
    for (const r of map.ruins) {
      const g = new THREE.Group();
      const platform = new THREE.Mesh(new THREE.CylinderGeometry(10.8, 11.8, 3.0, 12), ruinStoneMat);
      platform.position.set(r.x, r.y - 1.5, r.z);
      platform.receiveShadow = true;
      const altar = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.15, 2.2), stoneMat);
      altar.position.set(r.x, r.y + 0.57, r.z);
      altar.castShadow = true;
      g.add(platform, altar);

      for (const p of r.pillars) {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.56, p.h, 10), ruinStoneMat);
        col.position.set(p.x, p.y + p.h * 0.5, p.z);
        col.castShadow = true;
        const cap = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.28, 1.25), stoneMat);
        cap.position.set(p.x, p.y + p.h + 0.12, p.z);
        g.add(col, cap);
      }
      this.structuresGroup.add(g);
    }

    yield;

    // Construir Puertas Interactivas/Destructibles (E para abrir/cerrar, destructibles a disparos)
    // Agrupadas en InstancedMesh por variante GLB (pivote exacto en bisagra) o respaldo de 3 mallas instanciadas
    this.doorBatcher = new DoorBatcher(
      this.structuresGroup,
      { leaf: doorWoodMat, inset: zocaloOrBeamMat(beamMat), handle: goldMat },
      getLoadedDoorPrototypes(this.sharedMaterials, this.sharedGeometries)
    );
    yield;
    for (const d of map.doors || []) {
      const pivot = new THREE.Group();
      // La bisagra va en el borde menor de la hoja (o en el mayor si hingeMax: la hoja derecha de una contraventana)
      const halfW = d.width * 0.5 * (d.hingeMax ? -1 : 1);
      if (d.axis === 'z') {
        pivot.position.set(d.x - halfW, d.y, d.z);
      } else {
        pivot.position.set(d.x, d.y, d.z - halfW);
      }
      const batchIndex = this.doorBatcher.add(d, pivot);

      this.doorVisuals.set(d.id, {
        data: d,
        pivot,
        batchIndex,
        curAngle: 0,
        targetAngle: 0
      });
    }
    this.doorBatcher.build();

    // Construir Ventanas Coloniales Transparentes y Rompibles (transparent: true, opacity: 0.35, depthWrite: false)
    // Agrupadas por zona y material (windowBatch.js): romper una ventana colapsa solo sus vértices
    const shutterPalette = ['#2b6cb0', '#2f7a4f', '#c8652f', '#0284c7'];
    let winIdx = 0;
    this.windowBatcher = new WindowBatcher(this.structuresGroup);
    for (const w of map.windows || []) {
      if (w.style === HOUSE_GLASS_STYLE) continue; // vidrios de las casas: destructibleHouses.js
      const frameHex = shutterPalette[winIdx % shutterPalette.length];
      winIdx++;
      const { group: wg } = buildFittedWindowGroup(w, frameHex, this.sharedMaterials);
      this.windowBatcher.add(w.id, wg);
      this.windowVisuals.set(w.id, { data: w });
    }
    this.windowBatcher.build();
    for (const w of map.windows || []) {
      if (w.broken && w.style !== HOUSE_GLASS_STYLE) this.windowBatcher.setVisible(w.id, false);
    }

    yield;
    this.mergeStaticStructures();
    yield;
    this.addEraStructures(map);
    yield;
    this.buildDestructibleHouses(map);
  },

  // Edificaciones de época (GLB del repo CocoraStrike) colocadas por shared/map/eraStructures.js. Se añaden
  // DESPUÉS de fusionar los estáticos: sus geometrías son compartidas entre copias y no deben bakearse.
  addEraStructures(map) {
    this.eraModels = [];
    const castEraShadows = !this.qualityPreset?.lowDetail;
    for (const e of map.eraStructures || []) {
      // El árbol de Navidad y los puentes de madera salen fundidos por material (eventModels.js)
      const model = createEraModel(e.key);
      if (!model) continue;
      model.position.set(e.x, e.y, e.z);
      model.rotation.y = e.rotY;
      model.matrixAutoUpdate = false;
      model.updateMatrix();
      model.traverse((o) => {
        o.matrixAutoUpdate = false;
        o.updateMatrix();
        if (o.isMesh) {
          o.castShadow = castEraShadows;
          o.receiveShadow = true;
        }
      });
      model.updateMatrixWorld(true);
      this.structuresGroup.add(model);
      this.eraModels.push(model);
      if (e.key === 'arbol_navidad') this.setupChristmasTree(model, map.christmasTree);
      // Puentes destructibles: el modelo se parte en sus tramos (client/js/world/bridges.js)
      if (e.bridge !== undefined) this.setupBridgeSections(model, e.bridge);
    }
  },

  // Fusiona las piezas estáticas de las estructuras (muros, techos, escalones, barandas, cimientos,
  // monumento, restos del helicóptero...) que comparten material y banderas de sombra, agrupadas por
  // zonas de 64 m. Los triángulos, materiales y sombras son exactamente los mismos; solo cambia que
  // se envían en muchas menos llamadas de dibujo. Puertas, ventanas, piezas transparentes, ocultas
  // o con lógica propia quedan intactas. Los materiales que solo difieren en color, rugosidad o metalicidad
  // se agrupan en uno (materialConsolidation.js) y esos valores viajan como atributos de vértice.
  mergeStaticStructures() {
    const consolidatedMats = (this._consolidatedMats ??= new Map());
    const root = this.structuresGroup;
    const keepRoots = new Set();
    for (const entry of this.doorVisuals.values()) keepRoots.add(entry.pivot);
    for (const anchor of this.lightAnchors) keepRoots.add(anchor);
    // El rotor gira: sus ~20 piezas se funden por material dentro de su propio grupo (sigue girando entero).
    // El cañón no se mueve: entra en la fusión estática normal.
    if (this.heliAnimState?.rotorHead) {
      mergeSubtreeByMaterial(this.heliAnimState.rotorHead);
      keepRoots.add(this.heliAnimState.rotorHead);
    }
    if (this.heliAnimState?.chinGun) {
      this.heliAnimState.chinGun.traverse((o) => {
        delete o.userData.keepSeparate;
      });
    }
    if (this.heliAnimState?.fireMeshes) {
      for (const f of this.heliAnimState.fireMeshes) keepRoots.add(f.mesh);
    }

    root.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const defaultOnBeforeRender = THREE.Object3D.prototype.onBeforeRender;
    // 128 m: con la consolidación de materiales, menos llamadas sin dibujar más triángulos fuera de vista
    const CELL = 128;

    const buckets = new Map();
    const visit = (obj, chainVisible) => {
      if (keepRoots.has(obj)) return;
      const visible = chainVisible && obj.visible;
      for (let i = 0; i < obj.children.length; i++) visit(obj.children[i], visible);
      if (!obj.isMesh || obj.isInstancedMesh || obj.isSkinnedMesh || !visible) return;
      const mat = obj.material;
      const geo = obj.geometry;
      if (!mat || Array.isArray(mat) || mat.transparent) return;
      if (obj.onBeforeRender !== defaultOnBeforeRender || obj.userData.keepSeparate) return;
      // (los grupos de la geometría solo importan con materiales en arreglo, ya excluidos arriba)
      if (!geo.attributes.position || geo.morphAttributes.position) return;
      const names = Object.keys(geo.attributes).sort();
      for (const n of names) if (geo.attributes[n].isInterleavedBufferAttribute) return;
      const matKey = consolidationKey(mat);
      // En un grupo consolidado, `color` (y la rugosidad/metalicidad) salen del material de cada pieza
      const extra = matKey ? consolidatedAttributeNames(mat) : [];
      const partNames = matKey ? [...names.filter((n) => !extra.includes(n)), ...extra].sort() : names;
      const signature = partNames.map((n) => n + (extra.includes(n) ? '' : geo.attributes[n].itemSize)).join(',');
      const e = obj.matrixWorld.elements;
      const cell = Math.floor(e[12] / CELL) + ':' + Math.floor(e[14] / CELL);
      const key = [cell, matKey ?? mat.uuid, obj.castShadow, obj.receiveShadow, obj.renderOrder, obj.frustumCulled, signature].join('|');
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          material: matKey ? getConsolidatedMaterial(mat, matKey, consolidatedMats) : mat,
          consolidated: Boolean(matKey),
          names: partNames,
          meshes: [],
          castShadow: obj.castShadow,
          receiveShadow: obj.receiveShadow,
          renderOrder: obj.renderOrder,
          frustumCulled: obj.frustumCulled
        };
        buckets.set(key, bucket);
      }
      bucket.meshes.push(obj);
    };
    visit(root, true);

    const toMatrix = new THREE.Matrix4();
    for (const bucket of buckets.values()) {
      if (bucket.meshes.length < 2) continue;

      // Pasar cada pieza a triángulos sueltos en coordenadas del grupo raíz
      const parts = [];
      let vertexCount = 0;
      for (const mesh of bucket.meshes) {
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        toMatrix.multiplyMatrices(rootInverse, mesh.matrixWorld);
        g.applyMatrix4(toMatrix);
        if (bucket.consolidated) bakeMaterialAttributes(g, mesh.material);
        // Una escala en espejo invierte el sentido de los triángulos: restaurarlo
        if (toMatrix.determinant() < 0) {
          for (const n of bucket.names) {
            const attr = g.attributes[n];
            const size = attr.itemSize;
            const arr = attr.array;
            for (let v = 0; v < attr.count; v += 3) {
              for (let c = 0; c < size; c++) {
                const a = (v + 1) * size + c;
                const b = (v + 2) * size + c;
                const tmp = arr[a];
                arr[a] = arr[b];
                arr[b] = tmp;
              }
            }
          }
        }
        parts.push(g);
        vertexCount += g.attributes.position.count;
      }

      const merged = new THREE.BufferGeometry();
      for (const n of bucket.names) {
        const first = parts[0].attributes[n];
        const out = new first.array.constructor(vertexCount * first.itemSize);
        let offset = 0;
        for (const g of parts) {
          out.set(g.attributes[n].array, offset);
          offset += g.attributes[n].array.length;
        }
        merged.setAttribute(n, new THREE.BufferAttribute(out, first.itemSize, first.normalized));
      }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      for (const g of parts) g.dispose();

      const mergedMesh = new THREE.Mesh(merged, bucket.material);
      mergedMesh.castShadow = bucket.castShadow;
      mergedMesh.receiveShadow = bucket.receiveShadow;
      mergedMesh.renderOrder = bucket.renderOrder;
      mergedMesh.frustumCulled = bucket.frustumCulled;
      mergedMesh.matrixAutoUpdate = false;
      mergedMesh.updateMatrix();

      for (const mesh of bucket.meshes) {
        mesh.removeFromParent();
        if (
          !this.sharedGeometries.has(mesh.geometry) &&
          !isSharedArmasV1Geometry(mesh.geometry) &&
          !isSharedAircraftGeometry(mesh.geometry)
        ) {
          mesh.geometry.dispose();
        }
      }
      root.add(mergedMesh);
    }

    // Quitar los grupos que quedaron vacíos (menos objetos que recorrer cada fotograma)
    const prune = (obj) => {
      for (let i = obj.children.length - 1; i >= 0; i--) {
        const child = obj.children[i];
        prune(child);
        if (child.children.length === 0 && !child.isMesh && !child.isLight && !keepRoots.has(child) &&
          child.type === 'Group') {
          child.removeFromParent();
        }
      }
    };
    prune(root);

    // Las piezas estáticas restantes no necesitan recalcular su matriz cada fotograma
    const freeze = (obj) => {
      if (keepRoots.has(obj)) return;
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
      for (let i = 0; i < obj.children.length; i++) freeze(obj.children[i]);
    };
    for (let i = 0; i < root.children.length; i++) freeze(root.children[i]);
    root.updateMatrixWorld(true);
  },

  syncDoors(doorsList = []) {
    for (const s of doorsList) {
      this.applyDoorState({
        doorId: s.id,
        isOpen: s.isOpen,
        hp: s.hp,
        destroyed: s.destroyed
      }, false);
    }
  },

  applyDoorState(payload, spawnDebris = true) {
    if (!payload) return;
    const entry = this.doorVisuals.get(payload.doorId);
    if (!entry) return;
    const d = entry.data;
    d.isOpen = Boolean(payload.isOpen);
    d.hp = payload.hp ?? d.hp;
    const justDestroyed = Boolean(payload.destroyed) && !d.destroyed;
    d.destroyed = Boolean(payload.destroyed);
    if (d.collider) d.collider.enabled = !d.isOpen && !d.destroyed;

    if (d.destroyed) {
      this.doorBatcher?.setVisible(entry.batchIndex, false);
      if (justDestroyed && spawnDebris) {
        this.spawnDoorBreakFX(d.x, d.y + 1.1, d.z);
      }
    } else {
      this.doorBatcher?.setVisible(entry.batchIndex, true);
      entry.targetAngle = d.isOpen ? d.swingSign * 1.48 : 0;
    }
  },

  syncBrokenWindows(brokenIds = []) {
    const set = new Set(brokenIds);
    for (const [id, entry] of this.windowVisuals.entries()) {
      const isBrk = set.has(id);
      entry.data.broken = isBrk;
      if (entry.data.collider) entry.data.collider.enabled = !isBrk;
      if (entry.glassMesh) entry.glassMesh.visible = !isBrk;
      else this.windowBatcher?.setVisible(id, !isBrk);
    }
  },

  applyWindowBroken(payload, spawnFX = true) {
    if (!payload) return;
    const entry = this.windowVisuals.get(payload.windowId);
    if (!entry) return;
    entry.data.broken = true;
    if (entry.data.collider) entry.data.collider.enabled = false;
    if (entry.glassMesh) entry.glassMesh.visible = false;
    else this.windowBatcher?.setVisible(payload.windowId, false);
    if (spawnFX) {
      this.spawnWindowShatterFX(
        payload.x ?? entry.data.x,
        payload.y ?? (entry.data.y + entry.data.height * 0.5),
        payload.z ?? entry.data.z
      );
    }
  }
};
