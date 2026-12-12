// client/js/player/camera.js
// Cámara del jugador local: 1ra/3ra persona, vistas del avión, resorte crítico, sacudidas, head-bob, caída al
// aterrizar y anti-clipping en 3ra persona (raycast + bigotes). Métodos mezclados en LocalPlayerController.prototype.

import * as THREE from 'three';
import {
  WEAPONS,
  MOVEMENT_CONFIG,
  CAMERA_FEEL_CONFIG,
  PLAYER_EYE_HEIGHT,
  PLAYER_CROUCH_EYE_HEIGHT,
  PLAYER_PRONE_EYE_HEIGHT,
  PLAYER_SLIDE_EYE_HEIGHT,
  stepCriticallyDampedSpring,
  stepCriticallyDampedSpring3D,
  raycastVoxels,
  PLAYER_STATE,
  MOVE_MODE,
  WATER_LEVEL,
  getWaterDepthAt,
  damp
} from '/shared/mapData.js';
import { getSettings } from '../core/settings.js';
import { vehicleCameraFor, SEATED_EYE_HEIGHT } from './vehicleDriving.js';
import { isMobileMode } from '../core/mobile.js';
import { driveKindFor, driverEyeOffset } from '../world/vehicleControls.js';
import { SEATED_FEET_BELOW_SEAT } from '/shared/vehicles.js';
import { M2_MOUNT, clampMountPitch } from './m2Mount.js';

const _eyeOff = { back: 0, down: 0 };

const _camLookDir = new THREE.Vector3();
const _camRightVec = new THREE.Vector3();
const _camBackDir = new THREE.Vector3();
const _camPivot = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _mountSight = new THREE.Vector3();
const _vehUp = new THREE.Vector3();
const _camPos = new THREE.Vector3();
export const _planeAnchor = new THREE.Vector3();

// Margen de seguridad (0.3 unidades) y estructuras reutilizables para anti-clipping de cámara en 3ra persona
export const CAMERA_COLLISION_OFFSET = 0.30;
const _camRaycaster = new THREE.Raycaster();
const _camRayHits = [];
const _camNearbyMeshes = [];
const _camWhiskerOrigin = new THREE.Vector3();
const _camHead = new THREE.Vector3();
const _camProbeDir = new THREE.Vector3();
const _camToSmooth = new THREE.Vector3();

// Espacios cerrados (interiores, pasillos, entre muros): la cámara de 3ra persona se acerca al personaje para que
// el resorte de seguimiento y los giros rápidos no la metan en las paredes. Se mide cada ENCLOSURE_PROBE_SEC con
// rayos desde la cabeza: techo encima y paredes detrás y a los lados.
const ENCLOSURE_PROBE_SEC = 0.12;
const ENCLOSURE_CEILING_M = 3.4;
const ENCLOSURE_WALL_M = 3.2;
const _camPrevRight = new THREE.Vector3();
const _camPrevBack = new THREE.Vector3();
/**
 * Lleva la cámara suavizada `pos` alrededor del jugador lo que giró la vista desde el fotograma anterior (hombro a la
 * derecha y distancia hacia atrás), para que el resorte de seguimiento no retrase el giro.
 */
export function followTurn(pos, prevRight, prevBack, right, back, shoulder, dist) {
  pos.x += (right.x - prevRight.x) * shoulder + (back.x - prevBack.x) * dist;
  pos.y += (right.y - prevRight.y) * shoulder + (back.y - prevBack.y) * dist;
  pos.z += (right.z - prevRight.z) * shoulder + (back.z - prevBack.z) * dist;
}

/** Direcciones de las paredes medidas (ángulo respecto a la espalda de la cámara): atrás, diagonales y lados. */
const ENCLOSURE_WALL_ANGLES = [0, 0.7, -0.7, Math.PI / 2, -Math.PI / 2];
/** Cámara en espacios cerrados: distancia y hombro (normal / apuntando). */
const INDOOR_CAM = Object.freeze({ dist: 1.85, distAds: 1.45, shoulder: 0.4, shoulderAds: 0.55 });

/**
 * Cuán cerrado está el sitio (0 = campo abierto, 1 = interior): techo encima y paredes cerca de la cámara.
 * @param {any} mapData
 * @param {THREE.Vector3} head
 * @param {number} viewYaw
 */
export function measureEnclosure(mapData, head, viewYaw) {
  _camProbeDir.set(0, 1, 0);
  const ceiling = raycastVoxels(mapData, head, _camProbeDir, ENCLOSURE_CEILING_M).hit ? 1 : 0;
  let walls = 0;
  for (const a of ENCLOSURE_WALL_ANGLES) {
    const yaw = viewYaw + Math.PI + a; // espalda de la cámara ± a
    _camProbeDir.set(Math.sin(yaw), 0, Math.cos(yaw));
    if (raycastVoxels(mapData, head, _camProbeDir, ENCLOSURE_WALL_M).hit) walls++;
  }
  return Math.min(1, ceiling * 0.55 + (walls / ENCLOSURE_WALL_ANGLES.length) * 0.75);
}

export const cameraMethods = {
  onResize(aspect) {
    this.fpRig.setAspect(aspect);
  },

  triggerCameraShake(intensity = 0.24, durationSec = 0.36) {
    this.shakeIntensity = intensity;
    this.shakeDuration = Math.max(0.05, durationSec);
    this.shakeTimer = this.shakeDuration;
  },

  setHeadBobEnabled(enabled) {
    this.headBobEnabled = Boolean(enabled);
  },

  applyLandingCameraDip(impactSpeedMps) {
    if (!(impactSpeedMps > 1.8)) return;
    const dip = Math.min(CAMERA_FEEL_CONFIG.landingMaxDip, impactSpeedMps * CAMERA_FEEL_CONFIG.landingDipPerMps);
    this.landingSpring.value = Math.max(-CAMERA_FEEL_CONFIG.landingMaxDip, this.landingSpring.value - dip * 0.65);
    this.landingSpring.vel -= dip * CAMERA_FEEL_CONFIG.landingSpringOmega * 1.4;
    this.cameraLandingOffset = this.landingSpring.value;
  },

  toggleCameraMode() {
    if (this.state === PLAYER_STATE.PLANE) {
      if (this.planeViewMode === 'cabin_third') {
        this.planeViewMode = 'cabin_first';
        this.cameraMode = 'first';
        this.onCameraModeChanged?.('cabin_first');
      } else if (this.planeViewMode === 'cabin_first') {
        this.planeViewMode = 'plane_exterior';
        this.cameraMode = 'third';
        this.onCameraModeChanged?.('plane_exterior');
      } else {
        this.planeViewMode = 'cabin_third';
        this.cameraMode = 'third';
        this.onCameraModeChanged?.('cabin_third');
      }
      return;
    }

    this.cameraMode = this.cameraMode === 'third' ? 'first' : 'third';
    this.onCameraModeChanged?.(this.cameraMode);
  },

  updateCamera(dt, mapData, planeState, worldInstance, movingHoriz, sprinting, sniperAds) {
    this.cameraLandingOffset = stepCriticallyDampedSpring(
      this.landingSpring,
      0,
      CAMERA_FEEL_CONFIG.landingSpringOmega,
      dt
    );

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      const decay = this.shakeTimer / this.shakeDuration;
      const amp = this.shakeIntensity * decay;
      shakeX = (Math.random() - 0.5) * 2 * amp;
      shakeY = (Math.random() - 0.5) * 2 * amp;
    }

    const viewYaw = this.yaw + (this.recoilState?.yaw || 0);
    // Por el alza de la M2 la vista (y con ella el disparo) no pasa de los topes de la cuna, ni con el retroceso
    const rawPitch = this.pitch + (this.recoilState?.pitch || 0);
    const viewPitch = this.m2Mount?.phase === 'mounted' ? clampMountPitch(rawPitch) : Math.max(-1.42, Math.min(1.32, rawPitch));
    const cosP = Math.cos(viewPitch);
    _camLookDir.set(Math.sin(viewYaw) * cosP, Math.sin(viewPitch), Math.cos(viewYaw) * cosP).normalize();
    _camRightVec.set(-Math.cos(viewYaw), 0, Math.sin(viewYaw));

    if (this.alive && this.state === PLAYER_STATE.PLANE && planeState && worldInstance) {
      const rig = worldInstance.getActiveAircraftRig?.();
      const targetPlaneFov = this.planeViewMode === 'plane_exterior' ? 74 : 76;
      const newPlaneFov = stepCriticallyDampedSpring(this.fovSpring, targetPlaneFov, CAMERA_FEEL_CONFIG.fovSpringOmega, dt);
      if (Math.abs(newPlaneFov - this.camera.fov) > 0.005) {
        this.camera.fov = newPlaneFov;
        this.camera.updateProjectionMatrix();
      }

      if (this.planeViewMode === 'cabin_first') {
        const eyeLift = this.isCabinDisembarking ? 1.56 : 1.18;
        this.camera.position.set(this.x, this.y + eyeLift, this.z);
        _camTarget.copy(this.camera.position).addScaledVector(_camLookDir, 30);
        this.camera.lookAt(_camTarget);
      } else if (this.planeViewMode === 'plane_exterior') {
        const extDist = rig?.cameraExteriorDistance || 24.5;
        worldInstance.getPlaneSmoothAnchor(0, 1.2, 0, _planeAnchor);
        _camPos.copy(_planeAnchor).addScaledVector(_camLookDir, -extDist);
        _camPos.y = Math.max(_planeAnchor.y - 6, _camPos.y);
        this.camera.position.copy(_camPos);
        this.camera.lookAt(_planeAnchor);
      } else {
        const camLocal = rig?.cameraInteriorAnchor;
        worldInstance.getPlaneSmoothAnchor(
          camLocal ? camLocal.x : 0,
          camLocal ? camLocal.y : 0.48,
          camLocal ? camLocal.z : 1.85,
          _planeAnchor
        );
        this.camera.position.copy(_planeAnchor);
        _camTarget.copy(_planeAnchor).addScaledVector(_camLookDir, 30);
        this.camera.lookAt(_camTarget);
      }

      this.smoothCamPos.copy(this.camera.position);
      this.smoothCamVel.set(0, 0, 0);
      return;
    }

    const wSpec = WEAPONS[this.equipped] || WEAPONS.fists;
    // Posición de render: interpolada entre pasos fijos + suavizado de reconciliación (controller.js)
    const camX = this.x + (this.renderOffsetX || 0);
    const camY = this.y + (this.renderOffsetY || 0);
    const camZ = this.z + (this.renderOffsetZ || 0);

    // Apertura progresiva de FOV (+3° a +5°) proporcional a la velocidad real alcanzada al esprintar/deslizarse
    const horizSpeed = Math.hypot(this.vx || 0, this.vz || 0);
    const speedOverWalk = Math.max(
      0,
      Math.min(1, (horizSpeed - MOVEMENT_CONFIG.walkSpeed * 0.85) / Math.max(0.5, MOVEMENT_CONFIG.sprintSpeed - MOVEMENT_CONFIG.walkSpeed * 0.85))
    );
    const sprintFovFactor = this.isSliding ? 1.0 : sprinting ? speedOverWalk : 0;
    const sprintFovDelta = CAMERA_FEEL_CONFIG.sprintFovBoostDeg * sprintFovFactor;

    const canApplyBob =
      this.headBobEnabled &&
      this.state === PLAYER_STATE.GROUND &&
      movingHoriz &&
      this.onGround &&
      !this.isSliding &&
      !this.isSwimming;
    const bobSpeedWeight = Math.min(1.0, horizSpeed / Math.max(1, MOVEMENT_CONFIG.walkSpeed));
    const bobSprintScale = sprinting ? CAMERA_FEEL_CONFIG.headBobSprintMult : 1.0;
    const adsBobAtten = this.aimingZoom ? 0.22 : 1.0;

    if ((this.viewMode === 'first' || sniperAds) && this.alive) {
      const hipFov = CAMERA_FEEL_CONFIG.baseFirstFov + getSettings().fov;
      let targetFov = hipFov + sprintFovDelta;
      if (this.state === PLAYER_STATE.SKYDIVING) targetFov = 86 + Math.min(8, this.currentDescentSpeed * 0.18);
      // M2: por el alza (y mientras se monta: el clic derecho la planta, no hace zoom en la mano)
      else if (this.isMountFp?.() || (this.aimingZoom && wSpec.deploy === 'tripod')) targetFov = M2_MOUNT.fov;
      // Puesto de un arma del vehículo: el zoom de su mira, no el del arma de mano
      else if (this.mountView?.()) targetFov = this.mountView() === 'sight' ? this.vehicleMount().mount.sight.fov : targetFov;
      else if (this.aimingZoom && this.equipped !== 'fists' && !this.rightClickFiresVehicle()) {
        // Apuntar nunca abre la vista (con un campo de visión estrecho, el de la pistola era más ancho)
        targetFov = Math.min(hipFov, this.getAdsFov(wSpec));
      }
      const newFirstFov = stepCriticallyDampedSpring(this.fovSpring, targetFov, CAMERA_FEEL_CONFIG.fovSpringOmega, dt);
      if (Math.abs(newFirstFov - this.camera.fov) > 0.005) {
        this.camera.fov = newFirstFov;
        this.camera.updateProjectionMatrix();
      }

      const targetEye = this.state === PLAYER_STATE.VEHICLE
        ? SEATED_EYE_HEIGHT
        : this.isProne || this.isDiving
        ? PLAYER_PRONE_EYE_HEIGHT
        : this.isSliding
        ? PLAYER_SLIDE_EYE_HEIGHT
        : this.isCrouching
        ? PLAYER_CROUCH_EYE_HEIGHT
        : PLAYER_EYE_HEIGHT;
      this.smoothEyeHeight = stepCriticallyDampedSpring(
        this.eyeHeightSpring,
        targetEye,
        CAMERA_FEEL_CONFIG.pivotSpringOmega,
        dt
      );

      let bobX = 0;
      let bobY = 0;
      if (canApplyBob) {
        const ampScale = bobSpeedWeight * bobSprintScale * adsBobAtten;
        const phase = this.renderWalkPhase ?? this.walkPhase;
        bobX = Math.cos(phase) * CAMERA_FEEL_CONFIG.headBobFirstAmpX * ampScale;
        bobY = Math.sin(phase * 2) * CAMERA_FEEL_CONFIG.headBobFirstAmpY * ampScale;
      }

      // Conductor de moto o bici: inclinado sobre el manubrio (vehicleControls.driverEyeOffset), solo la vista
      driverEyeOffset(this.isDriving?.() ? driveKindFor(this.vehicleView?.get(this.vehicleId)?.type, 0) : null, _eyeOff);
      const eyeH = this.vehicleRenderHeading ?? 0;
      this.camera.position.set(
        camX + _camRightVec.x * bobX + shakeX - Math.sin(eyeH) * _eyeOff.back,
        // (recoger: la vista baja unos centímetros mientras la mano coge el objeto, fpInteract.js interactDip)
        camY + this.smoothEyeHeight + bobY + this.cameraLandingOffset + shakeY - _eyeOff.down - (this.fpRig?.interactDip || 0),
        camZ + _camRightVec.z * bobX - Math.cos(eyeH) * _eyeOff.back
      );
      // En un vehículo inclinado (una cuesta, el helicóptero ladeado) los ojos van sobre el asiento en los ejes del
      // vehículo: en vertical, la vista se salía de la cabina por el costado
      const seatVeh = this.state === PLAYER_STATE.VEHICLE ? this.vehicleView?.get(this.vehicleId)?.root : null;
      if (seatVeh) {
        _vehUp.set(0, 1, 0).applyQuaternion(seatVeh.quaternion);
        const above = this.smoothEyeHeight - SEATED_FEET_BELOW_SEAT - _eyeOff.down;
        this.camera.position.x += _vehUp.x * above;
        this.camera.position.z += _vehUp.z * above;
        this.camera.position.y += (_vehUp.y - 1) * above;
      }
      // Puesto de un arma del vehículo (torreta): el ojo va detrás del arma y gira con ella
      if (this.vehicleMountEye?.(_mountSight)) {
        this.camera.position.copy(_mountSight);
        // La sacudida del disparo, menos por la mira (el zoom la agranda)
        const k = this.mountView() === 'sight' ? 0.25 : 1;
        this.camera.position.x += shakeX * k;
        this.camera.position.y += shakeY * k;
      }
      // M2 emplazada (tarea 18, m2Mount.js): el ojo va del de siempre al de detrás del alza (lo mueve la cuna al apuntar)
      // y cada disparo sacude un poco la cámara; al salir vuelve desde el último punto del alza, sin saltos
      if (this.isMountFp?.()) {
        this._mountEye ??= new THREE.Vector3();
        if (this.avatar?.getMountSight?.(_mountSight)) this._mountEye.copy(_mountSight);
        else if (!this._mountEyeSet) this._mountEye.copy(this.camera.position);
        this._mountEyeSet = true;
        const sk = (this.m2MountShake || 0) * M2_MOUNT.shakeM;
        _mountSight.copy(this._mountEye);
        if (sk > 0) _mountSight.set(_mountSight.x + (Math.random() - 0.5) * 2 * sk, _mountSight.y + (Math.random() - 0.5) * 2 * sk, _mountSight.z + (Math.random() - 0.5) * 2 * sk);
        this.camera.position.lerp(_mountSight, this.m2Mount.eased);
      } else {
        this._mountEyeSet = false;
      }
      _camTarget.copy(this.camera.position).addScaledVector(_camLookDir, 35);
      this.camera.lookAt(_camTarget);
      this.smoothCamPos.copy(this.camera.position);
      this.smoothCamVel.set(0, 0, 0);
      return;
    }

    // Mortero emplazado: el clic derecho no hace zoom; la cámara se aleja y sube para ver al artillero y la parábola
    const deployCam = wSpec?.deploy === 'mortar' && this.moveMode === MOVE_MODE.DEPLOYED;
    // En un puesto de vehículo con dos armas (Little Bird) el clic derecho dispara la segunda: sin zoom
    const zoomAim = this.aimingZoom && !this.rightClickFiresVehicle();
    const hipFov = CAMERA_FEEL_CONFIG.baseThirdFov + getSettings().fov;
    let targetFov = zoomAim && !deployCam ? Math.min(hipFov, this.getAdsFov(wSpec)) : hipFov + sprintFovDelta;
    if (this.state === PLAYER_STATE.SKYDIVING) targetFov = 76 + Math.min(8, this.currentDescentSpeed * 0.2);
    const newThirdFov = stepCriticallyDampedSpring(this.fovSpring, targetFov, CAMERA_FEEL_CONFIG.fovSpringOmega, dt);
    if (Math.abs(newThirdFov - this.camera.fov) > 0.005) {
      this.camera.fov = newThirdFov;
      this.camera.updateProjectionMatrix();
    }

    let desiredDist = deployCam ? 4.4 : this.aimingZoom ? 2.15 : 3.35;
    let shoulderOffset = deployCam ? 0.95 : this.aimingZoom ? 0.78 : 0.54;
    let targetPivotH = deployCam ? 1.75 : this.isSliding ? 1.05 : this.isProne ? 0.7 : this.isCrouching ? 1.30 : this.aimingZoom ? 1.74 : 1.66;

    if (this.state === PLAYER_STATE.VEHICLE && !zoomAim) {
      // En un vehículo: detrás y por encima, centrada (vehicleDriving.js alinea el rumbo si no se mueve el ratón)
      const vc = vehicleCameraFor(this.vehicleView?.get(this.vehicleId)?.type);
      desiredDist = vc.dist;
      shoulderOffset = 0;
      targetPivotH = vc.pivotH;
    } else if (this.state === PLAYER_STATE.SKYDIVING || this.state === PLAYER_STATE.PARACHUTING) {
      const diveCamT = this.state === PLAYER_STATE.SKYDIVING ? Math.max(0, Math.min(1, (-this.pitch - 0.18) / 0.85)) : 0;
      desiredDist = 5.8 + diveCamT * 0.45;
      shoulderOffset = 0.18 * (1 - diveCamT * 0.6);
      targetPivotH = this.state === PLAYER_STATE.SKYDIVING ? 1.32 - diveCamT * 0.22 : 1.72;
    } else if (!this.alive) {
      desiredDist = 10;
      shoulderOffset = 0;
      targetPivotH = 4.5;
    }

    // Espacios cerrados: la cámara se acerca (y el hombro se recoge) en interiores y entre muros
    const onFoot = this.alive && this.state === PLAYER_STATE.GROUND && !deployCam;
    if (onFoot && mapData) {
      this.enclosureProbeTimer = (this.enclosureProbeTimer || 0) - dt;
      if (this.enclosureProbeTimer <= 0) {
        this.enclosureProbeTimer = ENCLOSURE_PROBE_SEC;
        _camHead.set(camX, camY + Math.min(1.5, targetPivotH), camZ);
        this.enclosureTarget = measureEnclosure(mapData, _camHead, viewYaw);
      }
    } else {
      this.enclosureTarget = 0;
    }
    // Entra rápido (antes de que la cámara toque la pared) y sale despacio (sin vaivenes al cruzar una puerta)
    const enclosureTarget = this.enclosureTarget || 0;
    this.enclosure = damp(this.enclosure || 0, enclosureTarget, enclosureTarget > (this.enclosure || 0) ? 9 : 2.5, dt);
    if (onFoot && this.enclosure > 0.001) {
      const k = this.enclosure;
      desiredDist += ((this.aimingZoom ? INDOOR_CAM.distAds : INDOOR_CAM.dist) - desiredDist) * k;
      shoulderOffset += ((this.aimingZoom ? INDOOR_CAM.shoulderAds : INDOOR_CAM.shoulder) - shoulderOffset) * k;
    }

    this.smoothEyeHeight = stepCriticallyDampedSpring(
      this.eyeHeightSpring,
      targetPivotH,
      CAMERA_FEEL_CONFIG.pivotSpringOmega,
      dt
    );

    const thirdBobY = canApplyBob
      ? Math.sin((this.renderWalkPhase ?? this.walkPhase) * 2) * CAMERA_FEEL_CONFIG.headBobThirdAmpY * bobSpeedWeight * bobSprintScale * adsBobAtten
      : 0;

    // El hombro no puede quedar dentro de una pared (pegado a un muro a la derecha): desde ahí los rayos hacia
    // atrás no la ven y la cámara la atraviesa. Se recoge hasta el borde con un margen.
    const pivotY = camY + this.smoothEyeHeight + thirdBobY + this.cameraLandingOffset;
    if (mapData && shoulderOffset > 0.01 && this.alive) {
      _camHead.set(camX, pivotY, camZ);
      const sideHit = raycastVoxels(mapData, _camHead, _camRightVec, shoulderOffset + CAMERA_COLLISION_OFFSET * 0.6);
      if (sideHit.hit) shoulderOffset = Math.max(0, Math.min(shoulderOffset, sideHit.dist - CAMERA_COLLISION_OFFSET * 0.6));
    }
    _camPivot.set(
      camX + _camRightVec.x * shoulderOffset,
      pivotY,
      camZ + _camRightVec.z * shoulderOffset
    );

    _camBackDir.copy(_camLookDir).negate();
    let unobstructedDist = desiredDist;
    const maxRayCheckDist = desiredDist + CAMERA_COLLISION_OFFSET + 0.05;
    let closestHitDist = Infinity;

    // 1. Raycaster 3D exacto de Three.js desde el pivote de cabeza/hombro contra muros, techos, puentes y terreno
    if (worldInstance && worldInstance.collectCameraOccludersNear) {
      const occluders = worldInstance.collectCameraOccludersNear(
        _camPivot.x,
        _camPivot.z,
        maxRayCheckDist + 16,
        _camNearbyMeshes
      );
      if (occluders.length > 0) {
        _camRaycaster.set(_camPivot, _camBackDir);
        _camRaycaster.near = 0.05;
        _camRaycaster.far = maxRayCheckDist;
        _camRaycaster.firstHitOnly = true; // three-mesh-bvh: basta el impacto más cercano de cada malla
        _camRayHits.length = 0;
        _camRaycaster.intersectObjects(occluders, false, _camRayHits);
        if (_camRayHits.length > 0 && _camRayHits[0].distance < closestHitDist) {
          closestHitDist = _camRayHits[0].distance;
        }
      }
    }

    // 2. Respaldo analítico contra volúmenes de colisión y sondas laterales (tipo esfera) para evitar roce en esquinas
    if (mapData) {
      const centerHit = raycastVoxels(mapData, _camPivot, _camBackDir, maxRayCheckDist);
      if (centerHit.hit && centerHit.dist < closestHitDist) {
        closestHitDist = centerHit.dist;
      }
      for (const sideSign of [-1, 1]) {
        _camWhiskerOrigin.copy(_camPivot).addScaledVector(_camRightVec, sideSign * 0.16);
        const sideHit = raycastVoxels(mapData, _camWhiskerOrigin, _camBackDir, maxRayCheckDist);
        if (sideHit.hit && sideHit.dist < closestHitDist) {
          closestHitDist = sideHit.dist;
        }
      }
    }

    if (closestHitDist < Infinity) {
      unobstructedDist = Math.max(0.42, closestHitDist - CAMERA_COLLISION_OFFSET);
    }

    const distOmega =
      unobstructedDist < this.camDistSpring.value
        ? CAMERA_FEEL_CONFIG.distPullInOmega
        : CAMERA_FEEL_CONFIG.distRecoverOmega;
    this.smoothCamDist = stepCriticallyDampedSpring(this.camDistSpring, unobstructedDist, distOmega, dt);

    _camPos.copy(_camPivot).addScaledVector(_camBackDir, this.smoothCamDist);
    if (mapData) {
      const minGroundCamY = mapData.getGroundHeightAt(_camPos.x, _camPos.z, _camPivot.y) + CAMERA_COLLISION_OFFSET;
      if (_camPos.y < minGroundCamY) _camPos.y = minGroundCamY;
    }

    if (!this.cameraInitializedOnFoot) {
      this.smoothCamPos.copy(_camPos);
      this.smoothCamVel.set(0, 0, 0);
      this.cameraInitializedOnFoot = true;
    } else {
      // Táctil: al girar la vista la cámara da la vuelta en el acto; el resorte suaviza solo el desplazamiento. Con el
      // ratón se queda como estaba (la cámara llega al sitio un poco después que la mirada)
      if (isMobileMode()) followTurn(this.smoothCamPos, _camPrevRight, _camPrevBack, _camRightVec, _camBackDir, shoulderOffset, this.smoothCamDist);
      stepCriticallyDampedSpring3D(
        this.smoothCamPos,
        this.smoothCamVel,
        _camPos,
        CAMERA_FEEL_CONFIG.followSpringOmega,
        dt
      );
    }

    _camPrevRight.copy(_camRightVec);
    _camPrevBack.copy(_camBackDir);

    // El resorte de seguimiento va algo por detrás de la posición deseada: al girar rápido o al pegarse a una pared
    // podía dejar la cámara al otro lado del muro. Si entre el pivote y la cámara hay algo, se trae delante de ello.
    if (mapData && this.alive) {
      _camToSmooth.copy(this.smoothCamPos).sub(_camPivot);
      const len = _camToSmooth.length();
      if (len > 0.05) {
        _camToSmooth.divideScalar(len);
        const hit = raycastVoxels(mapData, _camPivot, _camToSmooth, len + CAMERA_COLLISION_OFFSET);
        if (hit.hit && hit.dist - CAMERA_COLLISION_OFFSET < len) {
          this.smoothCamPos.copy(_camPivot).addScaledVector(_camToSmooth, Math.max(0.2, hit.dist - CAMERA_COLLISION_OFFSET));
          this.smoothCamVel.set(0, 0, 0);
        }
      }
    }

    // Buceando, la cámara de tercera persona se queda sobre el agua: se ve al personaje bajo la superficie
    if (this.isSwimming && mapData && getWaterDepthAt(mapData, this.smoothCamPos.x, this.smoothCamPos.z) > 0) {
      const minWaterY = WATER_LEVEL + 0.3;
      if (this.smoothCamPos.y < minWaterY) {
        this.smoothCamPos.y = minWaterY;
        if (this.smoothCamVel.y < 0) this.smoothCamVel.y = 0;
      }
    }

    this.camera.position.set(
      this.smoothCamPos.x + shakeX,
      this.smoothCamPos.y + shakeY,
      this.smoothCamPos.z
    );
    _camTarget.copy(_camPivot).addScaledVector(_camLookDir, 35);
    this.camera.lookAt(_camTarget);
  }
};
