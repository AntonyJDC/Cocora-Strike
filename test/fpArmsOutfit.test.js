// test/fpArmsOutfit.test.js
// Brazos de primera persona con la ropa de cada personaje (tarea 15): la tabla de ropa cubre todos los personajes de la
// sala, 'auto' se resuelve como el cuerpo en tercera persona, cada material de brazos de los packs tiene su máscara
// (tools/build_fp_outfits.mjs), las funciones de la máscara (clase de hueso, piel por color, distancia a la muñeca,
// rasterizado UV...) y el material: uno por material del pack, con los datos del personaje en uniformes compartidos
// (cambiar de personaje no crea materiales ni programas).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import * as THREE from 'three';
import sharp from 'sharp';
import { CHARACTER_OPTIONS } from '../shared/loadout.js';
import { CHARACTER_VARIANTS, AUTO_VARIANT_COUNT, characterFile, resolveCharacterId } from '../client/js/player/characterModels.js';
import {
  boneClass, skinScore, wristDistance, WRIST_RANGE_M as TOOL_WRIST_RANGE, rasterizeUV, dilate, localMean, largestSquare, medianColor, toHex
} from '../tools/lib/fpOutfitMask.mjs';

// fpPackRig.js importa rutas absolutas del cliente ('/shared/...'): se resuelven contra la raíz del repo
register(new URL('../tools/perf/loader.mjs', import.meta.url).href);
const outfit = await import('../client/js/player/fpArmsOutfit.js');
const { armMaterial, PACK_VIEW } = await import('../client/js/player/fpPackRig.js');
const { OUTFITS, PACK_MASKS, AUTO_CHARACTERS, resolveOutfitCharacter, setArmsOutfit, armsOutfitMaterial, patchOutfitShader, setOutfitTextureLoader } = outfit;

const OUT_DIR = new URL('../client/assets/models/fp/outfit/', import.meta.url);
const HEX = /^#[0-9a-f]{6}$/;

// En Node no hay imágenes: texturas vacías que "cargan" al momento siguiente
const loads = [];
setOutfitTextureLoader((url, onLoad) => {
  const t = new THREE.Texture();
  loads.push(url);
  queueMicrotask(() => onLoad(t));
  return t;
});

test('ropa: cada personaje de la sala tiene la suya (tela, guantes, piel) y su muestra de tela existe', () => {
  const ids = CHARACTER_OPTIONS.map((o) => o.id).filter((id) => id !== 'auto');
  assert.deepEqual(Object.keys(OUTFITS).sort(), [...ids].sort());
  // Y cada cuerpo de characterModels.js: uno nuevo sin ropa para sus brazos (o sin salir en la sala) falla aquí
  for (const id of ['base', ...CHARACTER_VARIANTS.map((v) => v.id)]) assert.ok(OUTFITS[id], `${id}: falta su ropa en fpArmsOutfit.js OUTFITS (node tools/build_fp_outfits.mjs characters)`);
  assert.equal(CHARACTER_VARIANTS.length + 1, ids.length, 'personajes de la sala = cuerpos');
  for (const id of ids) {
    const o = OUTFITS[id];
    assert.match(o.skin, HEX, `${id}: piel`);
    assert.ok(o.gloves === null || (HEX.test(o.gloves.color) && typeof o.gloves.fabric === 'boolean'), `${id}: guantes`);
    // Un guante corto acaba antes de la manga
    if (o.gloves?.end !== undefined) assert.ok(o.gloves.end > 0 && o.gloves.end < o.sleeve.start, `${id}: fin del guante`);
    assert.equal(o.sleeve.tint.length, 3, `${id}: tinte`);
    assert.ok(o.bands.length <= 2, `${id}: dos franjas como mucho`);
    assert.match(o.sleeve.color, HEX, `${id}: color de la manga`);
    assert.ok(o.sleeve.metres > 0.03 && o.sleeve.metres < 0.5, `${id}: tamaño de la muestra`);
    assert.ok(o.sleeve.start >= 0, `${id}: inicio de la manga`);
    assert.ok(fs.existsSync(new URL(o.sleeve.swatch, OUT_DIR)), `${id}: ${o.sleeve.swatch}`);
    for (const b of o.bands) {
      assert.match(b.color, HEX);
      assert.ok(b.to > b.from, `${id}: franja`);
    }
  }
  // Los militares de guantes (soldado regular y alta montaña) y los que van a mano limpia
  assert.ok(OUTFITS.base.gloves && OUTFITS.montana.gloves);
  // Los guantes de alta montaña son de su camuflaje (tercera persona), los del soldado regular negros lisos
  assert.equal(OUTFITS.montana.gloves.fabric, true);
  assert.equal(OUTFITS.base.gloves.fabric, false);
  for (const id of ['selva', 'oficial', 'paisa', 'guerrillero', 'Abelardo', 'Petro', 'Uribe', 'garra', 'bollo']) assert.equal(OUTFITS[id].gloves, null, id);
  // La garra va en camiseta: antebrazos al aire
  assert.ok(OUTFITS.garra.sleeve.start >= WRIST_RANGE_HALF());
});

const WRIST_RANGE_HALF = () => outfit.WRIST_RANGE_M / 2;

test("ropa: 'auto' es el uniforme del Ejército según el color (como el cuerpo en tercera persona)", () => {
  assert.deepEqual([...AUTO_CHARACTERS], ['selva', 'oficial', 'montana']);
  for (let i = 0; i < 9; i++) assert.equal(resolveOutfitCharacter('auto', i), AUTO_CHARACTERS[i % 3]);
  assert.equal(resolveOutfitCharacter('auto', -4), AUTO_CHARACTERS[1]);
  assert.equal(resolveOutfitCharacter('auto', 2.7), AUTO_CHARACTERS[2]);
  assert.equal(resolveOutfitCharacter('noexiste', 1), AUTO_CHARACTERS[1]);
  for (const id of Object.keys(OUTFITS)) assert.equal(resolveOutfitCharacter(id, 5), id);
  // Variantes que no cargaron: como el cuerpo en tercera persona (la elegida cae al soldado base; 'auto' reparte
  // entre las que sí)
  const loaded = [true, false, true, true, true, true, true, true, false, true];
  assert.equal(resolveOutfitCharacter('garra', 0, loaded), 'base');
  assert.equal(resolveOutfitCharacter('paisa', 0, loaded), 'paisa');
  assert.equal(resolveOutfitCharacter('auto', 1, loaded), 'montana');
  assert.equal(resolveOutfitCharacter('auto', 1, [false, false, false]), 'base');
});

test('personajes: el cuerpo en tercera persona y la ropa de los brazos usan el mismo reparto', async () => {
  // Mismo modelo por personaje (characterModels.js) en el cuerpo y en la herramienta de la ropa
  for (const id of Object.keys(OUTFITS)) assert.ok(characterFile(id), id);
  assert.deepEqual(CHARACTER_VARIANTS.slice(0, AUTO_VARIANT_COUNT).map((v) => v.id), [...AUTO_CHARACTERS]);
  for (const v of CHARACTER_VARIANTS) assert.ok(fs.existsSync(new URL(`../client/assets/models/${v.file}`, import.meta.url)), v.file);
  // soldierAvatar resuelve con la misma función: antes de cargar, el que le tocará con todas las variantes
  const { soldierCharacterId } = await import('../client/js/player/soldierAvatar.js');
  for (let i = 0; i < 6; i++) {
    for (const c of ['auto', 'base', 'garra', 'Uribe', 'noexiste']) assert.equal(soldierCharacterId(i, c), resolveCharacterId(c, i), `${c} ${i}`);
  }
});

test('máscaras: cada material de brazos de los packs tiene la suya, igual al manifiesto de la herramienta', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', OUT_DIR), 'utf8'));
  assert.deepEqual(JSON.parse(JSON.stringify(PACK_MASKS)), manifest.materials);
  assert.equal(outfit.WRIST_RANGE_M, TOOL_WRIST_RANGE);
  const packs = JSON.parse(fs.readFileSync(new URL('../client/assets/models/fp/packs.json', import.meta.url), 'utf8'));
  for (const slot of Object.keys(packs.slots)) {
    for (const name of PACK_VIEW[slot].arms) assert.ok(PACK_MASKS[`${slot}/${name}`], `${slot}/${name}`);
  }
  assert.ok(PACK_MASKS['arms/arms'], 'arms.glb');
  for (const [key, spec] of Object.entries(PACK_MASKS)) {
    const { data, info } = await sharp(fileURLPath(new URL(spec.mask, OUT_DIR))).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 256, key);
    assert.ok(spec.density > 0.2 && spec.density < 5, `${key}: densidad`);
    // Hay mano (R < 0.5: antes de la muñeca) y, salvo el guante entero, antebrazo (R > 0.5)
    let hand = 0, fore = 0;
    for (let i = 0; i < info.width * info.height; i++) {
      const r = data[i * info.channels];
      if (r < 120) hand++;
      else if (r > 136) fore++;
    }
    assert.ok(hand > 300, `${key}: mano`);
    if (!spec.glove) assert.ok(fore > 300, `${key}: antebrazo`);
  }
});

function fileURLPath(u) {
  return decodeURIComponent(u.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
}

test('máscara: clase de cada hueso de los packs y de los personajes', () => {
  for (const n of ['L_wrist', 'R_wrist_028', 'RightHand_05', 'LeftHandIndex1_033', 'L_Hand', 'R_Pinky3', 'palm_016', 'Joint_3_08', 'L_thumb4_07', 'LeftHand', 'R_point2']) assert.equal(boneClass(n), 'hand', n);
  for (const n of ['L_arm', 'R_elbow_026', 'L_forearm_02', 'RightForeArm_04', 'RightArm_03', 'L_Upperarm', 'R_Foretwist2', 'LeftForeArm', 'Spine_02', 'Chest']) assert.equal(boneClass(n), 'arm', n);
  for (const n of ['_rootJoint', 'Root', 'camera_bone', 'weapon', 'R_IK', 'Hips']) assert.equal(boneClass(n), 'other', n);
});

test('máscara: piel por color (no los guantes negros, cafés u oliva ni las mangas)', () => {
  for (const c of [[208, 144, 128], [214, 154, 133], [157, 108, 79], [114, 67, 51], [197, 137, 116], [125, 92, 79]]) assert.ok(skinScore(...c) > 0.5, `piel ${c}`);
  for (const c of [[14, 15, 18], [40, 38, 36], [62, 60, 48], [83, 85, 54], [78, 75, 57], [12, 28, 55], [42, 43, 47], [246, 241, 237], [232, 19, 156], [133, 100, 65], [177, 136, 90]]) assert.ok(skinScore(...c) < 0.3, `no piel ${c}`);
});

test('máscara: distancia a la muñeca positiva hacia el codo y negativa en la mano', () => {
  const wrist = [0, 0, 0], arm = [0, 0, 1], hand = [0, 0, -1];
  assert.equal(wristDistance([0, 0.03, 0.1], wrist, arm, hand, 0), 0.1);
  assert.equal(wristDistance([0, 0, -0.05], wrist, arm, hand, 1), -0.05);
  // Muñeca doblada 90°: un punto del dorso de la mano (peso de mano) no sale al antebrazo
  const bent = [0, 1, 0];
  assert.ok(wristDistance([0, 0.06, 0.02], wrist, arm, bent, 1) < 0);
  assert.ok(wristDistance([0, 0.06, 0.02], wrist, arm, bent, 0) > 0);
  assert.ok(Math.abs(wristDistance([0, 0.02, 0.02], wrist, arm, bent, 0.5)) < 0.02);
});

test('máscara: rasterizado UV, relleno, media local y mayor cuadrado', () => {
  const W = 16, H = 16;
  const out = new Float32Array(W * H), cover = new Uint8Array(W * H);
  // Medio cuadro (triángulo de arriba a la izquierda), valor = u del vértice
  rasterizeUV(W, H, [0, 0, 1, 0, 0, 1], [0, 1, 2], [0, 1, 0], out, cover);
  assert.equal(cover[0], 1);
  assert.equal(cover[W * H - 1], 0);
  assert.ok(Math.abs(out[5] - 5.5 / 16) < 1e-6, 'interpola el valor');
  const covered = cover.reduce((a, b) => a + b, 0);
  assert.ok(covered > 110 && covered < 140, `${covered}`);
  dilate(W, H, [out], cover, 2);
  assert.ok(cover.reduce((a, b) => a + b, 0) > covered);
  // Media local: solo cuenta los texels con peso
  const v = new Float32Array(W * H).fill(1);
  const w = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { if (i % W < 8) { v[i] = 0.2; w[i] = 1; } }
  const m = localMean(W, H, v, w, 3);
  assert.ok(Math.abs(m[8 * W + 9] - 0.2) < 1e-6, 'no mezcla la zona sin peso');
  assert.equal(m[8 * W + 15], 0);
  const mask = new Uint8Array(W * H);
  for (let y = 3; y < 10; y++) for (let x = 4; x < 9; x++) mask[y * W + x] = 1;
  assert.deepEqual(largestSquare(W, H, mask), { x: 4, y: 3, size: 5 });
  assert.deepEqual(medianColor([[1, 9, 3], [2, 8, 4], [3, 7, 5]]), [2, 8, 4]);
  assert.equal(toHex([255, 16, 0]), '#ff1000');
});

/** Material de brazos como el de un pack (con mapa de color). */
function packArms(name = 'arms') {
  const src = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), name });
  return src;
}

test('material: uno por material del pack, con los uniformes del personaje compartidos y un solo programa', async () => {
  const a = armMaterial(packArms(), 'smg');
  const b = armMaterial(packArms(), 'arms');
  const c = armMaterial(packArms('Glove_D'), 'assault_rifle');
  // Sin pack (o sin máscara para ese material) queda como el del pack
  const plain = armMaterial(packArms(), undefined);
  assert.equal(plain.userData.fpOutfit, undefined);
  assert.equal(armsOutfitMaterial(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }), 'smg', 'otro').userData.fpOutfit, undefined);
  assert.equal(armsOutfitMaterial(new THREE.MeshStandardMaterial(), 'smg', 'arms').userData.fpOutfit, undefined, 'sin mapa de color');
  for (const m of [a, b, c]) {
    assert.equal(m.onBeforeCompile, patchOutfitShader);
    assert.equal(m.customProgramCacheKey(), 'fp_arms_outfit_v3');
  }
  // smg y arms.glb comparten atlas y malla: la misma textura de máscara
  assert.equal(a.userData.fpOutfit.fpoMask.value, b.userData.fpOutfit.fpoMask.value);
  assert.notEqual(a.userData.fpOutfit.fpoMask.value, c.userData.fpOutfit.fpoMask.value);
  assert.equal(a.userData.fpOutfit.fpoDensity.value, PACK_MASKS['smg/arms'].density);
  // Retoque del shader estándar: anclas de three presentes y uniformes del personaje compartidos entre materiales
  const shaderOf = (m) => {
    const s = { uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms), fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(s);
    return s;
  };
  const sa = shaderOf(a), sc = shaderOf(c);
  assert.match(sa.fragmentShader, /uniform sampler2D fpoMask;/);
  assert.match(sa.fragmentShader, /fpoOn \* fpoEnabled > 0\.5/);
  // La luz del original se mide sin el color del material (la herramienta mide la textura sola)
  assert.match(sa.fragmentShader, /diffuseColor\.rgb \/ max\(diffuse, vec3\(0\.001\)\)/);
  assert.match(sa.fragmentShader, /#include <map_fragment>\s*\nfloat fpoFlat = 0\.0;\nif \(fpoOn/);
  assert.match(sa.fragmentShader, /#include <normal_fragment_maps>\s*\nnormal = normalize\(mix\(normal, nonPerturbedNormal, fpoFlat\)\);/);
  for (const k of ['fpoEnabled', 'fpoFabric', 'fpoSkin', 'fpoGlove', 'fpoGloveFabric', 'fpoGloveEnd', 'fpoSleeveStart', 'fpoBand', 'fpoBandColor', 'fpoBand2Color', 'fpoSwatchM', 'fpoFabricTint']) {
    assert.equal(sa.uniforms[k], sc.uniforms[k], k);
  }
  assert.notEqual(sa.uniforms.fpoMask, sc.uniforms.fpoMask);
  // La máscara se activa al cargar (antes: los brazos del pack tal cual)
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(a.userData.fpOutfit.fpoOn.value, 1);

  // Cambiar de personaje: solo valores (los mismos objetos de uniforme, sin materiales nuevos)
  const skin = sa.uniforms.fpoSkin.value;
  assert.equal(setArmsOutfit('garra', 0), 'garra');
  assert.equal(sa.uniforms.fpoEnabled.value, 1);
  assert.equal(sa.uniforms.fpoGlove.value.w, 0, 'sin guantes');
  const garraSkin = skin.clone();
  assert.equal(setArmsOutfit('auto', 5), 'montana');
  assert.equal(sa.uniforms.fpoSkin.value, skin, 'mismo objeto');
  assert.ok(!skin.equals(garraSkin), 'otra piel');
  assert.equal(sa.uniforms.fpoGlove.value.w, 1, 'montaña lleva guantes');
  assert.equal(sa.uniforms.fpoSleeveStart.value, 0);
  assert.equal(a.customProgramCacheKey(), 'fp_arms_outfit_v3');
  setArmsOutfit('Uribe', 0);
  const NEVER = 1;
  assert.deepEqual(sa.uniforms.fpoBand.value.toArray(), [OUTFITS.Uribe.bands[0].from, OUTFITS.Uribe.bands[0].to, NEVER, NEVER]);
  // Abelardo: puño francés y galón (dos franjas) y su azul cobalto más claro y más azul que el índigo de Petro
  setArmsOutfit('Abelardo', 0);
  const [c1, c2] = OUTFITS.Abelardo.bands;
  assert.deepEqual(sa.uniforms.fpoBand.value.toArray(), [c1.from, c1.to, c2.from, c2.to]);
  const lum = (o) => {
    const c = new THREE.Color(o.sleeve.color);
    return 0.2126 * c.r * o.sleeve.tint[0] + 0.7152 * c.g * o.sleeve.tint[1] + 0.0722 * c.b * o.sleeve.tint[2];
  };
  assert.ok(lum(OUTFITS.Abelardo) > 1.6 * lum(OUTFITS.Petro), 'Abelardo más claro que Petro');
  assert.ok(OUTFITS.Abelardo.sleeve.tint[2] > OUTFITS.Abelardo.sleeve.tint[0], 'Abelardo más azul');
  // Montaña: guante de la tela de la manga, oscurecida canal a canal hasta el color del guante
  setArmsOutfit('montana', 0);
  const gf = sa.uniforms.fpoGloveFabric.value;
  assert.equal(gf.w, 1);
  const sleeve = new THREE.Color(OUTFITS.montana.sleeve.color), glove = new THREE.Color(OUTFITS.montana.gloves.color);
  assert.ok(Math.abs(sleeve.g * gf.y - glove.g) < 1e-6);
  setArmsOutfit('base', 0);
  assert.equal(sa.uniforms.fpoGloveFabric.value.w, 0, 'guante liso');
  setArmsOutfit('Uribe', 0);
  assert.ok(sa.uniforms.fpoSleeveStart.value > 0);
  // La muestra de tela de cada personaje se pide una vez
  const fabricLoads = () => loads.filter((u) => u.endsWith('.jpg')).length;
  const before = fabricLoads();
  setArmsOutfit('montana', 0);
  setArmsOutfit('Uribe', 0);
  assert.equal(fabricLoads(), before);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(outfit.armsOutfitPending(), 0);
  assert.equal(outfit.currentArmsOutfit(), 'Uribe');
  // Sin personaje: brazos del pack tal cual
  assert.equal(setArmsOutfit(null), null);
  assert.equal(sa.uniforms.fpoEnabled.value, 0);
  // Lista de espera de la máscara acotada: los materiales creados después de cargar nacen encendidos y no se apuntan
  const late = armMaterial(packArms(), 'smg');
  assert.equal(late.userData.fpOutfit.fpoOn.value, 1);
  assert.equal(outfit.outfitMaskOf(late), a.userData.fpOutfit.fpoMask.value);
  assert.equal(outfit.outfitMaskOf(plain), null);
  a.dispose();
});

test('máscara en la subida de texturas del rig (no en su primer dibujo) y sin liberarla con el rig', async () => {
  const { FpPackRig } = await import('../client/js/player/fpPackRig.js');
  const rig = Object.create(FpPackRig.prototype);
  const m = armMaterial(packArms(), 'pistol');
  rig.materials = [m];
  assert.ok(rig.uploadTextures().includes(outfit.outfitMaskOf(m)));
  assert.ok(!rig.textures().includes(outfit.outfitMaskOf(m)), 'textures() = las propias del rig (las que se liberan)');
});
