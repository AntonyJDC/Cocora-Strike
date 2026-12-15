// client/js/player/weapons.js
// Armas del jugador local: materiales procedurales del arsenal, mallas 3D de armas, cambio/recarga, cadencia de
// disparo tras actualizar la cámara (raycast desde el centro de la vista) y mira telescópica.
// Los métodos se mezclan en LocalPlayerController.prototype.

import * as THREE from 'three';
import { createArmasV1WeaponMesh } from '/Modelos%203D/armasV1.js';
import { DEFAULT_WEAPON_SKINS, WEAPON_VARIANTS, getWeaponVariant } from '/shared/weaponVariants.js';
import { createWeaponVariantMesh } from './weaponVariants.js';
import {
  WEAPONS,
  WEAPON_SLOTS,
  WEAPON_FEEL_CONFIG,
  PLAYER_EYE_HEIGHT,
  PLAYER_CROUCH_EYE_HEIGHT,
  PLAYER_PRONE_EYE_HEIGHT,
  PLAYER_SLIDE_EYE_HEIGHT,
  stepFireAccumulator,
  raycastVoxels,
  hasLineOfSight,
  PLAYER_STATE,
  MOVE_MODE,
  DEPLOY_CONFIG,
  CAMERA_FEEL_CONFIG,
  EXPLOSIVES
} from '/shared/mapData.js';
import { getSettings } from '../core/settings.js';
import { DeployAimPreview } from './deployAim.js';
import { ONE_HAND_WEAPON_IDS, TWO_HAND_WEAPON_IDS } from '/shared/weaponGroups.js';
import { createJavelinLock, findLockCandidate, stepJavelinLock } from '/shared/javelinLock.js';
import {
  SIGHTS,
  SNIPER_ZOOMS,
  HUNTER_SCOPE_ZOOMS,
  ATTACHABLE_SIGHT_IDS,
  compatibleSights,
  bestSight,
  nextSight,
  adsFovForSight
} from '/shared/sights.js';
import { canSuppress, isShotSuppressed } from '/shared/suppressor.js';
import { applyRecoilShot } from '/shared/recoil.js';
import { shotSpread } from '/shared/spread.js';
import { planReload } from '/shared/reloadPlan.js';
import { claimShotVisual, muzzleSmokeOrigin } from './muzzleProject.js';

const SCOPE_NONE = 'none';
/** Arma con óptica propia en el modelo y aumento de esa óptica (ver shared/sights.js). */
const ROCKET_SCOPE_WEAPON = 'rocket_launcher';
const ROCKET_SCOPE_SIGHT = 'x2_5';
/** M2 emplazada por el alza: parte del retroceso de la vista que queda (el trípode se lleva el resto). */
const MOUNT_RECOIL = 0.35;

const _fireCamDir = new THREE.Vector3();
const _fireAimDir = new THREE.Vector3();
const _fireCamOrigin = new THREE.Vector3();
const _fireShotOrigin = new THREE.Vector3();
const _fireEye = new THREE.Vector3();
const _fireTmp = new THREE.Vector3();
const _fireAimPoint = new THREE.Vector3();
const _spreadIn = { ads: false, scoped: false, speed: 0, airborne: false, sliding: false, crouching: false, prone: false };
const _fxMuzzle = new THREE.Vector3();
const _fxRight = new THREE.Vector3();
const _fxQuat = new THREE.Quaternion();
const _fxSmoke = new THREE.Vector3();
const _fxEye = new THREE.Vector3();
const _fxUp = new THREE.Vector3();
/**
 * Efectos de un disparo propio (onShotFx): un solo objeto reutilizado. smoke / smokeScale: dónde nace el humo y su tamaño
 * en primera persona (muzzleProject.muzzleSmokeOrigin: al apuntar, centrado bajo la cruz); null = en la boca, entero.
 */
const _fxShot = {
  weapon: '',
  muzzle: _fxMuzzle,
  forward: _fireCamDir,
  casingDelay: /** @type {number | null} */ (null),
  view: /** @type {THREE.Camera | null} */ (null),
  smoke: /** @type {THREE.Vector3 | null} */ (null),
  smokeScale: 1
};
/**
 * Disparos propios en primera persona a la espera del eco del servidor: boca, cámara y apuntado del instante del
 * disparo (t < 0 = libre). main.js los usa para el inicio de la trazadora (muzzleProject.tracerVisualStart).
 * eye: posición de la cámara (con el balanceo y el resorte de agacharse; el origen que se manda no los lleva).
 */
const _shotVisuals = Array.from({ length: 8 }, () => ({
  t: -1,
  weapon: '',
  ox: 0,
  oy: 0,
  oz: 0,
  eye: new THREE.Vector3(),
  muzzle: new THREE.Vector3(),
  forward: new THREE.Vector3(),
  up: new THREE.Vector3(),
  ads: 0
}));
let _shotVisualCursor = 0;

const _shotPayloadPool = Array.from({ length: 8 }, () => ({
  origin: { x: 0, y: 0, z: 0 },
  dir: { x: 0, y: 0, z: 0 },
  weapon: 'fists',
  cookMs: 0,
  sup: false,
  target: undefined,
  lockId: undefined
}));

/**
 * Siguiente mensaje de disparo del anillo (sin asignar por disparo), con el origen y la dirección del disparo en curso
 * (_fireShotOrigin, _fireAimDir) y todo lo demás en blanco: un hueco reusado no arrastra el silenciador, la
 * espoleta ni el blanco fijado de un disparo anterior.
 * @param {string} weapon
 */
function takeShotPayload(weapon) {
  const slot = _shotPayloadPool[_shotPayloadCursor];
  _shotPayloadCursor = (_shotPayloadCursor + 1) & 7;
  slot.origin.x = _fireShotOrigin.x;
  slot.origin.y = _fireShotOrigin.y;
  slot.origin.z = _fireShotOrigin.z;
  slot.dir.x = _fireAimDir.x;
  slot.dir.y = _fireAimDir.y;
  slot.dir.z = _fireAimDir.z;
  slot.weapon = weapon;
  slot.cookMs = 0;
  slot.sup = false;
  slot.target = undefined;
  slot.lockId = undefined;
  return slot;
}
const _deployMuzzle = new THREE.Vector3();
const _lockEye = new THREE.Vector3();
const _lockCam = new THREE.Vector3();
const _lockDir = new THREE.Vector3();
const _deployCamDir = new THREE.Vector3();
/** Aviso "mantén el clic derecho" como mucho cada tantos ms. */
const DEPLOY_HINT_MS = 2500;

let _shotPayloadCursor = 0;

// ==================== MATERIALES PBR / LOW-POLY ESTILIZADOS PARA EL ARSENAL ====================
let WEAPON_MATERIALS = null;

function createProceduralHDTexture(size, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  drawFn(ctx, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  return tex;
}

function getWeaponMaterials() {
  if (WEAPON_MATERIALS) return WEAPON_MATERIALS;

  let seed = 94821;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const gunmetalTex = createProceduralHDTexture(256, (ctx, S) => {
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, '#3a4659');
    grad.addColorStop(0.5, '#263142');
    grad.addColorStop(1, '#1a2230');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
      ctx.fillRect(0, y, S, 1);
    }
  });

  const walnutTex = createProceduralHDTexture(256, (ctx, S) => {
    ctx.fillStyle = '#734222';
    ctx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y++) {
      const wave = Math.sin(y * 0.09) * 10;
      for (let x = 0; x < S; x += 2) {
        const grain = Math.sin((x + wave) * 0.16 + rand() * 0.25);
        ctx.fillStyle = grain > 0 ? 'rgba(42, 20, 8, 0.16)' : 'rgba(190, 124, 72, 0.13)';
        ctx.fillRect(x, y, 2, 2);
      }
    }
  });

  WEAPON_MATERIALS = {
    gunmetal: new THREE.MeshStandardMaterial({ map: gunmetalTex, roughness: 0.35, metalness: 0.74 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.42, metalness: 0.80 }),
    steel: new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.25, metalness: 0.86 }),
    polymer: new THREE.MeshStandardMaterial({ color: '#1e2532', roughness: 0.75, metalness: 0.16 }),
    olivePolymer: new THREE.MeshStandardMaterial({ color: '#365314', roughness: 0.65, metalness: 0.2 }),
    walnut: new THREE.MeshStandardMaterial({ map: walnutTex, roughness: 0.48, metalness: 0.08 }),
    brass: new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.28, metalness: 0.85 }),
    shellRed: new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.45, metalness: 0.2 }),
    cyanAccent: new THREE.MeshStandardMaterial({ color: '#38bdf8', emissive: '#0284c7', emissiveIntensity: 0.35, roughness: 0.3 }),
    purpleAccent: new THREE.MeshStandardMaterial({ color: '#a855f7', emissive: '#7e22ce', emissiveIntensity: 0.28, roughness: 0.35 }),
    amberAccent: new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.38, metalness: 0.45 }),
    tritium: new THREE.MeshBasicMaterial({ color: '#4ade80' }),
    holoReticle: new THREE.MeshBasicMaterial({ color: '#fb7185' }),
    opticGlass: new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.26, depthWrite: false }),
    muzzleFlash: new THREE.MeshBasicMaterial({ color: '#fef08a', transparent: true, opacity: 0.94, depthWrite: false })
  };
  return WEAPON_MATERIALS;
}

// Modelos 3D completos de "Armas v1" en escala métrica real (con geometrías y materiales PBR compartidos en caché)
/**
 * Arma con la apariencia por defecto de su ranura (ver shared/weaponVariants.js). Se mantiene por compatibilidad;
 * para la elección de cada jugador usar createWeaponVariantMesh(slot, variantId).
 */
export function createEraWeaponMesh(weaponId) {
  return createWeaponVariantMesh(weaponId, DEFAULT_WEAPON_SKINS[weaponId]);
}

export function createDetailedWeaponMesh(weaponId, scale = 1.0) {
  if (weaponId === 'fists') {
    const M = getWeaponMaterials();
    const root = new THREE.Group();
    root.scale.setScalar(scale);

    const muzzleTip = new THREE.Object3D();
    root.add(muzzleTip);
    root.userData.muzzleTip = muzzleTip;

    // Machete Cafetero Estilizado (~0.52m)
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.14, 8), M.walnut);
    grip.rotation.x = Math.PI / 2;
    grip.position.set(0, -0.01, 0.02);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.09, 0.016), M.brass);
    guard.position.set(0, 0, 0.095);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.38), M.steel);
    blade.position.set(0, 0.004, 0.29);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.09, 4), M.steel);
    tip.rotation.x = Math.PI / 2;
    tip.rotation.z = Math.PI / 4;
    tip.position.set(0, 0.006, 0.50);
    root.add(grip, guard, blade, tip);
    muzzleTip.position.set(0, 0, 0.54);
    return root;
  }

  return createArmasV1WeaponMesh(weaponId, scale);
}

export const weaponMethods = {
  setEquippedWeaponVisual(weaponId, instant = false) {
    this.avatar?.setWeapon(weaponId);
    this.fpRig.setWeapon(weaponId, instant);
  },

  cycleWeapon(delta) {
    const order = ['fists', ...WEAPON_SLOTS].filter((w) => this.weapons[w]?.unlocked);
    if (order.length <= 1) return;
    const idx = Math.max(0, order.indexOf(this.equipped));
    const next = order[(idx + delta + order.length) % order.length];
    this.trySwitchWeapon(next);
  },

  /**
   * Teclas 2 (una mano) y 3 (dos manos / pesada): saca el arma de ese grupo. Normalmente se lleva una sola; con todo
   * el arsenal (práctica, «Arsenal completo») pulsar otra vez pasa a la siguiente del grupo.
   * @param {'oneHand' | 'twoHand'} group
   */
  cycleWeaponGroup(group) {
    const ids = group === 'oneHand' ? ONE_HAND_WEAPON_IDS : TWO_HAND_WEAPON_IDS;
    const owned = ids.filter((w) => this.weapons[w]?.unlocked);
    if (owned.length === 0) return;
    const idx = owned.indexOf(this.equipped);
    const next = owned[(idx + 1) % owned.length];
    this.trySwitchWeapon(next);
    if (owned.length > 1) {
      const key = group === 'oneHand' ? 2 : 3;
      this.onDeployHint?.(`${WEAPONS[next]?.name || next} (${owned.indexOf(next) + 1}/${owned.length}) · pulsa ${key} otra vez para la siguiente`, 'refresh-cw');
    }
  },

  /** Tecla 4: saca el explosivo en mano o, si ya está en mano, pasa al siguiente tipo que se tenga. */
  selectOrCycleThrowable() {
    if (this.throwPending && !this.throwPending.sent) return; // el que se está lanzando es el que sale (grenadeThrow.js)
    // El C4 sigue en la lista con cargas puestas aunque no quede ninguno en la mochila (su detonador)
    const owned = WEAPON_VARIANTS.throwable
      .map((v) => v.id)
      .filter((t) => (this.throwables?.[t] || 0) > 0 || (EXPLOSIVES[t]?.remote && (this.plantedCharges || 0) > 0));
    if (owned.length === 0) return;
    const current = this.weaponSkins?.throwable;
    if (this.equipped === 'throwable' || !owned.includes(current)) {
      const next = this.equipped === 'throwable' ? owned[(owned.indexOf(current) + 1) % owned.length] : owned[0];
      if (next !== current) {
        this.setWeaponSkins({ ...this.weaponSkins, throwable: next });
        this.onSelectThrowableRequest?.(next);
        this.audio?.playSelect?.();
      }
    }
    this.trySwitchWeapon('throwable');
  },

  trySwitchWeapon(weaponId) {
    if (this.downed) return;
    if (!this.weapons[weaponId]?.unlocked || this.equipped === weaponId) return;
    this.flushPendingThrow?.(); // un lanzamiento a medio gesto sale antes que el cambio (grenadeThrow.js)
    this.equipped = weaponId;
    this.audio?.playSelect?.();
    this.reloading = false;
    this.audio?.cancelReload?.(); // la recarga que sonaba se corta con el cambio
    this.fireCadenceState.burstActive = false;
    this.fireCadenceState.cooldownSec = Math.max(this.fireCadenceState.cooldownSec, 0.08);
    this.setEquippedWeaponVisual(weaponId, false);
    this.onSwitchWeaponRequest?.(weaponId);
  },

  tryReload() {
    if (this.downed) return;
    const wSpec = WEAPONS[this.equipped];
    const wState = this.weapons[this.equipped];
    if (!wSpec || wSpec.magSize === 0 || this.reloading) return;
    // Lanzacohetes y morteros recargan de su propia munición
    const reserve = wSpec.ownReserve ? wState.reserve || 0 : this.reserveAmmo;
    if (wState.mag >= wSpec.magSize || reserve <= 0) return;

    // Mismo plan que el servidor (táctica o en vacío, revólver, cartucho a cartucho): duración y coreografía
    const plan = planReload(this.equipped, wState.mag, Math.min(wSpec.magSize - wState.mag, reserve));
    this.interruptEmote?.(); // recargar corta el baile (player/emotes.js; el servidor también)
    this.reloading = true;
    this.fireCadenceState.burstActive = false;
    this.reloadStart = performance.now();
    this.reloadDuration = plan.durationMs;
    this.reloadPlan = plan;
    this.reloadWeapon = this.equipped;
    // Revólver: los casquillos gastados caen juntos al abrir el tambor y expulsarlos
    this.casingDropPending = plan.kind === 'revolver' ? wSpec.magSize - wState.mag : 0;
    this.audio.playReload(this.equipped, plan);
    this.onReloadRequest?.();
  },

  /** Casquillos del revólver al suelo cuando la mano los expulsa (boca arriba, ~1/3 de la recarga). */
  dropRevolverCasings() {
    if (!this.reloading || this.reloadWeapon !== 'revolver') {
      this.casingDropPending = 0;
      return;
    }
    // Con el pack del revólver, cuando su extractor los empuja (packCasing.js); si no, a ~1/3 de la recarga
    const packAt = this.viewMode === 'first' ? this.fpRig.casingDropProgress?.('revolver') : null;
    if (this.reloadProgressNow() < (packAt ?? 0.36)) return;
    const count = this.casingDropPending;
    this.casingDropPending = 0;
    if (!this.onCasingDrop || count <= 0) return;
    if (this.viewMode === 'first') {
      this.camera.getWorldDirection(_fireCamDir);
      _fxRight.crossVectors(_fireCamDir, this.camera.up).normalize();
      this.camera.getWorldPosition(_fxMuzzle);
      _fxMuzzle.addScaledVector(_fireCamDir, 0.4).addScaledVector(_fxRight, 0.08);
      _fxMuzzle.y -= 0.22;
    } else {
      _fxMuzzle.set(this.x, this.y + 1.15, this.z);
    }
    this.onCasingDrop({ weapon: 'revolver', pos: _fxMuzzle, count });
  },

  /** Progreso 0..1 de la recarga en curso (-1 si no se recarga). */
  reloadProgressNow() {
    return this.reloading ? Math.min(1, (performance.now() - this.reloadStart) / Math.max(1, this.reloadDuration)) : -1;
  },

  processWeaponFireAfterCamera(dt, mapData = this.currentMap) {
    // Óptica activa del arma en mano: tras la máscara el viewmodel se oculta; si no, monta el modelo de la mira
    const scope = this.getScopeInfo();
    this.fpRig.scopeOverlay = scope.mode === 'scope';
    this.fpRig.setSight?.(this.equipped, this.getActiveSightId());
    this.fpRig.piggyOn = this.usingPiggyback();
    this.fpRig.setSuppressor?.(this.equipped, this.isSuppressorActive());
    this.fpRig.cooking = this.grenadeCookStart != null;
    this.syncThrowRig?.(); // reloj del gesto de lanzar (grenadeThrow.js), antes del update del viewmodel
    const wSpec = WEAPONS[this.equipped];
    const wState = this.weapons[this.equipped];
    if (this.casingDropPending > 0) this.dropRevolverCasings();
    // En el puesto de un arma del vehículo (torreta, cañón, armas del helicóptero): el gatillo es para ella
    if (this.vehicleMount?.()) {
      const pressedMount = this.pendingShotPress;
      this.pendingShotPress = false;
      this.processVehicleWeaponFire(dt, pressedMount);
      return;
    }
    // Escopeta cargando cartucho a cartucho: el gatillo la interrumpe en cuanto hay alguno dentro (el servidor hace
    // lo mismo al recibir el disparo)
    if (
      this.reloading &&
      this.reloadPlan?.kind === 'shells' &&
      this.reloadWeapon === this.equipped &&
      this.pendingShotPress &&
      (wState?.mag || 0) > 0
    ) {
      this.reloading = false;
      this.audio?.cancelReload?.();
    }
    const canShootNow =
      this.alive &&
      (this.state === PLAYER_STATE.GROUND || this.canFireFromSeat?.()) &&
      !this.reloading &&
      !this.isSwimming &&
      Boolean(mapData) &&
      Boolean(wSpec && wState?.unlocked);

    const pressed = this.pendingShotPress;
    this.pendingShotPress = false;

    // Otra arma que no fija: fuera el fijado del Javelin y su retícula (antes quedaba en pantalla con el mortero, que sale
    // por su rama antes de llegar aquí abajo)
    if (!wSpec?.lockOn && this.javelinLock) {
      this.javelinLock = null;
      this.onJavelinLock?.(null);
    }

    // Mortero y tatuco: se emplazan (clic derecho), se apunta a un punto del terreno y se carga por la boca
    if (wSpec?.deploy === 'mortar') {
      this.updateDeployAim(mapData, wSpec, wState, canShootNow);
      if (canShootNow) this.processDeployedFire(wSpec, wState, pressed);
      else this.deployDrop = null;
      return;
    }
    this.deployAim?.hide();
    this.deployDrop = null;

    // Javelin: hay que fijar el blanco con la mira antes de disparar
    if (wSpec?.lockOn) {
      if (!this.updateJavelinLock(dt, mapData, wSpec, canShootNow)) {
        if (pressed && canShootNow) {
          this.audio?.playLockTone?.('denied');
          if (performance.now() - (this.lastDeployHintAt || 0) > DEPLOY_HINT_MS) {
            this.lastDeployHintAt = performance.now();
            this.onDeployHint?.(
              this.aimingZoom ? 'Mantén el blanco en el centro hasta que quede fijado' : 'Apunta con clic derecho y mantén el blanco en el centro para fijarlo'
            );
          }
        }
        stepFireAccumulator(this.fireCadenceState, dt, false, false, (wSpec.fireRateMs || 200) / 1000, false);
        return;
      }
    }

    if (!canShootNow) {
      stepFireAccumulator(this.fireCadenceState, dt, false, false, (wSpec?.fireRateMs || 200) / 1000, false);
      return;
    }

    // M2 sobre su trípode: solo dispara emplazada (clic derecho mantenido); mientras tanto, recordar cómo
    if (wSpec.deploy === 'tripod' && !this.isDeployReady()) {
      if (pressed && performance.now() - (this.lastDeployHintAt || 0) > DEPLOY_HINT_MS) {
        this.lastDeployHintAt = performance.now();
        this.onDeployHint?.(`Mantén el clic derecho para emplazar la ${wSpec.name || 'ametralladora'} en su trípode`);
      }
      stepFireAccumulator(this.fireCadenceState, dt, false, false, (wSpec.fireRateMs || 200) / 1000, false);
      return;
    }

    // Explosivo en mano: mantener el clic cocina (si tiene mecha) y soltarlo lanza (ver grenadeThrow.js)
    if (wSpec.throwable) {
      this.processThrowableMouse(pressed);
      return;
    }

    const fireIntervalSec = Math.max(0.03, (wSpec.fireRateMs || 200) / 1000);
    const shots = stepFireAccumulator(
      this.fireCadenceState,
      dt,
      this.mouseDownLeft,
      pressed,
      fireIntervalSec,
      Boolean(wSpec.auto)
    );

    for (let s = 0; s < shots; s++) {
      if (!this.executeSinglePostCameraShot(mapData, wSpec, wState)) {
        this.fireCadenceState.burstActive = false;
        break;
      }
    }
  },

  executeSinglePostCameraShot(mapData, wSpec, wState) {
    if (this.isHealing) {
      this.cancelClientHeal(true);
    }

    if (wSpec.throwable) {
      // Explosivo lanzable: gasta uno del tipo en mano (el servidor lo confirma en el snapshot)
      const type = this.weaponSkins?.throwable;
      const left = this.throwables?.[type] || 0;
      if (left <= 0) return false;
      this.throwables = { ...this.throwables, [type]: left - 1 };
      this.audio?.playThrow?.({ pin: !(this.grenadeCookFuseMs > 0), type }); // el seguro ya sonó al cocinar
    } else if (wSpec.magSize > 0) {
      if (wState.mag <= 0) {
        this.tryReload();
        return false;
      }
      wState.mag -= 1;
    }

    // Orientación exacta del fotograma actual (calculada justo después de updateCamera)
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(_fireCamDir);

    // Posición de render: interpolada entre pasos fijos + suavizado de reconciliación (controller.js)
    const camX = this.x + (this.renderOffsetX || 0);
    const camY = this.y + (this.renderOffsetY || 0);
    const camZ = this.z + (this.renderOffsetZ || 0);
    const eyeH = this.isProne || this.isDiving
      ? PLAYER_PRONE_EYE_HEIGHT
      : this.isSliding
      ? PLAYER_SLIDE_EYE_HEIGHT
      : this.isCrouching
      ? PLAYER_CROUCH_EYE_HEIGHT
      : PLAYER_EYE_HEIGHT;
    _fireShotOrigin.set(camX, camY + eyeH, camZ);
    _fireAimDir.copy(_fireCamDir);
    // M2 emplazada por el alza: la bala sale del ojo tras el alza (la cámara), así va adonde marca la mira
    const mounted = this.isMountFp?.() === true;
    if (mounted) this.camera.getWorldPosition(_fireShotOrigin);

    const sniperAds = this.isSniperScoped();
    if (this.viewMode === 'third' && !sniperAds) {
      _fireCamOrigin.set(
        this.camera.position.x,
        this.camera.position.y,
        this.camera.position.z
      );
      const camHit = raycastVoxels(mapData, _fireCamOrigin, _fireCamDir, wSpec.range + 20);
      _fireEye.copy(_fireShotOrigin);
      // Lo que hay bajo la cruz: el jugador o el vehículo, si están antes que el mundo (NetworkManager.aimDistance). Los que
      // quedan entre la cámara y uno mismo no cuentan
      const aimed = this.getAimDistance?.(_fireCamOrigin, _fireCamDir, camHit.dist) ?? camHit.dist;
      _fireAimPoint.copy(_fireCamDir).multiplyScalar(aimed).add(_fireCamOrigin);
      if (aimed >= camHit.dist || _fireTmp.copy(_fireAimPoint).sub(_fireEye).dot(_fireCamDir) < 0.6) {
        _fireAimPoint.set(camHit.point.x, camHit.point.y, camHit.point.z);
      }
      if (this.avatar && this.equipped !== 'fists' && this.equipped !== 'throwable') {
        this.avatar.getMuzzleWorldPosition(_fireShotOrigin, _fireShotOrigin);
        // Pegado a una pared la boca del arma queda dentro o al otro lado de ella: entonces el punto apuntado queda
        // DETRÁS de la boca y la bala salía hacia atrás ("rebotaba"). En ese caso se dispara desde los ojos.
        _fireTmp.copy(_fireAimPoint).sub(_fireShotOrigin);
        if (_fireTmp.dot(_fireCamDir) < 0.25 || !hasLineOfSight(mapData, _fireEye, _fireShotOrigin, 0.04)) {
          _fireShotOrigin.copy(_fireEye);
        }
      }
      _fireAimDir.copy(_fireAimPoint).sub(_fireShotOrigin);
      // Si aun así el blanco queda detrás (o encima) del origen, se dispara recto hacia donde mira la cámara
      if (_fireAimDir.dot(_fireCamDir) < 0.05) _fireAimDir.copy(_fireCamDir);
      _fireAimDir.normalize();
    }

    if ((wSpec.pellets || 1) === 1) {
      const spread = this.currentSpread();
      _fireAimDir.x += (Math.random() - 0.5) * spread;
      _fireAimDir.y += (Math.random() - 0.5) * spread;
      _fireAimDir.z += (Math.random() - 0.5) * spread;
      _fireAimDir.normalize();
    }

    // Retroceso visual impulsado por resorte con retorno suave (tras emitir el rayo actual)
    // Patrón por arma: patada vertical, deriva lateral, primer disparo, trepada en ráfaga (shared/recoil.js)
    // (la M2 en su trípode: el trípode se lleva casi todo; la vista tiembla y sube poco)
    const recoilPitch0 = this.recoilState.targetPitch;
    const recoilYaw0 = this.recoilState.targetYaw;
    if (wSpec.recoilPattern) {
      applyRecoilShot(this.recoilState, wSpec.recoilPattern, this.aimingZoom, this.isCrouching, Math.random() * 2 - 1);
    } else {
      const kickBase = (wSpec.recoil || 0.016) * WEAPON_FEEL_CONFIG.recoilVisualMult * (this.aimingZoom ? 0.78 : 1.0);
      this.recoilState.targetPitch = Math.min(0.28, this.recoilState.targetPitch + kickBase);
      const yawJitter = (Math.random() - 0.5) * 2 * kickBase * WEAPON_FEEL_CONFIG.recoilHorizontalJitter;
      this.recoilState.targetYaw = Math.max(-0.10, Math.min(0.10, this.recoilState.targetYaw + yawJitter));
    }

    if (mounted) {
      this.recoilState.targetPitch = recoilPitch0 + (this.recoilState.targetPitch - recoilPitch0) * MOUNT_RECOIL;
      this.recoilState.targetYaw = recoilYaw0 + (this.recoilState.targetYaw - recoilYaw0) * MOUNT_RECOIL;
      this.m2MountShake = 1;
    }

    const suppressed = this.isSuppressorActive();
    this.avatar?.triggerFireEffect(suppressed);
    this.fpRig.triggerFire(this.equipped, suppressed);
    if (this.onShotFx && this.equipped !== 'fists' && !wSpec.throwable) {
      let casingDelay = null;
      _fxShot.smoke = null;
      _fxShot.smokeScale = 1;
      if (this.viewMode === 'first' && !mounted) {
        // La boca real del arma del viewmodel (reproyectada al mundo); si no se puede, el desfase fijo de antes
        const seen = this.getFirstPersonMuzzle(_fxMuzzle);
        // Humo: en cadera de la boca; apuntando, centrado bajo la cruz con cualquier mira (también las de máscara, que
        // no dibujan el arma: antes salía del desfase fijo, a un lado del círculo) y más tenue con aumentos
        this.camera.getWorldPosition(_fxEye);
        _fxUp.set(0, 1, 0).applyQuaternion(this.camera.getWorldQuaternion(_fxQuat));
        // Aumentos de ahora: el campo de visión de cadera frente al de la cámara (miras, zoom del francotirador)
        const hipFov = CAMERA_FEEL_CONFIG.baseFirstFov + getSettings().fov;
        const mag = Math.max(1, Math.tan((hipFov * Math.PI) / 360) / Math.tan((this.camera.fov * Math.PI) / 360));
        const ads = seen ? this.fpRig.adsBlend || 0 : Math.max(this.fpRig.adsBlend || 0, this.aimingZoom ? 1 : 0);
        _fxShot.smokeScale = muzzleSmokeOrigin(_fxEye, _fireCamDir, _fxUp, seen ? _fxMuzzle : null, ads, this.aimingZoom ? mag : 1, _fxSmoke);
        _fxShot.smoke = _fxSmoke;
        if (seen) {
          this.rememberShotVisual(_fireShotOrigin, _fxMuzzle, _fireCamDir);
        } else {
          _fxRight.crossVectors(_fireCamDir, this.camera.up).normalize();
          this.camera.getWorldPosition(_fxMuzzle);
          _fxMuzzle.addScaledVector(_fireCamDir, 0.8).addScaledVector(_fxRight, 0.13);
          _fxMuzzle.y -= 0.13;
        }
        // Vaina al ritmo del pack en mano (bombeo, cerrojo, vaina animada por el propio pack)
        casingDelay = this.fpRig.casingDelay?.(this.equipped) ?? null;
      } else if (this.avatar?.getMuzzleWorldPosition) {
        this.avatar.getMuzzleWorldPosition(_fireShotOrigin, _fxMuzzle, true);
        // Por el alza de la M2: humo más tenue, que no tape el blanco, y sin vaina delante de la mira (la M2 las
        // expulsa hacia abajo, bajo el cajón: fuera de la vista)
        if (mounted) {
          _fxShot.smokeScale = 0.45;
          casingDelay = -1;
        }
      } else {
        _fxMuzzle.copy(_fireShotOrigin);
      }
      // view: en primera persona la vaina demorada sale de la ventana de expulsión de ese momento (sigue a la cámara)
      _fxShot.weapon = this.equipped;
      _fxShot.casingDelay = casingDelay;
      _fxShot.view = this.viewMode === 'first' && !mounted ? this.camera : null;
      this.onShotFx(_fxShot);
    }

    const slot = takeShotPayload(this.equipped);
    slot.cookMs = wSpec.throwable ? this.pendingCookMs || 0 : 0;
    const lock = wSpec.lockOn ? this.javelinLock : null;
    if (lock?.locked && lock.target) {
      slot.target = { x: lock.target.x, y: lock.target.y, z: lock.target.z };
      slot.lockId = lock.lockId;
      // Tras el disparo hay que volver a fijar
      lock.progress = 0;
      lock.locked = false;
    }
    slot.sup = suppressed;
    this.onShootRequest?.(slot);
    this.emitLocalLaunch?.(slot, wSpec); // primera persona: el proyectil sale de la mano o del cohete (grenadeThrow.js)
    slot.target = undefined;
    slot.lockId = undefined;
    return true;
  },

  /** Ancho del cono de la próxima bala (shared/spread.js): también abre y cierra la cruz (ui/hud.js). */
  currentSpread() {
    const s = _spreadIn;
    s.ads = Boolean(this.aimingZoom);
    s.scoped = this.isSniperScoped();
    s.speed = this.state === PLAYER_STATE.VEHICLE ? 0 : Math.hypot(this.vx || 0, this.vz || 0);
    s.airborne = this.state === PLAYER_STATE.GROUND && !this.onGround;
    s.sliding = Boolean(this.isSliding);
    s.crouching = Boolean(this.isCrouching);
    s.prone = Boolean(this.isProne);
    return shotSpread(this.equipped, WEAPONS[this.equipped] || WEAPONS.fists, s);
  },

  /**
   * Fijado del Javelin (shared/javelinLock.js): avanza mientras se apunta con la mira a un jugador o a un punto a la
   * vista y dentro del alcance; pita mientras fija y con tono continuo al fijar. Devuelve true si está fijado.
   */
  updateJavelinLock(dt, mapData, wSpec, canShootNow) {
    if (!this.javelinLock) this.javelinLock = createJavelinLock();
    const st = this.javelinLock;
    const aiming = Boolean(canShootNow && this.aimingZoom);
    let candidate = null;
    if (aiming) {
      this.camera.updateMatrixWorld();
      this.camera.getWorldPosition(_lockCam);
      this.camera.getWorldDirection(_lockDir);
      const eyeH = this.isProne ? PLAYER_PRONE_EYE_HEIGHT : this.isCrouching ? PLAYER_CROUCH_EYE_HEIGHT : PLAYER_EYE_HEIGHT;
      _lockEye.set(this.x, this.y + eyeH, this.z);
      candidate = findLockCandidate(mapData, _lockCam, _lockDir, this.getLockCandidates?.() || [], wSpec.range, wSpec.minRange || 0);
      // El servidor valida desde los ojos: si desde ahí no se ve, no se puede fijar
      if (candidate) {
        const dx = candidate.x - _lockEye.x;
        const dy = candidate.y - _lockEye.y;
        const dz = candidate.z - _lockEye.z;
        const d = Math.hypot(dx, dy, dz);
        const back = Math.max(0, d - 0.6) / d;
        const near = { x: _lockEye.x + dx * back, y: _lockEye.y + dy * back, z: _lockEye.z + dz * back };
        if (d < (wSpec.minRange || 0) || !hasLineOfSight(mapData, _lockEye, near, 0.05)) candidate = null;
      }
    }
    const wasLocked = st.locked;
    stepJavelinLock(st, dt, aiming, candidate);
    const now = performance.now();
    if (aiming && st.target && this.audio?.playLockTone) {
      const every = st.locked ? 90 : 260 - 150 * st.progress;
      if (now - (this.lastLockToneAt || 0) > every || st.locked !== wasLocked) {
        this.lastLockToneAt = now;
        this.audio.playLockTone(st.locked ? 'locked' : 'seek');
      }
    }
    this.onJavelinLock?.({ aiming, progress: st.progress, locked: st.locked, lockId: st.lockId, hasTarget: Boolean(st.target) });
    return st.locked && Boolean(st.target);
  },

  /** Emplazado y con el montaje terminado (el servidor exige lo mismo para disparar). */
  isDeployReady() {
    return this.moveMode === MOVE_MODE.DEPLOYED && (this.deployTimer || 0) >= DEPLOY_CONFIG.setupSec - 1e-3;
  },

  /** Trayectoria del mortero mientras está emplazado (deployAim.js). */
  updateDeployAim(mapData, wSpec, wState, canShootNow) {
    if (!this.deployAim && this.scene) this.deployAim = new DeployAimPreview(this.scene);
    const aim = this.deployAim;
    if (!aim) return;
    if (!canShootNow || this.moveMode !== MOVE_MODE.DEPLOYED) {
      aim.hide();
      return;
    }
    if (!this.isDeployReady() || !this.avatar?.getDeployMuzzleWorldPosition?.(_deployMuzzle)) {
      aim.showLabel(`Emplazando ${wSpec.name || 'mortero'}…`);
      return;
    }
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(_deployCamDir);
    aim.update({
      from: _deployMuzzle,
      camOrigin: this.camera.position,
      camDir: _deployCamDir,
      map: mapData,
      wSpec,
      ammo: (wState?.mag || 0) + (wState?.reserve || 0)
    });
  },

  /**
   * Clic con el mortero en mano: si está emplazado suelta la granada en la boca (la mano tarda DEPLOY_CONFIG.dropSec
   * y entonces sale el disparo hacia el punto marcado); si no, recuerda cómo emplazarlo.
   */
  processDeployedFire(wSpec, wState, pressed) {
    const now = performance.now();
    const ready = this.isDeployReady();
    if (this.deployDrop) {
      if (!ready) {
        this.deployDrop = null; // lo recogió antes de soltar la granada: no sale
        return;
      }
      if (now >= this.deployDrop.at) {
        this.executeDeployedShot(wSpec, wState, this.deployDrop.target);
        this.deployDrop = null;
      }
      return;
    }
    if (!pressed) return;
    if (!ready) {
      if (now - (this.lastDeployHintAt || 0) > DEPLOY_HINT_MS) {
        this.lastDeployHintAt = now;
        this.onDeployHint?.(`Mantén el clic derecho para emplazar el ${(wSpec.name || 'mortero').toLowerCase()}`);
      }
      return;
    }
    if (this.reloading || now < (this.deployNextShotAt || 0)) return;
    if (wState.mag <= 0) {
      this.tryReload();
      return;
    }
    if (!this.deployAim?.valid) {
      // Algo encima de la boca: la granada chocaría antes de armarse (fallida); no se suelta
      if (this.deployAim?.noClearance && now - (this.lastDeployHintAt || 0) > DEPLOY_HINT_MS) {
        this.lastDeployHintAt = now;
        this.onDeployHint?.('Sin espacio encima de la boca: emplázalo a cielo abierto');
      }
      return;
    }
    this.deployDrop = { at: now + DEPLOY_CONFIG.dropSec * 1000, target: this.deployAim.target.clone() };
    this.deployNextShotAt = now + Math.max(wSpec.fireRateMs || 0, DEPLOY_CONFIG.dropSec * 1000 + 200);
    if (this.isHealing) this.cancelClientHeal(true);
    this.avatar?.triggerFireEffect(); // la mano suelta la granada en la boca del tubo
  },

  /** Sale la granada: desde la boca del tubo hacia el punto marcado; después se saca la siguiente. */
  executeDeployedShot(wSpec, wState, target) {
    if (wState.mag <= 0) return;
    if (!this.avatar?.getDeployMuzzleWorldPosition?.(_fireShotOrigin)) return;
    wState.mag -= 1;
    _fireAimDir.set(target.x - _fireShotOrigin.x, target.y - _fireShotOrigin.y, target.z - _fireShotOrigin.z).normalize();
    const kick = (wSpec.recoil || 0.05) * WEAPON_FEEL_CONFIG.recoilVisualMult * 0.6;
    this.recoilState.targetPitch = Math.min(0.28, this.recoilState.targetPitch + kick);
    const slot = takeShotPayload(this.equipped);
    slot.target = { x: target.x, y: target.y, z: target.z };
    this.onShootRequest?.(slot);
    slot.target = undefined;
    // Siguiente granada a la boca (recarga de su munición propia)
    if ((wState.reserve || 0) > 0) this.tryReload();
  },

  /**
   * ¿Mirando por una óptica con máscara (la telescópica del francotirador o una mira 2.5x/3x/4x/visión nocturna)?
   * Se conserva el nombre: el controlador lo usa para ocultar el cuerpo y forzar la cámara en primera persona.
   */
  isSniperScoped() {
    return this.getScopeInfo().mode === 'scope';
  },

  // ==================== MIRAS (accesorios) ====================

  /** Inventario de miras y elección por arma (se crean al primer uso: el controlador no los declara). */
  ensureSightState() {
    if (!this.sights) {
      this.sights = {};
      this.sightChoice = {};
      this.sniperZoomIdx = 0;
      this.piggybackOn = false;
      this.suppressorOwned = false;
      this.suppressorOn = true;
      this._scopeInfo = { mode: SCOPE_NONE, sightId: 'iron', reticle: 'none', color: '#fff', nv: false, label: '', zoomLabel: '', key: SCOPE_NONE };
    }
  },

  /** Una mira recogida del suelo: se guarda y se monta sola en las armas compatibles si es mejor que la actual. */
  grantSight(sightId) {
    this.ensureSightState();
    if (!SIGHTS[sightId] || sightId === 'iron') return false;
    this.sights[sightId] = true;
    for (const w of Object.keys(this.sightChoice)) {
      if (compatibleSights(w).includes(sightId) && SIGHTS[sightId].tier > SIGHTS[this.getSightFor(w)].tier) delete this.sightChoice[w];
    }
    this.onSightChange?.(this.equipped, this.getActiveSightId(), true);
    return true;
  },

  /** Modo práctica: todas las miras disponibles. */
  grantAllSights() {
    this.ensureSightState();
    for (const id of ATTACHABLE_SIGHT_IDS) this.sights[id] = true;
    this.suppressorOwned = true;
  },

  /** Accesorios que manda el servidor al empezar (sin avisos): miras y silenciador. */
  syncAttachments(att) {
    this.ensureSightState();
    if (!att) return;
    for (const id of Object.keys(att)) {
      if (!att[id]) continue;
      if (id === 'suppressor') this.suppressorOwned = true;
      else if (SIGHTS[id] && id !== 'iron' && !SIGHTS[id].factory) this.sights[id] = true;
    }
  },

  // ==================== SILENCIADOR (accesorio) ====================

  /** Silenciador recogido del suelo: queda puesto en las armas con rosca. */
  grantSuppressor() {
    this.ensureSightState();
    this.suppressorOwned = true;
    this.suppressorOn = true;
    this.onSuppressorChange?.(true, true);
  },

  /** Tecla U: enroscar o quitar el silenciador (solo si se tiene y el arma en mano lo admite). */
  toggleSuppressor() {
    this.ensureSightState();
    if (!this.suppressorOwned || !canSuppress(this.equipped)) return false;
    this.suppressorOn = !this.suppressorOn;
    this.audio?.playSelect?.();
    this.onSuppressorChange?.(this.suppressorOn, false);
    return true;
  },

  /**
   * Guarda la boca, la cámara y el apuntado del disparo propio en primera persona hasta que llegue su eco del servidor.
   * @param {THREE.Vector3} origin origen que se manda (el ojo)
   * @param {THREE.Vector3} muzzle boca proyectada al mundo
   * @param {THREE.Vector3} forward dirección de la cámara
   */
  rememberShotVisual(origin, muzzle, forward) {
    const s = _shotVisuals[_shotVisualCursor];
    _shotVisualCursor = (_shotVisualCursor + 1) % _shotVisuals.length;
    s.t = performance.now();
    s.weapon = this.equipped;
    s.ox = origin.x;
    s.oy = origin.y;
    s.oz = origin.z;
    this.camera.getWorldPosition(s.eye);
    s.muzzle.copy(muzzle);
    s.forward.copy(forward);
    s.up.set(0, 1, 0).applyQuaternion(this.camera.getWorldQuaternion(_fxQuat));
    s.ads = this.fpRig.adsBlend || 0;
  },

  /**
   * El disparo propio guardado que corresponde a un eco del servidor (lo libera, y descarta los más viejos sin eco), o
   * null. El objeto devuelto vale hasta el siguiente disparo.
   * @param {{x:number,y:number,z:number}} origin
   * @param {{x:number,y:number,z:number}} end impacto del eco
   * @param {string} weapon
   */
  takeShotVisual(origin, end, weapon) {
    const i = claimShotVisual(_shotVisuals, origin, end, weapon, performance.now());
    return i < 0 ? null : _shotVisuals[i];
  },

  /** Boca del arma de primera persona en el mundo (fogonazo y origen visual de la trazadora); false si no se ve. */
  getFirstPersonMuzzle(out) {
    if (this.viewMode !== 'first') return false;
    this.camera.updateMatrixWorld();
    return Boolean(this.fpRig.getMuzzleWorld?.(out, this.camera));
  },

  /** ¿El arma en mano (u otra) dispara silenciada ahora? */
  isSuppressorActive(weaponId = this.equipped) {
    this.ensureSightState();
    return isShotSuppressed(this.suppressorOwned ? { suppressor: true } : null, weaponId, this.suppressorOn);
  },

  /** Nueva partida: se pierden las miras recogidas. */
  resetSights() {
    this.sights = null;
    this.ensureSightState();
  },

  /** Mira montada en un arma: la elegida con la tecla de cambio o, si no, la mejor compatible que se tenga. */
  getSightFor(weaponId) {
    this.ensureSightState();
    const choice = this.sightChoice[weaponId];
    if (choice === 'iron' || (choice && this.sights[choice] && compatibleSights(weaponId).includes(choice))) return choice;
    return bestSight(weaponId, this.sights);
  },

  getActiveSightId() {
    return this.getSightFor(this.equipped);
  },

  /** Tecla de cambio de mira: rota entre mira de hierro y las compatibles que se tienen para el arma en mano. */
  cycleSight() {
    this.ensureSightState();
    if (compatibleSights(this.equipped).length === 0) return false;
    const current = this.getActiveSightId();
    const next = nextSight(this.equipped, this.sights, current);
    if (next === current) return false;
    return this.selectSight(next);
  },

  /** Monta una mira concreta en el arma en mano ('iron' la quita): el panel del arma del móvil. */
  selectSight(next) {
    this.ensureSightState();
    if (next !== 'iron' && !(this.sights[next] && compatibleSights(this.equipped).includes(next))) return false;
    if (next === this.getActiveSightId()) return false;
    this.sightChoice[this.equipped] = next;
    this.audio?.playSelect?.();
    this.onSightChange?.(this.equipped, next, false);
    return true;
  },

  /** ¿El francotirador en mano trae la telescópica de cazador 3-9x de fábrica (marca factoryScope de su variante)? */
  hasHunterScope() {
    const id = this.weaponSkins?.sniper ?? DEFAULT_WEAPON_SKINS.sniper;
    return getWeaponVariant('sniper', id)?.factoryScope === 'hunter_scope';
  },

  /** Niveles de zoom de la óptica del francotirador: 8x/16x, o 3x/6x/9x con la de cazador. */
  sniperZoomLevels() {
    return this.hasHunterScope() ? HUNTER_SCOPE_ZOOMS : SNIPER_ZOOMS;
  },

  /** Nivel de zoom actual del francotirador ({ fov, label }). */
  currentSniperZoom() {
    const z = this.sniperZoomLevels();
    return z[(this.sniperZoomIdx || 0) % z.length];
  },

  /** ¿Se apunta ahora por el micro punto rojo de encima de una mira doble (4x)? */
  usingPiggyback() {
    if (!this.piggybackOn || this.equipped === 'sniper') return false;
    return Boolean(SIGHTS[this.getSightFor(this.equipped)]?.piggyback);
  },

  /**
   * Tecla de zoom / rueda apuntando. Francotirador: siguiente nivel de zoom. Mira doble (4x + micro punto rojo):
   * alterna entre las dos (dir > 0 = rueda hacia abajo = menos zoom = micro punto rojo; dir < 0 = la 4x).
   * @param {number} [dir]
   */
  toggleScopeZoom(dir) {
    this.ensureSightState();
    if (!this.aimingZoom) return false;
    if (this.equipped !== 'sniper') {
      if (!SIGHTS[this.getSightFor(this.equipped)]?.piggyback) return false;
      const next = dir > 0 ? true : dir < 0 ? false : !this.piggybackOn;
      if (next !== this.piggybackOn) {
        this.piggybackOn = next;
        this.audio?.playSelect?.();
      }
      return true;
    }
    this.sniperZoomIdx = (this.sniperZoomIdx + 1) % this.sniperZoomLevels().length;
    this.audio?.playSelect?.();
    return true;
  },

  /** FOV objetivo al apuntar con el arma en mano y su mira. */
  getAdsFov(wSpec) {
    this.ensureSightState();
    if (this.equipped === 'sniper') return this.currentSniperZoom().fov;
    // El lanzacohetes trae su propia óptica (2.5x): se apunta por ella como con una mira telescópica
    if (this.equipped === ROCKET_SCOPE_WEAPON) return adsFovForSight(ROCKET_SCOPE_SIGHT, wSpec.adsFov || 56);
    if (this.usingPiggyback()) return adsFovForSight(SIGHTS[this.getSightFor(this.equipped)].piggyback, wSpec.adsFov || 56);
    return adsFovForSight(this.getSightFor(this.equipped), wSpec.adsFov || 56);
  },

  /**
   * Qué óptica se dibuja ahora: mode 'scope' (máscara circular), 'dot' (retícula pequeña sin máscara) o 'none'.
   * Devuelve SIEMPRE el mismo objeto (sin asignar memoria); `key` cambia solo cuando hay que redibujar el HUD.
   */
  getScopeInfo() {
    this.ensureSightState();
    const info = this._scopeInfo;
    info.mode = SCOPE_NONE;
    info.nv = false;
    info.wide = false;
    const sightId = this.getSightFor(this.equipped);
    info.sightId = sightId;
    const canAim = this.alive && this.state === PLAYER_STATE.GROUND && this.aimingZoom && !this.reloading && !this.isSwimming;
    if (canAim) {
      const s = SIGHTS[sightId];
      if (this.equipped === 'sniper') {
        const hunter = this.hasHunterScope();
        info.mode = 'scope';
        info.reticle = hunter ? 'duplex' : 'sniper';
        info.color = hunter ? '#0b0f14' : '#f8fafc';
        info.nv = s.nightVision;
        info.label = s.nightVision ? 'VISIÓN NOCTURNA' : hunter ? 'TELESCÓPICA DE CAZADOR' : 'ÓPTICA CÓNDOR';
        info.zoomLabel = this.currentSniperZoom().label;
      } else if (this.equipped === ROCKET_SCOPE_WEAPON) {
        info.mode = 'scope';
        info.reticle = 'chevron';
        info.color = '#f8fafc';
        info.label = 'ÓPTICA DEL LANZACOHETES';
        info.zoomLabel = '2.5x';
      } else if (this.equipped === 'javelin') {
        // Javelin (tarea 18): se apunta mirando por la unidad de mando (CLU), con su vista térmica verde; antes se veía
        // la caja negra del CLU tapando media pantalla. Las esquinas del fijado van encima (ui/javelinHud.js)
        info.mode = 'scope';
        info.reticle = 'box';
        info.color = '#d1fae5';
        info.nv = true;
        info.label = 'UNIDAD DE MANDO JAVELIN';
        info.zoomLabel = '4x';
      } else if (s.piggyback && this.piggybackOn && this.viewMode === 'first') {
        // Mira doble apuntando por el micro punto rojo de encima: punto en su vidrio, sin máscara
        const p = SIGHTS[s.piggyback];
        info.mode = 'optic';
        info.reticle = p.reticle;
        info.color = p.color;
        info.label = 'MICRO PUNTO ROJO';
        info.zoomLabel = '';
      } else if (s.open && this.viewMode === 'first') {
        // Óptica abierta (1.5x/2x): se mira a través de su tubo, con la retícula en el vidrio y sin máscara negra
        info.mode = 'optic';
        info.reticle = s.reticle;
        info.color = s.reticleColor || s.color;
        info.label = s.short;
        info.zoomLabel = '';
      } else if (s.scope) {
        info.mode = 'scope';
        // 1.5x/2x: lente más grande (se ve más alrededor), como las de poco aumento de los battle royale
        info.wide = s.magnification <= 2;
        info.reticle = s.reticle;
        info.color = s.reticleColor || s.color;
        info.nv = s.nightVision;
        info.label = s.short.toUpperCase();
        info.zoomLabel = '';
      } else if (s.reticle !== 'none' && this.viewMode === 'first') {
        // Punto rojo, réflex y holográfica: la retícula va en el vidrio de la mira, proyectada al infinito
        info.mode = 'optic';
        info.reticle = s.reticle;
        info.color = s.reticleColor || s.color;
        info.label = s.short;
        info.zoomLabel = '';
      }
    }
    info.key = info.mode === SCOPE_NONE ? SCOPE_NONE : `${info.mode}|${info.reticle}|${info.color}|${info.label}|${info.zoomLabel}|${info.nv}`;
    return info;
  }
};
