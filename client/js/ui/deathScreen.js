// client/js/ui/deathScreen.js
// Pantalla «ELIMINADO»: tu puesto y cómo te fue en la partida, unos segundos antes de la repetición (killcam.js), con
// un corte a negro entre las dos. Espacio, Enter, Escape o clic pasan de una vez.

import { matchStats } from './deathSummary.js';
import { GAME_FONT } from './gameFont.js';
import { isMobileMode } from '../core/mobile.js';

/** Cuánto se queda la pantalla antes de seguir sola (ms). */
export const DEATH_SCREEN_MS = 4500;
/** Corte a negro antes de seguir (ms). */
export const DEATH_CUT_MS = 300;
/** Al morir sueles estar disparando o saltando: eso no la salta (ms). */
const SKIP_AFTER_MS = 700;

const CSS = `
#death-screen { position: fixed; inset: 0; z-index: 47; pointer-events: none; display: flex; flex-direction: column;
  align-items: center; justify-content: center; text-align: center; color: #fff; font-family: ${GAME_FONT};
  text-transform: uppercase; opacity: 0; visibility: hidden; transition: opacity .3s, visibility .3s;
  background: radial-gradient(ellipse at center, rgba(40, 6, 8, .78) 0%, rgba(6, 4, 6, .95) 75%); }
#death-screen.on { opacity: 1; visibility: visible; }
body.death-screen-on #hud-screen, body.death-screen-on #damage-indicator, body.death-screen-on #damage-flash,
body.death-screen-on #storm-vignette { visibility: hidden; }
#death-screen .dx-title { font-size: clamp(52px, 10vw, 120px); font-weight: 700; font-style: italic; line-height: 1;
  letter-spacing: .04em; color: #ff3b3b; text-shadow: 0 4px 0 #4a0808, 0 0 40px rgba(255, 40, 40, .45); }
#death-screen.on .dx-title { animation: dxSlam .35s cubic-bezier(.2, 1.4, .4, 1) both; }
@keyframes dxSlam { from { transform: scale(1.6); opacity: 0 } to { transform: scale(1); opacity: 1 } }
#death-screen .dx-by { margin-top: 10px; font-size: 19px; letter-spacing: .12em; color: #cbd5e1; padding: 0 16px; }
#death-screen .dx-by b { color: #fff; font-size: 24px; margin: 0 6px; }
#death-screen .dx-place { margin-top: 30px; display: flex; align-items: baseline; gap: 12px; }
#death-screen .dx-place strong { font-size: clamp(48px, 7vw, 84px); font-style: italic; line-height: 1; color: #facc15; }
#death-screen .dx-place span { font-size: 18px; letter-spacing: .2em; color: #94a3b8; }
#death-screen .dx-stats { margin-top: 26px; display: flex; flex-wrap: wrap; justify-content: center; padding: 14px 40px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .09) 18%, rgba(255, 255, 255, .09) 82%, transparent); }
#death-screen .dx-stat { min-width: 140px; padding: 0 14px; }
#death-screen .dx-stat + .dx-stat { box-shadow: -1px 0 0 rgba(255, 255, 255, .16); }
#death-screen .dx-value { font-size: 36px; font-weight: 700; font-style: italic; line-height: 1.1; }
#death-screen .dx-label { font-size: 13px; letter-spacing: .22em; color: #94a3b8; }
#death-screen .dx-next { position: absolute; left: 50%; bottom: 34px; transform: translateX(-50%); width: 260px;
  font-size: 13px; letter-spacing: .24em; color: #cbd5e1; white-space: nowrap; }
#death-screen .dx-bar { height: 3px; margin-top: 10px; background: rgba(255, 255, 255, .15); }
#death-screen .dx-bar i { display: block; height: 100%; width: 100%; background: #ff3b3b; transform-origin: left; }
#death-screen.on .dx-bar i { animation: dxCount linear both; }
@keyframes dxCount { from { transform: scaleX(1) } to { transform: scaleX(0) } }
#death-screen.cut { background: #000; transition: background ${DEATH_CUT_MS - 80}ms; }
#death-screen.cut > * { visibility: hidden; }
`;

/** Pantalla en el DOM (los nombres van como texto, nunca como HTML). */
export function createDeathScreen({ parent = document.body } = {}) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'death-screen';
  parent.appendChild(root);
  let st = null; // { timer, endsAt, shownAt, onDone, onKey, cutting }

  const el = (className, text, tag = 'div') => {
    const e = document.createElement(tag);
    e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function close() {
    if (!st) return;
    clearTimeout(st.timer);
    window.removeEventListener('keydown', st.onKey, true);
    window.removeEventListener('mousedown', st.onKey, true);
    st = null;
    root.classList.remove('on', 'cut');
    document.body.classList.remove('death-screen-on');
  }

  /** Corte a negro y sigue con lo que venga (la repetición). */
  function cut() {
    if (!st || st.cutting) return;
    st.cutting = true;
    clearTimeout(st.timer);
    root.classList.add('cut');
    st.timer = setTimeout(() => {
      const { onDone } = st;
      close();
      onDone?.();
    }, DEATH_CUT_MS);
  }

  function schedule(ms) {
    clearTimeout(st.timer);
    st.endsAt = performance.now() + ms;
    st.timer = setTimeout(cut, ms);
  }

  return {
    get active() {
      return st !== null;
    },
    /**
     * @param {{ summary: ReturnType<ReturnType<import('./deathSummary.js').createDamageLog>['summarize']>,
     *   match: import('./deathSummary.js').MatchResult, weaponLabel?: string, hasReplay?: boolean, onDone?: () => void }} o
     */
    show({ summary, match, weaponLabel = '', hasReplay = false, onDone = null }) {
      close();
      const by = el('dx-by');
      by.append(
        document.createTextNode(summary.byPlayer ? 'por' : 'causa:'),
        el('', summary.killerName, 'b'),
        document.createTextNode([weaponLabel, summary.distance !== null ? `${summary.distance} m` : ''].filter(Boolean).join(' · '))
      );
      const nodes = [el('dx-title', 'Eliminado'), by];
      if (match.placement) {
        const place = el('dx-place');
        place.append(el('', `#${match.placement}`, 'strong'), el('', match.total ? `de ${match.total} jugadores` : 'tu puesto', 'span'));
        nodes.push(place);
      }
      const stats = el('dx-stats');
      for (const [label, value] of matchStats(match)) {
        const box = el('dx-stat');
        box.append(el('dx-value', value), el('dx-label', label));
        stats.appendChild(box);
      }
      // En el móvil lo salta el botón Saltar: sin la tecla
      const key = isMobileMode() ? '' : 'Espacio · ';
      const next = el('dx-next', key + (hasReplay ? 'ver repetición' : 'continuar'));
      const bar = el('dx-bar');
      const fill = el('', undefined, 'i');
      fill.style.animationDuration = `${DEATH_SCREEN_MS}ms`;
      bar.appendChild(fill);
      next.appendChild(bar);
      root.replaceChildren(...nodes, stats, next);

      st = { timer: null, endsAt: 0, shownAt: performance.now(), onDone, onKey: null, cutting: false };
      // Se consume la tecla o el clic para que no cambie de jugador ni abra menús por detrás
      st.onKey = (e) => {
        if (e.type === 'keydown' && e.code !== 'Space' && e.code !== 'Escape' && e.code !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && performance.now() - st.shownAt > SKIP_AFTER_MS) cut();
      };
      window.addEventListener('keydown', st.onKey, true);
      window.addEventListener('mousedown', st.onKey, true);
      root.classList.add('on');
      document.body.classList.add('death-screen-on');
      schedule(DEATH_SCREEN_MS);
    },
    /** Algo va a cortar pronto (la siguiente ronda): que no se quede más de `ms`. */
    shorten(ms) {
      if (st && !st.cutting && st.endsAt - performance.now() > ms) schedule(ms);
    },
    /** La quita sin seguir (partida nueva, final o vuelta a la sala). */
    hide: close
  };
}
