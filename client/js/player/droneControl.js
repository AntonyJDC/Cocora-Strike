// client/js/player/droneControl.js
// Control remoto de los drones (shared/drones.js): J (Atlas X1) y K (Halcón MQ-X) despliegan el dron guardado o, con
// él en el aire, entran y salen de su cámara. Mientras se controla un dron el personaje queda quieto (las teclas y el
// ratón van al dron), la cámara se pone en el dron y un panel muestra su vida y sus armas.
// - Atlas: W/A/S/D avanza y se desliza, Espacio sube, C (o Ctrl) baja, el ratón gira. Marca en el minimapa a los
//   enemigos que ve. Chocarlo rápido contra una casa o un personaje lo hace explotar.
// - Halcón: da vueltas solo; el ratón mueve la cámara de la torreta (el centro es el láser), clic dispara, 1/2/3
//   elige misil / GBU-12 / BT-500 y la rueda hace zoom.
// En primera persona la vista pasa al dron tras el gesto de las manos (fpInteract.js): lanzar el Atlas recién
// desplegado (impulso hacia arriba y el mando a las manos) o coger el mando (Halcón, o volver a un dron en el aire);
// al volver al personaje, el mando baja y el arma sube.

import * as THREE from 'three';
import { DRONE_TYPES, HALCON_WEAPONS, HALCON_WEAPON_IDS } from '/shared/drones.js';
import { getSettings } from '../core/settings.js';

const SEND_INTERVAL = 0.05;
const SPOT_INTERVAL = 0.25;
const SPOT_MS = 5000;
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');

export class DroneControl {
  /**
   * @param {{ net: any, camera: THREE.PerspectiveCamera, localPlayer: any, world: any, hud: any, audio?: any }} deps
   */
  constructor({ net, camera, localPlayer, world, hud, audio }) {
    this.net = net;
    this.camera = camera;
    this.localPlayer = localPlayer;
    this.world = world;
    this.hud = hud;
    this.audio = audio;
    this.items = { atlas: 0, halcon: 0 };
    this.active = {};
    this.controlId = null;
    this.controlType = null;
    this.keys = {};
    this.yaw = 0;
    this.pitch = -0.2;
    this.weapon = 'missile';
    this.zoom = 1;
    this.sendAccum = 0;
    this.spotAccum = 0;
    /** Lo que falta (s) para que la vista pase al dron: el gesto de las manos en primera persona. */
    this.handoff = 0;
    /** Enemigos vistos por el Atlas: id -> { x, z, until } (los dibuja el minimapa). */
    this.spotted = new Map();
    this.ui = this.createUi();
  }

  isControlling() {
    return Boolean(this.controlId);
  }

  /** ¿La vista ya está en el dron? (mientras dura el gesto de las manos, aún en el personaje) */
  viewOnDrone() {
    return Boolean(this.controlId) && Boolean(this.viewing);
  }

  // ------------------------------------------------------------------ estado que manda el servidor

  onItems(data) {
    const before = this.items;
    this.items = { atlas: 0, halcon: 0, ...(data.items || {}) };
    this.active = data.active || {};
    const prev = this.controlId;
    this.controlId = data.control || null;
    this.controlType = null;
    if (this.controlId) {
      for (const [type, id] of Object.entries(this.active)) if (id === this.controlId) this.controlType = type;
    }
    // Recién desplegado: el que estaba guardado ya no está; de un dron a otro, sin pasar por el personaje
    if (this.controlId && this.controlId !== prev) {
      this.enterControl(Boolean(this.controlType && before[this.controlType] > 0 && !(this.items[this.controlType] > 0)), Boolean(prev));
    }
    if (!this.controlId && prev) this.exitControl();
    if (data.message) this.hud.showToast(data.message);
    this.refreshChips();
  }

  onDestroyed(data) {
    if (data.droneId === this.controlId) {
      this.controlId = null;
      this.exitControl();
    }
    if (this.active[data.type] === data.droneId) delete this.active[data.type];
    this.refreshChips();
  }

  reset() {
    this.items = { atlas: 0, halcon: 0 };
    this.active = {};
    if (this.controlId) this.exitControl();
    this.controlId = null;
    this.spotted.clear();
    this.refreshChips();
  }

  /**
   * @param {boolean} [fresh] el dron se acaba de desplegar (el Atlas se lanza con las manos)
   * @param {boolean} [fromDrone] se venía de manejar otro dron: la vista ya está en un dron (sin gesto ni espera)
   */
  enterControl(fresh = false, fromDrone = false) {
    this.localPlayer.clearActiveInputs?.();
    // Primera persona: antes de pasar la vista al dron, las manos lo lanzan o cogen el mando (0 si no se ve). El gesto se
    // queda con el mando en las manos hasta que la vista pasa de verdad (setInteractHold)
    this.handoff = 0;
    try {
      if (!fromDrone) this.handoff = this.localPlayer.playInteractGesture?.(fresh && this.controlType === 'atlas' ? 'drone_launch' : 'drone_link') || 0;
      this.localPlayer.fpRig?.setInteractHold?.(this.handoff > 0);
    } catch (err) {
      // El gesto nunca deja el control a medias: sin él, la vista pasa en el acto
      console.warn('[dron] gesto de las manos', err?.message || err);
      this.handoff = 0;
    }
    this.viewing = !(this.handoff > 0);
    const v = this.world.getDroneView(this.controlId);
    this.yaw = v ? v.yaw : this.localPlayer.yaw;
    this.pitch = this.controlType === 'halcon' ? -0.9 : -0.15;
    this.zoom = 1;
    this.keys = {};
    this.ui.root.classList.toggle('hidden', this.handoff > 0);
    this.ui.root.dataset.type = this.controlType || '';
    this.audio?.playSelect?.();
  }

  exitControl() {
    // De vuelta al personaje: el mando baja y el arma sube (primera persona)
    try {
      this.localPlayer.fpRig?.setInteractHold?.(false);
      this.localPlayer.playInteractGesture?.('drone_return');
    } catch (err) {
      console.warn('[dron] gesto de las manos', err?.message || err);
    }
    this.handoff = 0;
    this.viewing = false;
    this.keys = {};
    this.controlType = null;
    this.ui.root.classList.add('hidden');
    this.camera.fov = this.savedFov ?? this.camera.fov;
    this.camera.updateProjectionMatrix();
    this.savedFov = undefined;
  }

  // ------------------------------------------------------------------ entrada (input.js la manda aquí primero)

  /** @returns {boolean} true si la tecla fue para los drones */
  onKeyDown(code, e) {
    if (code === 'KeyJ' || code === 'KeyK') {
      if (!e.repeat) this.net.droneUse(code === 'KeyJ' ? 'atlas' : 'halcon');
      return true;
    }
    if (!this.controlId || code === 'Escape') return false;
    // Con la vista aún en el personaje (gesto de las manos) las teclas no mueven el dron a ciegas
    if (!this.viewing) return true;
    this.keys[code] = true;
    if (this.controlType === 'halcon' && !e.repeat) {
      const idx = ['Digit1', 'Digit2', 'Digit3'].indexOf(code);
      if (idx >= 0) {
        this.weapon = HALCON_WEAPON_IDS[idx];
        this.audio?.playSelect?.();
      }
    }
    return true;
  }

  onKeyUp(code) {
    if (!this.controlId) return false;
    this.keys[code] = false;
    return true;
  }

  /** Ratón (px) o arrastre táctil (con su propia sensibilidad en rad/px, core/touchControls.js). */
  onMouseMove(dx, dy, radPerPx) {
    if (!this.controlId) return false;
    const prefs = getSettings();
    if (!this.viewing) return true; // (ni gira la cámara del dron sin verla)
    const sens = (radPerPx ?? 0.0022 * prefs.sensitivity) / (this.controlType === 'halcon' ? Math.max(1, this.zoom) : 1);
    this.yaw -= dx * sens;
    this.pitch -= dy * sens * (prefs.invertY ? -1 : 1);
    this.pitch = this.controlType === 'halcon' ? Math.max(-1.55, Math.min(0.1, this.pitch)) : Math.max(-1.4, Math.min(0.6, this.pitch));
    return true;
  }

  onMouseDown(button) {
    if (!this.controlId) return false;
    // Durante el gesto el clic no dispara (el Halcón tiraría hacia donde mira el personaje)
    if (!this.viewing) return true;
    if (button === 0 && this.controlType === 'halcon') this.fire();
    return true;
  }

  onWheel(deltaY) {
    if (!this.controlId) return false;
    if (!this.viewing) return true;
    if (this.controlType === 'halcon') this.zoom = Math.max(1, Math.min(5, this.zoom * (deltaY > 0 ? 0.8 : 1.25)));
    return true;
  }

  fire() {
    if (!this.viewing) return;
    const v = this.world.getDroneView(this.controlId);
    if (!v?.state?.ammo || !(v.state.ammo[this.weapon] > 0)) {
      this.hud.showToast(`Sin ${HALCON_WEAPONS[this.weapon].label.toLowerCase()} · 1/2/3 para cambiar de arma`);
      return;
    }
    this.camera.getWorldDirection(_dir);
    this.net.droneFire(this.weapon, { x: _dir.x, y: _dir.y, z: _dir.z });
  }

  // ------------------------------------------------------------------ cada fotograma

  update(dt) {
    this.updateSpotting(dt);
    if (!this.controlId) return;
    // El gesto cuenta aunque el dron aún no se vea; la vista pasa cuando acaba y el dron ya está (hasta entonces las manos
    // siguen con el mando: setInteractHold)
    if (this.handoff > 0) this.handoff -= dt;
    const v = this.world.getDroneView(this.controlId);
    if (!v) return;
    if (this.handoff > 0) return; // (sin mando al dron: no se maneja a ciegas)
    if (!this.viewing) {
      this.viewing = true;
      this.ui.root.classList.remove('hidden');
      // Ya en el dron: el gesto se acaba sin volver solo ni sonar mientras se vuela (drone_return al salir)
      try {
        this.localPlayer.fpRig?.parkInteract?.();
      } catch (err) {
        console.warn('[dron] gesto de las manos', err?.message || err);
      }
    }
    // Mando al servidor (20 por segundo)
    this.sendAccum += dt;
    if (this.sendAccum >= SEND_INTERVAL) {
      this.sendAccum = 0;
      const k = this.keys;
      this.net.droneInput({
        mx: (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0),
        mz: (k.KeyW || k.ArrowUp ? 1 : 0) - (k.KeyS || k.ArrowDown ? 1 : 0),
        up: (k.Space ? 1 : 0) - (k.KeyC || k.ControlLeft || k.ControlRight ? 1 : 0),
        yaw: this.yaw,
        pitch: this.pitch
      });
    }
    // Cámara en el dron
    if (this.savedFov === undefined) this.savedFov = this.camera.fov;
    const pos = v.root.position;
    if (this.controlType === 'atlas') {
      // Cámara del soporte, delante y debajo del cuerpo
      this.camera.position.set(pos.x + Math.sin(this.yaw) * 0.45, pos.y - 0.25, pos.z + Math.cos(this.yaw) * 0.45);
      this.camera.fov = 78;
    } else {
      this.camera.position.set(pos.x, pos.y - 1.6, pos.z);
      this.camera.fov = 60 / this.zoom;
    }
    _e.set(this.pitch, this.yaw + Math.PI, 0, 'YXZ');
    _q.setFromEuler(_e);
    this.camera.quaternion.copy(_q);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    // El personaje se ve (quieto) aunque se juegue en primera persona
    if (this.localPlayer.avatar) this.localPlayer.avatar.root.visible = true;
    this.updatePanel(v);
  }

  /** Atlas: enemigos a la vista del dron quedan marcados en el minimapa unos segundos. */
  updateSpotting(dt) {
    const id = this.active.atlas;
    const now = performance.now();
    for (const [k, s] of this.spotted) if (s.until < now) this.spotted.delete(k);
    if (!id) return;
    this.spotAccum += dt;
    if (this.spotAccum < SPOT_INTERVAL) return;
    this.spotAccum = 0;
    const v = this.world.getDroneView(id);
    if (!v) return;
    const range = DRONE_TYPES.atlas.spotRange;
    const fx = Math.sin(v.yaw);
    const fz = Math.cos(v.yaw);
    for (const e of this.net.remotePlayers.values()) {
      if (!e.alive || !e.avatar?.root || e.avatarShown === false) continue; // lógico, no el recorte por encuadre
      if (this.net.selfTeam && e.team === this.net.selfTeam) continue;
      const p = e.avatar.root.position;
      const dx = p.x - v.root.position.x;
      const dz = p.z - v.root.position.z;
      const d = Math.hypot(dx, dz);
      if (d > range || d < 0.1) continue;
      if ((dx * fx + dz * fz) / d < 0.35) continue; // fuera del campo de la cámara
      this.spotted.set(e.id, { x: p.x, z: p.z, until: now + SPOT_MS });
    }
  }

  // ------------------------------------------------------------------ panel

  createUi() {
    const root = document.createElement('div');
    root.className = 'drone-hud hidden';
    root.innerHTML =
      '<div class="dh-frame"></div><div class="dh-cross"></div>' +
      '<div class="dh-top"><b class="dh-name"></b><span class="dh-hp"><i></i></span></div>' +
      '<div class="dh-weapons"></div><div class="dh-hint"></div>';
    document.body.appendChild(root);
    const chips = document.createElement('div');
    chips.className = 'drone-chips hidden';
    document.body.appendChild(chips);
    return {
      root,
      name: root.querySelector('.dh-name'),
      hp: root.querySelector('.dh-hp i'),
      weapons: root.querySelector('.dh-weapons'),
      hint: root.querySelector('.dh-hint'),
      chips
    };
  }

  updatePanel(v) {
    const s = v.state;
    if (!s) return;
    const spec = DRONE_TYPES[s.type];
    this.ui.name.textContent = spec.name;
    this.ui.hp.style.width = `${Math.max(0, Math.min(100, (s.hp / s.maxHp) * 100))}%`;
    if (s.type === 'halcon') {
      this.ui.weapons.innerHTML = HALCON_WEAPON_IDS.map((w, i) => {
        const n = s.ammo?.[w] ?? 0;
        return `<span class="${w === this.weapon ? 'on' : ''} ${n ? '' : 'empty'}">${i + 1} · ${HALCON_WEAPONS[w].label} ×${n}</span>`;
      }).join('');
      this.ui.hint.textContent = `Clic: disparar al láser · rueda: zoom ×${this.zoom.toFixed(1)} · K: volver a tu personaje`;
    } else {
      this.ui.weapons.innerHTML = '';
      this.ui.hint.textContent = 'W/A/S/D mover · Espacio sube · C baja · choca rápido contra una casa o un enemigo para explotarlo · J: volver';
    }
  }

  /** Recordatorio de los drones guardados o en el aire (abajo a la izquierda). */
  refreshChips() {
    const parts = [];
    for (const type of ['atlas', 'halcon']) {
      const key = type === 'atlas' ? 'J' : 'K';
      const name = DRONE_TYPES[type].name;
      if (this.active[type]) parts.push(`<span class="live">${key} · ${name} en el aire</span>`);
      else if (this.items[type]) parts.push(`<span>${key} · ${name} listo</span>`);
    }
    this.ui.chips.innerHTML = parts.join('');
    this.ui.chips.classList.toggle('hidden', parts.length === 0);
  }
}
