// client/js/player/fpArmsOutfit.js
// Ropa del personaje en los brazos de primera persona (packs animados, fpPackRig.js, y los brazos sin arma, fpArms.js):
// la malla, las manos, los dedos y las animaciones de los packs no cambian; solo se recolorea su material para que la
// manga, el puño de la camisa, los guantes y la piel sean los del personaje elegido en la sala (shared/loadout.js).
// Solo la primera persona del jugador local: tercera persona, los demás jugadores y el botín no pasan por aquí.
//
// Cómo:
//  - Máscara por material de brazos de cada pack (client/assets/models/fp/outfit/*.png, hecha una vez con
//    tools/build_fp_outfits.mjs masks; PACK_MASKS = su manifest.json): R = distancia a la muñeca a lo largo del brazo
//    (negativa en la mano), G = el color original no es piel (guante o tela), B = luz media local del color original.
//  - El shader estándar de three (onBeforeCompile) cambia el color del texel por el del personaje: manga (su tela, una
//    muestra de su propio atlas que se repite en espejo) donde d > inicio de la manga, una franja (puño de la camisa,
//    muñequera) entre dos distancias, y en lo demás piel o, si el personaje lleva guantes, guante donde el original era
//    guante. El detalle (arrugas, costuras, nudillos) se conserva como luz del texel / luz media de su zona; el relieve
//    y la rugosidad del pack siguen iguales.
//  - Sin coste por fotograma ni materiales por personaje: los datos del personaje son uniformes COMPARTIDOS por todos los
//    materiales de brazos (cambiar de personaje = cambiar unos valores, sin recompilar), los del pack (máscara, densidad
//    de UV por metro) son del material. Todos usan el mismo programa por combinación de mapas (customProgramCacheKey).
//  - El guante entero del M4 (Glove_D, otra malla: la mano de debajo no tiene palma) se pinta de piel si el personaje va
//    sin guantes, como el guante de los demás packs.

import { assetUrl } from '../core/assetUrl.js';
import * as THREE from 'three';
import { CHARACTER_VARIANTS, AUTO_VARIANT_COUNT, resolveCharacterId } from './characterModels.js';
import { sharpenTexture } from '../core/textureSharpness.js';

/** Carpeta de máscaras y muestras de tela. */
export const OUTFIT_BASE = assetUrl('/assets/models/fp/outfit/');
/** Distancia a la muñeca en el canal R: R = 0.5 + d / WRIST_RANGE_M (tools/lib/fpOutfitMask.mjs). */
export const WRIST_RANGE_M = 0.4;
/** Con 'auto' cada jugador lleva uno de estos uniformes según su color (los mismos que su cuerpo: characterModels.js). */
export const AUTO_CHARACTERS = Object.freeze(CHARACTER_VARIANTS.slice(0, AUTO_VARIANT_COUNT).map((v) => v.id));

/**
 * Máscara y densidad de UV por metro (en el antebrazo) de cada material de brazos: `<pack>/<material del GLB>`.
 * = client/assets/models/fp/outfit/manifest.json (tools/build_fp_outfits.mjs; la prueba comprueba que coincidan).
 * glove: el material es un guante entero (toda su textura es guante).
 */
export const PACK_MASKS = Object.freeze({
  'arms/arms': Object.freeze({ mask: 'arms_arms.png', density: 1.072 }),
  'assault_rifle/Hand_D': Object.freeze({ mask: 'assault_rifle_hand_d.png', density: 0.521 }),
  'assault_rifle/Glove_D': Object.freeze({ mask: 'assault_rifle_glove_d.png', density: 2.441, glove: true }),
  'fists/arms': Object.freeze({ mask: 'fists_arms.png', density: 1.073 }),
  'fists_combate/arms': Object.freeze({ mask: 'fists_combate_arms.png', density: 1.112 }),
  'pistol/arms': Object.freeze({ mask: 'pistol_arms.png', density: 1.398 }),
  'revolver/arms': Object.freeze({ mask: 'revolver_arms.png', density: 1.078 }),
  'rifle/Arms': Object.freeze({ mask: 'rifle_arms.png', density: 1.301 }),
  'shotgun/arms': Object.freeze({ mask: 'shotgun_arms.png', density: 1.121 }),
  'smg/arms': Object.freeze({ mask: 'arms_arms.png', density: 1.072 }),
  'sniper/arms': Object.freeze({ mask: 'sniper_arms.png', density: 1.082 })
});

/** Nunca (manga que no llega al antebrazo: camiseta). */
const NEVER = 1;

/**
 * Ropa de cada personaje (mirada en su modelo, characterModels.js: tools/build_fp_outfits.mjs characters mide los
 * colores medianos, cuánto es piel y corta la muestra; puños, muñequeras y guantes, de capturas en tercera persona,
 * armas-cc0-analisis/fp_task15/referencia). Distancias en metros desde la muñeca (+ hacia el codo):
 *  - sleeve: tela de la manga. swatch = muestra de su atlas (outfit/<id>.jpg) y metres = cuánto mide de lado esa muestra
 *    en el cuerpo; color = su color mediano (mientras carga la muestra); start = donde empieza la manga (0 = llega a la
 *    muñeca; NEVER = brazos al aire); tint = multiplicador [r, g, b] lineal de la muestra (1 = como en el modelo).
 *  - bands: hasta dos franjas { from, to, color } (puño de la camisa bajo el saco, muñequera, galón del saco cruzado),
 *    la segunda por encima de la primera.
 *  - gloves: null (manos al aire: donde el pack tenía guante va la piel) o { color, fabric, end }: fabric = el guante es la
 *    tela de la manga oscurecida hasta ese color (camuflado), si no, liso de ese color; end = hasta dónde llega el guante
 *    por el antebrazo (sin dar, hasta la manga): entre él y la manga, piel.
 *  - skin: tono de piel (mediana de los texels de piel de manos y cara del modelo).
 * Colores en sRGB ('#rrggbb').
 */
const outfit = (o) => Object.freeze({
  sleeve: Object.freeze({ tint: Object.freeze([1, 1, 1]), ...o.sleeve }),
  bands: Object.freeze((o.bands || []).map((b) => Object.freeze(b))),
  gloves: o.gloves ? Object.freeze(o.gloves) : null,
  skin: o.skin
});
export const OUTFITS = Object.freeze({
  // Soldado regular: camuflaje del Ejército de manchas finas verde grisáceo, guantes tácticos negros
  base: outfit({
    sleeve: { swatch: 'base.jpg', metres: 0.114, color: '#4e4b39', start: 0 },
    gloves: { color: '#16171a', fabric: false },
    skin: '#b1826c'
  }),
  // Fuerzas de selva: camuflaje pixelado/manchas verde y café, manos al aire
  selva: outfit({
    sleeve: { swatch: 'selva.jpg', metres: 0.115, color: '#545536', start: 0 },
    skin: '#9e6c4f'
  }),
  // Oficial: camuflaje de manchas grandes verde, café y arena, manos al aire
  oficial: outfit({
    sleeve: { swatch: 'oficial.jpg', metres: 0.103, color: '#504e30', start: 0 },
    skin: '#b47f64'
  }),
  // Alta montaña: camuflaje de manchas difusas verde claro; guantes oliva oscuro con el mismo camuflaje (tercera persona)
  montana: outfit({
    sleeve: { swatch: 'montana.jpg', metres: 0.131, color: '#525338', start: 0 },
    gloves: { color: '#3e3c30', fabric: true },
    skin: '#b78364'
  }),
  // Campesino paisa: camisa verde petróleo de manga larga bajo la ruana, manos al aire
  paisa: outfit({
    sleeve: { swatch: 'paisa.jpg', metres: 0.086, color: '#143633', start: 0 },
    skin: '#bc886e'
  }),
  // Guerrillero: camisa verde oliva lisa remangada a media altura del antebrazo, muñequera negra, piel morena, manos al aire
  guerrillero: outfit({
    sleeve: { swatch: 'guerrillero.jpg', metres: 0.196, color: '#454232', start: 0.095 },
    bands: [{ from: 0, to: 0.03, color: '#1b1816' }],
    skin: '#724333'
  }),
  // Abelardo: saco cruzado azul cobalto (más claro y azul que el de Petro en tercera persona), puño francés blanco ancho
  // y el galón dorado de los botones del saco cruzado sobre la bocamanga, manos al aire
  Abelardo: outfit({
    sleeve: { swatch: 'Abelardo.jpg', metres: 0.098, color: '#0c1c37', start: 0.02, tint: [1.25, 1.45, 1.95] },
    bands: [{ from: -0.004, to: 0.02, color: '#ecebe6' }, { from: 0.034, to: 0.041, color: '#b8954a' }],
    skin: '#c58974'
  }),
  // Petro: traje índigo casi negro, puño blanco fino, manos al aire
  Petro: outfit({
    sleeve: { swatch: 'Petro.jpg', metres: 0.138, color: '#121529', start: 0.007, tint: [0.8, 0.8, 0.8] },
    bands: [{ from: -0.004, to: 0.007, color: '#d6d4ce' }],
    skin: '#a66b4c'
  }),
  // Uribe: traje gris carbón con el puño azul claro de la camisa, manos al aire
  Uribe: outfit({
    sleeve: { swatch: 'Uribe.jpg', metres: 0.119, color: '#2a2b2f', start: 0.012 },
    bands: [{ from: -0.004, to: 0.012, color: '#a9c1de' }],
    skin: '#c67a5b'
  }),
  // La garra: camiseta fucsia de manga corta (no llega al antebrazo): brazos flacos al aire, piel trigueña
  garra: outfit({
    sleeve: { swatch: 'garra.jpg', metres: 0.088, color: '#e8139c', start: NEVER },
    skin: '#b27c5f'
  }),
  // Bollo de yuca: camisa blanca del uniforme remangada bajo el codo, muñequera beige, piel morena oscura (la de sus
  // manos: la mediana de piel de la cabeza la aclara)
  bollo: outfit({
    sleeve: { swatch: 'bollo.jpg', metres: 0.09, color: '#f2eee9', start: 0.17 },
    bands: [{ from: 0.012, to: 0.042, color: '#cdb38a' }],
    skin: '#7d5c4f'
  }),
  // Neblina: manga verde oliva de la chaqueta hasta media altura del antebrazo (la mitad del antebrazo es piel en su
  // modelo) con el puño acanalado oscuro, guantes sin dedos negro verdoso (el pack los pinta enteros), piel clara
  neblina: outfit({
    sleeve: { swatch: 'neblina.jpg', metres: 0.088, color: '#5b5d4a', start: 0.165 },
    bands: [{ from: 0.142, to: 0.165, color: '#33352a' }],
    gloves: { color: '#34352f', fabric: true, end: 0.045 },
    skin: '#f2c6ab'
  }),
  // El Cuñado: camisa blanca de manga corta (no llega al antebrazo): brazos al aire, piel trigueña, manos al aire
  cunado: outfit({
    sleeve: { swatch: 'cunado.jpg', metres: 0.12, color: '#ecebe8', start: NEVER },
    skin: '#bf8c79'
  }),
  // La Maga: frac azul marino ceñido hasta la muñeca con un ribete dorado fino en el puño, guantes blancos, piel clara
  maga: outfit({
    sleeve: { swatch: 'maga.jpg', metres: 0.059, color: '#1f2540', start: 0.012 },
    bands: [{ from: 0.012, to: 0.024, color: '#b8954a' }],
    gloves: { color: '#d9d7dc', fabric: false },
    skin: '#edc2b7'
  }),
  // El Vago (esqueleto): los huesos del antebrazo al aire con un reloj oscuro en la muñeca, y la manga azul marino con su
  // puño acanalado cerca del codo (el gris es el chaleco, que no tapa los brazos)
  drifter: outfit({
    sleeve: { swatch: 'drifter.jpg', metres: 0.068, color: '#292d38', start: 0.172 },
    bands: [{ from: -0.018, to: 0.018, color: '#4a4740' }, { from: 0.145, to: 0.172, color: '#47423f' }],
    skin: '#b3a792'
  }),
  // El Pibe: camiseta amarilla de manga corta (no llega al antebrazo): brazos al aire, piel morena
  pibe: outfit({
    sleeve: { swatch: 'pibe.jpg', metres: 0.084, color: '#c6aa2c', start: NEVER },
    skin: '#9e7361'
  }),
  // La Exploradora: camisa verde oliva remangada a media altura del antebrazo, pulseras verde oliva en las dos muñecas,
  // manos al aire, piel clara
  scout: outfit({
    sleeve: { swatch: 'scout.jpg', metres: 0.126, color: '#4b4a38', start: 0.115 },
    bands: [{ from: -0.025, to: 0.015, color: '#5e5542' }],
    skin: '#edb3a0'
  }),
  // La Ejecutiva: saco negro hasta la muñeca con el puño blanco de la camisa, guantes oscuros
  ejecutiva: outfit({
    sleeve: { swatch: 'ejecutiva.jpg', metres: 0.09, color: '#212025', start: 0.008 },
    bands: [{ from: -0.004, to: 0.008, color: '#e6e4e0' }],
    gloves: { color: '#564b47', fabric: false },
    skin: '#e8c4b4'
  }),
  // La Novia: manga blanca hasta la muñeca y manos blancas como el vestido
  novia: outfit({
    sleeve: { swatch: 'novia.jpg', metres: 0.077, color: '#d9d8d5', start: 0 },
    skin: '#d7d6d3'
  }),
  // La Operadora: manga táctica negra hasta la muñeca y guantes negros, piel clara
  operadora: outfit({
    sleeve: { swatch: 'operadora.jpg', metres: 0.064, color: '#3a3b3b', start: 0 },
    gloves: { color: '#2c2c2e', fabric: false },
    skin: '#eec8bb'
  })
});

/**
 * Personaje cuya ropa lleva la primera persona: el de su cuerpo en tercera persona (characterModels.resolveCharacterId:
 * el elegido, o con 'auto' el uniforme del Ejército que le toca por su color). `loaded` = variantes cargadas
 * (soldierAvatar.soldierCharacterId ya lo resuelve con las de verdad).
 * @param {string} character id de shared/loadout.js
 * @param {number} colorIdx color del jugador en la sala
 * @param {ArrayLike<boolean> | null} [loaded]
 */
export function resolveOutfitCharacter(character, colorIdx = 0, loaded = null) {
  return resolveCharacterId(character, colorIdx, loaded);
}

// ---------------------------------------------------------------------------------------------------------------
// Texturas (máscaras por archivo y muestras de tela por personaje, cargadas una vez)
// ---------------------------------------------------------------------------------------------------------------

/** Carga de imágenes: TextureLoader en el navegador (las pruebas la cambian). @type {(url: string, onLoad: (t: THREE.Texture) => void) => THREE.Texture} */
let _load = (url, onLoad) => {
  const loader = new THREE.TextureLoader();
  return loader.load(url, onLoad, undefined, (err) => console.warn('[fpArmsOutfit] no se pudo cargar', url, err?.message || err));
};
/** Para las pruebas: cambia cómo se cargan las imágenes. */
export function setOutfitTextureLoader(fn) {
  _load = fn;
}

/** Textura blanca de 1 px (la tela mientras carga su muestra: se tiñe con el color mediano). */
const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;
WHITE.name = 'fp_outfit_white';

/**
 * archivo -> { texture, ready, users }. users = uniformes de los materiales creados ANTES de que cargara (se encienden al
 * cargar y la lista se vacía; los creados después nacen encendidos): no crece con los rigs que se construyen y liberan.
 */
const _masks = new Map();
function maskTexture(file) {
  let e = _masks.get(file);
  if (e) return e;
  e = { texture: null, ready: false, users: new Set() };
  _masks.set(file, e);
  const entry = e;
  e.texture = _load(OUTFIT_BASE + file, () => {
    entry.ready = true;
    for (const u of entry.users) u.fpoOn.value = 1;
    entry.users.clear();
  });
  // Datos (no color): sin conversión de espacio de color; UV de glTF (sin voltear, como el atlas del pack)
  e.texture.colorSpace = THREE.NoColorSpace;
  e.texture.flipY = false;
  sharpenTexture(e.texture); // la máscara se lee sobre el antebrazo de canto, como el color del pack
  e.texture.name = `fp_outfit_${file}`;
  return e;
}

/** Empieza a cargar las máscaras de todos los packs (con la precarga de los GLB en la sala, fpPackRig.prefetchFpFiles). */
export function preloadArmsOutfitMasks() {
  for (const spec of Object.values(PACK_MASKS)) maskTexture(spec.mask);
}

/** id -> textura de su muestra de tela */
const _fabrics = new Map();

// ---------------------------------------------------------------------------------------------------------------
// Uniformes compartidos (el personaje) y retoque del shader
// ---------------------------------------------------------------------------------------------------------------

const SHARED = {
  fpoEnabled: { value: 0 },
  fpoFabric: { value: WHITE },
  fpoFabricTint: { value: new THREE.Color(1, 1, 1) },
  fpoSwatchM: { value: 0.12 },
  fpoSkin: { value: new THREE.Color() },
  // rgb = color del guante, a = lleva guantes
  fpoGlove: { value: new THREE.Vector4(0, 0, 0, 0) },
  // Hasta dónde llega el guante por el antebrazo (m desde la muñeca)
  fpoGloveEnd: { value: NEVER },
  // rgb = multiplicador de la tela para el guante camuflado, a = 1 si el guante es de la tela
  fpoGloveFabric: { value: new THREE.Vector4(1, 1, 1, 0) },
  fpoSleeveStart: { value: 0 },
  // Dos franjas: (desde, hasta) m desde la muñeca
  fpoBand: { value: new THREE.Vector4(NEVER, NEVER, NEVER, NEVER) },
  fpoBandColor: { value: new THREE.Color() },
  fpoBand2Color: { value: new THREE.Color() }
};

const f3 = (x) => x.toFixed(3);
const OUTFIT_PARS = `
uniform sampler2D fpoMask;
uniform sampler2D fpoFabric;
uniform float fpoOn;
uniform float fpoEnabled;
uniform float fpoDensity;
uniform float fpoSwatchM;
uniform vec3 fpoFabricTint;
uniform vec3 fpoSkin;
uniform vec4 fpoGlove;
uniform vec4 fpoGloveFabric;
uniform float fpoGloveEnd;
uniform float fpoSleeveStart;
uniform vec4 fpoBand;
uniform vec3 fpoBandColor;
uniform vec3 fpoBand2Color;
float fpoBandW(float d, float a, float b) {
  return smoothstep(a - 0.003, a + 0.003, d) * (1.0 - smoothstep(b - 0.003, b + 0.003, d));
}
`;
// Después de leer el color del pack (lineal): el del personaje con el detalle del original. La luz del original se mide
// en la textura sola (sin el color del material, p. ej. 0.49 en la mano del M4), igual que tools/build_fp_outfits.mjs.
const OUTFIT_FRAGMENT = `#include <map_fragment>
float fpoFlat = 0.0;
if (fpoOn * fpoEnabled > 0.5) {
  vec3 fpoM = texture2D(fpoMask, vMapUv).rgb;
  float fpoD = (fpoM.r - 0.5) * ${f3(WRIST_RANGE_M)};
  float fpoL = dot(diffuseColor.rgb / max(diffuse, vec3(0.001)), vec3(0.2126, 0.7152, 0.0722));
  float fpoDetail = clamp(fpoL / max(fpoM.b * fpoM.b, 0.002), 0.45, 1.7);
  vec3 fpoFab = texture2D(fpoFabric, vMapUv / max(fpoDensity * fpoSwatchM, 0.001)).rgb * fpoFabricTint;
  float fpoSl = smoothstep(fpoSleeveStart - 0.004, fpoSleeveStart + 0.004, fpoD);
  float fpoBd = fpoBandW(fpoD, fpoBand.x, fpoBand.y);
  float fpoBd2 = fpoBandW(fpoD, fpoBand.z, fpoBand.w);
  vec3 fpoGloveCol = mix(fpoGlove.rgb, fpoFab * fpoGloveFabric.rgb, fpoGloveFabric.a);
  float fpoGl = fpoGlove.a * (1.0 - smoothstep(fpoGloveEnd - 0.004, fpoGloveEnd + 0.004, fpoD));
  vec3 fpoCol = mix(fpoSkin, fpoGloveCol, fpoM.g * fpoGl);
  fpoCol = mix(fpoCol, fpoBandColor, fpoBd);
  fpoCol = mix(fpoCol, fpoFab, fpoSl);
  fpoCol = mix(fpoCol, fpoBand2Color, fpoBd2);
  // Piel pintada sobre guante o tela del pack: menos de su detalle y de su relieve (las costuras del guante y las
  // arrugas de la manga no son de una mano ni de un brazo)
  float fpoBareCloth = fpoM.g * (1.0 - fpoGl) * (1.0 - fpoSl) * (1.0 - fpoBd);
  diffuseColor.rgb = fpoCol * mix(1.0, fpoDetail, 1.0 - 0.85 * fpoBareCloth);
  fpoFlat = 0.75 * fpoBareCloth;
}`;
// Después del relieve del pack: más liso donde la piel quedó sobre guante o tela
const OUTFIT_NORMAL = `#include <normal_fragment_maps>
normal = normalize(mix(normal, nonPerturbedNormal, fpoFlat));`;

/**
 * Retoque del shader estándar (onBeforeCompile; `this` = el material). Uniformes del personaje compartidos y los del
 * pack del material.
 * @this {THREE.Material}
 * @param {{ uniforms: Record<string, any>, fragmentShader: string }} shader
 */
export function patchOutfitShader(shader) {
  Object.assign(shader.uniforms, SHARED, this.userData.fpOutfit);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>${OUTFIT_PARS}`)
    .replace('#include <map_fragment>', OUTFIT_FRAGMENT)
    .replace('#include <normal_fragment_maps>', OUTFIT_NORMAL);
}
const outfitKey = () => 'fp_arms_outfit_v3';

/**
 * Pone la ropa del personaje en un material de brazos de un pack (una vez, al crearlo: fpPackRig.armMaterial). Sin
 * máscara para ese material (o sin mapa de color) se queda como el del pack.
 * @param {THREE.MeshStandardMaterial} m material de primera persona de los brazos
 * @param {string} pack clave del pack (ranura en packs.json, o 'arms' para arms.glb)
 * @param {string} name nombre del material en el GLB
 * @returns {THREE.MeshStandardMaterial} el mismo material
 */
export function armsOutfitMaterial(m, pack, name) {
  const spec = PACK_MASKS[`${pack}/${name}`];
  if (!spec || !m.map) return m;
  const mask = maskTexture(spec.mask);
  const u = { fpoMask: { value: mask.texture }, fpoOn: { value: mask.ready ? 1 : 0 }, fpoDensity: { value: spec.density } };
  if (!mask.ready) {
    mask.users.add(u);
    m.addEventListener('dispose', () => mask.users.delete(u));
  }
  m.userData.fpOutfit = u;
  m.onBeforeCompile = patchOutfitShader;
  m.customProgramCacheKey = outfitKey;
  return m;
}

/**
 * Máscara de la ropa de un material de brazos (o null): para subirla a la GPU con las demás texturas del rig mientras
 * se construye (FpPackRig.textures, viewmodel.ensurePackArms) y no en su primer dibujo. Compartida: no se libera con el
 * rig.
 * @param {THREE.Material} m
 */
export const outfitMaskOf = (m) => m.userData?.fpOutfit?.fpoMask.value ?? null;

/** Texturas pedidas que aún no cargaron (máscaras y muestras de tela): para que el arnés espere. */
export function armsOutfitPending() {
  let n = 0;
  for (const e of _masks.values()) if (!e.ready) n++;
  for (const t of _fabrics.values()) if (!t.userData.ready) n++;
  return n;
}

let _current = null;
/** Personaje cuya ropa llevan los brazos (resuelto), o null si aún no se eligió (brazos del pack tal cual). */
export const currentArmsOutfit = () => _current;

const _c = new THREE.Color();
const _c2 = new THREE.Color();

/**
 * Ropa de los brazos de primera persona: la del personaje elegido (al aparecer, controller.spawnAvatar, con el
 * personaje que lleva su cuerpo: soldierAvatar.soldierCharacterId). Solo cambia uniformes compartidos (sin
 * recompilar); la muestra de tela se carga la primera vez (mientras, su color mediano). Empieza también a cargar las
 * máscaras de todos los packs (si la precarga de la sala no lo hizo ya).
 * @param {string | null} character id de shared/loadout.js ('auto' = según el color; null = los brazos del pack tal cual)
 * @param {number} colorIdx
 * @returns {string | null} el personaje resuelto
 */
export function setArmsOutfit(character, colorIdx = 0) {
  if (character === null) {
    // Sin personaje: los brazos del pack tal cual (para comparar en el arnés)
    _current = null;
    SHARED.fpoEnabled.value = 0;
    return null;
  }
  const id = resolveOutfitCharacter(character, colorIdx);
  const o = OUTFITS[id];
  _current = id;
  SHARED.fpoEnabled.value = 1;
  SHARED.fpoSkin.value.set(o.skin);
  if (o.gloves) {
    _c.set(o.gloves.color);
    SHARED.fpoGlove.value.set(_c.r, _c.g, _c.b, 1);
    // Guante camuflado: la tela de la manga por (color del guante / color mediano de la manga), canal a canal (lineal)
    _c2.set(o.sleeve.color);
    if (o.gloves.fabric) SHARED.fpoGloveFabric.value.set(_c.r / Math.max(_c2.r, 1e-3), _c.g / Math.max(_c2.g, 1e-3), _c.b / Math.max(_c2.b, 1e-3), 1);
    else SHARED.fpoGloveFabric.value.set(1, 1, 1, 0);
  } else {
    SHARED.fpoGlove.value.set(0, 0, 0, 0);
    SHARED.fpoGloveFabric.value.set(1, 1, 1, 0);
  }
  SHARED.fpoGloveEnd.value = o.gloves?.end ?? NEVER;
  SHARED.fpoSleeveStart.value = o.sleeve.start;
  SHARED.fpoSwatchM.value = o.sleeve.metres;
  const [b1, b2] = o.bands;
  SHARED.fpoBand.value.set(b1?.from ?? NEVER, b1?.to ?? NEVER, b2?.from ?? NEVER, b2?.to ?? NEVER);
  if (b1) SHARED.fpoBandColor.value.set(b1.color);
  if (b2) SHARED.fpoBand2Color.value.set(b2.color);
  // Tela: su muestra si ya cargó (por su tinte); si no, blanco teñido de su color mediano hasta que cargue
  const fabric = _fabrics.get(id);
  const applyFabric = (tex) => {
    if (_current !== id) return;
    SHARED.fpoFabric.value = tex;
    SHARED.fpoFabricTint.value.setRGB(...o.sleeve.tint);
  };
  if (fabric?.userData.ready) applyFabric(fabric);
  else {
    SHARED.fpoFabric.value = WHITE;
    SHARED.fpoFabricTint.value.set(o.sleeve.color);
    SHARED.fpoFabricTint.value.r *= o.sleeve.tint[0];
    SHARED.fpoFabricTint.value.g *= o.sleeve.tint[1];
    SHARED.fpoFabricTint.value.b *= o.sleeve.tint[2];
    if (!fabric) {
      const tex = _load(OUTFIT_BASE + o.sleeve.swatch, (t) => {
        t.userData.ready = true;
        applyFabric(t);
      });
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
      sharpenTexture(tex);
      tex.name = `fp_outfit_${id}`;
      _fabrics.set(id, tex);
    }
  }
  preloadArmsOutfitMasks();
  return id;
}
