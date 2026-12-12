// client/js/world/terrainPbr.js
// Terreno realista (por defecto; ?toon en la URL vuelve al de antes): el terreno pasa de material toon a PBR
// (MeshStandardMaterial) con color, relieve (normal), rugosidad y oclusión de cada capa del suelo.
//
// - Mismas capas, pesos por vértice (splatA/splatB) y coordenadas de mundo que terrainSplat.js, y la misma mezcla de
//   color (el pasto conserva el tono del mapa), para comparar solo el cambio de material.
// - 7 capas × 3 mapas = 21 texturas: más de las 16 que admite un shader de WebGL. Van en tres texturas en arreglo
//   (sampler2DArray, una capa por suelo): color, normal y ORM (R = oclusión, G = rugosidad).
// - Como en terrainSplat.js, cada píxel solo lee las capas con peso (casi siempre una o dos).
// - En la GPU van comprimidas (tools/build_terrain_pbr_bc.py): color en BC1/DXT1 sRGB y normal/ORM en BC5/RGTC2,
//   ~9 MB de memoria de video en vez de ~84 MB en RGBA. La Z de la normal se reconstruye aquí (BC5 guarda X e Y).
//   Sin esas extensiones (móviles) se usan los JPEG a 512 px (~20 MB con mipmaps).
// Texturas: tools/build_terrain_pbr.py (sets CC0 de ambientCG) en client/assets/textures/terrain_pbr/.

import { assetUrl } from '../core/assetUrl.js';
import * as THREE from 'three';
import { injectSplatVertex, SPLAT_FRAGMENT_COMMON } from './terrainSplat.js';

const BASE = assetUrl('/assets/textures/terrain_pbr/');
/** Orden = índice de capa en los arreglos (igual que en tools/build_terrain_pbr.py). Tamaño de la tesela en metros. */
export const TERRAIN_PBR_LAYERS = Object.freeze([
  { name: 'cobble', tile: 3.2 },
  { name: 'trail', tile: 4.5 },
  { name: 'sand', tile: 4.0 },
  { name: 'riverbed', tile: 3.0 },
  { name: 'rock', tile: 7.0 },
  { name: 'soil', tile: 4.0 },
  { name: 'grass', tile: 3.5 }
]);

/**
 * ¿Terreno PBR? Sí por defecto, salvo en calidad mínima (equipos muy modestos: el sombreado de 3 arreglos de texturas
 * por capa en cada píxel del suelo; con el toon el suelo pesa bastante menos). ?toon o ?pbr=0 vuelven al toon y ?pbr
 * lo fuerza (comparar, o GPU con poca memoria).
 * @param {string} [search]
 * @param {string} [qualityId] preset de calidad activo (core/quality.js)
 */
export function isTerrainPbrEnabled(search = globalThis.location?.search ?? '', qualityId = '') {
  const q = new URLSearchParams(search);
  if (q.has('toon') || q.get('pbr') === '0') return false;
  if (q.has('pbr')) return true;
  return qualityId !== 'minima';
}

let _arrays = null;
/** Cómo se cargó (para medir): 'bc' (comprimidas) o 'jpeg' */
export let terrainPbrSource = null;

/** Formatos del archivo .bc.gz (ver tools/build_terrain_pbr_bc.py) */
const BC_FORMATS = { 1: { format: THREE.RGB_S3TC_DXT1_Format, blockBytes: 8 }, 5: { format: THREE.RED_GREEN_RGTC2_Format, blockBytes: 16 } };

/**
 * Lee un arreglo comprimido (.bc.gz): cabecera 'CSBC' y, por nivel, los bloques de cada capa seguidos.
 * @param {ArrayBuffer} buf  ya descomprimido
 */
export function parseBcArray(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  const [version, code, width, height, layers, levels] = [4, 8, 12, 16, 20, 24].map((o) => dv.getUint32(o, true));
  const fmt = BC_FORMATS[code];
  if (magic !== 'CSBC' || version !== 1 || !fmt) throw new Error(`arreglo comprimido no válido (${magic} v${version} f${code})`);
  const mipmaps = [];
  let off = 32;
  for (let lv = 0; lv < levels; lv++) {
    const w = Math.max(1, width >> lv);
    const h = Math.max(1, height >> lv);
    const bytes = Math.ceil(w / 4) * Math.ceil(h / 4) * fmt.blockBytes * layers;
    if (off + bytes > buf.byteLength) throw new Error('arreglo comprimido truncado');
    mipmaps.push({ data: new Uint8Array(buf, off, bytes), width: w, height: h });
    off += bytes;
  }
  return { mipmaps, width, height, layers, format: fmt.format };
}

async function loadBcArray(kind, srgb) {
  const res = await fetch(`${BASE}terrain_${kind}.bc.gz`);
  if (!res.ok) throw new Error(`terrain_${kind}.bc.gz: HTTP ${res.status}`);
  const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const a = parseBcArray(buf);
  const tex = new THREE.CompressedArrayTexture(a.mipmaps, a.width, a.height, a.layers, a.format);
  return finishTexture(tex, srgb, false);
}

function finishTexture(tex, srgb, generateMipmaps) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = generateMipmaps;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** ¿La GPU lee BC1 sRGB y BC5 en arreglos? (escritorio sí; la mayoría de móviles no) */
function supportsBc(renderer) {
  const ext = renderer?.extensions;
  return Boolean(ext?.has('WEBGL_compressed_texture_s3tc') && ext.has('WEBGL_compressed_texture_s3tc_srgb') && ext.has('EXT_texture_compression_rgtc'));
}

/**
 * Tras subir una textura, sus datos en memoria sobran (10 MB comprimidas; 22 MB en un teléfono). Se sueltan y, si el contexto
 * WebGL se pierde y vuelve, restoreTerrainPbr los vuelve a leer.
 */
function releaseAfterUpload(tex) {
  tex.onUpdate = () => {
    tex.onUpdate = null;
    if (tex.isCompressedArrayTexture) for (const m of tex.mipmaps) m.data = EMPTY;
    else tex.image.data = EMPTY;
    _releasedTextures.add(tex);
  };
}
const EMPTY = new Uint8Array(0);
const _releasedTextures = new Set();

/** Contexto WebGL recuperado: vuelve a leer las texturas que soltaron sus datos. */
export async function restoreTerrainPbr() {
  if (!_arrays || !_releasedTextures.size) return;
  const fn = terrainPbrSource === 'bc' ? loadBcArray : loadJpegArray;
  await Promise.all(Object.entries(_arrays).map(async ([kind, tex]) => {
    if (!_releasedTextures.delete(tex)) return;
    const fresh = await fn(kind, kind === 'albedo');
    tex.mipmaps = fresh.mipmaps;
    tex.image = fresh.image;
    releaseAfterUpload(tex);
    tex.needsUpdate = true;
  }));
}

async function loadBitmap(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  // Sin conversión de espacio de color (normales y ORM son datos) y con la fila de abajo primero, como flipY en three
  return createImageBitmap(await res.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

/**
 * Respaldo sin compresión de GPU: textura en arreglo desde los JPEG, a lo sumo 512 px por capa. Normal y ORM, con solo los dos
 * canales que lee el shader: ~20 MB de memoria de video en vez de ~29.
 */
async function loadJpegArray(suffix, srgb) {
  const bitmaps = await Promise.all(TERRAIN_PBR_LAYERS.map((l) => loadBitmap(`${BASE}${l.name}_${suffix}.jpg`)));
  const size = Math.min(512, bitmaps[0].width);
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  const channels = srgb ? 4 : 2;
  const layerBytes = size * size * channels;
  const data = new Uint8Array(layerBytes * bitmaps.length);
  bitmaps.forEach((bmp, i) => {
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(bmp, 0, 0, size, size);
    const px = ctx.getImageData(0, 0, size, size).data;
    if (channels === 4) data.set(px, i * layerBytes);
    else {
      for (let k = 0, o = i * layerBytes; k < px.length; k += 4) {
        data[o++] = px[k];
        data[o++] = px[k + 1];
      }
    }
    bmp.close();
  });
  const tex = new THREE.DataArrayTexture(data, size, size, bitmaps.length);
  tex.format = srgb ? THREE.RGBAFormat : THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  return finishTexture(tex, srgb, true);
}

/**
 * Carga los tres arreglos (una vez): comprimidos si la GPU los lee, si no los JPEG. Con ?toon o si todo falla, null:
 * el terreno sigue con el material toon (también en calidad mínima: isTerrainPbrEnabled).
 * @param {THREE.WebGLRenderer} renderer  para saber qué formatos comprimidos admite la GPU
 * @param {string} [qualityId] preset de calidad con el que arranca el juego
 */
export async function preloadTerrainPbr(renderer, qualityId = '') {
  if (!isTerrainPbrEnabled(undefined, qualityId)) return null;
  if (_arrays) return _arrays;
  const load = async (fn, source) => {
    const [albedo, normal, orm] = await Promise.all([fn('albedo', true), fn('normal', false), fn('orm', false)]);
    _arrays = { albedo, normal, orm };
    for (const tex of [albedo, normal, orm]) releaseAfterUpload(tex);
    terrainPbrSource = source;
  };
  try {
    if (supportsBc(renderer) && typeof DecompressionStream === 'function') {
      try {
        await load(loadBcArray, 'bc');
        return _arrays;
      } catch (err) {
        console.warn('[terreno PBR] sin texturas comprimidas, se usan los JPEG:', err?.message || err);
      }
    }
    await load(loadJpegArray, 'jpeg');
  } catch (err) {
    console.warn('[terreno PBR] no se pudo cargar, sigue el terreno toon:', err?.message || err);
    _arrays = null;
  }
  return _arrays;
}

/** Ya cargado (para que terrain.js elija el material sin esperar). */
export function terrainPbrReady() {
  return Boolean(_arrays);
}

const FRAG_COMMON = `
uniform sampler2DArray tPbrAlbedo;
uniform sampler2DArray tPbrNormal;
uniform sampler2DArray tPbrOrm;
uniform float uPbrTile[7];
uniform float uPbrNormalScale;
uniform float uPbrAoStrength;
uniform float uPbrBrightness;
uniform vec2 uPbrNormalFade;
${SPLAT_FRAGMENT_COMMON}
// Suma ponderada de una capa (color, normal en espacio tangente y ORM). Derivadas explícitas: saltar capas sin peso
// no rompe el mipmap.
void pbrLayer(int i, float w, vec2 dx, vec2 dy, inout vec3 col, inout vec3 nrm, inout vec2 orm) {
  float t = uPbrTile[i];
  vec3 uv = vec3(vSplatXZ * t, float(i));
  col += textureGrad(tPbrAlbedo, uv, dx * t, dy * t).rgb * w;
  // Solo X e Y (BC5 no guarda Z): Z sale de que la normal mide 1
  vec2 nxy = textureGrad(tPbrNormal, uv, dx * t, dy * t).rg * 2.0 - 1.0;
  nrm += vec3(nxy, sqrt(max(1.0 - dot(nxy, nxy), 0.0))) * w;
  orm += textureGrad(tPbrOrm, uv, dx * t, dy * t).rg * w;
}
`;

/**
 * Convierte un MeshStandardMaterial con colores por vértice en el material PBR del terreno.
 * @param {THREE.MeshStandardMaterial} material
 * @returns {boolean} false si las texturas no están cargadas
 */
export function applyTerrainPbr(material) {
  const t = _arrays;
  if (!t) return false;
  const uniforms = {
    tPbrAlbedo: { value: t.albedo },
    tPbrNormal: { value: t.normal },
    tPbrOrm: { value: t.orm },
    uPbrTile: { value: TERRAIN_PBR_LAYERS.map((l) => 1 / l.tile) },
    uPbrNormalScale: { value: 1.0 },
    uPbrAoStrength: { value: 1.0 },
    // Sin la rampa toon el suelo quedaba ~10 % más oscuro que el resto del mundo (medido en 7 vistas)
    uPbrBrightness: { value: 1.12 },
    // Relieve pleno hasta 12 m y 25 % desde 70 m: de lejos el mapa de normales solo parpadeaba (puntos blancos en el pasto)
    uPbrNormalFade: { value: new THREE.Vector2(12, 70) }
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    injectSplatVertex(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_COMMON}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  // Capas con peso: color (sin el pasto), normal y ORM (con el pasto)
  vec2 pbrDx = dFdx(vSplatXZ);
  vec2 pbrDy = dFdy(vSplatXZ);
  const float PBR_MIN = 0.004;
  vec3 pbrCol = vec3(0.0);
  vec3 pbrN = vec3(0.0);
  vec2 pbrOrm = vec2(0.0);
  if (vSplatA.x > PBR_MIN) pbrLayer(0, vSplatA.x, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  if (vSplatA.y > PBR_MIN) pbrLayer(1, vSplatA.y, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  if (vSplatA.z > PBR_MIN) pbrLayer(2, vSplatA.z, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  if (vSplatA.w > PBR_MIN) pbrLayer(3, vSplatA.w, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  if (vSplatB.x > PBR_MIN) pbrLayer(4, vSplatB.x, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  if (vSplatB.y > PBR_MIN) pbrLayer(5, vSplatB.y, pbrDx, pbrDy, pbrCol, pbrN, pbrOrm);
  float pbrW = vSplatA.x + vSplatA.y + vSplatA.z + vSplatA.w + vSplatB.x + vSplatB.y;
  if (pbrW > 0.002) diffuseColor.rgb = mix(diffuseColor.rgb, pbrCol / pbrW * 1.08, clamp(pbrW, 0.0, 1.0) * 0.9);
  // Pasto: su textura sobre el tono del mapa (splatGrassTint, el mismo que el terreno toon)
  if (vSplatB.z > PBR_MIN) {
    vec3 gCol = vec3(0.0);
    pbrLayer(6, vSplatB.z, pbrDx, pbrDy, gCol, pbrN, pbrOrm);
    diffuseColor.rgb = mix(diffuseColor.rgb, splatGrassTint(diffuseColor.rgb, gCol / vSplatB.z), vSplatB.z);
  }
  // Pesos que suman más de 1: se normalizan. Menos de 1 (poca capa): el resto es suelo plano, rugoso y sin oclusión
  float pbrTot = pbrW + vSplatB.z;
  if (pbrTot > 1.0) {
    pbrN /= pbrTot;
    pbrOrm /= pbrTot;
  } else {
    pbrN += vec3(0.0, 0.0, 1.0) * (1.0 - pbrTot);
    pbrOrm += vec2(1.0, 0.95) * (1.0 - pbrTot);
  }
  // Un poco de la oclusión en el color: las grietas se leen también al sol
  diffuseColor.rgb *= mix(1.0, pbrOrm.x, 0.45 * uPbrAoStrength) * uPbrBrightness;`
      )
      // Suelo: nunca brillante (los JPEG de rugosidad bajan a ~0,3 en algunas piedras y daban destellos)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(roughness * pbrOrm.y, 0.6, 1.0);')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
  {
    // Tangentes de la proyección en XZ (u = x, v = z), en espacio de vista
    vec3 tv = (viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz;
    vec3 bv = (viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz;
    vec3 T = normalize(tv - normal * dot(normal, tv));
    vec3 B = normalize(bv - normal * dot(normal, bv));
    float pbrFade = mix(1.0, 0.25, smoothstep(uPbrNormalFade.x, uPbrNormalFade.y, length(vViewPosition)));
    vec3 nTs = normalize(vec3(pbrN.xy * uPbrNormalScale * pbrFade, max(pbrN.z, 0.05)));
    normal = normalize(T * nTs.x + B * nTs.y + normal * nTs.z);
  }`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
  {
    float pbrAo = mix(1.0, pbrOrm.x, uPbrAoStrength);
    reflectedLight.indirectDiffuse *= pbrAo;
    reflectedLight.indirectSpecular *= pbrAo;
  }`
      );
  };
  material.customProgramCacheKey = () => 'terrain-pbr-v3';
  material.needsUpdate = true;
  return true;
}
