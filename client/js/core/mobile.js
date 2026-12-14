// client/js/core/mobile.js
// Versión móvil (teléfonos y tabletas): se activa sola en ellos (autoQuality.js, detectMobile), o a mano con ?movil=1
// (?movil=0 la quita). En el escritorio no cambia nada: ni clases, ni estilos, ni escuchas.
// - html.is-mobile: los estilos móviles (client/mobile.css) solo se aplican con esa clase.
// - Viewport sin zoom (ni doble toque ni pellizco), sin arrastrar para recargar, sin selección de texto ni menú de
//   pulsación larga fuera de los campos de texto.
// - Siempre en apaisado y a pantalla completa: al primer toque (el navegador exige un gesto) se pide la pantalla
//   completa y se bloquea la orientación; si no se puede (iOS Safari), en vertical un aviso tapa todo hasta girar.
// - El iPhone no deja poner una página a pantalla completa, en ningún navegador: allí hay que añadirla a la pantalla de
//   inicio y abrirla desde su icono (needsHomeScreen); la sala lo explica una vez y Ajustes siempre.

import { detectMobile } from './autoQuality.js';
import { iconSvg } from '../ui/icons.js';

/** ¿Controles táctiles y HUD móvil? Solo en teléfonos y tabletas (autoQuality.js, isMobileDevice). */
export const isMobileMode = () => detectMobile();

/** Deslizar de lado más que esto (px), y hasta cuándo después (ms) un «atrás» del navegador se toma por ese gesto. */
const SIDE_SWIPE_PX = 40;
const SIDE_SWIPE_MS = 800;

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

/** Bloquea la orientación en apaisado (solo funciona a pantalla completa en Chrome; iOS no lo permite). */
function lockLandscape() {
  try {
    const p = screen.orientation?.lock?.('landscape');
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* sin bloqueo de orientación */
  }
}

/** Pantalla completa (con el gesto del toque) y apaisado. Sin efecto si ya lo está o no se puede. */
export function enterMobileFullscreen() {
  if (!isMobileMode()) return;
  const el = document.documentElement;
  if (fullscreenElement()) {
    lockLandscape();
    return;
  }
  try {
    const req = el.requestFullscreen
      ? el.requestFullscreen({ navigationUI: 'hide' })
      : el.webkitRequestFullscreen
      ? el.webkitRequestFullscreen()
      : null;
    if (req && typeof req.then === 'function') req.then(lockLandscape, () => {});
    else lockLandscape();
  } catch {
    /* el navegador no deja (iframe, iOS en el iPhone) */
  }
}

export const isFullscreen = () => Boolean(fullscreenElement());

/** Cómo jugar a pantalla completa en el iPhone (la sala y Ajustes). */
export const HOME_SCREEN_STEPS = 'Toca Compartir en el navegador, elige «Añadir a pantalla de inicio» y abre el juego desde ese icono.';
const HOME_HINT_KEY = 'cocora.avisoInicio';

/**
 * ¿La única pantalla completa posible es abrirlo desde la pantalla de inicio? Pura: la usan las pruebas.
 * @param {{ ua: string, canFullscreen: boolean, standalone: boolean }} q
 */
export function needsHomeScreenFor({ ua, canFullscreen, standalone }) {
  return /iPhone|iPod/.test(ua || '') && !canFullscreen && !standalone;
}
export function needsHomeScreen() {
  if (!isMobileMode()) return false;
  const el = /** @type {any} */ (document.documentElement);
  return needsHomeScreenFor({
    ua: navigator.userAgent,
    canFullscreen: Boolean(el.requestFullscreen || el.webkitRequestFullscreen),
    standalone: /** @type {any} */ (navigator).standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches
  });
}

/** Aviso en la sala, hasta que se cierra una vez. */
function showHomeScreenHint() {
  const lobby = document.getElementById('lobby-screen');
  if (!lobby || !needsHomeScreen()) return;
  try {
    if (localStorage.getItem(HOME_HINT_KEY)) return;
  } catch {
    /* modo privado: sale cada vez */
  }
  const box = document.createElement('div');
  box.className = 'home-hint';
  box.setAttribute('role', 'status');
  box.innerHTML = `<div><strong>Pantalla completa en iPhone</strong><span>${HOME_SCREEN_STEPS}</span></div><button type="button" aria-label="Cerrar">${iconSvg('x')}</button>`;
  box.querySelector('button').addEventListener('click', () => {
    box.remove();
    try {
      localStorage.setItem(HOME_HINT_KEY, '1');
    } catch {
      /* sin almacenamiento */
    }
  });
  lobby.appendChild(box);
}

/** Prepara la página para el móvil. Devuelve false (y no toca nada) en el escritorio. */
export function installMobileShell() {
  if (!isMobileMode()) return false;
  const root = document.documentElement;
  root.classList.add('is-mobile');
  // Viewport: sin zoom y ocupando también la zona del notch (los bordes se respetan con env(safe-area-inset-*))
  let meta = document.querySelector('meta[name="viewport"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'viewport');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
  // Hoja de estilos móvil (después de style.css: manda sobre ella)
  if (!document.getElementById('mobile-css')) {
    const link = document.createElement('link');
    link.id = 'mobile-css';
    link.rel = 'stylesheet';
    link.href = './mobile.css';
    document.head.appendChild(link);
  }
  // Aviso de girar el teléfono (lo muestra el CSS en vertical)
  if (!document.getElementById('rotate-hint')) {
    const hint = document.createElement('div');
    hint.id = 'rotate-hint';
    hint.setAttribute('role', 'alert');
    hint.innerHTML = '<div class="rh-phone" aria-hidden="true"></div><strong>Gira el teléfono</strong><span>Cocora Strike se juega en horizontal y a pantalla completa</span>';
    document.body.appendChild(hint);
  }
  showHomeScreenHint();

  const editable = (t) => {
    const el = /** @type {HTMLElement | null} */ (t instanceof Element ? t : null);
    return Boolean(el && (el.closest('input, textarea, select, [contenteditable="true"]')));
  };
  // Sin menú de pulsación larga ni selección de texto (salvo en los campos de texto, p. ej. el chat)
  document.addEventListener('contextmenu', (e) => { if (!editable(e.target)) e.preventDefault(); });
  document.addEventListener('selectstart', (e) => { if (!editable(e.target)) e.preventDefault(); });
  // iOS: pellizcar hace zoom aunque el viewport diga que no
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => { if (!editable(e.target)) e.preventDefault(); }, { passive: false });
  // «Atrás» (el botón o el gesto de Android, o deslizar el dedo a la derecha en Chrome) sacaba de la partida: con una
  // entrada de más en el historial, primero llega aquí y main.js cierra lo abierto o abre el menú ('cocora:back'). Se
  // pone con un toque: el navegador se salta las entradas añadidas sin que el usuario haya hecho nada.
  let backGuard = false;
  const armBackGuard = () => {
    if (backGuard) return;
    backGuard = true;
    history.pushState({ cocora: 'atras' }, '');
  };
  // Un dedo que acaba de deslizar de lado dentro de la página no quería ir atrás (era un control o una lista): se
  // ignora. El gesto del sistema no pasa por aquí: Android se queda esos toques (o los cancela)
  const startX = new Map();
  let swipeAt = -Infinity;
  document.addEventListener('touchstart', (e) => { for (const t of e.changedTouches) startX.set(t.identifier, t.clientX); }, { passive: true, capture: true });
  const forget = (e) => {
    for (const t of e.changedTouches) {
      if (e.type === 'touchend' && Math.abs(t.clientX - (startX.get(t.identifier) ?? t.clientX)) > SIDE_SWIPE_PX) swipeAt = performance.now();
      startX.delete(t.identifier);
    }
  };
  document.addEventListener('touchend', forget, { passive: true, capture: true });
  document.addEventListener('touchcancel', forget, { passive: true, capture: true });
  window.addEventListener('popstate', () => {
    backGuard = false;
    if (performance.now() - swipeAt < SIDE_SWIPE_MS) {
      armBackGuard();
      return;
    }
    // preventDefault = atendido: la siguiente vez también llega. Si no (en la sala, sin nada abierto), la siguiente sale
    if (!document.dispatchEvent(new Event('cocora:back', { cancelable: true }))) armBackGuard();
  });
  // Pantalla completa y apaisado al primer toque (y a cada toque mientras no lo esté: al volver de otra app, al salir
  // de la pantalla completa con el gesto del sistema…). En un campo de texto no: el teclado en pantalla manda.
  const onGesture = (e) => {
    armBackGuard();
    if (editable(e.target)) return;
    if (!fullscreenElement()) enterMobileFullscreen();
  };
  document.addEventListener('pointerup', onGesture, { passive: true });
  document.addEventListener('fullscreenchange', () => { if (fullscreenElement()) lockLandscape(); });
  document.addEventListener('webkitfullscreenchange', () => { if (fullscreenElement()) lockLandscape(); });
  return true;
}

/** Vibración corta (si el aparato la tiene: iOS Safari no). */
export function haptic(ms = 12) {
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(ms);
  } catch {
    /* sin vibración */
  }
}
export const canVibrate = () => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
