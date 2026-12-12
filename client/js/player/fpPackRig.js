// client/js/player/fpPackRig.js
// Rig de primera persona de un pack animado (brazos + arma del pack, CC-BY 4.0; ver client/assets/models/CREDITOS.md):
// GLB de la ranura (client/assets/models/fp/<ranura>.glb, tools/import_fp_pack.mjs; bytes precargados en el lobby y
// guardados, prefetchFpFiles; el rig se construye al tener el arma, viewmodel.ensurePack), materiales de
// primera persona, un AnimationMixer manejado por la máquina de estados pura (fpPackState.js), boca, riel y línea de
// mira medidos en packs.json y la pose de apuntado que centra esa línea de mira.
//
// Espacio del rig (packs.json): metros, +Y arriba, la cámara del animador en el origen mirando a -Z. El viewmodel
// (viewmodel.js) cuelga `root` de su pivote: en cadera el rig queda como lo encuadró el animador (más el ajuste de
// PACK_VIEW) y al apuntar gira y se desplaza para que el ojo quede sobre la línea de mira (alza y punto de mira, o el eje
// de la óptica montada en el riel). Balanceo, retroceso, carrera, etc. siguen siendo los del pivote, que gira alrededor
// de la mano derecha (empuñadura) del rig.
//
// Las piezas que siguen al arma animada (boca con su fogonazo, silenciador, montaje de la óptica) son hijas del hueso
// del arma: se colocan una vez en la pose de reposo (= idle) con Object3D.attach y después el mixer las lleva.
//
// Packs de arma blanca (packs.json "melee", la ranura fists): sin boca, miras ni apuntado. El modelo del arma blanca
// elegida (el machete cafetero; fpMelee.js dice cuál y con qué golpes) se cuelga del hueso del arma del pack con su
// guarda en la guarda medida (setMelee) y cada golpe es un clip del pack (attack).

import { assetUrl } from '../core/assetUrl.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { SIGHTS } from '/shared/sights.js';
import { WEAPONS } from '/shared/config.js';
import { fpMaterialFromSource, applyFirstPersonMaterials, releaseFirstPersonMaterial } from './fpWeaponMaterial.js';
import { createMuzzleFlash, muzzleFlashScale } from './muzzleFlash.js';
import { dampClipKick } from './fpClipKick.js';
import { fetchBytesIdle } from './fpFetch.js';
import { createSuppressorModel } from './suppressorModel.js';
import { disposeOpticModel, opticParts } from './opticModels.js';
import { EYE_RELIEF } from './weaponAnchors.js';
import { ironSightLine } from './fpPackSight.js';
import { createPackState, packEquip, packFire, packReload, packReloadEnd, packStep, packAttack, packAim } from './fpPackState.js';
import { nextAttack, attackTiming, meleeAttachMatrix } from './fpMelee.js';
import { OPTIC_SEATS, opticSeat, createOpticMount, foldedIndex } from './opticMount.js';
import { armsOutfitMaterial, outfitMaskOf, preloadArmsOutfitMasks } from './fpArmsOutfit.js';
import { sharpenTexture } from '../core/textureSharpness.js';

const BASE = assetUrl('/assets/models/fp/');

/**
 * Encuadre y ajustes de juego por ranura (lo que no sale del importador):
 *  - fov: campo de visión vertical (°) de la cámara del viewmodel con este rig. El del animador (packs.json) da las
 *    proporciones de brazos y arma que él vio; ver la decisión en el informe de la tarea 2.
 *  - hip / hipRot: desplazamiento (m, espacio de la cámara) y giro [cabeceo, guiñada, alabeo] del rig en cadera
 *    respecto al encuadre del animador (al apuntar se deshacen).
 *  - grip: hueso de la mano derecha; el pivote del balanceo y del retroceso es su posición en reposo.
 *  - adsLift: cuánto sube el ojo sobre el alza medida al apuntar con el hierro (m): el AKM se midió en el fondo de la
 *    ranura y con la línea ranura→cima el poste quedaba tapado; 3 mm lo dejan asomar con la cima en el centro.
 *  - adsRelief: distancia del ojo al alza con el hierro (m) si no es la de EYE_RELIEF de la ranura: la pistola y el
 *    revólver del pack a 50 cm dejaban ver el corte de las mangas (los brazos acaban detrás de la cámara del pack); la
 *    escopeta se apunta por el agujero de su aro (ghost ring, medido "aperture"), cerca del ojo como un aro de verdad.
 *  - opticRelief: distancia mínima del ojo a una óptica montada (m): la pistola y el revólver apuntan a medio brazo
 *    también con punto rojo o réflex (de 1x, sin distancia de ojo fija), como las armas de siempre.
 *  - adsNear: plano cercano al apuntar (m) si no es el de siempre (relief - 3.5 cm, tope 20 cm): ese plano cortaba
 *    los guantes y las mangas (pistola, revólver), la garganta de la culata (escopeta) y el cajón (subfusil) y se veía
 *    su interior (materiales a una cara); con 5 cm se ven enteros por debajo de la línea de mira.
 *  - recoil: escala del retroceso por código (el M4 ya trae el golpe del arma en su clip `fire`).
 *  - kick: fracción del golpe del clip `fire` en brazos y arma que se conserva (fpClipKick.js; las piezas del arma
 *    hacen su recorrido entero): la pistola y el revólver de DJMaesen acercaban el arma a la cámara / la hacían saltar
 *    ~9 cm, muy fuerte con nuestra cámara (informe de la tarea 14a).
 *  - mount: dónde apoya la óptica si el arma no tiene riel (AKM): sobre la tapa del cajón, medido en el GLB con la
 *    malla AK en reposo (alza = 0; `along` hacia la boca, `height` hacia arriba, m). La tapa queda ~1 cm por debajo del
 *    fondo de la ranura del alza entre 5 y 26 cm detrás de ella; la base va 1.2 cm por encima, sobre el riel de la
 *    montura lateral (opticMount.js), que es lo que se ve. Dónde apoya cada mira (adelanto de las largas, altura de la
 *    base, montura y alza plegada) lo dice opticMount.OPTIC_SEATS.
 *  - bolt: disparo por código (packs sin clip `fire`): recorrido del cerrojo (m) y duración del ciclo (s).
 *  - sprint: postura a carrera plena [x, y, z, cabeceo, guiñada, alabeo] (m, rad) alrededor de la mano derecha. La
 *    del juego (arma cruzada, 0.45 rad de guiñada) ponía el alza del M4 en el centro de la pantalla: su mano está a 2 cm
 *    del plano de la cámara y el alza a 15 cm, así que cualquier traslado o alabeo hacia la izquierda la cruza; el M4
 *    baja y se ladea a la derecha solo girando.
 *  - reload: postura durante la recarga [x, y, z, cabeceo, guiñada, alabeo] (m, rad; con la mezcla de la recarga,
 *    viewmodel.reloadBlend). El AKM la trae de su clip con las manos bajo el borde de la pantalla a media recarga (el
 *    arma sola unos instantes, con FOV 39.4): se aleja, sube y cabecea para que manos y cargador se vean siempre.
 *  - arms: materiales de los brazos (sin mapa de entorno: ver el constructor).
 *  - cycleFire: el clip `fire` trae el bombeo o el cerrojo (escopeta, francotirador): se acelera para acabar antes del
 *    siguiente tiro (cadencia de WEAPONS), fpPackState.packFire.
 *  - Packs de DJMaesen (pistola, revólver, escopeta, subfusil, francotirador): sin cámara en el pack, el encuadre en
 *    cadera es el de `camera.position` en tools/fp_packs.json (elegido con capturas) y el FOV de aquí.
 *  - looks: retoque por material del pack en mano (`tone` multiplica el color, `env` el reflejo del entorno). El AKM
 *    trae metal 1 en casi todo el cuerpo (del FBX) y con el entorno del arma en mano se veía cromado: se oscurece a
 *    pavonado.
 *  - Armas blancas (fists): sin apuntado, retoque, montaje ni cerrojo; `hip`/`hipRot` encuadran el arma blanca larga
 *    (el machete mide 0.62 m, el cuchillo del pack 0.34 m) y la carrera la lleva abajo a la derecha.
 */
export const PACK_VIEW = Object.freeze({
  assault_rifle: Object.freeze({
    fov: 58.7,
    hip: [0, 0, 0],
    hipRot: [0, 0, 0],
    grip: 'RightHand_05',
    sprint: Object.freeze([0, 0, 0, -0.2, -0.05, -0.16]),
    arms: Object.freeze(['Hand_D', 'Glove_D']),
    recoil: 0.45,
    mount: null,
    bolt: null
  }),
  rifle: Object.freeze({
    fov: 39.4,
    hip: [0, 0, 0],
    hipRot: [0, 0, 0],
    grip: 'R_Hand',
    sprint: Object.freeze([-0.02, -0.02, 0.02, -0.04, 0.3, 0.38]),
    reload: Object.freeze([-0.05, 0.06, -0.1, 0.15, 0.05, 0.05]),
    arms: Object.freeze(['Arms']),
    recoil: 1,
    adsLift: 0.003,
    looks: Object.freeze({ AK_mat: Object.freeze({ tone: 0.5, env: 0.6 }) }),
    mount: Object.freeze({ along: -0.15, height: 0.002 }),
    bolt: Object.freeze({ travel: 0.085, dur: 0.09 })
  }),
  // Pistola (Beretta de DJMaesen): óptica sobre la corredera, justo delante del alza
  pistol: Object.freeze({
    fov: 55,
    hip: [0.01, 0.025, 0.01],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_028',
    sprint: Object.freeze([0, 0, 0, -0.1, 0.12, -0.1]),
    arms: Object.freeze(['arms']),
    adsRelief: 0.3,
    adsNear: 0.05,
    opticRelief: 0.3,
    recoil: 0.25,
    kick: 0.5,
    mount: Object.freeze({ along: 0.035, height: -0.003 }),
    bolt: null
  }),
  // Revólver: óptica sobre la banda del cañón, 12 cm delante del alza
  revolver: Object.freeze({
    fov: 55,
    hip: [0.01, 0.015, 0.015],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_026',
    sprint: Object.freeze([0, 0, 0, -0.1, 0.12, -0.1]),
    arms: Object.freeze(['arms']),
    adsRelief: 0.3,
    adsNear: 0.05,
    opticRelief: 0.3,
    recoil: 0.3,
    kick: 0.5,
    mount: Object.freeze({ along: 0.12, height: -0.005 }),
    bolt: null
  }),
  // Escopeta: el clip de disparo trae el bombeo; óptica sobre el cajón, 24 cm por delante del aro (donde iba antes de medir
  // el alza en el aro: mismo sitio)
  shotgun: Object.freeze({
    fov: 55,
    hip: [0.02, 0, 0],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_025',
    sprint: Object.freeze([0, 0, 0, -0.08, 0.18, 0.22]),
    arms: Object.freeze(['arms']),
    adsRelief: 0.11,
    adsNear: 0.05,
    recoil: 0.5,
    cycleFire: true,
    mount: Object.freeze({ along: 0.242, height: -0.0017 }),
    bolt: null
  }),
  // Subfusil: riel medido sobre el cajón
  smg: Object.freeze({
    fov: 55,
    hip: [0.015, 0.01, 0],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_026',
    sprint: Object.freeze([0, 0, 0, -0.08, 0.18, 0.22]),
    arms: Object.freeze(['arms']),
    adsRelief: 0.18,
    adsNear: 0.05,
    recoil: 0.7,
    mount: null,
    bolt: null
  }),
  // Francotirador: el clip de disparo trae el cerrojo. Su mira de fábrica es la del pack: sin montaje (la nocturna solo
  // cambia la imagen) y al apuntar manda la máscara de la mira del juego (weapons.getScopeInfo, el viewmodel se oculta);
  // la pose de apuntado centra el eje del tubo de la mira del pack para el instante antes de la máscara
  sniper: Object.freeze({
    fov: 55,
    hip: [0.02, 0, 0],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_027',
    sprint: Object.freeze([0, 0, 0, -0.08, 0.18, 0.22]),
    arms: Object.freeze(['arms']),
    recoil: 0.5,
    cycleFire: true,
    mount: null,
    bolt: null
  }),
  // Arma blanca (brazos y golpes del cuchillo de DJMaesen con el machete cafetero en la mano, fpMelee.js)
  fists: Object.freeze({
    fov: 55,
    hip: [0.1, -0.07, 0],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_027',
    sprint: Object.freeze([0, 0, 0, -0.1, 0.15, 0.15]),
    arms: Object.freeze(['arms']),
    recoil: 0,
    mount: null,
    bolt: null
  }),
  // Cuchillo de combate (el otro pack de cuchillo de DJMaesen: bayoneta de 55 cm, antebrazos remangados)
  fists_combate: Object.freeze({
    fov: 55,
    hip: [0.06, -0.06, 0],
    hipRot: [0, 0, 0],
    grip: 'R_wrist_025',
    sprint: Object.freeze([0, 0, 0, -0.1, 0.15, 0.15]),
    arms: Object.freeze(['arms']),
    recoil: 0,
    mount: null,
    bolt: null
  })
});

/** ¿La ranura tiene pack de primera persona? */
export const hasFpPack = (slot) => Object.prototype.hasOwnProperty.call(PACK_VIEW, slot);

// Descargas con tiempo límite de inactividad (fpFetch.js): una red atascada cuenta como fallo (se ve el viewmodel de
// siempre y se reintenta después, fpPackState.fpViewFor) en vez de dejar la mano vacía sin fin; una lenta que avanza, no.

let _meta = null;
let _loader = null;
/** packs.json (una vez; también lo usan los brazos sin arma, fpArms.js). */
export function loadMeta() {
  _meta ??= fetchBytesIdle(`${BASE}packs.json`)
    .then((buf) => JSON.parse(new TextDecoder().decode(buf)))
    .catch((err) => {
      _meta = null; // el siguiente intento lo vuelve a pedir
      throw err;
    });
  return _meta;
}

/**
 * Bytes de cada GLB de primera persona (archivo -> promesa): se piden una sola vez (la precarga del lobby o el primer
 * uso, lo que llegue antes) y se guardan; un rig liberado (arma soltada, partida nueva) se vuelve a construir de aquí sin
 * volver a descargarlo. Todos juntos ~9 MB (packs.json: bytes).
 * @type {Map<string, Promise<ArrayBuffer>>}
 */
const _bytes = new Map();

/**
 * Bytes de un GLB de primera persona (de la caché o descargándolo una vez, con tiempo límite de inactividad).
 * @param {string} file archivo de client/assets/models/fp/
 * @returns {Promise<ArrayBuffer>}
 */
export function loadFpBytes(file) {
  let p = _bytes.get(file);
  if (!p) {
    p = fetchBytesIdle(`${BASE}${file}`);
    _bytes.set(file, p);
    p.catch(() => {
      if (_bytes.get(file) === p) _bytes.delete(file); // el siguiente intento lo vuelve a pedir
    });
  }
  return p;
}

/**
 * Interpreta los bytes de un GLB de primera persona (escena y clips nuevos en cada llamada; las imágenes se decodifican
 * fuera del hilo principal, ImageBitmapLoader de GLTFLoader).
 * @param {ArrayBuffer} data
 */
export function parseFpGltf(data) {
  _loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return _loader.parseAsync(data, BASE);
}

/**
 * GLB de primera persona ya interpretado (los bytes, de la caché).
 * @param {string} file
 */
export async function loadFpGltf(file) {
  return parseFpGltf(await loadFpBytes(file));
}

/**
 * Entrada de packs.json del pack `key` (lanza si no tiene).
 * @param {string} key
 */
export async function fpPackMeta(key) {
  const meta = (await loadMeta()).slots?.[key];
  if (!meta || !hasFpPack(key)) throw new Error(`sin pack de primera persona para ${key}`);
  return meta;
}

/**
 * Precarga en segundo plano los bytes de todos los GLB de primera persona de packs.json (brazos y packs; `first`
 * delante), uno tras otro: no compite con lo que pida la partida y no toca la GPU. Un archivo que falla no corta los
 * demás (su pack lo volverá a pedir al usarse).
 * @param {string[]} [first] claves de packs.json que van primero
 * @returns {Promise<number>} bytes precargados
 */
export async function prefetchFpFiles(first = []) {
  preloadArmsOutfitMasks(); // máscaras de la ropa de los brazos (fpArmsOutfit.js)
  const meta = await loadMeta();
  const files = new Set();
  for (const key of first) if (meta.slots?.[key]) files.add(meta.slots[key].file);
  if (meta.arms?.file) files.add(meta.arms.file);
  for (const key in meta.slots) files.add(meta.slots[key].file);
  let total = 0;
  for (const file of files) {
    try {
      total += (await loadFpBytes(file)).byteLength;
    } catch (err) {
      console.warn('[fpPackRig] no se pudo precargar', file, err?.message || err);
    }
  }
  return total;
}


/**
 * Material de los brazos del pack: PBR con sus mapas y las luces de la escena del arma, sin mapa de entorno; con la
 * ropa del personaje elegido (fpArmsOutfit.js, tarea 15).
 * @param {THREE.MeshStandardMaterial} src
 * @param {string} [pack] clave del pack (ranura, o 'arms' para arms.glb): sin ella, los brazos del pack tal cual
 */
export function armMaterial(src, pack) {
  const m = new THREE.MeshStandardMaterial({
    color: src.color.clone(),
    map: src.map || null,
    normalMap: src.normalMap || null,
    roughnessMap: src.roughnessMap || null,
    metalnessMap: src.metalnessMap || null,
    metalness: src.metalness ?? 0,
    roughness: src.roughness ?? 1
  });
  if (src.normalScale) m.normalScale.copy(src.normalScale);
  if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
  // Filtrado anisótropo (tarea 9): el antebrazo y el dorso de la mano se ven de canto
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) sharpenTexture(t);
  m.name = `fp_arms_${src.name || 'pack'}`;
  return pack ? armsOutfitMaterial(m, pack, src.name) : m;
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const IDENTITY_Q = new THREE.Quaternion();
const vec = (a) => new THREE.Vector3(a[0], a[1], a[2]);

export class FpPackRig {
  /**
   * @param {string} key clave del pack en packs.json y PACK_VIEW (la ranura en las armas de fuego)
   * @param {any} meta entrada de packs.json
   * @param {{ scene: THREE.Group, animations: THREE.AnimationClip[] }} gltf
   */
  constructor(key, meta, gltf) {
    this.key = key;
    /** Ranura del juego que sostiene: la del pack, o fists en un pack de arma blanca (varios pueden servirla). */
    this.slot = meta.melee ? 'fists' : key;
    this.meta = meta;
    this.view = PACK_VIEW[key];
    this.fov = this.view.fov || meta.camera?.fovDeg || 60;
    /** @type {Record<string, number>} duraciones de los clips de juego */
    this.clips = { ...meta.clips };
    this.root = new THREE.Group();
    this.root.name = `fp_pack_${key}`;
    this.root.visible = false;
    this.scene = gltf.scene;
    this.root.add(this.scene);

    // Materiales: el arma con el de primera persona (PBR con el entorno del arma en mano); los brazos PBR sin entorno (en
    // tela y piel el reflejo no se nota y era la mitad del coste de píxeles del rig). Todo a una cara: el M4 venía a
    // doble cara y eso duplicaba el coste de dibujo sin cambiar la imagen. Sin recorte por frustum: las mallas con piel
    // tienen la caja de la pose de reposo y el sacar empieza fuera de cuadro
    const arms = new Set(this.view.arms || []);
    const mats = new Map();
    /** Mallas propias del GLB (las que dispose() libera; fogonazo, mira y silenciador comparten recursos). */
    this.ownMeshes = [];
    this.scene.traverse((o) => {
      if (!o.isMesh) return;
      this.ownMeshes.push(o);
      o.frustumCulled = false;
      o.castShadow = false;
      o.receiveShadow = false;
      const src = o.material;
      if (!src || Array.isArray(src) || !src.isMeshStandardMaterial) return;
      let m = mats.get(src);
      if (!m) {
        m = arms.has(src.name) ? armMaterial(src, key) : fpMaterialFromSource(src);
        m.side = THREE.FrontSide;
        const look = this.view.looks?.[src.name];
        if (look?.tone !== undefined) m.color.multiplyScalar(look.tone);
        if (look?.env !== undefined) m.envMapIntensity *= look.env;
        mats.set(src, m);
      }
      o.material = m;
    });
    this.materials = [...mats.values()];

    this.mixer = new THREE.AnimationMixer(this.scene);
    /** @type {Map<string, THREE.AnimationAction>} */
    this.actions = new Map();
    /** @type {Map<string, THREE.AnimationAction>} segunda acción del mismo clip (reinicio con fundido) */
    this.altActions = new Map();
    // Golpe del disparo más suave (PACK_VIEW.kick): con la escena aún en su pose de reposo
    if (this.view.kick !== undefined) {
      const fire = gltf.animations.find((c) => c.name === 'fire');
      if (fire) dampClipKick(fire, this.scene, this.scene.getObjectByName(meta.weapon?.node), this.view.kick);
    }
    for (const clip of gltf.animations) if (this.clips[clip.name] > 0) this.actions.set(clip.name, this.mixer.clipAction(clip));
    this.state = createPackState();
    this._serial = -1;
    this._cur = null;
    this._prev = null;
    this._fadeT = 0;
    this._fadeDur = 0;
    this._wasReloading = false;

    // ---- Medidas en reposo (= idle) en el espacio del rig ----
    this.scene.updateMatrixWorld(true);
    const weapon = this.scene.getObjectByName(meta.weapon.node);
    this.weaponNode = weapon;
    /** Arma blanca (packs.json melee): golpes y modelo en la mano en lugar de boca, miras y apuntado. */
    this.melee = meta.melee || null;
    this.meleeEntry = null;
    this.meleeModel = null;
    this._meleeRelease = null;
    this.meleeIndex = -1;
    if (this.melee) {
      this.initMelee();
      return;
    }
    const rear = vec(meta.sight.rear);
    const front = vec(meta.sight.front);
    /** Hacia la boca y hacia arriba del arma (ortonormales). */
    this.fwd = front.clone().sub(rear).normalize();
    this.up = vec(meta.weapon.up || [0, 1, 0]);
    this.up.addScaledVector(this.fwd, -this.up.dot(this.fwd)).normalize();
    this.rear = rear;

    // Pivote del balanceo y del retroceso: la mano derecha en reposo
    const gripBone = this.scene.getObjectByName(this.view.grip);
    this.grip = gripBone ? gripBone.getWorldPosition(new THREE.Vector3()) : rear.clone().add(_v.set(0, -0.08, 0.1));
    this.hipPos = this.grip.clone().add(vec(this.view.hip));
    this.hipRot = this.view.hipRot;

    // Boca (fogonazo y silenciador): +Z hacia fuera del cañón
    this.muzzle = this.anchorAt(vec(meta.muzzle), 'fp_pack_muzzle');
    this.flash = createMuzzleFlash(muzzleFlashScale(this.slot));
    this.muzzle.add(this.flash);
    // Montaje de ópticas: riel medido o, sin riel, el de PACK_VIEW sobre el cajón
    let mountPoint = null;
    if (meta.rail) mountPoint = vec(meta.rail.from).lerp(vec(meta.rail.to), 0.5);
    else if (this.view.mount) mountPoint = rear.clone().addScaledVector(this.fwd, this.view.mount.along).addScaledVector(this.up, this.view.mount.height);
    this.mountPoint = mountPoint;
    // La mira cuelga del nodo del asiento (opticMount.js: la corredera de la pistola) o del hueso del arma
    const seat = OPTIC_SEATS[key];
    const seatNode = seat?.node ? this.scene.getObjectByName(seat.node) : null;
    this.mountAnchor = mountPoint ? this.anchorAt(mountPoint, 'fp_pack_mount', seatNode) : null;
    /** Montura de la mira (armas sin riel, opticMount.js) y alza plegada con óptica (foldIron). */
    this.opticMount = null;
    this.ironFold = null;
    // Malla del alza que se pliega y su matriz al espacio del rig EN REPOSO (ahora, antes de ningún clip): la copia
    // plegada se hace al montar la primera óptica, que puede llegar con el arma a media recarga o disparando
    const fold = seat?.foldIron;
    const foldMesh = fold ? this.scene.getObjectByName(fold.mesh) : null;
    this._foldRest = foldMesh?.geometry?.index && !foldMesh.geometry.groups.length ? { mesh: foldMesh, toRig: foldMesh.matrixWorld.clone() } : null;
    // Punto de la mira (alza o extremo trasero de la óptica) que sigue al arma: el plano cercano al apuntar retrocede lo
    // que este punto se acerca al ojo (adsView.adsNearPlane, viewmodel.render). Cuelga del mismo nodo que la mira (la
    // corredera de la pistola, donde también va su alza)
    this.sightRef = new THREE.Object3D();
    this.sightRef.name = 'fp_pack_sight_ref';
    this.anchorAt(rear, 'fp_pack_sight', seatNode).add(this.sightRef);
    this.adsRelief = 0;

    /** Mira montada (como sightMount de viewmodel.js) y silenciador. */
    this.sightMount = null;
    this.suppressor = null;

    // Apuntado: giro y posición del rig que dejan el ojo sobre la línea de mira
    this.adsQuat = new THREE.Quaternion();
    this.adsPos = new THREE.Vector3();
    this.adsPosAlt = null;
    this.adsNear = 0.01;
    this.computeAds();

    // Disparo por código (sin clip `fire`): el cerrojo atrás y adelante
    this.boltT = 0;
    this.bolt = null;
    const boltName = meta.parts?.bolt;
    if (!(this.clips.fire > 0) && this.view.bolt && boltName) {
      const b = this.scene.getObjectByName(boltName);
      if (b?.parent) {
        // Recorrido en el espacio del padre del cerrojo: 1 m del rig hacia atrás (culata) pasado a ese espacio
        b.getWorldPosition(_v);
        _v2.copy(_v).addScaledVector(this.fwd, -this.view.bolt.travel);
        b.parent.worldToLocal(_v);
        b.parent.worldToLocal(_v2);
        this.bolt = { node: b, rest: b.position.clone(), delta: _v2.sub(_v).clone(), dur: this.view.bolt.dur };
      }
    }
  }

  /**
   * Arma blanca: sin boca, fogonazo, montaje, apuntado ni cerrojo. El pivote es la mano derecha en reposo, como en las
   * armas de fuego; la escala de mundo del hueso del arma (el modelo del arma blanca está en metros) se anota aquí.
   */
  initMelee() {
    const gripBone = this.scene.getObjectByName(this.view.grip);
    this.grip = gripBone ? gripBone.getWorldPosition(new THREE.Vector3()) : vec(this.melee.blade.rig.grip);
    this.hipPos = this.grip.clone().add(vec(this.view.hip));
    this.hipRot = this.view.hipRot;
    this.bladeScale = this.weaponNode ? this.weaponNode.getWorldScale(_v).x : 1;
    /** Mallas del arma del propio pack (el cuchillo del autor): se ocultan cuando se cuelga otro modelo (setMelee). */
    this.packWeapon = [];
    this.weaponNode?.traverse((o) => {
      if (o.isMesh) this.packWeapon.push(o);
    });
    this.muzzle = null;
    this.flash = null;
    this.mountPoint = null;
    this.mountAnchor = null;
    this.opticMount = null;
    this.ironFold = null;
    this.sightRef = null;
    this.adsRelief = 0;
    this.sightMount = null;
    this.suppressor = null;
    this.adsQuat = new THREE.Quaternion();
    this.adsPos = this.grip.clone();
    this.adsPosAlt = null;
    this.adsNear = 0.01;
    this.boltT = 0;
    this.bolt = null;
    // Giro de la muñeca del arma blanca (setMelee): la mano derecha y el nodo del que cuelga el arma giran juntos
    // alrededor del filo, en la articulación de la muñeca (los dos nodos coinciden en el pack: mismo origen y giro)
    this.meleeTilt = 0;
    this._tiltHolder = this.weaponNode?.parent && this.weaponNode.parent !== this.scene ? this.weaponNode.parent : null;
    this._tiltWrist = gripBone && gripBone !== this._tiltHolder ? gripBone : null;
    this._tiltEdge = vec(this.melee.blade.local.edge);
    this._tiltQ = new THREE.Quaternion();
    this._tiltBaseH = new THREE.Quaternion();
    this._tiltBaseW = new THREE.Quaternion();
    this._tilted = false;
    if (this._tiltHolder && this._tiltWrist) {
      const qa = this._tiltHolder.getWorldQuaternion(new THREE.Quaternion());
      const qb = this._tiltWrist.getWorldQuaternion(new THREE.Quaternion());
      const far = this._tiltHolder.getWorldPosition(_v).distanceTo(this._tiltWrist.getWorldPosition(_v2)) > 0.005;
      if (qa.angleTo(qb) > 0.02 || far) this._tiltHolder = null; // otro pack: la muñeca no es el nodo del arma
    }
  }

  /**
   * Arma blanca en la mano: su entrada de fpMelee.js (golpes) y su modelo (con materiales de primera persona), colgado del
   * hueso del arma del pack con la guarda, la punta y el filo de la hoja medida (fpMelee.meleeAttachMatrix); sin modelo,
   * el arma del propio pack. El anterior se quita y se entrega a `release`. Solo cambia al cambiar de arma blanca.
   * @param {import('./fpMelee.js').MeleeEntry} entry
   * @param {THREE.Object3D | null} model
   * @param {(obj: THREE.Object3D) => void} [release]
   */
  setMelee(entry, model, release) {
    if (!this.melee || !this.weaponNode) return;
    this.clearMeleeModel();
    this.meleeEntry = entry;
    this.meleeIndex = -1;
    this.meleeTilt = this._tiltHolder ? entry.tilt || 0 : 0;
    // Sin modelo propio, el arma del pack (su cuchillo)
    for (let i = 0; i < this.packWeapon.length; i++) this.packWeapon[i].visible = !model;
    if (!model) return;
    _m.fromArray(meleeAttachMatrix(entry.model, this.melee.blade.local, this.bladeScale));
    _m.decompose(model.position, model.quaternion, model.scale);
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
    });
    this.weaponNode.add(model);
    this.meleeModel = model;
    this._meleeRelease = release || null;
  }

  /** Quita el modelo del arma blanca de la mano (y lo entrega a quien lo creó para liberarlo). */
  clearMeleeModel() {
    const m = this.meleeModel;
    if (!m) return;
    m.removeFromParent();
    this._meleeRelease?.(m);
    this.meleeModel = null;
    this._meleeRelease = null;
  }

  /**
   * Un golpe del arma blanca: el siguiente de su lista (fpMelee.nextAttack, alternados) a la velocidad que deja el
   * impacto medido en el golpe del juego y con la vuelta a la guardia dentro de la cadencia (fpMelee.attackTiming). Devuelve false si no hay golpe (sin entrada o sin clip).
   * @param {number} [rnd] 0..1
   */
  attack(rnd = Math.random()) {
    const list = this.meleeEntry?.attacks;
    if (!list?.length) return false;
    const i = nextAttack(list.length, this.meleeIndex, rnd);
    const clip = list[i];
    // El tajo a su velocidad y la vuelta a la guardia lo justo para acabar antes del siguiente golpe (cadencia del juego)
    const t = attackTiming(this.melee.impacts?.[clip], this.clips[clip] || 0, (WEAPONS.fists?.fireRateMs || 420) / 1000);
    if (!packAttack(this.state, this.clips, clip, t.speed, t.from, t.speed2)) return false;
    this.meleeIndex = i;
    return true;
  }

  /**
   * Objeto hijo del hueso del arma en `p` (espacio del rig, reposo) con +Z hacia la boca y +Y hacia arriba del arma, a
   * escala 1 en el rig: sigue al arma animada sin cálculo por fotograma.
   */
  anchorAt(p, name, parent = null) {
    const a = new THREE.Object3D();
    a.name = name;
    _v.crossVectors(this.up, this.fwd); // +X = arriba × adelante (la izquierda del tirador, como en las armas del juego)
    _m.makeBasis(_v, this.up, this.fwd);
    a.quaternion.setFromRotationMatrix(_m);
    a.position.copy(p);
    this.scene.add(a);
    a.updateMatrixWorld(true);
    (parent || this.weaponNode || this.scene).attach(a);
    return a;
  }

  /**
   * Pose de apuntado: giro que lleva la línea de mira a -Z con el arma derecha (sin ladeo) y traslación que deja el ojo
   * en el origen. Iron: ojo a EYE_RELIEF detrás del alza. Óptica: sobre su eje, a su distancia de ojo detrás de ella.
   */
  computeAds() {
    const m = this.sightMount;
    const ob = m?.obj;
    const relief = ob ? Math.max(ob.userData.relief, this.view.opticRelief ?? 0) : this.view.adsRelief ?? EYE_RELIEF[this.slot] ?? 0.17;
    const eye = new THREE.Vector3();
    const look = new THREE.Vector3().copy(this.fwd);
    let piggy = 0;
    if (ob) {
      // Centro óptico en el rig (reposo): el montaje más el asiento (opticMount.js: base sobre el riel o la montura y
      // adelanto de las largas) más lo que la mira queda por encima de su base. De las medidas y no de la matriz de la
      // mira: se puede montar con un clip a medias (el arma animada)
      const seat = m.seat;
      eye.copy(this.mountPoint).addScaledVector(this.up, seat.lift + (ob.userData.below || 0));
      eye.addScaledVector(this.fwd, seat.along - ((ob.userData.rear || 0) + relief));
      piggy = ob.userData.piggyY || 0;
    } else {
      // Hierro: el ojo un poco por encima del fondo de la ranura, mirando a la cima del poste (fpPackSight.js)
      const line = ironSightLine(this.meta.sight.rear, this.meta.sight.front, this.up.toArray(), this.view.adsLift || 0, relief);
      eye.fromArray(line.eye);
      look.fromArray(line.dir);
    }
    // Base del arma -> cámara: atrás = -mirada, arriba = up sin ladeo (ortogonal a la mirada), derecha = arriba × atrás
    const back = _v2.copy(look).negate();
    const up = _v3.copy(this.up).addScaledVector(back, -this.up.dot(back)).normalize();
    _v.crossVectors(up, back);
    _m.makeBasis(_v, up, back);
    this.adsQuat.setFromRotationMatrix(_m).invert();
    // Pivote del viewmodel en apuntado: Q·grip + t, con t = -Q·ojo
    this.adsPos.copy(this.grip).sub(eye).applyQuaternion(this.adsQuat);
    if (piggy) {
      this.adsPosAlt ??= new THREE.Vector3();
      this.adsPosAlt.copy(this.grip).sub(eye).addScaledVector(this.up, -piggy).applyQuaternion(this.adsQuat);
    } else {
      this.adsPosAlt = null;
    }
    // Plano cercano al apuntar: un poco antes de la mira (lo que queda entre el ojo y ella no tapa la vista)
    this.adsNear = this.view.adsNear ?? Math.max(0.01, Math.min(0.2, relief - 0.035));
    // Punto de la mira a `relief` delante del ojo, en el espacio de su ancla (alza: +X izquierda, +Y arriba, +Z boca)
    this.adsRelief = relief;
    _v.copy(eye).addScaledVector(look, relief).sub(this.rear);
    _v2.crossVectors(this.up, this.fwd);
    this.sightRef.position.set(_v.dot(_v2), _v.dot(this.up), _v.dot(this.fwd));
  }

  /**
   * Monta (o quita) la óptica en el riel del arma del pack. Solo cambia al cambiar de mira.
   * @param {string} sightId
   * @param {(spec: any) => THREE.Object3D | null} makeOptic modelo de la mira (viewmodel.js) con materiales de primera persona
   */
  setSight(sightId, makeOptic) {
    const cur = this.sightMount;
    if ((cur?.id ?? 'iron') === sightId) return false;
    if (cur) {
      cur.obj.removeFromParent();
      disposeOpticModel(cur.obj);
      this.sightMount = null;
    }
    const spec = SIGHTS[sightId];
    if (sightId !== 'iron' && spec && this.mountAnchor) {
      const obj = makeOptic(spec);
      if (obj) {
        obj.userData.relief = spec.eyeReliefM || 0.14;
        // Asiento (opticMount.js): sobre el riel o la montura, las largas adelantadas para no meterse en la cara
        const seat = opticSeat(this.key, obj.userData.rear || 0);
        obj.position.set(0, seat.lift + (obj.userData.below || 0), seat.along);
        this.mountAnchor.add(obj);
        this.sightMount = { id: sightId, obj, seat, adsAddMs: spec.adsTimeAddMs || 0, adsHide: opticParts(obj)?.adsHide || null };
      }
    }
    this.setOpticMount(this.sightMount ? this.sightMount.seat.mount : null);
    this.foldIron(Boolean(this.sightMount));
    this.computeAds();
    return true;
  }

  /**
   * Montura de la mira (arma sin riel): se pone con una óptica y se quita con el hierro. Comparte geometría y material.
   * @param {string | null} kind clave de opticMount.OPTIC_MOUNTS
   */
  setOpticMount(kind) {
    const cur = this.opticMount;
    if ((cur?.userData.kind ?? null) === kind) return;
    cur?.removeFromParent();
    this.opticMount = null;
    const m = kind && this.mountAnchor ? createOpticMount(kind) : null;
    if (!m) return;
    applyFirstPersonMaterials(m, true);
    m.userData.kind = kind;
    this.mountAnchor.add(m);
    this.opticMount = m;
  }

  /**
   * Alza fija del arma del pack plegada (oculta) con una óptica (opticMount.OPTIC_SEATS.foldIron): la primera vez se
   * hace una copia de la geometría de su malla sin los triángulos del alza (mismos atributos, otro índice) y después solo
   * se cambia la geometría de la malla.
   * @param {boolean} folded
   */
  foldIron(folded) {
    const rest = this._foldRest;
    if (!rest) return;
    if (!this.ironFold) {
      if (!folded) return;
      const spec = OPTIC_SEATS[this.key].foldIron;
      this.ironFold = { mesh: rest.mesh, full: rest.mesh.geometry, folded: foldedGeometry(rest.mesh.geometry, rest.toRig, spec) };
    }
    const f = this.ironFold;
    f.mesh.geometry = folded ? f.folded : f.full;
  }

  /** Enrosca (o quita) el silenciador en la boca del arma del pack. */
  setSuppressor(on) {
    if (Boolean(this.suppressor) === Boolean(on)) return;
    if (this.suppressor) {
      this.suppressor.removeFromParent();
      this.suppressor = null;
      return;
    }
    const obj = applyFirstPersonMaterials(createSuppressorModel(this.slot), true);
    obj.position.set(0, 0, -0.01); // enroscado 1 cm sobre la boca
    this.muzzle.add(obj);
    this.suppressor = obj;
  }

  /** Punto de salida (fogonazo / trazadora) en el mundo: la boca o la tapa del silenciador (null en un arma blanca). */
  getMuzzleWorld(out) {
    if (!this.muzzle) return null;
    if (this.suppressor) {
      out.set(0, 0, this.suppressor.userData.capZ || 0);
      return this.suppressor.localToWorld(out);
    }
    return this.muzzle.getWorldPosition(out);
  }

  /** Equipar (o volver a) la ranura: el clip arranca limpio. */
  equip() {
    packEquip(this.state, this.slot, this.clips);
    this._wasReloading = false;
    this.boltT = 0;
    this.meleeIndex = -1;
    if (this.bolt) this.bolt.node.position.copy(this.bolt.rest);
    if (this.flash) this.flash.visible = false;
  }

  /** Un disparo: el clip `fire` o, si el pack no lo trae, el cerrojo por código. */
  fire() {
    const cycle = this.view.cycleFire ? (WEAPONS[this.slot]?.fireRateMs || 0) / 1000 : 0;
    /** El clip `fire` arrancó con este disparo (si no, p. ej. aún sacando el arma, no hay vaina: packCasing.js). */
    this.firePlayed = packFire(this.state, this.clips, cycle);
    if (!this.firePlayed && this.bolt) this.boltT = 1e-4;
  }

  /**
   * Giro y posición del rig dentro del pivote del viewmodel: en cadera identidad (el pivote está en la empuñadura) y
   * al apuntar la pose que centra la línea de mira. Apuntar con el arma ya subida corta lo que quede del sacar
   * (fpPackState.packAim: la comprobación de la recámara movería el arma delante de la mira).
   * @param {number} adsBlend 0..1
   */
  pose(adsBlend) {
    if (adsBlend > 0.05) packAim(this.state, this.clips);
    const r = this.root;
    if (adsBlend > 1e-4) r.quaternion.slerpQuaternions(IDENTITY_Q, this.adsQuat, adsBlend);
    else r.quaternion.identity();
    r.position.copy(this.grip).applyQuaternion(r.quaternion).negate();
  }

  /**
   * Un fotograma: eventos de recarga (flancos de `reloading`), avance del clip y del cerrojo, y el mixer.
   * @param {number} dt
   * @param {boolean} reloading
   * @param {number} reloadProgress 0..1
   * @param {{ kind: string, durationMs: number } | null} plan
   * @param {number} fallbackReloadMs duración si no llega el plan
   */
  update(dt, reloading, reloadProgress, plan, fallbackReloadMs = 1500) {
    const s = this.state;
    if (reloading && !this._wasReloading) {
      packReload(s, this.clips, plan || { kind: 'tactical', durationMs: fallbackReloadMs });
    } else if (!reloading && this._wasReloading) {
      packReloadEnd(s, this.clips);
    }
    this._wasReloading = reloading;
    packStep(s, this.clips, dt, reloading ? reloadProgress : -1);
    this.applyState(dt);
    // Cerrojo por código: atrás rápido y vuelta (sin pista del clip que lo pise)
    const b = this.bolt;
    if (b && this.boltT > 0) {
      this.boltT += dt / b.dur;
      const t = this.boltT;
      if (t >= 1) {
        this.boltT = 0;
        b.node.position.copy(b.rest);
      } else {
        const k = t < 0.3 ? t / 0.3 : 1 - (t - 0.3) / 0.7;
        b.node.position.copy(b.rest).addScaledVector(b.delta, k);
      }
    }
  }

  /** Texturas propias de los materiales del rig (las que se suben a la GPU). @returns {THREE.Texture[]} */
  textures() {
    const out = new Set();
    for (const m of this.materials) for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]) if (t) out.add(t);
    return [...out];
  }

  /**
   * Lo que se sube a la GPU al construir el rig (viewmodel.warmRig): sus texturas y la máscara de la ropa de los brazos
   * (fpArmsOutfit.js; compartida entre rigs: no es del rig ni se libera con él). @returns {THREE.Texture[]}
   */
  uploadTextures() {
    const out = new Set(this.textures());
    for (const m of this.materials) {
      const t = outfitMaskOf(m);
      if (t) out.add(t);
    }
    return [...out];
  }

  /**
   * Libera el rig (el arma ya no se tiene): acciones del mixer, geometrías, materiales, texturas y esqueletos del GLB.
   * La mira y el silenciador montados comparten geometría y material con los demás: solo se quitan.
   * keepMaterials (precalentar programas, viewmodel.warmPrograms): los materiales no se liberan (sus programas de la GPU
   * siguen en la caché del renderer para el rig de verdad, que los comparte) y se devuelven; sus texturas, sí (y la
   * imagen decodificada se cierra). El rig ya no se puede dibujar.
   * @returns {THREE.Material[]} los materiales conservados
   */
  dispose(keepMaterials = false) {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.scene);
    this.clearMeleeModel();
    if (this.sightMount) {
      this.sightMount.obj.removeFromParent();
      disposeOpticModel(this.sightMount.obj);
      this.sightMount = null;
    }
    this.suppressor?.removeFromParent();
    this.suppressor = null;
    this.opticMount?.removeFromParent();
    this.opticMount = null;
    // La malla del alza vuelve a su geometría y se liberan las dos: comparten los atributos y liberar cualquiera borra sus
    // búferes de la GPU (los de la otra también), así que solo se hace aquí, con el rig entero fuera de uso
    const folded = this.ironFold?.folded;
    if (this.ironFold) this.ironFold.mesh.geometry = this.ironFold.full;
    this.ironFold = null;
    this._foldRest = null;
    const textures = new Set();
    for (const o of this.ownMeshes) {
      o.geometry?.dispose();
      if (o.isSkinnedMesh) o.skeleton?.dispose();
    }
    folded?.dispose();
    for (const m of this.materials) {
      for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]) if (t) textures.add(t);
      releaseFirstPersonMaterial(m);
      if (!keepMaterials) m.dispose();
    }
    for (const t of textures) {
      if (keepMaterials) t.image?.close?.();
      t.dispose();
    }
    this.ownMeshes.length = 0;
    this.actions.clear();
    this.altActions.clear();
    this._cur = null;
    this._prev = null;
    return keepMaterials ? this.materials : [];
  }

  /** Acción del clip; si ya es la que suena (reinicio del mismo clip), la segunda copia para fundir entre las dos. */
  actionFor(name) {
    let a = this.actions.get(name) || this.actions.get('idle') || null;
    if (a && a === this._cur) {
      let alt = this.altActions.get(name);
      if (!alt) {
        alt = this.mixer.clipAction(a.getClip().clone());
        this.altActions.set(name, alt);
      }
      a = alt;
    }
    return a;
  }

  /** Lleva el estado (clip, instante, fundido) al mixer. El tiempo lo manda el estado: el mixer avanza 0. */
  applyState(dt) {
    const s = this.state;
    if (s.serial !== this._serial && s.clip) {
      this._serial = s.serial;
      const next = this.actionFor(s.clip);
      if (!next) return;
      if (s.fade > 0 && this._cur) {
        if (this._prev && this._prev !== next) this._prev.stop();
        this._prev = this._cur;
        this._fadeT = 0;
        this._fadeDur = s.fade;
      } else {
        // Corte (equipar): nada del clip anterior se queda a medias
        if (this._prev && this._prev !== next) this._prev.stop();
        if (this._cur && this._cur !== next) this._cur.stop();
        this._prev = null;
      }
      this._cur = next;
      next.enabled = true;
      if (!next.isRunning()) next.play();
    }
    const cur = this._cur;
    if (!cur) return;
    cur.time = Math.min(s.time, cur.getClip().duration);
    const prev = this._prev;
    if (prev) {
      this._fadeT += dt > 0 ? dt : 0;
      const f = Math.min(1, this._fadeT / Math.max(1e-4, this._fadeDur));
      cur.setEffectiveWeight(f);
      prev.setEffectiveWeight(1 - f);
      if (f >= 1) {
        prev.stop();
        this._prev = null;
      }
    } else {
      cur.setEffectiveWeight(1);
    }
    // El mixer solo escribe en un nodo cuando su valor del clip cambia: el giro de la muñeca del fotograma anterior se
    // deshace antes (vuelve el valor del clip) para que no se acumule
    if (this._tilted) {
      this._tiltHolder.quaternion.copy(this._tiltBaseH);
      this._tiltWrist?.quaternion.copy(this._tiltBaseW);
      this._tilted = false;
    }
    this.mixer.update(0);
    if (this.meleeTilt) this.applyMeleeTilt();
  }

  /**
   * Muñeca del arma blanca (fpMelee FP_MELEE[...].tilt): después del clip, la mano derecha y el nodo del que cuelga el
   * arma giran `meleeTilt` rad alrededor del filo (eje en el espacio de cada nodo: el del nodo del arma, que se mueve
   * con él en los volteos del cuchillo), sin asignaciones.
   */
  applyMeleeTilt() {
    _v.copy(this._tiltEdge).applyQuaternion(this.weaponNode.quaternion).normalize();
    this._tiltQ.setFromAxisAngle(_v, this.meleeTilt);
    this._tiltBaseH.copy(this._tiltHolder.quaternion);
    this._tiltHolder.quaternion.multiply(this._tiltQ);
    if (this._tiltWrist) {
      this._tiltBaseW.copy(this._tiltWrist.quaternion);
      this._tiltWrist.quaternion.multiply(this._tiltQ);
    }
    this._tilted = true;
  }
}

/**
 * Copia de una geometría (mismos atributos, un solo material) sin las piezas del alza (opticMount.foldedIndex), medida
 * con la matriz `toRig` de la malla en reposo.
 * @param {THREE.BufferGeometry} src
 * @param {THREE.Matrix4} toRig
 * @param {{ box: readonly number[], margin: number }} spec
 */
function foldedGeometry(src, toRig, spec) {
  const pos = src.attributes.position;
  const P = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) v.fromBufferAttribute(pos, i).applyMatrix4(toRig).toArray(P, i * 3);
  const g = new THREE.BufferGeometry();
  for (const name in src.attributes) g.setAttribute(name, src.attributes[name]);
  g.setIndex(foldedIndex(P, src.index.array, spec.box, spec.margin));
  g.boundingBox = src.boundingBox;
  g.boundingSphere = src.boundingSphere;
  return g;
}
