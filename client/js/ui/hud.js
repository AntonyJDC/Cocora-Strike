// client/js/ui/hud.js
// HUD en partida: vida, aliento, munición, ranuras de armas, banners de avión/caída/paracaídas, tormenta,
// avisos contextuales [E], toasts, hitmarker, daño flotante y barra de vida del objetivo.
// Todo el refresco usa dirty-checking (ui/hudUpdater.js) para no tocar el DOM si nada cambió.

import { iconSvg, setIconText } from './icons.js';
import * as THREE from 'three';
import {
  WEAPONS,
  PARACHUTE_CONFIG,
  PLAYER_EYE_HEIGHT,
  PLAYER_CROUCH_EYE_HEIGHT,
  PLAYER_SLIDE_EYE_HEIGHT,
  PLAYER_PRONE_EYE_HEIGHT,
  SWIM_CONFIG,
  WATER_LEVEL,
  getWaterDepthAt,
  CLIENT_PERF_CONFIG,
  PLAYER_STATE,
  STORM_STATE
} from '/shared/mapData.js';
import {
  setTextIfChanged,
  setStyleIfChanged,
  toggleClassIfChanged,
  setAttrIfChanged,
  setDatasetIfChanged,
  updateWeaponSlotIfChanged,
  stepHudSensorThrottle,
  createDamageFlashState,
  triggerDamageFlash
} from './hudUpdater.js';
import { getWeaponVariant } from '/shared/weaponVariants.js';
import { SIGHTS } from '/shared/sights.js';
import { ARMOR_MAX } from '/shared/armor.js';
import { SHIELD_MAX } from '/shared/shield.js';
import { createWeaponCard } from './weaponCard.js';
import { lootItemLabel } from '../world/loot.js';
import { shieldPoseFor } from '../player/shieldProp.js';
import { ONE_HAND_WEAPON_IDS, TWO_HAND_WEAPON_IDS } from '/shared/weaponGroups.js';
import { setReticle } from './reticles.js';
import { keyHint, moveKeysHint } from '../core/settings.js';
import { seatLayout, vehicleHudInfo } from '../player/vehicleDriving.js';
import { VEHICLE_TYPES } from '/shared/vehicles.js';
import { VEHICLE_WEAPONS } from '/shared/vehicleWeapons.js';

/** Tecla configurada de una acción, para los avisos en mayúsculas ("[ESPACIO]", "[F]"). */
const K = (id) => keyHint(id).toUpperCase();

export const WEAPON_SVG_PATHS = {
  fists: 'M12 25 L28 23 L32 18 L106 14 L112 19 L32 25 L28 29 L12 29 Z',
  pistol: 'M32 12 L86 12 L86 19 L54 19 L48 33 L36 33 L41 19 L32 19 Z',
  revolver: 'M28 15 L44 15 L48 11 L66 11 L68 14 L94 14 L94 18 L68 18 L66 23 L50 23 L45 34 L34 33 L40 22 L28 19 Z',
  shotgun: 'M8 22 L28 16 L112 16 L112 20 L62 20 L58 24 L34 24 L20 31 L8 29 Z',
  smg: 'M20 15 L96 15 L96 19 L74 19 L74 28 L68 28 L68 20 L54 20 L56 34 L49 34 L47 20 L34 20 L30 31 L22 31 L26 19 L20 19 Z',
  assault_rifle: 'M8 18 L26 17 L28 14 L52 14 L55 10 L69 10 L71 14 L112 14 L112 18 L74 18 L70 22 L59 22 L61 34 L53 34 L51 22 L38 22 L33 32 L26 32 L30 22 L10 25 Z',
  rifle: 'M6 21 L26 16 L46 14 L112 15 L112 18 L78 18 L74 22 L58 22 L63 34 L54 35 L50 22 L36 22 L31 32 L24 32 L28 22 L6 26 Z',
  sniper: 'M4 21 L26 17 L48 17 L50 11 L78 11 L80 17 L116 17 L116 20 L74 20 L66 24 L56 32 L49 32 L53 22 L28 22 L8 27 Z',
  lmg_m60: 'M6 20 L24 16 L44 15 L48 11 L70 11 L72 15 L114 15 L114 19 L80 19 L76 25 L64 25 L60 34 L52 34 L56 23 L40 22 L34 31 L26 31 L30 22 L6 25 Z M60 26 L72 26 L70 33 L62 33 Z',
  hmg_m2: 'M10 13 L40 13 L40 10 L60 10 L60 13 L116 13 L116 18 L60 18 L60 24 L40 24 L40 20 L22 20 L22 27 L16 27 L16 20 L10 20 Z M44 24 L50 24 L56 35 L36 35 Z',
  rocket_launcher: 'M6 14 L114 14 L114 22 L6 22 Z M40 22 L48 22 L46 32 L40 32 Z M62 22 L70 22 L68 30 L62 30 Z M2 12 L8 12 L8 24 L2 24 Z',
  javelin: 'M4 15 L100 13 L112 11 L116 13 L116 23 L112 25 L100 23 L4 21 Z M58 6 L84 6 L84 13 L58 13 Z M66 23 L72 23 L72 31 L66 31 Z',
  mortar_60mm: 'M30 30 L84 8 L90 13 L36 34 Z M40 30 L28 36 L64 36 Z M58 22 L60 36 L64 36 L62 20 Z',
  tatuco: 'M8 16 L104 16 L112 18 L104 20 L8 20 Z M24 20 L32 20 L30 30 L24 30 Z M50 20 L56 20 L56 28 L50 28 Z',
  throwable: 'M52 12 L66 12 L66 8 L72 8 L76 12 L80 14 L72 16 C82 20 82 34 66 36 L54 36 C38 34 38 20 52 16 Z'
};

/** Nombre del arma en mano: los explosivos y las armas blancas muestran la variante concreta (molotov, cuchillo táctico…). */
function equippedWeaponName(wKey, localPlayer) {
  if (wKey === 'throwable' || wKey === 'fists') {
    const v = getWeaponVariant(wKey, localPlayer.weaponSkins?.[wKey]);
    if (v) return v.label.replace(/\s*\((v2|época)\)$/i, '');
  }
  return (WEAPONS[wKey] || WEAPONS.fists).name;
}

const HP_GRAD_HIGH = 'linear-gradient(90deg, #16a34a, #22c55e, #4ade80)';
const HP_GRAD_MID = 'linear-gradient(90deg, #d97706, #f59e0b)';
const HP_GRAD_LOW = 'linear-gradient(90deg, #b91c1c, #ef4444)';

/**
 * @param {object} deps
 * @param {object} deps.ui elementos de queryUiElements()
 * @param {object} deps.localPlayer LocalPlayerController
 * @param {THREE.Camera} deps.camera cámara principal (proyección de daño flotante y mirada para [E])
 * @param {object} deps.world VoxelWorld (findBestInteractable, stormAtmosphereFactor)
 * @param {object} deps.hudCache caché de dirty-checking compartida con main.js
 * @param {object} deps.hudSensorState limitador de sensores compartido con main.js
 * @param {() => object|null} deps.getMap mapa actual
 * @param {() => object|null} deps.getPlaneState estado actual del avión
 * @param {() => object|null} deps.getStormState estado actual de la tormenta
 */
export function createHud({ ui, localPlayer, camera, world, hudCache, hudSensorState, getMap, getPlaneState, getStormState }) {
  let weaponCard = null;
  let currentInteractable = null;
  let hitmarkerTimeout = null;
  let toastTimeout = null;
  let targetHudTimeout = null;
  const damageFlashState = createDamageFlashState();
  const projVec = new THREE.Vector3();
  const hudLookDir = new THREE.Vector3();

  /** @param {string} msg @param {string} [icon] nombre en ui/icons.js */
  function showToast(msg, icon = '') {
    setIconText(ui.statusToast, icon, msg);
    ui.statusToast.classList.remove('hidden');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => ui.statusToast.classList.add('hidden'), 2200);
  }

  function spawnFloatingDamage(hitPoint, damage, isCrit = false, armorDamage = 0, shieldDamage = 0) {
    if (!ui.floatingDmgLayer || !hitPoint) return;
    projVec.set(hitPoint.x, hitPoint.y + 0.4, hitPoint.z);
    projVec.project(camera);

    let sx = (projVec.x * 0.5 + 0.5) * window.innerWidth;
    let sy = (-projVec.y * 0.5 + 0.5) * window.innerHeight;
    if (projVec.z > 1) {
      sx = window.innerWidth * 0.5;
      sy = window.innerHeight * 0.46;
    }

    const el = document.createElement('div');
    // Golpe que se comió el blindaje: en gris con el escudo (y lo que pasó a la salud, si algo pasó)
    const armorOnly = armorDamage > 0 && damage <= 0;
    // Lo paró el escudo antidisturbios: en azul, sin nada a la salud
    const shieldOnly = shieldDamage > 0 && damage <= 0 && armorDamage <= 0;
    el.className = `dmg-pop${isCrit ? ' crit' : ''}${armorOnly ? ' armor' : ''}${shieldOnly ? ' shield' : ''}`;
    el.style.left = `${sx + (Math.random() - 0.5) * 24}px`;
    el.style.top = `${sy}px`;
    const hpText = isCrit ? `-${damage} ★` : `-${damage}`;
    if (shieldOnly) setIconText(el, 'shield-check', `BLOQUEADO -${shieldDamage}`);
    else if (armorOnly) setIconText(el, 'shield', `-${armorDamage}`);
    else {
      el.textContent = hpText;
      if (armorDamage > 0) el.insertAdjacentHTML('beforeend', ` ${iconSvg('shield')}-${Number(armorDamage)}`);
    }
    ui.floatingDmgLayer.appendChild(el);
    setTimeout(() => el.remove(), 750);
  }

  function showEnemyHealthFeedback(name, hp, maxHp = 100) {
    if (!ui.targetHud) return;
    const clampedHp = Math.max(0, Math.ceil(hp));
    const pct = Math.max(0, Math.min(100, (clampedHp / (maxHp || 100)) * 100));

    ui.targetHudName.textContent = name || 'Enemigo';
    ui.targetHudHp.textContent = `${clampedHp} / ${maxHp}`;
    ui.targetHudFill.style.width = `${pct}%`;
    ui.targetHudFill.style.background =
      pct > 55
        ? 'linear-gradient(90deg, #16a34a, #4ade80)'
        : pct > 25
        ? 'linear-gradient(90deg, #f59e0b, #fbbf24)'
        : 'linear-gradient(90deg, #dc2626, #ef4444)';

    ui.targetHud.classList.remove('hidden');
    clearTimeout(targetHudTimeout);
    targetHudTimeout = setTimeout(() => ui.targetHud.classList.add('hidden'), 2200);
  }

  // Granada aturdidora: pantalla blanca que se desvanece durante el aturdimiento
  let stunEl = null;
  function flashStun(ms = 3000) {
    if (!stunEl) {
      stunEl = document.createElement('div');
      stunEl.style.cssText = 'position:fixed;inset:0;background:#fff;pointer-events:none;z-index:40;opacity:0;transition:opacity 0s';
      document.body.appendChild(stunEl);
    }
    stunEl.style.transition = 'opacity 0s';
    stunEl.style.opacity = '0.96';
    void stunEl.offsetWidth;
    stunEl.style.transition = `opacity ${Math.max(400, ms)}ms ease-in`;
    stunEl.style.opacity = '0';
  }

  function flashDamage(colorRgba = 'rgba(239, 68, 68, 0.65)') {
    triggerDamageFlash(
      damageFlashState,
      ui.damageFlash,
      colorRgba,
      CLIENT_PERF_CONFIG.damageFlashDurationMs
    );
  }

  function showHitmarker(isHeadshot = false) {
    ui.hitmarker.classList.remove('hidden');
    ui.hitmarker.classList.toggle('headshot', Boolean(isHeadshot));
    clearTimeout(hitmarkerTimeout);
    hitmarkerTimeout = setTimeout(() => ui.hitmarker.classList.add('hidden'), 150);
  }

  function updateSlotClass(el, weaponKey, spec = null) {
    if (!el) return;
    // Espectando: solo se conoce el arma en mano del otro jugador
    const unlocked = spec ? spec.equipped === weaponKey : Boolean(localPlayer.weapons[weaponKey]?.unlocked);
    const active = (spec ? spec.equipped : localPlayer.equipped) === weaponKey;
    updateWeaponSlotIfChanged(hudCache, `slot_${weaponKey}`, el, unlocked, active);
  }

  /** Nombre corto de cada arma en la barra de ranuras (el modelo que se ve en la mano: shared/weaponVariants.js). */
  const SLOT_SHORT = {
    pistol: 'Makarov', revolver: '.357', shotgun: '870', smg: 'MP5', assault_rifle: 'M4A1', rifle: 'AK-47', sniper: 'AWM',
    lmg_m60: 'M249', hmg_m2: 'M2 .50', rocket_launcher: 'RPG-7', javelin: 'Javelin', mortar_60mm: 'Mortero', tatuco: 'Tatuco'
  };
  const GROUP_EMPTY = { oneHand: '1 mano', twoHand: '2 manos' };

  /** Ranura de un grupo: encendida si se lleva un arma de él, activa si es la de la mano, con el nombre del arma. */
  function updateGroupSlot(el, group, ids, owner, spec) {
    if (!el) return;
    const active = ids.includes(owner.equipped);
    let held = active ? owner.equipped : null;
    if (!held && !spec) held = ids.find((id) => localPlayer.weapons[id]?.unlocked) || null;
    updateWeaponSlotIfChanged(hudCache, `slot_${group}`, el, Boolean(held), active);
    const name = el.querySelector('.slot-name');
    if (name) setTextIfChanged(hudCache, `slotName_${group}`, name, held ? SLOT_SHORT[held] || held : GROUP_EMPTY[group]);
  }

  /** Partida de práctica: la zona no se cierra (el rótulo lo dice en vez de una cuenta atrás congelada). */
  let practiceMode = false;
  // Modo Equipos: la «zona» es el área de combate fija y su reloj, el de la ronda ({ round, unlimited } o null)
  let teamMode = null;

  // Panel de conducción (se crea la primera vez que se sube a un vehículo): km/h, vida, asientos y teclas
  let vehHud = null;
  function ensureVehicleHud() {
    if (vehHud) return vehHud;
    const root = document.createElement('div');
    root.className = 'vehicle-hud hidden';
    root.innerHTML =
      '<div class="vh-title"></div><div class="vh-speed"><b>0</b><span>km/h</span><em class="vh-alt hidden"></em></div>' +
      `<div class="vh-warn hidden">${iconSvg('triangle-alert')} SIN PILOTO</div>` +
      '<div class="vh-hp"><div class="vh-hp-fill"></div></div><div class="vh-seats"></div><div class="vh-keys"></div>';
    (ui.interactPrompt?.parentElement || document.body).appendChild(root);
    vehHud = {
      root,
      title: root.querySelector('.vh-title'),
      speed: root.querySelector('.vh-speed b'),
      hp: root.querySelector('.vh-hp'),
      hpFill: root.querySelector('.vh-hp-fill'),
      seats: root.querySelector('.vh-seats'),
      keys: root.querySelector('.vh-keys'),
      alt: root.querySelector('.vh-alt'),
      warn: root.querySelector('.vh-warn')
    };
    return vehHud;
  }

  function updateVehicleHud() {
    const inside = localPlayer.alive && localPlayer.state === PLAYER_STATE.VEHICLE && localPlayer.vehicleId;
    if (!inside) {
      if (vehHud) toggleClassIfChanged(hudCache, 'vehHudHidden', vehHud.root, 'hidden', true);
      return;
    }
    const row = world.vehicleView?.latest(localPlayer.vehicleId);
    const veh = localPlayer.vehiclePred || row;
    const type = veh && VEHICLE_TYPES[veh.type];
    if (!type) return;
    const h = ensureVehicleHud();
    toggleClassIfChanged(hudCache, 'vehHudHidden', h.root, 'hidden', false);
    // Helicóptero: altura sobre el suelo (o la azotea) bajo él y si alguien lo pilota
    const map = getMap?.();
    const altitude = type.flight && map ? veh.y - map.getGroundHeightAt(veh.x, veh.z, veh.y + 0.45) : 0;
    const pilotless = Boolean(type.flight) && !(row?.occupants || '').split(',')[0];
    const info = vehicleHudInfo({ type: veh.type, speed: veh.speed, hp: row?.hp ?? veh.hp, altitude, pilotless }, localPlayer.seat);
    setTextIfChanged(hudCache, 'vehTitle', h.title, `${info.name.toUpperCase()} · ${info.seatName}`);
    setTextIfChanged(hudCache, 'vehSpeed', h.speed, String(info.kmh));
    toggleClassIfChanged(hudCache, 'vehHpHidden', h.hp, 'hidden', info.hpPct == null);
    if (info.hpPct != null) setStyleIfChanged(hudCache, 'vehHpW', h.hpFill, 'width', `${info.hpPct}%`);
    toggleClassIfChanged(hudCache, 'vehAltHidden', h.alt, 'hidden', info.altitude == null);
    if (info.altitude != null) setTextIfChanged(hudCache, 'vehAlt', h.alt, `ALT ${info.altitude} m`);
    toggleClassIfChanged(hudCache, 'vehWarnHidden', h.warn, 'hidden', !info.pilotless);
    const occ = row?.occupants || '';
    const layout = seatLayout(occ, type.seats.length, occ.split(',')[localPlayer.seat] || '');
    if (localPlayer.seat >= 0 && localPlayer.seat < layout.length) layout[localPlayer.seat] = 'self';
    const seatsHtml = layout.map((s, i) => `<span class="vh-seat ${s}" title="${vehicleHudInfo({ type: veh.type, speed: 0, hp: 0 }, i).seatName}"></span>`).join('');
    if (hudCache.vehSeats !== seatsHtml) {
      hudCache.vehSeats = seatsHtml;
      h.seats.innerHTML = seatsHtml;
    }
    const driving = localPlayer.seat === 0;
    // Puesto de armas (torreta, cañón, helicóptero): cada arma con su munición, o «recargando»
    const mount = localPlayer.vehicleMount?.();
    let weaponsTxt = '';
    if (mount) {
      const now = performance.now();
      weaponsTxt = mount.mount.weapons
        .map((id, w) => {
          const spec = VEHICLE_WEAPONS[id];
          const own = localPlayer.vehicleAmmo?.[w];
          const reloading = (own && own.reloadUntil > now) || (w === 0 ? row?.treload : row?.treload2) > 0;
          const ammo = (w === 0 ? row?.tammo : row?.tammo2) ?? own?.ammo ?? spec.magSize;
          const btn = mount.mount.weapons.length > 1 ? (w === 0 ? 'Clic izq.: ' : 'Clic der.: ') : 'Clic: ';
          return `${btn}${spec.name} ${reloading ? '(recargando)' : `· ${ammo}`}`;
        })
        .join(' · ');
    }
    const keys =
      (weaponsTxt ? `${weaponsTxt} · ` : '') +
      `[${K('interact')}] Bajar · ` +
      (type.seats.length > 1 ? `[${K('seat')}] Asiento · ` : '') +
      (driving && type.flight
        ? `[${K('jump')}] Subir · [${K('crouch')}] Bajar · [${K('sprint')}] Rápido`
        : driving
        ? `[${K('jump')}] Freno de mano` + (type.boost ? ` · [${K('sprint')}] Turbo` : '')
        : localPlayer.seatIsArmed?.()
        ? 'Dispara por tu ventana'
        : mount
        ? 'Apunta con el ratón'
        : 'Pasajero');
    setTextIfChanged(hudCache, 'vehKeys', h.keys, keys);
  }

  function updateHUD(dt = 0.016) {
    updateVehicleHud();
    if (!localPlayer.active) return;
    const currentMap = getMap();
    const planeState = getPlaneState();
    const stormState = getStormState();

    // Eliminado siguiendo a alguien: la vida y el arma que se ven son las suyas
    const spec = localPlayer.spectatedTarget?.() || null;
    const hpNow = spec ? Number(spec.hp) || 0 : localPlayer.hp;
    const hpMax = spec ? Number(spec.maxHp) || 100 : Number(localPlayer.maxHp) || 100;
    const hpPct = Math.round(Math.max(0, Math.min(100, (hpNow / hpMax) * 100)) * 10) / 10;
    if (hudCache.hpPct !== hpPct) {
      hudCache.hpPct = hpPct;
      ui.hpFill.style.width = `${hpPct}%`;
    }
    toggleClassIfChanged(hudCache, 'hpLow', ui.hpFill.parentElement, 'low', hpPct > 0 && hpPct <= 30);
    const hpGrad = hpPct > 45 ? HP_GRAD_HIGH : hpPct > 22 ? HP_GRAD_MID : HP_GRAD_LOW;
    setStyleIfChanged(hudCache, 'hpBg', ui.hpFill, 'background', hpGrad);

    const hpLabel = `${Math.ceil(hpNow)}/${hpMax}`;
    if (hudCache.hpCeil !== hpLabel) {
      hudCache.hpCeil = hpLabel;
      setTextIfChanged(hudCache, 'hpText', ui.hpText, hpLabel);
    }

    // Blindaje (barra gris bajo la salud): vacío se ve apagado, para recordar que existe el chaleco
    if (ui.armorFill) {
      const armorNow = Math.max(0, Math.min(ARMOR_MAX, Number(spec ? spec.armor : localPlayer.armor) || 0));
      const armorPct = Math.round((armorNow / ARMOR_MAX) * 1000) / 10;
      setStyleIfChanged(hudCache, 'armorW', ui.armorFill, 'width', `${armorPct}%`);
      setTextIfChanged(hudCache, 'armorText', ui.armorText, String(Math.ceil(armorNow)));
      toggleClassIfChanged(hudCache, 'armorEmpty', ui.armorBar, 'empty', armorNow <= 0);
    }

    // Escudo antidisturbios (barra azul, solo si lleva uno): levantado o a la espalda según el arma
    if (ui.shieldFill) {
      const shieldNow = Math.max(0, Math.min(SHIELD_MAX, Number(spec ? spec.shield : localPlayer.shield) || 0));
      toggleClassIfChanged(hudCache, 'shieldHidden', ui.shieldBar, 'hidden', shieldNow <= 0);
      if (shieldNow > 0) {
        setStyleIfChanged(hudCache, 'shieldW', ui.shieldFill, 'width', `${Math.round((shieldNow / SHIELD_MAX) * 1000) / 10}%`);
        setTextIfChanged(hudCache, 'shieldText', ui.shieldText, String(Math.ceil(shieldNow)));
        const who = spec || localPlayer;
        const pose = shieldPoseFor({ equipped: who.equipped, state: who.state, moveMode: who.moveMode, healing: who.isHealing, emote: who.emoteId || who.emote });
        setTextIfChanged(hudCache, 'shieldPose', ui.shieldPose, pose === 'front' ? '· al frente' : pose === 'back' ? '· a la espalda' : '· guardado');
      }
    }

    // Aliento: visible mientras se gasta (cabeza bajo el agua) o se recupera; aviso al ahogarse
    const breath = Math.max(0, Math.min(SWIM_CONFIG.maxBreath, localPlayer.breath ?? SWIM_CONFIG.maxBreath));
    const showBreath = Boolean(localPlayer.alive && breath < SWIM_CONFIG.maxBreath);
    toggleClassIfChanged(hudCache, 'breathHidden', ui.breathBar, 'hidden', !showBreath);
    if (showBreath && ui.breathFill) {
      const breathPct = Math.round(((breath / SWIM_CONFIG.maxBreath) * 100) * 2) / 2;
      if (hudCache.breathPct !== breathPct) {
        hudCache.breathPct = breathPct;
        ui.breathFill.style.width = `${breathPct}%`;
      }
      toggleClassIfChanged(hudCache, 'breathLow', ui.breathFill, 'low', breath < 30);
    }
    const drowning = Boolean(localPlayer.alive && breath <= 0);
    toggleClassIfChanged(hudCache, 'drownHidden', ui.drownWarning, 'hidden', !drowning);
    // Bajo el agua (primera persona buceando): velo verde azulado sobre la imagen
    const cam = localPlayer.camera;
    const underwater = Boolean(
      localPlayer.alive && cam && localPlayer.currentMap && cam.position.y < WATER_LEVEL &&
        getWaterDepthAt(localPlayer.currentMap, cam.position.x, cam.position.z) > 0
    );
    toggleClassIfChanged(hudCache, 'underwaterHidden', ui.underwaterTint, 'hidden', !underwater);

    if (hudCache.medkits !== localPlayer.medkits) {
      hudCache.medkits = localPlayer.medkits;
      setTextIfChanged(hudCache, 'medkitText', ui.medkitCount, String(localPlayer.medkits));
    }
    // Explosivos que lleva (todos los tipos): el atajo [G] lanza el que está elegido
    const throwableCount = localPlayer.throwableCount?.() ?? 0;
    if (ui.grenadeCount && hudCache.grenades !== throwableCount) {
      hudCache.grenades = throwableCount;
      setTextIfChanged(hudCache, 'grenadeText', ui.grenadeCount, String(throwableCount));
    }
    if (ui.bandageCount && hudCache.bandages !== localPlayer.bandages) {
      hudCache.bandages = localPlayer.bandages;
      setTextIfChanged(hudCache, 'bandageText', ui.bandageCount, String(localPlayer.bandages));
    }
    if (hudCache.kills !== localPlayer.kills) {
      hudCache.kills = localPlayer.kills;
      setTextIfChanged(hudCache, 'killsText', ui.killsCount, String(localPlayer.kills));
    }

    // Consultas contextuales pesadas (isConcealedInBush + findBestInteractable) limitadas a máximo 10 Hz
    const canSenseGround = Boolean(localPlayer.alive && !localPlayer.downed && localPlayer.state === PLAYER_STATE.GROUND);
    if (stepHudSensorThrottle(hudSensorState, dt, canSenseGround)) {
      hudSensorState.concealed = Boolean(
        currentMap &&
          (localPlayer.isCrouching || localPlayer.isSliding || localPlayer.isProne) &&
          currentMap.isConcealedInBush(localPlayer.x, localPlayer.z)
      );

      if (ui.interactPrompt) {
        camera.getWorldDirection(hudLookDir);
        const eyeH = localPlayer.isSliding
          ? PLAYER_SLIDE_EYE_HEIGHT
          : localPlayer.isProne
          ? PLAYER_PRONE_EYE_HEIGHT
          : localPlayer.isCrouching
          ? PLAYER_CROUCH_EYE_HEIGHT
          : PLAYER_EYE_HEIGHT;
        const found = world.findBestInteractable(
          localPlayer.x,
          localPlayer.y,
          localPlayer.z,
          localPlayer.y + eyeH,
          hudLookDir.x,
          hudLookDir.y,
          hudLookDir.z
        );
        hudSensorState.interactable = found;
      }
    } else if (canSenseGround && !(localPlayer.isCrouching || localPlayer.isSliding || localPlayer.isProne)) {
      // Salir de sigilo visualmente al instante si deja de agacharse/deslizarse sin esperar 100 ms
      hudSensorState.concealed = false;
    }

    currentInteractable = hudSensorState.interactable;

    if (ui.stealthBadge) {
      toggleClassIfChanged(hudCache, 'stealthHidden', ui.stealthBadge, 'hidden', !hudSensorState.concealed);
    }

    if (ui.interactPrompt) {
      const showInteract = Boolean(canSenseGround && currentInteractable);
      if (showInteract) {
        setTextIfChanged(hudCache, 'interactText', ui.interactPrompt, currentInteractable.promptText);
      }
      toggleClassIfChanged(hudCache, 'interactHidden', ui.interactPrompt, 'hidden', !showInteract);
      // Arma del suelo: sus características frente a la que se soltaría (weaponCard.js)
      weaponCard ??= createWeaponCard({ parent: ui.interactPrompt.parentElement, player: localPlayer, label: lootItemLabel });
      weaponCard.update(showInteract && currentInteractable.kind === 'loot' && !localPlayer.aimingZoom ? world.lootItemsData.get(currentInteractable.id) : null);
    }

    const owner = spec || localPlayer;
    const wKey = (WEAPONS[owner.equipped] ? owner.equipped : null) || 'fists';
    const wSpec = WEAPONS[wKey] || WEAPONS.fists;
    const wState = localPlayer.weapons[wKey];
    const nameKey = (spec ? `${spec.id}|` : '') + (wKey === 'throwable' || wKey === 'fists' ? `${wKey}|${owner.weaponSkins?.[wKey]}` : wKey);
    if (hudCache.weaponKey !== nameKey) {
      hudCache.weaponKey = nameKey;
      setTextIfChanged(hudCache, 'weaponName', ui.weaponName, equippedWeaponName(wKey, owner).toUpperCase());
      setAttrIfChanged(hudCache, 'weaponIconD', ui.weaponIconPath, 'd', WEAPON_SVG_PATHS[wKey] || WEAPON_SVG_PATHS.fists);
    }

    if (spec) {
      // La munición del otro jugador no se envía: solo su arma
      hudCache.ammoCurNum = -1;
      hudCache.ammoResNum = -1;
      setTextIfChanged(hudCache, 'ammoCur', ui.ammoCurrent, wSpec.magSize === 0 ? '∞' : '—');
      setTextIfChanged(hudCache, 'ammoRes', ui.ammoReserve, spec.reloading ? ' recargando' : '');
      setStyleIfChanged(hudCache, 'wChargeW', ui.weaponChargeFill, 'width', '100%');
    } else if (wSpec.throwable) {
      // Explosivos: cuántos quedan del tipo en mano y, aparte, del total
      const throwables = localPlayer.throwables || {};
      const inHand = throwables[localPlayer.weaponSkins?.throwable] || 0;
      let total = 0;
      for (const k in throwables) total += throwables[k];
      hudCache.ammoCurNum = -1;
      hudCache.ammoResNum = -1;
      setTextIfChanged(hudCache, 'ammoCur', ui.ammoCurrent, String(inHand));
      setTextIfChanged(hudCache, 'ammoRes', ui.ammoReserve, total > inHand ? `/${total}` : '');
      setStyleIfChanged(hudCache, 'wChargeW', ui.weaponChargeFill, 'width', inHand > 0 ? '100%' : '0%');
    } else if (wSpec.magSize === 0) {
      hudCache.ammoCurNum = -1;
      hudCache.ammoResNum = -1;
      setTextIfChanged(hudCache, 'ammoCur', ui.ammoCurrent, '∞');
      setTextIfChanged(hudCache, 'ammoRes', ui.ammoReserve, '');
      setStyleIfChanged(hudCache, 'wChargeW', ui.weaponChargeFill, 'width', '100%');
    } else {
      const curMag = wState ? wState.mag : 0;
      if (hudCache.ammoCurNum !== curMag) {
        hudCache.ammoCurNum = curMag;
        setTextIfChanged(hudCache, 'ammoCur', ui.ammoCurrent, String(curMag));
      }
      // Lanzacohetes y morteros muestran su munición propia
      const reserve = wSpec.ownReserve ? (wState?.reserve || 0) : localPlayer.reserveAmmo;
      if (hudCache.ammoResNum !== reserve) {
        hudCache.ammoResNum = reserve;
        setTextIfChanged(hudCache, 'ammoRes', ui.ammoReserve, `/${reserve}`);
      }
      if (ui.weaponChargeFill) {
        const rawMagPct = localPlayer.reloading
          ? Math.min(100, ((performance.now() - localPlayer.reloadStart) / Math.max(1, localPlayer.reloadDuration)) * 100)
          : Math.max(0, Math.min(100, (curMag / wSpec.magSize) * 100));
        const magPct = Math.round(rawMagPct * 2) / 2;
        if (hudCache.magPct !== magPct) {
          hudCache.magPct = magPct;
          setStyleIfChanged(hudCache, 'wChargeW', ui.weaponChargeFill, 'width', `${magPct}%`);
        }
      }
    }

    updateSlotClass(ui.slotFists, 'fists', spec);
    // Ranuras 2 (una mano) y 3 (dos manos / pesada): el arma que se lleva de ese grupo, con su nombre corto
    updateGroupSlot(ui.slotOneHand, 'oneHand', ONE_HAND_WEAPON_IDS, owner, spec);
    updateGroupSlot(ui.slotTwoHand, 'twoHand', TWO_HAND_WEAPON_IDS, owner, spec);
    updateSlotClass(ui.slotThrowable, 'throwable', spec);

    const isReloading = Boolean(localPlayer.reloading);
    toggleClassIfChanged(hudCache, 'reloadHidden', ui.reloadWrap, 'hidden', !isReloading);
    if (isReloading) {
      const prog = Math.round(
        Math.min(100, ((performance.now() - localPlayer.reloadStart) / Math.max(1, localPlayer.reloadDuration)) * 100)
      );
      if (hudCache.reloadProg !== prog) {
        hudCache.reloadProg = prog;
        setStyleIfChanged(hudCache, 'reloadW', ui.reloadFill, 'width', `${prog}%`);
      }
    }

    if (ui.healWrap) {
      // La misma barra muestra la mecha del explosivo mientras se cocina ([G] o clic mantenido)
      const cookLeft = localPlayer.alive ? localPlayer.grenadeCookLeftMs?.() ?? -1 : -1;
      const cooking = cookLeft >= 0;
      const showHeal = Boolean(localPlayer.isHealing && localPlayer.alive);
      toggleClassIfChanged(hudCache, 'healHidden', ui.healWrap, 'hidden', !showHeal && !cooking);
      if (cooking) {
        setTextIfChanged(hudCache, 'healLabel', ui.healLabel, 'SIN SEGURO · SUELTA PARA LANZAR');
        const remTenths = Math.round(cookLeft / 100);
        if (hudCache.healRemTenths !== remTenths) {
          hudCache.healRemTenths = remTenths;
          setTextIfChanged(hudCache, 'healTimer', ui.healTimer, `${(remTenths / 10).toFixed(1)}s`);
        }
        const pctCook = Math.round((cookLeft / Math.max(1, localPlayer.grenadeCookFuseMs || 1)) * 100);
        if (hudCache.healPct !== pctCook) {
          hudCache.healPct = pctCook;
          setStyleIfChanged(hudCache, 'healW', ui.healFill, 'width', `${pctCook}%`);
        }
      } else if (showHeal) {
        const elapsedHeal = performance.now() - localPlayer.healStart;
        const dur = Math.max(1, localPlayer.healDuration);
        const pctHeal = Math.round(Math.min(100, (elapsedHeal / dur) * 100));
        const remTenths = Math.max(0, Math.round(((dur - elapsedHeal) / 1000) * 10));
        const healLabel =
          localPlayer.healItemType === 'bandage' ? 'APLICANDO VENDA...' : 'APLICANDO BOTIQUÍN...';
        setTextIfChanged(hudCache, 'healLabel', ui.healLabel, healLabel);
        if (hudCache.healRemTenths !== remTenths) {
          hudCache.healRemTenths = remTenths;
          setTextIfChanged(hudCache, 'healTimer', ui.healTimer, `${(remTenths / 10).toFixed(1)}s`);
        }
        if (hudCache.healPct !== pctHeal) {
          hudCache.healPct = pctHeal;
          setStyleIfChanged(hudCache, 'healW', ui.healFill, 'width', `${pctHeal}%`);
        }
      }
    }

    // Miras: óptica con máscara (2.5x/3x/4x/nocturna/francotirador), punto rojo/holográfica o nada. El dibujo de la
    // retícula solo se rehace al cambiar de mira (scope.key); el resto son conmutadores de clase con caché.
    const scope = localPlayer.getScopeInfo();
    const sniperScoped = scope.mode === 'scope';
    const reflexOn = scope.mode === 'dot';
    const nvOn = sniperScoped && scope.nv;
    toggleClassIfChanged(hudCache, 'scopeHidden', ui.sniperScopeOverlay, 'hidden', !sniperScoped);
    toggleClassIfChanged(hudCache, 'scopeWide', ui.sniperScopeOverlay, 'wide', sniperScoped && Boolean(scope.wide));
    toggleClassIfChanged(hudCache, 'reflexHidden', ui.reflexReticle, 'hidden', !reflexOn);
    toggleClassIfChanged(hudCache, 'nvHidden', ui.nvOverlay, 'hidden', !nvOn);
    toggleClassIfChanged(hudCache, 'nvActive', ui.gameContainer, 'nv-active', nvOn);
    if (hudCache.scopeKey !== scope.key) {
      hudCache.scopeKey = scope.key;
      if (sniperScoped) {
        setReticle(ui.scopeReticle, scope.reticle);
        if (ui.scopeReticle) ui.scopeReticle.style.color = scope.color;
        setTextIfChanged(hudCache, 'scopeTelemetry', ui.scopeTelemetry, `${scope.label}${scope.zoomLabel ? ` ${scope.zoomLabel}` : ''} · CALIBRADA`);
      } else if (reflexOn) {
        setReticle(ui.reflexReticle, scope.reticle);
        if (ui.reflexReticle) ui.reflexReticle.style.color = scope.color;
      }
    }

    // Texto de la mira montada junto al nombre del arma ("Mira 3x", "Punto rojo", francotirador: su zoom)
    let sightText = '';
    if (!spec) {
      const sightId = localPlayer.getActiveSightId();
      if (wKey === 'sniper') {
        sightText = `Zoom ${localPlayer.currentSniperZoom().label}${sightId === 'night' ? ' · NV' : ''}`;
      } else if (sightId !== 'iron') {
        sightText = SIGHTS[sightId].piggyback ? `${SIGHTS[sightId].short} + micro${localPlayer.usingPiggyback() ? ' (activa)' : ''}` : SIGHTS[sightId].short;
      }
      if (localPlayer.isSuppressorActive()) sightText = sightText ? `${sightText} · Silenciador` : 'Silenciador';
    }
    if (hudCache.sightText !== sightText) {
      hudCache.sightText = sightText;
      setTextIfChanged(hudCache, 'weaponSight', ui.weaponSight, sightText);
      toggleClassIfChanged(hudCache, 'weaponSightHidden', ui.weaponSight, 'hidden', !sightText);
    }

    if (ui.crosshair) {
      setDatasetIfChanged(hudCache, 'chWeapon', ui.crosshair, 'weapon', wKey);
      const adsStr = localPlayer.aimingZoom && localPlayer.state === PLAYER_STATE.GROUND ? 'true' : 'false';
      setDatasetIfChanged(hudCache, 'chAds', ui.crosshair, 'ads', adsStr);
      // La cruz se abre hasta donde puede caer la bala ahora mismo (correr, saltar, agacharse: shared/spread.js)
      const spreadPx = localPlayer.alive && !spec ? (Math.tan(localPlayer.currentSpread() / 2) * window.innerHeight) / 2 / Math.tan((camera.fov * Math.PI) / 360) : 0;
      const gap = `${Math.round(Math.min(46, (adsStr === 'true' ? 4 : 5) + spreadPx))}px`;
      if (hudCache.chGap !== gap) {
        hudCache.chGap = gap;
        ui.crosshair.style.setProperty('--ch-gap', gap);
      }
      // Apuntando por la mira de hierro en primera persona: el alza y el guion ya son la mira (sin cruz encima)
      const ironAds = adsStr === 'true' && localPlayer.viewMode === 'first' && (localPlayer.fpRig?.adsBlend ?? 0) > 0.6 && wKey !== 'fists' && wKey !== 'throwable';
      setDatasetIfChanged(hudCache, 'chReticle', ui.crosshair, 'reticle', reflexOn || ironAds || scope.mode === 'optic' ? 'on' : 'off');
      setStyleIfChanged(hudCache, 'chOpacity', ui.crosshair, 'opacity', sniperScoped || localPlayer.mountView?.() === 'sight' ? '0' : '1');
    }

    if (!localPlayer.alive) {
      setTextIfChanged(
        hudCache,
        'actionBannerText',
        ui.actionBanner,
        localPlayer.spectatorLabel?.() || 'ELIMINADO\nObservando el desenlace en el Valle del Cocora...'
      );
      toggleClassIfChanged(hudCache, 'actionBannerHidden', ui.actionBanner, 'hidden', false);
    } else if (localPlayer.state === PLAYER_STATE.PLANE) {
      const alt = Math.round(localPlayer.currentGroundClearance);
      const rawLabel = planeState?.label || 'AC-130J Ghostrider';
      const disembark = Boolean(localPlayer.isCabinDisembarking);
      if (
        hudCache.bannerMode !== 'plane' ||
        hudCache.bannerAlt !== alt ||
        hudCache.bannerPlaneLabel !== rawLabel ||
        hudCache.bannerDisembark !== disembark
      ) {
        hudCache.bannerMode = 'plane';
        hudCache.bannerAlt = alt;
        hudCache.bannerPlaneLabel = rawLabel;
        hudCache.bannerDisembark = disembark;
        const airLabel = rawLabel.toUpperCase();
        const text = disembark
          ? `${airLabel}\nAvanzando por la bodega hacia la rampa...`
          : `${airLabel} · ${alt} m\n[${K('jump')}] o [${K('parachute')}] Saltar · [${K('camera')}] Cambiar vista`;
        setTextIfChanged(hudCache, 'actionBannerText', ui.actionBanner, text);
      }
      toggleClassIfChanged(hudCache, 'actionBannerHidden', ui.actionBanner, 'hidden', false);
    } else if (localPlayer.state === PLAYER_STATE.SKYDIVING) {
      const alt = Math.round(localPlayer.currentGroundClearance);
      const spdTenths = Math.round(localPlayer.currentDescentSpeed * 10);
      if (hudCache.bannerMode !== 'skydiving' || hudCache.bannerAlt !== alt || hudCache.bannerSpd !== spdTenths) {
        hudCache.bannerMode = 'skydiving';
        hudCache.bannerAlt = alt;
        hudCache.bannerSpd = spdTenths;
        const spd = (spdTenths / 10).toFixed(1);
        setTextIfChanged(
          hudCache,
          'actionBannerText',
          ui.actionBanner,
          `CAÍDA LIBRE · ${alt} m\n${spd} m/s · [${K('jump')}] o [${K('parachute')}] Paracaídas (se abre solo a ${PARACHUTE_CONFIG.autoDeployHeight} m)`
        );
      }
      toggleClassIfChanged(hudCache, 'actionBannerHidden', ui.actionBanner, 'hidden', false);
    } else if (localPlayer.state === PLAYER_STATE.PARACHUTING) {
      const alt = Math.round(localPlayer.currentGroundClearance);
      const spdTenths = Math.round(localPlayer.currentDescentSpeed * 10);
      if (hudCache.bannerMode !== 'parachuting' || hudCache.bannerAlt !== alt || hudCache.bannerSpd !== spdTenths) {
        hudCache.bannerMode = 'parachuting';
        hudCache.bannerAlt = alt;
        hudCache.bannerSpd = spdTenths;
        const spd = (spdTenths / 10).toFixed(1);
        setTextIfChanged(
          hudCache,
          'actionBannerText',
          ui.actionBanner,
          alt >= PARACHUTE_CONFIG.minClearanceToClose
            ? `PARACAÍDAS · ${alt} m\n${spd} m/s · Planea con ${moveKeysHint()} · [${K('jump')}] o [${K('parachute')}] Cerrar`
            : `PARACAÍDAS · ${alt} m\n${spd} m/s · Planea con ${moveKeysHint()}`
        );
      }
      toggleClassIfChanged(hudCache, 'actionBannerHidden', ui.actionBanner, 'hidden', false);
    } else {
      hudCache.bannerMode = 'ground';
      toggleClassIfChanged(hudCache, 'actionBannerHidden', ui.actionBanner, 'hidden', true);
    }

    const showPointerPrompt = Boolean(
      localPlayer.alive && !localPlayer.pointerLocked && ui.gameoverScreen.classList.contains('hidden')
    );
    toggleClassIfChanged(hudCache, 'pointerHidden', ui.pointerPrompt, 'hidden', !showPointerPrompt);

    if (stormState) {
      const dpsVal = stormState.dps || 1;
      const phaseIdx = stormState.phaseIndex;
      const stMode = stormState.state;
      const teamKey = teamMode ? `t${teamMode.round}` : '';
      if (hudCache.stormState !== stMode || hudCache.stormPhase !== phaseIdx || hudCache.stormPractice !== practiceMode || hudCache.stormTeam !== teamKey) {
        hudCache.stormState = stMode;
        hudCache.stormPhase = phaseIdx;
        hudCache.stormPractice = practiceMode;
        hudCache.stormTeam = teamKey;
        const label = teamMode
          ? teamMode.closing
            ? stMode === STORM_STATE.SHRINKING
              ? `R${teamMode.round} · Cerrando zona`
              : stMode === STORM_STATE.CLOSED
              ? `R${teamMode.round} · Zona cerrada`
              : `R${teamMode.round} · Se cierra en`
            : `Ronda ${teamMode.round}`
          : practiceMode
          ? 'Práctica'
          : stMode === STORM_STATE.SHRINKING
            ? `Cerrando F${phaseIdx}`
            : stMode === STORM_STATE.CLOSED
            ? `Zona cerrada`
            : `Zona · Fase ${phaseIdx}`;
        setTextIfChanged(hudCache, 'stormPhaseText', ui.stormPhaseText, label);
      }

      const secs = Math.max(0, stormState.timer || 0);
      if (practiceMode || (teamMode?.unlimited && !teamMode.closing)) setTextIfChanged(hudCache, 'stormTimerText', ui.stormTimerText, '∞');
      else if (hudCache.stormSecs !== secs) {
        hudCache.stormSecs = secs;
        const mm = String(Math.floor(secs / 60)).padStart(2, '0');
        const ss = String(secs % 60).padStart(2, '0');
        setTextIfChanged(hudCache, 'stormTimerText', ui.stormTimerText, `${mm}:${ss}`);
      }

      const distCenter = Math.hypot(
        localPlayer.x - stormState.centerX,
        localPlayer.z - stormState.centerZ
      );
      const outside = Boolean(
        localPlayer.alive && localPlayer.state !== PLAYER_STATE.PLANE && distCenter > stormState.radius
      );
      if (outside && hudCache.stormWarnDps !== dpsVal) {
        hudCache.stormWarnDps = dpsVal;
        setTextIfChanged(
          hudCache,
          'stormWarningText',
          ui.stormWarning,
          teamMode
            ? `¡FUERA DE LA ZONA DE COMBATE! -${dpsVal} HP/s · VUELVE AL CÍRCULO`
            : `¡FUERA DE LA ZONA SEGURA! -${dpsVal} HP/s · VE AL CÍRCULO BLANCO`
        );
      }
      toggleClassIfChanged(hudCache, 'stormWarningHidden', ui.stormWarning, 'hidden', !outside);

      const vigAlpha = Math.round(Math.min(1, (world.stormAtmosphereFactor || 0) * 1.05) * 100) / 100;
      if (hudCache.stormVig !== vigAlpha) {
        hudCache.stormVig = vigAlpha;
        setStyleIfChanged(hudCache, 'stormVigOpacity', ui.stormVignette, 'opacity', String(vigAlpha));
      }
    }
  }

  return {
    setPracticeMode(on) {
      practiceMode = Boolean(on);
      hudCache.stormSecs = null;
    },
    /** Modo Equipos: { round, unlimited } durante la partida, null fuera de ella. */
    setTeamMode(info) {
      teamMode = info ? { round: info.round, unlimited: Boolean(info.unlimited) } : null;
      hudCache.stormSecs = null;
    },
    update: updateHUD,
    showToast,
    spawnFloatingDamage,
    showEnemyHealthFeedback,
    flashDamage,
    flashStun,
    showHitmarker,
    /** Objeto interactuable [E] detectado por el último sensado (loot o puerta). */
    getInteractable: () => currentInteractable
  };
}
