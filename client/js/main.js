// client/js/main.js
// Punto de entrada principal del Battle Royale Cel-Shaded 3D en escala métrica (1.80m):
// - Mapa de 640x640m con Monumento COCORA + Cóndor, Helicóptero Estrellado, Cráter, Puertas/Ventanas dinámicas,
// - Parkour Vaulting (W+Espacio), Looteo automático + contextual [E] y HUD exacto de referencia a 60 FPS.

import * as THREE from 'three';
import './core/singlePassTransparent.js'; // antes de crear materiales
import { installAvatarMatrixPass } from './player/avatarMatrices.js';
import { muzzleBeforeImpact, tracerVisualStart, toViewLocal } from './player/muzzleProject.js';
import {
  DEFAULT_MAP_SEED,
  SWIM_CONFIG,
  CLIENT_PERF_CONFIG,
  AUDIO_CONFIG,
  PLAYER_STATE,
  MOVE_MODE,
  GAME_PHASE,
  WEAPONS,
  healDurationMs,
  initPhysicsEngine,
  raycastVoxels
} from '/shared/mapData.js';
import { createWeaponInventory, applyUnlockedWeapons } from '/shared/weapons.js';
import { VEHICLE_WEAPONS } from '/shared/vehicleWeapons.js';
import { getWaterProfileAt } from '/shared/math.js';
import { SoundEngine } from './audio/audio.js';
import { ChristmasMusic } from './audio/christmasMusic.js';
import { droneDownType } from './audio/sfxRegistry.js';
import { VoxelWorld } from './world/world.js';
import { LocalPlayerController } from './player/controller.js';
import { requestRawPointerLock } from './core/input.js';
import { createRenderer, createGpuWarmUp, readQualityPreset, readQualityChoice, rememberAutoDowngrade, QUALITY_PRESETS, budgetedPreset, liveCanvasSettings, applyAnisotropyCap } from './core/quality.js';
import { createPerfGuard, readStartGpuLevel, rememberGpuLevel, rememberMobileTier, withinMobileCeiling, mobileTierForCost, MOBILE_ORDER } from './core/autoQuality.js';
import { installCheapLighting } from './core/cheapLighting.js';
import { setTextureLimits } from './core/textureBudget.js';
import { installMatrixPolicy, skipMatrixWhileHidden } from './core/matrixPolicy.js';
import { reliefSettings, PERF_RELIEF_MAX } from './core/perfRelief.js';
import { DETAIL_LEVELS, msaaSamplesFor } from './core/detailScaler.js';
import { createFrameGovernor, gpuLeversFor, gpuLevelCount } from './core/frameGovernor.js';
import { createFramePacer, createCappedClock } from './core/framePacer.js';
import { SceneUpscaler, readScaleOverride } from './core/upscaler.js';
import { createPostFx, postFxConfig } from './core/postFx.js';
import { createFrameLoop, MAX_SIM_FRAME_DT } from './core/loop.js';
import { NetworkManager } from './net/network.js';
import { reviveTargetIdOf, syncReviveTarget } from './player/reviveTarget.js';
import {
  createHudCache,
  resetHudCache,
  createHudSensorState,
  invalidateHudSensors
} from './ui/hudUpdater.js';
import { queryUiElements } from './ui/elements.js';
import { createHud } from './ui/hud.js';
import { createDamageIndicator } from './ui/damageIndicator.js';
import { createDamageLog, createDeathInfo } from './ui/deathSummary.js';
import { createDeathScreen } from './ui/deathScreen.js';
import { createMinimap } from './ui/minimap.js';
import { createKillfeed } from './ui/killfeed.js';
import { createLobby } from './ui/lobby.js';
import { createArmory, loadSavedWeaponSkins } from './ui/armory.js';
import { createLoadoutPicker, loadSavedLoadout } from './ui/loadoutPicker.js';
import { createMainMenu } from './ui/mainMenu.js';
import { createGameMenu } from './ui/gameMenu.js';
import { createScoreboard } from './ui/scoreboard.js';
import { createPracticeArsenal } from './ui/practiceArsenal.js';
import { createEmoteWheel } from './ui/emoteWheel.js';
import { updateJavelinHud } from './ui/javelinHud.js';
import { createCratePanel } from './ui/cratePanel.js';
import { createAirdropFx } from './world/airdrops.js';
import { createVehicleView } from './world/vehicles.js';
import { createVehicleProxies } from './world/vehicleProxies.js';
import { prepareSimplifier } from './player/avatarLod.js';
import { createVehicleSight } from './ui/vehicleSight.js';
import { launchSlotWorld, LAUNCH_TAIL } from './world/vehicleRig.js';
import { configureVehicleModels, createVehicleModel } from './world/vehicleModels.js';
import { createDeployProp } from './player/deployProps.js';
import { createMuzzleFlash } from './player/muzzleFlash.js';
import { VEHICLE_TYPES } from '/shared/vehicles.js';
import { createTeamLobby } from './ui/teamLobby.js';
import { createLobbyChat } from './ui/lobbyChat.js';
import { createTeamHud } from './ui/teamHud.js';
import { createSettingsMenu } from './ui/settingsMenu.js';
import { onSettingsChange, renderKeyHints, keyHint, getSettings, mapKey } from './core/settings.js';
import { createLobbyShowcase } from './ui/lobbyShowcase.js';
import { recordMatch, isNewMatchEnd, loadNickname, saveNickname, loadStats, levelOf, xpForMatch } from './ui/playerStats.js';
import { renderCharacterPortraits, renderWeaponPortraits, renderParachutePortraits } from './ui/loadoutPortraits.js';
import { CHARACTER_OPTIONS, STARTING_WEAPON_OPTIONS, PARACHUTE_OPTIONS } from '/shared/loadout.js';
import { SIGHTS } from '/shared/sights.js';
import { isPlaneOccupied } from './world/aircraftDirector.js';
import { createFpsMeter } from './ui/fpsMeter.js';
import { createPingMeter } from './net/pingMeter.js';
import { createPerfOverlay } from './ui/perfOverlay.js';
import { preloadExternalModelAssets } from '/Modelos%203D/cocoraModels.js';
import { preloadCocoraModels, createCocoraModel, toToonMaterial, markSharedCocoraResource, restoreReleasedCocoraTextures, cocoraTextureReleaseStats, fetchCocoraModelBytes, releaseSharedCocoraModelBytes } from './world/cocoraAssets.js';
import { preloadEventLods } from './world/eventModels.js';
import { preloadAttachmentModels } from './player/attachmentModels.js';
import { preloadUnityNature } from './world/unityNature.js';
import { preloadElementosAssets } from './world/elementosAssets.js';
import { preloadOpeningsAssets } from './world/openingsAssets.js';
import { preloadParachuteModels } from './player/parachuteModel.js';
import { preloadTerrainTextures } from './world/terrainSplat.js';
import { preloadTerrainPbr, restoreTerrainPbr } from './world/terrainPbr.js';
import { preloadGroundCoverTextures, setGrassCards } from './world/groundCover.js';
import { lootItemLabel } from './world/loot.js';
import { createExplosivesFx, createExplosivesWarmGroup, createProjectileMesh } from './world/explosivesFx.js';
import { createQuarksExplosions } from './world/quarksExplosions.js';
import { DroneControl } from './player/droneControl.js';
import { createDecals } from './world/decals.js';
import { createGunFx } from './world/gunFx.js';
import { installBrowserShortcutGuard } from './core/browserShortcuts.js';
import { preloadSoldierModel, setSoldierGroundSampler, ensureSoldierCharacter, isSoldierCharacterReady, releaseSoldierCharacter } from './player/soldierAvatar.js';
import { createAvatarWarmGroup, addWarmAvatar, avatarWarmSpecs, runWhenIdle } from './player/avatarWarmUp.js';
import { createAvatarWarmWorker } from './player/avatarWarmPlan.js';
import { nextFrame } from './core/slicedWork.js';
import { doorGrip, interactSendAt } from './player/interactTimeline.js';
import { requestDrop } from './player/dropRequest.js';
import { captureFpWarnings, installFpDiag } from './ui/fpDiag.js';
import { createReplayRecorder } from './player/replayRecorder.js';
import { createKillcam } from './player/killcam.js';
import { createKillcamViewmodel } from './player/killcamViewmodel.js';
import { createPingMarkers } from './ui/pingMarkers.js';
import { createVoxelAvatar } from './player/avatar.js';
import { disposeWeaponMesh } from './player/weaponVariants.js';
import { installPageLifecycle } from './net/pageLifecycle.js';
import { installMobileShell, isMobileMode } from './core/mobile.js';
import { createTouchControls } from './core/touchControls.js';
import { hydrateIcons, setIconText } from './ui/icons.js';

const container = document.getElementById('game-container');
// Móvil o tableta (core/mobile.js): HUD compacto, apaisado a pantalla completa y controles táctiles; en el escritorio nada
installMobileShell();
// Tiempos de arranque (ms desde que se abrió la página): window.__boot.marks
const urlParams = new URLSearchParams(window.location.search);
const boot = (window.__boot = { marks: {} });
const bootMark = (name) => { boot.marks[name] = Math.round(performance.now()); };
bootMark('modulos');
// Últimos avisos de la primera persona para el diagnóstico (?diag o F9, ui/fpDiag.js)
captureFpWarnings();
// Pantalla de carga (client/index.html): avanza con cada fase real del arranque
const loadingUi = window.__loading || { set() {}, get: () => 100, done() {} };
loadingUi.set(14, 'Preparando el motor 3D…');
// ?shaderfrio: cambia el texto de todos los shaders para medir la compilación como en una primera visita
// (el navegador guarda en disco los programas ya compilados)
if (urlParams.has('shaderfrio')) THREE.ShaderChunk.common += `\n// shaderfrio ${Date.now()}`;

const scene = new THREE.Scene();
installAvatarMatrixPass(scene); // atajos de las matrices de los soldados (avatarMatrices.js)
installMatrixPolicy(scene); // la escena no fuerza a recalcular todas las matrices en cada fotograma (matrixPolicy.js)
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.06, 1150);

let quality = readQualityPreset();
// Calidad «movil»: tamaño máximo de las texturas al cargarlas (antes de cualquier descarga; core/textureBudget.js)
setTextureLimits(quality);
if (quality.cheapMaterials) installCheapLighting();
setGrassCards(quality.grass?.cards);
let renderer;
try {
  renderer = await createRenderer(container, quality);
} catch (err) {
  // three r187 solo dibuja con WebGL 2: un navegador sin él (Safari anterior a iOS 15, WebGL desactivado) se quedaba en
  // la pantalla de carga sin decir nada
  loadingUi.set(14, 'Este navegador no puede dibujar el juego (necesita WebGL 2). Prueba con Chrome, Edge o Safari actualizados.');
  throw err;
}
// Comprobar errores de shader obliga a esperar cada compilación en el primer dibujo: solo con ?debug
if (renderer.debug && !urlParams.has('debug')) renderer.debug.checkShaderErrors = false;
// Las texturas del mundo sueltan su imagen decodificada tras subirla (cocoraAssets.js): si el contexto se pierde y
// vuelve, se releen de los GLB (three ya vuelve a subir todo lo demás)
// (las del terreno se piden ya al perderlo: cuando vuelva y three las suba, tienen que tener sus datos)
renderer.domElement.addEventListener('webglcontextlost', () => {
  restoreTerrainPbr().catch((err) => console.warn('[main] terreno sin recuperar tras perder el contexto:', err));
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  Promise.all([restoreReleasedCocoraTextures(), restoreTerrainPbr()]).catch((err) => console.warn('[main] texturas sin recuperar tras perder el contexto:', err));
});
bootMark('renderer');
loadingUi.set(18, 'Cargando modelos, sonidos y texturas…');
// Resolución interna reducida + reescalado con nitidez (solo WebGLRenderer). ?escala=1 dibuja a resolución nativa.
const scaleOverride = readScaleOverride();
/** Preset con la resolución interna acotada a su presupuesto de píxeles para el tamaño actual de la ventana. */
const fitToScreen = (q) => budgetedPreset(q, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
const upscaler = renderer.isWebGLRenderer
  ? new SceneUpscaler(renderer, { scale: scaleOverride ?? fitToScreen(quality).renderScaleMax, samples: quality.msaaSamples, filter: quality.upscaleFilter })
  : null;
// Postproceso de pmndrs (core/postFx.js: nitidez, brillo, color y viñeta) en calidad media y alta según Ajustes; al
// cambiar la combinación se crea un compositor nuevo (los efectos de un EffectPass se compilan juntos)
let postFx = null;
let postFxKey = '';
// El gobernador lo salta en su último escalón de GPU (applyGovernorLevels): el pase final va al tamaño del lienzo y no baja
// con la escala interna. Saltarlo no recompila: se conserva, y el pase de reescalado de siempre ya está compilado
let postFxBypassed = false;
/** Baile propio en la sala según el servidor ("id#n" o ''): con uno en curso, el menú de gestos ofrece pararlo. */
let lobbySelfEmote = '';
function applyPostFx() {
  const cfg = upscaler ? postFxConfig(quality.id, getSettings()) : null;
  const key = cfg ? `${cfg.bloom}|${cfg.grade}` : '';
  if (key === postFxKey) return;
  postFxKey = key;
  upscaler?.setPostFx(null);
  postFx?.dispose();
  postFx = cfg ? createPostFx(renderer, cfg) : null;
  upscaler?.setPostFx(postFxBypassed ? null : postFx);
}
applyPostFx();
onSettingsChange(applyPostFx);

const audio = new SoundEngine(AUDIO_CONFIG);
// Villancicos alrededor del árbol de Navidad gigante de la Plaza de Salento (map.christmasTree)
const christmasMusic = new ChristmasMusic(audio);
// La música del lobby se intenta encender ya al cargar (y el tema se descarga mientras tanto). Si el navegador lo
// permite (p. ej. Chrome en una dirección donde ya se jugó a menudo, o con la reproducción automática permitida)
// suena enseguida; si no, el audio queda en pausa y arranca con el primer clic, toque o tecla en CUALQUIER parte.
audio.init();
{
  const unlockAudio = () => {
    audio.init();
    for (const type of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(type, unlockAudio, true);
  };
  for (const type of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(type, unlockAudio, true);
}
// Modelos GLB de época (soldado animado, botín y armas): se cargan ANTES de crear jugadores para que ningún
// avatar use el modelo procedural antiguo
// Rapier (colisión exacta): mismas mallas que el servidor. ?fisica=legacy usa los raycasts anteriores.
const physicsReady = new URLSearchParams(window.location.search).get('fisica') === 'legacy'
  ? Promise.resolve()
  : initPhysicsEngine({
    // La misma descarga que el dibujo de las edificaciones (cocoraAssets: una sola vez para los dos)
    loadAsset: (rel) => fetchCocoraModelBytes(rel)
  }).catch((err) => console.warn('[physics] Rapier no disponible, se usan los raycasts anteriores:', err));
const nextSeedPromise = fetch('/api/next-seed')
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => (Number.isInteger(j?.seed) ? j.seed : DEFAULT_MAP_SEED))
  .catch(() => DEFAULT_MAP_SEED);
const preloadJobs = [
  nextSeedPromise,
  preloadExternalModelAssets(),
  preloadCocoraModels(),
  // Versiones lejanas del evento de Navidad (árbol de la plaza): sin texturas, usan las del modelo completo
  preloadEventLods(),
  // Miras y silenciador GLB: antes del primer arma en mano, del botín del suelo y de la armería
  preloadAttachmentModels(),
  preloadUnityNature(),
  preloadElementosAssets(),
  preloadOpeningsAssets(),
  preloadParachuteModels(),
  // Los uniformes de 'auto' y el personaje propio; los de los demás, al verlos en la sala (needCharacter)
  preloadSoldierModel([loadSavedLoadout().character]),
  preloadTerrainTextures(),
  // Terreno realista (salvo ?toon o calidad mínima, y salvo en los teléfonos: varias lecturas por capa y píxel); el renderer dice si van comprimidas
  quality.terrainPbr === false && urlParams.get('pbr') !== '1' ? null : preloadTerrainPbr(renderer, quality.id),
  preloadGroundCoverTextures(),
  prepareSimplifier(), // versiones lejanas de la vegetación (foliage.js)
  physicsReady
];
let preloadDone = 0;
for (const job of preloadJobs) {
  Promise.resolve(job).finally(() => loadingUi.set(18 + (++preloadDone / preloadJobs.length) * 37));
}
await Promise.all(preloadJobs);
releaseSharedCocoraModelBytes();
bootMark('recursos');
loadingUi.set(56, 'Generando el valle del Cocora…');
const world = new VoxelWorld(scene);
world.applyQualityPreset(quality);
world.applyPointLightBudget(quality.pointLights ?? 6);
world.groundCover.setCoverage(Boolean(quality.foliageCoverage)); // antes de compilar nada; no se toca en caliente
// Se arma de una vez el mapa de la próxima partida (si el servidor no responde, el de siempre)
// Por fases, cediendo el hilo entre una y otra: la página no queda congelada ~4 s al cargar
let currentMap = await world.buildFromSeedAsync(await nextSeedPromise, (k) => loadingUi.set(56 + k * 22));
let nextMapPending = false;
bootMark('mundo');
// Pies de los soldados sobre el suelo real (escaleras, puentes, laderas); lee siempre el mapa vigente
setSoldierGroundSampler((x, z, refY) => currentMap?.getGroundHeightAt?.(x, z, refY) ?? NaN);

const localPlayer = new LocalPlayerController(scene, camera, renderer.domElement, audio);
// Arma en mano en calidad baja: sin mapa de entorno (lo más caro de su shader en gráfica integrada)
localPlayer.fpRig.setLowDetail(Boolean(quality.lowDetail));
// Teléfono: el vigilante de los packs de primera persona espera más antes de dar una construcción por atascada. Con la
// CPU de un teléfono (medido con la CPU ×4) las fases de interpretar y texturas pasaban de 20 s sin estar atascadas: se
// abandonaban, se veía el arma de siempre y el reintento volvía a empezar de cero, una y otra vez
if (quality.mobile) {
  localPlayer.fpRig.buildPhaseMaxMs *= 2.5;
  localPlayer.fpRig.buildTotalMaxMs *= 2;
}
// El botín consulta qué armas lleva el jugador (para el aviso «CAMBIAR … POR …»)
world.lootHolder = localPlayer;

/**
 * Grupos ocultos que solo están para precalentar la GPU (core/quality.js warmGroups): materiales de las explosiones y un
 * vehículo de cada tipo (en la escena antes del primer warmUpGpu, que los compila; la cola de calentamiento los dibuja
 * una vez con la pantalla de carga). Los avatares de muestra van aparte (startAvatarWarm), fuera de la escena.
 */
const warmGroupList = [];
const gpuWarmUp = createGpuWarmUp({
  renderer,
  scene,
  camera,
  localPlayer,
  world,
  // Con el reescalado la escena se dibuja en una textura (otra variante de cada shader que en el canvas)
  getSceneTarget: () => (upscaler && upscaler.scale < 0.999 ? upscaler.target : null),
  extraScenes: () => (upscaler ? [{ scene: upscaler.quadScene, camera: upscaler.quadCamera }] : []),
  warmGroups: () => warmGroupList
});

// Modo depuración (?debug en la URL): expone objetos internos para medir rendimiento desde la consola.
if (new URLSearchParams(window.location.search).has('debug')) {
  window.__cocoro = { THREE, renderer, scene, camera, world, localPlayer };
}

// Preparar la GPU con el mapa del lobby (los materiales y variantes de shader se reutilizan en la partida).
// Los shaders se compilan en paralelo (KHR_parallel_shader_compile) y la escena 3D no se dibuja hasta que
// estén listos: dibujar con un programa a medio compilar congelaba la página varios segundos. El menú (HTML)
// responde mientras tanto.
let gpuReady = false;
loadingUi.set(80, 'Compilando shaders…');
// Materiales de las explosiones y un vehículo de cada tipo (vidrio toon transparente, rotores...), ocultos: en la escena
// ya para este primer precalentado (su lista de trabajo sale de scene.children al llamarlo)
{
  const explosivesWarm = createExplosivesWarmGroup();
  scene.add(explosivesWarm);
  warmGroupList.push(explosivesWarm);
  configureVehicleModels({
    makeMat: toToonMaterial, markShared: markSharedCocoraResource, createModel: createCocoraModel,
    createDeployed: createDeployProp, createFlash: createMuzzleFlash
  });
  const vehicleWarm = new THREE.Group();
  vehicleWarm.name = 'vehicleWarmUp';
  vehicleWarm.visible = false;
  vehicleWarm.matrixWorldAutoUpdate = false;
  vehicleWarm.position.set(0, -4000, 0);
  vehicleWarm.scale.setScalar(1e-3);
  for (const type of Object.keys(VEHICLE_TYPES)) vehicleWarm.add(createVehicleModel(type));
  vehicleWarm.updateMatrixWorld(true);
  skipMatrixWhileHidden(vehicleWarm); // ~535 piezas ocultas toda la partida: el recorrido de la escena no entra
  scene.add(vehicleWarm);
  warmGroupList.push(vehicleWarm);
}

/**
 * Estado del mundo de una partida (GAME_STARTED y JOINED_MIDGAME; serializeWorldState del servidor): el mapa de la
 * semilla (ya armado en la sala si coincide), botín por tramos, puertas, ventanas, daños, fauna, avión y tormenta.
 * @returns {Promise<boolean>} el botín (syncLootSliced) para el precalentado de la partida
 */
function applyMatchWorld(data) {
  if (world.builtSeed !== data.seed) {
    currentMap = world.buildFromSeed(data.seed);
    minimap.bake(currentMap);
  }
  // Botín por tramos (los datos ya; los modelos en los fotogramas siguientes, antes de dibujar la escena)
  const lootSync = world.syncLootSliced(data.loot || []);
  world.syncDoors(data.doors || []);
  world.syncBrokenWindows(data.brokenWindows || []);
  world.syncHouseDamage(data.houseDamage || []);
  world.syncBridgeDamage(data.bridgeDamage || []);
  world.syncWildlife(data.wildlife || []);
  planeState = data.plane;
  stormState = data.storm;
  world.resetPlaneTracking(planeState);
  return lootSync;
}

/**
 * Al empezar (o entrar a mitad de) una partida: con el botín ya creado (syncLootSliced, por tramos), precalentar la GPU
 * con la escena completa y dibujarla. Una partida nueva antes de acabar deja a medias el botín de la anterior.
 * @param {Promise<boolean>} lootSync
 */
function startMatchWarmUp(lootSync) {
  const match = ++matchWarmToken;
  // Un error al crear el botín o al calentar no puede dejar la partida sin dibujar: se avisa y se dibuja igual
  const warn = (err) => console.warn('[main] precalentado de la partida incompleto:', err);
  const drawAnyway = (err) => {
    warn(err);
    if (match === matchWarmToken) gpuReady = true;
  };
  lootSync.catch(warn).then(async () => {
    if (match !== matchWarmToken) return; // otra partida empezó (si el botín quedó a medias por otra razón, se sigue: nunca sin dibujar)
    // Avatares de muestra que no dio tiempo a calentar en la sala: ahora, con la escena aún sin dibujar. Si se pulsó
    // Jugar antes de que acabara la precarga de packs, el calentador aún no existe: se crea aquí y se termina igual
    // (y los personajes de esta partida que aún se estén bajando: unos segundos como mucho)
    await Promise.race([
      Promise.all([...net.remotePlayers.values()].map((e) => needCharacter(e.avatarInfo.character))),
      new Promise((r) => setTimeout(r, 4000))
    ]);
    if (match !== matchWarmToken) return;
    if (!avatarWarmer) startAvatarWarm();
    if (avatarWarmer && !avatarWarmer.done()) await Promise.resolve(avatarWarmer.finish(nextFrame)).catch(warn);
    if (match !== matchWarmToken) return;
    gpuWarmUp.warmUpGpu().catch(warn).then(async () => {
      if (match !== matchWarmToken) return;
      // ?previsualizar: antes del primer fotograma visible, la vista de verdad (la cámara ya en el avión) en un trocito del
      // destino, para pagar ahí las subidas y el mapa de sombras del primer dibujo del mundo. Medido (tarea 14b, fix 2):
      // sin beneficio claro frente al ruido del portátil, así que va apagado
      if (urlParams.has('previsualizar')) {
        await nextFrame();
        if (match !== matchWarmToken) return;
        prerenderView();
        await nextFrame();
      }
      if (match === matchWarmToken) gpuReady = true;
    }).catch(drawAnyway);
    gpuWarmUp.queueMapWarmUp();
  }).catch(drawAnyway);
}

const _prerenderViewport = new THREE.Vector4();
/**
 * Dibuja la escena desde la cámara de ahora en 64×36 píxeles de su destino (la textura del reescalado; con el lienzo a
 * escala 1 no se hace: se vería un instante) con el mapa de sombras: sube lo que vaya a verse en el primer fotograma.
 * Solo con ?previsualizar (experimento: sin beneficio claro medido).
 */
function prerenderView() {
  const target = upscaler && upscaler.scale < 0.999 ? upscaler.target : null;
  if (!target || !renderer.isWebGLRenderer) return;
  const prev = renderer.getRenderTarget();
  renderer.getViewport(_prerenderViewport);
  const scissorTest = renderer.getScissorTest();
  try {
    renderer.setRenderTarget(target);
    renderer.setViewport(0, 0, 64, 36);
    renderer.setScissor(0, 0, 64, 36);
    renderer.setScissorTest(true);
    if (renderer.shadowMap.enabled) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
  } catch (err) {
    console.warn('[gpu] vista previa:', err?.message || err);
  } finally {
    renderer.setScissorTest(scissorTest);
    renderer.setViewport(_prerenderViewport);
    renderer.setRenderTarget(prev);
  }
}
let matchWarmToken = 0;

/**
 * Avatares de muestra (player/avatarWarmUp.js + avatarWarmPlan.js): en la sala, tras la precarga de packs, un paso por
 * momento libre y sin entrada del jugador (crear un avatar, subir una textura o dibujar una pieza con un programa nuevo
 * en una escena mínima). Sus programas quedan enlazados y sus texturas en la GPU antes de la partida (al subir al avión
 * y al aterrizar eran tirones de 0.5-1.7 s) sin alargar la pantalla de carga ni trabar el menú. Si la partida empieza
 * antes de acabar, startMatchWarmUp hace lo que falte en la transición (la escena aún no se dibuja).
 * ?warmsincompilar: sin compileAsync previo de cada pieza (para comparar).
 */
const avatarWarmGroup = createAvatarWarmGroup(); // fuera de la escena: no lo recorren ni warmUpGpu ni la cola
const avatarWarmStats = (boot.avatarWarm = { maxStepMs: 0, steps: 0, maxKind: '', ms: 0 });
let avatarWarmer = null;
/** Personajes que calienta avatarWarmer: se le añaden los que llegan después (needCharacter). */
let avatarWarmSpecList = [];
let avatarWarmRunning = false;
function runAvatarWarm() {
  avatarWarmRunning = true;
  return runWhenIdle(avatarWarmer, { canRun: () => !ui.lobbyScreen.classList.contains('hidden'), stats: avatarWarmStats }).then(() => {
    avatarWarmRunning = false;
  });
}

/**
 * Hace falta este personaje (alguien de la sala lo lleva): se carga si aún no está y se calienta (texturas a la GPU) en los
 * momentos libres, como los del arranque. Sin avatar a medias: la sala y la partida rehacen el suyo al estar listo.
 * @param {string} id
 */
async function needCharacter(id) {
  if (isSoldierCharacterReady(id)) return;
  await ensureSoldierCharacter(id);
  if (!avatarWarmer || avatarWarmSpecList.some(([c]) => c === id)) return;
  avatarWarmSpecList.push([id, false]);
  if (!avatarWarmRunning) runAvatarWarm();
}
function startAvatarWarm() {
  if (avatarWarmer || !renderer.isWebGLRenderer) return;
  const t0 = performance.now();
  const lights = gpuWarmUp.sceneLights();
  const withCompile = !urlParams.has('warmsincompilar');
  avatarWarmSpecList = avatarWarmSpecs(isSoldierCharacterReady);
  avatarWarmer = createAvatarWarmWorker({
    specs: avatarWarmSpecList,
    createAvatar: (id, local) => addWarmAvatar(avatarWarmGroup, id, local),
    compilePart: withCompile ? (part) => gpuWarmUp.compileIsolated(part, lights).catch(() => {}) : null,
    drawPart: (part) => gpuWarmUp.drawIsolated(part, lights),
    uploadTexture: (tex) => renderer.initTexture(tex)
  });
  runAvatarWarm().then(() => {
    avatarWarmStats.ms = Math.round(performance.now() - t0);
    bootMark('avatares');
    startDeferredAudio();
  });
}

/**
 * Sonidos raros (sampleBank.js DEFERRED_SAMPLE): tras los avatares, en la sala, un archivo por momento libre y sin
 * entrada del jugador (como los avatares). Si la partida empieza antes, onGameStarted termina lo que falte.
 */
const audioDeferredStats = (boot.audioDeferred = { maxStepMs: 0, steps: 0, maxKind: '', ms: 0 });
function startDeferredAudio() {
  const t0 = performance.now();
  audio.loadSampleBank().then(() => {
    if (!audio.deferredSamplesWorker) return;
    runWhenIdle(audio.deferredSamplesWorker(), { canRun: () => !ui.lobbyScreen.classList.contains('hidden'), stats: audioDeferredStats }).then(() => {
      audioDeferredStats.ms = Math.round(performance.now() - t0);
      bootMark('sonidos');
    });
  });
}

gpuWarmUp.warmUpGpu().then(() => {
  gpuReady = true;
  bootMark('shaders');
  loadingUi.set(88, 'Subiendo el mapa a la tarjeta gráfica…');
  boot.programsAtShaders = renderer.info.programs?.map((p) => p.name || p.type || '?') ?? [];
  gpuWarmUp.queueMapWarmUp();
  // Primera persona: brazos del pack y arma blanca listos, y los bytes de los demás packs, en segundo plano antes de la
  // primera partida (así nunca asoma el viewmodel de siempre mientras carga uno; viewmodel.preloadPacks)
  localPlayer.fpRig.preloadPacks(renderer).then((bytes) => {
    boot.fpPackBytes = bytes;
    bootMark('packs');
    startAvatarWarm();
  });
});

// Tamaño del lienzo: con la ventana y también con el contenedor (si la página arrancó oculta o minimizada, el
// navegador puede dar 0 × 0 y no volver a emitir 'resize' al mostrarse: el lienzo quedaba en 0 × 0 y todo negro)
function applyViewportSize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!(w > 0 && h > 0)) return; // oculta: se conserva el tamaño anterior
  // La cámara del arma siempre (nace con el tamaño de la ventana al crear el jugador, segundos después que el renderer:
  // minimizada en la carga salía con aspecto NaN y, de vuelta al mismo tamaño, nada la arreglaba)
  localPlayer.onResize(w / h);
  const size = renderer.getSize(_viewportSize);
  if (size.x === w && size.y === h) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  onViewportResized?.();
}
/** Se asigna al crear la resolución dinámica: rehace sus límites con el presupuesto de píxeles de la nueva ventana. */
let onViewportResized = null;
const _viewportSize = new THREE.Vector2();
window.addEventListener('resize', applyViewportSize);
if (typeof ResizeObserver === 'function') new ResizeObserver(applyViewportSize).observe(container);

const ui = queryUiElements();

let planeState = null;
let stormState = null;
let myNickname = '';
// Personaje y arma inicial del selector de la sala (se reemplaza por el picker cuando existe el DOM)
let loadout = loadSavedLoadout();
const hudCache = createHudCache();

// Repetición al morir: se graba lo dibujado de cada jugador y los disparos (replayRecorder.js); al morir a manos de
// alguien se repiten los últimos 10 s desde sus ojos (killcam.js)
const replayRecorder = createReplayRecorder();
const killcamViewmodel = createKillcamViewmodel(localPlayer);
const killcam = createKillcam({
  scene,
  camera,
  recorder: replayRecorder,
  makeAvatar: (info) => createVoxelAvatar(info.name, info.colorIdx, false, info.weaponSkins, info.character, info.parachute),
  viewmodel: killcamViewmodel,
  realVehicleRoot: (id) => {
    const e = vehicleView.get(id);
    if (e) vehicleProxies.release(e);
    return e?.root ?? null;
  },
  deathCrate: (pos) => {
    for (const [id, item] of world.lootItemsData) {
      if (item.type === 'crate' && item.ownerName === myNickname && Math.hypot(item.x - pos.x, item.z - pos.z) < 3) {
        return world.lootMeshes.get(id) ?? null;
      }
    }
    return null;
  },
  makeProjectile: (type) => createProjectileMesh(type),
  disposeProjectile: (mesh) => disposeWeaponMesh(mesh),
  explode: (data) => {
    explosivesFx.explode(data);
    const d = Math.hypot(data.x - camera.position.x, data.y - camera.position.y, data.z - camera.position.z);
    if (data.kind === 'dud') audio.playGrenadeBounce?.(d, data);
    else if (data.kind === 'smoke') audio.playSmokeGrenade?.(d, data);
    else if (data.kind === 'fire') audio.playMolotov?.(d, data);
    else audio.playExplosion(d, data);
  },
  emitShot: (shot, muzzle, firstPerson) => {
    const from = muzzle || shot.origin;
    if (!from || !shot.endPoint) return;
    if (shot.weapon !== 'fists') {
      world.spawnShotFX(from, shot.endPoint, shot.hitPlayer, shot.extraEnds, null);
      gunFx.emitImpact(shot.endPoint, shot.origin, Boolean(shot.hitPlayer));
      _replayFwd.set(shot.endPoint.x - from.x, shot.endPoint.y - from.y, shot.endPoint.z - from.z);
      // En sus manos el fogonazo ya lo pone el arma en pantalla (el del mundo taparía la vista)
      if (!firstPerson && _replayFwd.lengthSq() > 1e-4) gunFx.emitShot({ weapon: shot.weapon, muzzle: from, forward: _replayFwd.normalize() });
    }
    const d = Math.hypot(from.x - camera.position.x, from.y - camera.position.y, from.z - camera.position.z);
    audio.playShot(shot.weapon, d, from, Boolean(shot.suppressed));
  }
});
const _replayFwd = new THREE.Vector3();
// Marcas (shared/pings.js): rueda del ratón o L marcan lo que hay en la mira; las ven tus compañeros
const pingMarkers = createPingMarkers({
  camera,
  getSelfId: () => net.selfId,
  getSelfPos: () => (localPlayer.alive ? localPlayer : camera.position),
  getTargetPos: (id) => {
    const e = net.remotePlayers.get(id);
    return e && e.alive && e.avatarShown !== false ? e.avatar?.root.position ?? null : null;
  },
  onAdd: (ping) => audio.playPing?.(ping.kind)
});
const _pingDir = new THREE.Vector3();
const _pingTo = new THREE.Vector3();
let lastPingAt = 0;
/** Qué hay en la mira: un enemigo a la vista, un objeto, un vehículo o el punto del suelo. */
localPlayer.onPingRequest = () => {
  const now = performance.now();
  if (now - lastPingAt < 350 || !currentMap || !localPlayer.alive) return;
  lastPingAt = now;
  const cam = camera.position;
  camera.getWorldDirection(_pingDir);
  const wall = raycastVoxels(currentMap, cam, _pingDir, 500);
  const wallDist = wall.hit ? wall.dist : 500;
  // Enemigo: el más cercano a la línea de la mira (con más holgura cuanto más lejos) y sin pared delante
  let enemy = null;
  let bestScore = Infinity;
  for (const e of net.remotePlayers.values()) {
    if (!e.alive || !e.avatar || e.avatarShown === false || net.relationTo(e) === 'ally') continue;
    if (e.state === PLAYER_STATE.PLANE || e.state === PLAYER_STATE.LOBBY) continue;
    _pingTo.copy(e.avatar.root.position).setY(e.avatar.root.position.y + 1.1).sub(cam);
    const along = _pingTo.dot(_pingDir);
    if (along < 1 || along > Math.min(400, wallDist + 1.5)) continue;
    const perp = _pingTo.addScaledVector(_pingDir, -along).length();
    const tol = 1.1 + along * 0.015;
    if (perp < tol && perp / tol < bestScore) {
      bestScore = perp / tol;
      enemy = e;
    }
  }
  if (enemy) {
    const p = enemy.avatar.root.position;
    net.sendPing({ kind: 'enemy', x: p.x, y: p.y + 1.9, z: p.z, targetId: enemy.id });
    return;
  }
  if (!wall.hit) return; // al cielo: nada que marcar
  const hx = cam.x + _pingDir.x * wall.dist;
  const hy = cam.y + _pingDir.y * wall.dist;
  const hz = cam.z + _pingDir.z * wall.dist;
  // Objeto del suelo cerca del punto
  let item = null;
  let itemD = 1.8;
  for (const it of world.lootItemsData?.values() || []) {
    const d = Math.hypot(it.x - hx, (it.y ?? hy) - hy, it.z - hz);
    if (d < itemD) {
      itemD = d;
      item = it;
    }
  }
  if (item) {
    net.sendPing({ kind: 'loot', x: item.x, y: (item.y ?? hy) + 0.6, z: item.z, label: lootItemLabel(item) || undefined });
    return;
  }
  const veh = vehicleView.nearest(hx, hz, 1.5);
  if (veh) {
    const vp = veh.root.position;
    net.sendPing({ kind: 'vehicle', x: vp.x, y: vp.y + 2, z: vp.z, label: VEHICLE_TYPES[veh.type]?.name });
    return;
  }
  net.sendPing({ kind: 'go', x: hx, y: hy + 0.2, z: hz });
};

/** Retraso con que se dibuja a los demás (ms): un evento que llega ahora se ve dentro de esto. */
const drawDelayMs = () => net.serverClock?.delay ?? 100;

// La grabadora copia los campos: un solo objeto para todos (a 165 Hz con 26 jugadores eran miles por segundo). Cada tipo de
// entidad escribe todos los suyos; los que no lleva vuelven a su valor por defecto
const _rec = {};
function replayFields(x, y, z, yaw, pitch) {
  _rec.x = x;
  _rec.y = y;
  _rec.z = z;
  _rec.yaw = yaw;
  _rec.pitch = pitch;
  _rec.look = _rec.phase = _rec.speed = _rec.state = _rec.mode = _rec.equipped = undefined;
  _rec.sliding = _rec.crouch = _rec.healing = _rec.ads = _rec.shield = _rec.roll = _rec.steer = _rec.rotor = _rec.veh = _rec.seat = undefined;
  return _rec;
}
/** Datos del propio jugador para su doble: el mismo objeto mientras no cambien. */
let _ownReplayInfo = null;
function ownReplayInfo(lp) {
  if (!lp.avatarInfo) return null;
  if (_ownReplayInfo?.from !== lp.avatarInfo || _ownReplayInfo.weaponSkins !== lp.weaponSkins) {
    _ownReplayInfo = { ...lp.avatarInfo, weaponSkins: lp.weaponSkins, from: lp.avatarInfo };
  }
  return _ownReplayInfo;
}

/** Guarda lo dibujado este fotograma (el propio vivo y los demás visibles) para la repetición. */
function recordReplayFrame() {
  const now = performance.now();
  const lp = localPlayer;
  if (lp.active && lp.alive && lp.avatar && net.selfId && lp.state !== PLAYER_STATE.PLANE && lp.state !== PLAYER_STATE.LOBBY) {
    const p = lp.avatar.root.position;
    const f = replayFields(p.x, p.y, p.z, lp.avatar.root.rotation.y, lp.pitch);
    f.look = lp.yaw;
    f.phase = lp.renderWalkPhase ?? lp.walkPhase;
    f.speed = Math.hypot(lp.vx || 0, lp.vz || 0);
    f.state = lp.state;
    f.mode = lp.drawnMode ?? lp.moveMode;
    f.equipped = lp.equipped;
    f.sliding = lp.isSliding;
    f.crouch = lp.isCrouching;
    f.healing = lp.isHealing;
    f.ads = lp.aimingZoom && lp.state === PLAYER_STATE.GROUND;
    f.shield = lp.shield;
    f.veh = lp.state === PLAYER_STATE.VEHICLE ? lp.vehicleId : null;
    f.seat = lp.seat;
    replayRecorder.record(net.selfId, now, f, ownReplayInfo(lp));
  }
  for (const e of net.remotePlayers.values()) {
    if (!e.alive || e.drawnFrame !== net.drawFrame) continue; // solo si se animó en este fotograma
    if (e.state === PLAYER_STATE.PLANE || e.state === PLAYER_STATE.LOBBY) continue;
    const p = e.avatar.root.position;
    const f = replayFields(p.x, p.y, p.z, e.avatar.root.rotation.y, e.pitch || 0);
    f.look = e.yaw;
    f.phase = e.drawnPhase;
    f.speed = e.drawnSpeed;
    f.state = e.state;
    f.mode = e.drawnMode;
    f.equipped = e.equipped;
    f.sliding = e.isSliding;
    f.crouch = e.isCrouching;
    f.healing = e.isHealing;
    f.ads = e.ads;
    f.shield = e.shield;
    f.veh = e.state === PLAYER_STATE.VEHICLE ? e.vehicleId : null;
    f.seat = e.seat;
    replayRecorder.record(e.id, now, f, e.avatarInfo);
  }
  // Drones (la pose dibujada, con la inclinación del cuerpo)
  if (world.dronesById?.size) {
    for (const d of world.dronesById.values()) {
      const p = d.root.position;
      replayRecorder.record(
        `drn:${d.id}`,
        now,
        { x: p.x, y: p.y, z: p.z, yaw: d.yaw, pitch: d.holder.rotation.x, roll: d.holder.rotation.z },
        { type: d.type, owner: d.state?.owner ?? null, fired: d.state?.fired ? [...d.state.fired] : null }
      );
    }
  }
  // Pistas que ya acabaron (proyectiles que estallaron, drones que se fueron), cada pocos segundos
  if (now - (recordReplayFrame.prunedAt || 0) > 3000) {
    recordReplayFrame.prunedAt = now;
    replayRecorder.prune(now);
  }
  // Vehículos (los destruidos no: su carcasa no se mueve)
  vehicleView.forEach((v) => {
    if (v.burnt || !v.states.length) return;
    const r = v.root;
    const f = replayFields(r.position.x, r.position.y, r.position.z, r.rotation.y, -r.rotation.x);
    f.roll = r.rotation.z;
    f.speed = v.drawnSpeed || 0;
    f.steer = v.drawnSteer || 0;
    f.rotor = v.drawnRotor || 0;
    // Torreta y arma (en `look` y `phase`, que los vehículos no usan): hacia dónde apuntaban
    f.look = v.rig?.aimYaw ?? 0;
    f.phase = v.rig?.aimPitch ?? 0;
    v.replayInfo ??= { vehicleType: v.type, vehicleId: v.id };
    v.replayKey ??= `veh:${v.id}`;
    replayRecorder.record(v.replayKey, now, f, v.replayInfo);
  });
}
// Mira del tanque y de la rampa del camión, y el círculo de su cañón (ui/vehicleSight.js)
const vehicleSight = createVehicleSight(ui.hudScreen);
const hudSensorState = createHudSensorState(CLIENT_PERF_CONFIG.hudSensorIntervalSec);
const getMap = () => currentMap;
const getPlaneState = () => planeState;
const getStormState = () => stormState;
/** Oculta óptica, retícula, visión nocturna y filtro verde (muerte, fin de partida, volver a la sala) y sincroniza la caché del HUD. */
function hideOpticsUi() {
  vehicleSight.hide();
  ui.sniperScopeOverlay?.classList.add('hidden');
  ui.reflexReticle?.classList.add('hidden');
  ui.nvOverlay?.classList.add('hidden');
  ui.gameContainer?.classList.remove('nv-active');
  hudCache.scopeHidden = true;
  hudCache.reflexHidden = true;
  hudCache.nvHidden = true;
  hudCache.nvActive = false;
  hudCache.scopeKey = 'none';
}
const hud = createHud({ ui, localPlayer, camera, world, hudCache, hudSensorState, getMap, getPlaneState, getStormState });
// Arcos rojos alrededor de la mira que señalan de dónde viene cada golpe recibido
const damageIndicator = createDamageIndicator();
// Al morir: pantalla de eliminado (deathScreen.js), la repetición, y abajo la información (deathSummary.js)
const damageLog = createDamageLog();
const deathScreen = createDeathScreen();
const deathInfo = createDeathInfo();
let lifeStartedAt = performance.now(); // para el «tiempo vivo»
let roundCutAt = 0; // Equipos: cuándo empieza la siguiente ronda
function hideDeathUi() {
  deathScreen.hide();
  deathInfo.hide();
}
function resetDeathSummary() {
  damageLog.clear();
  hideDeathUi();
  lifeStartedAt = performance.now();
  roundCutAt = 0;
}
const minimap = createMinimap({
  canvas: ui.minimapCanvas,
  world,
  localPlayer,
  getStormState,
  getPlaneState,
  getAirdrops: () => airdropFx,
  getPings: () => pingMarkers.list()
});
minimap.bake(currentMap);
const killfeed = createKillfeed(ui.killfeed);
const lobby = createLobby({
  ui,
  getSelfId: () => net.selfId,
  onKick: (id) => net.kickPlayer(id),
  onTransferHost: (id) => net.transferHost(id)
});
// Granadas, cohetes y minas en vuelo, explosiones, humo y fuego
// Huecos de bala y quemados de explosiones que quedan en paredes y suelo
const decals = createDecals(scene, () => currentMap, () => localPlayer);
// Vainas que caen y humo del cañón al disparar
const gunFx = createGunFx(scene, () => currentMap, () => localPlayer);
world.impactFxExternal = true; // sin los cuadritos amarillos de impacto: polvo, astillas y chispas de gunFx
const _remoteMuzzle = new THREE.Vector3();
const _selfMuzzle = new THREE.Vector3();
const _selfFwd = new THREE.Vector3();
const _selfUp = new THREE.Vector3();
const _selfQuat = new THREE.Quaternion();
const _selfPin = new THREE.Vector3();
const _selfEye = new THREE.Vector3();
const _liveMuzzle = new THREE.Vector3();
const _liveEye = new THREE.Vector3();
const _liveFwd = new THREE.Vector3();
const _liveUp = new THREE.Vector3();

/**
 * Trazadoras propias en primera persona: su inicio sigue a la cámara y al arma de ESTE fotograma (tras mover la cámara,
 * antes de dibujar), así no se ladean al correr de lado ni se separan de la boca con el clip de disparo.
 */
function refreshOwnTracers() {
  if (localPlayer.viewMode !== 'first' || !world.anyPinnedTracer()) return;
  const cam = localPlayer.camera;
  const live = localPlayer.getFirstPersonMuzzle(_liveMuzzle) ? _liveMuzzle : null; // también pone al día matrixWorld
  cam.getWorldPosition(_liveEye);
  cam.getWorldDirection(_liveFwd);
  _liveUp.set(0, 1, 0).applyQuaternion(cam.getWorldQuaternion(_selfQuat));
  world.refreshPinnedTracers(_liveEye, _liveFwd, _liveUp, live, localPlayer.fpRig.adsBlend || 0);
}
const _remoteFwd = new THREE.Vector3();
const _blastPos = new THREE.Vector3();
const _blastDir = new THREE.Vector3();

/**
 * Rebufo, gases y fogonazo al disparar un arma pesada (world/explosivesFx.launchBlast; tarea 18), para el propio y los
 * demás: el RPG-7 y el Javelin desde la cola del tubo al hombro (la dirección de su mirada); el mortero y el tatuco en la
 * boca del tubo emplazado, que además da el golpe hacia la base.
 */
function emitHeavyLaunchFx(data) {
  const wSpec = WEAPONS[data.weapon];
  if (!wSpec?.projectile) return;
  const self = data.shooterId === net.selfId;
  const entry = self ? null : net.remotePlayers.get(data.shooterId);
  const avatar = self ? localPlayer.avatar : entry?.avatar;
  if (wSpec.deploy === 'mortar') {
    if (avatar?.triggerDeployBlast?.(_blastPos, _blastDir)) explosivesFx.launchBlast(wSpec.projectile === 'tatuco' ? 'tatuco' : 'mortar', _blastPos, _blastDir, blastDistance(_blastPos));
    return;
  }
  if (wSpec.projectile !== 'rocket' && wSpec.projectile !== 'javelin') return;
  const yaw = self ? localPlayer.yaw : entry?.yaw || 0;
  const pitch = self ? localPlayer.pitch : entry?.pitch || 0;
  if (self) localPlayer.camera.getWorldDirection(_blastDir);
  else _blastDir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  // Cola del tubo: al hombro derecho, medio metro por detrás; a la altura del origen del disparo (los ojos o la boca del
  // tubo al hombro, validado por el servidor): vale de pie, agachado o cuerpo a tierra
  const px = self ? localPlayer.x : avatar?.root.position.x ?? data.origin.x;
  const pz = self ? localPlayer.z : avatar?.root.position.z ?? data.origin.z;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  _blastPos.set(px - cy * 0.18, data.origin.y - 0.05, pz + sy * 0.18).addScaledVector(_blastDir, -0.45);
  explosivesFx.launchBlast(wSpec.projectile, _blastPos, _blastDir, blastDistance(_blastPos));
}

/**
 * Sonido de un disparo de arma de vehículo (shared/vehicleWeapons.js `sound`): el de su arma de mano, sin las vainas
 * ni el cerrojo del arma propia; se oye desde la boca (también quien la maneja: va justo detrás).
 */
function vehicleShotSound(data) {
  const self = data.shooterId === net.selfId;
  const d = Math.hypot(data.origin.x - localPlayer.x, data.origin.y - localPlayer.y, data.origin.z - localPlayer.z);
  if (data.weapon === 'cannon') {
    // Cañón del tanque: estampido grave (la explosión grande, más aguda y corta) y el golpe del tubo
    const o = { distance: self ? 0 : d, maxHear: 600, sourcePos: self ? null : data.origin, jitter: 0.04 };
    audio.playSample?.('exp_heavy', { ...o, volume: 0.95, pitch: 1.3 });
    audio.playSample?.('launch_mortar', { ...o, volume: 0.8, pitch: 0.7 });
    return;
  }
  audio.playShot(data.weapon, self ? 0 : d, self ? null : data.origin, false, false);
}

/**
 * Fogonazo de un proyectil que sale de un vehículo (cañón, misil, cohete): la llamarada en la boca, hacia `dir`.
 * @param {{ origin: { x: number, y: number, z: number }, dir?: { x: number, y: number, z: number }, vweapon?: string }} data
 */
function emitVehicleLaunchFx(data) {
  if (!data.dir) return;
  const p = VEHICLE_WEAPONS[data.vweapon]?.projectile;
  if (!p) return;
  _blastDir.set(data.dir.x, data.dir.y, data.dir.z);
  _blastPos.set(data.origin.x, data.origin.y, data.origin.z);
  const d = blastDistance(_blastPos);
  explosivesFx.vehicleBlast(p === 'tank_shell' ? 'cannon' : p === 'veh_missile' ? 'missile' : 'podrocket', _blastPos, _blastDir, LAUNCH_TAIL[data.vweapon] || 0, d);
}

/**
 * Sacudida de la cámara con las armas de los vehículos (solo mueve la cámara, no la mira): la propia entera; las de los
 * demás, el cañón y el misil cuando disparan cerca.
 */
const VEHICLE_SHAKE = Object.freeze({
  tank_cannon: Object.freeze({ own: 0.16, sec: 0.5, nearM: 28 }),
  truck_missile: Object.freeze({ own: 0.1, sec: 0.7, nearM: 20 }),
  heli_rocket: Object.freeze({ own: 0.035, sec: 0.18, nearM: 0 }),
  turret_m2: Object.freeze({ own: 0.014, sec: 0.1, nearM: 0 }),
  turret_m240: Object.freeze({ own: 0.01, sec: 0.08, nearM: 0 }),
  heli_minigun: Object.freeze({ own: 0.006, sec: 0.07, nearM: 0 })
});
function vehicleShotShake(data) {
  const s = VEHICLE_SHAKE[data.vweapon];
  if (!s) return;
  let k = 0;
  if (data.vehicleId === localPlayer.vehicleId && localPlayer.alive) k = data.shooterId === net.selfId ? 1 : 0.7;
  else {
    const d = Math.hypot(data.origin.x - localPlayer.x, data.origin.y - localPlayer.y, data.origin.z - localPlayer.z);
    if (d < s.nearM) k = 0.6 * (1 - d / s.nearM);
  }
  // Una sacudida más fuerte en curso (una explosión) no la corta la ráfaga
  const now = localPlayer.shakeTimer > 0 ? (localPlayer.shakeIntensity * localPlayer.shakeTimer) / localPlayer.shakeDuration : 0;
  if (s.own * k > now) localPlayer.triggerCameraShake(s.own * k, s.sec);
}

const _ejectAt = new THREE.Vector3();
/** Sonidos de la recarga de los misiles y cohetes (vehicleReload.js): muestras del juego con otro tono. */
const RELOAD_CUE_SOUNDS = Object.freeze({
  hydraulic: Object.freeze({ name: 'smoke_hiss', volume: 0.3, pitch: 0.55 }),
  lock: Object.freeze({ name: 'rl_tube_lock', volume: 0.85, pitch: 0.6 }),
  ready: Object.freeze({ name: 'rl_hmg_charge', volume: 0.7, pitch: 0.75 }),
  shellIn: Object.freeze({ name: 'rl_mortar_round', volume: 0.8, pitch: 0.65 }),
  beltOpen: Object.freeze({ name: 'rl_lmg_open', volume: 0.7, pitch: 0.95 }),
  beltIn: Object.freeze({ name: 'rl_lmg_boxin', volume: 0.75, pitch: 0.95 }),
  beltClose: Object.freeze({ name: 'rl_lmg_close', volume: 0.7, pitch: 0.95 }),
  rocketIn: Object.freeze({ name: 'rl_tube_load', volume: 0.6, pitch: 1.25 })
});
function vehicleReloadCue(cue, pos) {
  const s = RELOAD_CUE_SOUNDS[cue];
  if (!s) return;
  const d = Math.hypot(pos.x - localPlayer.x, pos.y - localPlayer.y, pos.z - localPlayer.z);
  if (d > 60) return;
  audio.playSample?.(s.name, { volume: s.volume, pitch: s.pitch, distance: d, maxHear: 60, sourcePos: pos, jitter: 0.04 });
}

/** Distancia de la cámara a un efecto (lejos, launchBlast lo simplifica o no lo dibuja). */
function blastDistance(p) {
  const c = localPlayer.camera.position;
  return Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
}
/** Carga C4 (shared/config.js EXPLOSIVES): su detonador sale con cargas propias puestas. */
const C4_TYPE = 'v2:bomba-mochila';
const explosivesFx = createExplosivesFx(scene, () => currentMap, {
  // Calidad «movil»: humo de granada con menos bolas, más grandes (cubre lo mismo con menos capas transparentes)
  smokePuffs: quality.smokePuffs,
  addLightAnchor: world.addLightAnchor.bind(world),
  onScorch: (x, y, z, r) => decals.addScorch(x, y, z, r),
  // C4 pegado a un vehículo: cuelga de su modelo dibujado (tarea 17)
  getVehicleRoot: (id) => vehicleView.get(id)?.root || null,
  // Explosiones con partículas de three.quarks: solo con el renderizador WebGL (en WebGPU, los efectos de siempre)
  // (particleScale: «movil» con un 35 %; sin él, la mitad con lowDetail)
  // Misil o cohete de un vehículo: de qué riel o tubo salió y dónde está ahora (world/vehicles.js, vehicleRig.js)
  claimVehicleLaunch: (type, x, y, z) => vehicleView.claimLaunch(type, x, y, z),
  launchSlotWorld: (rig, w, k, pos, quat) => launchSlotWorld(rig, w, k, pos, quat),
  quarks: renderer.isWebGLRenderer ? createQuarksExplosions(scene, { lowDetail: Boolean(quality.lowDetail), particleScale: quality.particleScale }) : null,
  onBounce(x, y, z) {
    audio.playGrenadeBounce?.(Math.hypot(x - localPlayer.x, y - localPlayer.y, z - localPlayer.z), { x, y, z });
  },
  // Granada de mortero que cae: silbido cerca de donde va a caer (tarea 18)
  onIncoming(x, y, z, eta) {
    audio.playIncomingShell?.(Math.hypot(x - localPlayer.x, y - localPlayer.y, z - localPlayer.z), { x, y, z }, eta);
  }
});
// Paquete de suministros: C-130 y caja en paracaídas; al tocar suelo, humo verde que se ve desde lejos
let airdropSmokeId = 0;
// Vehículos de tierra (modelos por código con los materiales del juego; configureVehicleModels va arriba, antes del
// primer precalentado, con un vehículo de cada tipo oculto)
const vehicleView = createVehicleView(scene, { onReloadCue: vehicleReloadCue });
const vehicleProxies = createVehicleProxies(scene); // los aparcados, en pocas llamadas de dibujo
world.vehicleView = vehicleView;
localPlayer.vehicleView = vehicleView;
const airdropFx = createAirdropFx(scene, {
  onLanded: ({ x, y, z }) => {
    explosivesFx.addArea({ id: `airdrop_smoke_${++airdropSmokeId}`, kind: 'smoke', x, y, z, r: 2.4, durationMs: 30000, color: '#4ade80' });
  }
});
// En partida la apariencia de cada ranura la decide el servidor (el botín recogido trae su propio modelo)
let lastServerSkins = null;
function applyServerSkins(skins) {
  if (skins === lastServerSkins) return;
  lastServerSkins = skins;
  localPlayer.setWeaponSkins(skins);
}
const audioLookDir = new THREE.Vector3();

/** El jugador propio queda abatido (modo Equipos): suelta todo y se queda en el suelo. */
function goDown(seconds) {
  localPlayer.downed = seconds;
  cratePanel.close();
  practiceArsenal.close();
  releaseRevive();
  audio.cancelReload?.();
  localPlayer.reloading = false;
  localPlayer.cancelClientHeal?.(false);
  localPlayer.fpRig?.clearBandage?.();
  localPlayer.fpRig?.resetInteract?.();
  localPlayer.interruptEmote?.();
  localPlayer.grenadeCookStart = null;
  localPlayer.mouseDownLeft = false;
  localPlayer.pendingShotPress = false;
  localPlayer.aimingZoom = false;
  localPlayer.endSlide();
  localPlayer.isCrouching = false;
  localPlayer.isProne = true;
  localPlayer.equipped = 'fists';
  localPlayer.setEquippedWeaponVisual('fists', true);
}

/** Lo levantaron: de pie y con el arma que llevaba. */
function standUpRevived(at) {
  localPlayer.downed = 0;
  localPlayer.isProne = false;
  localPlayer.hp = at.hp;
  localPlayer.maxHp = at.maxHp ?? localPlayer.maxHp;
  localPlayer.equipped = at.equipped || 'fists';
  localPlayer.setEquippedWeaponVisual(localPlayer.equipped, true);
}

/** Mensajes del chat en plena partida (aviso corto): los del equipo en todos los equipos; los demás, en el móvil. */
let matchChatToast = null;
const net = new NetworkManager(scene, {
  onNetworkInfo(info) {
    lobby.showNetworkInfo(info);
    // El servidor se reinició con otro código: recargar para no jugar con la simulación vieja (los choques y el
    // movimiento se calculan también aquí; con versiones distintas había tirones y objetos que se atravesaban)
    if (info.buildId) {
      if (!pageBuildId) pageBuildId = info.buildId;
      else if (info.buildId !== pageBuildId) reloadForNewBuild();
    }
  },

  onLobbyJoined(data) {
    // La partida acabó mientras se reconectaba: a la sala (si no, se quedaba la vista de una partida que ya no existe)
    // También si ya había salido a ella: los botones de empezar seguían bloqueados por la partida de los demás
    if (data?.phase === GAME_PHASE.LOBBY && (localPlayer.active || leftMatch)) this.onReturnedToLobby();
    lobby.showWaitingRoom();
    // Ya se conoce el id propio: reevaluar si este jugador es el anfitrión (por si el estado llegó antes)
    lobby.refreshHostControls();
    // El servidor necesita la apariencia de armas para repartirla a los demás jugadores
    if (localPlayer.weaponSkins) net.sendWeaponSkins(localPlayer.weaponSkins);
    sendLoadout();
  },

  /** El anfitrión nos expulsó: aviso a pantalla completa (el servidor ya cerró la conexión). */
  onConnectionChange({ connected }) {
    if (connected) hud.showToast('Conexión recuperada', 'wifi');
    else hud.showToast('Conexión perdida con el servidor… reconectando', 'wifi-off');
  },
  onKicked({ by, reason, max } = {}) {
    // También la sala llena y la misma partida abierta en otra pestaña (server/connections.js)
    const [title, note] = reason === 'full'
      ? ['La sala está llena', max ? `Ya hay ${max} jugadores. Vuelve a intentarlo cuando salga alguien.` : 'Vuelve a intentarlo en un momento.']
      : reason === 'replaced'
      ? ['Sigues jugando en otra pestaña', 'Esta partida se abrió en otro lugar con tu mismo jugador.']
      : ['Te expulsaron de la sala', `${by || 'El anfitrión'} te sacó de la sala.`];
    document.exitPointerLock?.();
    const el = document.createElement('div');
    el.className = 'spec-menu kicked-overlay';
    el.setAttribute('role', 'alertdialog');
    el.innerHTML = `<div class="spec-menu-box">
        <div class="spec-menu-kicker">Sala</div>
        <h2></h2>
        <p class="spec-menu-note"></p>
        <button type="button" class="spec-btn spec-btn-primary">↻ Volver a entrar</button>
      </div>`;
    el.querySelector('h2').textContent = title;
    el.querySelector('.spec-menu-note').textContent = note;
    el.querySelector('button').addEventListener('click', () => location.reload());
    document.body.appendChild(el);
  },

  onLobbyChat(msg) {
    if (msg?.scope !== 'team') lobbyChat.add(msg);
    matchChatToast?.(msg);
  },
  onLobbyChatHistory(data) {
    lobbyChat.setHistory(data.messages);
  },

  onLobbyState(data) {
    // También llega con la partida en curso (alguien se conecta): ahí no se corta la repetición ni se borran las marcas
    if (data.phase === GAME_PHASE.LOBBY) {
      killcam.stop();
      pingMarkers.clear();
    }
    lobby.renderLobbyState(data);
    teamLobby.render(data);
    lobbyCharacters = new Set((data.players || []).map((p) => p.character));
    // En plena partida solo llegan espectadores, que no se ven: su personaje se carga al volver a la sala
    if (!localPlayer.active) for (const id of lobbyCharacters) needCharacter(id);
    // Los demás jugadores reales (no bots) se ven en la sala junto al propio
    lobbyShowcase.setMates(
      (data.players || []).filter((p) => !p.isBot && p.id !== net.selfId).map((p) => ({
        id: p.id,
        name: p.name,
        level: p.level,
        character: p.character,
        weaponSkins: p.weaponSkins,
        colorIdx: p.colorIdx,
        host: p.id === data.hostId,
        emote: p.emote || ''
      }))
    );
    const me = (data.players || []).find((p) => p.id === net.selfId);
    lobbySelfEmote = me?.emote || '';
    lobbyShowcase.setSelfEmote(lobbySelfEmote);
    if (me) lobbyShowcase.setSelf({ name: me.name, level: levelOf(loadStats()).level, host: me.id === data.hostId });
    // Volviendo de una partida: el servidor eligió otro mapa. Se arma aquí, en la sala, y no al iniciar.
    if (data.phase === GAME_PHASE.LOBBY && Number.isInteger(data.nextSeed) && data.nextSeed !== world.builtSeed && !nextMapPending) {
      nextMapPending = true;
      setTimeout(async () => {
        if (world.builtSeed === data.nextSeed) {
          nextMapPending = false;
          return;
        }
        // Por pasos: la sala sigue respondiendo mientras se arma el mapa (antes la congelaba varios segundos)
        let built = null;
        try {
          built = await world.buildFromSeedAsync(data.nextSeed);
        } catch (err) {
          console.warn('[main] no se pudo armar el próximo mapa en la sala (se arma al empezar):', err);
        } finally {
          nextMapPending = false; // si quedaba en true, ninguna sala volvía a armar el mapa por adelantado
        }
        if (!built) return; // el inicio de la partida la reemplazó
        currentMap = built;
        minimap.bake(currentMap);
        gpuReady = false;
        // Si la partida empieza antes de que acabe (Jugar otra vez), su propio precalentado decide cuándo dibujar:
        // este no enciende el dibujo a mitad del de la partida (matchWarmToken)
        const token = matchWarmToken;
        const ready = () => {
          if (token === matchWarmToken) gpuReady = true;
        };
        gpuWarmUp.warmUpGpu().then(ready, (err) => {
          console.warn('[main] precalentado de la sala incompleto:', err);
          ready();
        });
        gpuWarmUp.queueMapWarmUp();
      }, 50);
    }
  },

  onGameStarted(data) {
    // Modo Equipos: cada ronda nueva llega como GAME_STARTED; quien salió a la sala abandonó esa partida y no vuelve a sus
    // rondas siguientes (una partida nueva empieza en la ronda 1 y en esa sí entra)
    if (leftMatch && data.teams?.round > 1) return;
    leftMatch = false; // quien había salido a la sala entra en esta (en Equipos, en la siguiente partida, no en otra ronda)
    killcam.stop();
    pingMarkers.clear();
    replayRecorder.clear();
    // Los ids de los bots cambian en cada partida: sin esto los dos mapas crecían de una partida a otra
    lastShoveAt.clear();
    lastCrateBy.clear();
    resetDeathSummary();
    droneControl.reset();
    world.syncDrones([]);
    audio.setMusicEnabled(false); // en partida solo ambiente, armas y avión
    lobbyShowcase.suspend(); // su contexto WebGL no hace falta hasta volver a la sala
    lobbySelfEmote = '';
    lobbyShowcase.clearEmotes(); // el servidor quita los bailes de la sala al empezar
    armory.close(); // vive en <body>, no en la sala: abierta quedaría encima del juego dibujando con su propio contexto
    practiceMatch = Boolean(data.practice);
    hud.setPracticeMode(practiceMatch);
    localPlayer.resetSights();
    if (practiceMatch) localPlayer.grantAllSights(); // práctica: todas las miras para probarlas
    // Accesorios que el servidor ya da al empezar (Equipos con «Arsenal completo», práctica)
    localPlayer.syncAttachments(data.players?.[net.selfId]?.attachments);
    if (data.practice) {
      hud.showToast('Práctica: todas las armas, munición infinita y muñecos de tiro delante al aterrizar · B (o Esc) para elegir arma o traer los muñecos');
    }
    // El mapa de esta partida ya se armó en la sala (nextSeed): solo se reconstruye si no coincide
    const lootSync = applyMatchWorld(data);

    const me = data.players?.[net.selfId];
    // Modo Equipos: cada ronda empieza en tierra, en la base del bando (sin avión)
    teamMatch = data.teams || null;
    // Práctica y «Arsenal completo»: todas las armas a la vez (sin la regla de un arma por grupo)
    localPlayer.fullArsenal = practiceMatch || teamMatch?.config.weapons === 'all';
    releaseRevive();
    if (teamMatch) {
      teamHud.start(teamMatch);
      hud.setTeamMode(teamHudMode(teamMatch));
    } else {
      teamHud.hide();
      hud.setTeamMode(null);
    }
    net.showDownedBodies = Boolean(teamMatch?.config.revive);
    localPlayer.equipped = 'fists';
    localPlayer.isSliding = false;
    localPlayer.isVaulting = false;
    localPlayer.isCrouching = false;
    localPlayer.isProne = false;
    localPlayer.vx = 0;
    localPlayer.vz = 0;
    localPlayer.vy = 0;
    localPlayer.resetPredictionBuffers?.();
    localPlayer.planeViewMode = 'cabin_third';
    localPlayer.resetSpectator?.();
    localPlayer.cameraMode = 'third';
    const myCharacter = me?.character || loadout.character;
    const spawnOwnAvatar = () => localPlayer.spawnAvatar(
      myNickname || 'Cafetero',
      me ? me.colorIdx : 0,
      me ? me.seatIndex : 0,
      myCharacter,
      me?.parachute || loadout.parachute
    );
    spawnOwnAvatar();
    localPlayer.setEquippedWeaponVisual('fists', true);
    // Elegido un instante antes de empezar: sale con el soldado base y se cambia en cuanto llega el suyo
    if (!isSoldierCharacterReady(myCharacter)) {
      const match = data.matchId;
      ensureSoldierCharacter(myCharacter).then(() => {
        if (localPlayer.active && net.matchId === match && localPlayer.state === PLAYER_STATE.PLANE) spawnOwnAvatar();
      });
    }
    localPlayer.active = true;
    localPlayer.alive = true;
    localPlayer.downed = 0;
    localPlayer.state = PLAYER_STATE.PLANE;
    // Partida nueva: fuera la vista por el alza de la M2 si quedaba de la anterior (m2Mount.js)
    localPlayer.resetM2Mount?.();
    localPlayer.hp = me?.hp ?? 100;
    localPlayer.maxHp = me?.maxHp ?? 100;
    localPlayer.breath = SWIM_CONFIG.maxBreath;
    localPlayer.isSwimming = false;
    localPlayer.lastDrownHp = 100;
    localPlayer.kills = 0;
    localPlayer.weapons = createWeaponInventory();
    localPlayer.reserveAmmo = me ? me.reserveAmmo : 24;
    // Armas que el servidor ya desbloqueó al aparecer (todos empiezan con el machete; p. ej. práctica)
    if (me?.unlockedWeapons) applyUnlockedWeapons(localPlayer.weapons, me.unlockedWeapons);
    // Práctica: el servidor manda el inventario completo (si no, las armas llegaban con el cargador vacío)
    const practiceLoadout = data.practiceLoadouts?.[net.selfId];
    if (practiceLoadout?.weapons) {
      for (const [id, w] of Object.entries(practiceLoadout.weapons)) {
        if (localPlayer.weapons[id]) Object.assign(localPlayer.weapons[id], w);
      }
      localPlayer.reserveAmmo = practiceLoadout.reserveAmmo ?? localPlayer.reserveAmmo;
    }
    if (me?.equipped && me.equipped !== 'fists' && localPlayer.weapons[me.equipped]) {
      localPlayer.weapons[me.equipped].mag = me.mag ?? localPlayer.weapons[me.equipped].mag;
      localPlayer.equipped = me.equipped;
      localPlayer.setEquippedWeaponVisual(me.equipped, true);
    }
    localPlayer.throwables = {};
    lastServerSkins = null;
    explosivesFx.reset();
    airdropFx.reset();
    vehicleView.clear();
    decals.clear();
    gunFx.clear();
    localPlayer.medkits = me ? me.medkits : 0;
    localPlayer.bandages = me ? me.bandages : 1;
    localPlayer.grenadeCookStart = null;
    localPlayer.grenadeReturnWeapon = null;
    localPlayer.isHealing = false;
    // Partida nueva: sin la venda de la anterior (primera y tercera persona) ni un gesto de las manos a medias (el mando
    // y el Atlas se quedan: ya se compilaron en la precarga)
    localPlayer.fpRig?.clearBandage?.();
    localPlayer.fpRig?.resetInteract?.();
    localPlayer.avatar?.clearBandage?.();
    localPlayer.reloading = false;
    audio.stopPendingSfx?.(); // explosiones, ecos, curación y recarga de la partida anterior
    audio.loadDeferredSamples?.(); // respaldo: lo que la sala no alcanzó a decodificar en sus ratos libres
    if (planeState) {
      localPlayer.x = planeState.x;
      localPlayer.y = planeState.y;
      localPlayer.z = planeState.z;
      localPlayer.yaw = planeState.yaw + Math.PI;
      localPlayer.pitch = -0.08;
    } else if (teamMatch && me) {
      localPlayer.ensureAvatarInWorldScene();
      localPlayer.state = PLAYER_STATE.GROUND;
      localPlayer.onGround = true;
      localPlayer.moveMode = MOVE_MODE.IDLE;
      localPlayer.x = me.x;
      localPlayer.y = me.y;
      localPlayer.z = me.z;
      // La cámara mira hacia donde mira el soldado (de frente al otro bando)
      localPlayer.yaw = (me.yaw || 0) + Math.PI;
      localPlayer.pitch = -0.05;
      localPlayer.cameraInitializedOnFoot = false;
      localPlayer.resetM2Mount?.();
    }

    resetHudCache(hudCache);
    invalidateHudSensors(hudSensorState);
    ui.lobbyScreen.classList.add('hidden');
    ui.gameoverScreen.classList.add('hidden');
    hideOpticsUi();
    ui.targetHud?.classList.add('hidden');
    ui.hudScreen.classList.remove('hidden');
    ui.killfeed.innerHTML = '';
    requestRawPointerLock(renderer.domElement);
    gpuReady = false;
    startMatchWarmUp(lootSync);
  },

  onJoinedMidgame(data) {
    leftMatch = false;
    resetDeathSummary();
    audio.setMusicEnabled(false);
    lobbyShowcase.suspend();
    armory.close();
    const lootSync = applyMatchWorld(data);

    teamMatch = data.teams || null;
    // Práctica y «Arsenal completo»: todas las armas a la vez (sin la regla de un arma por grupo)
    localPlayer.fullArsenal = practiceMatch || teamMatch?.config.weapons === 'all';
    if (teamMatch) {
      teamHud.start(teamMatch);
      hud.setTeamMode(teamHudMode(teamMatch));
    }
    net.showDownedBodies = Boolean(teamMatch?.config.revive);
    localPlayer.active = true;
    localPlayer.alive = false;
    localPlayer.state = PLAYER_STATE.SPECTATING;
    localPlayer.x = 40;
    localPlayer.y = 52;
    localPlayer.z = 0;

    ui.lobbyScreen.classList.add('hidden');
    ui.hudScreen.classList.remove('hidden');
    hud.showToast(
      teamMatch
        ? 'Partida por equipos en curso: entras en la siguiente ronda'
        : 'Partida en curso: modo espectador hasta la siguiente ronda'
    );
    gpuReady = false;
    startMatchWarmUp(lootSync);
  },

  /**
   * De vuelta tras un corte de red con el mismo jugador (server/connections.js). La página siguió abierta en la misma
   * partida: solo se pone al día el mundo, sin rehacerlo. Si empezó otra ronda o la página se recargó: como al empezar,
   * y el primer snapshot coloca al jugador donde está.
   */
  onResumed(data, sameMatch) {
    if (sameMatch && leftMatch) return; // ya había salido a la sala
    if (!sameMatch || !localPlayer.active || world.builtSeed !== data.seed) {
      if (data.alive) this.onGameStarted(data);
      else this.onJoinedMidgame(data);
      return;
    }
    world.resyncLoot(data.loot || []);
    world.syncDoors(data.doors || []);
    world.syncBrokenWindows(data.brokenWindows || []);
    world.syncHouseDamage(data.houseDamage || []);
    world.syncBridgeDamage(data.bridgeDamage || []);
    world.syncWildlife(data.wildlife || []);
    planeState = data.plane;
    stormState = data.storm;
    invalidateHudSensors(hudSensorState);
    if (!data.alive) {
      // Lo eliminaron mientras no estaba: el aviso se perdió con la conexión
      if (localPlayer.alive) this.onPlayerEliminated({ victimId: net.selfId, victimName: myNickname, killerId: null, killerName: 'Sin conexión', reason: 'disconnect' });
      return;
    }
    const me = data.players?.[net.selfId];
    localPlayer.resetPredictionBuffers?.();
    localPlayer.cancelClientHeal?.(false);
    audio.cancelReload?.();
    localPlayer.reloading = false;
    localPlayer.grenadeCookStart = null;
    localPlayer.syncAttachments(me?.attachments);
    for (const [id, w] of Object.entries(data.practiceLoadouts?.[net.selfId]?.weapons || {})) {
      if (localPlayer.weapons[id]) Object.assign(localPlayer.weapons[id], w);
    }
    if (me?.equipped && me.equipped !== localPlayer.equipped) {
      localPlayer.equipped = me.equipped;
      localPlayer.setEquippedWeaponVisual(me.equipped, true);
    }
  },

  onWorldTick(snapshot) {
    planeState = snapshot.plane;
    if (planeState?.active) world.setPlaneOccupied(isPlaneOccupied(snapshot.players, PLAYER_STATE.PLANE));
    stormState = snapshot.storm;
    if (snapshot.wildlife) {
      world.syncWildlife(snapshot.wildlife, snapshot.t);
    }
    if (snapshot.vehicles) vehicleView.applySnapshot(snapshot.vehicles, snapshot.t);
    // Solo si cambió: cada escritura del DOM (20 por segundo) invalidaba el estilo del HUD aunque fuera el mismo número
    const alive = String(snapshot.aliveCount ?? 0);
    if (ui.aliveCount.textContent !== alive) ui.aliveCount.textContent = alive;
    lastSnapshotPlayers = snapshot.players || lastSnapshotPlayers;
    if (scoreboard.isOpen()) scoreboard.update(lastSnapshotPlayers, net.selfId, teamMatch);
    explosivesFx.syncProjectiles(snapshot.projectiles, snapshot.t);
    // Para la repetición: granadas, cohetes y morteros en vuelo (se dibujan con el retraso de interpolación)
    if (snapshot.projectiles?.length) {
      const tp = performance.now() + drawDelayMs();
      for (const [id, type, x, y, z] of snapshot.projectiles) replayRecorder.record(`prj:${id}`, tp, { x, y, z }, { type });
    }
    // Claymores y C4 colocados (tarea 17); con cargas propias puestas, el C4 en mano ofrece el detonador
    explosivesFx.syncPlaced(snapshot.placed);
    localPlayer.plantedCharges = explosivesFx.countPlaced(C4_TYPE, net.selfId);

    const me = snapshot.players?.[net.selfId];
    if (me) {
      localPlayer.hp = me.hp;
      localPlayer.armor = me.armor || 0;
      localPlayer.shield = me.shield || 0;
      localPlayer.kills = me.kills;
      localPlayer.medkits = me.medkits;
      localPlayer.bandages = me.bandages ?? localPlayer.bandages;
      localPlayer.reserveAmmo = me.reserveAmmo;
      // Aliento autoritativo del servidor; sonido de burbujas mientras se ahoga
      if (typeof me.breath === 'number') {
        if (me.breath <= 0 && me.hp < localPlayer.lastDrownHp) audio.playDrowning?.();
        localPlayer.lastDrownHp = me.hp;
        localPlayer.breath = me.breath;
      }
      if (me.unlockedWeapons) {
        applyUnlockedWeapons(localPlayer.weapons, me.unlockedWeapons);
        // Packs animados de primera persona: se descarga el del arma recogida (antes de equiparla) y se libera el de
        // la que ya no se tiene
        localPlayer.fpRig?.syncPacks?.(me.unlockedWeapons);
      }
      if (me.throwables) localPlayer.throwables = me.throwables;
      // Abatido: también por aquí, por si el aviso se perdió en un corte
      if (me.downed && !localPlayer.downed) goDown(me.downed);
      else if (!me.downed && localPlayer.downed && me.alive) standUpRevived(me);
      localPlayer.downed = me.downed || 0;
      localPlayer.isReviving = Boolean(me.reviving);
      localPlayer.reviveTargetId = reviveTargetIdOf(me.reviving);
      // Gesto (baile): si el servidor no lo empezó o lo cortó, el local también se corta (player/emotes.js)
      localPlayer.syncEmoteFromServer?.(me.emote, me.lastSeq);
      if (me.weaponSkins) applyServerSkins(me.weaponSkins);
      const noThrowablesLeft = !Object.values(localPlayer.throwables || {}).some((n) => n > 0);
      if (localPlayer.equipped === 'throwable' && noThrowablesLeft && me.equipped !== 'throwable') {
        // Sin explosivos el servidor guarda la ranura de lanzables y pone la mejor arma
        localPlayer.equipped = me.equipped;
        localPlayer.setEquippedWeaponVisual(me.equipped);
      }

      if (localPlayer.state === PLAYER_STATE.PLANE && me.state !== PLAYER_STATE.PLANE) {
        localPlayer.resetPredictionBuffers?.();
        localPlayer.forceSyncExitFromServer(me);
      } else if (localPlayer.state !== PLAYER_STATE.PLANE && me.state !== PLAYER_STATE.PLANE) {
        // Conduciendo: la fila de su vehículo en este mismo tick (re-simula vehículo y cuerpo juntos)
        const myVehRow = me.vehicleId ? snapshot.vehicles?.find((v) => v.id === me.vehicleId) ?? null : null;
        localPlayer.reconcileWithServer?.(me, currentMap, myVehRow);
      }
    }
  },

  onPlayerSlid(data) {
    if (data.playerId !== net.selfId) {
      const dist = Math.hypot(data.x - localPlayer.x, data.z - localPlayer.z);
      audio.playSlide(dist, data);
    }
  },

  onDoorStateChanged(data) {
    world.applyDoorState(data, true);
    // Otro jugador la movió (el servidor dice quién): su mano en la puerta y el golpe o el pestillo
    remoteGesture(data.playerId, 'door');
    invalidateHudSensors(hudSensorState);
    const dist = Math.hypot((data.x || 0) - localPlayer.x, (data.z || 0) - localPlayer.z);
    if (data.destroyed) {
      audio.playDoorBreak(dist, data);
    } else {
      audio.playDoorToggle(data.isOpen, dist, data);
    }
  },

  /** Cayeron tramos de un puente: se esconden, sus tablones caen al río y se oye el derrumbe. */
  onBridgeDamaged(data) {
    world.applyBridgeDamage(data, true);
    const dist = Math.hypot((data.x || 0) - localPlayer.x, (data.z || 0) - localPlayer.z);
    audio.playDoorBreak(dist, data);
  },

  onHouseChunksDestroyed(data) {
    world.applyHouseChunks(data, true);
    const dist = Math.hypot((data.x || 0) - localPlayer.x, (data.z || 0) - localPlayer.z);
    audio.playDoorBreak(dist, data);
  },

  onWindowBroken(data) {
    world.applyWindowBroken(data, true);
    const dist = Math.hypot((data.x || 0) - localPlayer.x, (data.z || 0) - localPlayer.z);
    audio.playGlassBreak(dist, data);
  },

  onLootPicked(data) {
    world.removeLootItem(data.lootId);
    // Otro jugador lo cogió con E (no al pasar por encima): su mano izquierda se estira hacia el objeto (tpInteract.js)
    if (data.manual) remoteGesture(data.playerId, 'loot');
    invalidateHudSensors(hudSensorState);
    if (data.playerId === net.selfId) {
      applyLootedInventory(data);
      // Mira: va al inventario de accesorios y se monta sola en el arma compatible (el servidor ya la registró)
      if (data.sight) localPlayer.grantSight(data.sight);
      if (data.suppressor) localPlayer.grantSuppressor();
      hud.showToast(`+ Recogido: ${lootItemLabel(data)}`);
    }
  },

  // Alguien tomó algo de una caja militar: contenido nuevo (o la caja desaparece si quedó vacía)
  onCrateTaken(data) {
    // Otro jugador saca algo de la caja: sus manos y la tapa, solo al empezar a saquearla (no con cada objeto)
    if (data.playerId && data.playerId !== net.selfId) {
      const last = lastCrateBy.get(data.playerId);
      const now = performance.now();
      if (!last || last.lootId !== data.lootId || now - last.t > CRATE_GESTURE_AGAIN_MS) remoteGesture(data.playerId, 'crate');
      lastCrateBy.set(data.playerId, { lootId: data.lootId, t: now });
    }
    const item = world.lootItemsData.get(data.lootId);
    if (item) item.contents = data.contents;
    if (!data.contents.length) world.removeLootItem(data.lootId);
    invalidateHudSensors(hudSensorState);
    cratePanel.update(data.lootId, data.contents);
    if (data.playerId === net.selfId) applyLootedInventory(data);
  },

  onAirdropInbound(data) {
    airdropFx.start(data, performance.now());
    hud.showToast('¡Paquete de suministros en camino! Míralo en el minimapa', 'plane');
  },

  onAirdropLanded(data) {
    airdropFx.landed(data);
  },

  onLootSpawned(data) {
    if (data.items) world.addLootItems(data.items);
  },

  /** Se abrió un regalo: queda desarmado y sus objetos (en loot_spawned) saltan alrededor. */
  /** Drones en el aire (cada tick mientras haya). */
  onDrones(data) {
    world.syncDrones(data.drones);
  },

  /** Drones guardados / en el aire del jugador y si controla uno (con su aviso). */
  onDroneItems(data) {
    droneControl.onItems(data);
  },

  onDroneDestroyed(data) {
    droneControl.onDestroyed(data);
    world.removeDrone(data.droneId);
    // Derribado: estalla en el aire (el choque del Atlas ya manda su propia explosión); suena según el dron
    if (data.reason === 'shot') this.onExplosion({ id: `drone_down_${data.droneId}`, type: droneDownType(data.type), kind: 'frag', x: data.x, y: data.y, z: data.z, r: 3 });
  },

  /** El Halcón lanzó un arma: zumbido del lanzamiento cerca del dron. */
  onDroneFired(data) {
    const v = world.getDroneView(data.droneId);
    if (v) {
      const d = camera.position.distanceTo(v.root.position);
      audio.playExplosion?.(Math.max(40, d), v.root.position);
    }
  },

  onGiftOpened(data) {
    const item = world.lootItemsData.get(data.lootId);
    world.openGiftVisual(data.lootId);
    remoteGesture(data.playerId, 'gift');
    invalidateHudSensors(hudSensorState);
    if (item) {
      const d = Math.hypot(item.x - camera.position.x, item.y - camera.position.y, item.z - camera.position.z);
      audio.playGiftOpen?.(d, item);
    }
    if (data.playerId === net.selfId) hud.showToast('¡Regalo abierto! Recoge lo que salió', 'gift');
  },

  /** Soltaste el arma en la mano: queda en el suelo y la mano pasa a la siguiente que tengas. */
  onWeaponDropped(data) {
    localPlayer.reloading = false;
    audio.cancelReload?.();
    localPlayer.equipped = data.equipped;
    localPlayer.weapons = data.weapons;
    localPlayer.reserveAmmo = data.reserveAmmo;
    localPlayer.setEquippedWeaponVisual(localPlayer.equipped);
    invalidateHudSensors(hudSensorState);
    hud.showToast(`Soltaste: ${lootItemLabel({ type: data.type, variant: data.variant })}`);
  },

  onShotFired(data) {
    localPlayer.spectatorShot(data.shooterId, data.weapon, Boolean(data.suppressed));
    // Para la repetición: los ajenos se dibujan con retraso; los propios, ya
    replayRecorder.recordShot(performance.now() + (data.shooterId === net.selfId ? 0 : drawDelayMs()), {
      shooterId: data.shooterId, origin: data.origin, endPoint: data.endPoint, extraEnds: data.extraEnds,
      weapon: data.weapon, hitPlayer: data.hitPlayer, suppressed: data.suppressed
    });
    // La trazadora propia en primera persona sale de la boca real del arma y converge al impacto (que sigue yendo del
    // ojo a la cruz); al apuntar, desde la línea de mira (muzzleProject.tracerVisualStart). La boca, la cámara y el
    // apuntado son los del instante del disparo (guardados al disparar); sin ellos, los de ahora. Mientras dura, su
    // inicio sigue a la cámara (pegado al arma en pantalla) y el impacto queda fijo.
    let tracerOrigin = data.origin;
    let pinLocal = null;
    const isSelfShot = data.shooterId === net.selfId;
    // Arma de un vehículo (torreta, cañón, helicóptero: shared/vehicleWeapons.js): sale de la boca que mandó el servidor
    const fromVehicle = Boolean(data.vehicleId);
    if (fromVehicle) {
      if (isSelfShot) localPlayer.onVehicleWeaponShot?.(data);
      vehicleView.onShot(data);
      vehicleShotShake(data);
      // La propia sale de la boca tal como se dibuja ahora (la torreta local va un pelo por delante del servidor)
      if (isSelfShot && localPlayer.vehicleMountMuzzle?.(_selfMuzzle, _remoteFwd, data.vbarrel | 0, data.vw | 0)) tracerOrigin = _selfMuzzle;
    }
    // (por el alza de la M2 emplazada la trazadora sale de la boca del arma del mundo, como en tercera persona)
    if (fromVehicle) {
      // (nada: ni la boca del arma de mano ni la del avatar)
    } else if (isSelfShot && data.endPoint && localPlayer.viewMode === 'first' && !localPlayer.isMountFp()) {
      const shot = localPlayer.takeShotVisual(data.origin, data.endPoint, data.weapon);
      if (shot) {
        _selfEye.copy(shot.eye);
        _selfFwd.copy(shot.forward);
        _selfUp.copy(shot.up);
        _selfMuzzle.copy(shot.muzzle);
      }
      const ok = shot || (data.weapon === localPlayer.equipped && localPlayer.getFirstPersonMuzzle(_selfMuzzle));
      if (ok && !shot) {
        localPlayer.camera.getWorldPosition(_selfEye);
        localPlayer.camera.getWorldDirection(_selfFwd);
        _selfUp.set(0, 1, 0).applyQuaternion(localPlayer.camera.getWorldQuaternion(_selfQuat));
      }
      // Con la pared pegada al ojo la boca queda detrás del impacto: se conserva el origen del servidor (null)
      const ads = shot ? shot.ads : localPlayer.fpRig.adsBlend || 0;
      if (ok && tracerVisualStart(_selfEye, _selfFwd, _selfUp, _selfMuzzle, data.endPoint, ads, _selfMuzzle)) {
        tracerOrigin = _selfMuzzle;
        pinLocal = toViewLocal(_selfEye, _selfFwd, _selfUp, _selfMuzzle, _selfPin);
      }
    } else if (data.endPoint && data.weapon !== 'fists') {
      // Los demás (y uno mismo en tercera persona): la trazadora sale de la boca visible del arma de su avatar (el origen
      // de los demás es su ojo en primera persona; el del M2 y el M249, unos cm bajo el cañón)
      const shooter = isSelfShot ? localPlayer : net.remotePlayers.get(data.shooterId);
      if (shooter?.avatar?.getMuzzleWorldPosition) {
        _remoteMuzzle.set(data.origin.x, data.origin.y, data.origin.z);
        shooter.avatar.getMuzzleWorldPosition(_remoteMuzzle, _remoteMuzzle, true);
        _remoteFwd.set(data.endPoint.x - data.origin.x, data.endPoint.y - data.origin.y, data.endPoint.z - data.origin.z);
        // Avatar interpolado lejos del origen (teletransporte, vehículo): se conserva el origen
        const near = _remoteMuzzle.distanceToSquared(data.origin) < 2 * 2;
        if (near && _remoteFwd.lengthSq() > 1e-4 && muzzleBeforeImpact(data.origin, _remoteFwd.normalize(), _remoteMuzzle, data.endPoint)) {
          tracerOrigin = _remoteMuzzle;
        }
      }
    }
    if (fromVehicle) emitVehicleLaunchFx(data);
    else if (WEAPONS[data.weapon]?.projectile) emitHeavyLaunchFx(data);
    // Proyectil de vehículo: sin trazadora ni impacto (el proyectil y su explosión van aparte)
    if (fromVehicle && VEHICLE_WEAPONS[data.vweapon]?.kind === 'projectile') {
      vehicleShotSound(data);
      return;
    }
    world.spawnShotFX(tracerOrigin, data.endPoint, data.hitPlayer, data.extraEnds, pinLocal);
    // Impacto: polvo, astillas y chispas en la superficie, o sangre si dio en alguien
    if (data.weapon !== 'fists' && data.endPoint) {
      gunFx.emitImpact(data.endPoint, data.origin, Boolean(data.hitPlayer));
      if (Array.isArray(data.extraEnds)) for (const end of data.extraEnds) gunFx.emitImpact(end, data.origin, false);
    }
    // Hueco donde la bala (o cada perdigón) pegó en una superficie; el machete y los lanzadores no dejan. Y su sonido
    // según el material (o carne si dio en alguien), y el chasquido de la bala si pasó cerca del oyente
    const hole = data.weapon !== 'fists' && data.endPoint && !data.hitPlayer ? decals.addBulletHole(data.origin, data.endPoint) : null;
    if (data.endPoint && (hole || data.hitPlayer)) audio.playBulletImpact?.(data.weapon, data.endPoint, data.hitPlayer ? { flesh: true } : hole);
    if (data.weapon !== 'fists' && Array.isArray(data.extraEnds)) {
      for (const end of data.extraEnds) {
        const h = decals.addBulletHole(data.origin, end);
        if (h) audio.playBulletImpact?.(data.weapon, end, h);
      }
    }
    if (data.shooterId !== net.selfId && data.endPoint) audio.playBulletFlyby?.(data.weapon, data.origin, data.endPoint);

    const dist = Math.hypot(
      data.origin.x - localPlayer.x,
      data.origin.y - localPlayer.y,
      data.origin.z - localPlayer.z
    );
    const isSelf = data.shooterId === net.selfId;
    if (fromVehicle) {
      vehicleShotSound(data);
      // Fogonazo y vaina en la boca de la torreta (también la propia: no hay arma en la mano que los saque)
      _remoteFwd.set(data.endPoint.x - data.origin.x, data.endPoint.y - data.origin.y, data.endPoint.z - data.origin.z);
      if (_remoteFwd.lengthSq() > 1e-4) {
        _remoteMuzzle.set(tracerOrigin.x, tracerOrigin.y, tracerOrigin.z);
        gunFx.emitShot({ weapon: data.weapon, muzzle: _remoteMuzzle, forward: _remoteFwd.normalize(), eject: vehicleView.ejectPoint(data, _ejectAt) });
      }
      return;
    }
    audio.playShot(data.weapon, isSelf ? 0 : dist, isSelf ? null : data.origin, Boolean(data.suppressed));
    // Vaina y humo de los demás (los propios salen en el momento del disparo, ver localPlayer.onShotFx)
    if (!isSelf && data.weapon !== 'fists' && data.endPoint) {
      const shooter = net.remotePlayers.get(data.shooterId);
      _remoteFwd.set(data.endPoint.x - data.origin.x, data.endPoint.y - data.origin.y, data.endPoint.z - data.origin.z);
      if (_remoteFwd.lengthSq() > 1e-4) {
        _remoteMuzzle.set(data.origin.x, data.origin.y, data.origin.z);
        if (shooter?.avatar?.getMuzzleWorldPosition) shooter.avatar.getMuzzleWorldPosition(_remoteMuzzle, _remoteMuzzle, true);
        gunFx.emitShot({ weapon: data.weapon, muzzle: _remoteMuzzle, forward: _remoteFwd });
      }
    }

    if (data.shooterId === net.selfId && localPlayer.weapons[data.weapon]) {
      localPlayer.weapons[data.weapon].mag = data.mag;
      localPlayer.reserveAmmo = data.reserveAmmo;
    }
  },

  onPlayerDamaged(data) {
    if (data.attackerId === net.selfId && data.targetId !== net.selfId) {
      damageLog.addDealt(data, lastSnapshotPlayers?.[data.targetId]?.hp, performance.now());
      audio.playHitmarker(data.isHeadshot);
      hud.showHitmarker(data.isHeadshot);
      hud.spawnFloatingDamage(data.hitPoint, data.damage, data.isHeadshot, data.armorDamage || 0, data.shieldDamage || 0);
      if (data.shieldDamage) audio.playShieldHit?.(data.shieldBroken);
      hud.showEnemyHealthFeedback(data.targetName, data.hp, data.maxHp || 100);
    }
    if (data.targetId === net.selfId) {
      damageLog.addReceived(data, localPlayer.hp, performance.now()); // antes de pisar la vida que tenías
      localPlayer.hp = data.hp;
      if (data.armor !== undefined) localPlayer.armor = data.armor;
      if (data.shield !== undefined) localPlayer.shield = data.shield;
      if (data.shieldDamage) {
        audio.playShieldHit?.(data.shieldBroken);
        localPlayer.fpRig?.kickShield?.(Math.min(1, data.shieldDamage / 60));
        if (data.shieldBroken) hud.showToast('¡Se te rompió el escudo!', 'shield');
      }
      if (data.source === 'fall') {
        audio.playFallImpact(data.damage);
        localPlayer.triggerCameraShake(Math.min(0.45, 0.14 + data.damage * 0.004), 0.38);
        hud.flashDamage('rgba(220, 38, 38, 0.78)');
        hud.showToast(`¡Impacto por caída! (-${data.damage} HP)`, 'triangle-alert');
      } else {
        audio.playDamage();
        hud.flashDamage('rgba(239, 68, 68, 0.65)');
        if (data.from) damageIndicator.add(data.from, data.damage, data.attackerId, performance.now());
      }
    }
  },

  onWildlifeHit(data) {
    world.triggerWildlifeHitFlash(data.animalId, data.hp, data.maxHp);
    if (data.attackerId === net.selfId) {
      audio.playHitmarker(false);
      hud.showHitmarker(false);
      hud.spawnFloatingDamage(data.hitPoint, data.damage || 18, false);
      hud.showEnemyHealthFeedback(data.speciesName, data.hp, data.maxHp || 100);
    }
  },

  onWildlifeAggro(data) {
    const dist = Math.hypot(data.x - localPlayer.x, data.z - localPlayer.z);
    audio.playAnimalAlert(data.species, dist, data);
    if (data.targetId === net.selfId) {
      hud.showToast(`¡${data.speciesName} enfurecido te persigue!`, 'paw-print');
    }
  },

  onWildlifeAttack(data) {
    const dist = Math.hypot(data.x - localPlayer.x, data.z - localPlayer.z);
    audio.playAnimalAlert(data.species, dist, data);
  },

  onWildlifeKilled(data) {
    world.removeWildlife(data.animalId);
    if (data.killerId === net.selfId) {
      hud.showToast(`${data.speciesName} abatido (soltó suministros)`, 'leaf');
    }
  },

  // ---- Modo Equipos ----
  onTeamRoundOver(data) {
    releaseRevive();
    // La siguiente ronda corta la pantalla de eliminado y la repetición: se acortan para que se vea la muerte
    roundCutAt = performance.now() + (data.nextInMs ?? 5000);
    deathScreen.shorten(1200);
    killcam.fitInto(data.nextInMs ?? 5000);
    teamHud.roundOver(data);
    const myTeam = lastSnapshotPlayers?.[net.selfId]?.team;
    if (data.winner && data.winner === myTeam) audio.playVictory?.();
  },

  onTeamReviveState(data) {
    teamHud.reviveState(data);
  },

  onTeamDowned(data) {
    killfeed.add(data.attackerName, data.victimName, 'downed');
    if (data.victimId === net.selfId) goDown(Math.round(data.ms / 1000));
  },

  onTeamRevived(data) {
    teamHud.revived(data);
    // Se levanta del suelo: destello de partículas de curación alrededor del cuerpo (el avatar pasa del clip Dead a de
    // pie con la mezcla del grafo de animación) y sonido si está cerca
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      world.spawnHealParticles(data.x + Math.cos(a) * 0.45, data.y + 0.2 + (i % 2) * 0.5, data.z + Math.sin(a) * 0.45);
    }
    if (Math.hypot(data.x - localPlayer.x, data.z - localPlayer.z) < 30) audio.playPickup();
    if (data.playerId === net.selfId) {
      standUpRevived(data);
      hud.showToast(`${data.reviverName || 'Un compañero'} te revivió`, 'briefcase-medical');
    } else if (data.reviverId === net.selfId) {
      hud.showToast(`Reviviste a ${data.playerName}`, 'briefcase-medical');
    }
  },

  onPlayerEliminated(data) {
    killfeed.add(data.killerName, data.victimName, data.reason);
    if (data.victimId === net.selfId) {
      localPlayer.alive = false;
      localPlayer.downed = 0;
      audio.cancelReload?.();
      localPlayer.endSlide();
      localPlayer.isVaulting = false;
      localPlayer.cancelClientHeal(false);
      localPlayer.fpRig?.clearBandage?.();
      localPlayer.fpRig?.resetInteract?.();
      localPlayer.avatar?.clearBandage?.();
      localPlayer.isCrouching = false;
      localPlayer.isProne = false;
      localPlayer.state = PLAYER_STATE.DEAD;
      // Al morir se ve desde los ojos de quien te eliminó (si es un jugador o bot vivo)
      localPlayer.resetSpectator?.();
      localPlayer.spectate?.(data.killerId);
      hideOpticsUi();
      // El resumen se arma ya, con los datos del momento
      const match = {
        placement: practiceMatch ? null : data.placement ?? null,
        total: data.total ?? null,
        survivedMs: performance.now() - lifeStartedAt,
        kills: localPlayer.kills || 0,
        ...damageLog.matchTotals()
      };
      const summary = data.reason === 'quit' ? null : damageLog.summarize({
        selfId: net.selfId,
        killerId: data.killerId,
        killerName: data.killerName,
        reason: data.reason,
        now: performance.now(),
        selfPos: localPlayer,
        killer: lastSnapshotPlayers?.[data.killerId],
        nameOf: (id) => lastSnapshotPlayers?.[id]?.name
      });
      // Repetición desde los ojos de quien te eliminó (si fue alguien y está grabado)
      const lastShot = replayRecorder.shotsBetween(performance.now() - 6000, Infinity).filter((s) => s.shooterId === data.killerId).pop();
      // Con explosivos, dron o vehículo el nombre lo pone la repetición (lo que de verdad te alcanzó)
      const byBullet = !['explosion', 'fire', 'drone', 'vehicle'].includes(data.reason);
      const weaponLabel = byBullet ? WEAPONS[lastShot?.weapon || data.reason]?.name || '' : '';
      const replay = {
        victimId: net.selfId,
        killerId: data.killerId,
        killerName: data.killerName,
        weaponLabel,
        reason: data.reason,
        tDeath: performance.now() + drawDelayMs()
      };
      killcam.stop();
      deathInfo.hide();
      if (summary) {
        deathScreen.show({
          summary,
          match,
          weaponLabel,
          hasReplay: summary.byPlayer,
          onDone: () => {
            deathInfo.show(summary, match);
            if (killcam.start(replay) && roundCutAt) killcam.fitInto(roundCutAt - performance.now());
          }
        });
      }
    } else if (data.killerId === net.selfId) {
      if (data.teamKill) hud.showToast(`Eliminaste a tu compañero ${data.victimName}`, 'triangle-alert');
      else hud.showToast(`¡Eliminaste a ${data.victimName}!`, 'crosshair');
    }
  },

  /** Alguien empuja un vehículo volcado: sus manos en él y un golpe por empujón (cada aviso llega cada 0,25 s). */
  onVehicleFlipPush(data) {
    remoteGesture(data.playerId, 'flip');
  },

  // Un vehículo explota (server/room/vehicles.js destroyVehicle): la misma explosión que una granada, más grande
  onVehicleDestroyed(data) {
    this.onExplosion({ ...data, id: `boom_${data.id}`, kind: 'frag', type: 'vehicle' });
  },

  /** Marca propia o de un compañero (shared/pings.js). */
  onPing(data) {
    pingMarkers.add(data);
  },

  onExplosion(data) {
    replayRecorder.recordEvent(performance.now() + drawDelayMs(), { kind: 'explosion', data });
    explosivesFx.explode(data);
    const dist = Math.hypot(data.x - localPlayer.x, data.y - localPlayer.y, data.z - localPlayer.z);
    // Fallida (la espoleta aún no se había armado): un golpe seco, sin estallido ni sacudida
    if (data.kind === 'dud') {
      audio.playGrenadeBounce?.(dist, data);
      return;
    }
    if (data.kind === 'smoke') audio.playSmokeGrenade?.(dist, data);
    else if (data.kind === 'fire') audio.playMolotov?.(dist, data);
    else audio.playExplosion(dist, data);
    // Sacudida de cámara según la cercanía (y el tamaño de la explosión)
    if (data.kind !== 'smoke' && dist < data.r * 5) {
      const k = 1 - dist / (data.r * 5);
      localPlayer.triggerCameraShake(Math.min(0.6, 0.08 + k * 0.5), 0.3 + k * 0.4);
    }
  },

  onAreaEffect(data) {
    explosivesFx.addArea(data);
  },

  onPlayerBurning(data) {
    if (data.playerId === net.selfId) {
      // Llamas sobre uno mismo (se ven en tercera persona) y aviso en pantalla
      explosivesFx.setBurning(data.playerId, data.ms, () => (localPlayer.alive ? localPlayer : null));
      hud.flashDamage('rgba(249, 115, 22, 0.55)');
      if (!localPlayer.burningToastAt || performance.now() - localPlayer.burningToastAt > 4000) {
        localPlayer.burningToastAt = performance.now();
        hud.showToast('¡Te estás quemando! Sal del fuego o lánzate al agua', 'flame');
      }
      return;
    }
    const entry = net.remotePlayers.get(data.playerId);
    if (!entry) return;
    explosivesFx.setBurning(data.playerId, data.ms, () => (entry.alive && entry.avatarShown !== false ? entry.avatar.root.position : null));
  },

  // Alguien pulsó su detonador de C4: su avatar lo saca y lo pulsa, y el clic se oye cerca (el propio ya sonó y su
  // gesto empezó al pulsar: grenadeThrow.pressDetonator)
  onExplosiveDetonator(data) {
    if (data.playerId === net.selfId) return;
    const entry = net.remotePlayers.get(data.playerId);
    entry?.avatar?.triggerDetonator?.();
    const pos = entry?.avatar?.root.position;
    const d = pos ? Math.hypot(pos.x - localPlayer.x, pos.z - localPlayer.z) : Infinity;
    if (d < 25) audio.playDetonatorClick?.(d, pos);
  },

  onStunned(data) {
    hud.flashStun?.(data.ms) ?? hud.flashDamage('rgba(255, 255, 255, 0.95)');
    audio.playStunRing?.(data.ms);
  },

  onReloadComplete(data) {
    localPlayer.reloading = false;
    localPlayer.weapons = data.weapons;
    localPlayer.reserveAmmo = data.reserveAmmo;
    audio.playReload(); // clic de cierre (la toma de recarga sonó al empezar)
  },

  // Munición que entró a mitad de recarga (cargador dentro, cada cartucho de la escopeta)
  onAmmoUpdate(data) {
    localPlayer.weapons = data.weapons;
    localPlayer.reserveAmmo = data.reserveAmmo;
  },

  onHealStarted(data) {
    if (!data || data.playerId === net.selfId) {
      // Lo que dura la manda el servidor (cada objeto la suya: shared/config.js healDurationMs)
      const item = data?.itemType || 'medkit';
      const ms = data?.durationMs || healDurationMs(item);
      localPlayer.beginClientHeal(item, ms);
      audio.playBandagingStart(item, ms);
    }
  },

  // Otro jugador empieza o deja de curarse (a la vez que su animación): su venda o botiquín suena desde donde está;
  // al dejarlo, si curó (done) lo que suena acaba solo, si la cortó (o murió) se calla
  onRemoteHeal(entry, on, done = false) {
    const p = entry?.avatar?.root?.position;
    if (!on || !p) {
      audio.endHealAt?.(entry?.id, on ? false : done);
      return;
    }
    const d = Math.hypot(p.x - localPlayer.x, p.y - localPlayer.y, p.z - localPlayer.z);
    const item = entry.healingItem || 'medkit';
    audio.playHealAt?.(entry.id, item, healDurationMs(item), d, { x: p.x, y: p.y, z: p.z });
  },

  // Otro jugador sale de la partida: se calla su curación
  onRemoteGone(entry) {
    audio.endHealAt?.(entry?.id, false);
    // Y lo que se recordaba de sus gestos (golpes al empujar, caja que saqueaba)
    lastShoveAt.delete(entry?.id);
    lastCrateBy.delete(entry?.id);
  },

  onHealCancelled() {
    localPlayer.cancelClientHeal(false);
  },

  onPlayerHealed(data) {
    localPlayer.healDoneFrame = true; // la animación la da por terminada (venda puesta)
    localPlayer.isHealing = false;
    audio.stopBandaging();
    localPlayer.hp = data.hp;
    localPlayer.medkits = data.medkits;
    localPlayer.bandages = data.bandages ?? localPlayer.bandages;
    audio.playPickup();
    hud.flashDamage('rgba(16, 185, 129, 0.45)');
    const msg =
      data.itemType === 'bandage' ? '+20 Salud (Venda aplicada)' : '+50 Salud (Botiquín aplicado)';
    hud.showToast(msg, data.itemType === 'bandage' ? 'bandage' : 'briefcase-medical');
  },

  onGameOver(data) {
    killcam.stop();
    hideDeathUi();
    document.exitPointerLock?.();
    resetHudCache(hudCache);
    ui.stormWarning.classList.add('hidden');
    hideOpticsUi();
    ui.stormVignette.style.opacity = '0';

    // Perfil local: partidas, bajas y victorias (nivel del lobby)
    const myRow = (data.ranking || []).find((r) => r.id === net.selfId);
    // En el modo Equipos gana todo el bando ganador
    const iWon = data.teams ? Boolean(data.teams.winner) && myRow?.team === data.teams.winner : data.winnerId === net.selfId;
    const isNew = isNewMatchEnd(data); // al volver de un corte llega otra vez: ni se cuenta ni suena de nuevo
    if (iWon && isNew && !leftMatch) audio.playVictory();
    teamMatch = null;
    releaseRevive();
    teamHud.hide();
    hud.setTeamMode(null);
    const kills = Number(myRow?.kills) || 0;
    const before = levelOf(loadStats());
    const after = isNew ? levelOf(recordMatch({ kills, won: iWon })) : before;
    mainMenu.refreshStats();
    if (net.selfId) sendLoadout(); // el nivel nuevo se ve en la sala de los demás

    // Quien ya salió al lobby no ve la pantalla final (sigue en la sala hasta que todos vuelvan)
    if (!leftMatch) {
      lobby.renderGameOver(data, iWon, {
        placement: Number(myRow?.placement) || (data.ranking || []).length,
        total: (data.ranking || []).length,
        kills,
        xp: xpForMatch({ kills, won: iWon }),
        before,
        after
      });
    }
  },

  onReturnedToLobby() {
    // Igual que al abandonar (leaveMatchToLobby): sin esto el panel del dron quedaba encima de la sala y seguía mandando
    // el control del dron de la partida anterior
    droneControl.reset();
    world.syncDrones([]);
    scoreboard.hide();
    resetDeathSummary();
    teamMatch = null;
    releaseRevive();
    teamHud.hide();
    hud.setTeamMode(null);
    practiceMatch = false;
    hud.setPracticeMode(false);
    practiceArsenal.close();
    leftMatch = false;
    // "Jugar otra vez" (anfitrión): en cuanto la sala vuelve, se pulsa JUGAR con el mismo modo
    if (playAgainPending) {
      playAgainPending = false;
      setTimeout(() => mainMenu.play(), 600);
    }
    gameMenu.close();
    explosivesFx.reset();
    airdropFx.reset();
    vehicleView.clear();
    decals.clear();
    gunFx.clear();
    // Fuera de partida vuelven las apariencias elegidas en la armería
    lastServerSkins = null;
    localPlayer.setWeaponSkins(loadSavedWeaponSkins());
    audio.setMusicEnabled(true); // la música vuelve solo en el lobby
    backToLobbyWork();
    audio.stopAmbience?.();
    audio.stopPendingSfx?.();
    document.exitPointerLock?.();
    localPlayer.grenadeCookStart = null;
    localPlayer.grenadeReturnWeapon = null;
    localPlayer.active = false;
    localPlayer.endSlide();
    localPlayer.isVaulting = false;
    localPlayer.isCrouching = false;
    localPlayer.isProne = false;
    localPlayer.state = PLAYER_STATE.LOBBY;
    resetHudCache(hudCache);
    hideOpticsUi();
    ui.hudScreen.classList.add('hidden');
    ui.gameoverScreen.classList.add('hidden');
    ui.lobbyScreen.classList.remove('hidden');
    ui.stormVignette.style.opacity = '0';
  }
});
// Vehículos: la red dibuja a los sentados según el vehículo; el jugador local baja/cambia de asiento
net.vehicleView = vehicleView;
// Modo Equipos: el jugador local caído, como cuerpo que otro reanima (sus manos van a su pecho)
net.localReviveTarget = () => ({ avatar: localPlayer.avatar, downed: localPlayer.downed });
localPlayer.vehicleRenderTime = () => net.serverClock.renderTime(performance.now());
localPlayer.onVehicleExitRequest = () => net.vehicleExit();
localPlayer.onVehicleSeatRequest = () => net.vehicleSeat();

// ==================== VERSIÓN DEL SERVIDOR ====================
/** Lo que la sala dejó en pausa durante la partida: el escaparate, los personajes de quien entró y los retratos. */
function backToLobbyWork() {
  if (quality.mobile && governor) rememberGpuLevel(governor.level.gpu, resolutionSteps());
  lobbyShowcase.resume();
  for (const id of lobbyCharacters) needCharacter(id);
  queueMissingPortraits();
}
/** Personajes de la gente de la sala (los que no se pueden soltar tras dibujar su retrato). */
let lobbyCharacters = new Set();
let pageBuildId = null;
function reloadForNewBuild() {
  hud.showToast?.('El servidor se actualizó: recargando el juego…', 'refresh-cw');
  setTimeout(() => location.reload(), 900);
}

// ==================== AJUSTES ====================
// Se aplican al momento: volúmenes al audio, contador de FPS; la sensibilidad, el campo de visión y las teclas se
// leen directamente donde se usan (input.js, camera.js).
onSettingsChange((s) => {
  // Ayudas en pantalla (HUD, panel de controles) con las teclas elegidas
  renderKeyHints();
  ui.btnMute.title = `Silenciar / Activar Audio (Tecla ${keyHint('mute')})`;
  audio.setVolumes?.({
    master: s.volMaster,
    music: s.volMusic,
    sfx: s.volSfx,
    ambience: s.volAmbience,
    weapons: s.volWeapons,
    explosions: s.volExplosions,
    player: s.volPlayer,
    world: s.volWorld,
    ui: s.volUi
  });
  for (const el of [ui.fpsCount, ui.pingMs]) el?.parentElement?.classList.toggle('hidden', !s.showFps);
});
const settingsMenu = createSettingsMenu({
  // La calidad elegida en Ajustes se aplica al momento, sin recargar la página
  onQualityChange(id, label = id) {
    const preset = QUALITY_PRESETS[id];
    if (!preset || preset.id === quality.id) return;
    try {
      applyQualityLive(preset);
    } catch {
      // Aún cargando (el bucle de dibujo no existe todavía): se aplica al recargar
      location.reload();
      return;
    }
    hud.showToast?.(`Calidad gráfica «${label}» aplicada`, 'monitor');
  },
  // Lo que no se puede cambiar en caliente (motor de dibujo WebGL/WebGPU) pide recargar
  onClose({ needsReload } = {}) {
    if (!needsReload) return;
    if (inGameView()) {
      hud.showToast?.('Los nuevos ajustes gráficos se aplicarán al volver a cargar el juego.', 'monitor');
    } else {
      // En el lobby se recarga ya (sin ?calidad ni ?render en la dirección, que mandarían sobre lo elegido)
      const url = new URL(location.href);
      url.searchParams.delete('calidad');
      url.searchParams.delete('render');
      location.replace(url.toString());
    }
  }
});
localPlayer.keyCaptureActive = () => settingsMenu.isCapturing();
// Botón ⚙ junto al de audio (lobby y partida)
const btnSettings = document.createElement('button');
btnSettings.id = 'btn-settings';
btnSettings.type = 'button';
btnSettings.className = 'floating-audio-btn floating-settings-btn';
btnSettings.title = 'Ajustes: ratón, volumen, gráficos y teclas';
setIconText(btnSettings, 'settings', 'Ajustes');
setIconText(ui.btnMute, 'volume-2', 'Audio');
hydrateIcons(document);
btnSettings.addEventListener('click', () => {
  document.exitPointerLock?.();
  settingsMenu.open();
});
// Ajustes y Audio van juntos arriba a la derecha; el HUD y la barra del lobby se apartan según su ancho real
const topActions = document.createElement('div');
topActions.className = 'top-actions';
topActions.append(btnSettings, ui.btnMute);
document.body.appendChild(topActions);
const syncTopActionsWidth = () =>
  document.documentElement.style.setProperty('--top-actions-w', `${Math.ceil(topActions.getBoundingClientRect().width)}px`);
syncTopActionsWidth();
if (typeof ResizeObserver === 'function') new ResizeObserver(syncTopActionsWidth).observe(topActions);

// ==================== MENÚ DE PARTIDA (Esc) ====================
let leftMatch = false; // salió al lobby con la partida en curso: entra en la siguiente
let playAgainPending = false;
/** Últimos jugadores del servidor (nombre, vivo, bajas) para la tabla de Tab. */
let lastSnapshotPlayers = {};
// Modo Equipos: resumen de la partida (null en Battle Royale y práctica)
let teamMatch = null;
/** Datos del modo Equipos para el letrero de la zona del HUD. */
function teamHudMode(tm) {
  return { round: tm.round, unlimited: tm.config.roundTimeSec === 0, closing: tm.config.stormCloseSec > 0 };
}
// Aliado al que se está reviviendo con E mantenida (id) o null
let revivingTargetId = null;
function releaseRevive() {
  if (revivingTargetId) net.teamRevive(revivingTargetId, false);
  revivingTargetId = null;
}
const scoreboard = createScoreboard();
/** La partida en curso es de práctica (todas las armas; el menú Esc ofrece elegir cualquiera). */
let practiceMatch = false;
/** Inventario propio tras recoger botín o saquear una caja (lo manda el servidor). */
function applyLootedInventory(data) {
  audio.playPickup();
  if (data.hp !== undefined) localPlayer.hp = data.hp;
  if (data.armor !== undefined) localPlayer.armor = data.armor;
  if (data.shield !== undefined) localPlayer.shield = data.shield;
  localPlayer.medkits = data.medkits;
  localPlayer.bandages = data.bandages ?? localPlayer.bandages;
  localPlayer.equipped = data.equipped;
  localPlayer.weapons = data.weapons;
  localPlayer.reserveAmmo = data.reserveAmmo;
  if (data.throwables) localPlayer.throwables = data.throwables;
  // El modelo recogido (variante) pasa a ser el de su ranura, en primera y tercera persona
  if (data.weaponSkins) applyServerSkins(data.weaponSkins);
  localPlayer.setEquippedWeaponVisual(localPlayer.equipped);
}

// Panel de saqueo de las cajas militares; al cerrarlo se vuelve a capturar el ratón para seguir jugando
const cratePanel = createCratePanel({
  onTake: (lootId, index) => net.requestCrateTake(lootId, index),
  onClose: () => {
    if (inGameView() && localPlayer.alive && !gameMenu.isOpen() && !isMobileMode()) renderer.domElement.requestPointerLock?.();
  }
});

const practiceArsenal = createPracticeArsenal({
  getCurrent: () => ({ equipped: localPlayer.equipped, skins: localPlayer.weaponSkins }),
  onDummiesHere() {
    net.practiceDummiesHere();
    practiceArsenal.close();
    gameMenu.close();
    requestRawPointerLock(renderer.domElement);
  },
  onPick(slot, variant) {
    const skins = { ...localPlayer.weaponSkins, [slot]: variant };
    localPlayer.setWeaponSkins(skins);
    if (slot === 'throwable') net.selectThrowable(variant);
    else net.sendWeaponSkins(skins);
    if (localPlayer.equipped !== slot) localPlayer.trySwitchWeapon(slot);
    // Elegida: de vuelta al juego con el arma en la mano
    practiceArsenal.close();
    gameMenu.close();
    requestRawPointerLock(renderer.domElement);
  }
});
const gameMenu = createGameMenu({
  isAlive: () => localPlayer.alive,
  isPractice: () => practiceMatch,
  onArsenal: () => practiceArsenal.open(),
  onResume: () => requestRawPointerLock(renderer.domElement),
  onSettings: (tab) => settingsMenu.open(tab),
  onForfeit: () => {
    net.forfeit(); // el servidor lo da por eliminado ("Abandonó la partida")
    leaveMatchToLobby();
  },
  onLeave: () => {
    // Eliminado: el servidor sabe que ya no mira; si nadie más juega ni mira, termina la partida y la sala vuelve
    // (antes había que esperar a que los bots la acabaran)
    net.forfeit();
    leaveMatchToLobby();
  }
});
/** En partida, con el HUD a la vista y sin la pantalla final. */
const inGameView = () =>
  localPlayer.active &&
  localPlayer.state !== PLAYER_STATE.LOBBY &&
  !ui.hudScreen.classList.contains('hidden') &&
  ui.gameoverScreen.classList.contains('hidden');
// Atajos del navegador (Ctrl+W cierra la pestaña…): pantalla completa con teclado bloqueado, atajos cancelados y
// confirmación antes de cerrar mientras se juega (core/browserShortcuts.js)
installBrowserShortcutGuard({
  isInMatch: inGameView,
  isEnabled: () => getSettings().lockBrowserKeys,
  canvas: renderer.domElement
});
// Tabla de la partida: visible mientras se mantiene pulsado Tab (vivos, bajas de cada jugador)
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Tab') return;
  if (!inGameView() || settingsMenu.isOpen() || gameMenu.isOpen()) return;
  e.preventDefault(); // que Tab no mueva el foco por la página
  if (!e.repeat) scoreboard.show(lastSnapshotPlayers, net.selfId, teamMatch);
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Tab') scoreboard.hide();
});
// Al perder el foco la ventana (Alt+Tab) no llega el keyup: se cierra igual
window.addEventListener('blur', () => scoreboard.hide());
// Esc suelta el ratón (lo hace el navegador): en partida, eso abre el menú
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && inGameView() && !settingsMenu.isOpen() && !cratePanel.isOpen()) gameMenu.open();
});
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || document.pointerLockElement || settingsMenu.isOpen() || !inGameView()) return;
  if (practiceArsenal.isOpen()) practiceArsenal.close(); // Esc en el arsenal vuelve al menú
  else if (gameMenu.isOpen()) gameMenu.close();
  else gameMenu.open();
});
// Móvil: «volver al juego» (no hay ratón que capturar, core/input.js) cierra los menús igual
// Móvil: «atrás» cierra lo que esté abierto; en partida abre el menú; en la sala, sin nada abierto, la siguiente vez sale
document.addEventListener('cocora:back', (e) => {
  const visible = (sel) => [...document.querySelectorAll(sel)].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
  const close = visible('.tc-editor [data-act="cancel"], .set-close, .pa-close, .cp-close, .armory-close, .lb-drawer-close');
  if (close) {
    /** @type {HTMLElement} */ (close).click();
    e.preventDefault();
  } else if (inGameView()) {
    if (gameMenu.isOpen()) gameMenu.close();
    else gameMenu.open();
    e.preventDefault();
  }
});
document.addEventListener('cocora:touch-resume', () => {
  gameMenu.close();
  settingsMenu.close();
  practiceArsenal.close();
});
// Al volver a capturar el ratón (clic en el juego) el menú se cierra
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement) {
    gameMenu.close();
    settingsMenu.close();
    practiceArsenal.close();
  }
});
// Caja militar abierta: se cierra al alejarse, al morir o si la caja desapareció
setInterval(() => {
  if (!cratePanel.isOpen()) return;
  const item = world.lootItemsData.get(cratePanel.openId());
  const far = !item || Math.hypot(item.x - localPlayer.x, item.z - localPlayer.z) > 3.6 || Math.abs(item.y - localPlayer.y) > 2.2;
  if (far || !localPlayer.alive || !inGameView()) cratePanel.close();
}, 250);
/** Soltar el arma con el aviso ya programado (dropRequest.js): no se programa otro. */
const dropGuard = { pending: false };
// Soltar el arma en la mano (Y por defecto, se cambia en Ajustes → Controles): queda en el suelo para un aliado
window.addEventListener('keydown', (e) => {
  if (e.repeat || mapKey(e.code) !== 'KeyY' || !inGameView() || !localPlayer.alive || localPlayer.downed) return;
  if (settingsMenu.isOpen() || gameMenu.isOpen() || practiceArsenal.isOpen()) return;
  if (document.activeElement?.tagName === 'INPUT') return;
  if (localPlayer.state !== PLAYER_STATE.GROUND) return;
  if (droneControl.isControlling()) return; // manejando un dron las teclas son del dron
  const eq = localPlayer.equipped;
  if (!eq || eq === 'fists' || eq === 'throwable') {
    hud.showToast('No tienes un arma para soltar');
    return;
  }
  // Primera persona: la mano deja ir el arma abajo y afuera (fpInteract 'drop') y el aviso sale cuando ya está fuera, si
  // el gesto no se cortó (disparar, apuntar...: el arma vuelve y no se suelta); al cambiar el servidor de arma sube la
  // siguiente con su resorte de sacar
  // (dropGuard: Y dos veces seguidas no programa dos avisos)
  requestDrop({
    play: () => playGesture('drop'),
    sendAt: interactSendAt('drop'),
    stillDropping: () => localPlayer.alive && localPlayer.equipped === eq && localPlayer.fpRig.interactActive('drop'),
    send: () => net.dropWeapon(),
    guard: dropGuard
  });
});

// Práctica: B abre directamente el arsenal (suelta el ratón para poder elegir)
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyB' || e.repeat || !practiceMatch || !inGameView() || !localPlayer.alive) return;
  if (localPlayer.state === PLAYER_STATE.VEHICLE) return; // en un vehículo B cambia de asiento
  if (settingsMenu.isOpen() || practiceArsenal.isOpen()) return;
  document.exitPointerLock?.(); // eso abre el menú Esc; el arsenal queda encima
  practiceArsenal.open();
});

// Modo Equipos: mantener E junto al cuerpo de un aliado caído lo revive (soltar o alejarse lo cancela)
window.addEventListener('keydown', (e) => {
  if (e.repeat || !teamMatch || !inGameView() || !localPlayer.alive) return;
  if (mapKey(e.code) !== 'KeyE' || settingsMenu.isOpen() || gameMenu.isOpen()) return;
  const target = teamHud.nearestRevivable();
  if (!target) return;
  revivingTargetId = target.id;
  localPlayer.interruptEmote(); // reanimar corta el baile (el servidor también)
  net.teamRevive(target.id, true);
});
window.addEventListener('keyup', (e) => {
  if (revivingTargetId && mapKey(e.code) === 'KeyE') releaseRevive();
});
window.addEventListener('blur', releaseRevive);

/** Salir de la partida al lobby (eliminado o tras abandonar): la partida sigue para los demás. */
function leaveMatchToLobby({ ended = false } = {}) {
  resetDeathSummary();
  droneControl.reset();
  world.syncDrones([]);
  leftMatch = true;
  releaseRevive();
  teamHud.hide();
  hud.setTeamMode(null);
  practiceMatch = false;
  hud.setPracticeMode(false);
  practiceArsenal.close();
  scoreboard.hide();
  gameMenu.close();
  document.exitPointerLock?.();
  audio.stopAmbience?.();
  audio.stopPendingSfx?.();
  audio.setMusicEnabled(true);
  backToLobbyWork();
  explosivesFx.reset();
  airdropFx.reset();
  localPlayer.active = false;
  ui.hudScreen.classList.add('hidden');
  hideOpticsUi();
  ui.stormVignette.style.opacity = '0';
  ui.lobbyScreen.classList.remove('hidden');
  // No se puede iniciar otra partida mientras esta sigue: el servidor devuelve a todos a la sala al terminar
  for (const b of [ui.btnStartSolo, ui.btnStartMatch, ui.btnStartPractice]) if (b) b.disabled = true;
  mainMenu.syncPlayState();
  if (ui.lobbyCountdown) {
    ui.lobbyCountdown.textContent = ended
      ? 'La partida terminó: la sala vuelve cuando el anfitrión decida (o en 30 s).'
      : 'Partida en curso: entrarás en la siguiente cuando termine.';
  }
}

// Fauna y jugadores comparten el reloj del servidor: se dibujan en el mismo instante y el
// disparo envía ese instante para la compensación de latencia.
world.wildlifeClock = net.serverClock;

localPlayer.onJumpRequest = () => net.requestJump();
localPlayer.onShootRequest = (payload) => net.requestShoot(payload);
localPlayer.getAimDistance = (origin, dir, maxDist) => net.aimDistance(origin, dir, maxDist, localPlayer.vehicleId);
localPlayer.onVehicleFireRequest = (payload) => net.requestVehicleFire(payload);
// Gestos (bailes): menú con la tecla N y aviso al servidor (player/emotes.js)
const emoteWheel = createEmoteWheel();
localPlayer.onEmoteMenuChange = (open, pick) => emoteWheel.update(open, pick);
localPlayer.onEmoteRequest = (id, seq) => net.sendEmote(id, seq);
// En la sala de espera: botón «Bailes» (o N) abre el mismo menú para elegir con clic; todos lo ven en la vitrina
function isLobbyOnScreen() {
  return !ui.lobbyScreen.classList.contains('hidden');
}
// Con un baile en curso el centro del menú lo para: en la sala no hay cómo cortarlo moviéndose
const openLobbyEmotes = () =>
  emoteWheel.openPicker((id) => net.sendEmote(id), lobbySelfEmote ? () => net.sendEmote(null) : null);
document.getElementById('lb-open-emotes')?.addEventListener('click', openLobbyEmotes);
window.addEventListener('keydown', (e) => {
  if (mapKey(e.code) !== 'KeyN' || e.repeat || localPlayer.active || !isLobbyOnScreen()) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  openLobbyEmotes();
});
localPlayer.onShotFx = (shot) => gunFx.emitShot(shot);
localPlayer.onCasingDrop = (drop) => gunFx.emitDrop(drop);
localPlayer.onReloadRequest = () => net.requestReload();
localPlayer.onSwitchWeaponRequest = (w) => net.requestSwitchWeapon(w);
localPlayer.onSelectThrowableRequest = (type) => net.selectThrowable(type);
localPlayer.onDetonateRequest = () => net.detonateCharges();
// Primera persona: la granada o el cohete propios salen de la mano / del tubo en el fotograma del lanzamiento
localPlayer.onLocalLaunch = (launch) => explosivesFx.launchLocal(launch);
// Espectador: jugadores vivos que se ven en el mapa (no los que siguen dentro del avión)
// La killcam usa el modelo de primera persona mientras dura: el espectador no lo toca
localPlayer.isViewmodelBusy = () => killcam.active;
localPlayer.getSpectateTargets = () => {
  const out = [];
  for (const e of net.remotePlayers.values()) {
    if (!e.alive || e.state === PLAYER_STATE.PLANE || e.state === PLAYER_STATE.LOBBY || !e.avatar?.root || e.avatarShown === false) continue; // lógico (no el recorte por encuadre: cullRemoteAvatar)
    out.push({
      id: e.id,
      name: e.name,
      alive: true,
      position: e.avatar.root.position,
      avatar: e.avatar,
      yaw: e.yaw,
      pitch: e.pitch,
      // Para el HUD del espectador: vida y arma de quien se sigue
      hp: e.hp,
      maxHp: e.maxHp,
      equipped: e.equipped,
      weaponSkins: e.weaponSkins,
      reloading: Boolean(e.reloading),
      // Para sus manos en primera persona (spectator.js updateSpectatorViewmodel)
      avatarInfo: e.avatarInfo,
      state: e.state,
      speed: e.drawnSpeed,
      mode: e.drawnMode,
      sliding: e.isSliding,
      crouching: e.isCrouching,
      swimming: Boolean(e.isSwimming)
    });
  }
  return out;
};
localPlayer.onHealRequest = (itemType) => net.requestHeal(itemType);
localPlayer.onGrenadePin = () => audio.playGrenadePin(localPlayer.weaponSkins?.throwable);
localPlayer.onCancelHealRequest = () => net.cancelHeal();
localPlayer.onHealCancelledLocal = () => hud.showToast('Curación cancelada', 'circle-x');
localPlayer.onDeployHint = (msg, icon) => hud.showToast(msg, icon);
// Javelin: retícula de fijado y blancos (jugadores remotos en tierra, vivos)
localPlayer.onJavelinLock = (st) => updateJavelinHud(st);
localPlayer.getLockCandidates = () => {
  const out = [];
  for (const e of net.remotePlayers.values()) {
    if (!e.alive || e.state !== PLAYER_STATE.GROUND || !e.avatar?.root) continue;
    const p = e.avatar.root.position;
    out.push({ id: e.id, x: p.x, y: p.y, z: p.z });
  }
  // Vehículos (no el propio ni los destruidos): el Javelin los persigue igual
  vehicleView.forEach((v) => {
    if (v.id === localPlayer.vehicleId || (vehicleView.latest(v.id)?.flags ?? 0) & 4) return;
    const p = v.root.position;
    out.push({ id: v.id, x: p.x, y: p.y + 0.3, z: p.z, vehicle: true });
  });
  // Drones en el aire (no los propios): el Javelin los fija y los derriba (findLockCandidate mira 1 m sobre `y`)
  for (const d of world.dronesById?.values() || []) {
    if (!d.state || d.state.owner === net.selfId) continue;
    const p = d.root.position;
    out.push({ id: d.id, x: p.x, y: p.y - 1, z: p.z });
  }
  return out;
};
localPlayer.onSightChange = (weaponId, sightId, picked) => {
  const label = SIGHTS[sightId]?.label || 'Mira de hierro';
  hud.showToast(picked ? `Mira montada: ${label} · T para cambiar` : `Mira: ${label}`, 'telescope');
};
localPlayer.onSuppressorChange = (on, picked) => {
  const key = keyHint('suppressor');
  if (picked) hud.showToast(`Silenciador puesto (pistola, subfusil, fusiles y francotirador) · ${key} para quitarlo`);
  else hud.showToast(on ? 'Silenciador puesto' : 'Silenciador quitado', on ? 'volume-x' : 'volume-2');
};
localPlayer.onSpawnHealParticles = (x, y, z) => world.spawnHealParticles(x, y, z);
localPlayer.onSlideChange = (active) => net.sendSlideState(active);
localPlayer.onSpawnSlideDust = (x, y, z, yaw) => world.spawnSlideDust(x, y, z, yaw);
localPlayer.onSpawnWaterRipples = (x, z, moving, intensity) => world.spawnWaterRipples(x, z, moving, intensity);
localPlayer.onBreakWindowRequest = (windowId) => net.requestBreakWindow(windowId);
// Drones (shared/drones.js): J / K, control remoto, cámara y panel (player/droneControl.js)
const droneControl = new DroneControl({ net, camera, localPlayer, world, hud, audio });
localPlayer.droneControl = droneControl;
world.droneSpotted = droneControl.spotted;
// Diagnóstico de la primera persona (?diag o F9; Mayús+F9 copia): para la captura de un jugador sin manos ni arma
installFpDiag({ renderer, localPlayer, droneControl, getQuality: () => quality?.id });

/** Último golpe de empujar un vehículo de cada jugador (ms): uno por empujón, no por cada aviso. */
const lastShoveAt = new Map();
/** Última caja que saqueaba cada jugador ({ lootId, t }): el gesto al empezar, no con cada objeto. */
const lastCrateBy = new Map();
const CRATE_GESTURE_AGAIN_MS = 4000;
/**
 * Gesto de otro jugador cuando el servidor dice quién fue (puerta, recoger con E, regalo, caja militar, enderezar): su
 * mano en tercera persona (tpInteract.js) y el sonido del gesto si está cerca. El propio ya lo hizo al pulsar E.
 */
function remoteGesture(playerId, kind) {
  if (!playerId || playerId === net.selfId) return;
  const entry = net.remotePlayers.get(playerId);
  const avatar = entry?.avatar;
  if (!avatar || !entry.alive) return;
  avatar.playInteract?.(kind);
  const p = avatar.root.position;
  const d = camera.position.distanceTo(p);
  if (kind === 'flip') {
    const now = performance.now();
    if (now - (lastShoveAt.get(playerId) ?? 0) < 450) return;
    lastShoveAt.set(playerId, now);
  }
  audio.playInteractCues?.(kind, true, d, p);
}

/** Lo que tocan las manos en primera persona (player/fpInteract.js): un punto del mundo y, en las puertas, empujar o tirar. */
const gestureTarget = { x: 0, y: 0, z: 0, push: true };
/** Punto del mundo de un objeto del suelo a la altura `up` (m) sobre su base, para el gesto de las manos. */
function gestureAt(item, up) {
  gestureTarget.x = item.x;
  gestureTarget.y = item.y + up;
  gestureTarget.z = item.z;
  gestureTarget.push = true;
  return gestureTarget;
}

/**
 * Gesto de las manos (primera persona, fpInteract.js; tercera, tpInteract.js) sin poder romper nunca lo que lo pidió:
 * la petición al servidor ya salió antes. Devuelve lo que dure en primera persona (0 si no se jugó).
 */
function playGesture(kind, target = null) {
  try {
    return localPlayer.playInteractGesture(kind, target);
  } catch (err) {
    console.warn('[manos] gesto', kind, err?.message || err);
    return 0;
  }
}

// Sonidos de los gestos de primera persona, cada uno en su momento de la animación (fpInteract.js)
localPlayer.fpRig.onInteractCue = (name) => audio.playInteractSound(name);

localPlayer.onInteractRequest = () => {
  const currentInteractable = hud.getInteractable();
  if (!currentInteractable || localPlayer.downed) return;
  const lootItem = currentInteractable.kind === 'loot' ? world.lootItemsData.get(currentInteractable.id) : null;
  if (lootItem?.type === 'crate') {
    // Caja militar: abre el panel de saqueo y suelta el ratón para poder hacer clic (las manos levantan la tapa)
    cratePanel.open(lootItem);
    document.exitPointerLock?.();
    playGesture('crate', gestureAt(lootItem, 0.45));
  } else if (currentInteractable.kind === 'loot') {
    net.requestPickup(currentInteractable.id);
    // Regalo: las dos manos lo abren; lo demás, la izquierda baja y lo coge
    if (lootItem) playGesture(lootItem.type === 'gift' ? 'gift' : 'loot', gestureAt(lootItem, lootItem.type === 'gift' ? 0.25 : 0.08));
  } else if (currentInteractable.kind === 'door') {
    net.requestInteractDoor(currentInteractable.id);
    // La izquierda a la manija: empuja o tira según hacia dónde gira la hoja
    const door = world.doorVisuals?.get(currentInteractable.id);
    playGesture('door', door ? doorGrip(door.data, door.curAngle, localPlayer.x, localPlayer.z, gestureTarget) : null);
  } else if (currentInteractable.kind === 'vehicle') {
    localPlayer.interruptEmote(); // subirse corta el baile (el servidor también)
    net.vehicleEnter(currentInteractable.id);
  } else if (currentInteractable.kind === 'vehicle_flip') {
    localPlayer.interruptEmote(); // empujar el vehículo volcado, también
    startVehicleFlipHold(currentInteractable.id);
    const veh = vehicleView.get(currentInteractable.id);
    playGesture('flip', veh ? gestureAt(veh.root.position, 0.4) : null);
  }
};

// Vehículo volcado: mantener E lo endereza (el servidor cuenta un aviso cada 0,25 s; 1,5 s seguidos)
let vehicleFlipTimer = null;
function startVehicleFlipHold(vehicleId) {
  if (vehicleFlipTimer) return;
  net.vehicleFlip(vehicleId);
  let pushes = 0;
  vehicleFlipTimer = setInterval(() => {
    const it = hud.getInteractable();
    if (!localPlayer.keys.KeyE || !localPlayer.alive || it?.kind !== 'vehicle_flip' || it.id !== vehicleId) {
      clearInterval(vehicleFlipTimer);
      vehicleFlipTimer = null;
      localPlayer.releaseInteractGesture('flip'); // las manos se apartan y vuelve el arma
      return;
    }
    net.vehicleFlip(vehicleId);
    // En tercera persona (sin el gesto de primera, que suena solo) un golpe por empujón (cada dos avisos)
    if (localPlayer.viewMode !== 'first' && ++pushes % 2 === 0) audio.playInteractSound?.('shove');
  }, 250);
}
localPlayer.onCameraModeChanged = (mode) => {
  const labels = {
    cabin_third: 'Vista Avión: Cabina 3ra Persona',
    cabin_first: 'Vista Avión: Asiento 1ra Persona',
    plane_exterior: 'Vista Avión: Exterior Panorámica',
    third: 'Cámara: 3ra Persona Cel-Shaded',
    first: 'Cámara: 1ra Persona Táctica'
  };
  hud.showToast(labels[mode] || 'Vista cambiada', 'video');
};

// Armería: apariencia de armas elegida por el jugador (guardada en el navegador y sincronizada por red)
localPlayer.setWeaponSkins(loadSavedWeaponSkins());
// Lobby principal: menú (modos, paneles, perfil) y el personaje elegido en 3D en el centro
const mainMenu = createMainMenu({ ui, audio });
// Modo Equipos: panel de la sala (bandos y opciones) e interfaz en partida (marcador, aliados, revivir)
const teamLobby = createTeamLobby({ root: document.getElementById('tm-root'), net, audio, getSelfId: () => net.selfId });
const lobbyChat = createLobbyChat({ root: document.getElementById('lb-chat'), net, getSelfId: () => net.selfId });
const teamHud = createTeamHud({ camera, getSelfId: () => net.selfId, localPlayer, net, getPlayers: () => lastSnapshotPlayers });
// Disparo automático del móvil (opcional): ¿la mira pasa por un enemigo vivo a menos de `range` m y sin pared en medio?
// Cuerpo aproximado por tres esferas (piernas, pecho y cabeza) sobre la posición dibujada; sin asignaciones salvo el
// rayo contra los vóxeles, y solo cuando ya hay alguien alineado.
const _afDir = new THREE.Vector3();
const AF_HEIGHTS = [0.55, 1.15, 1.62];
const AF_RADIUS2 = 0.42 * 0.42;
function autoFireTarget(range) {
  if (!currentMap) return false;
  camera.getWorldDirection(_afDir);
  const o = camera.position;
  for (const e of net.remotePlayers.values()) {
    if (!e.alive || !e.avatar || (net.selfTeam && e.team === net.selfTeam)) continue;
    const p = e.avatar.root.position;
    for (const h of AF_HEIGHTS) {
      const vx = p.x - o.x;
      const vy = p.y + h - o.y;
      const vz = p.z - o.z;
      const t = vx * _afDir.x + vy * _afDir.y + vz * _afDir.z;
      if (t <= 0.5 || t > range) continue;
      if (vx * vx + vy * vy + vz * vz - t * t > AF_RADIUS2) continue;
      if (!raycastVoxels(currentMap, o, _afDir, t - 0.3).hit) return true;
      break;
    }
  }
  return false;
}
// Controles táctiles (solo en el móvil): joystick, mirar arrastrando y botones; van a la misma entrada que el teclado
const touchControls = isMobileMode()
  ? createTouchControls({
      player: localPlayer,
      hud,
      world,
      droneControl,
      isBlocked: () =>
        !inGameView() || settingsMenu.isOpen() || gameMenu.isOpen() || cratePanel.isOpen() || practiceArsenal.isOpen(),
      openPause: () => gameMenu.open(),
      openEmotes: () =>
        emoteWheel.openPicker((id) => {
          if (localPlayer.canEmote?.(false)) localPlayer.startEmote(id);
        }),
      canRevive: () => Boolean(teamMatch && teamHud.nearestRevivable()),
      isReplay: () => killcam.active || deathScreen.active,
      requestPickup: (id) => net.requestPickup(id),
      getSelfId: () => net.selfId,
      autoFireTarget,
      sendChat: (text) => net.sendLobbyChat(text)
    })
  : null;
if (touchControls) {
  touchControls.mountSettings(document.querySelector('#settings-menu [data-pane="tactil"]'));
  if (urlParams.has('debug')) window.__touch = touchControls;
}
matchChatToast = (msg) => {
  const team = msg?.scope === 'team';
  if (!msg?.text || !inGameView() || !(team || touchControls)) return;
  hud.showToast(`${team ? '[Equipo] ' : ''}${msg.name || '?'}: ${String(msg.text).slice(0, 80)}`, 'message-square');
};
const lobbyShowcase = createLobbyShowcase({
  container: document.getElementById('lb-showcase'),
  // Ni con la armería, los ajustes o un panel de la sala encima (tapan el escaparate con un desenfoque: el navegador lo
  // recalculaba en cada fotograma del escaparate; quieto, una vez)
  isVisible: () => !ui.lobbyScreen.classList.contains('hidden') && !(window.__loading && document.getElementById('loading-screen')) && !lobbyCoveredByPanel(),
  maxPixelRatio: quality.mobile ? 1 : 1.5
});
const lobbyCovers = [];
/** ¿Hay un panel a pantalla completa sobre la sala (armería, ajustes, equipamiento, sala, equipos, controles)? */
function lobbyCoveredByPanel() {
  if (!lobbyCovers.length) {
    lobbyCovers.push(...document.querySelectorAll('.lb-drawer, .set-menu'));
    const armoryEl = document.getElementById('armory-overlay');
    if (armoryEl) lobbyCovers.push(armoryEl);
    if (lobbyCovers.length < 3) {
      lobbyCovers.length = 0; // aún no están todos creados: se vuelve a mirar
      return false;
    }
  }
  for (const el of lobbyCovers) if (!el.classList.contains('hidden')) return true;
  return false;
}
const loadoutPicker = createLoadoutPicker({
  characterContainer: document.getElementById('character-cards'),
  weaponContainer: document.getElementById('weapon-cards'),
  parachuteContainer: document.getElementById('parachute-cards'),
  onChange(next) {
    loadout = next;
    if (net.selfId) sendLoadout();
    mainMenu.setLoadout(next);
    lobbyShowcase.set({ character: next.character, weapon: next.weapon });
    needCharacter(next.character);
  }
});
loadout = loadoutPicker.get();
/** Equipo elegido + nivel del perfil (el nivel solo se muestra en la sala de los demás). */
function sendLoadout() {
  net.sendLoadout({ ...loadout, level: levelOf(loadStats()).level });
}
mainMenu.setLoadout(loadout);
lobbyShowcase.set({ character: loadout.character, weapon: loadout.weapon, skins: localPlayer.weaponSkins });
lobbyShowcase.start();
// Retratos del selector (ui/loadoutPortraits.js): de uno en uno en los momentos libres de la sala, cada uno en su
// tarjeta en cuanto está. Antes iban los tres lotes (20 personajes, paracaídas y armas) en un solo fotograma, con la
// compilación y la codificación PNG síncronas: la sala se congelaba al aparecer y al cambiar algo en la armería.
const portraitUrls = { character: new Map(), weapon: new Map(), parachute: new Map() };
const portraitSetters = {
  character: [(m) => loadoutPicker.setCharacterImages(m), (m) => mainMenu.setCharacterImages(m)],
  weapon: [(m) => loadoutPicker.setWeaponImages(m), (m) => mainMenu.setWeaponImages(m)],
  parachute: [(m) => loadoutPicker.setParachuteImages(m), (m) => mainMenu.setParachuteImages(m)]
};
/** Pone un retrato en su tarjeta y en el resumen, y suelta la imagen anterior del mismo id. */
function setPortrait(kind, id, url) {
  const map = portraitUrls[kind];
  const prev = map.get(id);
  map.set(id, url);
  portraitSetters[kind][0](new Map([[id, url]]));
  portraitSetters[kind][1](map);
  if (prev && prev !== url && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
}
/** Cola de retratos: un solo renderizador a la vez; si llegan dos peticiones de armas seguidas, solo cuenta la última. */
let portraitQueue = Promise.resolve();
let weaponPortraitToken = 0;
const queuePortraits = (job, what) => {
  portraitQueue = portraitQueue.then(job).catch((err) => console.warn(`[sala] no se pudieron dibujar ${what} del selector:`, err?.message || err));
};
/** Retratos de las armas iniciales con la apariencia de la armería (se rehacen al cambiarla). */
function refreshWeaponPortraits() {
  const token = ++weaponPortraitToken;
  queuePortraits(() => {
    if (token !== weaponPortraitToken) return null;
    const skins = localPlayer.weaponSkins || {};
    return renderWeaponPortraits(STARTING_WEAPON_OPTIONS.map((o) => ({ id: o.id, skin: skins[o.id] })), (id, url) => setPortrait('weapon', id, url));
  }, 'las armas');
}
// Los modelos ya están precargados: retratos una sola vez, después del primer cuadro de la sala
// Los personajes ya cargados, con la sala; el resto se baja, se dibuja y se suelta la primera vez que se abre el equipamiento
const characterIds = CHARACTER_OPTIONS.map((o) => o.id).filter((id) => id !== 'auto');
let portraitsWanted = false; // el equipamiento ya se abrió: hacen falta todos
const queueCharacterPortraits = (ids) => queuePortraits(
  () => renderCharacterPortraits(ids, (id, url) => setPortrait('character', id, url), {
    load: ensureSoldierCharacter,
    // Empezó la partida: lo que falte, al volver a la sala (backToLobbyWork)
    cancelled: () => localPlayer.active,
    release(id) {
      const used = id === loadout.character || lobbyCharacters.has(id) || avatarWarmSpecList.some(([c]) => c === id)
        || localPlayer.active || [...net.remotePlayers.values()].some((e) => e.avatarInfo.character === id);
      if (!used) releaseSoldierCharacter(id);
    }
  }),
  'los personajes'
);
function queueMissingPortraits() {
  if (!portraitsWanted) return;
  const rest = characterIds.filter((id) => !portraitUrls.character.has(id));
  if (rest.length) queueCharacterPortraits(rest);
}
{
  const drawer = document.getElementById('lb-drawer-loadout');
  const open = () => {
    portraitsWanted = true;
    queueMissingPortraits();
  };
  if (!drawer) requestAnimationFrame(open);
  else {
    const watch = new MutationObserver(() => {
      if (drawer.classList.contains('hidden')) return;
      watch.disconnect();
      open();
    });
    watch.observe(drawer, { attributes: true, attributeFilter: ['class'] });
  }
}
requestAnimationFrame(() => {
  queueCharacterPortraits(characterIds.filter(isSoldierCharacterReady));
  refreshWeaponPortraits();
  queuePortraits(() => renderParachutePortraits(PARACHUTE_OPTIONS.map((o) => o.id).filter((id) => id !== 'auto'), (id, url) => setPortrait('parachute', id, url)), 'los paracaídas');
});
const armory = createArmory({
  onChange(skins) {
    localPlayer.setWeaponSkins(skins);
    net.sendWeaponSkins(skins);
    refreshWeaponPortraits();
    lobbyShowcase.set({ skins: { ...skins } });
  }
});

lobby.bindControls({
  audio,
  net,
  armory,
  onPlayAgain: () => {
    playAgainPending = true;
  },
  onLeaveToLobby: () => {
    net.forfeit(); // si ya nadie mira la pantalla final, la sala vuelve sin esperar al anfitrión
    ui.gameoverScreen.classList.add('hidden');
    leaveMatchToLobby({ ended: true });
  },
  onNickname: (nickname) => {
    myNickname = nickname;
    saveNickname(nickname);
  }
});
// Se entra a la sala al abrir el juego (con el apodo de la última vez); el apodo se cambia en el perfil
lobby.autoJoin(loadNickname());

let minimapAccum = 0;
// Primera persona: rig de las armas del suelo más cercanas (dos como mucho, a menos de FP_PREWARM_RADIUS m) construido de
// fondo antes de recogerlas (viewmodel.prewarmPack): al recoger una (el servidor la equipa sola si se lleva el machete)
// sale ya, sin mano vacía. Cuatro veces por segundo; sin asignaciones (forEach con la función de módulo)
const FP_PREWARM_RADIUS = 12;
const fpPrewarm = { accum: 0, x: 0, z: 0, a: null, ad: Infinity, b: null, bd: Infinity };
function fpPrewarmVisit(item) {
  const s = fpPrewarm;
  if (localPlayer.weapons?.[item.type]?.unlocked || !localPlayer.fpRig.packKeyOf(item.type)) return;
  const d = (item.x - s.x) * (item.x - s.x) + (item.z - s.z) * (item.z - s.z);
  if (d > FP_PREWARM_RADIUS * FP_PREWARM_RADIUS) return;
  if (d < s.ad) {
    s.b = s.a;
    s.bd = s.ad;
    s.a = item.type;
    s.ad = d;
  } else if (d < s.bd && item.type !== s.a) {
    s.b = item.type;
    s.bd = d;
  }
}

// Ambiente de partida (bosque, río, motor del avión) y explosiones de los cañones del AC-130
const AIRBORNE_STATES = new Set([PLAYER_STATE.SKYDIVING, PLAYER_STATE.PARACHUTING]);
const ambienceState = { inGame: false, riverProximity: 0, planeDistance: 1e9, inPlane: false, altitude: 0, swimming: false };
let ambienceAccum = 0;
let cannonClock = 0;

// Sonido de los vehículos: motores (tono por velocidad y acelerador), derrapes, choques y el pedaleo de la bici
const vehAudioState = new Map();
const _heliAudio = {};
function updateVehicleAudio(dt, inGame) {
  if (!inGame) {
    vehAudioState.clear();
    audio.pruneVehicleEngines?.(0);
    return;
  }
  const cam = camera.position;
  vehicleView.forEach((e) => {
    const mine = e.id === localPlayer.vehicleId && localPlayer.vehiclePred;
    const row = vehicleView.latest(e.id);
    if (!row || row.flags & 4) return;
    const s = mine ? localPlayer.vehiclePred : row;
    const pos = e.root.position;
    const dist = Math.hypot(pos.x - cam.x, pos.y - cam.y, pos.z - cam.z);
    if (dist > 120) return;
    let st = vehAudioState.get(e.id);
    if (!st) vehAudioState.set(e.id, (st = { speed: s.speed, skidCd: 0, pedal: 0 }));
    const speed = s.speed || 0;
    const engine = mine ? s.engine : Boolean(row.flags & 1);
    if (VEHICLE_TYPES[e.type]?.flight) {
      // Rotor: el sonido sigue al régimen; cerca del suelo levanta polvo (u ondas en el agua)
      const rotor = mine ? s.rotor || 0 : (vehicleView.sample(e.id, net.serverClock.renderTime(performance.now()), _heliAudio)?.rotor ?? 0);
      if (rotor > 0.02) audio.updateVehicleEngine?.(e.id, 'helicopter', speed, rotor, pos, dt);
      st.dust = (st.dust || 0) - dt;
      if (rotor > 0.6 && st.dust <= 0 && currentMap) {
        st.dust = 0.12;
        const gy = currentMap.getGroundHeightAt(pos.x, pos.z, pos.y + 0.5);
        if (pos.y - gy < 9) {
          const a = Math.random() * Math.PI * 2;
          const r = 2 + Math.random() * 2.5;
          const dx = pos.x + Math.cos(a) * r;
          const dz = pos.z + Math.sin(a) * r;
          if (currentMap.isInWater?.(dx, gy + 0.2, dz)) world.spawnWaterRipples(dx, dz, true, 1.2);
          else world.spawnSlideDust(dx, gy, dz, a);
        }
      }
      // Alarma de daño (por debajo del 30 %) para quien va dentro
      if (e.id === localPlayer.vehicleId && row.hp < 360) {
        st.alarm = (st.alarm || 0) - dt;
        if (st.alarm <= 0) {
          st.alarm = 0.8;
          audio.playLockTone?.('seek');
        }
      }
    } else if (e.type === 'bicycle') {
      st.pedal += (dt * Math.abs(speed)) / 2.2; // una vuelta de biela cada ~2,2 m
      if (st.pedal >= 1) {
        st.pedal %= 1;
        audio.playPedal?.(dist, pos);
      }
    } else if (engine) {
      const keys = localPlayer.keys;
      const load = mine
        ? (keys.KeyW || keys.KeyS || keys.ArrowUp || keys.ArrowDown ? 1 : 0.15) * ((s.boostT || 0) > 0 ? 1.3 : 1)
        : Math.abs(speed) - Math.abs(st.speed) > 0.15 ? 1 : 0.3;
      audio.updateVehicleEngine?.(e.id, e.type, speed, Math.min(1, load), pos, dt);
    }
    // Derrape: la velocidad lateral (la que no va en el sentido del vehículo) chirría
    const slip = Math.sqrt(Math.max(0, (s.vx || 0) ** 2 + (s.vz || 0) ** 2 - speed * speed));
    st.skidCd -= dt;
    if (slip > 3 && st.skidCd <= 0 && (mine ? s.onGround : row.flags & 8)) {
      st.skidCd = 0.3;
      audio.playSkid?.(slip / 8, dist, pos);
    }
    // Choque: una caída brusca de velocidad
    const drop = Math.abs(st.speed) - Math.abs(speed);
    if (drop > 5) audio.playVehicleCrash?.(drop, dist, pos);
    st.speed = speed;
  });
  audio.pruneVehicleEngines?.();
}

function updateGameAudio(dt) {
  const inGame = localPlayer.active && localPlayer.state !== PLAYER_STATE.LOBBY;
  updateVehicleAudio(dt, inGame);
  christmasMusic.update(inGame, world.mapData?.christmasTree);
  // Cañonazos: mientras el avión dispara, un impacto cada ~0,6 s en su punto de mira
  if (inGame && world.aircraftFiring && planeState?.active !== false) {
    cannonClock -= dt;
    if (cannonClock <= 0) {
      cannonClock = 0.45 + Math.random() * 0.35;
      const a = world.aircraftAim;
      const d = Math.hypot(a.x - camera.position.x, a.y - camera.position.y, a.z - camera.position.z);
      audio.playExplosion?.(d, a);
    }
  } else cannonClock = 0.2;

  ambienceAccum += dt;
  if (ambienceAccum < 0.1) return;
  ambienceAccum = 0;
  const s = ambienceState;
  s.inGame = inGame;
  s.inPlane = localPlayer.state === PLAYER_STATE.PLANE;
  s.swimming = Boolean(localPlayer.isSwimming);
  s.altitude = AIRBORNE_STATES.has(localPlayer.state) ? Math.max(0, localPlayer.y - 20) : 0;
  // Viento: fuerte en caída libre, suave con el paracaídas abierto
  s.wind =
    localPlayer.state === PLAYER_STATE.SKYDIVING
      ? Math.min(1, 0.55 + Math.abs(localPlayer.currentDescentSpeed || 0) / 60)
      : localPlayer.state === PLAYER_STATE.PARACHUTING
      ? 0.28
      : 0;
  s.fireProximity = inGame ? explosivesFx.fireProximity(localPlayer.x, localPlayer.z) : 0;
  const wp = getWaterProfileAt(localPlayer.x, localPlayer.z);
  s.riverProximity = wp.active ? Math.max(0, Math.min(1, 1 - wp.distFromEdge / 45)) : 0;
  s.planeDistance = Math.min(
    planeState && planeState.active !== false && world.planeSmoothPos ? camera.position.distanceTo(world.planeSmoothPos) : 1e9,
    airdropFx.nearestPlaneDistance(camera.position) // el C-130 de suministros también suena al pasar
  );
  audio.updateAmbience?.(s);
}

// Ping del HUD, al lado de los FPS y con sus mismos colores
const pingMeter = createPingMeter({
  send: (reply) => net.askAlive(reply),
  onUpdate(ms, level) {
    const el = ui.pingMs;
    if (!el) return;
    el.textContent = ms === null ? '--' : `${ms} ms`;
    el.className = `fps-${level}`;
  }
});
// Contador de FPS del HUD (se actualiza dos veces por segundo; el DOM no se toca por fotograma)
const fpsMeter = createFpsMeter({
  onUpdate(fps, level, worstMs) {
    if (getSettings().showFps && inGameView()) pingMeter.tick();
    const el = ui.fpsCount;
    if (!el) return;
    el.textContent = String(fps);
    el.className = `fps-${level}`;
    el.parentElement.title = `Fotogramas por segundo · peor fotograma: ${worstMs} ms`;
  }
});

// Medición (?perf) y gobernador de fotograma entre los límites del preset de calidad
const perfOverlay = createPerfOverlay({
  renderer,
  world,
  net,
  getState: () => ({
    quality: quality.id,
    cap: activeFpsCap(),
    level: boot.mobileTier ? `medido ${boot.mobileTier.ms} ms` : '',
    governor: governor ? `gpu ${governor.level.gpu}/${gpuLevelCount(governorLimits)} cpu ${governor.level.cpu}/${PERF_RELIEF_MAX} objetivo ${Math.round(governor.targetMs)} ms` : 'apagado',
    scene: upscaler && upscaler.target.width > 1 ? `${upscaler.target.width}×${upscaler.target.height}` : 'lienzo',
    state: localPlayer.state
  }),
  getSystems: () => [
    [upscaler, 'render', 'dibujo'],
    [scene, 'updateMatrixWorld', 'matrices*'], // (* dentro de dibujo)
    [localPlayer, 'renderViewmodel', 'arma'],
    [localPlayer, 'update', 'jugador'],
    [net, 'updateInterpolation', 'soldados'],
    [vehicleView, 'update', 'vehículos'],
    [world, 'update', 'mundo'],
    [world, 'updateRenderBudget', 'recortes'],
    [explosivesFx, 'update', 'explosivos'],
    [hud, 'update', 'hud'],
    [minimap, 'draw', 'mapa'],
    [teamHud, 'update', 'equipo'],
    [net, 'syncSnapshotPlayers', 'red'],
    [touchControls, 'update', 'táctil']
  ]
});
// Con el reescalado mueve la escala interna (no redimensiona el canvas); ?resfija o ?escala la fijan
const fixedResolution = new URLSearchParams(window.location.search).has('resfija') || scaleOverride !== null;
// Límites de la escala interna (o del pixelRatio sin reescalado) del preset acotado al presupuesto de píxeles de la
// ventana (fitToScreen). El máximo puede quedar por debajo del mínimo nominal en pantallas DPR 1
const limitsOf = (preset, q = fitToScreen(preset)) => {
  const max = upscaler ? q.renderScaleMax : Math.min(window.devicePixelRatio || 1, q.maxPixelRatio);
  const min = Math.min(upscaler ? q.renderScaleMin : q.minPixelRatio, max);
  return { min, max, detailLevels: DETAIL_LEVELS };
};
let governorLimits = limitsOf(quality);
/**
 * Gobernador de fotograma (core/frameGovernor.js): sustituye a la resolución y al detalle dinámicos (solo tenían
 * palancas de GPU) y al alivio del vigilante. Con la p75 del fotograma y su tiempo de CPU decide si falta CPU o GPU y
 * baja la palanca que sirve: GPU = escala interna y detalle (MSAA, pasto, sombras lejanas de soldados); CPU =
 * core/perfRelief.js. Nada de eso recompila shaders. ?resfija o «Ajuste automático del rendimiento» apagado lo quitan.
 * @param {(typeof QUALITY_PRESETS)[keyof typeof QUALITY_PRESETS]} preset
 */
const makeGovernor = (preset) => {
  governorLimits = limitsOf(preset);
  return fixedResolution || !getSettings().autoPerf
    ? null
    : createFrameGovernor({
      gpuMax: gpuLevelCount(governorLimits),
      cpuMax: PERF_RELIEF_MAX,
      capFps: activeFpsCap(),
      // Teléfono: el calor baja y sube el reloj de la GPU sin aviso; las pruebas de subir, más espaciadas, no oscilan
      // y se empieza donde quedó la última vez (o según la gama de su GPU)
      ...(preset.mobile ? { probeEveryMs: 15000, cooldownMs: 4000, startGpu: readStartGpuLevel(resolutionSteps()), urgentSteps: 3 } : {})
    });
};
/** Escalones de resolución que tiene el gobernador (los demás son de detalle). */
const resolutionSteps = () => gpuLevelCount(governorLimits) - (DETAIL_LEVELS.length - 1);
/** Tope de FPS en uso: el elegido en Ajustes o, en un teléfono sin elegirlo, el de su nivel (30; 60 en el alto). */
const activeFpsCap = () => {
  const st = getSettings();
  return quality.mobile && st.fpsCapAuto ? quality.fpsCap : st.fpsCap;
};
let governor = makeGovernor(quality);
let lastFrameAt = null;
let shadowEvery = Math.max(1, quality.shadowEvery || 1);
let shadowFrame = 0;
renderer.shadowMap.autoUpdate = shadowEvery <= 1;
// Tope de FPS elegido en Ajustes (0 = sin tope) y tiempo acumulado de los fotogramas de requestAnimationFrame saltados
let fpsCapMs = 0;
/** Teléfonos: avisa si no llega al 90 % de su tope; escritorio, a 28 FPS. */
const makePerfGuard = () => (urlParams.has('resfija') ? null : createPerfGuard(quality.mobile ? { minFps: 0.9 * (activeFpsCap() || 30), windowMs: 3000, graceMs: 6000 } : {}));
// Hora límite del tope (core/framePacer.js): la media sale en el tope con cualquier frecuencia de pantalla
const framePacer = createFramePacer({ even: () => Boolean(quality.mobile) && getSettings().screenSync });
const cappedClock = createCappedClock(framePacer, MAX_SIM_FRAME_DT);
// Vigilante de FPS: si en partida no llega ni con todas las palancas del gobernador bajadas, con calidad automática el
// próximo arranque usa un escalón menos (ahí sí, sin sombras si hace falta: al arrancar no congela)
let perfGuard = makePerfGuard();
// Pasto con los bordes suavizados (nivel alto): es parte de su shader, así que el MSAA que necesita no se quita en caliente
const grassCoverage = Boolean(quality.foliageCoverage);
const samplesWithCoverage = (n) => (grassCoverage ? Math.max(2, n) : n);
let perfDegraded = false;
let perfReliefLevel = 0;
/**
 * Escalón de alivio de rendimiento (core/perfRelief.js). Nunca toca renderer.shadowMap.enabled, sunLight.castShadow,
 * el número de luces ni los materiales: nada que cambie la clave de programa de three (recompilar congelaba 0.5-3 s).
 * @param {number} level
 */
function applyPerfRelief(level) {
  const s = reliefSettings(level, quality);
  perfReliefLevel = s.level;
  shadowEvery = s.shadowEvery;
  shadowFrame = 0;
  renderer.shadowMap.autoUpdate = shadowEvery <= 1;
  renderer.shadowMap.needsUpdate = true;
  world.applyPerfRelief(s);
}
/** Aplica los escalones del gobernador (sin él, la calidad completa): escala interna, detalle y alivio de CPU. */
function applyGovernorLevels() {
  const { scale, detail } = gpuLeversFor(governor ? governor.level.gpu : 0, governorLimits);
  if (!fixedResolution) {
    if (upscaler) upscaler.setScale(scale);
    else renderer.setPixelRatio(scale);
  }
  world.setDetailScale(detail);
  upscaler?.setSamples(samplesWithCoverage(msaaSamplesFor(detail, quality.msaaSamples ?? 0)));
  // Último escalón de GPU: sin postproceso (brillo, color y viñeta); la nitidez la sigue dando el reescalado
  const bypass = Boolean(postFx) && detail <= DETAIL_LEVELS[DETAIL_LEVELS.length - 1];
  if (bypass !== postFxBypassed) {
    postFxBypassed = bypass;
    upscaler?.setPostFx(bypass ? null : postFx);
  }
  const cpu = governor ? governor.level.cpu : 0;
  if (cpu !== perfReliefLevel) applyPerfRelief(cpu);
}
// Ajustes: tope de FPS y gobernador encendido o apagado (al momento)
onSettingsChange((st) => {
  const cap = activeFpsCap();
  fpsCapMs = cap > 0 ? 1000 / cap : 0;
  governor?.setCap(cap);
  if (Boolean(governor) !== (st.autoPerf && !fixedResolution)) {
    governor = makeGovernor(quality);
    applyGovernorLevels();
  }
});
if (quality.mobile) applyPerfRelief(0); // distancias del botín y del detalle de animación de su nivel
if (governor?.level.gpu) applyGovernorLevels(); // teléfono: empieza en su escalón, no al máximo
// Ventana redimensionada o pasada a otro monitor: límites nuevos con el presupuesto de píxeles (y escala dentro de ellos)
/** Lienzo y escala interna del preset para la ventana actual (core/quality.js: liveCanvasSettings). */
const canvasFor = (preset) => liveCanvasSettings(preset, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1, Boolean(upscaler));
onViewportResized = () => {
  const c = canvasFor(quality);
  // Con reescalado el lienzo sigue al preset y al monitor (DPR) aunque la escala interna esté fijada (?resfija, ?escala)
  if (upscaler) renderer.setPixelRatio(c.pixelRatio);
  if (fixedResolution) return;
  // Límites nuevos con los mismos escalones del gobernador (no se pierde lo que ya bajó o subió)
  governorLimits = limitsOf(quality);
  applyGovernorLevels();
};

/**
 * Cambia la calidad gráfica en caliente (Ajustes): sombras y su cadencia, resolución interna y sus límites, MSAA,
 * pasto cercano y luces. Lo que se decide al generar el mapa (densidad de vegetación, decoración pequeña) se aplica
 * en el próximo mapa. El antialias del canvas no se puede cambiar sin recrear el contexto (lo cubre el MSAA).
 * @param {(typeof QUALITY_PRESETS)[keyof typeof QUALITY_PRESETS]} preset
 */
function applyQualityLive(preset) {
  quality = preset;
  applyPostFx();
  renderer.shadowMap.enabled = (preset.shadowMapSize ?? 2048) > 0;
  shadowEvery = Math.max(1, preset.shadowEvery || 1);
  shadowFrame = 0;
  renderer.shadowMap.autoUpdate = shadowEvery <= 1;
  renderer.shadowMap.needsUpdate = true;
  world.applyQualityPreset(preset);
  applyAnisotropyCap(renderer, preset);
  localPlayer.fpRig.setLowDetail(Boolean(preset.lowDetail));
  // Solo se quitan luces (añadir obligaría a crear luces nuevas; al recargar se recupera el número completo)
  world.applyPointLightBudget(preset.pointLights ?? 6);
  const c = canvasFor(preset);
  if (upscaler) {
    upscaler.setSamples(samplesWithCoverage(preset.msaaSamples ?? 0));
    // El lienzo (arma en primera persona y salida del reescalado) con el pixelRatio del preset nuevo: si no, una partida
    // que arrancó en mínima (0.85) se quedaba con el arma borrosa al subir de calidad en Ajustes
    renderer.setPixelRatio(c.pixelRatio);
    if (!fixedResolution) upscaler.setScale(c.renderScale);
  } else if (!fixedResolution) {
    renderer.setPixelRatio(c.pixelRatio);
  }
  governor = makeGovernor(preset);
  perfReliefLevel = -1; // las distancias del preset nuevo se aplican aunque el escalón de CPU sea el mismo
  perfGuard = makePerfGuard();
  fpsCapMs = activeFpsCap() > 0 ? 1000 / activeFpsCap() : 0;
  perfDegraded = false;
  applyGovernorLevels();
  lastFrameAt = null; // el fotograma del cambio (recompilación de shaders) no cuenta
}

/** Punto desde el que se ve la atmósfera (tormenta, humo del helicóptero); reutilizado entre fotogramas. */
const _atmosphereViewer = { active: false, state: PLAYER_STATE.GROUND, x: 0, z: 0 };
/**
 * Vivo, el propio jugador. Muerto y espectando, el jugador que se sigue (o la cámara libre): antes la tormenta se
 * miraba desde el cuerpo muerto, así que se veía todo como fuera de la zona aunque el espectado estuviera dentro.
 */
function atmosphereViewer() {
  if (localPlayer.alive || !localPlayer.active) return localPlayer;
  const pos = localPlayer.spectatedTarget?.()?.position || camera.position;
  _atmosphereViewer.active = true;
  _atmosphereViewer.x = pos.x;
  _atmosphereViewer.z = pos.z;
  return _atmosphereViewer;
}

/** @param {boolean} [draw] false: solo la lógica (la sala tapa el mundo entero), salvo que quede algo por subir a la GPU */
function renderFrame(dt, elapsed, simDt = dt, draw = true) {
  fpsMeter.tick(performance.now());

  world.update(dt, elapsed, planeState, stormState, localPlayer, atmosphereViewer());
  localPlayer.update(dt, currentMap, planeState, world, net.getRemoteEntityList(), simDt);
  localPlayer.updateGrenadeCook();
  droneControl.update(dt);
  touchControls?.update();
  camera.getWorldDirection(audioLookDir);
  audio.updateListener(
    camera.position.x,
    camera.position.y,
    camera.position.z,
    Math.atan2(audioLookDir.x, audioLookDir.z)
  );
  damageIndicator.update(localPlayer.x, localPlayer.z, audioLookDir.x, audioLookDir.z, performance.now());
  net.sendPlayerState(localPlayer);
  // Los vehículos antes que los jugadores remotos: los conductores agarran el volante o el manubrio de este fotograma
  vehicleView.update(dt, net.serverClock.renderTime(performance.now()));
  net.updateInterpolation(dt, world, planeState, currentMap, camera);
  recordReplayFrame();
  // Repetición al morir: tapa la cámara del espectador; los jugadores de verdad no se ven (están donde están ahora;
  // los de la repetición son sus dobles)
  if (killcam.active) {
    if (localPlayer.avatar?.root) localPlayer.avatar.root.visible = false;
    for (const { avatar } of net.remotePlayers.values()) if (avatar?.root) avatar.root.visible = false;
    killcam.update(dt);
  }
  // Reanimando (tercera persona): las manos al pecho del compañero caído y el cuerpo hacia él (reviveTarget.js)
  syncReviveTarget(
    localPlayer.avatar,
    localPlayer.isReviving && localPlayer.alive && localPlayer.state === PLAYER_STATE.GROUND,
    localPlayer.isReviving ? net.reviveTargetEntry(localPlayer.reviveTargetId) : null
  );
  explosivesFx.update(dt, net.serverClock.renderTime(performance.now()));
  airdropFx.update(performance.now());
  gunFx.update(dt);
  refreshOwnTracers();
  hud.update(dt);
  pingMarkers.update();
  teamHud.update();
  vehicleSight.update(localPlayer, camera, window.innerWidth, window.innerHeight);
  updateGameAudio(dt);

  fpPrewarm.accum += dt;
  if (fpPrewarm.accum >= 0.25 && localPlayer.active && localPlayer.alive && localPlayer.state === PLAYER_STATE.GROUND) {
    fpPrewarm.accum = 0;
    fpPrewarm.x = localPlayer.x;
    fpPrewarm.z = localPlayer.z;
    fpPrewarm.a = fpPrewarm.b = null;
    fpPrewarm.ad = fpPrewarm.bd = Infinity;
    world.lootItemsData.forEach(fpPrewarmVisit);
    if (fpPrewarm.a) localPlayer.fpRig.prewarmPack(fpPrewarm.a);
    if (fpPrewarm.b && fpPrewarm.b !== fpPrewarm.a) localPlayer.fpRig.prewarmPack(fpPrewarm.b);
  }

  minimapAccum += dt;
  if (minimapAccum >= 0.05 && localPlayer.active) {
    minimapAccum = 0;
    minimap.draw(elapsed);
  }

  world.updateRenderBudget(localPlayer, camera, dt);
  // Mapa de sombras a ritmo del preset (ver QUALITY_PRESETS.shadowEvery)
  if (renderer.shadowMap.enabled && shadowEvery > 1) {
    shadowFrame = (shadowFrame + 1) % shadowEvery;
    renderer.shadowMap.needsUpdate = shadowFrame === 0;
  }
  if (!gpuReady) return; // shaders aún compilando en paralelo: no dibujar todavía
  if (!draw && !gpuWarmUp.isPending()) return;
  const firstFrame = !boot.marks.primerFotograma;
  if (firstFrame) bootMark('primerFotograma');
  const warming = gpuWarmUp.isPending();
  if (warming) gpuWarmUp.beginWarmBatch();
  const renderStart = warming ? performance.now() : 0;
  perfOverlay?.beginGpu();
  world.viewHeightPx = upscaler && upscaler.target.height > 1 ? upscaler.target.height : renderer.domElement.height; // detalle de los soldados (avatarLod.js)
  // Vehículos aparcados, en una malla por material
  vehicleProxies.update(vehicleView, camera, world.viewHeightPx, performance.now());
  if (upscaler) upscaler.render(scene, camera, () => perfOverlay?.afterMainRender());
  else {
    renderer.render(scene, camera);
    perfOverlay?.afterMainRender();
  }
  if (warming) gpuWarmUp.adaptWarmRate(performance.now() - renderStart);
  gpuWarmUp.endWarmBatch();
  if (killcam.active) killcamViewmodel.render(renderer);
  else if (!droneControl.viewOnDrone()) localPlayer.renderViewmodel(renderer);
  perfOverlay?.endGpu();
  if (firstFrame) {
    // Diagnóstico de arranque: qué programas se compilaron recién en el primer dibujo
    boot.marks.primerFotogramaFin = Math.round(performance.now());
    const before = boot.programsAtShaders?.length ?? 0;
    boot.programsFirstFrame = (renderer.info.programs || []).slice(before).map((p) => `${p.name || '?'} | ${String(p.cacheKey).slice(0, 160)}`);
  }
}

// Con un menú encima (sala, fin de partida) el mundo de fondo apenas se ve (desenfocado) y la cámara gira despacio:
// se dibuja a 8 fps. El lobby principal es opaco (fondo y personaje propios): ahí basta con 2 fps para que la
// lógica de fondo siga viva, y el mundo ni se dibuja (solo mientras el mapa siguiente se sube a la GPU). Así el desenfoque de CSS también se recalcula menos y la GPU queda libre para la interfaz.
const MENU_FRAME_SEC = 1 / 8;
const LOBBY_FRAME_SEC = 1 / 2;
let menuAccum = 0;
let menuDt = 0;
let menuSimDt = 0; // tiempo real para la simulación local (sin el tope de dt: loop.js)
const isMenuOpen = () => !ui.lobbyScreen.classList.contains('hidden') || !ui.gameoverScreen.classList.contains('hidden');

// La pantalla de carga se quita cuando el mapa ya está en la GPU (o tras un tope, para no dejar a nadie esperando)
const LOADING_MAX_MS = 30000;
let loadingActive = Boolean(window.__loading);
let warmQueueStart = 0;
gpuWarmUp.setFast(loadingActive);
/**
 * Teléfono en automático: con la pantalla de carga aún puesta se dibuja varias veces una vista de la plaza y se elige el nivel
 * por lo que tarda de verdad (CPU y GPU; el nombre de la GPU solo da una primera idea). readPixels espera a que acabe la GPU.
 */
function measureMobileTier() {
  if (!quality.mobile || readQualityChoice() !== 'auto' || fixedResolution || !upscaler || !currentMap) return;
  const T = currentMap.christmasTree ?? { x: 0, z: 0 };
  const cam = /** @type {THREE.PerspectiveCamera} */ (camera.clone());
  const at = { x: T.x + 70, y: 0, z: T.z + 35 };
  at.y = currentMap.getTerrainHeightAt(at.x, at.z) + 1.7;
  cam.position.set(at.x, at.y, at.z);
  cam.lookAt(T.x, at.y + 4, T.z);
  cam.updateMatrixWorld(true);
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  let best = Infinity;
  try {
    world.updateFoliageStreaming?.(at, 0, true);
    world.updateRenderBudget(at, cam, 0);
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      upscaler.render(scene, cam);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (i > 1) best = Math.min(best, performance.now() - t); // los primeros suben texturas y enlazan programas
    }
  } catch (err) {
    console.warn('[calidad] sin medir:', err?.message || err);
    return;
  }
  const next = withinMobileCeiling(mobileTierForCost(best, quality.id));
  boot.mobileTier = { ms: Math.round(best * 10) / 10, de: quality.id, a: next };
  rememberMobileTier(next);
  if (next !== quality.id) applyQualityLive(QUALITY_PRESETS[next]);
}
function updateLoadingScreen() {
  if (!gpuReady) return;
  const left = gpuWarmUp.remaining();
  warmQueueStart = Math.max(warmQueueStart, left);
  if (warmQueueStart > 0) loadingUi.set(88 + 11 * (1 - left / warmQueueStart));
  if (left === 0 || performance.now() > LOADING_MAX_MS) {
    loadingActive = false;
    measureMobileTier();
    gpuWarmUp.setFast(false);
    bootMark('cargaLista');
    loadingUi.done();
  }
}

net.onRemoteRemoved = (id) => replayRecorder.forget(id);
if (window.__cocoro) Object.assign(window.__cocoro, { net, killcam, replayRecorder });
const frameLoop = createFrameLoop((dt, elapsed, simDt) => {
  const now = performance.now();
  if (loadingActive) {
    // Mientras se ve la pantalla de carga se dibuja a ritmo completo: así el mapa sube antes a la GPU
    renderFrame(Math.min(dt, 0.1), elapsed);
    updateLoadingScreen();
    lastFrameAt = null;
    return;
  }
  if (isMenuOpen()) {
    menuAccum += dt;
    menuDt += dt;
    menuSimDt += simDt;
    const lobbyOpaque = !ui.lobbyScreen.classList.contains('hidden');
    if (menuAccum < (lobbyOpaque ? LOBBY_FRAME_SEC : MENU_FRAME_SEC)) return;
    menuAccum = 0;
    renderFrame(Math.min(menuDt, 0.1), elapsed, menuSimDt, !lobbyOpaque);
    menuDt = 0;
    menuSimDt = 0;
    lastFrameAt = null; // estos fotogramas lentos no cuentan para la resolución dinámica
    return;
  }
  // Tope de FPS (Ajustes): ritmo estable saltando fotogramas de requestAnimationFrame. El tiempo de los saltados se
  // suma al siguiente, el de dibujo y el de la simulación (core/loop.js: simDt), así la simulación no se frena
  const step = cappedClock.step(now, dt, simDt, fpsCapMs, lastFrameAt === null);
  if (!step) return;
  const frameDt = step.dt;
  const frameSimDt = step.simDt;
  const cpuStart = performance.now();
  renderFrame(frameDt, elapsed, frameSimDt);
  const cpuMs = performance.now() - cpuStart;
  perfOverlay?.tick(now, cpuMs);
  // Gobernador con el tiempo REAL del fotograma (el dt del bucle está acotado) y el de CPU de renderFrame
  if (governor && lastFrameAt !== null && localPlayer.active && governor.sample(now - lastFrameAt, cpuMs, now)) {
    applyGovernorLevels();
  }
  if (governor && perfGuard && !perfDegraded && lastFrameAt !== null && localPlayer.active && localPlayer.alive) {
    if (perfGuard.sample(now - lastFrameAt, now, governor.saturated)) {
      // Teléfono: baja de nivel ya, en la partida (nada de lo que cambia recompila shaders), y lo recuerda
      const lower = quality.mobile ? MOBILE_ORDER[MOBILE_ORDER.indexOf(quality.id) - 1] : null;
      if (lower) {
        if (readQualityChoice() === 'auto') rememberMobileTier(lower, { failedAbove: true });
        applyQualityLive(QUALITY_PRESETS[lower]);
        hud.showToast('Detalle reducido para que vaya fluido', 'settings');
        lastFrameAt = null;
        return;
      }
      perfDegraded = true;
      // Ya está todo aliviado sin recompilar (el gobernador): solo se recuerda un escalón menos para el próximo arranque
      const next = rememberAutoDowngrade(quality.id);
      hud.showToast(next
        ? `FPS bajos aun con el detalle reducido. La próxima vez arranca en calidad «${next}».`
        : 'FPS bajos aun con el detalle reducido (puedes bajar la calidad en Ajustes).', 'settings');
    }
  }
  lastFrameAt = now;
});

if (window.__cocoro) {
  // Permite avanzar fotogramas a mano desde la consola aunque la pestaña esté en segundo plano
  window.__cocoro.renderFrame = frameLoop.step;
  window.__cocoro.audio = audio;
  window.__cocoro.christmasMusic = christmasMusic;
  window.__cocoro.upscaler = upscaler;
  window.__cocoro.net = net;
  window.__cocoro.lobbyShowcase = lobbyShowcase;
  window.__cocoro.decals = decals;
  window.__cocoro.gunFx = gunFx;
  window.__cocoro.vehicleView = vehicleView;
  window.__cocoro.vehicleProxies = vehicleProxies;
  window.__cocoro.explosivesFx = explosivesFx;
  // Gobernador de fotograma (depuración y tools/perf): escalones de GPU y CPU y objetivo
  Object.defineProperty(window.__cocoro, 'governor', { get: () => governor, configurable: true });
  Object.defineProperty(window.__cocoro, 'quality', { get: () => quality, configurable: true });
  window.__cocoro.textureRelease = cocoraTextureReleaseStats;
}

// Página oculta o cerrada (net/pageLifecycle.js): el teléfono congela la pestaña al cambiar de aplicación o apagar la
// pantalla. La conexión sigue (no se pierde el sitio); al volver se reconecta ya si se cayó y se mide de nuevo el reloj
// del servidor; al cerrar o recargar, el servidor saca al jugador al momento (antes, 16 s de cuerpo fantasma)
installPageLifecycle({
  doc: document,
  win: window,
  socket: net.socket,
  canReconnect: () => !net.kicked,
  onHidden() {
    // En el teléfono el audio seguía sonando (y gastando batería) con el juego detrás; vuelve solo al volver (audio.js)
    if (quality.mobile) audio.ctx?.suspend?.()?.catch?.(() => {});
  },
  onVisible(hiddenMs) {
    lastFrameAt = null; // el tiempo oculto no es un fotograma lento (gobernador y vigilante)
    if (hiddenMs > 1000) net.serverClock.resync();
    // Tras un rato con la pantalla apagada la conexión puede estar muerta sin que se note
    if (hiddenMs > 3000) net.checkAlive();
  }
});
// Cambio de red del teléfono (otro Wi-Fi, datos): la conexión anterior suele quedar muerta sin cerrarse
window.addEventListener('online', () => net.checkAlive());

frameLoop.start();
