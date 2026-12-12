// client/js/core/touchLogic.js
// Lógica pura de los controles táctiles (sin DOM, con pruebas en test/touchLogic.test.js):
// - detectar si se juega en un móvil o tableta (o forzarlo con ?movil=1 / ?movil=0);
// - el joystick virtual (vector analógico, zona muerta, correr al empujar hasta el borde, teclas W/A/S/D equivalentes);
// - el modo de los controles según lo que hace el jugador (a pie, en el aire, conduciendo, en una torreta, con un dron,
//   de espectador…) y qué botones se ven en cada uno;
// - qué hace cada botón (la tecla de la acción en Ajustes, el disparo, apuntar…);
// - la disposición de los botones (posición anclada a una esquina, tamaño y opacidad), sus presets y cómo se guarda.
// core/touchControls.js pone todo esto en pantalla y lo manda a la misma entrada que el teclado y el ratón.

import { PLAYER_STATE } from '../../../shared/config.js';

/** Altura de referencia (px CSS) de las medidas de la disposición: un móvil apaisado de 390 px de alto. */
export const DESIGN_HEIGHT = 390;
export const LAYOUT_STORAGE_KEY = 'cocora.touchLayout.v1';

// ------------------------------------------------------------------ joystick

export const JOYSTICK = Object.freeze({
  /** Radio del recorrido del pomo (px de diseño). */
  radius: 56,
  /** Fracción del radio sin efecto (el pulgar apoyado no camina solo); se cambia en Ajustes → Táctil. */
  deadzone: 0.11,
  /** Fracción del radio desde la que se corre (empujar hasta el borde). */
  sprintAt: 0.94,
  /** Cono hacia delante en el que empujar al borde hace correr (componente adelante mínima). */
  sprintForward: 0.7,
  /** Umbral de las teclas W/A/S/D equivalentes. */
  keyThreshold: 0.38,
  /** Bloqueo de carrera: el candado aparece al arrastrar hacia arriba más allá de esto (× radio)… */
  lockShowAt: 1.35,
  /** …encima del joystick a esta distancia del centro (× radio)… */
  lockOffset: 2.1,
  /** …y soltar el pulgar a menos de esto del candado (× radio) corre solo hacia delante. */
  lockHit: 0.6
});

/**
 * Bandas de velocidad del joystick. El servidor normaliza la dirección (shared/physics/playerController.js: sin
 * paso lento analógico, sin cambiar sus reglas): dentro de la zona muerta quieto, después andar (velocidad normal) y
 * al borde hacia delante correr (Mayús). Agacharse sigue siendo el modo lento, con su botón.
 * @returns {'idle' | 'walk' | 'sprint'}
 */
export function movementBand(out) {
  if (!out || !(out.mag > 0)) return 'idle';
  return out.sprint ? 'sprint' : 'walk';
}

/**
 * Bloqueo de carrera (como en los shooters de móvil): arrastrar muy por encima del joystick muestra un candado;
 * soltar sobre él deja corriendo hacia delante sin el pulgar.
 * @param {number} dx px a la derecha desde el centro del joystick
 * @param {number} dy px hacia abajo
 * @param {number} radius px del recorrido
 * @returns {0 | 1 | 2} 0 nada, 1 candado a la vista, 2 el pulgar está sobre el candado
 */
export function sprintLockState(dx, dy, radius) {
  const r = radius > 0 ? radius : 1;
  const len = Math.hypot(dx, dy);
  if (len < r * JOYSTICK.lockShowAt || -dy / (len || 1) < 0.8) return 0;
  const ly = -r * JOYSTICK.lockOffset;
  return Math.hypot(dx, dy - ly) <= r * JOYSTICK.lockHit ? 2 : 1;
}

/**
 * Desplazamiento del dedo desde el centro del joystick → vector analógico. x + derecha, y + adelante (pantalla arriba).
 * Escribe en `out` (sin asignaciones): x, y, mag (0..1 tras la zona muerta), knobX/knobY (pomo, acotado al radio) y
 * sprint (empujado hasta el borde y hacia delante).
 * @param {number} dx px a la derecha
 * @param {number} dy px hacia abajo
 * @param {number} radius px del recorrido
 * @param {{ x: number, y: number, mag: number, knobX: number, knobY: number, sprint: boolean }} out
 */
export function joystickVector(dx, dy, radius, out, deadzone = JOYSTICK.deadzone) {
  const len = Math.hypot(dx, dy);
  const r = radius > 0 ? radius : 1;
  if (len < 1e-6) {
    out.x = 0;
    out.y = 0;
    out.mag = 0;
    out.knobX = 0;
    out.knobY = 0;
    out.sprint = false;
    return out;
  }
  const ux = dx / len;
  const uy = dy / len;
  const reach = Math.min(len, r);
  out.knobX = ux * reach;
  out.knobY = uy * reach;
  const raw = reach / r;
  const mag = raw <= deadzone ? 0 : (raw - deadzone) / (1 - deadzone);
  out.mag = mag;
  out.x = ux * mag;
  out.y = -uy * mag;
  out.sprint = len >= r * JOYSTICK.sprintAt && -uy >= JOYSTICK.sprintForward;
  return out;
}

export const KEY_BIT = Object.freeze({ W: 1, S: 2, A: 4, D: 8 });

/** Vector del joystick → teclas de dirección equivalentes (máscara KEY_BIT), para lo que solo lee teclas. */
export function axesToKeyMask(x, y, threshold = JOYSTICK.keyThreshold) {
  let m = 0;
  if (y > threshold) m |= KEY_BIT.W;
  else if (y < -threshold) m |= KEY_BIT.S;
  if (x > threshold) m |= KEY_BIT.D;
  else if (x < -threshold) m |= KEY_BIT.A;
  return m;
}

/** Radianes que gira la vista al arrastrar el dedo todo el lado corto de la pantalla, a sensibilidad 1. */
export const LOOK_RAD_PER_SCREEN = 3;

/** Radianes de giro por px de arrastre: igual sensación en cualquier pantalla (el alto manda). */
export function touchLookRadPerPx(minDim, sens = 1) {
  const d = Math.max(240, minDim || DESIGN_HEIGHT);
  return (LOOK_RAD_PER_SCREEN / d) * sens;
}

/**
 * Escala de las sensibilidades de la cámara. El control va de 0 a 100 con la de fábrica en el centro y no es lineal:
 * cerca del centro un paso cambia poco y hacia los extremos mucho. `base`: lo que vale 1.00× en lo guardado.
 */
export const SENS_SCALE = Object.freeze({
  lookSens: Object.freeze({ base: 1, min: 0.15, max: 8 }),
  adsSens: Object.freeze({ base: 0.75, min: 0.15, max: 5 })
});
const SENS_CURVE = 1.2;
/** Posición del control (0-100) → veces la velocidad de fábrica. */
export function sensFromSlider(pos, { min, max }) {
  const t = clamp((pos - 50) / 50, -1, 1);
  const v = (t < 0 ? min : max) ** Math.abs(t) ** SENS_CURVE;
  return Math.round(v * 100) / 100;
}
/** Y al revés. */
export function sliderFromSens(mult, { min, max }) {
  const v = clamp(mult, min, max);
  if (v === 1) return 50;
  const t = (Math.log(v) / Math.log(v < 1 ? min : max)) ** (1 / SENS_CURVE);
  return clamp(50 + (v < 1 ? -50 : 50) * t, 0, 100);
}
/** Los cinco niveles de un toque y el nombre de cualquier velocidad. */
export const SENS_LEVELS = Object.freeze([
  Object.freeze({ name: 'Muy lenta', value: 0.3, upTo: 0.45 }),
  Object.freeze({ name: 'Lenta', value: 0.6, upTo: 0.8 }),
  Object.freeze({ name: 'Equilibrada', value: 1, upTo: 1.35 }),
  Object.freeze({ name: 'Rápida', value: 2.2, upTo: 3.2 }),
  Object.freeze({ name: 'Muy rápida', value: 5, upTo: Infinity })
]);
export const sensLevelName = (mult) => SENS_LEVELS.find((l) => mult < l.upTo)?.name || 'Muy rápida';

/** Aceleración de la cámara: por debajo de `slow` (lados cortos de pantalla por segundo) no actúa; desde `fast`, entera. */
export const LOOK_ACCEL = Object.freeze({ slow: 0.8, fast: 4, smoothMs: 30, restMs: 90 });

/** Medida de la velocidad de un dedo (una por dedo que mira). */
export const newLookSpeed = () => ({ v: -1, t: 0 });

/**
 * Cuánto multiplica el giro la aceleración de la cámara: deslizar rápido gira más y despacio queda preciso (1). La
 * velocidad sale de la distancia y la hora de cada evento, no de los fotogramas: el mismo gesto gira lo mismo a 20 que
 * a 120 FPS, llegue en muchos movimientos o en pocos.
 * @param {{ v: number, t: number }} st se actualiza (newLookSpeed al apoyar el dedo, con t = la hora del toque)
 * @param {number} distPx desde el movimiento anterior
 * @param {number} tMs hora del evento (event.timeStamp)
 * @param {number} amount 0 = sin aceleración; 1 = un gesto rápido gira el doble
 */
export function lookAccelGain(st, distPx, tMs, minDim, amount) {
  const dt = Math.max(1, tMs - st.t);
  st.t = tMs;
  const now = distPx / Math.max(240, minDim || DESIGN_HEIGHT) / (dt / 1000);
  st.v = st.v < 0 || dt > LOOK_ACCEL.restMs ? now : st.v + (now - st.v) * (1 - Math.exp(-dt / LOOK_ACCEL.smoothMs));
  if (!(amount > 0)) return 1;
  const k = clamp((st.v - LOOK_ACCEL.slow) / (LOOK_ACCEL.fast - LOOK_ACCEL.slow), 0, 1);
  return 1 + amount * k * k * (3 - 2 * k);
}

// ------------------------------------------------------------------ modos

/**
 * @typedef {{ active?: boolean, alive?: boolean, state?: string, drone?: string | null, seat?: number,
 *   flight?: boolean, mountWeapons?: number, seatArmed?: boolean, deployed?: boolean, spectatorFree?: boolean,
 *   blocked?: boolean, replay?: boolean }} TouchSituation
 * replay: la pantalla de eliminado o la repetición de la muerte (killcam) en pantalla
 */

/**
 * Modo de los controles: qué juego de botones va en pantalla.
 * @param {TouchSituation} s
 * @returns {'hidden'|'foot'|'deployed'|'air'|'plane'|'drive'|'heli'|'gunner'|'passengerArmed'|'passenger'|'droneAtlas'|'droneHalcon'|'spectator'|'spectatorFree'|'replay'}
 */
export function resolveTouchMode(s) {
  if (!s || !s.active || s.blocked || s.state === PLAYER_STATE.LOBBY) return 'hidden';
  if (s.replay) return 'replay'; // solo el botón de saltar
  if (s.drone) return s.drone === 'halcon' ? 'droneHalcon' : 'droneAtlas';
  if (!s.alive && s.state !== PLAYER_STATE.PLANE) return s.spectatorFree ? 'spectatorFree' : 'spectator';
  if (s.state === PLAYER_STATE.PLANE) return 'plane';
  if (s.state === PLAYER_STATE.SKYDIVING || s.state === PLAYER_STATE.PARACHUTING) return 'air';
  if (s.state === PLAYER_STATE.VEHICLE) {
    if (s.seat === 0) return s.flight ? 'heli' : 'drive';
    if ((s.mountWeapons || 0) > 0) return 'gunner';
    return s.seatArmed ? 'passengerArmed' : 'passenger';
  }
  if (s.deployed) return 'deployed';
  return 'foot';
}

/** Modos con joystick de movimiento. */
const JOY_MODES = new Set(['foot', 'air', 'drive', 'heli', 'droneAtlas', 'spectatorFree']);
export const modeHasJoystick = (mode) => JOY_MODES.has(mode);
/** Modos en los que arrastrar a la derecha mueve la cámara. */
export const modeHasLook = (mode) => mode !== 'hidden';

/** Lo que hace falta para que se vea un botón contextual (máscara de NEED en touchControls). */
export const NEED = Object.freeze({
  interact: 1,
  medkit: 2,
  bandage: 4,
  throwable: 8,
  atlas: 16,
  halcon: 32,
  aiming: 64,
  boost: 128,
  seats: 256,
  mount2: 512,
  mount1: 1024,
  emote: 2048,
  /** El asiento tiene un puesto de armas (torreta del artillero, cañón del tanque, misiles, Little Bird). */
  mountAny: 4096
});

/**
 * Botones: id, icono, rótulo, tipo de pulsación, modos en los que van, lo que necesitan para verse y la acción.
 * Acciones: { key: idDeAccion } (la tecla asignada en Ajustes), { code } (tecla fija), { fire: 0|1 } (clic izquierdo o
 * derecho), { ads: true }, { ui: 'pause'|'emote'|'specNext'… } (lo resuelve touchControls).
 * Posición por defecto [h, v, x, y, d]: esquina ('l'/'r', 't'/'b'), distancia del centro a esa esquina y diámetro, en
 * px de diseño (DESIGN_HEIGHT).
 */
export const TOUCH_BUTTONS = Object.freeze([
  // ---- a pie ----
  { id: 'fire', icon: 'bullet', label: 'Disparar', kind: 'hold', modes: ['foot', 'deployed', 'gunner', 'passengerArmed', 'droneHalcon'], act: { fire: 0 }, pos: ['r', 'b', 112, 118, 84], look: true },
  { id: 'fireL', icon: 'bullet', label: 'Disparo izq.', kind: 'hold', modes: ['foot', 'passengerArmed'], act: { fire: 0 }, pos: ['l', 'b', 74, 236, 62], optional: true },
  { id: 'ads', icon: 'focus', label: 'Apuntar', kind: 'toggle', modes: ['foot', 'deployed', 'passengerArmed', 'gunner'], act: { ads: true }, pos: ['r', 'b', 200, 196, 56], notNeed: NEED.mount2 },
  { id: 'reload', icon: 'refresh-cw', label: 'Recargar', kind: 'tap', modes: ['foot', 'deployed', 'passengerArmed'], act: { key: 'reload' }, pos: ['r', 'b', 214, 92, 50] },
  { id: 'jump', icon: 'chevrons-up', label: 'Saltar', kind: 'hold', modes: ['foot'], act: { key: 'jump' }, pos: ['r', 'b', 42, 196, 58] },
  { id: 'crouch', icon: 'chevron-down', label: 'Agacharse', kind: 'crouch', modes: ['foot'], act: { key: 'crouch' }, pos: ['r', 'b', 42, 116, 54] },
  { id: 'prone', icon: 'chevrons-down', label: 'Tumbarse', kind: 'tap', modes: ['foot'], act: { key: 'prone' }, pos: ['r', 'b', 112, 36, 46], optional: true },
  { id: 'grenade', icon: 'bomb', label: 'Granada', kind: 'hold', modes: ['foot'], act: { key: 'grenade' }, pos: ['r', 'b', 190, 36, 46], need: NEED.throwable, optional: true },
  { id: 'melee', icon: 'sword', label: 'Machete', kind: 'tap', modes: ['foot'], act: { code: 'Digit1' }, pos: ['r', 'b', 42, 270, 46], optional: true },
  { id: 'sight', icon: 'zoom-in', label: 'Zoom', kind: 'tap', modes: ['foot', 'deployed'], act: { key: 'zoom' }, pos: ['r', 'b', 112, 196, 46], need: NEED.aiming, optional: true },
  { id: 'interact', icon: 'hand', label: 'Usar', kind: 'hold', modes: ['foot'], act: { key: 'interact' }, pos: ['r', 'b', 300, 196, 58], need: NEED.interact, pill: true },
  { id: 'bandage', icon: 'bandage', label: 'Venda', kind: 'tap', modes: ['foot'], act: { key: 'bandage' }, pos: ['l', 't', 142, 32, 46], need: NEED.bandage, optional: true },
  { id: 'medkit', icon: 'briefcase-medical', label: 'Botiquín', kind: 'tap', modes: ['foot'], act: { key: 'medkit' }, pos: ['l', 't', 194, 32, 46], need: NEED.medkit, optional: true },
  { id: 'atlas', icon: 'drone', label: 'Dron Atlas', kind: 'tap', modes: ['foot'], act: { key: 'droneAtlas' }, pos: ['l', 't', 142, 84, 46], need: NEED.atlas, optional: true },
  { id: 'halcon', icon: 'plane', label: 'Halcón', kind: 'tap', modes: ['foot'], act: { key: 'droneHalcon' }, pos: ['l', 't', 194, 84, 46], need: NEED.halcon, optional: true },
  // ---- arriba a la derecha (casi todos los modos) ----
  { id: 'pause', icon: 'menu', label: 'Menú', kind: 'tap', modes: ['foot', 'deployed', 'air', 'plane', 'drive', 'heli', 'gunner', 'passengerArmed', 'passenger', 'droneAtlas', 'droneHalcon', 'spectator', 'spectatorFree'], act: { ui: 'pause' }, pos: ['r', 't', 36, 32, 46] },
  { id: 'camera', icon: 'switch-camera', label: '1ª / 3ª', kind: 'tap', modes: ['foot', 'deployed', 'air', 'plane', 'drive', 'heli', 'gunner', 'passengerArmed', 'passenger'], act: { key: 'camera' }, pos: ['r', 't', 136, 32, 46], optional: true },
  { id: 'emote', icon: 'party-popper', label: 'Bailes', kind: 'tap', modes: ['foot'], act: { ui: 'emote' }, pos: ['r', 't', 236, 32, 46], need: NEED.emote, optional: true },
  { id: 'ping', icon: 'map-pin', label: 'Marcar', kind: 'tap', modes: ['foot', 'deployed', 'passengerArmed', 'gunner'], act: { key: 'ping' }, pos: ['r', 't', 186, 32, 46], optional: true },
  { id: 'chat', icon: 'message-square', label: 'Chat', kind: 'tap', modes: ['foot', 'deployed', 'air', 'drive', 'heli', 'gunner', 'passengerArmed', 'passenger', 'spectator', 'spectatorFree'], act: { ui: 'chat' }, pos: ['r', 't', 86, 32, 46], optional: true },
  // ---- avión y caída ----
  { id: 'jumpPlane', icon: 'arrow-down-to-line', label: 'Saltar', kind: 'tap', modes: ['plane'], act: { key: 'jump' }, pos: ['r', 'b', 112, 118, 84] },
  { id: 'parachute', icon: 'umbrella', label: 'Paracaídas', kind: 'tap', modes: ['air'], act: { key: 'parachute' }, pos: ['r', 'b', 112, 118, 76] },
  // ---- vehículos ----
  { id: 'vBrake', icon: 'octagon-x', label: 'Freno', kind: 'hold', modes: ['drive'], act: { key: 'jump' }, pos: ['r', 'b', 112, 118, 80] },
  { id: 'vBoost', icon: 'zap', label: 'Turbo', kind: 'hold', modes: ['drive', 'heli'], act: { key: 'sprint' }, pos: ['r', 'b', 42, 196, 56], need: NEED.boost },
  { id: 'hUp', icon: 'arrow-big-up', label: 'Subir', kind: 'hold', modes: ['heli'], act: { key: 'jump' }, pos: ['r', 'b', 112, 150, 66] },
  { id: 'hDown', icon: 'arrow-big-down', label: 'Bajar', kind: 'hold', modes: ['heli'], act: { key: 'crouch' }, pos: ['r', 'b', 112, 56, 56] },
  { id: 'fire2', icon: 'rocket', label: 'Arma 2', kind: 'hold', modes: ['gunner'], act: { fire: 1 }, pos: ['r', 'b', 200, 196, 56], need: NEED.mount2 },
  // Conductor o piloto con armas: cañón del tanque, misiles del camión, ametralladora y cohetes del Little Bird
  { id: 'vFire', icon: 'bullet', label: 'Disparar', kind: 'hold', modes: ['drive', 'heli'], act: { fire: 0 }, pos: ['r', 'b', 200, 196, 64], need: NEED.mountAny, look: true },
  { id: 'vFire2', icon: 'rocket', label: 'Arma 2', kind: 'hold', modes: ['drive', 'heli'], act: { fire: 1 }, pos: ['r', 'b', 214, 100, 52], need: NEED.mount2 },
  { id: 'vAim', icon: 'focus', label: 'Apuntar', kind: 'toggle', modes: ['drive', 'heli'], act: { ads: true }, pos: ['r', 'b', 214, 100, 52], need: NEED.mount1 },
  { id: 'vExit', icon: 'log-out', label: 'Bajar', kind: 'tap', modes: ['drive', 'heli', 'gunner', 'passengerArmed', 'passenger'], act: { key: 'interact' }, pos: ['r', 'b', 42, 270, 48] },
  { id: 'vSeat', icon: 'arrow-left-right', label: 'Asiento', kind: 'tap', modes: ['drive', 'heli', 'gunner', 'passengerArmed', 'passenger'], act: { key: 'seat' }, pos: ['r', 'b', 42, 116, 48], need: NEED.seats },
  // ---- drones ----
  { id: 'dUp', icon: 'arrow-big-up', label: 'Subir', kind: 'hold', modes: ['droneAtlas'], act: { key: 'jump' }, pos: ['r', 'b', 42, 196, 56] },
  { id: 'dDown', icon: 'arrow-big-down', label: 'Bajar', kind: 'hold', modes: ['droneAtlas'], act: { key: 'crouch' }, pos: ['r', 'b', 42, 116, 54] },
  { id: 'dWeapon', icon: 'rocket', label: 'Arma', kind: 'tap', modes: ['droneHalcon'], act: { ui: 'droneWeapon' }, pos: ['r', 'b', 214, 92, 50] },
  { id: 'dZoom', icon: 'zoom-in', label: 'Zoom', kind: 'tap', modes: ['droneHalcon'], act: { ui: 'droneZoom' }, pos: ['r', 'b', 42, 196, 50] },
  { id: 'dExit', icon: 'log-out', label: 'Salir', kind: 'tap', modes: ['droneAtlas', 'droneHalcon'], act: { ui: 'droneExit' }, pos: ['r', 'b', 214, 210, 50] },
  // ---- espectador ----
  { id: 'specPrev', icon: 'chevron-left', label: 'Anterior', kind: 'tap', modes: ['spectator'], act: { code: 'ArrowLeft' }, pos: ['r', 'b', 192, 60, 54] },
  { id: 'specNext', icon: 'chevron-right', label: 'Siguiente', kind: 'tap', modes: ['spectator'], act: { code: 'ArrowRight' }, pos: ['r', 'b', 60, 60, 54] },
  { id: 'specView', icon: 'video', label: 'Vista', kind: 'tap', modes: ['spectator', 'spectatorFree'], act: { key: 'camera' }, pos: ['r', 'b', 126, 60, 54] },
  { id: 'specUp', icon: 'arrow-big-up', label: 'Subir', kind: 'hold', modes: ['spectatorFree'], act: { key: 'jump' }, pos: ['r', 'b', 42, 196, 52] },
  { id: 'specDown', icon: 'arrow-big-down', label: 'Bajar', kind: 'hold', modes: ['spectatorFree'], act: { key: 'crouch' }, pos: ['r', 'b', 42, 128, 52] },
  // ---- pantalla de eliminado y repetición: Espacio las salta (deathScreen.js, killcam.js) ----
  { id: 'skip', icon: 'skip-forward', label: 'Saltar', kind: 'tap', modes: ['replay'], act: { code: 'Space' }, pos: ['r', 'b', 64, 64, 80] }
]);

/** Chat rápido (escribir en el móvil en plena partida no es práctico): frases de un toque. */
export const QUICK_CHAT = Object.freeze([
  '¡Enemigo!',
  'Necesito curación',
  'Vamos aquí',
  'Cúbreme',
  'Gracias',
  'Botín aquí',
  '¡Vehículo!',
  'Esperen'
]);

export const BUTTON_BY_ID = Object.freeze(Object.fromEntries(TOUCH_BUTTONS.map((b) => [b.id, b])));

/**
 * ¿Se ve el botón en este modo con esto disponible? (sin contar si el jugador lo ocultó en el editor)
 * @param {object} def botón de TOUCH_BUTTONS
 * @param {string} mode
 * @param {number} needMask máscara NEED de lo disponible
 */
export function buttonInMode(def, mode, needMask) {
  if (!def || !def.modes.includes(mode)) return false;
  if (def.need && !(needMask & def.need)) return false;
  if (def.notNeed && mode === 'gunner' && needMask & def.notNeed) return false;
  if (def.id === 'ads' && mode === 'gunner' && !(needMask & NEED.mount1)) return false;
  return true;
}

/**
 * Acción de un botón en un modo, ya concreta: { code } (tecla física a simular: la asignada en Ajustes), { fire },
 * { ads }, { ui }. `keyForAction` traduce el id de la acción a su tecla (settings.js).
 * @param {string} id
 * @param {(action: string) => string} keyForAction
 */
export function buttonAction(id, keyForAction) {
  const def = BUTTON_BY_ID[id];
  if (!def) return null;
  const a = def.act;
  if (a.key) return { code: keyForAction(a.key) || '' };
  return a;
}

// ------------------------------------------------------------------ disposición

/** Grupos del editor: qué modos se editan juntos. */
export const EDITOR_GROUPS = Object.freeze([
  { id: 'foot', label: 'A pie', modes: ['foot'] },
  { id: 'drive', label: 'Conduciendo', modes: ['drive'] },
  { id: 'heli', label: 'Helicóptero', modes: ['heli'] },
  { id: 'gunner', label: 'Torreta / artillero', modes: ['gunner'] },
  { id: 'droneAtlas', label: 'Dron Atlas', modes: ['droneAtlas'] },
  { id: 'droneHalcon', label: 'Halcón', modes: ['droneHalcon'] },
  { id: 'spectator', label: 'Espectador y repetición', modes: ['spectator', 'spectatorFree', 'replay'] },
  { id: 'plane', label: 'Avión', modes: ['plane'] },
  { id: 'air', label: 'Caída y paracaídas', modes: ['air'] }
]);

export const DEFAULT_PREFS = Object.freeze({
  preset: 'clasico',
  scale: 1, // tamaño de todos los botones
  opacity: 0.62, // opacidad de todos los botones
  lookSens: 1, // arrastrar para mirar
  lookAccel: 0.5, // aceleración: un gesto rápido gira hasta un 50 % más (0 = no)
  adsSens: 0.75, // multiplicador al apuntar (además del ajuste al zoom de la mira)
  adsMode: 'toggle', // 'toggle' (tocar para apuntar / dejar) o 'hold' (mantener)
  fireMode: 'fire', // botón de disparo: 'fire' (solo dispara) o 'aimFire' (apunta y dispara a la vez)
  autoFire: false, // disparo automático con la mira sobre un enemigo a tiro
  autoPickup: true, // recoger al pasar un arma cuya casilla está vacía (core/autoPickup.js)
  haptics: true, // vibración corta al acertar y al eliminar (si el aparato la tiene)
  gyro: 'off', // giroscopio: 'off', 'ads' (solo al apuntar) o 'always'
  gyroSens: 1,
  gyroTilt: 1, // girar la vista inclinando el móvil a los lados, como un volante (0 = no)
  sprintLock: true, // candado de carrera sobre el joystick
  deadzone: 0.11, // zona muerta del joystick (fracción del radio)
  ratioY: 1, // vertical frente a horizontal al mirar
  invertY: false, // invertir el eje vertical (aparte del ratón)
  vehSens: 1, // multiplicador al mirar desde un vehículo (conductor, torreta, pasajero)
  // Multiplicador por mira al apuntar (además de «al apuntar»): punto rojo/réflex/holo, 2x, 3x, 4x y francotirador
  scopeMul: Object.freeze({ red: 1, x2: 1, x3: 1, x4: 1, sniper: 1 })
});

/** Grupo de sensibilidad de una mira por su aumento (o francotirador). */
export function scopeBand(magnification, sniper = false) {
  if (sniper || magnification > 4.01) return 'sniper';
  if (magnification > 3.01) return 'x4';
  if (magnification > 2.51) return 'x3';
  if (magnification > 1.3) return 'x2';
  return 'red';
}

/** Sensibilidades táctiles de fábrica (el botón «Restablecer» de Ajustes → Táctil). */
export const SENS_KEYS = Object.freeze(['lookSens', 'lookAccel', 'adsSens', 'ratioY', 'invertY', 'vehSens', 'gyroSens', 'gyroTilt', 'scopeMul']);
export function resetSensitivity(layout) {
  const out = { ...layout };
  for (const k of SENS_KEYS) out[k] = k === 'scopeMul' ? { ...DEFAULT_PREFS.scopeMul } : DEFAULT_PREFS[k];
  return sanitizeLayout(out);
}

/**
 * Presets: cambios sobre la disposición de fábrica (por botón: h, v, x, y, s = tamaño, o = opacidad, hidden).
 * - clasico: disparo a la derecha, todo a mano del pulgar derecho.
 * - dosPulgares: disparo también a la izquierda (sobre el joystick) para mover, mirar y disparar a la vez.
 * - compacto: botones más pequeños y transparentes, para ver más pantalla (tabletas o pulgares precisos).
 */
export const PRESETS = Object.freeze({
  clasico: { label: 'Clásico', prefs: {}, buttons: { fireL: { hidden: true } } },
  dosPulgares: {
    label: 'Dos pulgares con disparo izquierdo',
    prefs: {},
    buttons: { fireL: { hidden: false }, fire: { s: 0.9 }, melee: { hidden: true } }
  },
  compacto: { label: 'Compacto', prefs: { scale: 0.85, opacity: 0.48 }, buttons: { fireL: { hidden: true }, ping: { hidden: true } } }
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Cambio de un botón saneado (o null si no queda nada útil). */
function sanitizeButton(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const o = {};
  if (raw.h === 'l' || raw.h === 'r') o.h = raw.h;
  if (raw.v === 't' || raw.v === 'b') o.v = raw.v;
  if (typeof raw.x === 'number' && Number.isFinite(raw.x)) o.x = clamp(raw.x, 0, 2000);
  if (typeof raw.y === 'number' && Number.isFinite(raw.y)) o.y = clamp(raw.y, 0, 2000);
  if (typeof raw.s === 'number' && Number.isFinite(raw.s)) o.s = clamp(raw.s, 0.5, 2);
  if (typeof raw.o === 'number' && Number.isFinite(raw.o)) o.o = clamp(raw.o, 0.15, 1);
  if (typeof raw.hidden === 'boolean') o.hidden = raw.hidden;
  // Posición a medias (solo x o solo esquina) no vale: se descarta la posición
  if (!('h' in o && 'v' in o && 'x' in o && 'y' in o)) {
    delete o.h;
    delete o.v;
    delete o.x;
    delete o.y;
  }
  return Object.keys(o).length ? o : null;
}

/**
 * Disposición guardada → saneada (lo desconocido o fuera de rango se descarta o se acota).
 * @param {any} raw
 */
export function sanitizeLayout(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const prefs = { ...DEFAULT_PREFS };
  prefs.preset = Object.hasOwn(PRESETS, src.preset) ? src.preset : DEFAULT_PREFS.preset;
  prefs.scale = clamp(num(src.scale, DEFAULT_PREFS.scale), 0.6, 1.6);
  prefs.opacity = clamp(num(src.opacity, DEFAULT_PREFS.opacity), 0.15, 1);
  prefs.lookSens = clamp(num(src.lookSens, DEFAULT_PREFS.lookSens), SENS_SCALE.lookSens.min, SENS_SCALE.lookSens.max);
  prefs.lookAccel = clamp(num(src.lookAccel, DEFAULT_PREFS.lookAccel), 0, 2);
  prefs.adsSens = clamp(num(src.adsSens, DEFAULT_PREFS.adsSens), SENS_SCALE.adsSens.base * SENS_SCALE.adsSens.min, SENS_SCALE.adsSens.base * SENS_SCALE.adsSens.max);
  prefs.adsMode = src.adsMode === 'hold' ? 'hold' : 'toggle';
  prefs.fireMode = src.fireMode === 'aimFire' ? 'aimFire' : 'fire';
  prefs.autoFire = src.autoFire === true;
  prefs.autoPickup = src.autoPickup !== false;
  prefs.haptics = src.haptics !== false;
  prefs.gyro = src.gyro === 'ads' || src.gyro === 'always' ? src.gyro : 'off';
  prefs.gyroSens = clamp(num(src.gyroSens, DEFAULT_PREFS.gyroSens), 0.2, 3);
  prefs.gyroTilt = clamp(num(src.gyroTilt, DEFAULT_PREFS.gyroTilt), 0, 3);
  prefs.sprintLock = src.sprintLock !== false;
  prefs.deadzone = clamp(num(src.deadzone, DEFAULT_PREFS.deadzone), 0.04, 0.3);
  prefs.ratioY = clamp(num(src.ratioY, DEFAULT_PREFS.ratioY), 0.5, 1.5);
  prefs.invertY = src.invertY === true;
  prefs.vehSens = clamp(num(src.vehSens, DEFAULT_PREFS.vehSens), 0.2, 3);
  const sm = src.scopeMul && typeof src.scopeMul === 'object' ? src.scopeMul : {};
  prefs.scopeMul = {};
  for (const k of Object.keys(DEFAULT_PREFS.scopeMul)) prefs.scopeMul[k] = clamp(num(sm[k], DEFAULT_PREFS.scopeMul[k]), 0.3, 2);
  const buttons = {};
  if (src.buttons && typeof src.buttons === 'object') {
    for (const id of Object.keys(src.buttons)) {
      if (!BUTTON_BY_ID[id]) continue;
      const b = sanitizeButton(src.buttons[id]);
      if (b) buttons[id] = b;
    }
  }
  return { v: 1, ...prefs, buttons };
}

/** Disposición de fábrica de un preset (con sus preferencias). */
export function presetLayout(name = 'clasico', keepPrefs = null) {
  const p = PRESETS[name] || PRESETS.clasico;
  const base = keepPrefs ? { ...keepPrefs } : { ...DEFAULT_PREFS };
  return sanitizeLayout({ ...base, scale: DEFAULT_PREFS.scale, opacity: DEFAULT_PREFS.opacity, ...p.prefs, preset: Object.hasOwn(PRESETS, name) ? name : 'clasico', buttons: structuredCloneSafe(p.buttons) });
}

function structuredCloneSafe(o) {
  return JSON.parse(JSON.stringify(o || {}));
}

/**
 * Lee la disposición guardada (o la de fábrica si no hay o está rota).
 * @param {{ getItem(k: string): string | null } | null | undefined} storage
 */
export function loadLayout(storage) {
  try {
    const txt = storage?.getItem(LAYOUT_STORAGE_KEY);
    if (!txt) return presetLayout('clasico');
    return sanitizeLayout(JSON.parse(txt));
  } catch {
    return presetLayout('clasico');
  }
}

/**
 * Guarda la disposición (saneada). Devuelve false si no se pudo (sin almacenamiento o lleno).
 * @param {{ setItem(k: string, v: string): void } | null | undefined} storage
 */
export function saveLayout(storage, layout) {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(sanitizeLayout(layout)));
    return Boolean(storage);
  } catch {
    return false;
  }
}

/**
 * Botón resuelto: valores de fábrica + cambios de la disposición. Escribe en `out` (sin asignaciones).
 * @returns {{ h: string, v: string, x: number, y: number, d: number, s: number, o: number, hidden: boolean }}
 */
export function resolveButton(id, layout, out = { h: 'r', v: 'b', x: 0, y: 0, d: 0, s: 1, o: 1, hidden: false }) {
  const def = BUTTON_BY_ID[id];
  const ov = layout?.buttons?.[id];
  const p = def.pos;
  out.h = ov && ov.h ? ov.h : p[0];
  out.v = ov && ov.v ? ov.v : p[1];
  out.x = ov && ov.x != null ? ov.x : p[2];
  out.y = ov && ov.y != null ? ov.y : p[3];
  out.d = p[4];
  out.s = ov && ov.s != null ? ov.s : 1;
  out.o = ov && ov.o != null ? ov.o : 1;
  out.hidden = ov && typeof ov.hidden === 'boolean' ? ov.hidden : false;
  return out;
}

/** Escala de la interfaz táctil según la pantalla (el lado corto contra el de diseño). */
export function uiScaleFor(vw, vh) {
  const m = Math.min(vw, vh);
  return clamp(m / DESIGN_HEIGHT, 0.9, 1.4); // la misma que --u en mobile.css
}

/**
 * Centro y diámetro en pantalla (px CSS) de un botón resuelto, dentro del área útil vw × vh. Escribe en `out`.
 * @param {{ h: string, v: string, x: number, y: number, d: number, s: number }} b
 * @param {number} globalScale tamaño de todos los botones (preferencia)
 */
export function placeButton(b, vw, vh, globalScale, out = { cx: 0, cy: 0, d: 0 }) {
  const u = uiScaleFor(vw, vh);
  const d = b.d * b.s * globalScale * u;
  const r = d / 2;
  let cx = b.h === 'l' ? b.x * u : vw - b.x * u;
  let cy = b.v === 't' ? b.y * u : vh - b.y * u;
  cx = clamp(cx, r, Math.max(r, vw - r));
  cy = clamp(cy, r, Math.max(r, vh - r));
  out.cx = cx;
  out.cy = cy;
  out.d = d;
  return out;
}

/**
 * Punto de pantalla (centro tras arrastrar en el editor) → posición anclada a la esquina más cercana, en px de diseño.
 * @returns {{ h: 'l'|'r', v: 't'|'b', x: number, y: number }}
 */
export function anchorFromPoint(cx, cy, vw, vh) {
  const u = uiScaleFor(vw, vh);
  const h = cx < vw / 2 ? 'l' : 'r';
  const v = cy < vh / 2 ? 't' : 'b';
  const x = Math.round((h === 'l' ? cx : vw - cx) / u);
  const y = Math.round((v === 't' ? cy : vh - cy) / u);
  return { h, v, x: Math.max(0, x), y: Math.max(0, y) };
}

/** Desde que se toca el botón hasta el primer disparo, para que el arma llegue a la mira (ms). */
export const AIM_FIRE_SETTLE_MS = Object.freeze({ auto: 120, single: 220 });
/** Tras soltar, lo que sigue apuntando: los toques seguidos no suben y bajan el arma (ms). */
export const AIM_FIRE_LEAVE_MS = 300;

/**
 * Botón «apunta y dispara» (opcional): tocarlo apunta y, con el arma ya en la mira, dispara; al soltar deja de disparar y
 * de apuntar. Con francotirador (`onRelease`) se apunta mientras se mantiene y se dispara al soltar. Un toque corto también
 * dispara una vez. Si ya se apuntaba con el botón de apuntar, al soltar se sigue apuntando.
 * @param {(down: boolean) => void} trigger gatillo
 * @param {(on: boolean) => void} aim apuntar
 */
export function createAimFire(trigger, aim) {
  /** @type {'idle' | 'aiming' | 'firing' | 'leaving'} */
  let phase = 'idle';
  let aimedAt = 0;
  let leaveAt = 0;
  let settleMs = 0;
  let onRelease = false;
  let held = false;
  let own = false; // apunta este botón (y no el de apuntar)
  const leave = (now) => {
    phase = 'leaving';
    leaveAt = now + AIM_FIRE_LEAVE_MS;
  };
  return {
    get phase() {
      return phase;
    },
    /** @param {number} now @param {{ aiming: boolean, settleMs: number, onRelease?: boolean }} q */
    down(now, q) {
      if (phase === 'firing') trigger(false);
      if (phase === 'idle' || !q.aiming) {
        own = !q.aiming;
        aimedAt = own ? now : -Infinity;
        if (own) aim(true);
      }
      phase = 'aiming';
      held = true;
      settleMs = q.settleMs;
      onRelease = Boolean(q.onRelease);
    },
    up(now) {
      held = false;
      if (phase !== 'firing') return;
      trigger(false);
      leave(now);
    },
    /** El botón de apuntar, mientras apunta este: se queda apuntando al soltar. @returns {boolean} si era este */
    keepAim() {
      const was = own && phase !== 'idle';
      own = false;
      return was;
    },
    /** Cada fotograma. */
    update(now) {
      if (phase === 'aiming' && now - aimedAt >= settleMs && !(onRelease && held)) {
        trigger(true);
        phase = 'firing';
        if (!held) {
          trigger(false); // toque corto: el disparo ya quedó pedido
          leave(now);
        }
      } else if (phase === 'leaving' && now >= leaveAt) {
        phase = 'idle';
        if (own) aim(false);
        own = false;
      }
    },
    /** Cambio de modo, pérdida de foco: suelta todo sin disparar. */
    cancel() {
      if (phase === 'firing') trigger(false);
      if (own && phase !== 'idle') aim(false);
      phase = 'idle';
      held = false;
      own = false;
    }
  };
}

/**
 * Disparo automático (opcional, apagado de fábrica): solo con la mira sobre un enemigo vivo dentro del alcance
 * eficaz del arma en la mano, y con un arma de fuego que pueda disparar ahora.
 * @param {{ enabled: boolean, onEnemy: boolean, distance: number, range: number, canFire: boolean }} q
 */
export function shouldAutoFire(q) {
  if (!q || !q.enabled || !q.onEnemy || !q.canFire) return false;
  if (!(q.range > 0) || !(q.distance >= 0)) return false;
  return q.distance <= q.range;
}

/**
 * Giroscopio (DeviceMotionEvent.rotationRate, grados/s) → radianes de yaw/pitch de la cámara.
 * alpha, beta y gamma son los giros alrededor de los ejes x (derecha), y (arriba) y z (hacia quien mira) del aparato en
 * vertical (así los dan Chrome y Safari). `angle` = screen.orientation.angle: dónde quedan la derecha y el arriba de la
 * pantalla. Girar el aparato hacia un lado mueve la vista a ese lado; echar el borde de arriba hacia atrás, arriba; e
 * inclinarlo como un volante también gira la vista, con su propia sensibilidad (`tilt`). Escribe en `out`.
 * @param {{ alpha?: number | null, beta?: number | null, gamma?: number | null }} rate
 */
export function gyroDelta(rate, dtSec, angle, sens, tilt = 0, out = { yaw: 0, pitch: 0 }) {
  const a = (Math.round((angle || 0) / 90) * Math.PI) / 2;
  const sin = Math.round(Math.sin(a));
  const cos = Math.round(Math.cos(a));
  const x = rate.alpha || 0;
  const y = rate.beta || 0;
  const k = (Math.PI / 180) * Math.max(0, Math.min(0.1, dtSec || 0));
  out.yaw = ((x * sin + y * cos) * sens + (rate.gamma || 0) * tilt) * k;
  out.pitch = (x * cos - y * sin) * sens * k;
  return out;
}

/**
 * Por qué no hay giroscopio, para decirlo junto a la opción ('' = va bien o está apagado). Los navegadores solo dan el
 * sensor en una página segura (HTTPS o localhost), así que por http://192.168.x.x no llega nada.
 * @param {{ on: boolean, secure: boolean, supported: boolean, denied?: boolean, waitedMs?: number, events?: number }} s
 */
export function gyroProblem(s) {
  if (!s.on) return '';
  if (!s.secure) return 'Necesita conexión segura (HTTPS)';
  if (!s.supported) return 'Este aparato no tiene giroscopio';
  if (s.denied) return 'Sin permiso para usar el giroscopio';
  if (!s.events && (s.waitedMs || 0) >= GYRO_WAIT_MS) return 'No llegan datos del giroscopio';
  return '';
}
/** Cuánto se espera la primera lectura antes de avisar. */
export const GYRO_WAIT_MS = 1000;
