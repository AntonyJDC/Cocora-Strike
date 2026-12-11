// shared/crate.js
// Caja militar: botín con inventario (al morir un jugador suelta una con todo lo que llevaba; el paquete del avión
// de suministros usa la misma). Solo datos y reglas puras, compartidas por servidor (contenido y aplicación) y
// cliente (etiquetas del panel). Cada entrada:
//   { kind: 'weapon', type, variant?, mag, reserve }  arma con la munición de su cargador (reserve: munición
//                                                      propia de lanzacohetes y morteros)
//   { kind: 'ammo', amount }                          munición de la reserva común
//   { kind: 'medkit', count } | { kind: 'bandage', count }
//   { kind: 'throwable', variant, count }             explosivo lanzable (granadas, molotov, minas...)
//   { kind: 'shield', hp }                            escudo antidisturbios con el aguante que le quedaba
// @ts-check

import { WEAPONS, WEAPON_SLOTS, EXPLOSIVES, LOOT_TYPES, THROWABLE_WEAPON_ID } from './config.js';
import { getWeaponVariant } from './weaponVariants.js';
import { weaponHeldInGroup } from './weaponGroups.js';
import { SHIELD_MAX } from './shield.js';

/** Topes de lo que se puede cargar (los mismos que el botín suelto). */
export const CRATE_CARRY_LIMITS = Object.freeze({ medkit: 3, bandage: 5 });

/** Firearms que pueden ir en la caja: todas las ranuras menos la de lanzables (que va por explosivo). */
const CRATE_WEAPON_IDS = WEAPON_SLOTS.filter((id) => id !== THROWABLE_WEAPON_ID);

/**
 * Contenido de la caja que suelta un jugador al morir: todo lo que llevaba.
 * @param {{ weapons: Record<string, { unlocked: boolean, mag: number, reserve?: number }>, reserveAmmo?: number,
 *   medkits?: number, bandages?: number, throwables?: Record<string, number>, weaponSkins?: Record<string, string>,
 *   shield?: number }} p shield: aguante que le quedaba al escudo antidisturbios
 */
export function buildDeathCrateContents(p) {
  const out = [];
  for (const id of CRATE_WEAPON_IDS) {
    const w = p.weapons?.[id];
    if (!w?.unlocked) continue;
    const entry = { kind: 'weapon', type: id, mag: Math.max(0, w.mag | 0), reserve: Math.max(0, w.reserve | 0) };
    const variant = p.weaponSkins?.[id];
    if (variant) entry.variant = variant;
    out.push(entry);
  }
  if ((p.reserveAmmo | 0) > 0) out.push({ kind: 'ammo', amount: p.reserveAmmo | 0 });
  if ((p.medkits | 0) > 0) out.push({ kind: 'medkit', count: p.medkits | 0 });
  if ((p.bandages | 0) > 0) out.push({ kind: 'bandage', count: p.bandages | 0 });
  if ((p.shield | 0) > 0) out.push({ kind: 'shield', hp: p.shield | 0 });
  for (const [variant, count] of Object.entries(p.throwables || {})) {
    if ((count | 0) > 0 && EXPLOSIVES[variant]) out.push({ kind: 'throwable', variant, count: count | 0 });
  }
  return out;
}

/** Texto de una entrada para el panel ("Fusil Clásico AK-M · 30 balas", "Munición ×84"...). */
export function crateEntryLabel(entry) {
  switch (entry.kind) {
    case 'weapon': {
      const variant = entry.variant ? getWeaponVariant(entry.type, entry.variant) : null;
      const name = variant?.label || LOOT_TYPES[entry.type]?.label || entry.type;
      const rounds = (entry.mag || 0) + (WEAPONS[entry.type]?.ownReserve ? entry.reserve || 0 : 0);
      return rounds > 0 ? `${name} · ${rounds} ${WEAPONS[entry.type]?.ownReserve ? 'proyectiles' : 'balas'}` : name;
    }
    case 'ammo':
      return `Munición ×${entry.amount}`;
    case 'medkit':
      return `Botiquín ×${entry.count}`;
    case 'bandage':
      return `Vendas ×${entry.count}`;
    case 'shield':
      return `Escudo antidisturbios · ${Math.round(((entry.hp || 0) / SHIELD_MAX) * 100)} %`;
    case 'throwable':
      return `${getWeaponVariant(THROWABLE_WEAPON_ID, entry.variant)?.label || 'Explosivo'} ×${entry.count}`;
    default:
      return 'Objeto';
  }
}

/** Color del tipo de entrada (el mismo del botín suelto) para el panel. */
export function crateEntryColor(entry) {
  const key = entry.kind === 'weapon' ? entry.type : entry.kind;
  return LOOT_TYPES[key]?.color || '#cbd5e1';
}

/**
 * Aplica una entrada de caja al jugador (mutándolo). Devuelve la entrada que queda en la caja (lo que no cupo) o
 * null si se la llevó entera; `taken` dice si tomó algo. Con `swap` (el jugador eligió esa arma en el panel) y ya
 * teniendo esa ranura con OTRA variante, se cambian: se lleva la de la caja y deja la suya (como en PUBG).
 * @param {any} p
 * @param {any} entry
 * @param {boolean} [swap]
 * @returns {{ taken: boolean, rest: object | null }}
 */
export function applyCrateEntry(p, entry, swap = false) {
  switch (entry.kind) {
    case 'weapon': {
      const spec = WEAPONS[entry.type];
      const slot = p.weapons?.[entry.type];
      if (!spec || !slot) return { taken: false, rest: entry };
      // Un arma por grupo (shared/weaponGroups.js): si ya lleva otra de una mano o de dos manos, solo se cambia si la
      // eligió en el panel (la suya queda en la caja); al tomar todo, esa arma se queda en la caja
      const held = !slot.unlocked ? weaponHeldInGroup(p, entry.type) : null;
      let mineInGroup = null;
      if (held) {
        if (!swap) return { taken: false, rest: entry };
        const hs = p.weapons[held];
        /** @type {{ kind: string, type: string, mag: number, reserve: number, variant?: string }} */
        const mine = { kind: 'weapon', type: held, mag: Math.max(0, hs.mag | 0), reserve: WEAPONS[held]?.ownReserve ? Math.max(0, hs.reserve | 0) : 0 };
        if (p.weaponSkins?.[held]) mine.variant = p.weaponSkins[held];
        mineInGroup = mine;
        hs.unlocked = false;
        hs.mag = 0;
        if (WEAPONS[held]?.ownReserve) hs.reserve = 0;
        if (p.equipped === held) p.equipped = 'fists';
      }
      if (!slot.unlocked) {
        slot.unlocked = true;
        slot.mag = Math.min(spec.magSize ?? entry.mag, entry.mag || 0);
        if (spec.ownReserve) slot.reserve = (slot.reserve || 0) + (entry.reserve || 0);
        if (entry.variant) p.weaponSkins = { ...p.weaponSkins, [entry.type]: entry.variant };
        if (p.equipped === 'fists') p.equipped = entry.type;
        if (mineInGroup) return { taken: true, rest: mineInGroup };
      } else if (swap && entry.variant && entry.variant !== p.weaponSkins?.[entry.type]) {
        // Cambio de arma: la suya (con su cargador) queda en la caja y se lleva la de la caja
        const mine = { kind: 'weapon', type: entry.type, variant: p.weaponSkins?.[entry.type] || null, mag: slot.mag || 0, reserve: 0 };
        if (spec.ownReserve) {
          mine.reserve = slot.reserve || 0;
          slot.reserve = entry.reserve || 0;
        }
        slot.mag = Math.min(spec.magSize ?? entry.mag, entry.mag || 0);
        p.weaponSkins = { ...p.weaponSkins, [entry.type]: entry.variant };
        p.equipped = entry.type;
        return { taken: true, rest: mine };
      } else if (spec.ownReserve) {
        // Ya la tiene: se queda con la munición
        slot.reserve = (slot.reserve || 0) + (entry.mag || 0) + (entry.reserve || 0);
      } else {
        p.reserveAmmo = (p.reserveAmmo || 0) + (entry.mag || 0);
      }
      return { taken: true, rest: null };
    }
    case 'ammo':
      p.reserveAmmo = (p.reserveAmmo || 0) + (entry.amount || 0);
      return { taken: true, rest: null };
    case 'medkit':
    case 'bandage': {
      const field = entry.kind === 'medkit' ? 'medkits' : 'bandages';
      const room = CRATE_CARRY_LIMITS[entry.kind] - (p[field] || 0);
      const n = Math.min(room, entry.count || 0);
      if (n <= 0) return { taken: false, rest: entry };
      p[field] = (p[field] || 0) + n;
      return { taken: true, rest: entry.count - n > 0 ? { ...entry, count: entry.count - n } : null };
    }
    case 'shield': {
      // Se queda con el más entero: si el suyo aguanta más, deja este en la caja
      const hp = Math.min(SHIELD_MAX, entry.hp || 0);
      if ((p.shield || 0) >= hp) return { taken: false, rest: entry };
      const mine = (p.shield || 0) > 0 ? { kind: 'shield', hp: p.shield } : null;
      p.shield = hp;
      return { taken: true, rest: mine };
    }
    case 'throwable': {
      const cfg = EXPLOSIVES[entry.variant];
      if (!cfg) return { taken: false, rest: null };
      const have = p.throwables?.[entry.variant] || 0;
      const n = Math.min((cfg.maxCarry ?? 3) - have, entry.count || 0);
      if (n <= 0) return { taken: false, rest: entry };
      p.throwables = { ...p.throwables, [entry.variant]: have + n };
      p.weapons[THROWABLE_WEAPON_ID].unlocked = true;
      const sel = p.weaponSkins?.[THROWABLE_WEAPON_ID];
      if (!((p.throwables[sel] || 0) > 0)) p.weaponSkins = { ...p.weaponSkins, [THROWABLE_WEAPON_ID]: entry.variant };
      return { taken: true, rest: entry.count - n > 0 ? { ...entry, count: entry.count - n } : null };
    }
    default:
      return { taken: false, rest: null };
  }
}

/**
 * Toma de la caja la entrada `index` o todo ('all'). Devuelve el contenido nuevo y si tomó algo.
 * @param {object} p jugador
 * @param {object[]} contents
 * @param {number | 'all'} index
 */
export function takeFromCrate(p, contents, index) {
  const next = [];
  let tookAny = false;
  contents.forEach((entry, i) => {
    if (index !== 'all' && i !== index) {
      next.push(entry);
      return;
    }
    const { taken, rest } = applyCrateEntry(p, entry, index !== 'all');
    tookAny ||= taken;
    if (rest) next.push(rest);
  });
  return { contents: next, tookAny };
}

/** Armas del paquete aéreo: una rara (francotirador, pesadas) y una de asalto, con el cargador lleno. */
const AIRDROP_RARE = Object.freeze(['sniper', 'lmg_m60', 'rocket_launcher', 'hmg_m2', 'javelin', 'javelin']);
const AIRDROP_MAIN = Object.freeze(['assault_rifle', 'rifle', 'smg', 'shotgun']);
const AIRDROP_THROWABLES = Object.freeze(['v2:granada-fragmentacion', 'v2:granada-humo', 'v2:molotov']);

/**
 * Contenido del paquete que lanza el avión de suministros (como el de CoD): armas buenas con munición, vendas y
 * botiquines y explosivos. `rng`: generador 0..1 (el de la sala, para que sea reproducible en las pruebas).
 * @param {() => number} rng
 */
export function buildAirdropContents(rng = Math.random) {
  const pick = (list) => list[Math.floor(rng() * list.length) % list.length];
  const weapon = (type) => {
    const spec = WEAPONS[type];
    return { kind: 'weapon', type, mag: spec.magSize || 0, reserve: spec.ownReserve ? spec.startAmmo || 2 : 0 };
  };
  return [
    weapon(pick(AIRDROP_RARE)),
    weapon(pick(AIRDROP_MAIN)),
    { kind: 'ammo', amount: 120 },
    { kind: 'bandage', count: 5 },
    { kind: 'medkit', count: 2 },
    { kind: 'throwable', variant: pick(AIRDROP_THROWABLES), count: 2 }
  ];
}
