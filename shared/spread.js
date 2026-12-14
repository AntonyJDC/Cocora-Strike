// shared/spread.js
// Puntería de los jugadores: ancho del cono en el que cae cada bala (rad; la bala se desvía como mucho la mitad a cada lado).
// Quieto, cada arma tiene el suyo (WEAPONS.spread). Moverse, saltar o deslizarse lo abre; agachado y cuerpo a tierra lo
// cierran; apuntar con la mira lo cierra mucho. Lo usan el cliente (cada disparo y la cruz de la pantalla) y el servidor
// (los perdigones de la escopeta, que los reparte él).
// @ts-check
import { MOVEMENT_CONFIG } from './config.js';

/** Lo que se abre (rad) andando a la velocidad normal; corriendo, en proporción. */
const MOVE_ADD = 0.016;
/** Por debajo de esta velocidad (m/s) cuenta como quieto. */
const STILL_SPEED = 0.8;
const AIR_ADD = 0.05;
const SLIDE_ADD = 0.016;
/** Cuánto se nota moverse con cada arma: las cortas y ligeras se manejan bien; las largas y pesadas, no. */
const HANDLING = Object.freeze(/** @type {Record<string, number>} */ ({
  pistol: 0.8, revolver: 1, shotgun: 0.5, smg: 0.55, assault_rifle: 1, rifle: 1.15, sniper: 2.2, lmg_m60: 1.4, hmg_m2: 1.6
}));
/** Con la mira puesta, parte del desvío por moverse que queda (el francotirador se bambolea más). */
const ADS_MOVE = 0.25;
const ADS_MOVE_SNIPER = 0.4;
/** De más sin usar la mira (rad): un francotirador de cadera solo sirve a quemarropa. */
const HIP_ADD = Object.freeze(/** @type {Record<string, number>} */ ({ sniper: 0.05 }));
const CROUCH_MULT = 0.8;
const PRONE_MULT = 0.6;

/**
 * @param {string} weapon
 * @param {{ spread?: number, throwable?: boolean, projectile?: string }} spec
 * @param {{ ads?: boolean, scoped?: boolean, speed?: number, airborne?: boolean, sliding?: boolean, crouching?: boolean, prone?: boolean }} s
 *   scoped: francotirador con su óptica; speed: m/s en horizontal
 * @returns {number} ancho del cono (rad)
 */
export function shotSpread(weapon, spec, s) {
  const base = (spec.spread || 0) * (s.ads ? (s.scoped ? 0.08 : 0.35) : 1);
  const hand = HANDLING[weapon];
  if (!hand) return base; // machete, lanzadores y lanzables: van adonde se apunta
  const stance = s.prone ? PRONE_MULT : s.crouching && !s.sliding ? CROUCH_MULT : 1;
  const speed = Math.max(0, (s.speed || 0) - STILL_SPEED) / (MOVEMENT_CONFIG.walkSpeed - STILL_SPEED);
  let add = s.airborne ? AIR_ADD : s.sliding ? SLIDE_ADD : MOVE_ADD * Math.min(1.6, speed);
  add *= hand * (s.ads ? (s.scoped ? ADS_MOVE_SNIPER : ADS_MOVE) : 1);
  if (!s.ads) add += HIP_ADD[weapon] || 0;
  return (base + add) * stance;
}
