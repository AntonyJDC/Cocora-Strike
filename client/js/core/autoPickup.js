// client/js/core/autoPickup.js
// Móvil: recoger al pasar por encima un arma cuya casilla está vacía, o una mira o un silenciador si no se lleva ninguno
// que valga para las armas en mano. Es el mismo aviso que manda «Usar» (net.requestPickup): el servidor decide igual que
// siempre. Solo mira el objeto que el HUD ya tiene elegido (no recorre el botín). Lógica pura: test/autoPickup.test.js.

import { LOOT_TYPES } from '../../../shared/config.js';
import { ONE_HAND_WEAPON_IDS, TWO_HAND_WEAPON_IDS, weaponGroupOf } from '../../../shared/weaponGroups.js';
import { bestSight, compatibleSights, sightIdFromLootType } from '../../../shared/sights.js';
import { canSuppress } from '../../../shared/suppressor.js';

/** Un aviso por objeto cada segundo. */
export const AUTO_PICKUP_EVERY_MS = 1000;
/** Lo que el jugador acaba de soltar se queda en el suelo este rato (si no, volvería solo a la mano). */
export const AUTO_PICKUP_DROPPED_MS = 15000;

const FIREARMS = [...ONE_HAND_WEAPON_IDS, ...TWO_HAND_WEAPON_IDS];

/**
 * ¿Le hace falta este objeto? Nunca uno que obligue a soltar lo que se lleva.
 * @param {{ type?: string } | null | undefined} item
 * @param {{ weapons?: Record<string, { unlocked?: boolean }>, sights?: Record<string, boolean> | null, suppressorOwned?: boolean }} who
 */
export function fillsEmptySlot(item, who) {
  const type = item?.type || '';
  const has = (/** @type {string} */ w) => Boolean(who.weapons?.[w]?.unlocked);
  const group = weaponGroupOf(type);
  if (group === 'oneHand') return !ONE_HAND_WEAPON_IDS.some(has);
  if (group === 'twoHand') return !TWO_HAND_WEAPON_IDS.some(has);
  const sight = sightIdFromLootType(type);
  if (sight) return !who.sights?.[sight] && FIREARMS.some((w) => has(w) && compatibleSights(w).includes(sight) && bestSight(w, who.sights) === 'iron');
  if (type === 'suppressor') return !who.suppressorOwned && FIREARMS.some((w) => has(w) && canSuppress(w));
  return false;
}

/** Recuerda los avisos ya mandados y lo que se soltó. */
export function createAutoPickup() {
  /** @type {Map<string, number>} id del objeto → hasta cuándo no se vuelve a pedir (ms) */
  const waitUntil = new Map();
  return {
    /**
     * ¿Se pide ahora este objeto? (y lo apunta)
     * @param {{ id: string, type: string, x: number, z: number, droppedBy?: string } | null | undefined} item
     * @param {{ id: string | null, x: number, z: number, free: boolean, weapons?: object, sights?: object | null, suppressorOwned?: boolean }} who
     *   free: a pie y con las manos libres (ni caído, ni curándose, lanzando, nadando, en un vehículo o con un dron)
     * @param {number} now
     */
    want(item, who, now) {
      if (!item || !who.free || !fillsEmptySlot(item, who)) return false;
      const reach = LOOT_TYPES[item.type]?.pickupRadius || 1.7;
      if (Math.hypot(item.x - who.x, item.z - who.z) > reach) return false;
      const until = waitUntil.get(item.id);
      if (until === undefined && item.droppedBy && item.droppedBy === who.id) {
        waitUntil.set(item.id, now + AUTO_PICKUP_DROPPED_MS);
        return false;
      }
      if (until !== undefined && now < until) return false;
      if (waitUntil.size > 64) waitUntil.clear();
      waitUntil.set(item.id, now + AUTO_PICKUP_EVERY_MS);
      return true;
    }
  };
}
