// shared/shield.js
// Escudo antidisturbios (botín): se recoge del suelo y aguanta SHIELD_MAX de daño antes de romperse.
//   - Con pistola, revólver o el machete en la mano va LEVANTADO al frente: para las balas y los machetazos que llegan
//     de delante (cabeza incluida, tiene visor). De pie, las piernas quedan al aire; agachado se cubre entero. Con él
//     levantado solo se usan esas armas y se anda un 15 % más despacio.
//   - Con un arma de dos manos (o las bombas) va colgado A LA ESPALDA: cubre el tronco de lo que llega por detrás (no la cabeza ni las
//     piernas). También cuando
//     la izquierda no puede sostenerlo: cuerpo a tierra, nadando, curándose, reanimando, bailando o con el mando del dron.
//   - En un vehículo, cayendo o con el paracaídas no se lleva puesto: ni se ve ni cubre (shieldPoseOf).
//   - Las balas de gran calibre (francotirador y .50) lo gastan el doble.
//   - Las explosiones, el fuego, los atropellos, los animales, la tormenta y las caídas no los para; una explosión que
//     llega por su lado, además, lo gasta.
// Lo usan el servidor (daño, recolección) y el cliente (modelo en el brazo o la espalda y barra del HUD).
// @ts-check
import { isBulletSource } from './armor.js';
import { PLAYER_STATE } from './config.js';
import { ONE_HAND_WEAPON_IDS } from './weaponGroups.js';

/** Aguante del escudo nuevo. */
export const SHIELD_MAX = 150;
/** Cuánto lo gasta cada punto de daño de estas armas (las demás, 1). */
const SHIELD_WEAR = Object.freeze({ sniper: 2, hmg_m2: 2 });
/** @param {string|null|undefined} source */
export const shieldWearOf = (source) => /** @type {Record<string, number>} */ (SHIELD_WEAR)[source || ''] || 1;
/** Levantado pesa: multiplica la velocidad al andar y correr. */
export const SHIELD_FRONT_SPEED = 0.85;
/** Medio ángulo (rad) que cubre levantado al frente (unos 70° a cada lado). */
export const SHIELD_FRONT_HALF_ANGLE = (70 * Math.PI) / 180;
/** Medio ángulo (rad) que cubre colgado a la espalda. */
export const SHIELD_BACK_HALF_ANGLE = (55 * Math.PI) / 180;

/** ¿Con esta arma en la mano el escudo va levantado al frente? (pistola, revólver o machete) */
export function shieldRaisedWith(equipped) {
  return equipped === 'fists' || equipped === 'melee' || ONE_HAND_WEAPON_IDS.includes(/** @type {any} */ (equipped));
}

/**
 * Dónde lleva el escudo: 'front' (levantado), 'back' (a la espalda) o 'none' (guardado). La misma regla para lo que se
 * dibuja (client shieldProp.js, HUD) y para lo que cubre (server combat.damagePlayer).
 * @param {{ equipped?: string, state?: string, prone?: boolean, swimming?: boolean, healing?: boolean, reviving?: boolean,
 *   emote?: boolean, drone?: boolean }} s
 * @returns {'front' | 'back' | 'none'}
 */
export function shieldPoseOf(s) {
  if (s.state !== undefined && s.state !== PLAYER_STATE.GROUND && s.state !== PLAYER_STATE.SWIMMING) return 'none';
  const busy = s.prone || s.swimming || s.state === PLAYER_STATE.SWIMMING || s.healing || s.reviving || s.emote || s.drone;
  return !busy && shieldRaisedWith(s.equipped) ? 'front' : 'back';
}

/**
 * ¿Tapa esa parte del cuerpo? (shared/hitbox.js; null = no se sabe: cuerpo)
 * @param {'front' | 'back' | 'none'} pose
 * @param {string | null | undefined} zone
 * @param {boolean} [low] agachado o deslizándose: detrás de él caben también las piernas
 */
export function shieldCoversZone(pose, zone, low = false) {
  if (pose === 'none') return false;
  if (pose === 'back') return zone !== 'head' && zone !== 'leg';
  return low || zone !== 'leg';
}

/** ¿El escudo para este tipo de daño? (balas y armas blancas) */
export function shieldStopsSource(source) {
  return source === 'fists' || source === 'melee' || isBulletSource(source);
}

/**
 * ¿El escudo de `p` queda entre él y un golpe que viene desde (fromX, fromZ)? Adelante es (sin yaw, cos yaw).
 * @param {{ x: number, z: number, yaw?: number, equipped?: string }} p
 * @param {number} fromX
 * @param {number} fromZ
 * @param {'front' | 'back' | 'none'} [pose] shieldPoseOf (sin dar, según el arma)
 */
export function shieldCovers(p, fromX, fromZ, pose = shieldPoseOf({ equipped: p.equipped })) {
  if (pose === 'none') return false;
  const dx = fromX - p.x;
  const dz = fromZ - p.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-3) return false;
  const yaw = p.yaw || 0;
  const cosToFront = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / len;
  if (pose === 'front') return cosToFront >= Math.cos(SHIELD_FRONT_HALF_ANGLE);
  return -cosToFront >= Math.cos(SHIELD_BACK_HALF_ANGLE);
}

/**
 * Reparte un golpe entre el escudo y lo demás (blindaje y salud). Si el escudo se rompe, lo que sobra pasa.
 * @param {number} shield aguante actual
 * @param {number} amount daño del golpe
 * @param {boolean} covered si el golpe llega por el lado del escudo (shieldCovers) y es de un tipo que para
 * @param {number} [wear] lo que gasta cada punto parado (shieldWearOf)
 * @returns {{ shield: number, damage: number, absorbed: number, broke: boolean }}
 */
export function absorbWithShield(shield, amount, covered, wear = 1) {
  const current = Math.max(0, Number(shield) || 0);
  if (!covered || current <= 0 || amount <= 0) return { shield: current, damage: amount, absorbed: 0, broke: false };
  const absorbed = Math.min(current / wear, amount);
  const left = Math.max(0, current - absorbed * wear);
  return { shield: left, damage: amount - absorbed, absorbed, broke: left <= 0 };
}
