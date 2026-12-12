// client/js/core/textureBudget.js
// Tamaño máximo de las texturas al cargarlas (calidad «movil», core/quality.js). Un teléfono cierra la pestaña por encima
// de ~1-1.5 GB y en él la GPU comparte la RAM: cada textura de 1024² son ~5.3 MB con sus mipmaps y en la partida hay
// cientos. En la pantalla de un teléfono, con la escena a ~800×350 px, las del mundo (edificaciones, vegetación,
// vehículos, fauna) no se distinguen a 512 px, ni los cuerpos de los personajes (un soldado ocupa como mucho un tercio del
// alto de la pantalla; son 20 cuerpos cargados a la vez); lo que se ve de cerca (armas y brazos de primera persona, el
// terreno a los pies, los atlas de puertas y ventanas) se queda en 1024. En el escritorio no hay límite (nada cambia).
// Se reduce una vez, al cargar, antes de subirla a la GPU: createImageBitmap con resizeWidth/Height (o un lienzo 2D
// donde no existe, p. ej. Safari antiguo).

/** Carpetas de modelos (relativas a assets/models/) que solo se ven a distancia de mundo. */
const WORLD_PREFIXES = Object.freeze(['structures/', 'destructible/', 'nature/', 'vehicles/', 'wildlife/', 'furniture/', 'props/', 'paths/']);

/** Cuerpos de los personajes (tercera persona, la sala y los retratos; los brazos de primera persona usan sus muestras). */
const BODY_PREFIX = 'characters/';

/** @type {{ max: number, world: number, body: number } | null} */
let _limits = null;
let _cheap = false;
/** ¿Materiales baratos (teléfono)? Las edificaciones van sin mapas de relieve ni rugosidad: ni se suben a la GPU. */
export const usesCheapMaterials = () => _cheap;

/**
 * Límites de la calidad activa (al arrancar, antes de cargar nada). Sin límites en el preset: sin cambios.
 * @param {{ maxTextureSize?: number, worldTextureSize?: number, bodyTextureSize?: number, cheapMaterials?: boolean } | null} preset
 */
export function setTextureLimits(preset) {
  _cheap = Boolean(preset?.cheapMaterials);
  const max = Number(preset?.maxTextureSize) || 0;
  const within = (v) => (Number(v) > 0 ? Math.min(Number(v), max) : max);
  _limits = max > 0 ? { max, world: within(preset?.worldTextureSize), body: within(preset?.bodyTextureSize) } : null;
}

/**
 * Lado máximo para las texturas de un modelo (null = sin límite).
 * @param {string} [url] ruta relativa a assets/models/ (p. ej. 'structures/casa.glb'); sin ruta, el límite general
 * @returns {number | null}
 */
export function textureLimitFor(url = '') {
  if (!_limits) return null;
  if (url.startsWith(BODY_PREFIX)) return _limits.body;
  return WORLD_PREFIXES.some((p) => url.startsWith(p)) ? _limits.world : _limits.max;
}

/**
 * Tamaño dentro de `limit` con la misma proporción (null si ya cabe). Pura: la usan las pruebas.
 * @param {number} width
 * @param {number} height
 * @param {number | null} limit
 * @returns {{ width: number, height: number } | null}
 */
export function fittedSize(width, height, limit) {
  if (!limit || !(width > 0) || !(height > 0)) return null;
  const big = Math.max(width, height);
  if (big <= limit) return null;
  const k = limit / big;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * Imagen reducida a `size` (ImageBitmap si el navegador sabe reducir con createImageBitmap; si no, un lienzo).
 * @param {any} image
 * @param {{ width: number, height: number }} size
 */
async function resizeImage(image, size) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(image, {
        resizeWidth: size.width,
        resizeHeight: size.height,
        resizeQuality: 'high',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none'
      });
      // Un navegador que no conoce resizeWidth devuelve la imagen entera: se pasa al lienzo
      if (bmp.width === size.width && bmp.height === size.height) return bmp;
      bmp.close?.();
    } catch {
      /* sin createImageBitmap con opciones: lienzo */
    }
  }
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.drawImage(image, 0, 0, size.width, size.height);
  return canvas;
}

/**
 * La imagen dentro de `limit` (la misma si ya cabe o no se puede reducir). Cierra el ImageBitmap original si lo reduce.
 * @param {any} image
 * @param {number | null} limit
 */
export async function fitImageToLimit(image, limit) {
  const size = image && fittedSize(image.width, image.height, limit);
  if (!size) return image;
  const small = await resizeImage(image, size);
  if (!small) return image;
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
  return small;
}

/**
 * Reduce la imagen de una textura (todavía sin subir) a `limit` px de lado. Cierra el ImageBitmap original.
 * @param {any} texture THREE.Texture
 * @param {number | null} limit
 * @returns {Promise<boolean>} si se redujo
 */
export async function shrinkTexture(texture, limit) {
  const image = texture?.image;
  const size = image && fittedSize(image.width, image.height, limit);
  if (!size) return false;
  const small = await resizeImage(image, size);
  if (!small) return false;
  if (texture.image === image) {
    texture.image = small;
    if (texture.version > 0) texture.needsUpdate = true; // ya marcada para subir (TextureLoader): con la imagen nueva
  }
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
  return true;
}

/** Huecos de textura de los materiales (los de MeshStandardMaterial, toon y básicos). */
const MAP_SLOTS = Object.freeze(['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'specularMap', 'lightMap']);

/**
 * Reduce todas las texturas de un GLB recién cargado (cada imagen una vez, aunque la compartan varias texturas).
 * @param {{ scene: any }} gltf
 * @param {number | null} limit
 * @returns {Promise<number>} imágenes reducidas
 */
export async function shrinkGltfTextures(gltf, limit) {
  if (!limit || !gltf?.scene) return 0;
  /** imagen → texturas que la usan */
  const byImage = new Map();
  gltf.scene.traverse((o) => {
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const slot of MAP_SLOTS) {
        const t = m[slot];
        if (!t?.isTexture || !t.image) continue;
        const list = byImage.get(t.image) || [];
        if (!list.includes(t)) list.push(t);
        byImage.set(t.image, list);
      }
    }
  });
  let n = 0;
  for (const [image, textures] of byImage) {
    const [first, ...rest] = textures;
    if (!(await shrinkTexture(first, limit))) continue;
    // Las demás texturas sobre la misma imagen (mismo Source en three: ya ven la nueva; si no, se les pone)
    for (const t of rest) if (t.image === image) t.image = first.image;
    n++;
  }
  return n;
}
