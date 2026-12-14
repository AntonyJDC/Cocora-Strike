// shared/physics/reconcile.js
// Reconciliación de la predicción del cliente con el snapshot autoritativo del servidor (módulo puro: se prueba
// en Node). El cliente re-simula los pasos aún no confirmados partiendo del estado del servidor en `lastSeq`.
//
// El snapshot solo trae lo observable (posición, velocidades, flags de postura...). Los temporizadores internos de
// la simulación (slide, enfriamiento, coyote time, vault, memoria de botones pulsados...) NO viajan por red, así
// que hay que reconstruirlos tal y como estaban en el paso `lastSeq`: para eso cada paso predicho guarda una copia
// de ellos (`step.carry`). Usar los valores ACTUALES del cliente (los de después de todos los pasos pendientes)
// rompía el deslizamiento: el enfriamiento ya estaba activo, la re-simulación no podía iniciar el slide, el
// resultado quedaba metros atrás y el cliente era devuelto al punto de inicio en cada snapshot ("se queda pegado").
// @ts-check

import { SIM_DT, PLAYER_STATE, MOVE_MODE } from '../config.js';
import { stepPlayer } from './playerController.js';
import { VEHICLE_CARRY_FIELDS } from './vehicleController.js';

/** Estado interno de la simulación que no viaja en el snapshot y debe arrastrarse entre pasos. */
export const PREDICTION_CARRY_FIELDS = Object.freeze([
  'isVaulting', 'coyoteTimer', 'jumpBufferTimer', 'prevJumpHeld', 'prevCrouchHeld', 'prevSlideHeld', 'prevProneHeld',
  'slideTimer', 'slideCooldownTimer', 'slideSpeed', 'slideDirX', 'slideDirZ',
  'vaultTimer', 'vaultDuration', 'vaultStartX', 'vaultStartY', 'vaultStartZ', 'vaultEndX', 'vaultEndY',
  'vaultEndZ', 'vaultApexY', 'currentDescentSpeed', 'airMomentumX', 'airMomentumZ', 'airPeakY',
  'currentGroundClearance', 'prevParachuteHeld', 'parachuteToggleCooldown', 'deployTimer',
  'isProne', 'proneLockTimer'
]);

/**
 * Copia el estado interno de `src` (justo después de simular un paso) para poder retomarlo al reconciliar.
 * @param {Record<string, any>} src
 * @returns {Record<string, any>}
 */
export function capturePredictionCarry(src, vehicle = null) {
  const out = {};
  for (const k of PREDICTION_CARRY_FIELDS) out[k] = src[k];
  // Conduciendo: también los campos internos del vehículo (dirección, turbo, giro...)
  if (vehicle) {
    const vc = {};
    for (const k of VEHICLE_CARRY_FIELDS) vc[k] = vehicle[k];
    out.vehicleCarry = vc;
  }
  return out;
}

/**
 * Re-simula `unackedSteps` desde el snapshot del servidor y deja el resultado en `probe`.
 * @param {Record<string, any>} probe objeto reutilizable (sin asignaciones por llamada)
 * @param {Record<string, any>} snap snapshot del jugador local (x, y, z, vx, vy, vz, flags, lastSeq...)
 * @param {Record<string, any> | null} carry estado interno en `lastSeq` (de `capturePredictionCarry`)
 * @param {Record<string, any>} fallback jugador local: valores de respaldo si falta algo
 * @param {Array<Record<string, any>>} unackedSteps pasos con seq > lastSeq, en orden
 * @param {any} map
 * @param {{ reloading?: boolean, eventsOut?: any, vehicleSnap?: Record<string, any> | null, vehicle?: any }} [options] vehicleSnap:
 *   el vehículo que conduce, tal como llegó en el snapshot (se re-simula con él y queda en probe.vehicle)
 * @returns {Record<string, any>} probe
 */
export function resimulateFromServer(probe, snap, carry, fallback, unackedSteps, map, options = {}) {
  probe.x = snap.x;
  probe.y = snap.y;
  probe.z = snap.z;
  probe.vx = snap.vx ?? fallback.vx;
  probe.vz = snap.vz ?? fallback.vz;
  probe.vy = snap.vy ?? fallback.vy;
  probe.yaw = snap.yaw ?? fallback.yaw;
  probe.pitch = snap.pitch ?? fallback.pitch;
  probe.onGround = Boolean(snap.onGround);
  probe.state = snap.state || fallback.state;
  probe.moveMode = snap.moveMode || fallback.moveMode;
  probe.walkPhase = snap.animWalk ?? fallback.walkPhase;
  probe.isSliding = Boolean(snap.isSliding);
  probe.isCrouching = Boolean(snap.isCrouching);
  // La plancha viaja en moveMode ('dive'); cuerpo a tierra se deduce más abajo
  probe.isDiving = probe.moveMode === MOVE_MODE.DIVE;
  probe.isSwimming = Boolean(snap.isSwimming);
  probe.isHealing = Boolean(snap.isHealing);
  probe.downed = snap.downed || 0;
  probe.equipped = snap.equipped || fallback.equipped;
  probe.jumpStartAltitude = snap.jumpAltitude || fallback.jumpStartAltitude;

  const src = carry || fallback;
  for (const k of PREDICTION_CARRY_FIELDS) probe[k] = src[k];
  // Valores por defecto coherentes con createPlayerKinematicState si el origen no los tiene
  probe.coyoteTimer ||= 0;
  probe.jumpBufferTimer ||= 0;
  probe.slideTimer ||= 0;
  probe.deployTimer ||= 0;
  probe.slideCooldownTimer ||= 0;
  probe.slideSpeed ||= 0;
  if (!probe.slideDirX && !probe.slideDirZ) probe.slideDirZ = 1;
  probe.vaultDuration ||= 0.42;
  probe.airPeakY ??= probe.y;
  probe.isVaulting = Boolean(probe.isVaulting);
  probe.prevJumpHeld = Boolean(probe.prevJumpHeld);
  probe.prevCrouchHeld = Boolean(probe.prevCrouchHeld);
  probe.prevSlideHeld = Boolean(probe.prevSlideHeld);
  probe.prevProneHeld = Boolean(probe.prevProneHeld);
  probe.prevParachuteHeld = Boolean(probe.prevParachuteHeld);
  probe.parachuteToggleCooldown ||= 0;
  // Cuerpo a tierra: el snapshot no trae el flag, pero el modo de movimiento del servidor lo delata
  if (typeof snap.moveMode === 'string' && snap.state === PLAYER_STATE.GROUND && snap.onGround) {
    probe.isProne = snap.moveMode === MOVE_MODE.PRONE_IDLE || snap.moveMode === MOVE_MODE.PRONE_CRAWL;
  } else {
    probe.isProne = Boolean(probe.isProne);
  }
  probe.proneLockTimer ||= 0;

  probe.seat = snap.seat ?? fallback.seat;
  probe.vehicleId = snap.vehicleId ?? fallback.vehicleId;
  let stepOptions = options;
  if (options.vehicleSnap) {
    // Copia reutilizable del vehículo del servidor + sus campos internos en lastSeq
    const veh = (probe.vehicle ??= {});
    Object.assign(veh, options.vehicleSnap);
    // Los campos internos (giro, turbo, enderezado) no viajan en la fila: los del paso confirmado; si ese paso fue
    // caminando (recién subido), los de la predicción actual o 0
    const vc = carry?.vehicleCarry ?? fallback.vehiclePred ?? null;
    for (const k of VEHICLE_CARRY_FIELDS) {
      const v = vc ? vc[k] : veh[k];
      veh[k] = Number.isFinite(v) ? v : 0;
    }
    stepOptions = probe._vehicleStepOptions ??= {};
    Object.assign(stepOptions, options);
    stepOptions.vehicle = veh;
  }
  for (let i = 0; i < unackedSteps.length; i++) {
    stepPlayer(probe, unackedSteps[i], SIM_DT, map, stepOptions);
  }
  return probe;
}
