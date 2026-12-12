// client/js/player/attachmentModels.js
// Carga (una sola vez) los GLB de las miras y del silenciador (CC0, zees-games/fc-weapons, importados con
// tools/import_cc0_weapon.mjs a client/assets/models/attachments/) y se los pasa a opticModels.js y suppressorModel.js.
// Si alguno no carga, esa pieza sigue con su modelo por código.

import { assetUrl } from '../core/assetUrl.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OPTIC_GLB_FILES, registerOpticGltf } from './opticModels.js';
import { registerSuppressorGltf } from './suppressorModel.js';

const BASE = assetUrl('/assets/models/attachments/');
let _loading = null;

/** Precarga los GLB de miras y silenciador (en paralelo; se puede llamar varias veces). */
export function preloadAttachmentModels() {
  _loading ??= (async () => {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const load = async (file, register) => {
      try {
        const gltf = await loader.loadAsync(`${BASE}${file}.glb`);
        register(gltf.scene);
      } catch (err) {
        console.warn(`[attachmentModels] no se pudo cargar ${file}.glb:`, err?.message || err);
      }
    };
    await Promise.all([
      ...OPTIC_GLB_FILES.map((file) => load(file, (scene) => registerOpticGltf(file, scene))),
      load('suppressor', registerSuppressorGltf)
    ]);
  })();
  return _loading;
}
