// client/js/ui/emoteWheel.js
// Menú circular de gestos (tecla N): un sector por gesto de shared/emotes.js. Se elige moviendo el ratón hacia el
// sector y haciendo clic, o con su número. Solo dibuja: la lógica está en player/emotes.js.

import { iconSvg } from './icons.js';
import { EMOTES } from '/shared/emotes.js';
import { isMobileMode } from '../core/mobile.js';

const SIZE_PX = 460;
const HOLE_PX = 78;
const RADIUS_PX = 154; // centro de cada sector
const SLICE = 360 / EMOTES.length; // grados por gesto
const EMOTE_ICON = { salsa: 'music', vallenato: 'drum', caballito: 'party-popper', porro: 'cigarette', raya: 'snowflake' };

/** Crea el menú (oculto) y devuelve cómo mostrarlo con un sector resaltado. */
export function createEmoteWheel(parent = document.body) {
  const style = document.createElement('style');
  style.textContent = `
    #emoteWheel { position: fixed; inset: 0; display: none; align-items: center; justify-content: center;
      pointer-events: none; z-index: 60; font-family: var(--game-font); }
    #emoteWheel.open { display: flex; }
    #emoteWheel.picker { pointer-events: auto; background: rgba(4,5,9,.55); }
    #emoteWheel .ew-ring { position: relative; width: ${SIZE_PX}px; height: ${SIZE_PX}px; }
    #emoteWheel .ew-disc, #emoteWheel .ew-slice { position: absolute; inset: 0; border-radius: 50%;
      -webkit-mask: radial-gradient(circle, transparent 0 ${HOLE_PX}px, #000 ${HOLE_PX + 1}px);
      mask: radial-gradient(circle, transparent 0 ${HOLE_PX}px, #000 ${HOLE_PX + 1}px); }
    /* Disco partido en un sector por gesto, con una ranura entre ellos */
    #emoteWheel .ew-disc { background: repeating-conic-gradient(from -${SLICE / 2}deg,
      transparent 0 .6deg, rgba(8,9,13,.86) .6deg ${SLICE - 0.6}deg, transparent ${SLICE - 0.6}deg ${SLICE}deg); }
    #emoteWheel .ew-slice { opacity: 0; background: conic-gradient(from calc(var(--at, 0deg) - ${SLICE / 2 - 0.6}deg),
      var(--hud-accent) 0 ${SLICE - 1.2}deg, transparent 0); }
    #emoteWheel .ew-slice.on { opacity: 1; }
    #emoteWheel .ew-item { position: absolute; width: 112px; height: 92px; margin: -46px 0 0 -56px; display: flex;
      flex-direction: column; align-items: center; justify-content: center; gap: 4px; text-align: center; color: #fff;
      font-size: 14px; font-weight: 700; font-style: italic; letter-spacing: .04em; line-height: 1.1; text-transform: uppercase; }
    #emoteWheel.picker .ew-item { pointer-events: auto; cursor: pointer; }
    #emoteWheel .ew-item .ew-ico { display: flex; font-size: 30px; }
    #emoteWheel .ew-item .ew-key { min-width: 28px; padding: 1px 10px; background: #fff; color: #0b0b10; font-size: 11px;
      font-style: normal; clip-path: var(--slant); }
    #emoteWheel .ew-item.sel { color: #0b0b10; }
    #emoteWheel .ew-item.sel .ew-key { background: #0b0b10; color: #fff; }
    #emoteWheel .ew-center { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%);
      width: ${HOLE_PX * 2 - 14}px; height: ${HOLE_PX * 2 - 14}px; border-radius: 50%; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 4px; background: rgba(8,9,13,.9); color: var(--hud-dim);
      font-size: 11px; letter-spacing: .14em; text-align: center; text-transform: uppercase; }
    #emoteWheel .ew-center b { max-width: 90%; font-size: 19px; font-style: italic; letter-spacing: .04em; line-height: 1.05; color: var(--hud-accent); }
    #emoteWheel.picker .ew-center.ew-stop { pointer-events: auto; cursor: pointer; }
    #emoteWheel .ew-center.ew-stop b { color: #ff5a5a; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'emoteWheel';
  const ring = document.createElement('div');
  ring.className = 'ew-ring';
  const disc = document.createElement('div');
  disc.className = 'ew-disc';
  const slice = document.createElement('div');
  slice.className = 'ew-slice';
  ring.append(disc, slice);
  const highlight = (pick) => {
    slice.classList.toggle('on', pick >= 0);
    if (pick >= 0) slice.style.setProperty('--at', `${pick * SLICE}deg`);
    items.forEach((el, i) => el.classList.toggle('sel', i === pick));
    const def = EMOTES[pick];
    center.innerHTML = '';
    center.classList.toggle('ew-stop', !def && Boolean(onStop));
    const title = document.createElement('b');
    title.textContent = def ? def.label : onStop ? 'Parar' : 'Gestos';
    const hint = document.createElement('span');
    if (isMobileMode()) hint.textContent = def ? 'Toca para hacerlo' : onStop ? 'Toca aquí para dejar de bailar' : 'Toca un gesto';
    else hint.textContent = def ? 'Clic para hacerlo' : onStop ? 'Clic aquí para dejar de bailar' : onPick ? `Clic o 1–${EMOTES.length}` : `Ratón o 1–${EMOTES.length}`;
    center.append(title, hint);
  };
  const center = document.createElement('div');
  center.className = 'ew-center';
  const items = EMOTES.map((e, i) => {
    const el = document.createElement('div');
    el.className = 'ew-item';
    const ang = (i / EMOTES.length) * Math.PI * 2; // 0 arriba, en el sentido de las agujas del reloj
    el.style.left = `calc(50% + ${Math.sin(ang) * RADIUS_PX}px)`;
    el.style.top = `calc(50% + ${-Math.cos(ang) * RADIUS_PX}px)`;
    const ico = document.createElement('span');
    ico.className = 'ew-ico';
    ico.innerHTML = iconSvg(EMOTE_ICON[e.id] || 'music');
    const label = document.createElement('span');
    label.textContent = e.label;
    const key = document.createElement('span');
    key.className = 'ew-key';
    key.textContent = String(i + 1);
    el.append(ico, label, key);
    ring.appendChild(el);
    return el;
  });
  ring.appendChild(center);
  root.appendChild(ring);
  parent.appendChild(root);

  // Modo con clic (sala de espera, ratón libre): elegir un sector, o clic fuera / Escape para cerrar. Con un gesto en
  // curso, el centro lo para (en la sala no hay cómo cortarlo moviéndose)
  let onPick = null;
  let onStop = null;
  let keyTimer = null;
  const closePicker = () => {
    onPick = null;
    onStop = null;
    root.classList.remove('open', 'picker');
    // Cerrado antes de que se pusiera el oyente (mismo instante): que no se ponga después y se quede tragando teclas
    clearTimeout(keyTimer);
    keyTimer = null;
    window.removeEventListener('keydown', onPickerKey, true);
  };
  center.addEventListener('click', (e) => {
    if (!onStop) return;
    e.stopPropagation();
    const stop = onStop;
    closePicker();
    stop();
  });
  function onPickerKey(e) {
    const m = /^Digit([1-9])$/.exec(e.code);
    if (m && EMOTES[Number(m[1]) - 1]) {
      const pick = onPick;
      closePicker();
      pick?.(EMOTES[Number(m[1]) - 1].id);
    } else if (e.code === 'Escape' || e.code === 'KeyN') {
      closePicker();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  items.forEach((el, i) => el.addEventListener('mouseenter', () => { if (onPick) highlight(i); }));
  items.forEach((el, i) => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const pick = onPick;
    closePicker();
    pick?.(EMOTES[i].id);
  }));
  root.addEventListener('click', () => { if (onPick) closePicker(); });

  return {
    /**
     * Abre el menú para elegir con el ratón; `pick(id)` recibe el gesto elegido. `stop` (opcional, con un gesto en
     * curso): el centro del menú pasa a «Parar» y lo llama.
     */
    openPicker(pick, stop = null) {
      if (onPick) {
        closePicker();
        return;
      }
      onPick = pick;
      onStop = stop;
      this.update(true, -1);
      root.classList.add('picker');
      // Después de la tecla que lo abrió; si ya se cerró (o se abrió otro) en ese instante, no queda escuchando y
      // tragándose los números del cambio de arma
      keyTimer = setTimeout(() => {
        keyTimer = null;
        if (onPick === pick) window.addEventListener('keydown', onPickerKey, true);
      }, 0);
    },
    /**
     * @param {boolean} open
     * @param {number} pick sector resaltado (-1 ninguno)
     */
    update(open, pick) {
      root.classList.toggle('open', open);
      highlight(pick);
    }
  };
}
