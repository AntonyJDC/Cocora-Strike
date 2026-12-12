// test/fpNitidez.test.js
// Tarea 9: nitidez del arma, las miras y los brazos en primera persona en todas las calidades.
//  - Filtrado anisótropo en TODAS las texturas que se ven en la mano (packs, armas del arsenal, miras, brazos y su ropa):
//    las caras del arma se ven muy de canto (el lomo del cajón al apuntar) y sin él la textura se emborrona.
//  - Calidad baja/mínima (lowDetail): sin el mapa de entorno (textura) pero con el mismo cielo y cajas de luz calculados
//    en el shader (fpSkyRadiance), así el metal no se queda negro y plano y el arma se ve igual que en media/alta.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

register(new URL('../tools/perf/loader.mjs', import.meta.url).href);
const fp = await import('../client/js/player/fpWeaponMaterial.js');
const { FP_TEXTURE_ANISOTROPY, sharpenTexture } = await import('../client/js/core/textureSharpness.js');
const { armMaterial } = await import('../client/js/player/fpPackRig.js');
const { glbFinishMaterial } = await import('../client/js/player/opticModels.js');
const { QUALITY_PRESETS, budgetedPreset, canvasPixelRatioFor, liveCanvasSettings } = await import('../client/js/core/quality.js');
const { setOutfitTextureLoader } = await import('../client/js/player/fpArmsOutfit.js');
// En Node no hay imágenes: las máscaras de la ropa de los brazos son texturas vacías
setOutfitTextureLoader(() => new THREE.Texture());

const tex = (anisotropy = 1) => Object.assign(new THREE.Texture(), { anisotropy });

test('anisotropía: nivel de primera persona, nunca baja una textura que ya tenga más', () => {
  assert.ok(FP_TEXTURE_ANISOTROPY >= 8, 'las caras de canto del arma necesitan al menos 8 muestras');
  assert.equal(sharpenTexture(tex(1)).anisotropy, FP_TEXTURE_ANISOTROPY);
  assert.equal(sharpenTexture(tex(4)).anisotropy, FP_TEXTURE_ANISOTROPY);
  assert.equal(sharpenTexture(tex(16)).anisotropy, 16);
  assert.equal(sharpenTexture(null), null);
});

test('anisotropía: arma en mano (packs y arsenal), brazos del pack y miras/silenciador GLB', () => {
  const src = new THREE.MeshStandardMaterial({ map: tex(), normalMap: tex(4), roughnessMap: tex(), metalnessMap: tex(), aoMap: tex() });
  const weapon = fp.fpMaterialFromSource(src);
  for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
    assert.equal(weapon[k].anisotropy, FP_TEXTURE_ANISOTROPY, `arma: ${k}`);
  }
  const arms = armMaterial(new THREE.MeshStandardMaterial({ map: tex(), normalMap: tex(), roughnessMap: tex(), metalnessMap: tex() }));
  for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
    assert.equal(arms[k].anisotropy, FP_TEXTURE_ANISOTROPY, `brazos: ${k}`);
  }
  const optic = glbFinishMaterial('body', new THREE.MeshStandardMaterial({ map: tex(), normalMap: tex() }), 'nitidez');
  assert.equal(optic.map.anisotropy, FP_TEXTURE_ANISOTROPY);
  assert.equal(optic.normalMap.anisotropy, FP_TEXTURE_ANISOTROPY);
});

/** GLB de primera persona con GLTFLoader (en Node las imágenes se cambian por texturas vacías). */
async function loadFpGlb(file) {
  const buf = fs.readFileSync(new URL(`../client/assets/models/fp/${file}`, import.meta.url));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loader.register(() => ({ name: 'node_textures', loadTexture: () => Promise.resolve(new THREE.Texture()) }));
  return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
}

test('calidad baja: los brazos de arms.glb (M249, explosivos, subfusil...) se dibujan igual que en alta', async () => {
  // Antes la calidad baja les quitaba el mapa de metal/rugosidad y quedaba el metalnessFactor 1 del glTF: guante y
  // manga negros en baja/mínima, y distintos de los brazos del M4 o del AK (que nunca los perdían)
  const { FpArms } = await import('../client/js/player/fpArms.js');
  const { FirstPersonWeaponRig } = await import('../client/js/player/viewmodel.js');
  const meta = JSON.parse(fs.readFileSync(new URL('../client/assets/models/fp/packs.json', import.meta.url), 'utf8')).arms;
  const arms = new FpArms(meta, await loadFpGlb(meta.file));
  const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'envMap', 'metalness', 'roughness'];
  const snap = () => arms.materials.map((m) => KEYS.map((k) => m[k]));
  const high = snap();
  assert.ok(arms.materials.length > 0);
  // El interruptor de calidad del arma en mano (main.js: fpRig.setLowDetail) con estos brazos puestos
  FirstPersonWeaponRig.prototype.setLowDetail.call({ packArms: arms, _renderer: null }, true);
  try {
    assert.deepEqual(snap(), high, 'mismos mapas y metal en todas las calidades');
    for (const m of arms.materials) {
      // Metal sin su mapa (sin entorno que reflejar) = negro
      assert.ok(m.metalness < 0.5 || m.metalnessMap, `${m.name}: metal ${m.metalness} sin mapa de metal`);
    }
  } finally {
    FirstPersonWeaponRig.prototype.setLowDetail.call({ packArms: arms, _renderer: null }, false);
  }
});

test('lienzo: el pixelRatio sigue a la calidad también al cambiarla en partida (con reescalado)', () => {
  const at = (id, dpr, w = 1366, h = 657) => liveCanvasSettings(QUALITY_PRESETS[id], w, h, dpr, true);
  // El caso del fallo: la partida arrancó en mínima (lienzo 0.85) y se cambia a baja/media/alta en Ajustes
  assert.equal(at('minima', 1).pixelRatio, 0.85);
  for (const id of ['baja', 'media', 'alta']) assert.equal(at(id, 1).pixelRatio, 1, `${id} a DPR 1: nativo`);
  assert.equal(at('alta', 2).pixelRatio, 1.5);
  assert.equal(at('media', 2).pixelRatio, 1.25);
  // Mismo lienzo que createRenderer (WebGL) y la escala del mundo del presupuesto de píxeles medida sobre ese lienzo
  for (const id of Object.keys(QUALITY_PRESETS)) {
    for (const [w, h, dpr] of [[1366, 657, 1], [1920, 1080, 1.25], [2560, 1440, 2]]) {
      const s = liveCanvasSettings(QUALITY_PRESETS[id], w, h, dpr, true);
      assert.equal(s.pixelRatio, canvasPixelRatioFor(QUALITY_PRESETS[id], dpr, w, h));
      assert.equal(s.renderScale, budgetedPreset(QUALITY_PRESETS[id], w, h, dpr).renderScaleMax);
    }
  }
  // Sin reescalado (WebGPU) el pixelRatio es la resolución interna: la del presupuesto
  const g = liveCanvasSettings(QUALITY_PRESETS.alta, 2560, 1440, 2, false);
  assert.equal(g.pixelRatio, Math.min(2, budgetedPreset(QUALITY_PRESETS.alta, 2560, 1440, 2).maxPixelRatio));
  assert.equal(g.renderScale, 1);
});

/** Dirección del píxel (i, j) del mapa de entorno equirectangular (como fpEnvironmentPixels). */
function envDir(i, j, w, h) {
  const theta = ((j + 0.5) / h - 0.5) * Math.PI;
  const phi = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
  return [Math.cos(theta) * Math.cos(phi), Math.sin(theta), Math.cos(theta) * Math.sin(phi)];
}

test('cielo calculado: con rugosidad 0 es exactamente el mapa de entorno (mismo cielo y cajas de luz)', () => {
  const w = 96;
  const h = 48;
  const px = fp.fpEnvironmentPixels(w, h);
  const out = [0, 0, 0];
  let worst = 0;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      fp.fpSkyRadiance(envDir(i, j, w, h), 0, out);
      const o = (j * w + i) * 4;
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(out[k] - px[o + k]));
    }
  }
  assert.ok(worst < 1e-5, `diferencia máxima ${worst}`);
});

test('cielo calculado: con rugosidad el brillo de las cajas de luz se reparte (misma energía, menos pico)', () => {
  // Integral sobre la esfera de lo que aportan las cajas (cielo con cajas menos el cielo solo, con la misma rugosidad)
  const N = 300;
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const boxEnergy = (r) => {
    const out = [0, 0, 0];
    const sky = [0, 0, 0];
    let e = 0;
    let peak = 0;
    for (let a = 0; a < N; a++) {
      const y = -1 + (2 * (a + 0.5)) / N; // uniforme en y = uniforme en área
      const s = Math.sqrt(1 - y * y);
      for (let b = 0; b < 2 * N; b++) {
        const phi = (Math.PI * (b + 0.5)) / N;
        const d = [s * Math.cos(phi), y, s * Math.sin(phi)];
        const box = lum(fp.fpSkyRadiance(d, r, out)) - lum(fp.fpSkyRadiance(d, r, sky, false));
        e += box;
        peak = Math.max(peak, box);
      }
    }
    return { e: e / (2 * N * N), peak };
  };
  const sharp = boxEnergy(0);
  const rough = boxEnergy(0.8);
  assert.ok(rough.peak < sharp.peak * 0.6, `pico ${rough.peak.toFixed(2)} frente a ${sharp.peak.toFixed(2)}`);
  assert.ok(Math.abs(rough.e - sharp.e) / sharp.e < 0.08, `energía ${rough.e.toFixed(3)} frente a ${sharp.e.toFixed(3)}`);
});

test('calidad baja: el shader suma el cielo calculado solo sin mapa de entorno, con las mismas constantes', () => {
  const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  fp.patchFirstPersonShader(shader);
  const s = shader.fragmentShader;
  // Funciones a nivel de archivo (antes de main) y el uso dentro de main, solo sin USE_ENVMAP
  assert.ok(s.indexOf('vec3 fpSkyRadiance(') > 0 && s.indexOf('vec3 fpSkyRadiance(') < s.indexOf('void main()'));
  // Con la intensidad de entorno del material (uniforme propio: three no sube envMapIntensity sin mapa de entorno)
  const use = s.indexOf('radiance += fpEnvIntensity * fpSkyRadiance(');
  assert.ok(use > s.indexOf('#include <lights_fragment_maps>'), 'después del entorno de three');
  assert.ok(use < s.indexOf('iblIrradiance *='), 'antes del ajuste de la luz del entorno (vale igual para el calculado)');
  assert.ok(s.lastIndexOf('#ifndef USE_ENVMAP', use) > s.indexOf('#include <lights_fragment_maps>'), 'solo sin mapa de entorno');
  assert.match(s, /iblIrradiance \+= PI \* fpEnvIntensity \* fpSkySoft\(/, 'luz difusa del cielo');
  assert.match(s, /uniform float fpEnvIntensity;/);
  // Los números del cielo del shader salen de las mismas constantes que el mapa de entorno
  for (const v of fp.FP_SKY_CONSTANTS.flat(2)) assert.ok(s.includes(v.toFixed(5)), `falta ${v}`);
});

test('calidad baja: sin mapa de entorno y con el metal del modelo (el cielo calculado ya le da reflejo)', () => {
  const src = (metalness) => new THREE.MeshStandardMaterial({ metalness, roughness: 0.4, normalMap: new THREE.Texture() });
  const steel = fp.fpMaterialFromSource(src(1));
  assert.ok(steel.envMap);
  fp.setFirstPersonLowDetail(true);
  assert.equal(steel.envMap, null, 'sin USE_ENVMAP ni su muestreo de textura');
  assert.equal(steel.metalness, 1, 'mismo metal que en alta: se ve igual');
  const later = fp.fpMaterialFromSource(src(0.9));
  assert.equal(later.envMap, null);
  assert.equal(later.metalness, 0.9);
  fp.setFirstPersonLowDetail(false);
  assert.ok(steel.envMap && later.envMap);
  assert.equal(steel.metalness, 1);
  // El uniforme del cielo sigue la intensidad de entorno de cada material (p. ej. el fpLook de una mira la cambia)
  const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  steel.onBeforeCompile(shader);
  steel.envMapIntensity = 0.6;
  assert.equal(shader.uniforms.fpEnvIntensity.value, 0.6);
  assert.equal(steel.customProgramCacheKey(), later.customProgramCacheKey(), 'un solo programa para todos');
});
