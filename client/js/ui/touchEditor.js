// client/js/ui/touchEditor.js
// Editor de la disposición de los controles táctiles (Ajustes → Táctil → «Editar disposición»): arrastrar cualquier
// botón para moverlo, tocarlo para cambiar su tamaño y opacidad u ocultarlo (los opcionales), tamaño y opacidad de
// todos, presets, valores de fábrica, y Guardar (localStorage, core/touchLogic.js) o Cancelar.
// Se edita por grupos de modos (a pie, vehículos, dron y espectador): cada grupo muestra sus botones.

import { iconSvg, setIconText } from './icons.js';
import {
  TOUCH_BUTTONS,
  BUTTON_BY_ID,
  EDITOR_GROUPS,
  PRESETS,
  resolveButton,
  placeButton,
  anchorFromPoint,
  presetLayout,
  sanitizeLayout,
  JOYSTICK,
  uiScaleFor,
  modeHasJoystick
} from '../core/touchLogic.js';

/**
 * @param {{ getLayout: () => any, setLayout: (l: any) => void, onClose?: () => void }} deps
 */
export function createTouchEditor({ getLayout, setLayout, onClose }) {
  let el = null;
  let draft = null;
  let group = EDITOR_GROUPS[0];
  let selected = null;
  let drag = null;
  const nodes = new Map();

  function build() {
    el = document.createElement('div');
    el.id = 'tc-editor';
    el.className = 'tc-editor hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Editor de controles táctiles');
    el.innerHTML = `
      <div class="tce-area"><div class="tce-joy" aria-hidden="true"></div></div>
      <div class="tce-panel">
        <div class="tce-row tce-head">
          <strong>Controles táctiles</strong>
          <button type="button" class="tce-collapse" data-act="collapse" aria-label="Plegar el panel">${iconSvg('chevron-up')}</button>
        </div>
        <div class="tce-body">
          <label class="tce-row"><span>Controles de</span><select data-group>${EDITOR_GROUPS.map((g) => `<option value="${g.id}">${g.label}</option>`).join('')}</select></label>
          <label class="tce-row"><span>Preset</span><select data-preset>${Object.entries(PRESETS)
            .map(([id, p]) => `<option value="${id}">${p.label}</option>`)
            .join('')}</select></label>
          <label class="tce-row"><span>Tamaño (todos)</span><input type="range" min="0.6" max="1.6" step="0.05" data-g="scale"></label>
          <label class="tce-row"><span>Opacidad (todos)</span><input type="range" min="0.15" max="1" step="0.05" data-g="opacity"></label>
          <div class="tce-sel hidden">
            <div class="tce-row"><b class="tce-sel-name"></b></div>
            <label class="tce-row"><span>Tamaño</span><input type="range" min="0.5" max="2" step="0.05" data-b="s"></label>
            <label class="tce-row"><span>Opacidad</span><input type="range" min="0.15" max="1" step="0.05" data-b="o"></label>
            <label class="tce-row tce-hide-row"><span>Ocultar este botón</span><input type="checkbox" data-b="hidden"></label>
          </div>
          <p class="tce-hint">Arrastra un botón para moverlo; tócalo para cambiar su tamaño.</p>
          <div class="tce-row tce-actions">
            <button type="button" class="spec-btn" data-act="reset">${iconSvg('rotate-ccw')} Fábrica</button>
            <button type="button" class="spec-btn" data-act="cancel">Cancelar</button>
            <button type="button" class="spec-btn spec-btn-primary" data-act="save">Guardar</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(el);
    const area = el.querySelector('.tce-area');
    for (const def of TOUCH_BUTTONS) {
      const n = document.createElement('div');
      n.className = `tc-btn tce-btn${def.pill ? ' tc-pill' : ''}${['fire', 'fireL', 'vFire'].includes(def.id) ? ' tc-fire' : ''}`;
      n.dataset.btn = def.id;
      n.innerHTML = `${iconSvg(def.icon, 'tc-ico')}<span class="tc-lbl">${def.label}</span>`;
      area.appendChild(n);
      nodes.set(def.id, n);
    }
    area.addEventListener('pointerdown', onDown);
    area.addEventListener('pointermove', onMove);
    area.addEventListener('pointerup', onUp);
    area.addEventListener('pointercancel', onUp);
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onInput);
    window.addEventListener('resize', () => { if (isOpen()) render(); });
  }

  function areaSize() {
    const r = el.querySelector('.tce-area').getBoundingClientRect();
    return { w: r.width, h: r.height, left: r.left, top: r.top };
  }

  const _b = { h: 'r', v: 'b', x: 0, y: 0, d: 0, s: 1, o: 1, hidden: false };
  const _p = { cx: 0, cy: 0, d: 0 };
  function render() {
    const { w, h } = areaSize();
    const ids = new Set();
    for (const def of TOUCH_BUTTONS) if (def.modes.some((m) => group.modes.includes(m))) ids.add(def.id);
    for (const def of TOUCH_BUTTONS) {
      const n = nodes.get(def.id);
      const show = ids.has(def.id);
      n.classList.toggle('hidden', !show);
      if (!show) continue;
      resolveButton(def.id, draft, _b);
      placeButton(_b, w, h, draft.scale, _p);
      const bw = def.pill ? _p.d * 2.5 : _p.d;
      const bh = def.pill ? _p.d * 0.82 : _p.d;
      n.style.width = `${Math.round(bw)}px`;
      n.style.height = `${Math.round(bh)}px`;
      n.style.fontSize = `${Math.round(_p.d * 0.36)}px`;
      n.style.opacity = String(Math.min(1, _b.o * draft.opacity) * (_b.hidden ? 0.5 : 1));
      n.style.transform = `translate3d(${Math.round(_p.cx - bw / 2)}px, ${Math.round(_p.cy - bh / 2)}px, 0)`;
      n.classList.toggle('tce-hidden', _b.hidden);
      n.classList.toggle('tce-selected', selected === def.id);
    }
    // Joystick: dónde descansa (aparece donde se apoye el pulgar)
    const joy = el.querySelector('.tce-joy');
    const u = uiScaleFor(w, h);
    const r = JOYSTICK.radius * u * draft.scale;
    joy.classList.toggle('hidden', !group.modes.some(modeHasJoystick));
    joy.style.width = joy.style.height = `${Math.round(r * 2)}px`;
    joy.style.transform = `translate3d(${Math.round(120 * u - r)}px, ${Math.round(h - 112 * u - r)}px, 0)`;
    // Panel
    el.querySelector('[data-group]').value = group.id;
    el.querySelector('[data-preset]').value = draft.preset;
    el.querySelector('[data-g="scale"]').value = String(draft.scale);
    el.querySelector('[data-g="opacity"]').value = String(draft.opacity);
    const sel = el.querySelector('.tce-sel');
    sel.classList.toggle('hidden', !selected);
    if (selected) {
      resolveButton(selected, draft, _b);
      setIconText(el.querySelector('.tce-sel-name'), BUTTON_BY_ID[selected].icon, BUTTON_BY_ID[selected].label);
      el.querySelector('[data-b="s"]').value = String(_b.s);
      el.querySelector('[data-b="o"]').value = String(_b.o);
      el.querySelector('[data-b="hidden"]').checked = _b.hidden;
      el.querySelector('.tce-hide-row').classList.toggle('hidden', !BUTTON_BY_ID[selected].optional);
    }
  }

  function override(id) {
    draft.buttons[id] ??= {};
    return draft.buttons[id];
  }

  function onDown(e) {
    const n = e.target.closest?.('[data-btn]');
    if (!n) {
      selected = null;
      render();
      return;
    }
    const { left, top } = areaSize();
    const r = n.getBoundingClientRect();
    drag = { id: n.dataset.btn, pointerId: e.pointerId, dx: e.clientX - (r.left + r.width / 2), dy: e.clientY - (r.top + r.height / 2), left, top, moved: false, x0: e.clientX, y0: e.clientY };
    selected = drag.id;
    try {
      n.setPointerCapture(e.pointerId);
    } catch {
      /* ya suelto */
    }
    render();
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
    drag.moved = true;
    const { w, h } = areaSize();
    const cx = Math.max(0, Math.min(w, e.clientX - drag.dx - drag.left));
    const cy = Math.max(0, Math.min(h, e.clientY - drag.dy - drag.top));
    Object.assign(override(drag.id), anchorFromPoint(cx, cy, w, h));
    draft.preset = draft.preset || 'clasico';
    render();
  }
  function onUp(e) {
    if (drag && e.pointerId === drag.pointerId) drag = null;
  }

  function onInput(e) {
    const t = /** @type {HTMLInputElement} */ (e.target);
    if (t.dataset.group !== undefined) {
      group = EDITOR_GROUPS.find((g) => g.id === t.value) || EDITOR_GROUPS[0];
      selected = null;
    } else if (t.dataset.preset !== undefined && e.type === 'change') {
      draft = presetLayout(t.value, draft);
      selected = null;
    } else if (t.dataset.g) {
      draft[t.dataset.g] = Number(t.value);
    } else if (t.dataset.b && selected) {
      override(selected)[t.dataset.b] = t.type === 'checkbox' ? t.checked : Number(t.value);
    } else return;
    render();
  }

  function onClick(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'collapse') el.classList.toggle('tce-collapsed');
    else if (act === 'reset') {
      draft = presetLayout(draft.preset, draft);
      selected = null;
      render();
    } else if (act === 'cancel') close();
    else if (act === 'save') {
      setLayout(sanitizeLayout(draft));
      close();
    }
  }

  function open() {
    if (!el) build();
    draft = sanitizeLayout(JSON.parse(JSON.stringify(getLayout())));
    selected = null;
    el.classList.remove('hidden', 'tce-collapsed');
    document.documentElement.classList.add('tc-editing');
    render();
  }
  function close() {
    if (!el) return;
    el.classList.add('hidden');
    document.documentElement.classList.remove('tc-editing');
    drag = null;
    onClose?.();
  }
  const isOpen = () => Boolean(el && !el.classList.contains('hidden'));

  return { open, close, isOpen };
}
