// client/js/world/cocoraAssets.js
// Modelos GLB del repo CocoraStrike (generados con Meshy) ya optimizados por tools/optimize_glb.py y servidos desde
// client/assets/models/. Este módulo los precarga una sola vez (GLTFLoader local, sin CDN), convierte sus
// materiales PBR a MeshToonMaterial (look cel-shaded del juego) y entrega copias normalizadas en metros.
//
// Las geometrías, texturas y materiales de cada plantilla se COMPARTEN entre copias (no se liberan al destruir
// una copia): ver isSharedCocoraResource. De las armas (weapons/) sin pack de primera persona se guarda además su
// material PBR original (pbrSourceOf): el arma en primera persona lo usa con brillo y relieve
// (client/js/player/fpWeaponMaterial.js).
//
// Memoria (auditoría A5/A8): los mapas que la conversión descarta (relieve, metal/rugosidad, oclusión) se cierran al
// cargar, y la imagen decodificada de las texturas del mundo (todo menos armas, personajes y paracaídas, que también
// dibujan el escaparate de la sala, la armería y los retratos con su propio contexto WebGL) se suelta en cuanto three la
// sube a la GPU (./textureRelease.js). Si el contexto WebGL se pierde, restoreReleasedCocoraTextures() las relee.

import { assetUrl } from '../core/assetUrl.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { sharpenTexture } from '../core/textureSharpness.js';
import { fitImageToLimit, shrinkGltfTextures, textureLimitFor, usesCheapMaterials } from '../core/textureBudget.js';
import { ERA_STRUCTURE_MODELS } from '/shared/map/eraStructures.js';
import { REGALOS } from '/shared/regalos.data.js';
import { createTextureReleaser, gltfImageIndex, placeholderKindOf } from './textureRelease.js';

const BASE = assetUrl('/assets/models/');

/**
 * Catálogo de modelos estáticos. `size`: medida objetivo en metros del lado más largo (o `height` para la
 * altura). `yaw`: giro para que el frente/cañón del modelo quede hacia +Z. `grip`: fracción del largo (desde la
 * culata, 0..1) donde va la mano; el origen del modelo queda en ese punto para montarlo en la mano. `hand`: [y, z]
 * (m, respecto a ese origen) de la parte alta de la empuñadura de pistola, donde se cierra el puño del avatar; medido
 * sobre vistas laterales del modelo (en las armas largas el origen cae en la culata o el cajón).
 */
export const COCORA_MODELS = Object.freeze({
  // Botín
  ammo_box: { url: 'loot/ammo_box.glb', size: 0.42 },
  medkit: { url: 'loot/medkit.glb', size: 0.42 },
  bandage: { url: 'loot/bandage.glb', size: 0.26 },
  // Caja militar (Meshy, tools/import_meshy_prop.mjs): la suelta quien muere y la trae el avión de suministros
  military_crate: { url: 'loot/military_crate.glb', size: 0.95 },
  // Regalos del evento de Navidad (npm run regalos): cerrado y abierto (desarmado), cada uno a su tamaño real
  ...Object.fromEntries(
    Object.entries(REGALOS).flatMap(([key, r]) => [
      [key, { url: r.cerrado.glb, size: Math.max(...r.cerrado.dims) }],
      [`${key}_abierto`, { url: r.abierto.glb, size: Math.max(...r.abierto.dims) }]
    ])
  ),
  // Drones del evento de Navidad (npm run drones, shared/drones.js): el Atlas de punta a punta de las hélices y el
  // Halcón a su envergadura real; las hélices, misiles y bombas vienen como piezas sueltas ("<grupo>__<pieza>")
  dron_atlas: { url: 'vehicles/dron_atlas.glb', size: 1.3 },
  dron_halcon: { url: 'vehicles/dron_halcon.glb', size: 20.2 },
  // Avión de suministros (C-130, la misma célula del AC-130): 40 m de envergadura
  c130: { url: 'vehicles/ac130_transport.glb', size: 40 },
  // Lanzamisiles Javelin (Meshy): la boca en -X del modelo; el agarre a media longitud, bajo la unidad de mira
  javelin: { url: 'weapons/javelin.glb', size: 1.2, yaw: Math.PI / 2, grip: 0.5 },
  // Arsenal (una sola versión por arma, packs CC0: tools/import_cc0_weapon.mjs). Todas traen la boca del cañón en
  // -Z (yaw π) y sus piezas sueltas (cargador, cerrojo, corredera…) como nodos con nombre. Medidas reales en metros;
  // `grip` y `hand` medidos sobre la silueta lateral de cada modelo (empuñadura de pistola). `hand` = [y, z] del centro
  // del puño: en la Makarov y el revólver va a media empuñadura (más arriba el puño tapaba la corredera y el alza).
  makarov: { url: 'weapons/makarov.glb', size: 0.161, yaw: Math.PI, grip: 0.13, hand: [-0.03, 0] },
  revolver_357: { url: 'weapons/revolver_357.glb', size: 0.27, yaw: Math.PI, grip: 0.2, hand: [-0.02, -0.02] },
  shotgun_870: { url: 'weapons/shotgun_870.glb', size: 1.05, yaw: Math.PI, grip: 0.3, hand: [0.03, 0] },
  mp5: { url: 'weapons/mp5.glb', size: 0.68, yaw: Math.PI, grip: 0.39, hand: [0, 0] },
  m4a1: { url: 'weapons/m4a1.glb', size: 0.84, yaw: Math.PI, grip: 0.25, hand: [0.005, 0] },
  ak47: { url: 'weapons/ak47.glb', size: 0.88, yaw: Math.PI, grip: 0.27, hand: [-0.01, 0] },
  awm: { url: 'weapons/awm.glb', size: 1.2, yaw: Math.PI, grip: 0.21, hand: [-0.02, 0] },
  // Armas pesadas (tecla 3, con las de dos manos)
  // M249: la boca real (centro del último centímetro del cañón) 7 cm por encima de muzzleTip
  m249: { url: 'weapons/m249.glb', size: 1.04, yaw: Math.PI, grip: 0.25, hand: [0.02, 0], bore: [0.12, 0.775] },
  rpg7: { url: 'weapons/rpg7.glb', size: 0.95, yaw: Math.PI, grip: 0.44, hand: [-0.03, 0] },
  // M2: el cañón sube 26° sobre su trípode. `bore` = [y, z, cabeceo°] de la boca real medida en el modelo y hacia
  // dónde apunta el cañón: ahí va el fogonazo (muzzleTip, a media altura de la caja, queda 37 cm por debajo del cañón;
  // lo siguen usando las poses y el disparo)
  m2_50cal: { url: 'weapons/m2_50cal.glb', size: 1.6, yaw: Math.PI / 2, grip: 0.3, bore: [0.445, 1.115, 26] },
  mortar_60mm: { url: 'weapons/mortar_60mm.glb', size: 0.9, grip: 0.45 },
  tatuco: { url: 'weapons/tatuco.glb', size: 0.7, grip: 0.4 },
  // Cuchillos de los packs de primera persona de DJMaesen (tools/import_fp_pack.mjs "melee.export"): hoja hacia +Z,
  // filo abajo; `size` = largo y `grip` = centro del mango medidos por el importador
  knife_tactical: { url: 'weapons/knife_tactical.glb', size: 0.344, grip: 0.206 },
  knife_combat: { url: 'weapons/knife_combat.glb', size: 0.549, grip: 0.156 },
  // Explosivos lanzables (tecla 4)
  grenade_frag: { url: 'weapons/grenade_frag.glb', size: 0.1 },
  flashbang: { url: 'weapons/flashbang.glb', size: 0.13 },
  smoke_m18: { url: 'weapons/smoke_m18.glb', size: 0.15 },
  molotov: { url: 'weapons/molotov.glb', size: 0.24 },
  pipe_bomb: { url: 'weapons/pipe_bomb.glb', size: 0.25 },
  c4: { url: 'weapons/c4.glb', size: 0.22 },
  claymore: { url: 'weapons/claymore.glb', size: 0.24 },
  // Fauna (lado mayor en metros: largo del oso y del chigüiro, envergadura del cóndor)
  fauna_bear: { url: 'wildlife/bear.glb', size: 1.9 },
  fauna_capybara: { url: 'wildlife/capybara.glb', size: 1.25 },
  fauna_condor: { url: 'wildlife/condor.glb', size: 2.6 },
  // Jaguar y danta de páramo (Meshy, 2026-12): frente hacia +Z, de punta a punta con la cola. (wildlife/jaguar.glb
  // del repo es una silueta plana, sin volumen: no se usa)
  fauna_jaguar: { url: 'wildlife/jaguar_meshy.glb', size: 2.1 },
  fauna_tapir: { url: 'wildlife/tapir.glb', size: 1.9 },
  // Carrocerías de los Humvee manejables (world/vehicleModels.js, MESHY_VEHICLE_IDS): ya en metros, 4,7 m de largo
  // `raw`: ya en metros y en los ejes del vehículo (shared/vehicles.js); ni se escalan ni se centran (al quitarles piezas
  // —misiles, orugas— su caja cambia y se corrían respecto a las ruedas y las torretas)
  vehicle_humvee: { url: 'vehicles/humvee.glb', size: 4.7, raw: true },
  vehicle_humvee_torreta: { url: 'vehicles/humvee_torreta.glb', size: 4.7, raw: true },
  vehicle_tanque: { url: 'vehicles/tanque.glb', size: 9.5, raw: true },
  vehicle_camion_misiles: { url: 'vehicles/camion_misiles.glb', size: 10.5, raw: true },
  vehicle_buggy_militar: { url: 'vehicles/buggy_militar.glb', size: 3.8, raw: true },
  // Edificaciones de época: mismo lado mayor (size) que usa shared/map/eraStructures.js para su colisión
  ...Object.fromEntries(
    Object.entries(ERA_STRUCTURE_MODELS).map(([key, m]) => [`era_${key}`, { url: `structures/${key}.glb`, size: m.size }])
  )
});

/**
 * Arma del juego -> modelo de época. El cuerpo a cuerpo (fists) conserva el machete cafetero procedural: el
 * "machete" del repo es un hacha con el mango perpendicular y no se ve bien en la mano.
 */
export const ERA_WEAPON_MODEL = Object.freeze({
  pistol: 'makarov',
  revolver: 'revolver_357',
  shotgun: 'shotgun_870',
  smg: 'mp5',
  assault_rifle: 'm4a1',
  rifle: 'ak47',
  sniper: 'awm'
});

/**
 * Armas cuyo modelo en primera persona sale de su pack (client/assets/models/fp/packs.json, una ranura por arma de
 * ERA_WEAPON_MODEL): su copia del GLB solo se ve en tercera persona, en el suelo y en la armería (toon, solo color), así
 * que no guardan el PBR. Si el pack no carga, el arma de siempre en la mano se ve toon.
 */
const FP_PACK_WEAPON_URLS = new Set(Object.values(ERA_WEAPON_MODEL).map((key) => COCORA_MODELS[key].url));
/** Carpetas cuyos modelos dibujan también los otros contextos WebGL (sala, armería, retratos): su imagen se queda. */
const SHARED_CONTEXT_PREFIXES = ['weapons/', 'characters/', 'parachutes/'];
/** Mapas de un material que pueden llevar textura. */
const MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'lightMap', 'displacementMap', 'specularMap'];

/**
 * ¿Se suelta la imagen decodificada de las texturas de este GLB tras subirla? (solo lo dibuja el renderizador principal)
 * @param {string} url ruta bajo /assets/models/
 */
export function releasesTextureImages(url) {
  return !SHARED_CONTEXT_PREFIXES.some((p) => url.startsWith(p));
}

/**
 * ¿El arma de este GLB tiene pack de primera persona? (no guarda su PBR)
 * @param {string} url ruta bajo /assets/models/
 */
export function hasFirstPersonPack(url) {
  return FP_PACK_WEAPON_URLS.has(url);
}

const _templates = new Map(); // key -> { scene, length, axis }
/** Imagen de 1×1 por tipo de mapa, mientras se relee una soltada (color neutro, sin brillo, normal plana, blanco). */
const PLACEHOLDER_RGB = { color: '#c8c8c8', emissive: '#000000', normal: '#8080ff', data: '#ffffff' };
const _placeholders = new Map();
function placeholderImage(kind) {
  let c = _placeholders.get(kind);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    if (g) {
      g.fillStyle = PLACEHOLDER_RGB[kind] || PLACEHOLDER_RGB.color;
      g.fillRect(0, 0, 1, 1);
    }
    _placeholders.set(kind, c);
  }
  return c;
}
const _released = createTextureReleaser({
  // Los GLB salen de la caché HTTP
  load: (url) => fetch(BASE + url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status))))),
  async decode(src) {
    const blob = 'uri' in src
      ? await fetch(new URL(src.uri, new URL(BASE + src.url, location.href)).href).then((r) => r.blob())
      : new Blob([src.bytes], { type: src.mimeType });
    // Mismas opciones que GLTFLoader (ImageBitmapLoader): sin premultiplicar ni convertir el espacio de color. Con el
    // mismo tamaño máximo que al cargar (calidad «movil», core/textureBudget.js)
    const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    return fitImageToLimit(bmp, textureLimitFor(src.url));
  },
  placeholder: placeholderImage
});
const _sharedResources = new Set();
let _toonGradient = null;
/** material toon -> material PBR del que salió (fuera de userData: Material.clone copia userData con JSON) */
const _pbrSource = new WeakMap();
let _loader = null;

function toonGradient() {
  if (_toonGradient) return _toonGradient;
  // Misma rampa de 3 tonos que el resto de personajes/objetos cel-shaded
  const data = new Uint8Array([86, 86, 86, 255, 168, 168, 168, 255, 255, 255, 255, 255]);
  _toonGradient = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  _toonGradient.minFilter = THREE.NearestFilter;
  _toonGradient.magFilter = THREE.NearestFilter;
  _toonGradient.generateMipmaps = false;
  _toonGradient.needsUpdate = true;
  return _toonGradient;
}

/** Convierte el material PBR de glTF a toon (comparte la textura de color; el original queda en pbrSourceOf). */
export function toToonMaterial(src) {
  const mat = new THREE.MeshToonMaterial({
    color: src.color ? src.color.clone() : new THREE.Color(0xffffff),
    map: src.map || null,
    gradientMap: toonGradient(),
    side: src.side ?? THREE.FrontSide,
    transparent: src.transparent,
    alphaTest: src.alphaTest || 0
  });
  if (mat.map) {
    mat.map.colorSpace = THREE.SRGBColorSpace;
    mat.map.anisotropy = 4;
  }
  mat.name = src.name;
  // Sin mapas propios el original no retiene nada (los de relieve/metal solo los guardan las armas: loadCocoraGltf)
  if (!(src.normalMap || src.roughnessMap || src.metalnessMap || src.aoMap)) _pbrSource.set(mat, src);
  return mat;
}

/**
 * Material PBR original de un material toon (el del GLB, con relieve y metal/rugosidad si los trae), o null.
 * @param {THREE.Material} mat
 * @returns {any}
 */
export function pbrSourceOf(mat) {
  return _pbrSource.get(mat) ?? null;
}

function loader() {
  // Los GLB van comprimidos con meshopt (glTF-Transform): geometría y animaciones cuantizadas
  _loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return _loader;
}

/**Material PBR equilibrado para edificaciones GLB (`structures/`): conserva mapa difuso nítido, normalMap y rugosidad sin posterizar.*/
function toArchitecturalStructureMaterial(src) {
  const map = src.map || null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
  }
  if (src.normalMap) src.normalMap.anisotropy = 4;
  // Brillo propio (las luces del árbol de Navidad): se conserva si el modelo lo trae de color (no negro ni blanco)
  const ownGlow = src.emissive && src.emissive.getHex() !== 0 && src.emissive.getHex() !== 0xffffff;
  const mat = new THREE.MeshStandardMaterial({
    color: src.color ? src.color.clone() : new THREE.Color(0xffffff),
    map,
    normalMap: usesCheapMaterials() ? null : src.normalMap || null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: usesCheapMaterials() ? null : src.roughnessMap || null,
    roughness: Math.min(0.92, Math.max(0.62, src.roughness ?? 0.82)),
    metalness: Math.min(0.25, src.metalness ?? 0.04),
    emissive: ownGlow ? src.emissive.clone() : new THREE.Color(0x1a130c),
    emissiveMap: ownGlow ? src.emissiveMap || null : null,
    emissiveIntensity: ownGlow ? Math.max(1, src.emissiveIntensity ?? 1) : 0.08,
    side: src.side ?? THREE.FrontSide,
    transparent: src.transparent,
    // Vidrios translúcidos y pintura por vértice de las fincas horneadas (tools/bake_casas_3d.mjs)
    opacity: src.opacity ?? 1,
    vertexColors: Boolean(src.vertexColors),
    alphaTest: src.alphaTest || 0
  });
  mat.name = src.name;
  return mat;
}

/**
 * GLB de las edificaciones de época: al arrancar los pide también la física (shared/physics/rapierWorld.js, mallas de
 * colisión). Se descargan una sola vez para los dos (auditoría C10: unas 7.5 MB repetidas en la carga).
 */
const SHARED_BYTES_URLS = new Set(Object.keys(ERA_STRUCTURE_MODELS).map((key) => `structures/${key}.glb`));
/** @type {Map<string, { promise: Promise<ArrayBuffer>, uses: number }>} */
const _sharedBytes = new Map();

/** @param {string} url ruta bajo /assets/models/ */
function fetchModelBytes(url) {
  return fetch(BASE + url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status} ${url}`))));
}

/**
 * Bytes de un GLB del catálogo. Los de las edificaciones se comparten entre el dibujo y la física: la segunda petición
 * reutiliza la primera descarga y la suelta (nadie más la pide). Ninguno de los dos modifica el ArrayBuffer.
 * @param {string} url ruta bajo /assets/models/ (p. ej. 'structures/mirador.glb')
 * @returns {Promise<ArrayBuffer>}
 */
export function fetchCocoraModelBytes(url) {
  if (!SHARED_BYTES_URLS.has(url)) return fetchModelBytes(url);
  let e = _sharedBytes.get(url);
  if (!e) {
    e = { promise: fetchModelBytes(url), uses: 0 };
    _sharedBytes.set(url, e);
  }
  if (++e.uses >= 2) _sharedBytes.delete(url);
  return e.promise;
}

/** Fin de la carga: suelta las descargas compartidas que un solo lado usó (p. ej. con ?fisica=legacy). */
export function releaseSharedCocoraModelBytes() {
  _sharedBytes.clear();
}

/** Carga un GLB y adapta sus materiales (PBR nítido en edificaciones `structures/`, toon estilizado en el resto). */
export async function loadCocoraGltf(url) {
  const data = await fetchCocoraModelBytes(url);
  const gltf = await loader().parseAsync(data, BASE + url.slice(0, url.lastIndexOf('/') + 1));
  const isStructure = url.startsWith('structures/') || url.startsWith('destructible/');
  const isWeapon = url.startsWith('weapons/');
  const keepPbr = isWeapon && !hasFirstPersonPack(url);
  // Mallas del mismo GLB con el mismo material (la M2 partida en cuerpo y patas: tools/split_m2_legs.mjs) comparten
  // también el convertido: uno por material de origen, no uno por malla
  const converted = new Map();
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const src = o.material;
    if (converted.has(src)) {
      o.material = converted.get(src);
      _sharedResources.add(o.geometry);
      return;
    }
    o.material = isStructure ? toArchitecturalStructureMaterial(src) : toToonMaterial(src);
    converted.set(src, o.material);
    // Las armas sin pack guardan el original con sus mapas (no se suben a la GPU hasta que el arma en mano los usa). Su
    // color lo comparten con el arma en mano: filtrado anisótropo de primera persona desde ya (three lo aplica al subirla)
    if (isWeapon) {
      if (keepPbr) _pbrSource.set(o.material, src);
      else _pbrSource.delete(o.material);
      sharpenTexture(o.material.map);
    }
    _sharedResources.add(o.geometry);
    _sharedResources.add(o.material);
    for (const slot of MAP_SLOTS) if (o.material[slot]) _sharedResources.add(o.material[slot]);
  });
  // Calidad «movil»: texturas del mundo a 512 px y el resto a 1024 antes de subirlas (core/textureBudget.js)
  await shrinkGltfTextures(gltf, textureLimitFor(url));
  releaseUnusedImages(gltf, converted, keepPbr, url);
  return gltf;
}

/**
 * Memoria tras convertir los materiales de un GLB: cierra las imágenes que ningún material convertido usa (relieve y
 * metal/rugosidad que el toon descarta; las armas sin pack las guardan para la primera persona) y, si el GLB solo lo
 * dibuja el renderizador principal, deja las demás para soltarlas en cuanto se suban a la GPU.
 * @param {any} gltf
 * @param {Map<any, THREE.Material>} converted material de origen -> convertido
 * @param {boolean} keepPbr
 * @param {string} url
 */
function releaseUnusedImages(gltf, converted, keepPbr, url) {
  /** textura -> hueco del primer material que la usa (tipo de relleno si hay que releerla) */
  const used = new Map();
  for (const mat of converted.values()) {
    for (const slot of MAP_SLOTS) if (mat[slot]?.isTexture && !used.has(mat[slot])) used.set(mat[slot], slot);
  }
  const usedSources = new Set([...used.keys()].map((t) => t.source));
  if (!keepPbr) {
    for (const src of converted.keys()) {
      for (const slot of MAP_SLOTS) {
        const t = src[slot];
        if (!t?.isTexture || usedSources.has(t.source) || !t.source.data) continue;
        t.source.data.close?.();
        t.source.data = null;
      }
    }
  }
  if (!releasesTextureImages(url) || typeof ImageBitmap === 'undefined') return;
  const json = gltf.parser?.json;
  const assoc = gltf.parser?.associations;
  if (!json || !assoc) return;
  for (const [t, slot] of used) {
    // Solo los ImageBitmap de GLTFLoader (sin createImageBitmap carga HTMLImageElement: Chrome ya los puede descartar)
    if (!(t.source.data instanceof ImageBitmap)) continue;
    const ref = assoc.get(t);
    const image = Number.isInteger(ref?.textures) ? gltfImageIndex(json, ref.textures) : null;
    if (image !== null) _released.track(t, { url, image, kind: placeholderKindOf(slot) });
  }
}

/**
 * Contexto WebGL principal recuperado (webglcontextrestored): las texturas que soltaron su imagen reciben al momento un
 * relleno de 1×1 (color plano, sin avisos de three) y se releen de sus GLB, 3 a la vez.
 * @returns {Promise<number>} imágenes recuperadas
 */
export function restoreReleasedCocoraTextures() {
  return _released.restoreAll();
}

/**
 * Una textura de plantilla que se va a clonar (cualquier clon: three lo vuelve a subir aunque el muestreo sea el mismo),
 * marcar con needsUpdate o dibujar en otro contexto WebGL necesita su imagen después de subirla: deja de soltarse.
 * Llamarlo antes de su primera subida (si no, textureRelease.js lo detecta, avisa y la relee del GLB).
 * @param {THREE.Texture | null | undefined} texture
 */
export function keepCocoraTextureImage(texture) {
  if (texture) _released.keepImage(texture);
}

/** Depuración (?perf, mediciones): imágenes soltadas tras subirlas y las que aún esperan su subida. */
export function cocoraTextureReleaseStats() {
  return { released: _released.releasedCount(), pending: _released.pendingCount() };
}

/** Libera lo que cargó loadCocoraGltf para esta escena (geometría, materiales, texturas y sus imágenes): nadie más la usa. */
export function releaseCocoraScene(scene) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    _sharedResources.delete(o.geometry);
    const mat = o.material;
    for (const slot of MAP_SLOTS) {
      const t = mat[slot];
      if (!t?.isTexture) continue;
      t.dispose();
      _sharedResources.delete(t);
      t.source.data?.close?.();
    }
    mat.dispose();
    _sharedResources.delete(mat);
  });
}

/** Precarga los modelos estáticos del catálogo (en paralelo). Los que fallen se registran y se omiten. */
export async function preloadCocoraModels(keys = Object.keys(COCORA_MODELS)) {
  await Promise.all(
    keys.map(async (key) => {
      if (_templates.has(key)) return;
      const spec = COCORA_MODELS[key];
      try {
        const gltf = await loadCocoraGltf(spec.url);
        _templates.set(key, normalizeTemplate(gltf.scene, spec));
      } catch (err) {
        console.warn(`[cocoraAssets] no se pudo cargar ${spec.url}:`, err?.message || err);
      }
    })
  );
}

// Escala el modelo a su medida en metros, lo orienta hacia +Z y coloca el origen en el agarre (armas) o en la
// base centrada (botín). Se hace una sola vez por plantilla.
function normalizeTemplate(scene, spec) {
  const pivot = new THREE.Group();
  pivot.add(scene);
  if (spec.raw) {
    pivot.updateMatrixWorld(true);
    return { pivot, box: new THREE.Box3().setFromObject(scene) };
  }
  scene.rotation.set(spec.pitch || 0, spec.yaw || 0, 0); // orden XYZ: primero el giro (yaw), luego la inclinación (pitch)
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const dim = box.getSize(new THREE.Vector3());
  const longest = Math.max(dim.x, dim.y, dim.z) || 1;
  const s = (spec.size || 1) / longest;
  scene.scale.setScalar(s);
  pivot.updateMatrixWorld(true);
  box.setFromObject(scene);
  const center = box.getCenter(new THREE.Vector3());
  if (spec.grip !== undefined) {
    // Arma: el cañón apunta a +Z; la culata está en box.min.z. La mano va a `grip` del largo y algo por debajo
    // del eje para que el arma quede "empuñada" y no atravesada por la mano.
    const gripZ = box.min.z + (box.max.z - box.min.z) * spec.grip;
    scene.position.set(-center.x, -(box.min.y + (box.max.y - box.min.y) * 0.45), -gripZ);
  } else {
    // Botín: apoyado en el suelo (y = 0) y centrado
    scene.position.set(-center.x, -box.min.y, -center.z);
  }
  pivot.updateMatrixWorld(true);
  box.setFromObject(scene);
  return { pivot, box: box.clone() };
}

/**
 * Copia lista para añadir a la escena (comparte geometría y material con la plantilla).
 * En armas añade `userData.muzzleTip` en la boca del cañón (+Z), como las armas procedurales.
 * @returns {THREE.Group | null}
 */
export function createCocoraModel(key) {
  const tpl = _templates.get(key);
  if (!tpl) return null;
  const root = tpl.pivot.clone(true);
  root.name = `cocora_${key}`;
  if (COCORA_MODELS[key].grip !== undefined) {
    const tip = new THREE.Object3D();
    tip.position.set(0, (tpl.box.min.y + tpl.box.max.y) * 0.5 + 0.02, tpl.box.max.z);
    root.add(tip);
    root.userData.muzzleTip = tip;
    // Boca real del cañón cuando no coincide con muzzleTip (fogonazo: muzzleFlash.installMuzzleFlash)
    const bore = COCORA_MODELS[key].bore;
    if (bore) {
      const b = new THREE.Object3D();
      b.position.set(0, bore[0], bore[1]);
      b.rotation.x = -THREE.MathUtils.degToRad(bore[2] || 0); // +Z del fogonazo a lo largo del cañón
      root.add(b);
      root.userData.boreTip = b;
    }
    const hand = COCORA_MODELS[key].hand;
    if (hand) root.userData.gripPos = new THREE.Vector3(0, hand[0], hand[1]);
  }
  return root;
}

/** Marca recursos creados una sola vez y compartidos entre copias (p. ej. el fogonazo de las armas GLB). */
export function markSharedCocoraResource(resource) {
  if (resource) _sharedResources.add(resource);
  return resource;
}

/** Geometría/material/textura compartidos por las plantillas Cocora: nunca liberarlos desde una copia. */
export function isSharedCocoraResource(resource) {
  return _sharedResources.has(resource);
}
