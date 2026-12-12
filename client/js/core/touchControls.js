// client/js/core/touchControls.js
// Controles táctiles del móvil (solo con core/mobile.js activo). Van a la MISMA entrada que el teclado y el ratón:
// - los botones simulan la tecla asignada a su acción en Ajustes (KeyboardEvent en el documento): input.js y main.js
//   los tratan igual que una tecla de verdad (recargar, saltar, E para recoger / revivir / subir al vehículo, G…);
// - disparar y apuntar son el clic izquierdo y el derecho (pointerPress / pointerRelease de input.js);
// - arrastrar a la derecha gira la vista (lookDelta de input.js, con la sensibilidad táctil);
// - el joystick flotante de la izquierda da una dirección analógica (player.touchAxes: andar y conducir) y pulsa
//   además W/A/S/D (para lo que solo lee teclas: drones, espectador, cortar un baile); empujarlo al borde hace correr.
// Cada pulsación se sigue por su pointerId (setPointerCapture): mover, mirar y disparar a la vez.
// Sin asignaciones por fotograma en update(); el DOM solo se toca cuando algo cambia (clases y transform).

import {
  TOUCH_BUTTONS,
  JOYSTICK,
  NEED,
  KEY_BIT,
  joystickVector,
  axesToKeyMask,
  touchLookRadPerPx,
  lookAccelGain,
  SENS_LEVELS,
  SENS_SCALE,
  sensFromSlider,
  sensLevelName,
  sliderFromSens,
  newLookSpeed,
  resolveTouchMode,
  modeHasJoystick,
  buttonInMode,
  buttonAction,
  resolveButton,
  placeButton,
  uiScaleFor,
  loadLayout,
  saveLayout,
  gyroDelta,
  gyroProblem,
  GYRO_WAIT_MS,
  shouldAutoFire,
  createAimFire,
  AIM_FIRE_SETTLE_MS,
  QUICK_CHAT,
  sprintLockState,
  scopeBand,
  resetSensitivity
} from './touchLogic.js';
import { SIGHTS } from '/shared/sights.js';
import { VEHICLE_WEAPONS } from '/shared/vehicleWeapons.js';
import { haptic, canVibrate } from './mobile.js';
import { keyForAction } from './settings.js';
import { createTouchEditor } from '../ui/touchEditor.js';
import { iconSvg, setIconText } from '../ui/icons.js';
import { WEAPON_SVG_PATHS } from '../ui/hud.js';
import { createWeaponPanel, weaponHasOptions, weaponPanelItems } from '../ui/weaponPanel.js';
import { createAutoPickup } from './autoPickup.js';
import { ONE_HAND_WEAPON_IDS, TWO_HAND_WEAPON_IDS } from '/shared/weaponGroups.js';
import { HALCON_WEAPON_IDS } from '/shared/drones.js';
import { VEHICLE_TYPES } from '/shared/vehicles.js';
import { WEAPONS, MOVE_MODE, PLAYER_STATE } from '/shared/mapData.js';

/** Pulsación larga de agacharse que pasa a cuerpo a tierra (ms). */
const CROUCH_TO_PRONE_MS = 450;
/** Fracción del ancho con el joystick (a la izquierda); el resto mira. */
const JOY_ZONE = 0.42;
/** Recorrido (px) para que un arrastre sobre las ranuras de armas cambie de arma en vez de elegir la tocada. */
const SLOT_SWIPE_PX = 28;
/** Mantener el dedo en la ranura del arma en mano: abre su panel (miras, silenciador, soltarla). */
const SLOT_HOLD_MS = 350;
/** Modos con las ranuras de armas a la vista. */
const SLOT_MODES = new Set(['foot', 'deployed', 'passengerArmed']);

/** Botones de disparo (en rojo). */
const FIRE_IDS = new Set(['fire', 'fireL', 'vFire']);
/** Marca del botón de un arma de vehículo que recarga (se dibuja con el icono de recargar). */
const RELOADING = 'recargando';
/** Modos dentro de un vehículo (su propia sensibilidad de cámara). */
const VEHICLE_MODES = new Set(['drive', 'heli', 'gunner', 'passengerArmed', 'passenger']);
/** Armas que no disparan solas aunque se active el disparo automático (explosivos y lanzadores). */
const NO_AUTOFIRE = new Set(['throwable', 'rocket_launcher', 'javelin', 'tatuco', 'mortar_60mm']);
/** Con «apunta y dispara», el botón solo dispara: el Javelin fija el blanco apuntando y los explosivos se cocinan. */
const NO_AIM_FIRE = new Set(['throwable', 'javelin']);
const AIM_FIRE_MODES = new Set(['foot', 'passengerArmed']);

const KEY_CODES = Object.freeze({ [KEY_BIT.W]: 'forward', [KEY_BIT.S]: 'back', [KEY_BIT.A]: 'left', [KEY_BIT.D]: 'right' });

/**
 * @param {{
 *   player: any, hud: any, world: any, droneControl?: any,
 *   isBlocked: () => boolean, openPause: () => void, openEmotes: () => void,
 *   requestPickup?: (lootId: string) => void, getSelfId?: () => string | null,
 *   canRevive?: () => boolean, isReplay?: () => boolean, autoFireTarget?: (range: number) => boolean,
 *   storage?: Storage | null
 * }} deps
 */
export function createTouchControls(deps) {
  const { player, hud, world } = deps;
  const storage = deps.storage === undefined ? safeStorage() : deps.storage;
  let layout = loadLayout(storage);

  // ---------------------------------------------------------------- DOM
  // Dos capas: la zona de arrastre (joystick y mirar) bajo el HUD, para que el minimapa y las ranuras de armas reciban
  // sus toques, y los botones sobre el HUD (también sobre el negro de la mira telescópica), con el resto transparente
  const zone = document.createElement('div');
  zone.className = 'tc-zone tc-hidden';
  const root = document.createElement('div');
  root.id = 'touch-ui';
  root.className = 'tc-root tc-hidden';
  root.setAttribute('aria-hidden', 'true');
  const joy = document.createElement('div');
  joy.className = 'tc-joy';
  joy.innerHTML = `<div class="tc-joy-base"></div><div class="tc-joy-knob"></div><div class="tc-joy-lock">${iconSvg('lock')}</div><div class="tc-joy-locked">${iconSvg('lock')} Correr</div>`;
  const joyKnob = /** @type {HTMLElement} */ (joy.children[1]);
  const joyLock = /** @type {HTMLElement} */ (joy.children[2]);
  root.appendChild(joy);

  const buttons = TOUCH_BUTTONS.map((def) => {
    const el = document.createElement('div');
    el.className = `tc-btn tc-off${def.pill ? ' tc-pill' : ''}${FIRE_IDS.has(def.id) ? ' tc-fire' : ''}`;
    el.dataset.btn = def.id;
    el.innerHTML = `${iconSvg(def.icon, 'tc-ico')}<span class="tc-lbl">${def.label}</span><span class="tc-badge"></span>`;
    root.appendChild(el);
    return {
      def,
      el,
      lbl: /** @type {HTMLElement} */ (el.children[1]),
      badge: /** @type {HTMLElement} */ (el.children[2]),
      visible: false,
      userHidden: false,
      on: false,
      badgeText: '',
      lblText: def.label,
      pointerId: -1,
      lx: 0,
      ly: 0,
      downAt: 0,
      crouchDone: false,
      speed: newLookSpeed()
    };
  });
  const byId = new Map(buttons.map((b) => [b.def.id, b]));
  // Chat rápido: frases de un toque, por el mismo chat de la sala (net.sendLobbyChat)
  const qchat = document.createElement('div');
  qchat.className = 'tc-qchat hidden';
  qchat.innerHTML = QUICK_CHAT.map((t, i) => `<button type="button" data-q="${i}">${t}</button>`).join('');
  root.appendChild(qchat);
  qchat.addEventListener('pointerup', (e) => {
    const q = /** @type {HTMLElement} */ (e.target).closest?.('[data-q]');
    if (!q) return;
    deps.sendChat?.(QUICK_CHAT[Number(q.dataset.q)]);
    qchat.classList.add('hidden');
  });
  const crouchBtn = byId.get('crouch');
  const adsBtn = byId.get('ads');
  const fireBtn = byId.get('fire');
  const fireLBtn = byId.get('fireL');
  const vAimBtn = byId.get('vAim');
  /** Botones que además miran al arrastrarlos (disparo a pie y del conductor o piloto) y los de disparo. */
  const lookBtns = buttons.filter((b) => b.def.look);
  const ammoBtns = [byId.get('fire'), byId.get('fire2'), byId.get('vFire'), byId.get('vFire2')];
  document.body.append(zone, root);
  // Sin los eventos de ratón de compatibilidad que el navegador genera tras un toque (soltarían el disparo) ni
  // desplazamiento: el único escucha no pasivo, y solo sobre los controles
  const noCompat = (e) => { if (e.cancelable) e.preventDefault(); };
  zone.addEventListener('touchstart', noCompat, { passive: false });
  root.addEventListener('touchstart', noCompat, { passive: false });

  // ---------------------------------------------------------------- estado
  let mode = 'hidden';
  let forcedMode = null;
  let need = 0;
  let width = 0;
  let height = 0;
  let rootLeft = 0;
  let rootTop = 0;
  let uiScale = 1;
  let joyRadius = JOYSTICK.radius;
  let joyRestX = 0;
  let joyRestY = 0;
  const joyState = { id: -1, cx: 0, cy: 0, x: 0, y: 0, mag: 0, knobX: 0, knobY: 0, sprint: false, keyMask: 0, sprintKey: false, lock: 0, locked: false };
  const outside = { id: -1, x: 0, y: 0 };
  const look = { id: -1, lx: 0, ly: 0, speed: newLookSpeed() };
  /** Teclas que los controles tienen pulsadas (código → cuántos las sujetan). */
  const held = new Map();
  let lastKills = player.kills || 0;
  let autoFiring = false;
  let editor = null;
  let layoutDirty = true;
  const slot = { id: -1, x: 0, y: 0, timer: 0, held: false, target: /** @type {Element | null} */ (null) };

  // ---------------------------------------------------------------- teclas simuladas
  function keyEvent(type, code) {
    if (!code) return;
    document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
  }
  function keyDown(code) {
    if (!code) return;
    const n = held.get(code) || 0;
    held.set(code, n + 1);
    if (n === 0) keyEvent('keydown', code);
  }
  function keyUp(code) {
    if (!code) return;
    const n = held.get(code) || 0;
    if (n <= 1) {
      held.delete(code);
      if (n === 1) keyEvent('keyup', code);
    } else held.set(code, n - 1);
  }
  function keyTap(code) {
    if (!code || held.has(code)) return;
    keyEvent('keydown', code);
    keyEvent('keyup', code);
  }
  const codeOf = (actionId) => keyForAction(actionId);

  // ---------------------------------------------------------------- joystick
  function setJoyKeys(mask, sprint) {
    if (mask !== joyState.keyMask) {
      for (const bit of [KEY_BIT.W, KEY_BIT.S, KEY_BIT.A, KEY_BIT.D]) {
        const was = Boolean(joyState.keyMask & bit);
        const now = Boolean(mask & bit);
        if (was !== now) (now ? keyDown : keyUp)(codeOf(KEY_CODES[bit]));
      }
      joyState.keyMask = mask;
    }
    if (sprint !== joyState.sprintKey) {
      (sprint ? keyDown : keyUp)(codeOf('sprint'));
      joyState.sprintKey = sprint;
    }
  }
  function placeJoy(cx, cy) {
    joy.style.transform = `translate3d(${Math.round(cx - joyRadius)}px, ${Math.round(cy - joyRadius)}px, 0)`;
  }
  function setKnob(x, y) {
    joyKnob.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }
  function joyStart(e, x, y) {
    // Tocar el joystick otra vez quita el bloqueo de carrera
    if (joyState.locked) cancelLock();
    joyState.id = e.pointerId;
    // El centro va donde cae el pulgar (sin salirse de la pantalla)
    joyState.cx = Math.max(joyRadius, Math.min(width * JOY_ZONE, x));
    joyState.cy = Math.max(joyRadius, Math.min(height - joyRadius, y));
    placeJoy(joyState.cx, joyState.cy);
    joy.classList.add('tc-active');
    joyMove(x, y);
  }
  function joyMove(x, y) {
    joystickVector(x - joyState.cx, y - joyState.cy, joyRadius, joyState, layout.deadzone);
    setKnob(joyState.knobX, joyState.knobY);
    // Candado de carrera: aparece al arrastrar muy por encima; soltar sobre él corre solo
    const lock = layout.sprintLock && mode === 'foot' ? sprintLockState(x - joyState.cx, y - joyState.cy, joyRadius) : 0;
    if (lock !== joyState.lock) {
      joyState.lock = lock;
      joy.classList.toggle('tc-lock-armed', lock > 0);
      joy.classList.toggle('tc-lock-over', lock === 2);
    }
    const axes = player.touchAxes;
    axes.active = joyState.mag > 0;
    axes.x = joyState.x;
    axes.y = joyState.y;
    // Correr solo a pie (en un vehículo Mayús es el turbo, con su botón)
    const sprint = joyState.sprint && (mode === 'foot' || mode === 'spectatorFree');
    if (sprint !== joyState.sprintKey) joy.classList.toggle('tc-sprint', sprint);
    setJoyKeys(axesToKeyMask(joyState.x, joyState.y), sprint);
  }
  function joyEnd() {
    joyState.id = -1;
    if (joyState.lock === 2 && mode === 'foot') {
      engageLock();
      return;
    }
    clearLockUi();
    const axes = player.touchAxes;
    axes.active = false;
    axes.x = 0;
    axes.y = 0;
    joyState.mag = 0;
    setJoyKeys(0, false);
    joy.classList.remove('tc-active', 'tc-sprint');
    placeJoy(joyRestX, joyRestY);
    setKnob(0, 0);
  }

  function clearLockUi() {
    if (joyState.lock) {
      joyState.lock = 0;
      joy.classList.remove('tc-lock-armed', 'tc-lock-over');
    }
  }
  /** Bloqueo de carrera: adelante y Mayús sujetos sin el pulgar; se gira con la cámara. */
  function engageLock() {
    clearLockUi();
    joyState.locked = true;
    const axes = player.touchAxes;
    axes.active = true;
    axes.x = 0;
    axes.y = 1;
    setJoyKeys(KEY_BIT.W, true);
    joy.classList.add('tc-locked');
    joy.classList.remove('tc-active');
    setKnob(0, -joyRadius);
  }
  function cancelLock() {
    if (!joyState.locked) return;
    joyState.locked = false;
    joy.classList.remove('tc-locked', 'tc-sprint');
    const axes = player.touchAxes;
    axes.active = false;
    axes.x = 0;
    axes.y = 0;
    setJoyKeys(0, false);
    placeJoy(joyRestX, joyRestY);
    setKnob(0, 0);
  }

  // ---------------------------------------------------------------- mirar
  /** Gira la vista al momento, sin suavizado: lo que se mueve el dedo `p` desde su último evento, por su aceleración. */
  function lookFinger(p, e) {
    const dx = e.clientX - p.lx;
    const dy = e.clientY - p.ly;
    if (!dx && !dy) return;
    p.lx = e.clientX;
    p.ly = e.clientY;
    const gain = lookAccelGain(p.speed, Math.hypot(dx, dy), e.timeStamp, Math.min(width, height), player.aimingZoom ? 0 : layout.lookAccel);
    lookBy(dx * gain, dy * gain);
  }
  function lookStart(p, e) {
    p.lx = e.clientX;
    p.ly = e.clientY;
    p.speed.v = -1;
    p.speed.t = e.timeStamp;
  }
  function lookBy(dx, dy) {
    let rad = touchLookRadPerPx(Math.min(width, height), layout.lookSens);
    if (VEHICLE_MODES.has(mode)) rad *= layout.vehSens;
    let ads = layout.adsSens;
    if (player.aimingZoom) {
      const sight = SIGHTS[player.getActiveSightId?.()];
      const sniper = player.equipped === 'sniper' || player.equipped === 'awm' || sight?.id === 'hunter_scope';
      // Con la mira doble (4x + punto rojo encima) mirando por el punto rojo cuenta como punto rojo
      const mag = player.usingPiggyback?.() ? 1 : sight?.magnification || 1;
      ads *= layout.scopeMul[scopeBand(mag, sniper)] ?? 1;
    }
    player.lookDelta(dx, dy * layout.ratioY, rad, ads, layout.invertY);
  }

  // ---------------------------------------------------------------- botones
  // Botón rojo con «apunta y dispara» (Ajustes → Táctil)
  const aimFire = createAimFire(
    (down) => (down ? player.pointerPress(0) : player.pointerRelease(0)),
    (on) => (on ? player.pointerPress(2) : player.pointerRelease(2))
  );
  function canAimFire() {
    const spec = WEAPONS[player.equipped];
    return layout.fireMode === 'aimFire' && AIM_FIRE_MODES.has(mode) && Boolean(spec && spec.range > 5 && !spec.deploy) && !NO_AIM_FIRE.has(player.equipped);
  }
  function press(b, e) {
    const def = b.def;
    const act = buttonAction(def.id, codeOf);
    if (!act) return;
    b.pointerId = e ? e.pointerId : -1;
    b.downAt = performance.now();
    b.crouchDone = false;
    b.el.classList.add('tc-down');
    if (def.look && e) {
      // El botón de disparo también mira al arrastrarlo (independiente del dedo que mira en la zona derecha)
      lookStart(b, e);
    }
    if ('fire' in act) {
      if (act.fire === 0 && canAimFire()) {
        const spec = WEAPONS[player.equipped];
        b.aimFire = true;
        aimFire.down(performance.now(), {
          aiming: player.aimingZoom,
          settleMs: spec.auto ? AIM_FIRE_SETTLE_MS.auto : AIM_FIRE_SETTLE_MS.single,
          onRelease: player.equipped === 'sniper' || player.equipped === 'awm'
        });
        return;
      }
      aimFire.cancel();
      player.pointerPress(act.fire);
      return;
    }
    if (act.ads) {
      if (aimFire.keepAim()) return; // apuntaba el botón de disparo: ahora se queda apuntando
      if (layout.adsMode === 'hold') player.pointerPress(2);
      else if (player.aimingZoom) player.pointerRelease(2);
      else player.pointerPress(2);
      return;
    }
    if (act.ui) {
      uiAction(act.ui);
      return;
    }
    if (def.kind === 'crouch') return; // se decide al soltar (o al pasar el tiempo de la pulsación larga)
    if (def.kind === 'hold') keyDown(act.code);
    else keyTap(act.code);
  }
  function release(b) {
    const def = b.def;
    b.el.classList.remove('tc-down');
    if (b.pointerId === -1 && !b.downAt) return;
    b.pointerId = -1;
    const act = buttonAction(def.id, codeOf);
    b.downAt = 0;
    if (!act) return;
    if ('fire' in act) {
      if (b.aimFire) {
        b.aimFire = false;
        if (!fireBtn.aimFire && !fireLBtn.aimFire) aimFire.up(performance.now());
        return;
      }
      player.pointerRelease(act.fire);
      return;
    }
    if (act.ads) {
      if (layout.adsMode === 'hold') player.pointerRelease(2);
      return;
    }
    if (def.kind === 'crouch') {
      // Toque: agacharse (corriendo, deslizarse); la pulsación larga ya tumbó
      if (!b.crouchDone) keyTap(joyState.sprintKey ? codeOf('slide') : act.code);
      return;
    }
    if (def.kind === 'hold') keyUp(act.code);
  }
  function uiAction(id) {
    const dc = deps.droneControl;
    if (id === 'pause') deps.openPause();
    else if (id === 'chat') qchat.classList.toggle('hidden');
    else if (id === 'emote') deps.openEmotes();
    else if (id === 'droneExit') keyTap(codeOf(dc?.controlType === 'halcon' ? 'droneHalcon' : 'droneAtlas'));
    else if (id === 'droneWeapon' && dc) {
      const i = HALCON_WEAPON_IDS.indexOf(dc.weapon);
      keyTap(`Digit${((i + 1) % HALCON_WEAPON_IDS.length) + 1}`);
    } else if (id === 'droneZoom' && dc) {
      if (dc.zoom >= 4.9) dc.zoom = 1;
      else dc.onWheel?.(-1);
    }
  }

  // ---------------------------------------------------------------- punteros
  function localX(e) {
    return e.clientX - rootLeft;
  }
  function localY(e) {
    return e.clientY - rootTop;
  }
  function onDown(e) {
    if (mode === 'hidden' || editor?.isOpen()) return;
    const target = /** @type {Element} */ (e.target);
    // El chat rápido y el panel del arma se quedan su toque: si la zona de mirar lo capturara, sus botones no harían nada
    if (target.closest?.('.tc-qchat, .tc-wpanel')) return;
    const btnEl = target.closest?.('[data-btn]');
    if (btnEl) {
      const b = byId.get(btnEl.dataset.btn);
      if (!b || !b.visible || b.pointerId !== -1) return;
      capture(btnEl, e.pointerId);
      press(b, e);
      return;
    }
    qchat.classList.add('hidden'); // tocar fuera cierra el chat rápido
    // Y el panel del arma, pero solo un toque: moverse o mirar con otro dedo lo deja abierto (onUp)
    outside.id = e.pointerId;
    outside.x = e.clientX;
    outside.y = e.clientY;
    const x = localX(e);
    const y = localY(e);
    if (modeHasJoystick(mode) && joyState.id === -1 && x < width * JOY_ZONE) {
      capture(zone, e.pointerId);
      joyStart(e, x, y);
      return;
    }
    if (look.id === -1) {
      capture(zone, e.pointerId);
      look.id = e.pointerId;
      lookStart(look, e);
    }
  }
  function onMove(e) {
    const id = e.pointerId;
    for (const b of lookBtns) {
      if (b.pointerId !== id) continue;
      lookFinger(b, e);
      return;
    }
    if (id === joyState.id) joyMove(localX(e), localY(e));
    else if (id === look.id) {
      // Varios movimientos por fotograma (pantallas de 120 Hz, o pocos FPS) llegan juntos: se cuenta siempre desde la
      // última posición, así que no se pierde ninguno
      lookFinger(look, e);
    }
  }
  function onUp(e) {
    const id = e.pointerId;
    if (id === outside.id) {
      outside.id = -1;
      if (e.type === 'pointerup' && Math.hypot(e.clientX - outside.x, e.clientY - outside.y) < 12) weaponPanel.close();
    }
    if (id === joyState.id) joyEnd();
    // Lo último que se movió antes de levantar el dedo también cuenta
    if (e.type === 'pointerup') {
      if (id === look.id) lookFinger(look, e);
      for (const b of lookBtns) if (b.pointerId === id) lookFinger(b, e);
    }
    if (id === look.id) look.id = -1;
    for (const b of buttons) if (b.pointerId === id) release(b);
  }
  function capture(el, id) {
    try {
      el.setPointerCapture(id);
    } catch {
      /* puntero ya suelto */
    }
  }
  for (const layer of [zone, root]) {
    layer.addEventListener('pointerdown', onDown, { passive: true });
    layer.addEventListener('pointermove', onMove, { passive: true });
    layer.addEventListener('pointerup', onUp, { passive: true });
    layer.addEventListener('pointercancel', onUp, { passive: true });
    layer.addEventListener('lostpointercapture', onUp, { passive: true });
  }

  /** Suelta todo (al ocultarse los controles, perder el foco o cambiar de modo). */
  function releaseAll() {
    if (joyState.lock === 2) clearLockUi(); // soltar por cambio de modo no bloquea la carrera
    cancelLock();
    if (joyState.id !== -1 || joyState.keyMask || joyState.sprintKey) joyEnd();
    look.id = -1;
    for (const b of buttons) {
      if (b.pointerId === -1 && !b.downAt) continue;
      b.crouchDone = true; // soltar por cambio de modo no es un toque de agacharse
      release(b);
    }
    aimFire.cancel();
    for (const code of [...held.keys()]) {
      held.set(code, 1);
      keyUp(code);
    }
    if (autoFiring) {
      autoFiring = false;
      player.pointerRelease(0);
    }
  }
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });

  // ---------------------------------------------------------------- ranuras de armas y minimapa (HUD)
  const SLOT_CODES = { 'slot-fists': 'Digit1', 'slot-one-hand': 'Digit2', 'slot-two-hand': 'Digit3', 'slot-throwable': 'Digit4' };
  const slotsBox = document.querySelector('.weapon-slots');
  slotsBox?.addEventListener('pointerdown', (e) => {
    if (!SLOT_MODES.has(mode) || slot.id !== -1) return;
    slot.id = e.pointerId;
    slot.x = e.clientX;
    slot.y = e.clientY;
    slot.held = false;
    slot.target = /** @type {Element} */ (e.target).closest('.w-slot');
    capture(slotsBox, e.pointerId);
    clearTimeout(slot.timer);
    if (slot.target?.classList.contains('active')) {
      slot.timer = setTimeout(() => {
        if (slot.id === -1) return;
        slot.held = openWeaponPanel();
        if (slot.held && layout.haptics) haptic(15);
      }, SLOT_HOLD_MS);
    }
  }, { passive: true });
  // Deslizar (o salirse) no es mantener
  slotsBox?.addEventListener('pointermove', (e) => {
    if (e.pointerId === slot.id && Math.hypot(e.clientX - slot.x, e.clientY - slot.y) > 12) clearTimeout(slot.timer);
  }, { passive: true });
  const slotUp = (e) => {
    if (e.pointerId !== slot.id) return;
    slot.id = -1;
    clearTimeout(slot.timer);
    const target = slot.target;
    slot.target = null;
    if (slot.held) return; // abrió el panel
    weaponPanel.close();
    const dx = e.clientX - slot.x;
    if (Math.abs(dx) >= SLOT_SWIPE_PX) player.cycleWeapon?.(dx > 0 ? 1 : -1);
    else if (target?.classList.contains('locked')) emptySlot(target);
    else if (target && SLOT_CODES[target.id]) keyTap(SLOT_CODES[target.id]);
  };
  /** Ranura vacía: se sacude y dice qué falta, en vez de no hacer nada. */
  function emptySlot(el) {
    el.classList.remove('tc-shake');
    void (/** @type {HTMLElement} */ (el).offsetWidth); // reinicia la animación si se toca seguido
    el.classList.add('tc-shake');
    if (layout.haptics) haptic(10);
    hud.showToast?.(el.id === 'slot-one-hand' ? 'No llevas pistola ni revólver' : el.id === 'slot-throwable' ? 'No llevas bombas' : 'No llevas un arma de dos manos', 'ban');
  }
  // ---- Panel del arma en mano
  const weaponPanel = createWeaponPanel(root, {
    getItems: () => weaponPanelItems(player, {
      sight: player.getActiveSightId?.() || 'iron',
      canDrop: mode === 'foot' && player.equipped !== 'fists' && player.equipped !== 'throwable'
    }),
    onPick: (it) => {
      // Lo mismo que hacen T, U e Y en el teclado
      if (it.act === 'sight') player.selectSight?.(it.id);
      else if (it.act === 'suppressor') player.toggleSuppressor?.();
      else keyTap(codeOf('dropWeapon'));
    }
  });
  function openWeaponPanel() {
    player.ensureSightState?.();
    qchat.classList.add('hidden');
    return SLOT_MODES.has(mode) && weaponPanel.open();
  }
  const ammoBox = document.querySelector('.ammo-box');
  ammoBox?.insertAdjacentHTML('beforeend', iconSvg('chevron-up', 'tc-more-ico'));
  ammoBox?.addEventListener('pointerup', () => {
    if (!SLOT_MODES.has(mode)) return;
    if (weaponPanel.isOpen()) weaponPanel.close();
    else openWeaponPanel();
  }, { passive: true });
  let hintKey = '';
  /** La marca de «hay algo que cambiar» en la ranura en mano y junto al nombre del arma; y el panel, al cambiar de arma. */
  function updateWeaponHint() {
    if (player.equipped !== hintKey) {
      hintKey = player.equipped;
      weaponPanel.close();
    }
    const more = weaponHasOptions(player);
    if (more !== document.documentElement.classList.contains('tc-more')) document.documentElement.classList.toggle('tc-more', more);
  }
  // ---- Recoger al pasar por encima (opcional)
  const autoPickup = createAutoPickup();
  const _who = { id: /** @type {string | null} */ (null), x: 0, z: 0, free: false, weapons: {}, sights: /** @type {any} */ (null), suppressorOwned: false };
  function updateAutoPickup() {
    if (!layout.autoPickup || !deps.requestPickup || !(need & NEED.interact)) return;
    const it = hud.getInteractable?.();
    if (it?.kind !== 'loot') return;
    _who.id = deps.getSelfId?.() ?? null;
    _who.x = player.x;
    _who.z = player.z;
    _who.free = mode === 'foot' && player.alive && !player.isHealing && !player.isSwimming && !player.throwPending && !player.grenadeCookStart;
    _who.weapons = player.weapons;
    _who.sights = player.sights;
    _who.suppressorOwned = Boolean(player.suppressorOwned);
    if (autoPickup.want(world.lootItemsData?.get(it.id), _who, performance.now())) deps.requestPickup(it.id);
  }
  slotsBox?.addEventListener('pointerup', slotUp, { passive: true });
  slotsBox?.addEventListener('pointercancel', () => {
    slot.id = -1;
    clearTimeout(slot.timer);
  }, { passive: true });
  // En cada ranura, la silueta del arma que se lleva (el nombre ya va encima, con la munición)
  const slotIcon = (id, html) => document.getElementById(id)?.insertAdjacentHTML('beforeend', html);
  const silhouette = (w) => `<svg class="tc-slot-ico" viewBox="0 4 120 34" aria-hidden="true"><path d="${WEAPON_SVG_PATHS[w]}"/></svg>`;
  slotIcon('slot-fists', silhouette('fists'));
  slotIcon('slot-one-hand', silhouette('pistol'));
  slotIcon('slot-two-hand', silhouette('rifle'));
  slotIcon('slot-throwable', iconSvg('bomb', 'tc-slot-ico'));
  const slotGroups = [
    { ids: ONE_HAND_WEAPON_IDS, path: document.querySelector('#slot-one-hand path'), held: 'pistol' },
    { ids: TWO_HAND_WEAPON_IDS, path: document.querySelector('#slot-two-hand path'), held: 'rifle' }
  ];
  function updateSlots() {
    for (const g of slotGroups) {
      let held = g.held;
      if (g.ids.includes(player.equipped)) held = player.equipped;
      else if (!player.weapons?.[held]?.unlocked) {
        for (const id of g.ids) if (player.weapons?.[id]?.unlocked) { held = id; break; }
      }
      if (held !== g.held && WEAPON_SVG_PATHS[held]) {
        g.held = held;
        g.path?.setAttribute('d', WEAPON_SVG_PATHS[held]);
      }
    }
  }
  // Tocar el minimapa lo agranda (y otra vez lo devuelve a su esquina)
  document.querySelector('.minimap-frame')?.addEventListener('pointerdown', () => {
    if (mode !== 'hidden') document.documentElement.classList.toggle('tc-map-big');
  }, { passive: true });

  // Tocar vivos y bajas abre la tabla de la partida (la misma de Tab); tocarla, o los contadores otra vez, la cierra
  const scoreEl = document.getElementById('scoreboard');
  const statsBox = document.querySelector('.hud-top-right');
  function showScoreboard(on) {
    if (scoreEl && scoreEl.classList.contains('hidden') === on) keyEvent(on ? 'keydown' : 'keyup', 'Tab');
  }
  if (statsBox && scoreEl) {
    const hint = document.createElement('span');
    hint.className = 'tc-score-ico';
    hint.innerHTML = iconSvg('list-ordered');
    statsBox.append(hint);
    statsBox.addEventListener('click', () => {
      if (mode !== 'hidden') showScoreboard(scoreEl.classList.contains('hidden'));
    });
    scoreEl.addEventListener('click', () => showScoreboard(false));
  }

  // ---------------------------------------------------------------- disposición
  const _b = { h: 'r', v: 'b', x: 0, y: 0, d: 0, s: 1, o: 1, hidden: false };
  const _p = { cx: 0, cy: 0, d: 0 };
  function relayout() {
    const r = root.getBoundingClientRect();
    rootLeft = r.left;
    rootTop = r.top;
    width = r.width;
    height = r.height;
    if (!(width > 0 && height > 0)) return;
    uiScale = uiScaleFor(width, height);
    for (const b of buttons) {
      resolveButton(b.def.id, layout, _b);
      placeButton(_b, width, height, layout.scale, _p);
      b.userHidden = _b.hidden;
      const d = _p.d;
      const w = b.def.pill ? d * 2.5 : d;
      const h = b.def.pill ? d * 0.82 : d;
      const st = b.el.style;
      st.width = `${Math.round(w)}px`;
      st.height = `${Math.round(h)}px`;
      st.fontSize = `${Math.round(d * 0.36)}px`;
      st.opacity = String(Math.min(1, _b.o * layout.opacity));
      st.transform = `translate3d(${Math.round(_p.cx - w / 2)}px, ${Math.round(_p.cy - h / 2)}px, 0)`;
    }
    joyRadius = JOYSTICK.radius * uiScale * layout.scale;
    joyRestX = 120 * uiScale;
    joyRestY = height - 112 * uiScale;
    joy.style.width = joy.style.height = `${Math.round(joyRadius * 2)}px`;
    const lockD = Math.round(joyRadius * JOYSTICK.lockHit * 2);
    joyLock.style.width = joyLock.style.height = `${lockD}px`;
    joyLock.style.fontSize = `${Math.round(lockD * 0.5)}px`;
    joyLock.style.top = `${Math.round(joyRadius - JOYSTICK.lockOffset * joyRadius - lockD / 2)}px`;
    joyLock.style.left = `${Math.round(joyRadius - lockD / 2)}px`;
    joy.style.opacity = String(Math.min(1, layout.opacity + 0.1));
    if (joyState.id === -1 && !joyState.locked) placeJoy(joyRestX, joyRestY);
    layoutDirty = false;
    lastMode = '';
  }
  window.addEventListener('resize', () => { layoutDirty = true; });
  window.addEventListener('orientationchange', () => { layoutDirty = true; });

  // ---------------------------------------------------------------- cada fotograma
  const sit = { active: false, alive: false, state: '', drone: null, seat: -1, flight: false, mountWeapons: 0, seatArmed: false, deployed: false, spectatorFree: false, blocked: false, replay: false };
  let lastMode = '';
  let lastNeed = -1;
  let lastAim = false;
  let lastInteract = '';
  let gyroOn = false;

  function vehicleType() {
    const id = player.vehicleId;
    if (!id) return null;
    const row = player.vehiclePred || world?.vehicleView?.latest?.(id);
    return row ? VEHICLE_TYPES[row.type] || null : null;
  }

  function computeSituation() {
    const dc = deps.droneControl;
    sit.active = Boolean(player.active);
    sit.alive = Boolean(player.alive);
    sit.state = player.state;
    sit.blocked = Boolean(deps.isBlocked()) || Boolean(editor?.isOpen());
    sit.replay = Boolean(deps.isReplay?.());
    sit.drone = dc?.isControlling?.() ? dc.controlType : null;
    sit.seat = player.seat ?? -1;
    const vt = sit.state === PLAYER_STATE.VEHICLE ? vehicleType() : null;
    sit.flight = Boolean(vt?.flight);
    sit.mountWeapons = sit.state === PLAYER_STATE.VEHICLE ? player.vehicleMount?.()?.mount.weapons.length || 0 : 0;
    sit.seatArmed = sit.state === PLAYER_STATE.VEHICLE && Boolean(player.seatIsArmed?.());
    sit.deployed = player.moveMode === MOVE_MODE.DEPLOYED && Boolean(WEAPONS[player.equipped]?.deploy);
    sit.spectatorFree = !sit.alive && player.spectatorState?.().mode === 'free';
    let n = 0;
    if (sit.state === PLAYER_STATE.GROUND && (hud.getInteractable?.() || deps.canRevive?.())) n |= NEED.interact;
    if (player.medkits > 0) n |= NEED.medkit;
    if (player.bandages > 0) n |= NEED.bandage;
    if ((player.throwableCount?.() ?? 0) > 0) n |= NEED.throwable;
    if (dc && (dc.items?.atlas > 0 || dc.active?.atlas)) n |= NEED.atlas;
    if (dc && (dc.items?.halcon > 0 || dc.active?.halcon)) n |= NEED.halcon;
    if (player.aimingZoom) n |= NEED.aiming;
    if (vt && (vt.boost || vt.flight)) n |= NEED.boost;
    if (vt && vt.seats?.length > 1) n |= NEED.seats;
    if (sit.mountWeapons > 1) n |= NEED.mount2;
    if (sit.mountWeapons === 1) n |= NEED.mount1;
    if (sit.mountWeapons > 0) n |= NEED.mountAny;
    if (sit.state === PLAYER_STATE.GROUND && player.canEmote?.(false)) n |= NEED.emote;
    return n;
  }

  function applyVisibility() {
    root.dataset.mode = mode;
    for (const b of buttons) {
      const vis = mode !== 'hidden' && !b.userHidden && buttonInMode(b.def, mode, need);
      if (vis !== b.visible) {
        b.visible = vis;
        b.el.classList.toggle('tc-off', !vis);
        if (!vis && (b.pointerId !== -1 || b.downAt)) {
          b.crouchDone = true;
          release(b);
        }
      }
    }
    joy.classList.toggle('tc-off', !modeHasJoystick(mode));
    if (!modeHasJoystick(mode) && joyState.id !== -1) joyEnd();
  }

  function updateBadges() {
    // Munición de las armas del vehículo en sus botones (el icono de recargar mientras recarga); a pie, sin número
    const mount = sit.mountWeapons > 0 ? player.vehicleMount?.() : null;
    const now = mount ? performance.now() : 0;
    for (let i = 0; i < ammoBtns.length; i++) {
      const b = ammoBtns[i];
      if (!b.visible || !mount) {
        setBadgeOf(b, '');
        continue;
      }
      const w = i % 2; // fire / vFire: arma 0; fire2 / vFire2: arma 1
      const id = mount.mount.weapons[w];
      const own = player.vehicleAmmo?.[w];
      if (!id) setBadgeOf(b, '');
      else if (own && own.reloadUntil > now) setBadgeOf(b, RELOADING);
      else setBadgeOf(b, String(own?.ammo ?? VEHICLE_WEAPONS[id]?.magSize ?? ''));
    }
    setBadge('medkit', player.medkits || 0);
    setBadge('bandage', player.bandages || 0);
    setBadge('grenade', player.throwableCount?.() ?? 0);
    const it = need & NEED.interact ? hud.getInteractable?.() : null;
    const text = it?.promptText ? String(it.promptText).replace(/^\s*\[[^\]]*\]\s*/, '') : need & NEED.interact ? 'Revivir' : 'Usar';
    if (text !== lastInteract) {
      lastInteract = text;
      const b = byId.get('interact');
      if (b) b.lbl.textContent = text;
    }
  }
  function setBadge(id, n) {
    setBadgeOf(byId.get(id), n > 0 ? String(n) : '');
  }
  function setBadgeOf(b, t) {
    if (b && b.badgeText !== t) {
      b.badgeText = t;
      if (t === RELOADING) b.badge.innerHTML = iconSvg('refresh-cw');
      else b.badge.textContent = t;
    }
  }

  function update() {
    if (layoutDirty) relayout();
    const n = computeSituation();
    const nextMode = forcedMode || resolveTouchMode(sit);
    if (nextMode !== mode) {
      // Al cambiar de modo (subir a un vehículo, morir, entrar en un dron) nada queda pulsado
      releaseAll();
      mode = nextMode;
      const hidden = mode === 'hidden';
      root.classList.toggle('tc-hidden', hidden);
      zone.classList.toggle('tc-hidden', hidden);
      document.documentElement.classList.toggle('tc-in-game', !hidden);
      document.documentElement.dataset.tcMode = mode; // mobile.css: qué piezas del HUD van en cada modo
      // El botón de saltar va por encima de la pantalla de eliminado y de la repetición
      document.documentElement.classList.toggle('tc-replay', mode === 'replay');
      showScoreboard(false);
      if (hidden) document.documentElement.classList.remove('tc-map-big');
      qchat.classList.add('hidden');
      weaponPanel.close();
    }
    // Sin ratón que capturar: el aviso «haz clic para capturar el ratón» no aplica
    player.pointerLocked = mode !== 'hidden';
    if (nextMode !== lastMode || n !== lastNeed) {
      need = n;
      lastNeed = n;
      lastMode = nextMode;
      applyVisibility();
    }
    if (mode === 'hidden') return;
    // Pulsación larga de agacharse: cuerpo a tierra
    const crouch = crouchBtn;
    if (crouch.downAt && !crouch.crouchDone && performance.now() - crouch.downAt >= CROUCH_TO_PRONE_MS) {
      crouch.crouchDone = true;
      keyTap(codeOf('prone'));
      crouch.el.classList.add('tc-long');
    } else if (!crouch.downAt) crouch.el.classList.remove('tc-long');
    if (player.aimingZoom !== lastAim) {
      lastAim = player.aimingZoom;
      adsBtn.el.classList.toggle('tc-on', lastAim);
      vAimBtn.el.classList.toggle('tc-on', lastAim);
    }
    updateBadges();
    updateSlots();
    updateWeaponHint();
    updateAutoPickup();
    // Vibración al eliminar a alguien
    const kills = player.kills || 0;
    if (kills > lastKills && layout.haptics) haptic(45);
    lastKills = kills;
    updateAutoFire();
    aimFire.update(performance.now());
    updateGyro();
  }

  // ---------------------------------------------------------------- disparo automático (opcional)
  function updateAutoFire() {
    const firePressed = fireBtn.pointerId !== -1 || fireLBtn.pointerId !== -1;
    let want = false;
    if (layout.autoFire && mode === 'foot' && !firePressed && deps.autoFireTarget) {
      const spec = WEAPONS[player.equipped];
      const canFire = Boolean(spec && spec.range > 5 && !spec.deploy && !player.reloading && !NO_AUTOFIRE.has(player.equipped));
      // El alcance eficaz del arma lo comprueba autoFireTarget (solo enemigos a menos de esos metros)
      want = shouldAutoFire({ enabled: true, onEnemy: canFire && deps.autoFireTarget(spec.range), distance: 0, range: spec?.range || 0, canFire });
    }
    if (want !== autoFiring) {
      autoFiring = want;
      if (want) player.pointerPress(0);
      else player.pointerRelease(0);
    }
  }

  // ---------------------------------------------------------------- giroscopio (opcional)
  const _g = { yaw: 0, pitch: 0 };
  // Estado del sensor para avisar junto a la opción cuando no llega nada (gyroProblem)
  const gyroState = { on: false, secure: window.isSecureContext, supported: typeof window.DeviceMotionEvent !== 'undefined', denied: false, waitedMs: 0, events: 0 };
  let showGyroNote = () => {};
  function onMotion(e) {
    const r = e.rotationRate;
    if (!r || (r.alpha === null && r.beta === null && r.gamma === null)) return;
    if (gyroState.events++ === 0) showGyroNote();
    if (mode === 'hidden') return;
    if (layout.gyro === 'ads' && !player.aimingZoom) return;
    const angle = screen.orientation?.angle ?? /** @type {any} */ (window).orientation ?? 90;
    gyroDelta(r, (e.interval > 1 ? e.interval / 1000 : e.interval) || 0.016, angle, layout.gyroSens, layout.gyroTilt, _g);
    if (!_g.yaw && !_g.pitch) return;
    // Al motor de la vista como px equivalentes (con su ajuste al zoom de la mira)
    const rad = touchLookRadPerPx(Math.min(width, height), 1);
    player.lookDelta(-_g.yaw / rad, -_g.pitch / rad, rad, 1);
  }
  function updateGyro() {
    const want = layout.gyro !== 'off';
    if (want === gyroOn) return;
    gyroOn = want;
    Object.assign(gyroState, { on: want, waitedMs: 0, events: 0 });
    if (want) {
      window.addEventListener('devicemotion', onMotion, { passive: true });
      setTimeout(() => {
        gyroState.waitedMs = GYRO_WAIT_MS;
        showGyroNote();
      }, GYRO_WAIT_MS);
    } else window.removeEventListener('devicemotion', onMotion);
    showGyroNote();
  }

  // ---------------------------------------------------------------- vibración al acertar
  if (typeof hud.showHitmarker === 'function') {
    const show = hud.showHitmarker;
    hud.showHitmarker = (...args) => {
      if (layout.haptics && mode !== 'hidden') haptic(args[0] ? 22 : 12);
      return show(...args);
    };
  }

  // ---------------------------------------------------------------- editor y ajustes
  function setLayout(next, persist = true) {
    layout = next;
    if (persist) saveLayout(storage, layout);
    layoutDirty = true;
    lastNeed = -1;
  }
  editor = createTouchEditor({
    getLayout: () => layout,
    setLayout,
    onClose: () => {
      layoutDirty = true;
      lastNeed = -1;
    }
  });

  /** Velocidad de la cámara: cinco niveles de un toque y el control fino debajo, con su nombre (SENS_SCALE). */
  const sensRow = (key, label) => `
      <div class="tc-sens" data-sens="${key}">
        <div class="tc-sens-head"><span>${label}</span><output></output></div>
        <div class="tc-sens-levels" role="group" aria-label="${label}: niveles">${SENS_LEVELS.map((l) => `<button type="button" data-level="${l.value}">${l.name}</button>`).join('')}</div>
        <div class="set-row tc-sens-slider"><input type="range" min="0" max="100" step="0.5" aria-label="${label}" data-sens-slider></div>
      </div>`;
  /** Ajustes → pestaña Táctil: sensibilidades, apuntar, disparo automático, vibración, giroscopio y el editor. */
  function mountSettings(pane) {
    if (!pane || pane.dataset.mounted) return;
    pane.dataset.mounted = '1';
    const tab = pane.closest('#settings-menu')?.querySelector('[data-tab="tactil"]');
    tab?.removeAttribute('hidden');
    const sub = ' set-sub';
    pane.innerHTML = `
      <button type="button" class="spec-btn spec-btn-primary tc-open-editor">${iconSvg('move')} Editar disposición de los botones</button>
      <h3 class="tc-set-h">Cámara (aparte del ratón)</h3>
      ${sensRow('lookSens', 'Sensibilidad de la cámara')}
      <label class="set-row${sub}"><span>Aceleración de la cámara (deslizar rápido gira más; 0 = no)</span>
        <input type="range" min="0" max="2" step="0.05" data-t="lookAccel"><output></output></label>
      <label class="set-row${sub}"><span>Vertical frente a horizontal</span>
        <input type="range" min="0.5" max="1.5" step="0.05" data-t="ratioY"><output></output></label>
      <label class="set-row set-sub"><span>Invertir eje vertical</span>
        <input type="checkbox" data-t="invertY"></label>
      <label class="set-row${sub}"><span>En vehículos (conducir, torreta, pasajero)</span>
        <input type="range" min="0.2" max="3" step="0.05" data-t="vehSens"><output></output></label>
      ${sensRow('adsSens', 'Al apuntar')}
      <label class="set-row${sub}"><span>Punto rojo, réflex y holo</span>
        <input type="range" min="0.3" max="2" step="0.05" data-t="scopeMul.red"><output></output></label>
      <label class="set-row${sub}"><span>Mira 1.5x – 2.5x</span>
        <input type="range" min="0.3" max="2" step="0.05" data-t="scopeMul.x2"><output></output></label>
      <label class="set-row${sub}"><span>Mira 3x</span>
        <input type="range" min="0.3" max="2" step="0.05" data-t="scopeMul.x3"><output></output></label>
      <label class="set-row${sub}"><span>Mira 4x</span>
        <input type="range" min="0.3" max="2" step="0.05" data-t="scopeMul.x4"><output></output></label>
      <label class="set-row${sub}"><span>Francotirador</span>
        <input type="range" min="0.3" max="2" step="0.05" data-t="scopeMul.sniper"><output></output></label>
      <label class="set-row"><span>Giroscopio (mover el móvil para mirar)</span>
        <input type="checkbox" class="tc-gyro-on"></label>
      <p class="set-note tc-gyro-note" role="status" hidden></p>
      <label class="set-row set-sub tc-gyro-sub"><span>Cuándo</span>
        <select data-t="gyro"><option value="always">Siempre</option><option value="ads">Solo al apuntar</option></select></label>
      <label class="set-row set-sub tc-gyro-sub"><span>Sensibilidad del giroscopio</span>
        <input type="range" min="0.2" max="3" step="0.05" data-t="gyroSens"><output></output></label>
      <label class="set-row set-sub tc-gyro-sub"><span>Girar al inclinarlo a los lados (0 = no)</span>
        <input type="range" min="0" max="3" step="0.05" data-t="gyroTilt"><output></output></label>
      <button type="button" class="spec-btn tc-reset-sens">${iconSvg('rotate-ccw')} Restablecer la sensibilidad</button>
      <h3 class="tc-set-h">Joystick y botones</h3>
      <label class="set-row"><span>Zona muerta del joystick</span>
        <input type="range" min="0.04" max="0.3" step="0.05" data-t="deadzone"><output></output></label>
      <label class="set-row"><span>Candado de carrera (arrastra arriba del joystick y suelta en el candado)</span>
        <input type="checkbox" data-t="sprintLock"></label>
      <label class="set-row"><span>Botón rojo de disparo (la bala)</span>
        <select data-t="fireMode"><option value="fire">Solo dispara (se apunta con su botón)</option><option value="aimFire">Apunta y dispara a la vez</option></select></label>
      <p class="set-note tc-aimfire-note">Mantenlo para apuntar y disparar; al soltarlo deja de apuntar. Con el francotirador, mantenlo para apuntar y suéltalo para disparar.</p>
      <label class="set-row"><span>Botón de apuntar</span>
        <select data-t="adsMode"><option value="toggle">Tocar para apuntar / dejar</option><option value="hold">Mantener pulsado</option></select></label>
      <label class="set-row"><span>Disparo automático (mira sobre un enemigo a tiro)</span>
        <input type="checkbox" data-t="autoFire"></label>
      <label class="set-row"><span>Recoger armas si la casilla está vacía</span>
        <input type="checkbox" data-t="autoPickup"></label>
      <label class="set-row${canVibrate() ? '' : ' hidden'}"><span>Vibrar al acertar y al eliminar</span>
        <input type="checkbox" data-t="haptics"></label>
      <p class="set-note">Joystick: donde apoyes el pulgar izquierdo; empújalo hasta el borde para correr, o más arriba y
        suelta sobre el candado para correr solo (se gira con la cámara; tocar el joystick lo quita). Arrastra en la
        mitad derecha (o sobre el botón de disparo) para mirar. Agacharse: toque; mantenerlo, cuerpo a tierra; corriendo,
        deslizarse. Toca el minimapa para agrandarlo y desliza sobre las armas para cambiar; mantén el dedo en la que
        llevas en la mano (o toca su nombre) para cambiarle la mira, el silenciador o soltarla.</p>`;
    const gyroNote = /** @type {HTMLElement} */ (pane.querySelector('.tc-gyro-note'));
    showGyroNote = () => {
      const text = gyroProblem(gyroState);
      gyroNote.hidden = !text;
      if (text) setIconText(gyroNote, 'triangle-alert', text);
    };
    const getK = (k) => (k.startsWith('scopeMul.') ? layout.scopeMul[k.slice(9)] : layout[k]);
    // Lo mismo a la vista en General, la primera pestaña, en vez de lo del ratón (mobile.css lo esconde)
    const general = document.createElement('div');
    general.innerHTML = `
      ${sensRow('lookSens', 'Sensibilidad de la cámara')}
      ${sensRow('adsSens', 'Al apuntar')}
      <p class="set-note">Más opciones (aceleración, por mira, vehículos, giroscopio) en la pestaña Táctil.</p>`;
    pane.closest('#settings-menu')?.querySelector('[data-pane="general"]')?.prepend(general);
    const gyroBox = /** @type {HTMLInputElement} */ (pane.querySelector('.tc-gyro-on'));
    const gyroWhen = /** @type {HTMLSelectElement} */ (pane.querySelector('[data-t="gyro"]'));
    const sync = () => {
      for (const input of [...general.querySelectorAll('[data-t]'), ...pane.querySelectorAll('[data-t]')]) {
        const v = getK(input.dataset.t);
        if (input.type === 'checkbox') input.checked = Boolean(v);
        else if (input !== gyroWhen || v !== 'off') input.value = String(v); // apagado: se recuerda el «cuándo»
        const out = input.parentElement.querySelector('output');
        if (out) out.textContent = `${Number(v).toFixed(2)}×`;
      }
      for (const row of [...general.querySelectorAll('[data-sens]'), ...pane.querySelectorAll('[data-sens]')]) {
        const key = /** @type {HTMLElement} */ (row).dataset.sens;
        const scale = SENS_SCALE[key];
        const mult = layout[key] / scale.base;
        const slider = /** @type {HTMLInputElement} */ (row.querySelector('[data-sens-slider]'));
        if (slider !== document.activeElement || Math.abs(sensFromSlider(Number(slider.value), scale) - mult) > 0.02) slider.value = String(sliderFromSens(mult, scale));
        const name = sensLevelName(mult);
        row.querySelector('output').innerHTML = `${name} <b>${mult.toFixed(2)}×</b>`;
        for (const b of row.querySelectorAll('[data-level]')) b.classList.toggle('on', b.textContent === name);
      }
      pane.querySelector('.tc-aimfire-note').classList.toggle('hidden', layout.fireMode !== 'aimFire');
      // Las opciones del giroscopio, solo encendido
      gyroBox.checked = layout.gyro !== 'off';
      for (const row of pane.querySelectorAll('.tc-gyro-sub')) row.classList.toggle('hidden', layout.gyro === 'off');
    };
    const onInput = (e) => {
      const input = /** @type {HTMLInputElement} */ (e.target);
      if (input.matches('[data-sens-slider]')) {
        const key = /** @type {HTMLElement} */ (input.closest('[data-sens]')).dataset.sens;
        setLayout({ ...layout, [key]: sensFromSlider(Number(input.value), SENS_SCALE[key]) * SENS_SCALE[key].base });
        sync();
        return;
      }
      const k = input === gyroBox ? 'gyro' : input.dataset?.t;
      if (!k) return;
      const v = input === gyroBox ? (input.checked ? gyroWhen.value || 'always' : 'off') : input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value;
      // iOS pide permiso para el giroscopio (con este mismo toque)
      if (k === 'gyro' && v !== 'off') {
        const ask = /** @type {any} */ (window.DeviceMotionEvent)?.requestPermission?.();
        ask?.then?.((r) => { gyroState.denied = r !== 'granted'; }, () => { gyroState.denied = true; }).then(() => showGyroNote());
      }
      if (k.startsWith('scopeMul.')) setLayout({ ...layout, scopeMul: { ...layout.scopeMul, [k.slice(9)]: v } });
      else setLayout({ ...layout, [k]: v });
      if (k === 'gyro') updateGyro(); // ya, también en la sala: así el aviso sale al activarlo
      sync();
    };
    pane.addEventListener('input', onInput);
    general.addEventListener('input', onInput);
    const onLevel = (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-level]'));
      if (!b) return;
      const key = /** @type {HTMLElement} */ (b.closest('[data-sens]')).dataset.sens;
      setLayout({ ...layout, [key]: Number(b.dataset.level) * SENS_SCALE[key].base });
      sync();
    };
    pane.addEventListener('click', onLevel);
    general.addEventListener('click', onLevel);
    // «Valores de fábrica» de Ajustes también devuelve estas sensibilidades (los botones no se mueven)
    pane.closest('#settings-menu')?.querySelector('[data-act="reset"]')?.addEventListener('click', () => {
      setLayout(resetSensitivity(layout));
      sync();
    });
    pane.querySelector('.tc-reset-sens').addEventListener('click', () => {
      setLayout(resetSensitivity(layout));
      sync();
    });
    pane.querySelector('.tc-open-editor').addEventListener('click', () => openEditor());
    sync();
    tab?.addEventListener('click', sync);
  }

  function openEditor() {
    releaseAll();
    editor.open();
  }

  return {
    root,
    update,
    releaseAll,
    mountSettings,
    openEditor,
    closeEditor: () => editor.close(),
    getLayout: () => layout,
    setLayout,
    getMode: () => mode,
    /** Para las capturas y las pruebas (?debug): fuerza un modo (null = el que toque). */
    forceMode(m) {
      forcedMode = m || null;
    }
  };
}

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
