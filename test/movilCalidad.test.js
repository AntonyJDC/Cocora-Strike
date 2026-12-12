// Calidad «movil» (rama feat/movil-rendimiento): detección de teléfonos y tabletas, el preset, el tope de 30 FPS de
// fábrica, las texturas reducidas al cargar, el tope del filtrado anisótropo y el alcance de los árboles
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMobileDevice, classifyMobileGpu, mobileTierForCost, MOBILE_ORDER, QUALITY_ORDER } from '../client/js/core/autoQuality.js';
import { QUALITY_PRESETS, PIXEL_BUDGET_MP, CANVAS_BUDGET_MP, budgetedPreset, liveCanvasSettings, applyAnisotropyCap, qualityChoices, readQualityChoice } from '../client/js/core/quality.js';
import { defaultFpsCap } from '../client/js/core/settings.js';
import { setTextureLimits, textureLimitFor, fittedSize, shrinkGltfTextures, fitImageToLimit } from '../client/js/core/textureBudget.js';
import { FOLIAGE_TIERS, tileDetailLevel } from '../client/js/world/foliageStreaming.js';

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

test('móvil: puntero grueso más la pista del navegador (Android, iPhone, iPad que dice ser Mac)', () => {
  assert.equal(isMobileDevice({ coarse: true, ua: ANDROID }), true);
  assert.equal(isMobileDevice({ coarse: true, ua: IPHONE }), true);
  assert.equal(isMobileDevice({ coarse: true, ua: IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isMobileDevice({ coarse: true, uaMobile: true, ua: '' }), true);
  // Escritorio: ratón como puntero principal, aunque el agente sea de móvil (emulación) o haya pantalla táctil
  assert.equal(isMobileDevice({ coarse: false, ua: ANDROID }), false);
  assert.equal(isMobileDevice({ coarse: true, ua: WINDOWS, platform: 'Win32', maxTouchPoints: 10 }), false);
  assert.equal(isMobileDevice({ coarse: true, ua: IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 0 }), false, 'un Mac de verdad');
  assert.equal(isMobileDevice(), false);
});

test('niveles de teléfono: sin sombras ni PBR, cada uno más barato que el siguiente, y la escena dentro de su presupuesto', () => {
  const tiers = MOBILE_ORDER.map((id) => QUALITY_PRESETS[id]);
  for (const m of tiers) {
    assert.equal(m.mobile, true);
    assert.equal(m.shadowMapSize, 0);
    assert.equal(m.antialias, false);
    assert.equal(m.terrainPbr, false);
    assert.equal(m.cheapMaterials, true);
    assert.equal(m.upscaleFilter, 'edge');
    assert.ok(m.lowDetail && m.foliageScale < QUALITY_PRESETS.baja.foliageScale);
    // Pixel 7 apaisado (915×412 a DPR 2.625), una tableta (1180×820 a DPR 2) y un teléfono pequeño
    for (const [w, h, dpr] of [[915, 412, 2.625], [1180, 820, 2], [740, 360, 3]]) {
      const c = liveCanvasSettings(m, w, h, dpr, true);
      assert.ok(c.pixelRatio <= 1.5 && w * h * c.pixelRatio ** 2 <= CANVAS_BUDGET_MP[m.id] * 1e6 + 1, 'el lienzo no va al DPR del teléfono');
      const px = w * h * c.pixelRatio ** 2;
      assert.ok(px * c.renderScale ** 2 <= PIXEL_BUDGET_MP[m.id] * 1e6 + 1, `${m.id} ${w}×${h}`);
      // Lo más bajo que llega el gobernador
      assert.ok(px * budgetedPreset(m, w, h, dpr).renderScaleMin ** 2 >= 0.06e6);
    }
  }
  for (let i = 1; i < tiers.length; i++) {
    const [lo, hi] = [tiers[i - 1], tiers[i]];
    assert.ok(lo.foliageScale < hi.foliageScale && lo.farTreeRadius < hi.farTreeRadius && lo.grass.radius < hi.grass.radius && lo.grass.density < hi.grass.density);
    assert.ok(PIXEL_BUDGET_MP[lo.id] < PIXEL_BUDGET_MP[hi.id]);
    assert.equal(QUALITY_ORDER.includes(hi.id), false, 'no se mezclan con los de escritorio');
  }
});

test('nivel según lo que tarda la vista de prueba: baja uno o dos, sube como mucho uno y con margen se queda', () => {
  assert.equal(mobileTierForCost(5, 'movil'), 'movil_alto');
  assert.equal(mobileTierForCost(5, 'movil_bajo'), 'movil');
  assert.equal(mobileTierForCost(15, 'movil'), 'movil');
  assert.equal(mobileTierForCost(28, 'movil'), 'movil_bajo');
  assert.equal(mobileTierForCost(60, 'movil_alto'), 'movil_bajo');
  assert.equal(mobileTierForCost(60, 'movil_bajo'), 'movil_bajo');
  assert.equal(mobileTierForCost(NaN, 'movil'), 'movil');
});

test('iluminación barata: todo lo que no es el arma en mano se calcula como Lambert, y three sigue teniendo ese trozo', async () => {
  const THREE = await import('three');
  const { installCheapLighting } = await import('../client/js/core/cheapLighting.js');
  const before = THREE.ShaderChunk.lights_physical_pars_fragment;
  assert.equal(installCheapLighting(), true);
  const src = THREE.ShaderChunk.lights_physical_pars_fragment;
  assert.ok(src.startsWith(before) && src.includes('#ifndef FP_PBR') && src.includes('#define RE_Direct RE_Direct_Cheap'));
  assert.equal(installCheapLighting(), true);
  assert.equal(THREE.ShaderChunk.lights_physical_pars_fragment, src, 'una sola vez');
  THREE.ShaderChunk.lights_physical_pars_fragment = before;
});

test('los presets de escritorio no cambian', () => {
  assert.deepEqual(
    Object.fromEntries(['minima', 'baja', 'media', 'alta'].map((id) => [id, [QUALITY_PRESETS[id].shadowMapSize, QUALITY_PRESETS[id].maxPixelRatio, QUALITY_PRESETS[id].renderScaleMax, QUALITY_PRESETS[id].foliageScale, QUALITY_PRESETS[id].maxTextureSize, QUALITY_PRESETS[id].upscaleFilter, QUALITY_PRESETS[id].farTreeRadius]])),
    { minima: [0, 0.85, 0.55, 0.3, undefined, undefined, undefined], baja: [1024, 1, 0.6, 0.5, undefined, undefined, undefined], media: [2048, 1.25, 0.75, 0.85, undefined, undefined, undefined], alta: [2048, 1.5, 0.85, 1, undefined, undefined, undefined] }
  );
  assert.deepEqual(PIXEL_BUDGET_MP, { minima: 0.75, baja: 1.1, media: 1.9, alta: 2.9, movil_bajo: 0.35, movil: 0.6, movil_alto: 0.9 });
});

test('gama de la GPU de un teléfono: con qué resolución empieza', () => {
  for (const g of ['Adreno (TM) 740', 'ANGLE (Qualcomm, Adreno (TM) 650, OpenGL ES 3.2)', 'Mali-G710', 'Mali-G78', 'Immortalis-G715', 'Apple GPU', 'ANGLE (Samsung, Xclipse 940)']) assert.equal(classifyMobileGpu(g), 'alta', g);
  for (const g of ['Adreno (TM) 619', 'Mali-G57 MC2', 'Mali-G68', '', 'WebKit WebGL']) assert.equal(classifyMobileGpu(g), 'media', g);
  for (const g of ['Adreno (TM) 506', 'Adreno (TM) 610', 'Mali-G52', 'Mali-T830', 'PowerVR Rogue GE8320']) assert.equal(classifyMobileGpu(g), 'justa', g);
});

test('tope de FPS de fábrica: 30 en el teléfono, sin tope en el escritorio', () => {
  assert.equal(defaultFpsCap(true), 30);
  assert.equal(defaultFpsCap(false), 0);
});

test('texturas: 512 px las del mundo y los cuerpos, 1024 el resto en «movil»; sin límite en el escritorio', () => {
  setTextureLimits(QUALITY_PRESETS.movil);
  assert.equal(textureLimitFor('structures/iglesia.glb'), 512);
  assert.equal(textureLimitFor('nature/palma.glb'), 512);
  assert.equal(textureLimitFor('vehicles/humvee.glb'), 512);
  assert.equal(textureLimitFor('characters/character_neblina.glb'), 512, 'cuerpos en tercera persona');
  assert.equal(textureLimitFor('weapons/m4a1.glb'), 1024);
  assert.equal(textureLimitFor('windows/windows_atlas.jpg'), 1024);
  for (const id of ['minima', 'baja', 'media', 'alta']) {
    setTextureLimits(QUALITY_PRESETS[id]);
    assert.equal(textureLimitFor('structures/iglesia.glb'), null, id);
    assert.equal(textureLimitFor('characters/a.glb'), null, id);
  }
  assert.deepEqual(fittedSize(2048, 1024, 512), { width: 512, height: 256 });
  assert.deepEqual(fittedSize(1000, 3000, 1024), { width: 341, height: 1024 });
  assert.equal(fittedSize(512, 512, 512), null);
  assert.equal(fittedSize(4096, 4096, null), null);
});

test('reducir las texturas de un GLB: cada imagen una vez, el original se cierra y las que la comparten ven la nueva', async () => {
  const closed = [];
  class FakeBitmap {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    close() {
      closed.push(this);
    }
  }
  const prev = { cib: globalThis.createImageBitmap, ib: globalThis.ImageBitmap };
  globalThis.ImageBitmap = /** @type {any} */ (FakeBitmap);
  const calls = [];
  globalThis.createImageBitmap = /** @type {any} */ (async (img, o) => {
    calls.push([img.width, o.resizeWidth, o.resizeHeight]);
    return new FakeBitmap(o.resizeWidth, o.resizeHeight);
  });
  try {
    const big = new FakeBitmap(1024, 1024);
    const small = new FakeBitmap(256, 256);
    const tex = (image) => ({ isTexture: true, image, version: 1, needsUpdate: false });
    const a = tex(big);
    const b = tex(big); // otra textura sobre la misma imagen (otro muestreo)
    const c = tex(small);
    const meshes = [{ material: { map: a, normalMap: c } }, { material: [{ map: b }] }];
    const gltf = { scene: { traverse: (fn) => meshes.forEach(fn) } };
    assert.equal(await shrinkGltfTextures(gltf, 512), 1);
    assert.deepEqual(calls, [[1024, 512, 512]]);
    assert.equal(a.image.width, 512);
    assert.equal(b.image, a.image);
    assert.equal(c.image, small, 'la que ya cabe no se toca');
    assert.deepEqual(closed, [big]);
    assert.equal(await shrinkGltfTextures(gltf, null), 0, 'sin límite no hace nada');
    // Relectura tras perder el contexto (textureRelease.js): la misma reducción
    const reread = await fitImageToLimit(new FakeBitmap(2048, 512), 1024);
    assert.deepEqual([reread.width, reread.height], [1024, 256]);
  } finally {
    globalThis.createImageBitmap = prev.cib;
    globalThis.ImageBitmap = prev.ib;
    setTextureLimits(null);
  }
});

test('filtrado anisótropo: el preset «movil» lo acota a 2, y al subir la calidad en vivo vuelve al de la GPU', () => {
  const caps = { getMaxAnisotropy: () => 16 };
  applyAnisotropyCap({ capabilities: caps }, QUALITY_PRESETS.movil);
  assert.equal(caps.getMaxAnisotropy(), 2);
  applyAnisotropyCap({ capabilities: caps }, QUALITY_PRESETS.minima);
  applyAnisotropyCap({ capabilities: caps }, QUALITY_PRESETS.alta);
  assert.equal(caps.getMaxAnisotropy(), 16);
});

test('árboles lejanos: 240 m en «movil», los 310 de siempre por defecto', () => {
  const t = FOLIAGE_TIERS.tall;
  const half = t.tileSize * 0.7072;
  assert.equal(tileDetailLevel(t, 300 + half - 1, 0, 0, 0, 1.7, 0.5), 2);
  assert.equal(tileDetailLevel(t, 300 + half - 1, 0, 0, 0, 1.7, 0.4, 240), 0);
  assert.equal(tileDetailLevel(t, 230 + half - 1, 0, 0, 0, 1.7, 0.4, 240), 2);
  assert.notEqual(tileDetailLevel(t, 1000, 0, 0, 0, 1.7, 1), 0, 'con calidad alta no hay alcance');
});

test('lienzo en monitores grandes: «baja» y «minima» no dibujan el arma y el reescalado a 4K nativo; media y alta igual', async () => {
  const { canvasPixelRatioFor, CANVAS_BUDGET_MP } = await import('../client/js/core/quality.js');
  const px = (id, w, h, dpr) => w * h * canvasPixelRatioFor(QUALITY_PRESETS[id], dpr, w, h) ** 2;
  // Hasta 1440p a DPR 1, nada cambia (lo de siempre)
  for (const [w, h] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
    for (const id of ['minima', 'baja', 'media', 'alta']) {
      assert.equal(canvasPixelRatioFor(QUALITY_PRESETS[id], 1, w, h), canvasPixelRatioFor(QUALITY_PRESETS[id], 1), `${id} ${w}×${h}`);
    }
  }
  // 4K: los equipos justos quedan en su tope; media y alta al nativo de su preset
  assert.ok(px('baja', 3840, 2160, 1) <= CANVAS_BUDGET_MP.baja * 1e6 + 1);
  assert.ok(px('minima', 3840, 2160, 1) <= CANVAS_BUDGET_MP.minima * 1e6 + 1);
  assert.equal(canvasPixelRatioFor(QUALITY_PRESETS.alta, 1, 3840, 2160), 1);
  assert.equal(canvasPixelRatioFor(QUALITY_PRESETS.media, 1.5, 2560, 1440), 1.25);
});

test('tope de FPS: 90, 120 y 144 se pueden elegir; por encima de 60 el gobernador no persigue más de 60', async () => {
  const { FPS_CAPS } = await import('../client/js/core/settings.js');
  const { createFrameGovernor } = await import('../client/js/core/frameGovernor.js');
  assert.deepEqual(FPS_CAPS, [30, 45, 60, 90, 120, 144]);
  for (const cap of [0, 90, 120, 144]) assert.equal(createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: cap }).targetMs, 1000 / 60, `tope ${cap}`);
  assert.equal(createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 45 }).targetMs, 1000 / 45);
  // Con tope 120 en una pantalla de 144 Hz a 60 FPS estables (16.7 ms) no baja nada
  const g = createFrameGovernor({ gpuMax: 5, cpuMax: 3, capFps: 120 });
  let t = 0;
  for (let i = 0; i < 600; i++) {
    t += 16.7;
    assert.equal(g.sample(16.7, 6, t), null);
  }
});

test('teléfono: el vigilante de los packs de primera persona espera más (la CPU lenta no es un atasco)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /if \(quality\.mobile\) \{\n\s+localPlayer\.fpRig\.buildPhaseMaxMs \*= 2\.5;\n\s+localPlayer\.fpRig\.buildTotalMaxMs \*= 2;/);
});

test('postproceso: nunca en «movil», «baja» ni «minima»; el gobernador lo salta en su último escalón sin recompilar', async () => {
  const { postFxConfig } = await import('../client/js/core/postFx.js').catch(() => ({ postFxConfig: null }));
  if (postFxConfig) {
    for (const id of ['movil', 'baja', 'minima']) assert.equal(postFxConfig(id, {}), null, id);
    assert.deepEqual(postFxConfig('alta', {}), { bloom: true, grade: true });
  }
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /const bypass = Boolean\(postFx\) && detail <= DETAIL_LEVELS\[DETAIL_LEVELS\.length - 1\];/);
  assert.match(src, /upscaler\?\.setPostFx\(bypass \? null : postFx\);/);
  assert.match(src, /upscaler\?\.setPostFx\(postFxBypassed \? null : postFx\);/);
});

test('calidades: el teléfono ofrece solo las suyas y el PC solo las del PC; una guardada de la otra clase es automática', () => {
  assert.deepEqual(qualityChoices(true), ['auto', 'movil_bajo', 'movil', 'movil_alto']);
  assert.deepEqual(qualityChoices(false), ['auto', 'minima', 'baja', 'media', 'alta']);
  const prev = globalThis.window;
  const mem = new Map([['cocora.calidad', 'media']]);
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const at = (search) => { globalThis.window = /** @type {any} */ ({ location: { search }, localStorage }); };
  try {
    at('');
    assert.equal(readQualityChoice(true), 'auto');
    assert.equal(readQualityChoice(false), 'media');
    at('?calidad=baja');
    assert.equal(readQualityChoice(true), 'baja', 'la dirección manda');
  } finally {
    globalThis.window = prev;
  }
});
