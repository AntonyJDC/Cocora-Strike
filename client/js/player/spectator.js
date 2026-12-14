// client/js/player/spectator.js
// Modo espectador (eliminado o unido a mitad de partida). Tres vistas, se cambia con V:
//   - 'pov':    desde los ojos del jugador que se sigue (mira hacia donde él mira);
//   - 'follow': cámara detrás de él, que se gira con el ratón;
//   - 'free':   cámara libre (WASD, Espacio sube, Ctrl/C baja, Shift más rápido).
// Clic izquierdo / derecho (o E / Q) pasan al siguiente / anterior jugador vivo.
// Se mezcla en LocalPlayerController.prototype. Los jugadores a seguir los da main.js (getSpectateTargets).

import * as THREE from 'three';
import { PLAYER_EYE_HEIGHT, WORLD_HALF, PLAYER_STATE, MOVE_MODE, raycastVoxels } from '/shared/mapData.js';
import { keyHint, moveKeysHint } from '../core/settings.js';
import { isMobileMode } from '../core/mobile.js';
import { AVATAR_COLORS } from './avatar.js';
import { setArmsOutfit } from './fpArmsOutfit.js';
import { soldierCharacterId } from './soldierAvatar.js';

export const SPECTATOR_MODES = ['pov', 'follow', 'free'];
/** Nombre de cada vista (el aviso corto del móvil, que no lleva teclas). */
const MODE_LABEL = { pov: 'Vista del jugador', follow: 'Cámara detrás', free: 'Cámara libre' };
const FREE_SPEED = 14; // m/s
const FREE_FAST_MULT = 3;
const FOLLOW_DIST = 4.6;
const FOLLOW_HEIGHT = 1.9;

const _look = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _target = new THREE.Vector3();
const _dir = { x: 0, y: 0, z: 0 };
/** Capa que la cámara no dibuja: el cuerpo del jugador espectado desde sus ojos (si no, se ve el interior de su cara). */
const POV_HIDDEN_LAYER = 5;

function setAvatarLayer(avatar, layer) {
  avatar?.root?.traverse((o) => o.layers.set(layer));
}

/**
 * Viste el modelo de primera persona del jugador local (eliminado: no lo usa) como otro jugador, como la killcam.
 * @param {any} lp LocalPlayerController
 * @param {{ colorIdx?: number, character?: string }} info
 * @param {object} [weaponSkins]
 */
function dressFpRig(lp, info, weaponSkins) {
  const colorIdx = info?.colorIdx || 0;
  lp.fpRig.setShirtColor(AVATAR_COLORS[colorIdx % AVATAR_COLORS.length]);
  setArmsOutfit(soldierCharacterId(colorIdx, info?.character), colorIdx);
  lp.fpRig.setWeaponSkins({ ...lp.weaponSkins, ...(weaponSkins || {}) });
}

export const spectatorMethods = {
  /** Estado del espectador (se crea al primer uso). */
  spectatorState() {
    this._spec ??= { mode: 'pov', targetId: null, free: new THREE.Vector3(), freeInit: false, switchCooldown: 0 };
    return this._spec;
  },

  /** Jugadores vivos que se pueden seguir, en orden estable. */
  spectatorTargets() {
    const list = this.getSpectateTargets?.() || [];
    return list.filter((t) => t && t.alive).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },

  /** Empieza a seguir a un jugador concreto (p. ej. quien te eliminó). */
  spectate(targetId) {
    const s = this.spectatorState();
    if (targetId && this.spectatorTargets().some((t) => t.id === targetId)) {
      s.targetId = targetId;
      if (s.mode === 'free') s.mode = 'pov';
    }
  },

  /** Siguiente (+1) o anterior (-1) jugador vivo. */
  spectateNext(step = 1) {
    const s = this.spectatorState();
    const list = this.spectatorTargets();
    if (list.length === 0) return;
    const i = list.findIndex((t) => t.id === s.targetId);
    s.targetId = list[(i + step + list.length) % list.length].id;
    if (s.mode === 'free') s.mode = 'pov';
  },

  /** Cambia de vista: desde sus ojos -> detrás de él -> libre. */
  cycleSpectatorMode() {
    const s = this.spectatorState();
    s.mode = SPECTATOR_MODES[(SPECTATOR_MODES.indexOf(s.mode) + 1) % SPECTATOR_MODES.length];
    if (s.mode === 'free') {
      // La cámara libre arranca donde estaba la vista
      s.free.copy(this.camera.position);
      s.freeInit = true;
    } else if (!s.targetId) {
      this.spectateNext(1);
    }
  },

  /** Teclas del espectador (las demás no hacen nada mientras se está eliminado). */
  handleSpectatorKey(code) {
    if (code === 'KeyV') this.cycleSpectatorMode();
    else if (code === 'KeyE' || code === 'ArrowRight') this.spectateNext(1);
    else if (code === 'KeyQ' || code === 'ArrowLeft') this.spectateNext(-1);
  },

  /** Jugador al que se está siguiendo (null en cámara libre o si no hay nadie). El HUD muestra su vida y su arma. */
  spectatedTarget() {
    if (this.alive) return null;
    const s = this.spectatorState();
    if (s.mode === 'free' || !s.targetId) return null;
    return this.spectatorTargets().find((t) => t.id === s.targetId) || null;
  },

  /** Texto para el aviso de arriba (HUD): la primera línea es el titular y la segunda las teclas. */
  spectatorLabel() {
    const s = this.spectatorState();
    const target = s.mode !== 'free' ? this.spectatorTargets().find((t) => t.id === s.targetId) : null;
    // Móvil: sin teclas (los botones Anterior, Siguiente y Vista lo dicen): el titular y la vista
    if (isMobileMode()) return target ? `ESPECTANDO A ${String(target.name).toUpperCase()}\n${MODE_LABEL[s.mode]}` : 'CÁMARA LIBRE';
    if (target) {
      return `ESPECTANDO A ${String(target.name).toUpperCase()}\nClic: siguiente · Clic der.: anterior · ${keyHint('camera')}: cambiar vista · Esc: menú`;
    }
    return `CÁMARA LIBRE\n${moveKeysHint()} moverse · ${keyHint('jump')} / ${keyHint('slide')} subir y bajar · ${keyHint('sprint')} rápido · ${keyHint('camera')}: seguir a un jugador · Esc: menú`;
  },

  /** Deja de ocultar el cuerpo del jugador espectado (cambio de vista o de jugador, o al volver a jugar). */
  releaseSpectatorPov() {
    const s = this._spec;
    if (!s) return;
    if (s.fpDressedFor) {
      // Las manos vuelven a ser las propias
      s.fpDressedFor = null;
      s.fpWeapon = null;
      dressFpRig(this, this.avatarInfo, this.weaponSkins);
      this.setEquippedWeaponVisual(this.equipped, true);
    }
    s.fpVisible = false;
    if (!s.povAvatar) return;
    setAvatarLayer(s.povAvatar, 0);
    s.povAvatar = null;
  },

  /**
   * Brazos y arma del jugador espectado en su vista, con el modelo de primera persona del jugador local vestido como él
   * (como la killcam). Solo a pie: en un vehículo, en el aire, nadando o fuera de la vista del jugador no hay manos.
   * Mientras corre la killcam, esa manda sobre el modelo (isViewmodelBusy).
   * @param {number} dt
   * @param {any} target el que se sigue (getSpectateTargets) o null
   */
  updateSpectatorViewmodel(dt, target) {
    const s = this.spectatorState();
    const rig = this.fpRig;
    if (this.isViewmodelBusy?.()) {
      // La killcam viste el modelo a su manera y al terminar lo deja con lo propio: vestirlo otra vez después
      s.fpDressedFor = null;
      s.fpWeapon = null;
      s.fpVisible = false;
      return;
    }
    const show = Boolean(target) && s.mode === 'pov' && target.state === PLAYER_STATE.GROUND && !target.swimming;
    if (!show) {
      s.fpVisible = false;
      rig.update(dt, { visible: false, state: this.state });
      return;
    }
    if (s.fpDressedFor !== target.id) {
      rig.scopeOverlay = false;
      dressFpRig(this, target.avatarInfo, target.weaponSkins);
      s.fpDressedFor = target.id;
      s.fpWeapon = null;
    }
    const weapon = target.equipped || 'fists';
    if (s.fpWeapon !== weapon) {
      rig.ensurePack(weapon);
      rig.setWeapon(weapon);
      s.fpWeapon = weapon;
    }
    rig.update(dt, {
      visible: true,
      state: PLAYER_STATE.GROUND,
      alive: true,
      moving: (target.speed || 0) > 0.5,
      sprinting: target.mode === MOVE_MODE.SPRINT,
      isSliding: Boolean(target.sliding),
      crouching: Boolean(target.crouching),
      onGround: true,
      aimingZoom: false,
      reloading: Boolean(target.reloading),
      reloadProgress: 0,
      reloadPlan: null,
      isHealing: false,
      healProgress: 0,
      magAmmo: 1
    });
    s.fpVisible = true;
  },

  /** Disparo de un jugador: si es el que se sigue desde sus ojos, el fogonazo y el retroceso en sus manos. */
  spectatorShot(shooterId, weapon, suppressed) {
    const s = this._spec;
    if (s?.fpVisible && s.fpDressedFor === shooterId && weapon !== 'throwable') this.fpRig.triggerFire(weapon, suppressed);
  },

  /** Un fotograma de espectador: mueve la cámara según la vista elegida. */
  updateSpectator(dt, mapData) {
    const s = this.spectatorState();
    const targets = this.spectatorTargets();
    let target = s.mode !== 'free' ? targets.find((t) => t.id === s.targetId) : null;
    if (s.mode !== 'free' && !target) {
      // El que seguía murió (o aún no hay ninguno): el siguiente vivo; si no queda nadie, cámara libre
      if (targets.length > 0) {
        s.targetId = targets[0].id;
        target = targets[0];
      } else {
        s.mode = 'free';
      }
    }
    if (s.mode === 'free' && !s.freeInit) {
      s.free.copy(this.camera.position);
      s.freeInit = true;
    }

    const cosP = Math.cos(this.pitch);
    _look.set(Math.sin(this.yaw) * cosP, Math.sin(this.pitch), Math.cos(this.yaw) * cosP).normalize();

    // Desde sus ojos su propio cuerpo no se dibuja (solo para esta cámara); en las otras vistas sí
    const povAvatar = s.mode === 'pov' && target ? target.avatar || null : null;
    if (s.povAvatar !== povAvatar) {
      if (s.povAvatar) setAvatarLayer(s.povAvatar, 0);
      s.povAvatar = povAvatar;
    }
    // Cada fotograma: el avatar crea piezas después (el arma al cambiarla, las manos con guante, el humo...) y nacen
    // visibles; si no, se ven flotando delante de la cámara (una mano suelta y el arma atravesando la vista)
    if (povAvatar) setAvatarLayer(povAvatar, POV_HIDDEN_LAYER);
    this.updateSpectatorViewmodel(dt, s.mode === 'pov' ? target : null);

    if (s.mode === 'pov' && target) {
      // Desde sus ojos, con su orientación (suavizada para que no tiemble)
      const p = target.position;
      const tYaw = Number.isFinite(target.yaw) ? target.yaw : this.yaw;
      const tPitch = Number.isFinite(target.pitch) ? target.pitch : 0;
      const k = 1 - Math.exp(-14 * dt);
      this.yaw += Math.atan2(Math.sin(tYaw - this.yaw), Math.cos(tYaw - this.yaw)) * k;
      this.pitch += (tPitch - this.pitch) * k;
      const cp = Math.cos(this.pitch);
      _look.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp).normalize();
      // A la altura de sus ojos (su cuerpo está oculto para esta cámara)
      _pos.set(p.x, p.y + PLAYER_EYE_HEIGHT, p.z).addScaledVector(_look, 0.05);
      this.camera.position.copy(_pos);
    } else if (s.mode === 'follow' && target) {
      // Detrás del jugador, girando con el ratón; si hay una pared en medio, la cámara se acerca
      const p = target.position;
      _target.set(p.x, p.y + FOLLOW_HEIGHT * 0.8, p.z);
      _dir.x = -_look.x;
      _dir.y = -_look.y + 0.15;
      _dir.z = -_look.z;
      const len = Math.hypot(_dir.x, _dir.y, _dir.z) || 1;
      _dir.x /= len;
      _dir.y /= len;
      _dir.z /= len;
      let dist = FOLLOW_DIST;
      if (mapData) {
        const hit = raycastVoxels(mapData, _target, _dir, FOLLOW_DIST);
        if (hit.hit) dist = Math.max(0.8, hit.dist - 0.3);
      }
      this.camera.position.set(_target.x + _dir.x * dist, _target.y + _dir.y * dist, _target.z + _dir.z * dist);
    } else {
      // Cámara libre
      const fast = this.keys['ShiftLeft'] || this.keys['ShiftRight'];
      const speed = FREE_SPEED * (fast ? FREE_FAST_MULT : 1) * dt;
      const rightX = -Math.cos(this.yaw);
      const rightZ = Math.sin(this.yaw);
      let mx = 0;
      let my = 0;
      let mz = 0;
      if (this.keys['KeyW'] || this.keys['ArrowUp']) { mx += _look.x; my += _look.y; mz += _look.z; }
      if (this.keys['KeyS'] || this.keys['ArrowDown']) { mx -= _look.x; my -= _look.y; mz -= _look.z; }
      if (this.keys['KeyD']) { mx += rightX; mz += rightZ; }
      if (this.keys['KeyA']) { mx -= rightX; mz -= rightZ; }
      if (this.keys['Space']) my += 1;
      if (this.keys['ControlLeft'] || this.keys['ControlRight'] || this.keys['KeyC']) my -= 1;
      const ml = Math.hypot(mx, my, mz);
      if (ml > 0) s.free.addScaledVector(_pos.set(mx / ml, my / ml, mz / ml), speed);
      // Dentro del mapa y nunca bajo el suelo
      const lim = WORLD_HALF - 2;
      s.free.x = Math.max(-lim, Math.min(lim, s.free.x));
      s.free.z = Math.max(-lim, Math.min(lim, s.free.z));
      const ground = mapData?.getTerrainHeightAt ? mapData.getTerrainHeightAt(s.free.x, s.free.z) : -Infinity;
      s.free.y = Math.max(ground + 0.6, Math.min(320, s.free.y));
      this.camera.position.copy(s.free);
    }

    if (Math.abs(this.camera.fov - 72) > 0.01) {
      this.camera.fov = 72;
      this.camera.updateProjectionMatrix();
    }
    _target.copy(this.camera.position).addScaledVector(_look, 30);
    this.camera.lookAt(_target);
  },

  /** Al volver a jugar (nueva partida) el espectador empieza de cero. */
  resetSpectator() {
    this._spec = null;
  }
};
