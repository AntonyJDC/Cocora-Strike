// client/js/core/input.js
// Entrada de teclado y ratón del jugador local: teclas, rueda, clics, Pointer Lock en bruto y vista con el ratón.
// Los métodos se mezclan en LocalPlayerController.prototype (usan `this` como el jugador local).
// Los botones discretos (salto, agacharse, deslizarse, paracaídas) se encolan en `queuedButtonsMask` y se consumen
// en el siguiente paso fijo de simulación (SIM_DT) para que cliente y servidor vean la misma secuencia.

import { PLAYER_INPUT_BUTTONS, PLAYER_STATE, CAMERA_FEEL_CONFIG } from '/shared/mapData.js';
import { getSettings, mapKey } from './settings.js';
import { vehicleKeyAction } from '../player/vehicleDriving.js';
import { isMobileMode } from './mobile.js';

// Solicita Pointer Lock sin aceleración del sistema operativo (unadjustedMovement) con fallback seguro.
// En navegadores modernos requestPointerLock devuelve una promesa: también se captura el rechazo del fallback
// (p. ej. sin gesto del usuario cuando la partida la inicia otro jugador) para no dejar promesas sin manejar.
// En el móvil (core/mobile.js) no hay ratón que capturar: se avisa de que se vuelve al juego (main.js cierra los menús
// como al capturar el ratón) y los controles táctiles hacen el resto.
export function requestRawPointerLock(element) {
  if (isMobileMode()) {
    document.dispatchEvent(new Event('cocora:touch-resume'));
    return;
  }
  if (!element?.requestPointerLock) return;
  const fallback = () => {
    try {
      const retry = element.requestPointerLock();
      if (retry && typeof retry.catch === 'function') retry.catch(() => {});
    } catch {}
  };
  try {
    const maybePromise = element.requestPointerLock({ unadjustedMovement: true });
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(fallback);
    }
  } catch {
    fallback();
  }
}

export const inputMethods = {
  bindInputs() {
    window.addEventListener('keydown', (e) => {
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return;
      if (this.keyCaptureActive?.()) return; // el menú de ajustes está esperando una tecla nueva
      // Teclas reasignadas en Ajustes: se traduce a la tecla de fábrica de la acción (null = sin función)
      const code = mapKey(e.code);
      if (!code) return;
      // Drones (player/droneControl.js): J / K, y todas las teclas mientras se controla uno
      if (this.active && this.alive && this.droneControl?.onKeyDown(code, e)) return;
      this.keys[code] = true;

      if (!this.active) return;

      // Eliminado: teclas del espectador (cambiar de vista y de jugador)
      if (!this.alive && this.state !== PLAYER_STATE.PLANE) {
        this.handleSpectatorKey(code);
        return;
      }
      if (code === 'KeyV') this.toggleCameraMode();
      if (!this.alive) return;
      // Abatido (modo Equipos): solo arrastrarse, mirar, cambiar de cámara y marcar
      if (this.downed && code !== 'KeyL') return;

      // Gestos (bailes): N abre el menú; con él abierto, 1..5 eligen y N / Escape lo cierran
      if (this.emoteMenuOpen && this.emoteMenuKey(code)) {
        this.keys[code] = false;
        return;
      }
      if (code === 'KeyN' && !e.repeat && this.state === PLAYER_STATE.GROUND && !this.downed) {
        this.toggleEmoteMenu();
        return;
      }

      // En un vehículo: E baja y B cambia de asiento (W/S/A/D, Espacio y Shift los lee la conducción)
      if (this.state === PLAYER_STATE.VEHICLE) {
        const action = vehicleKeyAction(code);
        if (action) {
          if (!e.repeat) {
            if (action === 'exit') this.onVehicleExitRequest?.();
            else this.onVehicleSeatRequest?.();
          }
          return;
        }
      }

      // X: cuerpo a tierra (pulsar para tirarse / levantarse; corriendo hacia delante = plancha)
      if (code === 'KeyX') this.queuedButtonsMask |= PLAYER_INPUT_BUTTONS.PRONE;
      if (code === 'KeyC' || code === 'ControlLeft' || code === 'ControlRight') {
        if (code === 'KeyC') {
          this.queuedButtonsMask |= PLAYER_INPUT_BUTTONS.CROUCH;
        } else {
          this.queuedButtonsMask |= PLAYER_INPUT_BUTTONS.SLIDE | PLAYER_INPUT_BUTTONS.CROUCH;
        }
      }

      if (code === 'Space' || code === 'KeyF') {
        if (this.state === PLAYER_STATE.PLANE) {
          this.startCabinDisembarkSequence();
        } else if (code === 'KeyF') {
          this.queuedButtonsMask |= PLAYER_INPUT_BUTTONS.PARACHUTE;
        } else {
          this.queuedButtonsMask |= PLAYER_INPUT_BUTTONS.JUMP;
        }
      }

      if (code === 'KeyR') this.tryReload();
      if (code === 'KeyT' && !e.repeat) this.cycleSight();
      if (code === 'KeyU' && !e.repeat) this.toggleSuppressor();
      if (code === 'KeyZ' && !e.repeat) this.toggleScopeZoom(); // X es cuerpo a tierra
      // Ranuras del personaje (shared/weaponGroups.js): 1 cuerpo a cuerpo, 2 una mano, 3 dos manos / pesada, 4 bombas
      if (code === 'Digit1' || code === 'Backquote' || code === 'Digit0') this.trySwitchWeapon('fists');
      if (code === 'Digit2') this.cycleWeaponGroup('oneHand');
      if (code === 'Digit3') this.cycleWeaponGroup('twoHand');
      if (code === 'Digit4') this.selectOrCycleThrowable();

      // Marcar lo que hay en la mira (shared/pings.js); también con la rueda del ratón
      if (code === 'KeyL' && !e.repeat) this.onPingRequest?.();
      if (code === 'KeyE') this.onInteractRequest?.();
      if (code === 'KeyH') this.tryRequestHeal('medkit');
      if (code === 'KeyQ') this.tryRequestHeal('bandage');
      // Explosivo: mantener G = sacarlo y, si tiene mecha, quitar el seguro (cocinar); soltar = lanzar
      if (code === 'KeyG' && !e.repeat) this.startGrenadeCook('key');
    });

    window.addEventListener('keyup', (e) => {
      const code = mapKey(e.code);
      if (!code) return;
      this.keys[code] = false;
      if (this.droneControl?.onKeyUp(code)) return;
      if (code === 'KeyG') this.releaseGrenade?.('key');
    });

    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.active || !this.alive || this.downed || this.state !== PLAYER_STATE.GROUND) return;
        if (this.droneControl?.onWheel(e.deltaY)) return;
        if (this.emoteMenuOpen) return; // con el menú de gestos abierto la rueda no cambia de arma
        // Con el francotirador apuntando la rueda cambia el nivel de zoom en vez de cambiar de arma
        // y con una mira doble (4x + micro punto rojo) alterna entre las dos
        if (this.aimingZoom && this.toggleScopeZoom(e.deltaY)) return;
        this.cycleWeapon(e.deltaY > 0 ? 1 : -1);
      },
      { passive: true }
    );

    this.domElement.addEventListener('mousedown', (e) => {
      this.audio.init();
      if (!this.active) return;

      if (!this.pointerLocked) {
        requestRawPointerLock(this.domElement);
        return;
      }
      if (e.button === 1 && this.alive && !this.droneControl?.isControlling?.() && !this.emoteMenuOpen) {
        e.preventDefault(); // sin el desplazamiento automático del navegador
      }
      this.pointerPress(e.button);
    });

    window.addEventListener('mouseup', (e) => {
      this.pointerRelease(e.button);
    });

    window.addEventListener('blur', () => {
      this.clearActiveInputs();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.clearActiveInputs();
      }
    });

    window.addEventListener('contextmenu', (e) => {
      if (this.active) e.preventDefault();
    });

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.domElement;
      if (!this.pointerLocked) {
        this.clearActiveInputs();
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || !this.active) return;
      this.lookDelta(e.movementX, e.movementY);
    });
  },

  /**
   * Botón del ratón pulsado (o su equivalente táctil, core/touchControls.js): 0 disparar, 1 marcar, 2 apuntar. De
   * espectador cambia de jugador; con un dron o el menú de gestos abierto va a ellos.
   * @param {number} button
   */
  pointerPress(button) {
    if (!this.active) return;
    if (!this.alive && this.state !== PLAYER_STATE.PLANE) {
      // Espectador: clic izquierdo = siguiente jugador, derecho = anterior
      if (button === 0) this.spectateNext(1);
      else if (button === 2) this.spectateNext(-1);
      return;
    }

    if (this.downed && button !== 1) return; // abatido: ni disparar ni apuntar
    if (this.droneControl?.onMouseDown(button)) return;
    if (this.emoteMenuOpen) {
      if (button === 0) this.emoteMenuClick();
      else this.toggleEmoteMenu(false);
      return;
    }
    if (button === 1) {
      this.onPingRequest?.();
      return;
    }
    if (button === 0) {
      this.mouseDownLeft = true;
      this.pendingShotPress = true;
    } else if (button === 2) {
      this.aimingZoom = true;
    }
  },

  /** Botón del ratón (o táctil) soltado. */
  pointerRelease(button) {
    if (button === 0) this.mouseDownLeft = false;
    if (button === 2) this.aimingZoom = false;
  },

  /**
   * Giro de la vista por un movimiento del ratón (px) o un arrastre táctil. `radPerPx` y `adsMul` los da el táctil
   * (sus propias sensibilidades); sin ellos, los del ratón de Ajustes.
   * @param {number} dx
   * @param {number} dy
   * @param {number} [radPerPx]
   * @param {number} [adsMul]
   * @param {boolean} [invertY] el táctil tiene su propio «invertir eje vertical» (sin él, el del ratón)
   */
  lookDelta(dx, dy, radPerPx, adsMul, invertY) {
    if (this.droneControl?.onMouseMove(dx, dy, radPerPx)) return;
    // Menú de gestos abierto: el ratón elige el sector y la vista no gira
    if (this.emoteMenuOpen) {
      this.emoteWheelMove(dx, dy);
      return;
    }
    const prefs = getSettings();
    // Apuntando, la sensibilidad sigue la relación de tangentes del FOV (como CoD/PUBG): con un 4x el ratón mueve la
    // vista lo mismo EN PANTALLA que sin zoom, sin sentirse "resbaloso"; más el multiplicador de apuntado de Ajustes
    let sens = radPerPx ?? 0.0022 * prefs.sensitivity;
    if (this.aimingZoom) {
      const hipFov = (this.viewMode === 'first' ? CAMERA_FEEL_CONFIG.baseFirstFov : CAMERA_FEEL_CONFIG.baseThirdFov) + prefs.fov;
      const ratio = Math.tan((this.camera.fov * Math.PI) / 360) / Math.tan((hipFov * Math.PI) / 360);
      sens *= Math.min(1, Math.max(0.05, ratio)) * (adsMul ?? prefs.adsSensitivity);
    }
    if (dx || dy) this.lastMouseLookAt = performance.now(); // la cámara del vehículo deja de alinearse
    const deltaYaw = -dx * sens;
    const deltaPitch = -dy * sens * ((invertY ?? prefs.invertY) ? -1 : 1);
    this.yaw += deltaYaw;
    // Si el jugador compensa el retroceso bajando el ratón, absorber primero el remanente del resorte
    if (deltaPitch < 0 && this.recoilState.targetPitch > 0) {
      const absorbed = Math.min(this.recoilState.targetPitch, -deltaPitch);
      this.recoilState.targetPitch -= absorbed;
      this.pitch = Math.max(-1.35, Math.min(1.25, this.pitch + (deltaPitch + absorbed)));
    } else {
      this.pitch = Math.max(-1.35, Math.min(1.25, this.pitch + deltaPitch));
    }
    this.fpRig.addMouseSway(dx, dy);
  },

  clearActiveInputs() {
    for (const key in this.keys) {
      this.keys[key] = false;
    }
    this.mouseDownLeft = false;
    this.pendingShotPress = false;
    this.aimingZoom = false;
    this.queuedButtonsMask = 0;
    this.fireCadenceState.burstActive = false;
  }
};
