// client/js/ui/emoteWheel.js
// Menú circular de gestos (tecla N): un sector por gesto de shared/emotes.js. Se elige moviendo el ratón hacia el
// sector y haciendo clic, o con su número. Solo dibuja: la lógica está en player/emotes.js.

import { EMOTES } from '/shared/emotes.js';

const RADIUS_PX = 150;

/** Crea el menú (oculto) y devuelve cómo mostrarlo con un sector resaltado. */
export function createEmoteWheel(parent = document.body) {
  const style = document.createElement('style');
  style.textContent = `
    #emoteWheel { position: fixed; inset: 0; display: none; align-items: center; justify-content: center;
      pointer-events: none; z-index: 60; }
    #emoteWheel.open { display: flex; }
    #emoteWheel.picker { pointer-events: auto; background: rgba(0,0,0,.25); }
    #emoteWheel.picker .ew-item { pointer-events: auto; cursor: pointer; }
    #emoteWheel.picker .ew-item:hover { background: rgba(252,209,22,.9); color: #1d1a10; text-shadow: none; transform: scale(1.12); }
    #emoteWheel .ew-ring { position: relative; width: ${RADIUS_PX * 2 + 140}px; height: ${RADIUS_PX * 2 + 140}px;
      border-radius: 50%; background: radial-gradient(circle, rgba(10,14,10,.25) 0 30%, rgba(10,14,10,.62) 31% 100%);
      box-shadow: 0 0 0 2px rgba(255,255,255,.12) inset; }
    #emoteWheel .ew-item { position: absolute; width: 118px; margin: -48px 0 0 -59px; text-align: center;
      color: #f4f1e6; font: 600 13px/1.2 system-ui, sans-serif; text-shadow: 0 1px 2px #000;
      padding: 8px 4px; border-radius: 14px; transition: transform .08s, background .08s; }
    #emoteWheel .ew-item .ew-ico { display: block; font-size: 34px; line-height: 1.15; }
    #emoteWheel .ew-item .ew-key { display: inline-block; margin-top: 3px; padding: 0 6px; border-radius: 6px;
      background: rgba(255,255,255,.16); font-size: 11px; }
    #emoteWheel .ew-item.sel { background: rgba(252,209,22,.9); color: #1d1a10; text-shadow: none; transform: scale(1.12); }
    #emoteWheel .ew-center { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%);
      color: #f4f1e6; font: 600 13px/1.3 system-ui, sans-serif; text-align: center; text-shadow: 0 1px 2px #000; }
    #emoteWheel .ew-center b { display: block; font-size: 16px; color: #fcd116; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'emoteWheel';
  const ring = document.createElement('div');
  ring.className = 'ew-ring';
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
    ico.textContent = e.icon;
    const label = document.createElement('span');
    label.textContent = e.label;
    const key = document.createElement('span');
    key.className = 'ew-key';
    key.textContent = String(i + 1);
    el.append(ico, label, document.createElement('br'), key);
    ring.appendChild(el);
    return el;
  });
  ring.appendChild(center);
  root.appendChild(ring);
  parent.appendChild(root);

  // Modo con clic (sala de espera, ratón libre): elegir un sector, o clic fuera / Escape para cerrar
  let onPick = null;
  let keyTimer = null;
  const closePicker = () => {
    onPick = null;
    root.classList.remove('open', 'picker');
    // Cerrado antes de que se pusiera el oyente (mismo instante): que no se ponga después y se quede tragando teclas
    clearTimeout(keyTimer);
    keyTimer = null;
    window.removeEventListener('keydown', onPickerKey, true);
  };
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
  items.forEach((el, i) => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const pick = onPick;
    closePicker();
    pick?.(EMOTES[i].id);
  }));
  root.addEventListener('click', () => { if (onPick) closePicker(); });

  return {
    /** Abre el menú para elegir con el ratón; `pick(id)` recibe el gesto elegido. */
    openPicker(pick) {
      if (onPick) {
        closePicker();
        return;
      }
      onPick = pick;
      this.update(true, -1);
      root.classList.add('picker');
      keyTimer = setTimeout(() => {
        keyTimer = null;
        if (onPick) window.addEventListener('keydown', onPickerKey, true);
      }, 0);
    },
    /**
     * @param {boolean} open
     * @param {number} pick sector resaltado (-1 ninguno)
     */
    update(open, pick) {
      root.classList.toggle('open', open);
      items.forEach((el, i) => el.classList.toggle('sel', i === pick));
      const def = EMOTES[pick];
      center.innerHTML = '';
      const title = document.createElement('b');
      title.textContent = def ? def.label : 'Gestos';
      const hint = document.createElement('span');
      hint.textContent = def ? 'Clic para hacerlo' : onPick ? 'Elige uno (clic o 1–5)' : 'Mueve el ratón o pulsa 1–5';
      center.append(title, hint);
    }
  };
}
