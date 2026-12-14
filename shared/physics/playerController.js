// shared/physics/playerController.js
// Controlador cinemático determinista compartido entre cliente y servidor.
// Integra aceleración progresiva en suelo, fricción, control aéreo limitado conservando impulso,
// nado, vaulting, deslizamiento y caída libre/paracaídas sin depender de Three.js ni del DOM.
// @ts-check

import {
  WATER_LEVEL,
  SWIM_CONFIG,
  PLAYER_RADIUS,
  PLAYER_HEIGHT,
  PLAYER_CROUCH_HEIGHT,
  PLAYER_PRONE_HEIGHT,
  PLAYER_SLIDE_HEIGHT,
  WEAPONS,
  HEAL_CONFIG,
  SLIDE_CONFIG,
  SLIDE_FEEL_CONFIG,
  PARACHUTE_CONFIG,
  PLAYER_INPUT_BUTTONS,
  MOVEMENT_CONFIG,
  computeTargetDescentSpeed,
  MOVE_MODE,
  PLAYER_STATE,
  DEPLOY_CONFIG
} from '../config.js';
import { DOWNED_CRAWL_SPEED } from '../downed.js';
import {
  getWaterDepthAt,
  isSwimmingAt,
  getSwimFloatY,
  resolveSlidingHorizontal,
  stepCharacterPhysics
} from './collision.js';
import { findVaultableObstacle } from './vault.js';
import { shieldRaisedWith, SHIELD_FRONT_SPEED } from '../shield.js';
import { stepVehicle, createVehicleEvents, resetVehicleEvents } from './vehicleController.js';
import { VEHICLE_TYPES, seatWorldPos, SEATED_FEET_BELOW_SEAT } from '../vehicles.js';

/**
 * Amortiguación exponencial independiente de los FPS.
 * @param {number} current
 * @param {number} target
 * @param {number} lambda
 * @param {number} dt
 * @returns {number}
 */
function dampScalar(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * Eventos producidos por un paso de simulación (aterrizajes, agua, vaulting, deslizamiento...).
 * Se reutiliza con resetStepEvents para no asignar memoria por paso.
 */
export function createStepEvents() {
  return {
    jumped: false,
    landed: false,
    fromParachute: false,
    landingImpactSpeed: 0,
    fallDistance: 0,
    wasUnprotectedSkydive: false,
    landedInDeepWater: false,
    waterDepth: 0,
    enteredWater: false,
    exitedWater: false,
    vaultStarted: false,
    vaultBreakWindowId: null,
    slideStarted: false,
    slideEnded: false,
    slideEndedToCrouch: false,
    parachuteOpened: false,
    parachuteClosed: false,
    cancelHeal: false,
    stepUpDeltaY: 0,
    movedHorizDist: 0,
    /** Eventos del vehículo que conduce (choque, aterrizaje, motor ahogado, vuelco). */
    vehicle: createVehicleEvents()
  };
}

/**
 * Reinicia en sitio un objeto de eventos de paso.
 * @param {ReturnType<typeof createStepEvents>} ev
 * @returns {ReturnType<typeof createStepEvents>} el mismo objeto
 */
export function resetStepEvents(ev) {
  ev.jumped = false;
  ev.landed = false;
  ev.fromParachute = false;
  ev.landingImpactSpeed = 0;
  ev.fallDistance = 0;
  ev.wasUnprotectedSkydive = false;
  ev.landedInDeepWater = false;
  ev.waterDepth = 0;
  ev.enteredWater = false;
  ev.exitedWater = false;
  ev.vaultStarted = false;
  ev.vaultBreakWindowId = null;
  ev.slideStarted = false;
  ev.slideEnded = false;
  ev.slideEndedToCrouch = false;
  ev.parachuteOpened = false;
  ev.parachuteClosed = false;
  ev.cancelHeal = false;
  ev.stepUpDeltaY = 0;
  ev.movedHorizDist = 0;
  if (ev.vehicle) resetVehicleEvents(ev.vehicle);
  else ev.vehicle = createVehicleEvents();
  return ev;
}

/** Tirarse al suelo (cuerpo a tierra): deja de estar agachado y queda quieto lo que dura la transición. */
function enterProne(state) {
  state.isProne = true;
  state.isCrouching = false;
  state.proneLockTimer = MOVEMENT_CONFIG.proneTransitionSec;
}

/** Levantarse del suelo: de pie si cabe, si no agachado; si tampoco cabe (bajo un obstáculo), sigue tendido. */
function leaveProne(map, state) {
  if (hasCapsuleClearance(map, state.x, state.y, state.z, PLAYER_RADIUS, PLAYER_HEIGHT)) {
    state.isProne = false;
    state.isCrouching = false;
  } else if (hasCapsuleClearance(map, state.x, state.y, state.z, PLAYER_RADIUS, PLAYER_CROUCH_HEIGHT)) {
    state.isProne = false;
    state.isCrouching = true;
  } else {
    return;
  }
  state.proneLockTimer = MOVEMENT_CONFIG.proneTransitionSec;
}

/**
 * Estado cinemático completo del jugador compartido por cliente (predicción) y servidor (autoridad).
 * @param {object} [overrides] valores iniciales a sobrescribir
 */
export function createPlayerKinematicState(overrides = {}) {
  return {
    x: 0,
    y: 20,
    z: 0,
    vx: 0,
    vz: 0,
    vy: 0,
    yaw: 0,
    pitch: 0,
    onGround: false,
    state: PLAYER_STATE.GROUND,
    moveMode: MOVE_MODE.IDLE,
    // En un vehículo (PLAYER_STATE.VEHICLE): cuál y en qué asiento (0 = conductor)
    vehicleId: /** @type {string | null} */ (null),
    seat: -1,
    walkPhase: 0,
    isCrouching: false,
    isProne: false,
    isDiving: false,
    proneLockTimer: 0,
    isSliding: false,
    isSwimming: false,
    isVaulting: false,
    isHealing: false,
    equipped: 'fists',
    deployTimer: 0,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    prevJumpHeld: false,
    prevCrouchHeld: false,
    prevSlideHeld: false,
    prevProneHeld: false,
    slideTimer: 0,
    slideCooldownTimer: 0,
    slideSpeed: 0,
    slideDirX: 0,
    slideDirZ: 1,
    vaultTimer: 0,
    vaultDuration: 0.42,
    vaultStartX: 0,
    vaultStartY: 0,
    vaultStartZ: 0,
    vaultEndX: 0,
    vaultEndY: 0,
    vaultEndZ: 0,
    vaultApexY: 0,
    jumpStartAltitude: PARACHUTE_CONFIG.planeHeightAboveValley,
    currentDescentSpeed: 0,
    airMomentumX: 0,
    airMomentumZ: 0,
    airPeakY: 20,
    currentGroundClearance: 0,
    ...overrides
  };
}

// Fricción progresiva en suelo: frena suavemente al soltar teclas o al superar la velocidad objetivo
/**
 * Fricción en suelo sobre la velocidad horizontal (muta state.vx/vz).
 * @param {{ vx: number, vz: number }} state
 * @param {number} dt
 * @param {typeof MOVEMENT_CONFIG} [cfg]
 */
export function applyGroundFriction(state, dt, cfg = MOVEMENT_CONFIG) {
  const speed = Math.hypot(state.vx || 0, state.vz || 0);
  if (speed < 1e-5) {
    state.vx = 0;
    state.vz = 0;
    return;
  }
  const control = Math.max(speed, cfg.stopSpeed);
  const drop = control * cfg.groundFriction * dt;
  const newSpeed = Math.max(0, speed - drop);
  const scale = newSpeed / speed;
  state.vx *= scale;
  state.vz *= scale;
}

// Arrastre horizontal sutil en el aire: conserva el impulso del salto/slide
/**
 * Fricción en el aire (mucho menor: se conserva el impulso).
 * @param {{ vx: number, vz: number }} state
 * @param {number} dt
 * @param {typeof MOVEMENT_CONFIG} [cfg]
 */
export function applyAirFriction(state, dt, cfg = MOVEMENT_CONFIG) {
  if (cfg.airFriction <= 0) return;
  const factor = Math.max(0, 1 - cfg.airFriction * dt);
  state.vx = (state.vx || 0) * factor;
  state.vz = (state.vz || 0) * factor;
}

// Aceleración direccional proyectada (estilo Quake/Source): no recorta velocidad excedente previa
/**
 * Aceleración progresiva hacia la dirección deseada sin superar wishSpeed en esa dirección.
 * @param {{ vx: number, vz: number }} state
 * @param {number} wishDirX
 * @param {number} wishDirZ
 * @param {number} wishSpeed m/s
 * @param {number} accel m/s²
 * @param {number} dt
 */
export function accelerateHorizontal(state, wishDirX, wishDirZ, wishSpeed, accel, dt) {
  if (wishSpeed <= 0 || (wishDirX === 0 && wishDirZ === 0)) return;
  const vx = state.vx || 0;
  const vz = state.vz || 0;
  const currentProj = vx * wishDirX + vz * wishDirZ;
  const addSpeed = wishSpeed - currentProj;
  if (addSpeed <= 0) return;
  const accelSpeed = Math.min(addSpeed, accel * dt);
  state.vx = vx + wishDirX * accelSpeed;
  state.vz = vz + wishDirZ * accelSpeed;
}

/**
 * Recorta la velocidad contra la normal de colisión cuando la posición deseada fue empujada.
 * @param {{ x: number, z: number, vx: number, vz: number }} state
 * @param {number} desiredX
 * @param {number} desiredZ
 */
function clipVelocityAgainstCollision(state, desiredX, desiredZ) {
  const pushX = state.x - desiredX;
  const pushZ = state.z - desiredZ;
  const pushLen = Math.hypot(pushX, pushZ);
  if (pushLen <= 1e-5) return;
  const nx = pushX / pushLen;
  const nz = pushZ / pushLen;
  const intoWall = state.vx * nx + state.vz * nz;
  if (intoWall < 0) {
    state.vx -= intoWall * nx;
    state.vz -= intoWall * nz;
  }
}

// Comprueba que la cápsula completa [footY + 0.05, footY + height] esté libre de techos y muros sólidos
/**
 * ¿Cabe la cápsula del jugador en (x, footY, z)? (para ponerse de pie tras agacharse/deslizarse).
 * @param {import('../mapGen.js').CocoraMap} map
 * @param {number} x
 * @param {number} footY
 * @param {number} z
 * @param {number} [radius]
 * @param {number} [height]
 * @returns {boolean}
 */
export function hasCapsuleClearance(map, x, footY, z, radius = PLAYER_RADIUS, height = PLAYER_HEIGHT) {
  if (!map?.colliders) return true;
  const yBottom = footY + 0.05;
  const yTop = footY + height - 0.01;
  const rCheck = radius * 0.92;
  const nearby = map.colliders.queryNear(x, z, rCheck + 0.5);

  for (let i = 0; i < nearby.length; i++) {
    const c = nearby[i];
    if (c.enabled === false) continue;
    if (yTop <= c.minY || yBottom >= c.maxY) continue;
    if (c.type === 'cylinder') {
      const dx = x - c.x;
      const dz = z - c.z;
      const minD = rCheck + c.r;
      if (dx * dx + dz * dz < minD * minD) return false;
    } else if (c.type === 'box') {
      const cx = Math.max(c.minX, Math.min(c.maxX, x));
      const cz = Math.max(c.minZ, Math.min(c.maxZ, z));
      const dx = x - cx;
      const dz = z - cz;
      if (dx * dx + dz * dz < rCheck * rCheck) return false;
    }
  }
  return true;
}

// Obtiene la superficie de soporte bajo los pies incluyendo escalones/bordillos sólidos hasta maxReachAboveFeet
/**
 * Altura de la superficie de apoyo más alta bajo los pies (terreno o techo transitable).
 * @returns {number}
 */
function querySupportSurfaceY(map, wx, wy, wz, radius = PLAYER_RADIUS, maxReachAboveFeet = 0.10) {
  let bestY = map.getFloorBelowY(wx, wy + maxReachAboveFeet, wz);
  if (!map?.colliders) return bestY;

  const footR = radius;
  const near = map.colliders.queryNear(wx, wz, footR + 0.35);
  for (let i = 0; i < near.length; i++) {
    const c = near[i];
    if (c.enabled === false) continue;
    if (c.maxY > wy + maxReachAboveFeet || c.maxY <= bestY) continue;
    if (c.type === 'box') {
      const cx = Math.max(c.minX, Math.min(c.maxX, wx));
      const cz = Math.max(c.minZ, Math.min(c.maxZ, wz));
      const dx = wx - cx;
      const dz = wz - cz;
      if (dx * dx + dz * dz <= footR * footR) {
        bestY = c.maxY;
      }
    } else if (c.type === 'cylinder') {
      const dx = wx - c.x;
      const dz = wz - c.z;
      const rSum = c.r + footR;
      if (dx * dx + dz * dz <= rSum * rSum) {
        bestY = c.maxY;
      }
    }
  }
  return bestY;
}

// Integrador horizontal + vertical con subida automática de escalones (stepUp <= 0.45 m) y adhesión en bajadas (snapToGround)
/**
 * Integra el motor de movimiento en suelo/aire: aceleración, fricción, gravedad, escalones y colisión.
 */
function integrateGroundAirMotor(map, state, dt, radius, height, wasOnGround, jumpedThisTick, ev, cfg = MOVEMENT_CONFIG) {
  const startX = state.x;
  const startY = state.y;
  const startZ = state.z;
  const desiredX = startX + state.vx * dt;
  const desiredZ = startZ + state.vz * dt;

  const curGround = map.getGroundHeightAt(startX, startZ, startY);
  const nextGround = map.getGroundHeightAt(desiredX, desiredZ, startY + cfg.maxStepHeight);
  let targetX = desiredX;
  let targetZ = desiredZ;

  const stepDist = Math.hypot(desiredX - startX, desiredZ - startZ);
  const terrainRise = nextGround - curGround;
  if (
    state.onGround &&
    stepDist > 0.001 &&
    terrainRise > cfg.maxStepHeight &&
    terrainRise / stepDist > cfg.maxWalkableSlope
  ) {
    const gxOnly = map.getGroundHeightAt(desiredX, startZ, startY);
    const gzOnly = map.getGroundHeightAt(startX, desiredZ, startY);
    const rx = gxOnly - curGround;
    const rz = gzOnly - curGround;
    if (rx < rz && (rx <= cfg.maxStepHeight || rx / (Math.abs(desiredX - startX) || 1) <= cfg.maxWalkableSlope)) {
      targetZ = startZ;
    } else if (rz <= cfg.maxStepHeight || rz / (Math.abs(desiredZ - startZ) || 1) <= cfg.maxWalkableSlope) {
      targetX = startX;
    } else {
      targetX = startX;
      targetZ = startZ;
    }
  }

  const slidLow = resolveSlidingHorizontal(map, targetX, startY, targetZ, radius, height);
  let finalX = slidLow.x;
  let finalZ = slidLow.z;
  let steppedUp = false;

  const horizSpeed = Math.hypot(state.vx, state.vz);
  const canAttemptStep = (wasOnGround || state.onGround || state.vy <= 0) && !jumpedThisTick && horizSpeed >= cfg.stepMinHorizSpeed;

  // Caso A: un obstáculo bloqueó el avance horizontal en startY -> probar elevar hasta maxStepHeight (0.45 m)
  const lowBlockedDist = Math.hypot(slidLow.x - targetX, slidLow.z - targetZ);
  if (canAttemptStep && lowBlockedDist > 0.004) {
    const testHighY = startY + cfg.maxStepHeight;
    const slidHigh = resolveSlidingHorizontal(map, targetX, testHighY, targetZ, radius, height);
    const highBlockedDist = Math.hypot(slidHigh.x - targetX, slidHigh.z - targetZ);

    if (highBlockedDist + 0.008 < lowBlockedDist) {
      const moveDirLen = Math.hypot(targetX - startX, targetZ - startZ) || 1;
      const dirX = (targetX - startX) / moveDirLen;
      const dirZ = (targetZ - startZ) / moveDirLen;
      const probeX = slidHigh.x + dirX * 0.12;
      const probeZ = slidHigh.z + dirZ * 0.12;
      const candSurfaceY = Math.max(
        querySupportSurfaceY(map, slidHigh.x, startY, slidHigh.z, radius + 0.02, cfg.maxStepHeight + 0.02),
        querySupportSurfaceY(map, probeX, startY, probeZ, radius, cfg.maxStepHeight + 0.02)
      );
      const stepDelta = candSurfaceY - startY;
      if (
        stepDelta > 0.01 &&
        stepDelta <= cfg.maxStepHeight + 1e-4 &&
        hasCapsuleClearance(map, slidHigh.x, candSurfaceY, slidHigh.z, radius, height) &&
        hasCapsuleClearance(map, probeX, candSurfaceY, probeZ, radius, height)
      ) {
        finalX = slidHigh.x;
        finalZ = slidHigh.z;
        state.x = finalX;
        state.z = finalZ;
        state.y = candSurfaceY;
        state.vy = 0;
        state.onGround = true;
        ev.stepUpDeltaY = stepDelta;
        steppedUp = true;
      }
    }
  }

  // Caso B: escalón bajo (< 0.38 m) que no bloqueó yBottom pero eleva el piso bajo los pies
  if (!steppedUp && canAttemptStep) {
    const lowStepSurfaceY = querySupportSurfaceY(map, finalX, startY, finalZ, radius, cfg.maxStepHeight + 0.01);
    const lowDelta = lowStepSurfaceY - startY;
    if (lowDelta > 0.015 && lowDelta <= cfg.maxStepHeight + 1e-4) {
      if (hasCapsuleClearance(map, finalX, lowStepSurfaceY, finalZ, radius, height)) {
        state.x = finalX;
        state.z = finalZ;
        state.y = lowStepSurfaceY;
        state.vy = 0;
        state.onGround = true;
        ev.stepUpDeltaY = lowDelta;
        steppedUp = true;
      } else {
        // Sin espacio libre de techo sobre el escalón: impedir penetrar bajo el techo bajo
        finalX = startX;
        finalZ = startZ;
      }
    }
  }

  if (!steppedUp) {
    state.x = finalX;
    state.z = finalZ;

    const minTerrainY = map.getTerrainHeightAt
      ? map.getTerrainHeightAt(state.x, state.z)
      : map.getGroundHeightAt(state.x, state.z, state.y);

    const supportY = querySupportSurfaceY(map, state.x, state.y, state.z, radius, 0.10);
    state.vy = (state.vy || 0) - cfg.gravity * dt;
    let nextY = state.y + state.vy * dt;

    // Colisión vertical de cabeza contra techos al subir saltando
    if (state.vy > 0 && map.colliders) {
      const near = map.colliders.queryNear(state.x, state.z, radius);
      const headTop = nextY + height;
      for (let i = 0; i < near.length; i++) {
        const c = near[i];
        if (c.enabled === false) continue;
        if (c.type === 'box' && state.x >= c.minX - radius * 0.6 && state.x <= c.maxX + radius * 0.6 && state.z >= c.minZ - radius * 0.6 && state.z <= c.maxZ + radius * 0.6) {
          if (state.y + height <= c.minY + 0.22 && headTop >= c.minY) {
            state.vy = 0;
            nextY = c.minY - height - 0.02;
            break;
          }
        }
      }
    }

    if (state.vy <= 0 && nextY <= supportY + 0.09) {
      state.y = supportY;
      state.vy = 0;
      state.onGround = true;
    } else if (wasOnGround && !jumpedThisTick && state.vy <= 0 && state.y - supportY <= cfg.groundSnapDist && state.y >= supportY - 0.08) {
      // snapToGround: adhesión continua al bajar escaleras, puentes y pendientes pronunciadas sin rebotar
      state.y = supportY;
      state.vy = 0;
      state.onGround = true;
    } else {
      state.y = Math.max(minTerrainY, nextY);
      if (state.y <= minTerrainY + 0.001 && state.vy < 0) {
        state.vy = 0;
        state.onGround = true;
      } else {
        state.onGround = false;
      }
    }
  }

  clipVelocityAgainstCollision(state, desiredX, desiredZ);
}

/**
 * Avanza un paso fijo (SIM_DT) la simulación determinista del jugador. Misma función en cliente y servidor.
 * @param {ReturnType<typeof createPlayerKinematicState>} state estado mutable
 * @param {{ seq?: number, buttons?: number, moveX?: number, moveZ?: number, yaw?: number, pitch?: number, equipped?: string }} input
 * @param {number} dt segundos (SIM_DT)
 * @param {import('../mapGen.js').CocoraMap} map
 * @param {{ eventsOut?: ReturnType<typeof createStepEvents>, reloading?: boolean, vehicle?: import("./vehicleController.js").VehicleState }} [options] vehicle: el vehículo en que va (estado VEHICLE)
 * @returns {ReturnType<typeof createStepEvents>} eventos del paso
 */
export function stepPlayer(state, input, dt, map, options = {}) {
  const ev = options.eventsOut ? resetStepEvents(options.eventsOut) : createStepEvents();
  if (!state || !map || !(dt > 0)) return ev;

  state.vx = Number.isFinite(state.vx) ? state.vx : 0;
  state.vz = Number.isFinite(state.vz) ? state.vz : 0;
  state.vy = Number.isFinite(state.vy) ? state.vy : 0;
  state.walkPhase = Number.isFinite(state.walkPhase) ? state.walkPhase : 0;
  state.slideCooldownTimer = Math.max(0, (state.slideCooldownTimer || 0) - dt);

  if (typeof input?.yaw === 'number' && Number.isFinite(input.yaw)) {
    state.yaw = input.yaw;
  }
  if (typeof input?.pitch === 'number' && Number.isFinite(input.pitch)) {
    state.pitch = Math.max(-1.45, Math.min(1.45, input.pitch));
  }
  if (typeof input?.equipped === 'string') {
    state.equipped = input.equipped;
  }

  let buttons = input?.buttons >>> 0;
  // Arma emplazada (mortero, tatuco): con el arma en mano, en el suelo y el clic derecho (ADS) mantenido el jugador se
  // arrodilla y planta el arma; mientras dure no se mueve, no salta ni derrapa. deployTimer cuenta el montaje: el
  // servidor no deja disparar hasta completarlo (DEPLOY_CONFIG.setupSec).
  const deploying =
    Boolean(buttons & PLAYER_INPUT_BUTTONS.ADS) &&
    Boolean(WEAPONS[state.equipped]?.deploy) &&
    state.state === PLAYER_STATE.GROUND &&
    Boolean(state.onGround) &&
    !state.isSwimming &&
    !state.isSliding &&
    !state.isVaulting;
  state.deployTimer = deploying ? Math.min(DEPLOY_CONFIG.setupSec, (state.deployTimer || 0) + dt) : 0;
  // Abatido (shared/downed.js): siempre cuerpo a tierra; solo puede arrastrarse
  if (state.downed) {
    buttons &= ~(PLAYER_INPUT_BUTTONS.JUMP | PLAYER_INPUT_BUTTONS.SLIDE | PLAYER_INPUT_BUTTONS.SPRINT | PLAYER_INPUT_BUTTONS.CROUCH | PLAYER_INPUT_BUTTONS.PRONE | PLAYER_INPUT_BUTTONS.ADS);
    state.isProne = true;
    state.isCrouching = false;
    state.isSliding = false;
  }
  if (deploying) {
    buttons &= ~(PLAYER_INPUT_BUTTONS.JUMP | PLAYER_INPUT_BUTTONS.SLIDE | PLAYER_INPUT_BUTTONS.SPRINT | PLAYER_INPUT_BUTTONS.CROUCH | PLAYER_INPUT_BUTTONS.PARACHUTE | PLAYER_INPUT_BUTTONS.PRONE);
    state.isProne = false; // el arma emplazada se maneja arrodillado
  }
  const jumpHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.JUMP);
  const jumpJustPressed = jumpHeld && !state.prevJumpHeld;
  const crouchHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.CROUCH);
  const crouchJustPressed = crouchHeld && !state.prevCrouchHeld;
  const slideHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.SLIDE);
  const slideJustPressed = slideHeld && !state.prevSlideHeld;
  const proneHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.PRONE);
  const proneJustPressed = proneHeld && !state.prevProneHeld;
  const sprintHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.SPRINT);
  const adsHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.ADS);
  // Paracaídas: solo cuenta el instante de pulsar (mantener la tecla no lo abre y cierra en bucle)
  const parachuteHeld = Boolean(buttons & PLAYER_INPUT_BUTTONS.PARACHUTE);
  const parachutePressed = (parachuteHeld && !state.prevParachuteHeld) || jumpJustPressed;
  state.prevParachuteHeld = parachuteHeld;
  if (state.parachuteToggleCooldown > 0) state.parachuteToggleCooldown = Math.max(0, state.parachuteToggleCooldown - dt);
  const canToggleChute = !(state.parachuteToggleCooldown > 0);

  state.prevJumpHeld = jumpHeld;
  state.prevCrouchHeld = crouchHeld;
  state.prevSlideHeld = slideHeld;
  state.prevProneHeld = proneHeld;
  if (state.proneLockTimer > 0) state.proneLockTimer = Math.max(0, state.proneLockTimer - dt);
  // Cuerpo a tierra solo en suelo firme: el avión, la caída libre o el agua lo cancelan
  if (state.isProne && (state.state !== PLAYER_STATE.GROUND || state.isSwimming)) state.isProne = false;

  if (state.state === PLAYER_STATE.PLANE || state.state === PLAYER_STATE.LOBBY || state.state === PLAYER_STATE.DEAD || state.state === PLAYER_STATE.SPECTATING) {
    return ev;
  }

  // En un vehículo: el conductor lo mueve con sus entradas (shared/physics/vehicleController.js); todos van en su
  // asiento, sin saltar, agacharse ni deslizarse
  if (state.state === PLAYER_STATE.VEHICLE) {
    const veh = options.vehicle;
    if (!veh) return ev;
    const type = VEHICLE_TYPES[veh.type];
    if (state.seat === 0) stepVehicle(veh, input, dt, map, ev.vehicle);
    seatWorldPos(veh, type, state.seat, state);
    state.y -= SEATED_FEET_BELOW_SEAT;
    state.vx = veh.vx;
    state.vy = veh.vy;
    state.vz = veh.vz;
    state.onGround = true;
    state.isCrouching = false;
    state.isProne = false;
    state.isSliding = false;
    state.isSwimming = false;
    state.isVaulting = false;
    state.moveMode = MOVE_MODE.VEHICLE;
    return ev;
  }

  // Dirección de movimiento deseada en el plano horizontal (espacio mundo)
  let wishX = !deploying && Number.isFinite(input?.moveX) ? input.moveX : 0;
  let wishZ = !deploying && Number.isFinite(input?.moveZ) ? input.moveZ : 0;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1e-5) {
    wishX /= wishLen;
    wishZ /= wishLen;
  } else {
    wishX = 0;
    wishZ = 0;
  }

  // Cuerpo a tierra + correr hacia algún lado: se levanta para correr (si hay sitio sobre la cabeza)
  if (state.isProne && sprintHeld && wishLen > 0 && !adsHeld && state.onGround && state.proneLockTimer <= 0) leaveProne(map, state);
  const sprinting = sprintHeld && !adsHeld && !options.reloading && !state.isSliding && !state.isProne;
  if (sprinting && state.isCrouching) {
    if (hasCapsuleClearance(map, state.x, state.y, state.z, PLAYER_RADIUS, PLAYER_HEIGHT)) {
      state.isCrouching = false;
    }
  }

  // ==================== 1. CAÍDA LIBRE Y PARACAÍDAS ====================
  if (state.state === PLAYER_STATE.SKYDIVING || state.state === PLAYER_STATE.PARACHUTING) {
    if (state.isSliding) {
      state.isSliding = false;
      state.slideTimer = 0;
      ev.slideEnded = true;
    }
    state.isCrouching = false;

    const floorY = map.getFloorBelowY(state.x, state.y, state.z);
    state.currentGroundClearance = Math.max(0, state.y - floorY);

    if (state.state === PLAYER_STATE.SKYDIVING && parachutePressed && canToggleChute && state.currentGroundClearance >= PARACHUTE_CONFIG.minClearanceToOpen) {
      state.state = PLAYER_STATE.PARACHUTING;
      state.airPeakY = state.y;
      state.parachuteToggleCooldown = PARACHUTE_CONFIG.toggleCooldownSec;
      ev.parachuteOpened = true;
    } else if (
      state.state === PLAYER_STATE.PARACHUTING &&
      parachutePressed &&
      canToggleChute &&
      state.currentGroundClearance >= PARACHUTE_CONFIG.minClearanceToClose
    ) {
      // Cerrar la vela: vuelve a caída libre (se puede abrir otra vez; a baja altura se abre sola)
      state.state = PLAYER_STATE.SKYDIVING;
      state.airPeakY = state.y;
      state.parachuteToggleCooldown = PARACHUTE_CONFIG.toggleCooldownSec;
      ev.parachuteClosed = true;
    }

    state.airMomentumX = (state.airMomentumX || 0) * Math.exp(-1.9 * dt);
    state.airMomentumZ = (state.airMomentumZ || 0) * Math.exp(-1.9 * dt);

    const baseHSpeed =
      state.state === PLAYER_STATE.SKYDIVING
        ? PARACHUTE_CONFIG.freefallHorizontalSpeed
        : PARACHUTE_CONFIG.canopyHorizontalSpeed;
    // En caída libre: mirar al horizonte/arriba maximiza el planeo horizontal; mirar en picada concentra la caída vertical
    let pitchHorizScale = 1.0;
    if (state.state === PLAYER_STATE.SKYDIVING) {
      if (state.pitch < -0.25) {
        const diveT = Math.min(1, (-state.pitch - 0.25) / 0.95);
        pitchHorizScale = 1.0 - 0.42 * diveT;
      } else if (state.pitch > -0.1) {
        pitchHorizScale = 1.0 + 0.06 * Math.min(1, (state.pitch + 0.1) / 0.45);
      }
    }
    const hSpeed = baseHSpeed * pitchHorizScale;

    let targetDescent = computeTargetDescentSpeed(
      state.jumpStartAltitude || PARACHUTE_CONFIG.planeHeightAboveValley,
      state.state,
      state.pitch,
      PARACHUTE_CONFIG
    );
    if (state.state === PLAYER_STATE.SKYDIVING && wishLen > 0) {
      const fwdAlign = wishX * Math.sin(state.yaw || 0) + wishZ * Math.cos(state.yaw || 0);
      if (fwdAlign > 0.2 && state.pitch < 0.05) {
        // Impulsar con W hacia adelante/abajo refuerza la velocidad de picada
        const wBoost = 1.4 * fwdAlign * Math.min(1, (-state.pitch + 0.15) / 0.55);
        targetDescent = Math.min(PARACHUTE_CONFIG.freefallMaxSpeed + PARACHUTE_CONFIG.freefallDiveBonus, targetDescent + wBoost);
      } else if (fwdAlign < -0.2) {
        // Frenar con S estabiliza el planeo horizontal reduciendo la caída vertical
        targetDescent = Math.max(13.2, targetDescent + 1.4 * fwdAlign);
      }
    }

    let descent = state.currentDescentSpeed || PARACHUTE_CONFIG.freefallInitialSpeed;
    if (state.state === PLAYER_STATE.PARACHUTING && descent > targetDescent) {
      descent = Math.max(targetDescent, descent - PARACHUTE_CONFIG.canopyOpenDecel * dt);
    } else if (descent < targetDescent) {
      const ratio = descent / Math.max(1, targetDescent);
      const aeroAccel = PARACHUTE_CONFIG.freefallGravityAccel * Math.max(0.25, 1 - ratio * ratio * 0.72);
      descent = Math.min(targetDescent, descent + aeroAccel * dt);
    } else {
      descent = dampScalar(descent, targetDescent, 5.0, dt);
    }
    state.currentDescentSpeed = descent;

    const prevX = state.x;
    const prevZ = state.z;
    let targetAirVx;
    let targetAirVz;
    if (wishLen > 0) {
      targetAirVx = wishX * hSpeed + state.airMomentumX;
      targetAirVz = wishZ * hSpeed + state.airMomentumZ;
    } else {
      // Sin pulsar teclas: planea suavemente hacia la dirección donde mira la cámara (menos avance si cae en picada)
      const autoRatio =
        state.state === PLAYER_STATE.SKYDIVING
          ? (PARACHUTE_CONFIG.freefallAutoGlideRatio ?? 0.38) * Math.max(0.16, Math.cos(state.pitch || 0))
          : (PARACHUTE_CONFIG.canopyAutoGlideRatio ?? 0.25);
      const autoSpeed = baseHSpeed * autoRatio;
      targetAirVx = Math.sin(state.yaw || 0) * autoSpeed + state.airMomentumX;
      targetAirVz = Math.cos(state.yaw || 0) * autoSpeed + state.airMomentumZ;
    }
    const airVx = dampScalar(state.vx || 0, targetAirVx, 10.0, dt);
    const airVz = dampScalar(state.vz || 0, targetAirVz, 10.0, dt);
    stepCharacterPhysics(map, state, airVx, airVz, dt, 0, PLAYER_RADIUS, PLAYER_HEIGHT);
    state.vx = airVx;
    state.vz = airVz;
    state.vy = -descent;
    state.y += state.vy * dt;
    ev.movedHorizDist = Math.hypot(state.x - prevX, state.z - prevZ);

    if (state.state === PLAYER_STATE.SKYDIVING && state.y - floorY <= PARACHUTE_CONFIG.autoDeployHeight) {
      state.state = PLAYER_STATE.PARACHUTING;
      state.airPeakY = state.y;
      ev.parachuteOpened = true;
    }

    const wasUnprotectedSkydive = state.state === PLAYER_STATE.SKYDIVING;
    const wasParachuting = state.state === PLAYER_STATE.PARACHUTING;
    if (wasUnprotectedSkydive) {
      state.airPeakY = Math.max(state.airPeakY ?? state.y, state.y);
    } else {
      state.airPeakY = state.y;
    }

    const updatedFloorY = map.getFloorBelowY(state.x, state.y + 0.7, state.z);
    const splashWaterDepth = getWaterDepthAt(map, state.x, state.z);
    if (splashWaterDepth > SWIM_CONFIG.swimDepth && state.y <= WATER_LEVEL + 0.20) {
      const floatY = getSwimFloatY(map, state.x, state.z);
      ev.landed = true;
      ev.fromParachute = wasParachuting;
      ev.landedInDeepWater = true;
      ev.enteredWater = true;
      ev.waterDepth = splashWaterDepth;
      ev.landingImpactSpeed = descent;
      ev.fallDistance = Math.max(0, (state.airPeakY ?? state.y) - floatY);
      ev.wasUnprotectedSkydive = wasUnprotectedSkydive;
      state.y = floatY;
      state.vy = 0;
      state.vx = 0;
      state.vz = 0;
      state.currentDescentSpeed = 0;
      state.airMomentumX = 0;
      state.airMomentumZ = 0;
      state.onGround = true;
      state.isSwimming = true;
      state.state = PLAYER_STATE.GROUND;
      state.moveMode = MOVE_MODE.SWIM_IDLE;
      state.airPeakY = state.y;
    } else if (state.y <= updatedFloorY + 0.12) {
      ev.landed = true;
      ev.fromParachute = wasParachuting;
      ev.waterDepth = splashWaterDepth;
      ev.landingImpactSpeed = descent;
      ev.fallDistance = Math.max(0, (state.airPeakY ?? state.y) - updatedFloorY);
      ev.wasUnprotectedSkydive = wasUnprotectedSkydive;
      state.y = updatedFloorY;
      state.vy = 0;
      state.vx *= 0.5;
      state.vz *= 0.5;
      state.currentDescentSpeed = 0;
      state.airMomentumX = 0;
      state.airMomentumZ = 0;
      state.onGround = true;
      state.state = PLAYER_STATE.GROUND;
      state.airPeakY = updatedFloorY;
      state.moveMode = MOVE_MODE.FALL;
    } else {
      state.moveMode = MOVE_MODE.FALL;
    }

    const minG = map.getTerrainHeightAt ? map.getTerrainHeightAt(state.x, state.z) : map.getGroundHeightAt(state.x, state.z, state.y);
    if (state.y < minG) state.y = minG;
    return ev;
  }

  // ==================== 2. ESTADO EN TIERRA / AIRE CORTO / AGUA ====================
  const wasOnGround = Boolean(state.onGround);
  const preVy = state.vy;
  const prevX = state.x;
  const prevY = state.y;
  const prevZ = state.z;

  // Ventanas de Coyote Time (~100 ms tras dejar borde) y Jump Buffering (~120 ms antes de tocar suelo)
  if (wasOnGround) {
    state.coyoteTimer = MOVEMENT_CONFIG.coyoteTimeSec;
  } else {
    state.coyoteTimer = Math.max(0, (state.coyoteTimer || 0) - dt);
  }
  if (jumpJustPressed) {
    state.jumpBufferTimer = MOVEMENT_CONFIG.jumpBufferTimeSec;
  } else {
    state.jumpBufferTimer = Math.max(0, (state.jumpBufferTimer || 0) - dt);
  }

  const swimmingNow = !state.isVaulting && isSwimmingAt(map, state.x, state.y, state.z);
  if (swimmingNow) {
    if (!state.isSwimming) {
      state.isSwimming = true;
      if (state.isSliding) {
        state.isSliding = false;
        state.slideTimer = 0;
        ev.slideEnded = true;
      }
      state.isCrouching = false;
      state.isProne = false;
      state.isDiving = false;
      if (state.isHealing) ev.cancelHeal = true;
      ev.enteredWater = true;
      ev.landingImpactSpeed = Math.abs(preVy);
    }

    const swimTargetSpeed = sprinting ? SWIM_CONFIG.swimSprintSpeed : SWIM_CONFIG.swimSpeed;
    applyGroundFriction(state, dt, MOVEMENT_CONFIG);
    accelerateHorizontal(state, wishX, wishZ, swimTargetSpeed, MOVEMENT_CONFIG.groundAccel * 0.65, dt);

    stepCharacterPhysics(map, state, state.vx, state.vz, dt, 0, PLAYER_RADIUS, PLAYER_HEIGHT);
    const targetFloatY = getSwimFloatY(map, state.x, state.z);
    // Bucear (mantener agacharse): baja hasta el lecho o maxDiveDepth bajo la flotación; al soltar sube a la superficie.
    // Con la cabeza bajo el agua se gasta el aliento (server/room/swimming.js)
    if (crouchHeld) {
      const bed = map.getFloorBelowY(state.x, WATER_LEVEL, state.z) + 0.05;
      const diveFloor = Math.min(targetFloatY, Math.max(bed, targetFloatY - SWIM_CONFIG.maxDiveDepth));
      state.y = Math.max(diveFloor, state.y - SWIM_CONFIG.diveSpeed * dt);
    } else if (state.y < targetFloatY - 0.25) {
      state.y = Math.min(targetFloatY, state.y + SWIM_CONFIG.surfaceSpeed * dt);
    } else {
      state.y = dampScalar(state.y, targetFloatY, 6, dt);
    }
    state.vy = 0;
    state.onGround = true;
    state.airPeakY = state.y;
    state.currentGroundClearance = 0;

    const moved = Math.hypot(state.x - prevX, state.z - prevZ);
    ev.movedHorizDist = moved;
    if (moved > 0.004 * (dt / (1 / 60))) {
      state.walkPhase += dt * (sprinting ? 7.5 : 5.2);
      state.moveMode = sprinting ? MOVE_MODE.SWIM_FAST : MOVE_MODE.SWIM;
    } else {
      state.moveMode = MOVE_MODE.SWIM_IDLE;
    }

    const minG = map.getTerrainHeightAt ? map.getTerrainHeightAt(state.x, state.z) : map.getGroundHeightAt(state.x, state.z, state.y);
    if (state.y < minG) state.y = minG;
    return ev;
  } else if (state.isSwimming) {
    state.isSwimming = false;
    ev.exitedWater = true;
  }

  // Activación de slide en carrera o alternancia de postura agachada
  if (state.onGround && !state.isVaulting) {
    const curHorizSpeed = Math.hypot(state.vx, state.vz);
    const fwdX = Math.sin(state.yaw);
    const fwdZ = Math.cos(state.yaw);
    const velDirX = curHorizSpeed > 0.1 ? state.vx / curHorizSpeed : fwdX;
    const velDirZ = curHorizSpeed > 0.1 ? state.vz / curHorizSpeed : fwdZ;
    const forwardAlign = velDirX * fwdX + velDirZ * fwdZ;
    const wantsSlide = (slideJustPressed || (crouchJustPressed && sprintHeld)) && !state.isSliding && !state.isProne;
    let postureHandled = false;
    if (proneJustPressed && sprintHeld && !state.isProne && !state.isSliding && curHorizSpeed >= MOVEMENT_CONFIG.diveMinSpeed && forwardAlign > 0.3) {
      postureHandled = true;
      // Plancha: lanzarse de frente en la dirección de la carrera y caer cuerpo a tierra al tocar el suelo
      state.isDiving = true;
      state.isCrouching = false;
      const k = Math.max(curHorizSpeed, MOVEMENT_CONFIG.diveForwardSpeed) / Math.max(0.001, curHorizSpeed);
      state.vx *= k;
      state.vz *= k;
      state.vy = MOVEMENT_CONFIG.diveUpVelocity;
      state.onGround = false;
      state.coyoteTimer = 0;
      state.jumpBufferTimer = 0;
      state.airPeakY = state.y;
      if (state.isHealing) ev.cancelHeal = true;
      ev.diveStarted = true;
    } else if (proneJustPressed && !state.isSliding && state.proneLockTimer <= 0) {
      // X: tirarse al suelo o levantarse (de pie, o agachado si no cabe de pie)
      postureHandled = true;
      if (state.isProne) leaveProne(map, state);
      else enterProne(state);
    } else if (state.isProne && crouchJustPressed && state.proneLockTimer <= 0) {
      // C cuerpo a tierra: pasa a agachado
      postureHandled = true;
      if (hasCapsuleClearance(map, state.x, state.y, state.z, PLAYER_RADIUS, PLAYER_CROUCH_HEIGHT)) {
        state.isProne = false;
        state.isCrouching = true;
        state.proneLockTimer = MOVEMENT_CONFIG.proneTransitionSec;
      }
    }

    if (postureHandled || state.isProne) {
      // sin slide ni cambio de agachado en este paso
    } else if (
      wantsSlide &&
      state.slideCooldownTimer <= 0 &&
      curHorizSpeed >= SLIDE_FEEL_CONFIG.minEntrySpeed &&
      forwardAlign > 0.25
    ) {
      state.isCrouching = false;
      state.isSliding = true;
      state.slideTimer = SLIDE_CONFIG.durationSec;
      state.slideCooldownTimer = SLIDE_CONFIG.cooldownSec;
      state.slideSpeed = Math.min(
        SLIDE_FEEL_CONFIG.maxDownhillSpeed,
        Math.min(SLIDE_CONFIG.initialSpeed, curHorizSpeed + SLIDE_FEEL_CONFIG.impulseBonus)
      );
      state.slideDirX = velDirX;
      state.slideDirZ = velDirZ;
      state.vx = velDirX * state.slideSpeed;
      state.vz = velDirZ * state.slideSpeed;
      if (state.isHealing) ev.cancelHeal = true;
      ev.slideStarted = true;
    } else if (crouchJustPressed && !state.isSliding) {
      if (state.isCrouching) {
        if (hasCapsuleClearance(map, state.x, state.y, state.z, PLAYER_RADIUS, PLAYER_HEIGHT)) {
          state.isCrouching = false;
        }
      } else {
        state.isCrouching = true;
      }
    }
  }

  // Cuerpo a tierra: Espacio no salta, levanta al jugador
  if (state.isProne && state.jumpBufferTimer > 0) {
    if (state.proneLockTimer <= 0) leaveProne(map, state);
    state.jumpBufferTimer = 0;
  }

  // Activación de salto (suelo + coyote time + jump buffer) / vaulting / paracaídas en altura
  const canCoyoteOrGroundJump = state.onGround || state.coyoteTimer > 0;
  if (!state.isVaulting && state.jumpBufferTimer > 0 && canCoyoteOrGroundJump) {
    const fwdX = Math.sin(state.yaw);
    const fwdZ = Math.cos(state.yaw);
    const pressingForward = wishX * fwdX + wishZ * fwdZ > 0.45;
    const vaultTarget =
      state.onGround && pressingForward
        ? findVaultableObstacle(map, state.x, state.y, state.z, state.yaw)
        : null;

    if (vaultTarget) {
      if (state.isSliding) {
        state.isSliding = false;
        state.slideTimer = 0;
        ev.slideEnded = true;
      }
      state.isCrouching = false;
      if (state.isHealing) ev.cancelHeal = true;
      state.isVaulting = true;
      state.vaultTimer = 0;
      state.vaultDuration = 0.42;
      state.vaultStartX = state.x;
      state.vaultStartY = state.y;
      state.vaultStartZ = state.z;
      state.vaultEndX = vaultTarget.endX;
      state.vaultEndY = vaultTarget.endY;
      state.vaultEndZ = vaultTarget.endZ;
      state.vaultApexY = vaultTarget.apexY;
      state.vy = 0;
      state.onGround = false;
      state.coyoteTimer = 0;
      state.jumpBufferTimer = 0;
      state.moveMode = MOVE_MODE.VAULT;
      ev.vaultStarted = true;
      ev.vaultBreakWindowId = vaultTarget.breakWindowId || null;
    } else {
      if (state.isSliding) {
        state.isSliding = false;
        state.slideTimer = 0;
        ev.slideEnded = true;
      }
      state.isCrouching = false;
      if (state.isHealing) ev.cancelHeal = true;
      // Conserva el impulso horizontal (state.vx, state.vz) y consume coyote + buffer
      state.vy = MOVEMENT_CONFIG.jumpVelocity;
      state.onGround = false;
      state.coyoteTimer = 0;
      state.jumpBufferTimer = 0;
      state.airPeakY = state.y;
      ev.jumped = true;
    }
  } else if (!state.isVaulting && !state.onGround && state.coyoteTimer <= 0 && !state.isSwimming) {
    // En el aire tras saltar o caer de un sitio alto: a mano con Espacio / F, o solo si la caída es grande
    const dropSoFar = (state.airPeakY ?? state.y) - (state.y - state.currentGroundClearance);
    const manualOpen =
      (jumpJustPressed || parachutePressed) &&
      state.currentGroundClearance >= PARACHUTE_CONFIG.groundManualMinClearance &&
      dropSoFar >= PARACHUTE_CONFIG.groundManualMinDrop;
    const autoOpen =
      state.vy < -PARACHUTE_CONFIG.groundAutoOpenMinFallSpeed &&
      state.currentGroundClearance >= PARACHUTE_CONFIG.groundAutoOpenClearance;
    if (manualOpen || autoOpen) {
      state.parachuteToggleCooldown = PARACHUTE_CONFIG.toggleCooldownSec;
      const floorY = state.y - state.currentGroundClearance;
      state.jumpStartAltitude = Math.max(PARACHUTE_CONFIG.minJumpHeightRef, (state.airPeakY ?? state.y) - floorY);
      state.currentDescentSpeed = Math.max(4, -state.vy);
      state.state = PLAYER_STATE.PARACHUTING;
      state.jumpBufferTimer = 0;
      state.airPeakY = state.y;
      ev.parachuteOpened = true;
      return ev;
    }
  }

  // Vaulting cinemático sobre obstáculos
  if (state.isVaulting) {
    state.vaultTimer += dt;
    const vt = Math.min(1, state.vaultTimer / Math.max(0.1, state.vaultDuration));
    const smoothT = vt * vt * (3 - 2 * vt);
    state.x = state.vaultStartX + (state.vaultEndX - state.vaultStartX) * smoothT;
    state.z = state.vaultStartZ + (state.vaultEndZ - state.vaultStartZ) * smoothT;
    const baseLinearY = state.vaultStartY + (state.vaultEndY - state.vaultStartY) * smoothT;
    const arcLift = Math.sin(vt * Math.PI) * Math.max(0.35, state.vaultApexY - baseLinearY);
    state.y = baseLinearY + arcLift;
    state.vy = 0;
    state.vx = (state.x - prevX) / dt;
    state.vz = (state.z - prevZ) / dt;
    state.moveMode = MOVE_MODE.VAULT;
    ev.movedHorizDist = Math.hypot(state.x - prevX, state.z - prevZ);
    if (vt >= 1) {
      state.isVaulting = false;
      state.y = state.vaultEndY;
      state.onGround = true;
      state.airPeakY = state.y;
      ev.landed = true;
      ev.landingImpactSpeed = 2.8;
    }
    return ev;
  }

  // Deslizamiento dinámico (Slide): impulso en carrera, respuesta continua a pendiente y salida suave a agachado
  if (state.isSliding) {
    state.slideTimer -= dt;
    const sampleSpan = 0.75;
    const behindY = map.getGroundHeightAt(
      state.x - state.slideDirX * sampleSpan,
      state.z - state.slideDirZ * sampleSpan,
      state.y
    );
    const aheadY = map.getGroundHeightAt(
      state.x + state.slideDirX * sampleSpan,
      state.z + state.slideDirZ * sampleSpan,
      state.y
    );
    // slope > 0 cuesta abajo, slope < 0 cuesta arriba
    const slope = (behindY - aheadY) / (sampleSpan * 2);

    let netAccel = -SLIDE_FEEL_CONFIG.flatFriction;
    if (slope > 0.01) {
      netAccel += slope * (SLIDE_FEEL_CONFIG.flatFriction + SLIDE_FEEL_CONFIG.downhillAccelFactor);
      if (slope > 0.16 && state.slideTimer > 0.04) {
        state.slideTimer = Math.min(SLIDE_CONFIG.durationSec * 1.35, state.slideTimer + dt * Math.min(0.85, slope * 1.8));
      }
    } else if (slope < -0.01) {
      netAccel += slope * SLIDE_FEEL_CONFIG.uphillBrakeFactor;
    }

    state.slideSpeed = Math.max(
      0,
      Math.min(SLIDE_FEEL_CONFIG.maxDownhillSpeed, state.slideSpeed + netAccel * dt)
    );

    state.vx = state.slideDirX * state.slideSpeed;
    state.vz = state.slideDirZ * state.slideSpeed;

    integrateGroundAirMotor(
      map,
      state,
      dt,
      PLAYER_RADIUS,
      PLAYER_SLIDE_HEIGHT,
      wasOnGround,
      ev.jumped,
      ev,
      MOVEMENT_CONFIG
    );

    const postSpeed = Math.hypot(state.vx, state.vz);
    state.slideSpeed = Math.min(state.slideSpeed, postSpeed);

    if (!state.onGround) {
      state.isSliding = false;
      state.slideTimer = 0;
      ev.slideEnded = true;
    } else if (state.slideSpeed <= SLIDE_FEEL_CONFIG.exitToCrouchSpeed || state.slideTimer <= 0) {
      state.isSliding = false;
      state.slideTimer = 0;
      state.isCrouching = true;
      ev.slideEnded = true;
      ev.slideEndedToCrouch = true;
      state.moveMode = postSpeed > 0.25 ? MOVE_MODE.CROUCH_WALK : MOVE_MODE.CROUCH_IDLE;
      ev.movedHorizDist = Math.hypot(state.x - prevX, state.z - prevZ);
      return ev;
    }

    state.moveMode = MOVE_MODE.SLIDE;
    ev.movedHorizDist = Math.hypot(state.x - prevX, state.z - prevZ);
    return ev;
  }

  // Locomoción estándar en suelo o aire con aceleración y fricción progresivas
  if (state.isHealing && ((sprinting && wishLen > 0) || !state.onGround)) {
    ev.cancelHeal = true;
  }

  const wMoveMult = WEAPONS[state.equipped]?.moveSpeedMult || 1.0;
  const healMult = state.isHealing ? HEAL_CONFIG.moveSpeedMult || 0.45 : 1.0;
  // Con el escudo levantado se anda más despacio (shared/shield.js)
  const shieldMult = state.shield > 0 && !state.isProne && !state.isHealing && shieldRaisedWith(state.equipped) ? SHIELD_FRONT_SPEED : 1.0;
  const baseSpeed = state.isProne
    ? (state.downed ? DOWNED_CRAWL_SPEED : MOVEMENT_CONFIG.proneSpeed)
    : state.isCrouching
    ? MOVEMENT_CONFIG.crouchSpeed
    : sprinting
    ? MOVEMENT_CONFIG.sprintSpeed
    : MOVEMENT_CONFIG.walkSpeed;
  const wading = state.y < WATER_LEVEL - 0.4 && getWaterDepthAt(map, state.x, state.z) > 0.45;
  const wadeMult = wading ? SWIM_CONFIG.wadeSpeedMult : 1.0;
  // Mientras se tira al suelo o se levanta no avanza
  const targetSpeed = wishLen > 0 && !(state.proneLockTimer > 0) ? baseSpeed * wMoveMult * healMult * shieldMult * wadeMult : 0;
  const effH = state.isProne || state.isDiving ? PLAYER_PRONE_HEIGHT : state.isCrouching ? PLAYER_CROUCH_HEIGHT : PLAYER_HEIGHT;

  if (state.onGround) {
    applyGroundFriction(state, dt, MOVEMENT_CONFIG);
    accelerateHorizontal(state, wishX, wishZ, targetSpeed, MOVEMENT_CONFIG.groundAccel, dt);
  } else {
    // Arrastre aéreo solo sin dirección pulsada: con ella se conserva el impulso del salto (antes se perdía ~20 %
    // por salto y encadenar saltos frenaba en vez de mantener la carrera)
    if (wishLen <= 0) applyAirFriction(state, dt, MOVEMENT_CONFIG);
    const airWishCap = Math.min(targetSpeed, MOVEMENT_CONFIG.maxAirWishSpeed);
    // El strafe aéreo puede sumar velocidad (bunny hop), pero nunca por encima de bhopMaxSpeed. Una velocidad
    // mayor que ya traía (explosión, bajada en slide) no se recorta: solo se impide ganarla con el teclado.
    const preAirSpeed = Math.hypot(state.vx, state.vz);
    accelerateHorizontal(state, wishX, wishZ, airWishCap, MOVEMENT_CONFIG.airAccel, dt);
    const postAirSpeed = Math.hypot(state.vx, state.vz);
    const airCap = Math.max(preAirSpeed, MOVEMENT_CONFIG.bhopMaxSpeed);
    if (postAirSpeed > airCap) {
      const k = airCap / postAirSpeed;
      state.vx *= k;
      state.vz *= k;
    }
  }

  integrateGroundAirMotor(map, state, dt, PLAYER_RADIUS, effH, wasOnGround, ev.jumped, ev, MOVEMENT_CONFIG);

  const floorY = querySupportSurfaceY(map, state.x, state.y, state.z, PLAYER_RADIUS, 0.35);
  state.currentGroundClearance = Math.max(0, state.y - floorY);

  const moved = Math.hypot(state.x - prevX, state.z - prevZ);
  ev.movedHorizDist = moved;
  const horizSpeed = Math.hypot(state.vx, state.vz);

  if (!state.onGround) {
    state.isProne = false; // se arrastró fuera de un borde: cae de pie
    if (wasOnGround && !ev.jumped) {
      state.airPeakY = prevY;
    } else {
      state.airPeakY = Math.max(state.airPeakY ?? state.y, state.y);
    }
    state.moveMode = state.isDiving ? MOVE_MODE.DIVE : state.vy > 0.6 ? MOVE_MODE.JUMP : MOVE_MODE.FALL;
  } else {
    state.coyoteTimer = MOVEMENT_CONFIG.coyoteTimeSec;
    if (!wasOnGround && state.isDiving) {
      // Fin de la plancha: queda tumbado y el roce del suelo frena el deslizamiento
      state.isDiving = false;
      state.isProne = true;
      state.jumpBufferTimer = 0;
      ev.diveLanded = true;
    }
    if (!wasOnGround) {
      ev.landed = true;
      ev.landingImpactSpeed = Math.max(0, -preVy);
      ev.fallDistance = Math.max(0, (state.airPeakY ?? state.y) - floorY);
      ev.waterDepth = getWaterDepthAt(map, state.x, state.z);
    }
    state.airPeakY = state.y;

    // Jump Buffering: si se pulsó salto <= 120 ms antes de tocar tierra, despegar al instante
    if (!wasOnGround && state.jumpBufferTimer > 0 && !state.isProne) {
      // Salto encadenado perfecto (bunny hop): sin pasar por la fricción del suelo y con un pequeño impulso
      const hopSpeed = Math.hypot(state.vx, state.vz);
      if (hopSpeed >= MOVEMENT_CONFIG.bhopMinSpeed && hopSpeed < MOVEMENT_CONFIG.bhopMaxSpeed) {
        const k = Math.min(MOVEMENT_CONFIG.bhopPerfectBoost, MOVEMENT_CONFIG.bhopMaxSpeed / hopSpeed);
        state.vx *= k;
        state.vz *= k;
      }
      state.isCrouching = false;
      state.vy = MOVEMENT_CONFIG.jumpVelocity;
      state.onGround = false;
      state.coyoteTimer = 0;
      state.jumpBufferTimer = 0;
      ev.jumped = true;
      state.moveMode = MOVE_MODE.JUMP;
    } else if (horizSpeed > 0.25 && moved > 0.002 * (dt / (1 / 60))) {
      const speedRatio = Math.min(1.35, horizSpeed / Math.max(1, baseSpeed));
      const baseFreq = sprinting ? 13 : state.isProne ? 4 : state.isCrouching ? 7 : 9.5;
      state.walkPhase += dt * baseFreq * Math.max(0.45, speedRatio);
      state.moveMode = state.isProne
        ? MOVE_MODE.PRONE_CRAWL
        : sprinting && horizSpeed > 6.2
        ? MOVE_MODE.SPRINT
        : state.isCrouching
        ? MOVE_MODE.CROUCH_WALK
        : MOVE_MODE.WALK;
    } else if (deploying) {
      state.moveMode = MOVE_MODE.DEPLOYED;
    } else {
      state.moveMode = state.isProne ? MOVE_MODE.PRONE_IDLE : state.isCrouching ? MOVE_MODE.CROUCH_IDLE : MOVE_MODE.IDLE;
    }
  }

  const minG = map.getTerrainHeightAt ? map.getTerrainHeightAt(state.x, state.z) : map.getGroundHeightAt(state.x, state.z, state.y);
  if (state.y < minG) state.y = minG;

  return ev;
}
