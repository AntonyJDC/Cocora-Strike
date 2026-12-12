// client/js/world/loot.js
// Botín en el suelo (armas, munición, botiquines, vendas) y detección contextual [E] de botín y puertas.

import { createShieldModel } from '../player/shieldProp.js';
import * as THREE from 'three';
import { createExternalMedkitLootMesh } from '/Modelos%203D/cocoraModels.js';
import { LOOT_TYPES, WEAPONS } from '/shared/mapData.js';
import { weaponHeldInGroup } from '/shared/weaponGroups.js';
import { SIGHTS, sightIdFromLootType } from '/shared/sights.js';
import { createDetailedWeaponMesh } from '../player/weapons.js';
import { createCocoraModel, ERA_WEAPON_MODEL, markSharedCocoraResource } from './cocoraAssets.js';
import { createWeaponVariantMesh, createMountedOptic } from '../player/weaponVariants.js';
import { measureWeapon } from '../player/weaponAnchors.js';
import { withTempBoundsTrees } from './raycastAccel.js';
import { setIronSightsFolded } from '../player/ironSights.js';
import { opticSeat, seatBase, createOpticMount } from '../player/opticMount.js';
import { createSuppressorModel, measureBoreFront } from '../player/suppressorModel.js';
import { DEFAULT_WEAPON_SKINS, getWeaponVariant, WEAPON_VARIANTS } from '/shared/weaponVariants.js';
import { _yAxis } from './common.js';
import { runSliced } from '../core/slicedWork.js';
import { keyHint } from '../core/settings.js';
import { VEHICLE_TYPES } from '/shared/vehicles.js';
import { REGALOS } from '/shared/regalos.data.js';
import { GiftBatcher } from './giftBatch.js';
import { giftTemplate } from './eventModels.js';
import { createDroneModel } from './drones.js';

// Un objeto de botín de ~0.4 m mide unos 4 px a 90 m con FOV 72 a 1080p: más lejos no se distingue
export const LOOT_VISIBLE_DISTANCE = 90; // metros

/** Fase del brillo pulsante por tipo de botín (todos los objetos del mismo tipo comparten material). */
function lootPhase(type) {
  let h = 0;
  for (let i = 0; i < type.length; i++) h = (h * 31 + type.charCodeAt(i)) % 6283;
  return h / 1000;
}

/** Modelos de regalo, en el mismo orden que el servidor (item.model es el índice). */
const GIFT_KEYS = Object.keys(REGALOS);
/** Modelo cerrado de un regalo (item.model es el índice, como en el servidor). */
const giftKeyOf = (item) => GIFT_KEYS[item.model % Math.max(1, GIFT_KEYS.length)] || GIFT_KEYS[0];
/** Salto de los objetos al abrir un regalo: duración (s) y altura máxima (m). */
const GIFT_HOP_TIME = 0.6;
const GIFT_HOP_HEIGHT = 1.3;

/** Brillo suave en el suelo bajo cada objeto: diámetro (m). Resalta el objeto sin taparlo (va por debajo). */
const LOOT_GLOW_SIZE = 1.7;
let _glowTex = null;
function lootGlowTexture() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,0.95)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  _glowTex.colorSpace = THREE.SRGBColorSpace;
  markSharedCocoraResource(_glowTex);
  return _glowTex;
}

/** Tipo de botín no-arma -> modelo GLB de client/assets/models/loot. */
const LOOT_MODEL = { medkit: 'medkit', bandage: 'bandage', ammo: 'ammo_box', crate: 'military_crate', drone_atlas: 'dron_atlas', drone_halcon: 'dron_halcon' };
/** Drones en el suelo: a escala de juguete para que se vean como objeto (el Halcón mide 20 m de envergadura). */
const LOOT_MODEL_SCALE = { drone_atlas: 0.75, drone_halcon: 0.09 };

// Haz de luz vertical sobre las armas pesadas y los explosivos, para encontrarlos de lejos (recursos compartidos)
const SPECIAL_LOOT = new Set(['lmg_m60', 'hmg_m2', 'rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco', 'throwable', 'crate', 'drone_atlas', 'drone_halcon']);
const BEAM_HEIGHT = 9;
let _beamGeo = null;
const _beamMats = new Map();
function createLootBeam(color) {
  if (!_beamGeo) {
    _beamGeo = new THREE.CylinderGeometry(0.05, 0.16, BEAM_HEIGHT, 8, 1, true);
    _beamGeo.translate(0, BEAM_HEIGHT / 2, 0);
    markSharedCocoraResource(_beamGeo);
  }
  let mat = _beamMats.get(color);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    markSharedCocoraResource(mat);
    _beamMats.set(color, mat);
  }
  const beam = new THREE.Mesh(_beamGeo, mat);
  beam.renderOrder = 2;
  beam.raycast = () => {}; // no interfiere con la detección de objetos
  return beam;
}

/** Botín que sí proyecta sombra (grande): la caja militar, los drones y los regalos. El resto mide 10-90 cm y su sombra
 * casi no se ve, pero cada uno era una llamada más en el pase de sombras. */
const LOOT_CASTS_SHADOW = new Set(['crate', 'drone_atlas', 'drone_halcon', 'gift']);
/** Margen (m) para volver a ocultar el botín que se acaba de mostrar (no parpadea en el borde de la distancia). */
export const LOOT_VISIBLE_HYSTERESIS = 5;

/**
 * El botín no se mueve: sus matrices se calculan una vez (y al saltar desde un regalo, _updateLootHops) en vez de en
 * cada fotograma (scene.updateMatrixWorld recorría las de cientos de objetos, también las del botín lejano oculto).
 * @param {THREE.Object3D} root
 */
export function freezeLootMatrices(root) {
  root.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.updateMatrix();
  });
  root.updateMatrixWorld(true);
}

/** Ranura de arma que representa un botín (las armas blancas se equipan en la ranura de puños). */
const lootSlot = (type) => (type === 'melee' ? 'fists' : type);

/** Escala en el suelo para que se distinga de lejos (los explosivos miden 12-36 cm). */
function lootWeaponScale(type) {
  if (type === 'throwable') return 2.0;
  if (type === 'pistol' || type === 'revolver') return 1.45;
  return 1.1;
}

/** Nombre del objeto concreto: el de su variante (p. ej. «Granada de humo M18») o el del tipo de botín. */
export function lootItemLabel(item) {
  if (item.type === 'crate') return item.ownerName ? `caja de ${item.ownerName}` : item.airdrop ? 'paquete de suministros' : 'caja militar';
  if (item.type === 'gift') return 'regalo';
  const variant = item.variant ? getWeaponVariant(lootSlot(item.type), item.variant) : null;
  const base = variant ? variant.label : (LOOT_TYPES[item.type] || LOOT_TYPES.ammo).label;
  // Arma con accesorios montados: "Carabina M4 + Mira 3x + silenciador"
  const onWeapon = Object.hasOwn(WEAPON_VARIANTS, lootSlot(item.type));
  if (!onWeapon) return base;
  const sight = item.sight && SIGHTS[item.sight] ? ` + ${SIGHTS[item.sight].short}` : '';
  return base + sight + (item.suppressor ? ' + silenciador' : '');
}

// Puntos de montaje de mira y boca del cañón por modelo de arma (se miden una vez)
const _lootAnchors = new Map();
const _lootBore = new Map();
const _lootScale = new THREE.Vector3();

/**
 * Accesorios que trae montados un arma del suelo (item.sight / item.suppressor), a tamaño real sobre el modelo aún
 * sin escalar (luego crecen con él). La retícula no se dibuja en el suelo (su vidrio depende del ojo de quien apunta).
 */
export function mountLootAttachments(model, slot, modelKey, item) {
  model.updateWorldMatrix(true, true);
  const k = 1 / (model.getWorldScale(_lootScale).x || 1);
  const spec = item.sight ? SIGHTS[item.sight] : null;
  // El francotirador trae su óptica de fábrica: la nocturna solo se nombra
  if (spec && slot !== 'sniper') {
    // Con árboles de cajas temporales (raycastAccel.js): con rayos contra cada triángulo, las armas con mira del suelo
    // congelaban 3-5 s el principio de la partida en la Iris Xe (medido, tarea 14b)
    if (!_lootAnchors.has(modelKey)) _lootAnchors.set(modelKey, withTempBoundsTrees(model, () => measureWeapon(model, slot)));
    const a = _lootAnchors.get(modelKey);
    const obj = a ? createMountedOptic(spec) : null;
    if (obj) {
      obj.traverse((o) => {
        if (o.userData?.isReticle) o.visible = false;
      });
      obj.scale.setScalar(k);
      // Asiento como en mano (opticMount.js, tarea 7): la M249 sobre el riel de su asa y el AK-47 y la escopeta con su
      // montura, sin hundirse ni flotar sobre el lomo real del arma; el resto, en el riel medido como siempre
      // (los asientos van por variante de nuestro modelo: sin variante, la de la ranura; nunca los de los packs)
      const seatKey = String(modelKey).startsWith('glb:') ? modelKey : DEFAULT_WEAPON_SKINS[slot] || '';
      const seat = opticSeat(seatKey, obj.userData.rear || 0);
      obj.position.set(a.sightX, a.sightTop + (seat.lift + (obj.userData.below || 0)) * k, a.mountZ + seat.along * k);
      model.add(obj);
      const mount = seat.mount ? createOpticMount(seat.mount) : null;
      if (mount) {
        // Geometría y material compartidos por todas las monturas: que no se liberen con el arma del suelo
        markSharedCocoraResource(mount.geometry);
        markSharedCocoraResource(mount.material);
        mount.scale.setScalar(k);
        mount.position.set(a.sightX, a.sightTop + seatBase(seatKey) * k, a.mountZ);
        model.add(mount);
      }
      setIronSightsFolded(model, true);
    }
  }
  if (item.suppressor) {
    if (!_lootBore.has(modelKey)) _lootBore.set(modelKey, measureBoreFront(model));
    const front = _lootBore.get(modelKey);
    if (front) {
      const sup = createSuppressorModel(slot);
      sup.scale.multiplyScalar(k);
      sup.position.set(front.x, front.y, front.z - 0.01 * k);
      model.add(sup);
    }
  }
}

/** Las miras y el silenciador sueltos se ven a este múltiplo de su tamaño real (una mira de 6 cm no se encuentra). */
const LOOT_ATTACHMENT_SCALE = 2.2;

/**
 * Mira o silenciador suelto en el suelo: la misma pieza que se monta en el arma (GLB CC0 si cargó, si no la de código),
 * agrandada para que se vea. La mira sin retícula (su vidrio depende del ojo de quien apunta). null = respaldo procedural.
 * @param {string} type tipo de botín (sight_<id> | suppressor)
 */
export function createLootAttachmentModel(type) {
  const sightId = sightIdFromLootType(type);
  /** @type {THREE.Object3D | null} */
  let obj = null;
  if (sightId && SIGHTS[sightId]) {
    obj = createMountedOptic(SIGHTS[sightId]);
    obj?.traverse((o) => {
      if (o.userData?.isReticle) o.visible = false;
    });
  } else if (type === 'suppressor') {
    obj = createSuppressorModel('assault_rifle');
  }
  if (!obj) return null;
  const holder = new THREE.Group();
  obj.scale.multiplyScalar(LOOT_ATTACHMENT_SCALE);
  holder.add(obj);
  return holder;
}

// Representación procedural anterior (respaldo si un GLB no cargó)
function addProceduralLootShape(type, realShape, highlightMeshes, accentColor, firearmIds) {
  if (firearmIds.has(type)) {
    const wScale = type === 'pistol' || type === 'revolver' ? 1.38 : 1.15;
    const gunModel = createDetailedWeaponMesh(type, wScale);
    gunModel.rotation.z = Math.PI / 2 - 0.12;
    gunModel.rotation.x = 0.04;
    realShape.add(gunModel);

    realShape.traverse((child) => {
      if (child.isMesh && child.material && child.material.isMeshStandardMaterial) {
        const cloned = child.material.clone();
        cloned.emissive = accentColor;
        cloned.emissiveIntensity = 0.24;
        child.material = cloned;
        highlightMeshes.push(cloned);
      }
    });
  } else if (sightIdFromLootType(type)) {
    // Mira (accesorio): tubo con lente y soporte, del color de la mira; los holográficos/punto rojo son más cortos
    const sight = SIGHTS[sightIdFromLootType(type)];
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.45, metalness: 0.7, emissive: accentColor, emissiveIntensity: 0.25 });
    const lensMat = new THREE.MeshStandardMaterial({ color: sight.color, emissive: sight.color, emissiveIntensity: 0.6, roughness: 0.2 });
    const len = sight.scope ? 0.34 : 0.14;
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, len, 12), bodyMat);
    tube.rotation.z = Math.PI / 2;
    tube.position.y = 0.09;
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.012, 12), lensMat);
    lens.rotation.z = Math.PI / 2;
    lens.position.set(len / 2 + 0.002, 0.09, 0);
    const mount = new THREE.Mesh(new THREE.BoxGeometry(len * 0.6, 0.04, 0.07), bodyMat);
    mount.position.y = 0.03;
    realShape.add(tube, lens, mount);
    highlightMeshes.push(bodyMat, lensMat);
  } else if (type === 'suppressor') {
    // Silenciador: tubo de acero oscuro tumbado, con anillo de rosca y un brillo gris
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#1f2328', roughness: 0.5, metalness: 0.75, emissive: accentColor, emissiveIntensity: 0.22 });
    const ringMat = new THREE.MeshStandardMaterial({ color: '#4b5563', roughness: 0.35, metalness: 0.85, emissive: accentColor, emissiveIntensity: 0.3 });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.38, 16), bodyMat);
    tube.rotation.z = Math.PI / 2;
    tube.position.y = 0.05;
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.05, 16), ringMat);
    ring.rotation.z = Math.PI / 2;
    ring.position.set(-0.17, 0.05, 0);
    realShape.add(tube, ring);
    highlightMeshes.push(bodyMat, ringMat);
  } else if (type === 'shield') {
    // Escudo antidisturbios tumbado boca arriba (el mismo que se lleva en el brazo)
    const sh = createShieldModel();
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(0, 0.05, 0.4);
    realShape.add(sh);
    sh.traverse((o) => {
      if (o.isMesh && !o.material.transparent) {
        o.material.emissive = new THREE.Color(accentColor);
        o.material.emissiveIntensity = 0.12;
        highlightMeshes.push(o.material);
      }
    });
  } else if (type === 'armor') {
    // Chaleco antibalas tumbado: placa frontal gris acero, hombreras, bolsillos y una franja que brilla
    const vestMat = new THREE.MeshStandardMaterial({ color: '#4b5563', roughness: 0.75, metalness: 0.15, emissive: accentColor, emissiveIntensity: 0.18 });
    const plateMat = new THREE.MeshStandardMaterial({ color: '#9ca3af', roughness: 0.4, metalness: 0.6, emissive: accentColor, emissiveIntensity: 0.3 });
    const strapMat = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.85 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.09, 0.5), vestMat);
    body.position.y = 0.05;
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, 0.32), plateMat);
    plate.position.set(0, 0.105, 0.02);
    realShape.add(body, plate);
    for (const sx of [-0.14, 0.14]) {
      const shoulder = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.14), strapMat);
      shoulder.position.set(sx, 0.08, -0.27);
      realShape.add(shoulder);
    }
    for (const px of [-0.13, 0, 0.13]) {
      const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.05, 0.09), strapMat);
      pouch.position.set(px, 0.12, 0.21);
      realShape.add(pouch);
    }
    highlightMeshes.push(vestMat, plateMat);
  } else if (type === 'medkit') {
    const extMed = createExternalMedkitLootMesh();
    realShape.add(extMed.group);
    for (let i = 0; i < extMed.highlightMats.length; i++) {
      highlightMeshes.push(extMed.highlightMats[i]);
    }
  } else if (type === 'bandage') {
    const gauzeMat = new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.7 });
    const bandMat = new THREE.MeshStandardMaterial({
      color: '#2dd4bf',
      emissive: '#0d9488',
      emissiveIntensity: 0.42,
      roughness: 0.4
    });
    const r1 = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.22, 12), gauzeMat);
    r1.position.set(-0.09, 0.11, 0);
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.114, 0.114, 0.06, 12), bandMat);
    stripe.position.set(-0.09, 0.11, 0);
    const r2 = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.10, 0.20, 12), gauzeMat);
    r2.rotation.z = Math.PI / 2;
    r2.position.set(0.12, 0.10, 0.04);
    realShape.add(r1, stripe, r2);
    highlightMeshes.push(bandMat);
  } else {
    const pouchMat = new THREE.MeshStandardMaterial({
      color: '#4d7c0f',
      emissive: '#3f6212',
      emissiveIntensity: 0.28,
      roughness: 0.55
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: '#facc15',
      emissive: '#ca8a04',
      emissiveIntensity: 0.34,
      roughness: 0.25,
      metalness: 0.85
    });
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, 0.26), pouchMat);
    for (let b = 0; b < 4; b++) {
      const bullet = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.16, 8), brassMat);
      bullet.rotation.z = Math.PI / 2;
      bullet.position.set(0, 0.11, -0.075 + b * 0.05);
      realShape.add(bullet);
    }
    realShape.add(pack);
    highlightMeshes.push(brassMat, pouchMat);
  }
}

export const lootMethods = {
  // Geometría y materiales COMPARTIDOS por todos los objetos del mismo tipo: antes cada objeto clonaba sus
  // materiales (sin agrupar estados ni programas) y cada halo tenía su propia geometría.
  _lootShared() {
    if (!this._lootSharedState) {
      const ringGeo = new THREE.RingGeometry(0.28, 0.46, 18);
      this.sharedGeometries.add(ringGeo);
      const glowGeo = new THREE.PlaneGeometry(LOOT_GLOW_SIZE, LOOT_GLOW_SIZE);
      glowGeo.rotateX(-Math.PI / 2);
      this.sharedGeometries.add(glowGeo);
      this._lootSharedState = { ringGeo, glowGeo, rings: new Map(), glows: new Map(), lit: new Map(), hops: new Map() };
    }
    return this._lootSharedState;
  },

  _lootRingMaterial(type, color) {
    const st = this._lootShared();
    let entry = st.rings.get(type);
    if (!entry) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      this.sharedMaterials.add(mat);
      entry = { mat, phase: lootPhase(type) };
      st.rings.set(type, entry);
    }
    return entry.mat;
  },

  /** Brillo suave del suelo (aditivo, sin escribir profundidad) compartido por tipo de botín. */
  _lootGlowMaterial(type, color) {
    const st = this._lootShared();
    let entry = st.glows.get(type);
    if (!entry) {
      const mat = new THREE.MeshBasicMaterial({
        map: lootGlowTexture(),
        color,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false
      });
      this.sharedMaterials.add(mat);
      entry = { mat, phase: lootPhase(type) };
      st.glows.set(type, entry);
    }
    return entry.mat;
  },

  _lootLitMaterial(modelKey, type, src, accentColor) {
    const st = this._lootShared();
    const key = `${modelKey}|${type}|${src.uuid}`;
    let entry = st.lit.get(key);
    if (!entry) {
      const mat = src.clone();
      mat.emissive = accentColor.clone();
      mat.emissiveIntensity = 0.12;
      this.sharedMaterials.add(mat);
      entry = { mat, phase: lootPhase(type) };
      st.lit.set(key, entry);
    }
    return entry.mat;
  },

  /** Brillo pulsante de los materiales compartidos del botín: una vez por fotograma, no por objeto. */
  updateSharedLootPulse(timeSec) {
    const st = this._lootSharedState;
    if (!st) return;
    for (const e of st.lit.values()) e.mat.emissiveIntensity = 0.20 + Math.sin(timeSec * 3.6 + e.phase) * 0.10;
    for (const e of st.rings.values()) e.mat.opacity = 0.28 + Math.sin(timeSec * 3.6 + e.phase) * 0.16;
    for (const e of st.glows.values()) e.mat.opacity = 0.42 + Math.sin(timeSec * 2.4 + e.phase) * 0.14;
    this._updateLootHops();
  },

  /**
   * Qué botín se dibuja: el que está a menos de la distancia visible (menos con el alivio, core/perfRelief.js), con
   * LOOT_VISIBLE_HYSTERESIS m de margen para lo que ya se ve. Se reevalúa cada 0.25 s, al moverse 2 m o al cambiar el
   * botín, no en cada fotograma. Ocultarlo (visible) no recompila nada y el calentado de la GPU lo sigue encontrando.
   * @param {number} dt
   * @param {{ x: number, z: number } | null} viewerPos
   */
  updateLootVisibility(dt, viewerPos) {
    const maxD = this.lootVisibleDistance ?? LOOT_VISIBLE_DISTANCE;
    // Regalos instanciados (giftBatch.js): versión completa o lejana por distancia, con su propio ritmo
    this.giftBatcher?.update(dt, viewerPos, maxD);
    if (!viewerPos) return;
    const st = (this._lootCull ??= { t: 0, x: Infinity, z: Infinity, n: -1, d: -1 });
    st.t -= dt;
    const moved = Math.abs(viewerPos.x - st.x) + Math.abs(viewerPos.z - st.z) > 2;
    if (st.t > 0 && !moved && st.n === this.lootMeshes.size && st.d === maxD) return;
    st.t = 0.25;
    st.x = viewerPos.x;
    st.z = viewerPos.z;
    st.n = this.lootMeshes.size;
    st.d = maxD;
    const inD2 = maxD * maxD;
    const outD2 = (maxD + LOOT_VISIBLE_HYSTERESIS) ** 2;
    for (const obj of this.lootMeshes.values()) {
      const dx = obj.position.x - viewerPos.x;
      const dz = obj.position.z - viewerPos.z;
      obj.visible = dx * dx + dz * dz < (obj.visible ? outD2 : inD2);
    }
  },

  syncLoot(items) {
    this._clearLoot();
    this.addLootItems(items);
  },

  /** Quita todo el botín (y deja a medias una sincronización por tramos en curso). */
  _clearLoot() {
    this._lootSyncToken = (this._lootSyncToken || 0) + 1;
    this._lootPending = null;
    this.giftBatcher?.clear();
    for (const obj of this.lootMeshes.values()) {
      this.lootGroup.remove(obj);
      this.disposeObjectTree(obj);
    }
    this.lootMeshes.clear();
    this.lootItemsData.clear();
  },

  /**
   * Como syncLoot, pero los modelos se crean en tramos de ~16 ms por fotograma (core/slicedWork.js): al empezar la partida
   * crear todo el botín (cientos de modelos, armas con mira montada) en un fotograma congelaba ~0.6 s el clic de práctica en la
   * Iris Xe.
   * Los datos (lootItemsData: recoger, cajas, minimapa) quedan completos ya; solo los modelos llegan en los fotogramas
   * siguientes (main.js no dibuja la escena hasta tenerlos, gpuReady). Lo recogido mientras tanto no se crea
   * (removeLootItem); otra sincronización la deja a medias. Al terminar, el estado es el mismo que con syncLoot.
   * @param {any[]} items
   * @returns {Promise<boolean>} true si se crearon todos (false = la reemplazó otra)
   */
  syncLootSliced(items) {
    this._clearLoot();
    const token = this._lootSyncToken;
    const pending = new Set();
    for (const item of items) {
      this.lootItemsData.set(item.id, item);
      pending.add(item.id);
    }
    this._lootPending = pending;
    const one = [null];
    return runSliced(
      items,
      (item) => {
        pending.delete(item.id);
        one[0] = item;
        this.addLootItems(one);
      },
      { budgetMs: 16, cancelled: () => token !== this._lootSyncToken, skip: (item) => !pending.has(item.id) }
    ).then((ok) => {
      if (ok) this._lootPending = null;
      return ok;
    });
  },

  /**
   * Pone el botín como dice el servidor sin rehacer lo que ya está (volver de un corte de red): quita lo recogido, añade lo
   * nuevo y actualiza el contenido de las cajas y los regalos abiertos.
   */
  resyncLoot(items) {
    const ids = new Set(items.map((i) => i.id));
    for (const id of [...this.lootItemsData.keys()]) if (!ids.has(id)) this.removeLootItem(id);
    const missing = [];
    for (const item of items) {
      const cur = this.lootItemsData.get(item.id);
      if (!cur) {
        missing.push(item);
        continue;
      }
      if (item.contents) cur.contents = item.contents;
      if (item.opened && !cur.opened) this.openGiftVisual(item.id);
    }
    if (missing.length) this.addLootItems(missing);
  },

  addLootItems(items) {
    const slopeNorm = new THREE.Vector3();
    const bbox = new THREE.Box3();
    const firearmIds = new Set([
      'pistol',
      'revolver',
      'shotgun',
      'smg',
      'assault_rifle',
      'rifle',
      'sniper'
    ]);

    for (const item of items) {
      if (this.lootMeshes.has(item.id)) continue;
      this.lootItemsData.set(item.id, item);
      const spec = LOOT_TYPES[item.type] || LOOT_TYPES.ammo;
      const accentColor = new THREE.Color(spec.color);

      const root = new THREE.Group();
      root.position.set(item.x, item.y, item.z);
      if (item.type === 'gift') {
        // Instanciado (giftBatch.js) si su modelo fundido está listo; si no, como antes (mallas propias)
        const key = giftKeyOf(item);
        const batcher = this._giftBatcher();
        if (batcher.canBatch(key) && batcher.canBatch(`${key}_abierto`)) {
          root.userData.giftKey = key;
          root.userData.giftBatched = true;
          batcher.add(item.id, key, item.opened, item.x, item.y, item.z, item.rotY || 0);
        } else {
          this._buildGift(root, item);
        }
        this.lootGroup.add(root);
        freezeLootMatrices(root);
        this.lootMeshes.set(item.id, root);
        continue;
      }

      // Halo brillante suave en el suelo para identificar el objeto claramente (geometría y material compartidos)
      const ringMat = this._lootRingMaterial(item.type, spec.color);
      const glowRing = new THREE.Mesh(this._lootShared().ringGeo, ringMat);
      glowRing.rotation.x = -Math.PI / 2;
      glowRing.position.y = 0.03;

      const slopeHolder = new THREE.Group();
      if (!item.onFlatStructure && this.mapData) {
        const n = this.mapData.getTerrainNormalAt(item.x, item.z);
        slopeNorm.set(n.x, n.y, n.z).normalize();
        slopeHolder.quaternion.setFromUnitVectors(_yAxis, slopeNorm);
      }
      slopeHolder.add(glowRing);
      // Brillo suave alrededor, por debajo del objeto (no lo tapa)
      const glow = new THREE.Mesh(this._lootShared().glowGeo, this._lootGlowMaterial(item.type, spec.color));
      glow.position.y = 0.02;
      glow.renderOrder = 1;
      glow.raycast = () => {};
      slopeHolder.add(glow);
      root.add(slopeHolder);
      if (SPECIAL_LOOT.has(item.type)) {
        // Rojo para las armas pesadas, naranja para los explosivos, verde para las cajas militares
        root.add(createLootBeam(item.type === 'throwable' ? '#fb923c' : item.type === 'crate' ? '#a3e635' : item.type.startsWith('drone_') ? '#38bdf8' : '#ef4444'));
      }

      const realShape = new THREE.Group();
      realShape.rotation.y = ((item.x * 13.7 + item.z * 7.3) % 6.28);
      const highlightMeshes = [];

      // Modelos GLB de época (client/assets/models) con un brillo del color del tipo de botín; si alguno no
      // cargó se usa la representación procedural anterior
      const isWeapon = Object.hasOwn(WEAPON_VARIANTS, lootSlot(item.type));
      let eraModel;
      if (isWeapon) {
        // Arma con el modelo exacto que trae este botín (la variante): la que se verá en la mano al recogerla.
        // Sin variante (botín de animales, p. ej.) se usa la de fábrica, con su telescópica montada
        eraModel = createWeaponVariantMesh(lootSlot(item.type), item.variant);
      } else if (sightIdFromLootType(item.type) || item.type === 'suppressor') {
        // Miras y silenciador sueltos: la misma pieza que se monta en el arma
        eraModel = createLootAttachmentModel(item.type);
      } else if (item.type === 'armor' || item.type === 'shield') {
        eraModel = null; // el chaleco y el escudo usan la forma procedural de abajo
      } else {
        // Drones: el mismo modelo fundido que en el aire (drones.js)
        eraModel = item.type.startsWith('drone_') ? createDroneModel(LOOT_MODEL[item.type]) : createCocoraModel(LOOT_MODEL[item.type] || 'ammo_box');
      }
      if (eraModel) {
        if (isWeapon) {
          if (item.sight || item.suppressor) mountLootAttachments(eraModel, lootSlot(item.type), item.variant || item.type, item);
          // Arma tumbada de lado sobre el suelo
          eraModel.scale.multiplyScalar(lootWeaponScale(item.type));
          eraModel.rotation.z = Math.PI / 2 - 0.12;
          if (eraModel.userData.muzzleFlash) eraModel.userData.muzzleFlash.removeFromParent();
        }
        // Material con brillo compartido por modelo y tipo (pulsa en updateSharedLootPulse, una vez por fotograma)
        const litKey = (isWeapon && (item.variant || DEFAULT_WEAPON_SKINS[lootSlot(item.type)])) || ERA_WEAPON_MODEL[item.type] || LOOT_MODEL[item.type] || 'ammo_box';
        eraModel.traverse((child) => {
          if (!child.isMesh || !child.material?.emissive) return;
          child.material = this._lootLitMaterial(litKey, item.type, child.material, accentColor);
        });
        if (LOOT_MODEL_SCALE[item.type]) eraModel.scale.multiplyScalar(LOOT_MODEL_SCALE[item.type]);
        if (!LOOT_CASTS_SHADOW.has(item.type)) {
          eraModel.traverse((child) => {
            if (child.isMesh) child.castShadow = false;
          });
        }
        realShape.add(eraModel);
      } else {
        addProceduralLootShape(item.type, realShape, highlightMeshes, accentColor, firearmIds);
      }

      realShape.updateMatrixWorld(true);
      bbox.setFromObject(realShape);
      if (Number.isFinite(bbox.min.y)) {
        realShape.position.y -= bbox.min.y - 0.015;
      }

      slopeHolder.add(realShape);
      // Solo el respaldo procedural tiene materiales propios por objeto; el resto pulsa en updateSharedLootPulse
      root.userData.highlightMats = highlightMeshes;
      root.userData.phase = Math.random() * Math.PI * 2;

      this.lootGroup.add(root);
      this.lootMeshes.set(item.id, root);
      // Sale de un regalo que se acaba de abrir: salta desde el regalo hasta su sitio
      const gift = item.fromGift ? this.lootItemsData.get(item.fromGift) : null;
      if (gift) {
        this._lootShared().hops.set(item.id, { root, from: new THREE.Vector3(gift.x, gift.y + 0.6, gift.z), to: root.position.clone(), t0: performance.now() });
        root.position.set(gift.x, gift.y + 0.6, gift.z);
      }
      freezeLootMatrices(root);
    }
  },

  /** Regalo: cerrado (armado) o abierto (las piezas desarmadas en el piso), con un brillo dorado suave. */
  /** Lote de regalos instanciados del botín (con el brillo dorado compartido del botín). */
  _giftBatcher() {
    if (!this.giftBatcher) {
      const glow = { geometry: this._lootShared().glowGeo, material: this._lootGlowMaterial('gift', LOOT_TYPES.gift.color) };
      this.giftBatcher = new GiftBatcher(this.lootGroup, this.giftTemplateOf ?? giftTemplate, glow);
    }
    return this.giftBatcher;
  },

  _buildGift(root, item) {
    const key = giftKeyOf(item);
    root.userData.giftKey = key;
    const holder = new THREE.Group();
    holder.rotation.y = item.rotY || 0;
    const model = key ? createCocoraModel(item.opened ? `${key}_abierto` : key) : null;
    if (model) holder.add(model);
    else {
      // Respaldo si el modelo no cargó: una caja roja con cinta dorada
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.6 }));
      box.position.y = 0.4;
      holder.add(box);
    }
    if (!item.opened) {
      const glow = new THREE.Mesh(this._lootShared().glowGeo, this._lootGlowMaterial('gift', LOOT_TYPES.gift.color));
      glow.scale.setScalar(1.3);
      glow.position.y = 0.02;
      glow.renderOrder = 1;
      glow.raycast = () => {};
      holder.add(glow);
    }
    root.add(holder);
    root.userData.giftHolder = holder;
  },

  /** Un regalo se abrió: pasa al modelo desarmado (sus objetos llegan aparte y saltan desde aquí). */
  openGiftVisual(lootId) {
    const item = this.lootItemsData.get(lootId);
    const root = this.lootMeshes.get(lootId);
    if (!item) return;
    // Con el botín creándose por tramos (syncLootSliced) el modelo puede no estar aún: se creará ya abierto
    item.opened = true;
    if (!root) return;
    if (root.userData.giftBatched) {
      this.giftBatcher.setOpened(lootId, true);
      return;
    }
    const old = root.userData.giftHolder;
    if (old) {
      root.remove(old);
      this.disposeObjectTree(old);
    }
    this._buildGift(root, item);
    freezeLootMatrices(root);
  },

  /** Salto de los objetos que salen de un regalo (parábola de GIFT_HOP_TIME s). */
  _updateLootHops() {
    const hops = this._lootSharedState?.hops;
    if (!hops?.size) return;
    const now = performance.now();
    for (const [id, h] of hops) {
      const t = Math.min(1, (now - h.t0) / (GIFT_HOP_TIME * 1000));
      h.root.position.lerpVectors(h.from, h.to, t);
      h.root.position.y += Math.sin(t * Math.PI) * GIFT_HOP_HEIGHT;
      h.root.updateMatrix(); // matrixAutoUpdate = false (freezeLootMatrices)
      if (t >= 1 || !h.root.parent) hops.delete(id);
    }
  },

  removeLootItem(lootId) {
    this.giftBatcher?.remove(lootId);
    this._lootPending?.delete(lootId); // aún sin modelo (syncLootSliced): ya no se crea
    const obj = this.lootMeshes.get(lootId);
    if (obj) {
      this.lootGroup.remove(obj);
      this.disposeObjectTree(obj);
      this.lootMeshes.delete(lootId);
    }
    this.lootItemsData.delete(lootId);
  },

  // Búsqueda sin allocs del mejor objeto o puerta interactiva cercana ([E] RECOGER... / [E] ABRIR PUERTA)
  // Prioriza puertas cerradas frente al jugador para que el botín interior detrás de una puerta cerrada no secuestre [E].
  findBestInteractable(px, py, pz, eyeY, lookDirX, lookDirY, lookDirZ) {
    const out = this._interactResult;
    out.kind = null;
    out.id = null;
    out.promptText = '';

    let bestLootScore = Infinity;
    let bestLootHoriz = Infinity;
    let bestLootItem = null;

    for (const item of this.lootItemsData.values()) {
      if (item.type === 'gift' && item.opened) continue; // regalo abierto: solo decorado
      const dx = item.x - px;
      const dz = item.z - pz;
      const horiz = Math.hypot(dx, dz);
      if (horiz > 3.45 || Math.abs(item.y - py) > 2.1) continue;

      const vx = item.x - px;
      const vy = (item.y + 0.2) - eyeY;
      const vz = item.z - pz;
      const dist3 = Math.hypot(vx, vy, vz) || 0.001;
      const dot = (vx * lookDirX + vy * lookDirY + vz * lookDirZ) / dist3;
      if (horiz > 1.85 && dot < 0.55) continue;

      const score = horiz - Math.max(0, dot) * 1.65;
      if (score < bestLootScore) {
        bestLootScore = score;
        bestLootHoriz = horiz;
        bestLootItem = item;
      }
    }

    let bestDoorScore = Infinity;
    let bestDoor = null;

    for (const entry of this.doorVisuals.values()) {
      const d = entry.data;
      if (d.destroyed) continue;
      const horiz = Math.hypot(d.x - px, d.z - pz);
      if (horiz > 3.1 || Math.abs(d.y - py) > 2.0) continue;
      const vx = d.x - px;
      const vy = (d.y + 1.1) - eyeY;
      const vz = d.z - pz;
      const dist3 = Math.hypot(vx, vy, vz) || 0.001;
      const dot = (vx * lookDirX + vy * lookDirY + vz * lookDirZ) / dist3;
      if (horiz > 1.7 && dot < 0.45) continue;

      // Bonificación cuando la puerta está cerrada frente a la mirada: permite abrir primero antes de recoger botín interior
      const closedFrontBonus = !d.isOpen && dot >= 0.48 ? 0.65 : 0;
      const score = horiz - Math.max(0, dot) * 1.45 - closedFrontBonus;
      if (score < bestDoorScore) {
        bestDoorScore = score;
        bestDoor = d;
      }
    }

    const interactTag = `[${keyHint('interact').toUpperCase()}]`;

    // Si hay una puerta CERRADA entre el jugador y el botín interior, priorizar abrir la puerta;
    // una vez abierta (isOpen = true), priorizar recoger el botín antes que volver a cerrar la puerta.
    if (
      bestDoor &&
      !bestDoor.isOpen &&
      (!bestLootItem || bestDoorScore <= bestLootScore || Math.hypot(bestDoor.x - px, bestDoor.z - pz) <= bestLootHoriz + 0.45)
    ) {
      out.kind = 'door';
      out.id = bestDoor.id;
      out.promptText = `${interactTag} ABRIR PUERTA`;
      return out;
    }

    if (bestLootItem) {
      out.kind = 'loot';
      out.id = bestLootItem.id;
      // Arma de un grupo que ya se lleva (shared/weaponGroups.js): se cambia, la que se lleva cae al suelo
      const held = this.lootHolder ? weaponHeldInGroup(this.lootHolder, bestLootItem.type) : null;
      const verb = bestLootItem.type === 'crate' || bestLootItem.type === 'gift' ? 'ABRIR' : held ? `CAMBIAR ${(WEAPONS[held]?.name || held).toUpperCase()} POR` : 'RECOGER';
      out.promptText = `${interactTag} ${verb} ${lootItemLabel(bestLootItem).toUpperCase()}`;
      return out;
    }

    if (bestDoor) {
      out.kind = 'door';
      out.id = bestDoor.id;
      out.promptText = bestDoor.isOpen ? `${interactTag} CERRAR PUERTA` : `${interactTag} ABRIR PUERTA`;
      return out;
    }

    // Vehículo al lado (client/js/world/vehicles.js): subir o, si está volcado, enderezarlo manteniendo la tecla
    const veh = this.vehicleView?.nearest(px, pz, 2.3);
    if (veh && Math.abs(veh.root.position.y - py) < 2.5) {
      const flipped = (this.vehicleView.latest(veh.id)?.flags ?? 0) & 2;
      out.kind = flipped ? 'vehicle_flip' : 'vehicle';
      out.id = veh.id;
      out.promptText = flipped
        ? `${interactTag} MANTENER PARA ENDEREZAR`
        : `${interactTag} SUBIR ${(VEHICLE_TYPES[veh.type]?.name || 'VEHÍCULO').toUpperCase()}`;
      return out;
    }

    return null;
  }
};
