// client/js/world/foliage.js
// Vegetación instanciada (palmas de cera, cafetos, rocas, cercas, cantos rodados) por bloques de 160 m con
// límites ampliados por el balanceo del viento. El pasto denso cercano está en ./groundCover.js.

import * as THREE from 'three';
import {
  createExternalWaxPalmPrototypeGeo,
  createExternalCoffeeBushPrototypeGeo,
  createExternalRockPrototypeGeo,
  createRiverCobblePrototypeGeo,
  createExternalFencePrototypeGeo
} from '/Modelos%203D/cocoraModels.js';
import { WORLD_HALF } from '/shared/mapData.js';
import {
  _tmpVecA,
  _tmpScale,
  _tmpEuler,
  _tmpQuatA,
  _tmpMat4,
  _tmpInstColor
} from './common.js';
import { perturbGeometry, mergeOrganicParts, createTexturedWindFoliageMaterial, createTexturedStaticMaterial } from './materials.js';
import { buildUnityNaturePrototypes, relativeTint } from './unityNature.js';
import {
  buildElementosInstancedPrototypes,
  createElementosFallbackPrototypes
} from './elementosAssets.js';
import { createCocoraFurniturePrototypes } from './cocoraInteriors.js';
import { InstanceCuller } from './instanceCulling.js';
import { FOLIAGE_TIERS, FOLIAGE_STREAM_INTERVAL, tileDetailLevel } from './foliageStreaming.js';

// Tamaño de bloque y radio de visión por tipo de prop: ver foliageStreaming.js (portado de PropStreamer.cs)

const FOLIAGE_BOUNDS_PADDING = 3.0; // margen por el balanceo del viento en GPU

// Prototipos unificados para todos los lotes de InstancedMesh (modelos externos integrados + vegetación + mobiliario + nubes)
export function createAllInstancedPrototypes() {
  // 1. Palma de Cera integrada desde "Modelos 3D/" (WaxPalm: tronco anillado + 18 frondas curvas con foliolos + frutos)
  // Palmas sin las caras que no se ven desde el suelo (laterales de foliolos de 1.4 cm, tapas internas del
  // tronco): de 7 760 a 4 352 triángulos con la misma silueta
  const waxPalmGeo = createExternalWaxPalmPrototypeGeo({ leafletSides: false, openTrunk: true });

  // 2. Árbol Frondoso de Bosque de Niebla
  const treeParts = [
    { geo: new THREE.CylinderGeometry(0.26, 0.42, 4.2, 8), x: 0, y: 2.1, z: 0, color: '#583b26' },
    { geo: new THREE.CylinderGeometry(0.14, 0.22, 2.6, 7), x: 0.68, y: 4.4, z: 0.28, rz: -0.52, color: '#60412b' },
    { geo: new THREE.CylinderGeometry(0.14, 0.22, 2.5, 7), x: -0.65, y: 4.2, z: -0.32, rz: 0.48, color: '#60412b' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(2.35, 1), 0.14, 11), x: 0, y: 6.4, z: 0, sy: 0.82, color: '#1b7a43' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(1.85, 1), 0.15, 23), x: 1.55, y: 5.7, z: 0.65, sy: 0.80, color: '#3f7d20' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(1.80, 1), 0.15, 37), x: -1.45, y: 5.5, z: -0.60, sy: 0.80, color: '#2d6a4f' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(1.65, 1), 0.14, 51), x: 0.15, y: 8.1, z: -0.20, sy: 0.85, color: '#2b9348' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(1.45, 1), 0.14, 67), x: -0.45, y: 6.8, z: 1.35, sy: 0.78, color: '#4d7c0f' }
  ];

  // 3. Arbusto Alto de Sigilo
  const stealthBushParts = [
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.88, 1), 0.16, 5), x: 0, y: 0.78, z: 0, sy: 0.92, color: '#1e6b38' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.68, 1), 0.16, 17), x: 0.48, y: 0.62, z: 0.32, color: '#2b8a3e' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.66, 1), 0.16, 29), x: -0.46, y: 0.60, z: -0.28, color: '#3b7a28' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.58, 1), 0.15, 43), x: 0.08, y: 1.22, z: -0.12, color: '#40916c' }
  ];

  // 4. Cafeto detallado integrado desde "Modelos 3D/" (CoffeeBush: ramas + hojas planas + cerezas rojas y verdes)
  // Cafetos: las 100 hojas eran esferas de 48 triángulos (6 868 por planta, el 58 % de la vegetación a la vista).
  // Cerca, hojas de 4x3 segmentos (misma silueta, 2 504); lejos (LOD del bloque), 3x2 y bayas tetraedro (1 090).
  const coffeeBushGeo = createExternalCoffeeBushPrototypeGeo({ leafW: 4, leafH: 3, berry: 'octa', branchSeg: 4, trunkSeg: 6 });
  const coffeeBushLodGeo = createExternalCoffeeBushPrototypeGeo({ leafW: 3, leafH: 2, berry: 'tetra', branchSeg: 3, trunkSeg: 5 });

  // 5. Helecho Gigante
  const fernParts = [];
  for (let i = 0; i < 9; i++) {
    const ang = (i / 9) * Math.PI * 2;
    fernParts.push({
      geo: new THREE.ConeGeometry(0.18, 1.15, 4),
      x: Math.sin(ang) * 0.48,
      y: 0.44 + (i % 2) * 0.06,
      z: Math.cos(ang) * 0.48,
      rx: Math.PI / 2 - 0.42,
      ry: ang,
      sx: 1.1,
      sy: 1.0,
      sz: 0.22,
      color: i % 2 === 0 ? '#2b9348' : '#65a30d'
    });
  }

  // 6. Hierba Alta
  const grassParts = [];
  for (let i = 0; i < 7; i++) {
    const ang = (i / 7) * Math.PI * 2;
    const r = (i % 3) * 0.14;
    grassParts.push({
      geo: new THREE.ConeGeometry(0.055, 0.82, 4),
      x: Math.sin(ang) * r,
      y: 0.40,
      z: Math.cos(ang) * r,
      rx: (i % 2 === 0 ? 1 : -1) * 0.12,
      rz: (i % 3 - 1) * 0.1,
      color: i % 2 === 0 ? '#40916c' : '#52b788'
    });
  }
  grassParts.push({ geo: new THREE.DodecahedronGeometry(0.09, 0), x: 0.06, y: 0.82, z: 0.04, color: '#f43f5e' });
  grassParts.push({ geo: new THREE.DodecahedronGeometry(0.08, 0), x: -0.12, y: 0.74, z: -0.08, color: '#facc15' });

  // 7. Peñascos Rocosos con musgo superior integrados desde "Modelos 3D/" (Rock / rockGeometry)
  const rockGeo = createExternalRockPrototypeGeo();

  // 7B. Anillo de Espuma Blanca alrededor de rocas del cauce del río
  const riverFoamParts = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2;
    riverFoamParts.push({
      geo: new THREE.CylinderGeometry(0.28, 0.32, 0.05, 7),
      x: Math.cos(ang) * 0.62,
      y: 0.02,
      z: Math.sin(ang) * 0.72 + (i % 2 === 0 ? 0.16 : -0.08),
      sx: 1.25,
      sy: 1.0,
      sz: 1.55,
      color: i % 2 === 0 ? '#f8fafc' : '#e0f2fe'
    });
  }

  // 8. Muro Bajo de Piedra / Adobe
  const stoneWallParts = [
    { geo: new THREE.BoxGeometry(3.4, 0.96, 0.48), x: 0, y: 0.44, z: 0, color: '#8d867e' },
    { geo: new THREE.BoxGeometry(3.52, 0.16, 0.56), x: 0, y: 1.00, z: 0, color: '#6b7280' },
    { geo: perturbGeometry(new THREE.DodecahedronGeometry(0.34, 0), 0.15, 12), x: -1.4, y: 1.08, z: 0, sy: 0.45, color: '#78716c' },
    { geo: perturbGeometry(new THREE.DodecahedronGeometry(0.32, 0), 0.15, 29), x: 1.25, y: 1.06, z: 0, sy: 0.45, color: '#78716c' }
  ];

  // 9. Pila de Sacos de Café
  const coffeeSackParts = [
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.46, 1), 0.08, 7), x: -0.34, y: 0.30, z: 0.18, sx: 1.15, sy: 0.68, sz: 0.85, color: '#c89f6c' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.46, 1), 0.08, 19), x: 0.34, y: 0.30, z: 0.16, sx: 1.15, sy: 0.68, sz: 0.85, color: '#b98f5c' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.45, 1), 0.08, 31), x: 0.0, y: 0.30, z: -0.28, sx: 1.20, sy: 0.68, sz: 0.85, color: '#cfa674' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.44, 1), 0.08, 43), x: -0.04, y: 0.74, z: 0.02, sx: 1.12, sy: 0.66, sz: 0.84, color: '#d4ae7e' }
  ];

  // 10. Barriles de Madera con Aros Metálicos
  const barrelParts = [
    { geo: new THREE.CylinderGeometry(0.39, 0.39, 1.08, 10), x: 0, y: 0.54, z: 0, color: '#85532c' },
    { geo: new THREE.CylinderGeometry(0.405, 0.405, 0.07, 10), x: 0, y: 0.24, z: 0, color: '#334155' },
    { geo: new THREE.CylinderGeometry(0.405, 0.405, 0.07, 10), x: 0, y: 0.84, z: 0, color: '#334155' }
  ];

  // 11. Carreta Tradicional Cafetera
  const cartParts = [
    { geo: new THREE.BoxGeometry(2.2, 0.14, 1.35), x: 0, y: 0.62, z: 0, color: '#8f5b34' },
    { geo: new THREE.BoxGeometry(2.2, 0.48, 0.10), x: 0, y: 0.92, z: 0.64, color: '#a46b3f' },
    { geo: new THREE.BoxGeometry(2.2, 0.48, 0.10), x: 0, y: 0.92, z: -0.64, color: '#a46b3f' },
    { geo: new THREE.BoxGeometry(0.10, 0.48, 1.35), x: -1.06, y: 0.92, z: 0, color: '#784b26' },
    { geo: new THREE.CylinderGeometry(0.05, 0.05, 0.95, 6), x: 1.45, y: 0.56, z: 0.38, rz: Math.PI / 2 - 0.18, color: '#5c3a21' },
    { geo: new THREE.CylinderGeometry(0.05, 0.05, 0.95, 6), x: 1.45, y: 0.56, z: -0.38, rz: Math.PI / 2 - 0.18, color: '#5c3a21' },
    { geo: new THREE.CylinderGeometry(0.52, 0.52, 0.12, 12), x: -0.1, y: 0.52, z: 0.74, rx: Math.PI / 2, color: '#47301e' },
    { geo: new THREE.CylinderGeometry(0.52, 0.52, 0.12, 12), x: -0.1, y: 0.52, z: -0.74, rx: Math.PI / 2, color: '#47301e' }
  ];

  // 12. Cerca Rural con Postes de Madera y Pilares de Piedra Apilada integrada desde "Modelos 3D/" (Fence)
  const fenceGeo = createExternalFencePrototypeGeo();

  // 13. Tronco Partido / Caído con veta interior detallada y musgo
  const fallenLogParts = [
    { geo: new THREE.CylinderGeometry(0.28, 0.31, 3.9, 9), x: 0, y: 0.28, z: 0, rz: Math.PI / 2, color: '#5c3a1e' },
    { geo: new THREE.CylinderGeometry(0.24, 0.26, 3.94, 9), x: 0, y: 0.28, z: 0, rz: Math.PI / 2, color: '#deb887' },
    { geo: new THREE.BoxGeometry(1.6, 0.14, 0.34), x: -0.8, y: 0.44, z: 0.05, ry: 0.12, color: '#e7cba2' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.22, 0), 0.15, 5), x: -0.5, y: 0.52, z: 0.08, sx: 1.8, sy: 0.5, color: '#3f7d20' },
    { geo: perturbGeometry(new THREE.IcosahedronGeometry(0.20, 0), 0.15, 17), x: 0.8, y: 0.50, z: -0.06, sx: 1.6, sy: 0.5, color: '#2b8a3e' }
  ];

  // 14. Mobiliario Interior del Valle de Cocora / Salento + Elementos 3D (respaldos métricos con Y=0)
  const cocoraFurniture = createCocoraFurniturePrototypes();
  const elementosFallback = createElementosFallbackPrototypes();

  // 16. Modelos simplificados (LOD) para palmas y árboles lejanos: misma silueta y colores, ~2-5 % de triángulos
  const palmLodParts = [
    { geo: new THREE.CylinderGeometry(0.17, 0.31, 16.2, 6), x: 0, y: 8.1, z: 0, color: '#d2d0bf' },
    { geo: new THREE.CylinderGeometry(0.11, 0.18, 1.0, 5), x: 0, y: 16.65, z: 0, color: '#6a933e' }
  ];
  const addPalmLodFronds = (n, len, droop, phase, color) => {
    for (let i = 0; i < n; i++) {
      const frond = new THREE.BoxGeometry(0.75, 0.1, len);
      frond.translate(0, 0, len / 2);
      frond.rotateX(droop);
      frond.rotateY((i / n) * Math.PI * 2 + phase);
      palmLodParts.push({ geo: frond, x: 0, y: 17.1, z: 0, color });
    }
  };
  addPalmLodFronds(5, 2.6, -0.75, 0, '#489d38');
  addPalmLodFronds(7, 3.4, 0.2, 0.7, '#3a892c');
  addPalmLodFronds(4, 2.4, 1.25, 0.4, '#b08e45');

  const treeLodParts = [
    { geo: new THREE.CylinderGeometry(0.26, 0.42, 4.6, 5), x: 0, y: 2.3, z: 0, color: '#583b26' },
    { geo: new THREE.IcosahedronGeometry(2.9, 0), x: 0, y: 6.3, z: 0, sy: 0.82, color: '#1f7a41' },
    { geo: new THREE.IcosahedronGeometry(1.9, 0), x: 0.4, y: 8.0, z: -0.2, sy: 0.85, color: '#2b9348' }
  ];

  // 15. Nube Volumétrica Unitaria para InstancedMesh global de cielo
  // Bocanada de nube: esfera suave (normales continuas) con la base aplanada, como un cúmulo
  const cloudPuffGeo = new THREE.SphereGeometry(1.0, 14, 9);
  {
    const pos = cloudPuffGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < -0.35) pos.setY(i, -0.35 + (y + 0.35) * 0.3);
    }
    cloudPuffGeo.computeVertexNormals();
  }

  return {
    waxPalms: waxPalmGeo,
    waxPalmsLod: mergeOrganicParts(palmLodParts),
    cloudTrees: mergeOrganicParts(treeParts),
    cloudTreesLod: mergeOrganicParts(treeLodParts),
    stealthBushes: mergeOrganicParts(stealthBushParts),
    coffeeBushes: coffeeBushGeo,
    coffeeBushesLod: coffeeBushLodGeo,
    ferns: mergeOrganicParts(fernParts),
    tallGrass: mergeOrganicParts(grassParts),
    boulders: rockGeo,
    riverCobbles: createRiverCobblePrototypeGeo(),
    riverFoam: mergeOrganicParts(riverFoamParts),
    stoneWalls: mergeOrganicParts(stoneWallParts),
    coffeeSacks: mergeOrganicParts(coffeeSackParts),
    barrels: mergeOrganicParts(barrelParts),
    woodenCarts: mergeOrganicParts(cartParts),
    fences: fenceGeo,
    fallenLogs: mergeOrganicParts(fallenLogParts),
    ...cocoraFurniture,
    ...elementosFallback,
    cloudPuff: cloudPuffGeo
  };
}

export const foliageMethods = {
  /**
   * Prototipos de CocoraStrikeUnity (unityNature.js) creados una sola vez y compartidos entre mapas: no se liberan
   * al reconstruir. Vacío si los modelos no cargaron (quedan los procedurales).
   */
  getUnityFoliage() {
    if (!this._unityFoliage) {
      this._unityFoliage = buildUnityNaturePrototypes(
        this.prototypes,
        (map, wind) => createTexturedWindFoliageMaterial(this.windUniform, wind === 'tall' ? 0.032 : 0.065, map),
        (map) => createTexturedStaticMaterial(map)
      );
      for (const { geo, mat, lod } of Object.values(this._unityFoliage)) {
        this.sharedGeometries.add(geo);
        if (lod) this.sharedGeometries.add(lod);
        this.sharedMaterials.add(mat);
      }
    }
    return this._unityFoliage;
  },

  /**
   * Prototipos GLB de "Elementos 3D/" (bancos, senderos, escalinatas y farolas) cargados desde /assets/models/.
   * Sus geometrías y materiales quedan protegidos en sharedGeometries/sharedMaterials para evitar fugas en dispose().
   */
  getElementosFoliage() {
    if (!this._elementosFoliage) {
      this._elementosFoliage = buildElementosInstancedPrototypes((map, kind) =>
        createTexturedStaticMaterial(map, kind)
      );
      for (const { geo, mat } of Object.values(this._elementosFoliage)) {
        this.sharedGeometries.add(geo);
        this.sharedMaterials.add(mat);
      }
    }
    return this._elementosFoliage;
  },

  // Agrupación 100% en THREE.InstancedMesh para vegetación, rocas, espuma, cercas, coberturas y mobiliario interior
  buildInstancedEnvironment(map) {
    // Bloques registrados para el streaming por distancia (updateFoliageStreaming)
    this.foliageTiles = [];
    this.foliageStreamTimer = 0;

    const fillInstances = (inst, tile, yOffset) => {
      let usedInstColor = false;
      for (let i = 0; i < tile.length; i++) {
        const p = tile[i];
        _tmpVecA.set(p.x, p.y + yOffset, p.z);
        _tmpEuler.set(p.rotX || 0, p.rotY || 0, p.rotZ || 0);
        _tmpQuatA.setFromEuler(_tmpEuler);
        const s = p.scale || 1;
        _tmpScale.set(p.sx ?? s, p.sy ?? s, p.sz ?? s);
        _tmpMat4.compose(_tmpVecA, _tmpQuatA, _tmpScale);
        inst.setMatrixAt(i, _tmpMat4);
        if (p.colorHex) {
          _tmpInstColor.set(p.colorHex);
          if (inst.material.userData.relativeInstanceTint) relativeTint(_tmpInstColor);
          inst.setColorAt(i, _tmpInstColor);
          usedInstColor = true;
        }
      }
      inst.instanceMatrix.needsUpdate = true;
      if (usedInstColor && inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.boundingSphere.radius += FOLIAGE_BOUNDS_PADDING;
      // Recorte por instancia (visibility.js): guarda las matrices originales de este bloque
      inst.userData.culler = new InstanceCuller(inst);
    };

    const addBatch = (list, geo, mat, castShadow = false, receiveShadow = false, yOffset = -0.03, tierName = 'cover', lodGeo = null) => {
      if (!list || list.length === 0) return;
      const tier = FOLIAGE_TIERS[tierName];
      const size = tier.tileSize;

      // Repartir las instancias en bloques del tamaño de su nivel, cada uno con su volumen envolvente,
      // para que la cámara, la sombra solar y el streaming por distancia descarten los bloques que no hacen falta.
      const tiles = new Map();
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const ix = Math.floor((p.x + WORLD_HALF) / size);
        const iz = Math.floor((p.z + WORLD_HALF) / size);
        const key = ix * 1000 + iz;
        let entry = tiles.get(key);
        if (!entry) {
          entry = { ix, iz, items: [] };
          tiles.set(key, entry);
        }
        entry.items.push(p);
      }

      for (const { ix, iz, items: tile } of tiles.values()) {
        const inst = new THREE.InstancedMesh(geo, mat, tile.length);
        inst.castShadow = castShadow;
        inst.receiveShadow = receiveShadow;
        inst.matrixAutoUpdate = false;
        inst.updateMatrix();
        fillInstances(inst, tile, yOffset);
        this.foliageGroup.add(inst);

        let lo = null;
        if (lodGeo) {
          lo = new THREE.InstancedMesh(lodGeo, mat, tile.length);
          lo.castShadow = castShadow;
          lo.receiveShadow = receiveShadow;
          lo.matrixAutoUpdate = false;
          lo.updateMatrix();
          fillInstances(lo, tile, yOffset);
          lo.visible = false;
          this.foliageGroup.add(lo);
        }

        this.foliageTiles.push({
          hi: inst,
          lo,
          tier,
          cx: ix * size + size / 2 - WORLD_HALF,
          cz: iz * size + size / 2 - WORLD_HALF,
          level: 1
        });
      }
    };

    const allCoffeeSacks = [...(map.props.coffeeSacks || [])];
    for (const b of map.buildings || []) {
      if (b.furniture) {
        allCoffeeSacks.push({ x: b.furniture.crateX, y: b.floorY, z: b.furniture.crateZ, scale: 0.78, rotY: 0.4 });
      }
    }

    const allLogs = [...(map.props.fallenLogs || [])];
    for (const lp of map.logPiles || []) {
      const cosR = Math.cos(lp.rotY || 0);
      const sinR = Math.sin(lp.rotY || 0);
      const rows = [[-0.85, -0.28, 0.28, 0.85], [-0.56, 0, 0.56], [-0.28, 0.28]];
      rows.forEach((zList, rowIdx) => {
        for (const zOff of zList) {
          allLogs.push({
            x: lp.x + sinR * zOff,
            y: lp.y + rowIdx * 0.48,
            z: lp.z + cosR * zOff,
            scale: 1.08,
            rotY: lp.rotY || 0
          });
        }
      });
    }

    // Sombras reales activadas en palmas de cera, árboles, rocas, cercas y coberturas
    const P = this.prototypes;
    // Modelos de CocoraStrikeUnity (con textura) donde estén cargados; si no, los procedurales de siempre.
    // Tienen pocos triángulos (palma 1 014 contra 4 352), así que no necesitan modelo LOD.
    const U = this.getUnityFoliage();
    const use = (key, mat, lod = null) => (U[key] ? { geo: U[key].geo, mat: U[key].mat, lod: null } : { geo: P[key], mat, lod });
    const palm = use('waxPalms', this.windMatTall, P.waxPalmsLod);
    const tree = use('cloudTrees', this.windMatTall, P.cloudTreesLod);
    const bush = use('stealthBushes', this.windMatLow);
    const coffee = use('coffeeBushes', this.windMatLow, P.coffeeBushesLod);
    const grass = use('tallGrass', this.windMatLow);
    addBatch(map.props.waxPalms, palm.geo, palm.mat, true, true, -0.03, 'tall', palm.lod);
    addBatch(map.props.cloudTrees, tree.geo, tree.mat, true, true, -0.03, 'tall', tree.lod);
    // Especies que solo existen como modelo de Unity (sin procedural de respaldo): selva, palma, guadua y plátano
    const unityOnly = [
      ['jungleTrees', 'forest', true],
      ['junglePalms', 'forest', true],
      ['guadua', 'forest', true],
      ['plantains', 'shrub', false]
    ];
    for (const [key, tier, cast] of unityOnly) {
      if (U[key]) addBatch(map.props[key], U[key].geo, U[key].mat, cast, true, -0.05, tier, U[key].lod);
    }
    addBatch(map.props.stealthBushes, bush.geo, bush.mat, false, true, -0.03, 'cover');
    addBatch(map.props.coffeeBushes, coffee.geo, coffee.mat, false, true, -0.03, 'shrub', coffee.lod);
    addBatch(map.props.ferns, P.ferns, this.windMatLow, false, true, -0.03, 'shrub');
    addBatch(map.props.tallGrass, grass.geo, grass.mat, false, false, -0.03, 'ground');
    // Rocas angulosas de montaña y cantos rodados de río/laguna con textura de erosión/musgo y hundimiento -0.2m en Y
    // (los cantos rodados son pequeños: sin sombra propia, como el recorte de sombras pequeñas de URP)
    const rock = use('boulders', this.rockInstancedMat);
    addBatch(map.props.boulders, rock.geo, rock.mat, true, true, -0.2, 'cover');
    addBatch(map.props.riverCobbles, P.riverCobbles, this.rockInstancedMat, false, true, -0.2, 'ground');
    addBatch(map.props.riverFoam, P.riverFoam, this.foamInstancedMat, false, false, 0.0, 'ground');

    // Obstáculos tácticos y cercas con postes de piedra (en calidad baja proyectan sombra solo árboles/estructuras grandes)
    const propShadows = !this.qualityPreset?.lowDetail;
    addBatch(map.props.stoneWalls, this.prototypes.stoneWalls, this.sharedInstancedMat, propShadows, true);
    addBatch(allCoffeeSacks, this.prototypes.coffeeSacks, this.sharedInstancedMat, propShadows, true);
    addBatch(map.props.barrels, this.prototypes.barrels, this.sharedInstancedMat, propShadows, true);
    addBatch(map.props.woodenCarts, this.prototypes.woodenCarts, this.sharedInstancedMat, propShadows, true);
    addBatch(map.props.fences, this.prototypes.fences, this.sharedInstancedMat, propShadows, true);
    const log = use('fallenLogs', this.sharedInstancedMat);
    addBatch(allLogs, log.geo, log.mat, propShadows, true);

    // Modelos de "Elementos 3D/" instanciados por bloques (bancos, caminos, escalinatas y farolas con anclas de luz)
    const E = this.getElementosFoliage();
    const useElem = (key, fallbackMat = this.sharedInstancedMat) =>
      E[key] ? { geo: E[key].geo, mat: E[key].mat } : { geo: P[key], mat: fallbackMat };

    const benchRustic = useElem('parkBenchesRustic');
    const benchModern = useElem('parkBenchesModern');
    const trailEq = useElem('equestrianTrails', this.rockInstancedMat);
    const pathMossy = useElem('mossyPaths', this.rockInstancedMat);
    const stepsStone = useElem('stoneSteps', this.rockInstancedMat);
    const lampMtn = useElem('streetlightsMountain');
    const lampTwin = useElem('streetlightsTwin');
    const lampLantern = useElem('streetlightsLantern');

    addBatch(map.props.parkBenchesRustic, benchRustic.geo, benchRustic.mat, propShadows, true, 0.0, 'cover');
    addBatch(map.props.parkBenchesModern, benchModern.geo, benchModern.mat, propShadows, true, 0.0, 'cover');
    addBatch(map.props.equestrianTrails, trailEq.geo, trailEq.mat, false, true, -0.02, 'ground');
    addBatch(map.props.mossyPaths, pathMossy.geo, pathMossy.mat, false, true, -0.015, 'ground');
    addBatch(map.props.stoneSteps, stepsStone.geo, stepsStone.mat, propShadows, true, 0.0, 'shrub');
    addBatch(map.props.streetlightsMountain, lampMtn.geo, lampMtn.mat, propShadows, true, 0.0, 'cover');
    addBatch(map.props.streetlightsTwin, lampTwin.geo, lampTwin.mat, propShadows, true, 0.0, 'cover');
    addBatch(map.props.streetlightsLantern, lampLantern.geo, lampLantern.mat, propShadows, true, 0.0, 'cover');

    // Anclas de iluminación cálida en farolas urbanas (administradas por el pool fijo MAX_ACTIVE_POINT_LIGHTS de lights.js)
    const allStreetlights = [
      ...(map.props.streetlightsTwin || []),
      ...(map.props.streetlightsLantern || []),
      ...(map.props.streetlightsMountain || [])
    ];
    for (const sl of allStreetlights) {
      if (sl.emitLight && this.addLightAnchor) {
        this.addLightAnchor(this.foliageGroup, '#ffd27a', 1.05, 15.0, 1.7, sl.x, sl.y + 4.15, sl.z);
      }
    }

    // Interiores detallados estilo Valle de Cocora / Salento en InstancedMesh (cero sobrecarga por casa)
    if (map.interiorItems) {
      addBatch(map.interiorItems.beds, P.interiorBed, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.tables, P.interiorTable, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.chairs, P.interiorChair, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.cabinets, P.interiorCabinet, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.counters, P.interiorCounter, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.benches, P.interiorBench, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.rugs, P.interiorRug, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.paintings, P.interiorPainting, this.sharedInstancedMat, false, false, 0.0, 'interior');
      addBatch(map.interiorItems.baskets, P.interiorBasket, this.sharedInstancedMat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.lamps, P.interiorLamp, this.sharedInstancedMat, false, false, 0.0, 'interior');
      // Mobiliario temático generado con Meshy CLI (Escuela, Restaurante/Café, Tienda, Casa/Hotel)
      const mDesk = useElem('schoolDesks');
      const mBoard = useElem('schoolChalkboards');
      const mRTable = useElem('restaurantTables');
      const mCafe = useElem('cafeBars');
      const mShelf = useElem('shopShelves');
      const mSofa = useElem('colonialSofas');
      addBatch(map.interiorItems.schoolDesks, mDesk.geo, mDesk.mat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.schoolChalkboards, mBoard.geo, mBoard.mat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.restaurantTables, mRTable.geo, mRTable.mat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.cafeBars, mCafe.geo, mCafe.mat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.shopShelves, mShelf.geo, mShelf.mat, false, true, 0.0, 'interior');
      addBatch(map.interiorItems.colonialSofas, mSofa.geo, mSofa.mat, false, true, 0.0, 'interior');
      for (const lm of map.interiorItems.lamps || []) {
        if (lm.isBright && this.addLightAnchor) {
          this.addLightAnchor(this.foliageGroup, '#ffcf75', 1.12, 12.5, 1.75, lm.x, lm.y - 0.18, lm.z);
        }
      }
    }
  },

  // Enciende/apaga bloques por distancia y alterna el LOD de los árboles (cada FOLIAGE_STREAM_INTERVAL s).
  // force = true aplica el cambio ya (p. ej. al saltar del avión o al reconstruir el mapa).
  updateFoliageStreaming(viewer, dt, force = false) {
    if (!viewer || !this.foliageTiles || this.foliageTiles.length === 0) return;
    this.foliageStreamTimer -= dt;
    if (!force && this.foliageStreamTimer > 0) return;
    this.foliageStreamTimer = FOLIAGE_STREAM_INTERVAL;

    let ground = 0;
    if (this.mapData) {
      ground = this.mapData.getTerrainHeightAt
        ? this.mapData.getTerrainHeightAt(viewer.x, viewer.z)
        : this.mapData.getGroundHeightAt(viewer.x, viewer.z);
    }
    const agl = Number.isFinite(ground) ? viewer.y - ground : 0;

    // Preset de calidad y detalle dinámico (core/detailScaler.js): la vegetación pequeña se dibuja menos lejos
    const qScale = (this.qualityPreset?.foliageScale ?? 1) * (this.detailScale ?? 1);
    const farTrees = this.qualityPreset?.farTreeRadius ?? 310;
    let visibleTiles = 0;
    for (let i = 0; i < this.foliageTiles.length; i++) {
      const t = this.foliageTiles[i];
      const level = tileDetailLevel(t.tier, t.cx, t.cz, viewer.x, viewer.z, agl, qScale, farTrees);
      if (level !== 0) visibleTiles++;
      if (level === t.level) continue;
      t.level = level;
      this.applyFoliageTileVisibility(t);
    }
    this.foliageVisibleTiles = visibleTiles;
  },

  /** Visibilidad final de un bloque: nivel por distancia (streaming/LOD) y oclusión por relieve (visibility.js). */
  applyFoliageTileVisibility(t) {
    this.markInstanceCullingDirty?.();
    const shown = t.occluded !== true;
    if (t.lo) {
      t.hi.visible = shown && t.level === 1;
      t.lo.visible = shown && t.level === 2;
    } else {
      t.hi.visible = shown && t.level !== 0;
    }
  }
};
