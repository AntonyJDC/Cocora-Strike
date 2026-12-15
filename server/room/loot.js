// server/room/loot.js
// Botín: aparición inicial, drops, alcance y recolección.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  WATER_LEVEL,
  WEAPONS,
  LOOT_TYPES,
  EXPLOSIVES,
  HEAVY_WEAPON_IDS,
  THROWABLE_WEAPON_ID,
  getRiverCenterWorldX,
  hasLineOfSight,
  PLAYER_STATE,
  FIREARM_SLOTS
} from '../../shared/mapData.js';
import { S2C, quantize } from '../../shared/protocol.js';
import { WEAPON_VARIANTS } from '../../shared/weaponVariants.js';
import { ARMOR_MAX } from '../../shared/armor.js';
import { SHIELD_MAX } from '../../shared/shield.js';
import { takeFromCrate } from '../../shared/crate.js';
import { SIGHTS, ATTACHABLE_SIGHT_IDS, sightLootType, sightIdFromLootType, compatibleSights } from '../../shared/sights.js';
import { REGALOS } from '../../shared/regalos.data.js';
import { weaponHeldInGroup } from '../../shared/weaponGroups.js';
import { DRONE_LOOT_TYPES, DRONE_TYPES } from '../../shared/drones.js';
import { ERA_COLLISION_PROXY } from '../../shared/map/eraCollisionProxy.data.js';
import { SUPPRESSOR_LOOT_TYPE, SUPPRESSOR_LOOT_COPIES, SUPPRESSOR_LOOT_SHARE, canSuppress } from '../../shared/suppressor.js';

/** Copias garantizadas por variante: las armas pesadas y los explosivos son escasos y el mapa es grande. */
const CATALOG_COPIES = { fists: 1, pistol: 3, revolver: 3, shotgun: 3, smg: 3, assault_rifle: 3, rifle: 3, sniper: 2, lmg_m60: 3, hmg_m2: 3, rocket_launcher: 3, javelin: 2, mortar_60mm: 3, tatuco: 3, throwable: 3 };

/**
 * Todo el catálogo como botín: cada variante de cada ranura (armas blancas, armas de fuego, pesadas y lanzables).
 * Se garantiza que cada una aparezca al menos una vez en el mapa (las pesadas y los explosivos, varias veces).
 */
export function catalogLootEntries() {
  const out = [];
  for (const [slot, list] of Object.entries(WEAPON_VARIANTS)) {
    const copies = CATALOG_COPIES[slot] || 1;
    for (let c = 0; c < copies; c++) {
      for (const v of list) out.push({ type: slot === 'fists' ? 'melee' : slot, variant: v.id });
    }
  }
  return out;
}

/** Miras garantizadas en el mapa (copias según su rareza) y tabla de aparición al azar (pesos). */
export function sightCatalogEntries() {
  const out = [];
  for (const id of ATTACHABLE_SIGHT_IDS) for (let c = 0; c < SIGHTS[id].lootCopies * SIGHT_COPY_MULT; c++) out.push({ type: sightLootType(id), variant: null });
  // Silenciadores: unos pocos garantizados (son raros)
  for (let c = 0; c < SUPPRESSOR_LOOT_COPIES; c++) out.push({ type: SUPPRESSOR_LOOT_TYPE, variant: null });
  return out;
}
/** Copias sueltas de cada mira por mapa = lootCopies x esto. */
const SIGHT_COPY_MULT = 2;
const SIGHT_WEIGHT_TOTAL = ATTACHABLE_SIGHT_IDS.reduce((sum, id) => sum + SIGHTS[id].lootWeight, 0);
/** Elige una mira al azar según su rareza (punto rojo común ... visión nocturna rara). @param {number} r 0..1 */
export function pickSightLootType(r) {
  let acc = r * SIGHT_WEIGHT_TOTAL;
  for (const id of ATTACHABLE_SIGHT_IDS) {
    acc -= SIGHTS[id].lootWeight;
    if (acc <= 0) return sightLootType(id);
  }
  return sightLootType(ATTACHABLE_SIGHT_IDS[ATTACHABLE_SIGHT_IDS.length - 1]);
}
/** Parte del botín al azar que son miras. */
const SIGHT_LOOT_SHARE = 0.17;

/**
 * Armas del suelo que vienen con una mira compatible montada (y con silenciador): con solo ~20 miras sueltas en un
 * valle de 520 m casi no se encontraban. Al recoger el arma, la mira (y el silenciador) pasan a los accesorios.
 */
export const WEAPON_SIGHT_CHANCE = 0.5;
export const WEAPON_SUPPRESSOR_CHANCE = 0.15;
/** El francotirador solo admite la nocturna (rara): sale montada mucho menos. */
const SNIPER_NIGHT_CHANCE = 0.12;

/** Mira al azar entre las compatibles con el arma, según su rareza. @param {string} weaponId @param {number} r 0..1 */
export function pickWeaponSight(weaponId, r) {
  const list = compatibleSights(weaponId);
  const total = list.reduce((s, id) => s + SIGHTS[id].lootWeight, 0);
  let acc = r * total;
  for (const id of list) {
    acc -= SIGHTS[id].lootWeight;
    if (acc <= 0) return id;
  }
  return list[list.length - 1] || null;
}

/** Parte del botín al azar que son chalecos de blindaje, y copias garantizadas en cada mapa. */
const ARMOR_LOOT_SHARE = 0.06;
const ARMOR_CATALOG_COPIES = 30;
/** Escudos antidisturbios en el mapa (mezclados con el catálogo) y su parte del botín al azar. */
const SHIELD_CATALOG_COPIES = 8;
const SHIELD_LOOT_SHARE = 0.015;

/**
 * Parte de los puntos fijos del mapa (casas, miradores…) que reciben botín en cada partida. El resto se deja vacío y
 * su botín va a sitios al azar del valle, así que cada partida cambia qué casas tienen algo y dónde cae en el campo.
 */
const LOOT_SPOT_USE = 0.65;
/** Sitios al azar del valle que se llenan siempre, además de los que dejan libres los puntos fijos vacíos. */
const LOOT_FIELD_SPOTS = 65;
/**
 * Puntos fijos de botín que se esperan en el mapa. Si el mapa trae menos (hoy casi todo el pueblo se quitó y solo
 * quedan las fincas), los que faltan se reparten por el campo para que la partida tenga el mismo botín.
 */
const LOOT_EXPECTED_SPOTS = 170;

/** Objetos por regalo: un arma y de 1 a 3 cosas más. */
const GIFT_MIN = 2;
const GIFT_MAX = 4;
/** Regalos que se reparten por el valle en cada partida (cada uno con su arma). */
const GIFT_BOXES = 150;
/** Modo Equipos: regalos extra dentro de la zona de combate (uno por cada ZONE_LOOT_M metros de radio). */
const ZONE_LOOT_M = 4;
const ZONE_LOOT_MIN = 10;
const ZONE_LOOT_MAX = 30;

/** ¿Arma de fuego o pesada? (ni lanzables ni armas blancas) */
const isGun = (type) => Boolean(WEAPONS[type]) && type !== THROWABLE_WEAPON_ID && type !== 'fists';
export const isAttachmentLoot = (type) => type === SUPPRESSOR_LOOT_TYPE || Boolean(sightIdFromLootType(type));

/** Arma al azar para un regalo, con las mismas proporciones que el botín suelto. @param {() => number} rng */
function pickGunType(rng) {
  let r = rng() * 0.6;
  for (const [type, w] of [['pistol', 0.1], ['revolver', 0.08], ['shotgun', 0.09], ['smg', 0.09], ['assault_rifle', 0.09], ['rifle', 0.07], ['sniper', 0.02]]) {
    r -= w;
    if (r < 0) return type;
  }
  return HEAVY_WEAPON_IDS[Math.floor(rng() * HEAVY_WEAPON_IDS.length)];
}

/** Variante al azar para el botín que la lleva (armas y lanzables); consumibles sin variante. */
function pickVariant(type, rng) {
  const list = WEAPON_VARIANTS[lootSlotOf(type)];
  return list ? list[Math.floor(rng() * list.length)].id : null;
}

/** Mira y silenciador montados en un arma del suelo, al azar. */
function mountAttachments(item, rng) {
  const compat = compatibleSights(item.type);
  const chance = compat.length === 1 && compat[0] === 'night' ? SNIPER_NIGHT_CHANCE : WEAPON_SIGHT_CHANCE;
  if (compat.length && rng() < chance) item.sight = pickWeaponSight(item.type, rng());
  if (canSuppress(item.type) && rng() < WEAPON_SUPPRESSOR_CHANCE) item.suppressor = true;
}

function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Reparte los objetos en regalos: cada uno con un arma (la del catálogo, en su sitio; las que faltan, al azar en el
 * sitio de otro objeto) y después, como mucho un accesorio suelto y el resto de cosas, hasta GIFT_MAX. Antes se
 * agrupaban objetos seguidos de la lista y salían regalos solo con miras o sin ningún arma.
 * @template {{ type: string, x: number, y: number, z: number, variant?: string | null }} E
 * @param {E[]} entries objetos con su sitio
 * @param {() => number} rng
 * @returns {E[][]} el primer objeto de cada grupo es el arma y da el sitio del regalo
 */
export function groupIntoGifts(entries, rng, count = GIFT_BOXES) {
  const boxes = entries.filter((e) => isGun(e.type)).map((e) => [e]);
  const rest = shuffle(entries.filter((e) => !isGun(e.type)), rng);
  const gunAt = (at) => {
    const type = pickGunType(rng);
    return { ...at, type, variant: pickVariant(type, rng) };
  };
  // Puntos del mapa con tipo fijo (`keep`): su regalo conserva ese objeto, con un arma al lado
  for (let i = rest.length - 1; i >= 0; i--) {
    const at = rest[i];
    if (!(/** @type {any} */ (at).keep)) continue;
    rest.splice(i, 1);
    boxes.push([at, gunAt(at)]);
  }
  let used = 0;
  while (boxes.length < count && used < rest.length) boxes.push([gunAt(rest[used])]), used++;
  // Cada objeto suelto a un regalo con sitio (los accesorios, uno por regalo)
  const order = shuffle(boxes.slice(), rng);
  let next = 0;
  for (const e of [...rest.filter((o) => isAttachmentLoot(o.type)), ...rest.filter((o) => !isAttachmentLoot(o.type))]) {
    for (let k = 0; k < order.length; k++) {
      const box = order[(next + k) % order.length];
      if (box.length >= GIFT_MAX || (isAttachmentLoot(e.type) && box.some((o) => isAttachmentLoot(o.type)))) continue;
      box.push(e);
      next = (next + k + 1) % order.length;
      break;
    }
  }
  for (const box of boxes) {
    while (box.length < GIFT_MIN) box.push({ ...box[0], type: ['ammo', 'bandage', 'medkit'][Math.floor(rng() * 3)], variant: null });
  }
  return boxes;
}
/** Distancia (m) del centro del regalo a la que caen sus objetos al abrirlo: fuera de sus piezas desarmadas. */
const GIFT_SCATTER_MIN = 2.1;
const GIFT_SCATTER_MAX = 2.9;
/** Modelos de regalo (shared/regalos.data.js, npm run regalos): `model` del objeto es el índice en esta lista. */
const GIFT_MODELS = Object.keys(REGALOS);

/** Tipo de botín de la ranura de un arma (las armas blancas van como 'melee'). */
const lootSlotOf = (type) => (type === 'melee' ? 'fists' : type);

export const lootMethods = {
  /**
   * Reparte el botín de la partida. Por defecto usa Math.random: el mapa es el mismo en todas las partidas, pero el
   * botín no (las pruebas pueden pasar un generador con semilla para repetirlo).
   * @param {() => number} [rng]
   */
  spawnInitialLoot(rng = Math.random) {
    this.loot.clear();
    this.nextLootId = 1;
    // Todo el botín del mapa va dentro de regalos (evento de Navidad): primero se arma la lista de objetos con su sitio y
    // al final se reparte en regalos de GIFT_MIN a GIFT_MAX objetos
    /** @type {Array<{ type: string, x: number, y: number, z: number, onFlatStructure: boolean, variant: string | null, sight?: string, suppressor?: boolean, keep?: boolean }>} */
    const entries = [];
    const place = (type, x, y, z, onFlatStructure, variant) => {
      entries.push({ type, x, y, z, onFlatStructure: Boolean(onFlatStructure), variant: variant || null });
    };

    const pick = (list) => list[Math.floor(rng() * list.length)];
    const randomLootType = () => {
      let r = rng();
      if (r < SIGHT_LOOT_SHARE) return pickSightLootType(r / SIGHT_LOOT_SHARE);
      if (r < SIGHT_LOOT_SHARE + SUPPRESSOR_LOOT_SHARE) return SUPPRESSOR_LOOT_TYPE;
      const extras = SIGHT_LOOT_SHARE + SUPPRESSOR_LOOT_SHARE;
      if (r < extras + ARMOR_LOOT_SHARE) return 'armor';
      if (r < extras + ARMOR_LOOT_SHARE + SHIELD_LOOT_SHARE) return 'shield';
      const used = extras + ARMOR_LOOT_SHARE + SHIELD_LOOT_SHARE;
      r = (r - used) / (1 - used);
      if (r < 0.1) return 'pistol';
      if (r < 0.18) return 'revolver';
      if (r < 0.27) return 'shotgun';
      if (r < 0.36) return 'smg';
      if (r < 0.44) return 'assault_rifle';
      if (r < 0.51) return 'rifle';
      if (r < 0.54) return 'sniper';
      if (r < 0.6) return pick(HEAVY_WEAPON_IDS);
      if (r < 0.72) return THROWABLE_WEAPON_ID;
      if (r < 0.74) return 'melee';
      if (r < 0.84) return 'ammo';
      if (r < 0.92) return 'bandage';
      return 'medkit';
    };
    const randomVariant = (type) => pickVariant(type, rng);

    // 1) El catálogo completo primero, repartido al azar entre los puntos de botín del mapa
    const required = [...catalogLootEntries(), ...sightCatalogEntries()];
    // Chalecos mezclados por todo el catálogo (no al final): caen en casas y en campo abierto por igual
    for (let i = 0; i < ARMOR_CATALOG_COPIES; i++) {
      required.splice(Math.floor(rng() * (required.length + 1)), 0, { type: 'armor', variant: null });
    }
    for (let i = 0; i < SHIELD_CATALOG_COPIES; i++) {
      required.splice(Math.floor(rng() * (required.length + 1)), 0, { type: 'shield', variant: null });
    }
    // Solo una parte de los puntos fijos (elegida al azar) recibe botín esta partida
    const allSpawns = this.map.lootSpawns || [];
    const spawns = allSpawns.filter(() => rng() < LOOT_SPOT_USE);
    const skippedSpots = allSpawns.length - spawns.length;
    for (let i = spawns.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [spawns[i], spawns[j]] = [spawns[j], spawns[i]];
    }
    // Un punto con tipo preferido (p. ej. el francotirador del mirador) lo conserva: si el catálogo trae una variante de
    // ese tipo se la lleva, y si no, usa el tipo preferido con una variante al azar. Antes el catálogo, al repartirse
    // por orden, pisaba el tipo preferido de los primeros puntos.
    const pendingCatalog = required.slice();
    const takeCatalog = (type) => {
      const i = pendingCatalog.findIndex((e) => e.type === type);
      return i >= 0 ? pendingCatalog.splice(i, 1)[0] : null;
    };
    const plain = [];
    for (const sp of spawns) {
      if (!sp.preferredType) {
        plain.push(sp);
        continue;
      }
      const forced = takeCatalog(sp.preferredType);
      place(sp.preferredType, sp.x, sp.y, sp.z, Boolean(sp.onFlatStructure), forced ? forced.variant : randomVariant(sp.preferredType));
      entries[entries.length - 1].keep = true;
    }
    // Los demás puntos reparten el resto del catálogo y, agotado, botín al azar
    plain.forEach((sp) => {
      const forced = pendingCatalog.shift();
      const type = forced ? forced.type : randomLootType();
      const variant = forced ? forced.variant : randomVariant(type);
      place(type, sp.x, sp.y, sp.z, Boolean(sp.onFlatStructure), variant);
    });
    const pending = pendingCatalog;

    // Puntos sueltos por el valle; si aún queda catálogo (armas o miras) se siguen buscando sitios hasta colocarlo todo
    const missingSpots = Math.max(0, LOOT_EXPECTED_SPOTS - allSpawns.length);
    const fieldSpots = LOOT_FIELD_SPOTS + skippedSpots + missingSpots;
    let placedInField = 0;
    for (let i = 0; (placedInField < fieldSpots || pending.length > 0) && i < 1500; i++) {
      const wx = (rng() - 0.5) * 520;
      const wz = (rng() - 0.5) * 520;
      if (Math.abs(wx - getRiverCenterWorldX(wz)) < 16) continue;
      const gy = this.map.getTerrainHeightAt ? this.map.getTerrainHeightAt(wx, wz) : this.map.getGroundHeightAt(wx, wz);
      if (gy <= WATER_LEVEL + 0.8 || gy >= 40 || this.map.getSlopeAt(wx, wz) > 0.55) continue;
      if (!this.map.exclusion.canPlace(wx, wz, 0.95)) continue;

      this.map.exclusion.register(wx, wz, 0.9);
      const safe = this.map.findSafeLootPlacement(wx, gy, wz);
      placedInField++;
      const forced = pending.shift();
      const type = forced ? forced.type : randomLootType();
      place(type, safe.x, safe.y, safe.z, safe.onFlatStructure, forced ? forced.variant : randomVariant(type));
    }

    // 2) Los objetos, en regalos (cada uno con su arma) y los accesorios montados en las armas
    for (const group of groupIntoGifts(entries, rng)) {
      for (const item of group) mountAttachments(item, rng);
      const at = group[0];
      this.createGiftItem(group, at.x, at.y, at.z, at.onFlatStructure, rng);
    }
    // 3) Regalos del árbol de Navidad con los drones: dos en la copa y uno a media escalera
    this.spawnTreeGifts(rng);
  },

  /**
   * Tres regalos más en el árbol de Navidad (map.christmasTree): en la plataforma de la copa el Halcón MQ-X y un Atlas
   * X1, y a media altura de una escalera otro Atlas. Sus objetos caen cerca (no se salen de la copa ni del peldaño).
   */
  spawnTreeGifts(rng = Math.random) {
    const T = this.map.christmasTree;
    const era = (this.map.eraStructures || []).find((e) => e.key === 'arbol_navidad');
    const treads = /** @type {any} */ (ERA_COLLISION_PROXY.models).arbol_navidad?.treads;
    if (!T || !era || !treads) return;
    let deckTop = -Infinity;
    for (let i = 5; i < treads.length; i += 6) deckTop = Math.max(deckTop, era.y + treads[i]);
    // Copa: sitios libres sobre la plataforma (piso a la altura del tablero y nada sólido a la altura del pecho)
    const free = (x, z, y) => {
      if (Math.abs(this.map.getFloorBelowY(x, y + 1, z) - y) > 0.4) return false;
      return !this.map.colliders.queryNear(x, z, 1.2).some(
        (c) => c.type === 'box' && !c.walkableTop && c.maxX > x - 0.8 && c.minX < x + 0.8 && c.maxZ > z - 0.8 && c.minZ < z + 0.8 && c.minY < y + 1.2 && c.maxY > y + 0.3
      );
    };
    const top = [];
    for (let r = 6; r <= 10 && top.length < 2; r += 1) {
      for (let k = 0; k < 16 && top.length < 2; k++) {
        const a = (k / 16) * Math.PI * 2 + 0.3;
        const x = T.x + Math.cos(a) * r;
        const z = T.z + Math.sin(a) * r;
        if (free(x, z, deckTop) && top.every((t) => Math.hypot(t.x - x, t.z - z) > 6)) top.push({ x, z });
      }
    }
    const contents = [[{ type: 'drone_halcon' }], [{ type: 'drone_atlas' }]];
    top.forEach((t, i) => {
      const g = this.createGiftItem(contents[i], t.x, deckTop + 0.02, t.z, true, rng);
      g.scatter = 1.2;
      g.treeGift = true;
    });
    // Media escalera: el peldaño más cerca de la mitad del árbol
    const midY = T.y + T.height * 0.5;
    let best = null;
    for (let i = 0; i < treads.length; i += 6) {
      const y = era.y + treads[i + 5];
      if (!best || Math.abs(y - midY) < Math.abs(best.y - midY)) best = { x: era.x + treads[i], z: era.z + treads[i + 1], y };
    }
    if (best) {
      const g = this.createGiftItem([{ type: 'drone_atlas' }], best.x, best.y + 0.02, best.z, true, rng);
      g.scatter = 0.6;
      g.treeGift = true;
    }
  },

  createLootItem(type, x, y, z, onFlatStructure = false, variant = null) {
    const id = `loot_${this.nextLootId++}`;
    const item = {
      id,
      type,
      x: quantize(x, 2),
      y: quantize(y, 2),
      z: quantize(z, 2),
      onFlatStructure: Boolean(onFlatStructure)
    };
    // Modelo concreto (variante): armas, armas blancas y el tipo de explosivo
    if (variant) item.variant = variant;
    if (type === THROWABLE_WEAPON_ID) item.count = 1;
    this.loot.set(id, item);
    return item;
  },

  /**
   * Modo Equipos: regalos extra repartidos dentro de la zona de combate (el valle es grande y en una zona pequeña casi
   * no caía ninguno).
   * @param {{ x: number, z: number }} center
   * @param {number} radius
   * @param {() => number} [rng]
   */
  spawnZoneLoot(center, radius, rng = Math.random) {
    const count = Math.round(Math.max(ZONE_LOOT_MIN, Math.min(ZONE_LOOT_MAX, radius / ZONE_LOOT_M)));
    const spots = [];
    for (let i = 0; spots.length < count && i < 600; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * radius * 0.85;
      const wx = center.x + Math.cos(a) * r;
      const wz = center.z + Math.sin(a) * r;
      const gy = this.map.getTerrainHeightAt ? this.map.getTerrainHeightAt(wx, wz) : this.map.getGroundHeightAt(wx, wz);
      if (gy <= WATER_LEVEL + 0.8 || this.map.getSlopeAt(wx, wz) > 0.55) continue;
      if (spots.some((o) => Math.hypot(o.x - wx, o.z - wz) < 3)) continue;
      const safe = this.map.findSafeLootPlacement(wx, gy, wz);
      spots.push({ type: ['ammo', 'bandage', 'medkit', 'armor', THROWABLE_WEAPON_ID][Math.floor(rng() * 5)], x: safe.x, y: safe.y, z: safe.z, onFlatStructure: safe.onFlatStructure, variant: null });
    }
    for (const at of spots) if (!at.variant) at.variant = pickVariant(at.type, rng);
    for (const group of groupIntoGifts(spots, rng, spots.length)) {
      for (const item of group) mountAttachments(item, rng);
      this.createGiftItem(group, group[0].x, group[0].y, group[0].z, group[0].onFlatStructure, rng);
    }
  },

  /**
   * Regalo cerrado en el suelo con `contents` (objetos de botín sin id: type, variant, sight, suppressor). Se abre con
   * openGift. `model`: cuál de los regalos se dibuja; `rotY`: giro.
   */
  createGiftItem(contents, x, y, z, onFlatStructure = false, rng = Math.random) {
    const item = this.createLootItem('gift', x, y, z, onFlatStructure);
    item.contents = contents.map((e) => {
      const c = { type: e.type };
      if (e.variant) c.variant = e.variant;
      if (e.sight) c.sight = e.sight;
      if (e.suppressor) c.suppressor = true;
      return c;
    });
    item.model = GIFT_MODELS.length ? Math.floor(rng() * GIFT_MODELS.length) : 0;
    item.rotY = quantize(rng() * Math.PI * 2, 2);
    item.opened = false;
    return item;
  },

  /**
   * Abre un regalo: queda desarmado en el suelo (ya no se puede usar) y sus objetos saltan alrededor, cada uno a
   * GIFT_SCATTER_MIN..MAX m y sin atravesar paredes, para recogerlos uno por uno.
   */
  openGift(p, item) {
    if (item.type !== 'gift' || item.opened) return false;
    item.opened = true;
    const contents = item.contents || [];
    item.contents = [];
    const n = contents.length;
    const start = Math.random() * Math.PI * 2;
    const items = [];
    contents.forEach((e, k) => {
      const a = start + (k / Math.max(1, n)) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      // Los del árbol dejan sus objetos cerca (en la copa o en el peldaño)
      let r = item.scatter ?? GIFT_SCATTER_MIN + Math.random() * (GIFT_SCATTER_MAX - GIFT_SCATTER_MIN);
      let spot = null;
      // Si hay una pared en medio (regalo dentro de una casa), más cerca
      for (let tries = 0; tries < 3 && !spot; tries++, r *= 0.6) {
        const s = this.map.findSafeLootPlacement(item.x + Math.cos(a) * r, item.y, item.z + Math.sin(a) * r);
        if (hasLineOfSight(this.map, { x: item.x, y: item.y + 0.5, z: item.z }, { x: s.x, y: s.y + 0.3, z: s.z }, 0.2)) spot = s;
      }
      spot ??= this.map.findSafeLootPlacement(item.x + Math.cos(a) * 0.6, item.y, item.z + Math.sin(a) * 0.6);
      const it = this.createLootItem(e.type, spot.x, spot.y, spot.z, spot.onFlatStructure, e.variant || null);
      if (e.sight) it.sight = e.sight;
      if (e.suppressor) it.suppressor = true;
      // De qué regalo sale (el cliente lo hace saltar desde ahí)
      it.fromGift = item.id;
      items.push(it);
    });
    this.io.emit(S2C.GIFT_OPENED, { lootId: item.id, playerId: p?.id ?? null });
    if (items.length) this.io.emit(S2C.LOOT_SPAWNED, { items });
    return true;
  },

  spawnDroppedLootList(types, cx, cy, cz) {
    const offsets = [
      [0.6, 0.0],
      [-0.6, 0.35],
      [0.0, -0.65],
      [0.55, 0.55]
    ];
    const items = [];
    types.forEach((t, idx) => {
      if (!t) return;
      const [ox, oz] = offsets[idx % offsets.length];
      const safe = this.map.findSafeLootPlacement(cx + ox, cy, cz + oz);
      items.push(this.createLootItem(t, safe.x, safe.y, safe.z, safe.onFlatStructure));
    });
    if (items.length > 0) this.io.emit(S2C.LOOT_SPAWNED, { items });
  },

  spawnDroppedLootPair(type1, type2, cx, cy, cz) {
    this.spawnDroppedLootList([type1, type2], cx, cy, cz);
  },

  /**
   * Caja militar con inventario (shared/crate.js) en el suelo cerca de (cx, cz). `meta`: datos que ve el panel
   * (p. ej. ownerName: de quién era).
   */
  spawnCrate(contents, cx, cy, cz, meta = {}) {
    if (!contents?.length) return null;
    const safe = this.map.findSafeLootPlacement(cx, cy, cz);
    const item = this.createLootItem('crate', safe.x, safe.y, safe.z, safe.onFlatStructure);
    item.contents = contents;
    Object.assign(item, meta);
    this.io.emit(S2C.LOOT_SPAWNED, { items: [item] });
    return item;
  },

  /** Saqueo de una caja desde el panel: una entrada (`index`) o todo ('all'). */
  handleCrateTake(socketId, lootId, index) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND) return;
    const item = this.loot.get(lootId);
    if (!item || item.type !== 'crate') return;
    if (!(index === 'all' || (Number.isInteger(index) && index >= 0 && index < item.contents.length))) return;
    if (!this.canPlayerReachLoot(p, item, true)) return;
    this.takeFromCrateItem(p, item, index);
  },

  /** Aplica el saqueo y avisa a todos: contenido nuevo (o la caja eliminada si quedó vacía). */
  takeFromCrateItem(p, item, index) {
    const { contents, tookAny } = takeFromCrate(p, item.contents, index);
    if (!tookAny) return false;
    item.contents = contents;
    if (contents.length === 0) this.loot.delete(item.id);
    // A todos, lo que queda en la caja; el inventario de quien tomó, solo a él (como en LOOT_PICKED)
    const publicEvent = { lootId: item.id, contents, playerId: p.id };
    const privateEvent = {
      ...publicEvent,
      medkits: p.medkits,
      bandages: p.bandages,
      shield: p.shield || 0,
      equipped: p.equipped,
      weapons: p.weapons,
      reserveAmmo: p.reserveAmmo,
      throwables: p.throwables,
      weaponSkins: p.weaponSkins
    };
    for (const other of this.players.values()) {
      if (!other.isBot) this.io.to(other.id).emit(S2C.CRATE_TAKEN, other === p ? privateEvent : publicEvent);
    }
    return true;
  },

  canPlayerReachLoot(p, item, manual = false) {
    if (item.type === 'gift' && item.opened) return false;
    const spec = LOOT_TYPES[item.type] || LOOT_TYPES.ammo;
    const pickupR = manual ? 3.6 : (spec.pickupRadius || 1.7);
    const horiz = Math.hypot(item.x - p.x, item.z - p.z);
    if (horiz > pickupR) return false;

    const effH = this.getParticipantHeight(p);
    if (item.y < p.y - 0.85 || item.y > p.y + effH + 0.55) return false;

    // Línea de visión contra el mapa también al recoger a mano: no se puede agarrar botín a través de paredes o pisos.
    // Se prueba desde el pecho y desde la cabeza (el botín sobre una mesa o repisa se ve desde arriba).
    const lootPt = { x: item.x, y: item.y + 0.16, z: item.z };
    const tol = manual ? 0.3 : 0.22;
    const chest = { x: p.x, y: p.y + 0.95, z: p.z };
    if (hasLineOfSight(this.map, chest, lootPt, tol)) return true;
    if (!manual) return false;
    return hasLineOfSight(this.map, { x: p.x, y: p.y + Math.max(1.2, effH - 0.15), z: p.z }, lootPt, tol);
  },

  handlePickup(socketId, lootId) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND) return;
    const item = this.loot.get(lootId);
    if (!item) return;

    if (this.canPlayerReachLoot(p, item, true)) {
      this.applyLootToPlayer(p, item, true);
    }
  },

  /**
   * Suelta el arma en la mano: queda en el suelo como botín (con la munición que tenía) para que la recoja un aliado
   * o quien sea. No se sueltan el machete ni los explosivos. La mano pasa a la mejor arma que quede.
   * @returns {object|null} el objeto de botín creado
   */
  handleDropWeapon(socketId) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.state !== PLAYER_STATE.GROUND) return null;
    return this.dropWeaponSlot(p, p.equipped);
  },

  /**
   * Deja en el suelo el arma `type` del jugador (con la munición que tenía) y le quita esa ranura. Si era la de la
   * mano, pasa a la mejor que le quede. Lo usan «soltar arma» y el cambio de arma al recoger otra del mismo grupo.
   * @returns {object|null} el objeto de botín creado
   */
  dropWeaponSlot(p, type) {
    const wSpec = WEAPONS[type];
    const slot = p.weapons?.[type];
    if (!wSpec || !slot?.unlocked || type === 'fists' || type === THROWABLE_WEAPON_ID) return null;

    // Un paso por delante del jugador, en un sitio donde se pueda ver y recoger
    const yaw = Number(p.yaw) || 0;
    const safe = this.map.findSafeLootPlacement(p.x + Math.sin(yaw) * 0.9, p.y, p.z + Math.cos(yaw) * 0.9);
    const item = this.createLootItem(type, safe.x, safe.y, safe.z, safe.onFlatStructure, p.weaponSkins?.[type] || null);
    item.dropped = true;
    item.droppedBy = p.id;
    item.mag = Math.max(0, slot.mag | 0);
    if (wSpec.ownReserve) item.reserve = Math.max(0, slot.reserve | 0);

    slot.unlocked = false;
    slot.mag = 0;
    if (wSpec.ownReserve) slot.reserve = 0;
    if (p.reloadWeapon === type) {
      p.reloadingUntil = 0;
      p.reloadWeapon = null;
    }
    if (p.equipped === type) {
      const best = [...FIREARM_SLOTS, ...HEAVY_WEAPON_IDS].reverse().find((w) => p.weapons[w]?.unlocked);
      p.equipped = best || 'fists';
    }

    this.io.emit(S2C.LOOT_SPAWNED, { items: [item] });
    if (!p.isBot) {
      this.io.to(p.id).emit(S2C.WEAPON_DROPPED, {
        type,
        variant: item.variant,
        equipped: p.equipped,
        weapons: p.weapons,
        reserveAmmo: p.reserveAmmo
      });
    }
    return item;
  },

  /**
   * @param {boolean} [manual] recogido a mano (E): un arma de un grupo ocupado (una mano / dos manos) cambia la que
   *   se llevaba, que cae al suelo. Al pasar por encima (manual = false) no se cambia.
   */
  applyLootToPlayer(p, item, manual = false) {
    // Caja: los bots la vacían de una pasada (los jugadores la abren desde el panel)
    if (item.type === 'crate') return this.takeFromCrateItem(p, item, 'all');
    // Regalo: se abre (sus objetos caen alrededor); uno ya abierto es solo decorado
    if (item.type === 'gift') return this.openGift(p, item);
    // Dron (shared/drones.js): uno de cada tipo guardado; los bots no los usan
    const droneType = DRONE_LOOT_TYPES[item.type];
    if (droneType) {
      if (p.isBot) return false;
      const key = droneType === 'atlas' ? 'J' : 'K';
      if (!this.grantDroneItem(p, droneType, `¡${DRONE_TYPES[droneType].name}! Pulsa ${key} para activarlo`)) return false;
    }
    const wSpec = WEAPONS[item.type];
    if (item.type === 'melee') {
      // Arma blanca: cambia la apariencia del machete (misma arma)
      if (!item.variant) return false;
      if (p.weaponSkins?.fists === item.variant) return false;
      p.weaponSkins = { ...p.weaponSkins, fists: item.variant };
    } else if (item.type === THROWABLE_WEAPON_ID) {
      const type = item.variant;
      const cfg = EXPLOSIVES[type];
      if (!cfg) return false;
      const have = p.throwables?.[type] || 0;
      if (have >= cfg.maxCarry) return false;
      p.throwables = { ...p.throwables, [type]: Math.min(cfg.maxCarry, have + (item.count || 1)) };
      p.weapons[THROWABLE_WEAPON_ID].unlocked = true;
      const sel = p.weaponSkins?.[THROWABLE_WEAPON_ID];
      if (!((p.throwables[sel] || 0) > 0)) p.weaponSkins = { ...p.weaponSkins, [THROWABLE_WEAPON_ID]: type };
    } else if (wSpec && item.type !== 'fists') {
      // Un arma por grupo (shared/weaponGroups.js): la de una mano o la de dos manos que ya lleva cae al suelo
      const held = weaponHeldInGroup(p, item.type);
      if (held) {
        if (!manual) return false;
        this.dropWeaponSlot(p, held);
        p.equipped = item.type;
      }
      const slotState = p.weapons[item.type];
      const wasUnlocked = slotState.unlocked;
      slotState.unlocked = true;
      if (item.dropped) {
        // Arma que soltó otro jugador: trae justo la munición que tenía (sin el regalo del botín nuevo)
        const mag = Math.max(0, item.mag | 0);
        const reserve = Math.max(0, item.reserve | 0);
        if (wSpec.ownReserve) {
          if (!wasUnlocked) {
            slotState.mag = mag;
            slotState.reserve = reserve;
          } else slotState.reserve = (slotState.reserve || 0) + mag + reserve;
        } else if (!wasUnlocked) slotState.mag = mag;
        else p.reserveAmmo += mag;
      } else if (wSpec.ownReserve) {
        // Lanzacohetes y morteros: munición propia
        if (!wasUnlocked) slotState.mag = wSpec.magSize;
        slotState.reserve = (slotState.reserve || 0) + (wSpec.startAmmo || 2);
      } else if (!wasUnlocked) {
        slotState.mag = wSpec.magSize;
        p.reserveAmmo += wSpec.startAmmo || 30;
      } else {
        p.reserveAmmo += Math.round((wSpec.startAmmo || 24) * 0.75);
      }
      // Misma arma con otra apariencia: el modelo recogido pasa a ser el de esa ranura
      if (item.variant) p.weaponSkins = { ...p.weaponSkins, [item.type]: item.variant };
      if (p.equipped === 'fists' || (p.isBot && wSpec.slot > (WEAPONS[p.equipped]?.slot || 0))) {
        p.equipped = item.type;
      }
      // Accesorios que traía montados el arma
      if (item.sight || item.suppressor) {
        p.attachments ??= {};
        if (item.sight) p.attachments[item.sight] = true;
        if (item.suppressor) p.attachments.suppressor = true;
      }
    } else if (sightIdFromLootType(item.type)) {
      // Mira: va al inventario de accesorios de quien la recoge (el cliente la monta sola en el arma compatible)
      const sightId = sightIdFromLootType(item.type);
      p.attachments ??= {};
      if (p.attachments[sightId]) return false;
      p.attachments[sightId] = true;
    } else if (item.type === SUPPRESSOR_LOOT_TYPE) {
      // Silenciador: uno sirve para todas las armas con rosca (se enrosca en la que esté en la mano)
      p.attachments ??= {};
      if (p.attachments.suppressor) return false;
      p.attachments.suppressor = true;
    } else if (item.type === 'armor') {
      // Chaleco: deja el blindaje al máximo (si ya está lleno, se queda en el suelo)
      if ((p.armor || 0) >= ARMOR_MAX) return false;
      p.armor = ARMOR_MAX;
    } else if (item.type === 'shield') {
      // Escudo: uno nuevo (si el que lleva está entero, se queda en el suelo)
      if ((p.shield || 0) >= SHIELD_MAX) return false;
      p.shield = SHIELD_MAX;
    } else if (item.type === 'ammo') {
      p.reserveAmmo += LOOT_TYPES.ammo.amount;
    } else if (item.type === 'medkit') {
      if (p.medkits < 3) {
        p.medkits += 1;
      } else {
        return false;
      }
    } else if (item.type === 'bandage') {
      if (p.bandages < 5) {
        p.bandages += 1;
      } else {
        return false;
      }
    }

    this.loot.delete(item.id);
    // Evento público (todos quitan el objeto del mapa) sin el inventario de quien lo recogió...
    // (manual: recogido con E; si no, al pasar por encima: sin gesto de la mano para los demás)
    const publicEvent = { lootId: item.id, type: item.type, variant: item.variant, playerId: p.id, manual: manual || undefined };
    // ...y el inventario completo (incluida la mira recogida y sus accesorios) solo para el dueño
    const privateEvent = {
      ...publicEvent,
      sight: sightIdFromLootType(item.type) || item.sight || undefined,
      suppressor: item.type === SUPPRESSOR_LOOT_TYPE || item.suppressor || undefined,
      attachments: p.attachments,
      hp: p.hp,
      armor: p.armor || 0,
      shield: p.shield || 0,
      medkits: p.medkits,
      bandages: p.bandages,
      equipped: p.equipped,
      weapons: p.weapons,
      reserveAmmo: p.reserveAmmo,
      throwables: p.throwables,
      weaponSkins: p.weaponSkins
    };
    for (const other of this.players.values()) {
      if (other.isBot) continue;
      this.io.to(other.id).emit(S2C.LOOT_PICKED, other === p ? privateEvent : publicEvent);
    }
    return true;
  }
};
