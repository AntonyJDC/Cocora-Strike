// client/js/ui/cratePanel.js
// Panel de saqueo de una caja militar (shared/crate.js): lista lo que lleva dentro; clic (o tecla 1–9) toma una
// cosa, «Tomar todo» (T) toma lo que quepa. Suelta el ratón mientras está abierto y se cierra con E/Esc, al
// vaciarse la caja o al alejarse de ella.
import { iconSvg } from './icons.js';
import { crateEntryLabel, crateEntryColor } from '/shared/crate.js';

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const KIND_ICON = { weapon: 'crosshair', ammo: 'package', medkit: 'briefcase-medical', bandage: 'bandage', throwable: 'bomb' };

const CSS = `
#crate-panel { position: fixed; inset: 0; display: flex; align-items: center; justify-content: flex-end; padding-right: 6vw;
  pointer-events: none; z-index: 66; font-family: inherit; }
#crate-panel.hidden { display: none; }
#crate-panel .cp-box { pointer-events: auto; width: min(380px, 90vw); max-height: 70vh; display: flex; flex-direction: column;
  background: rgba(16, 22, 14, 0.94); border: 1px solid rgba(163, 230, 53, 0.45); border-radius: 12px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); color: #e5e7eb; overflow: hidden; }
#crate-panel header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 14px;
  background: linear-gradient(90deg, rgba(77, 124, 15, 0.55), rgba(77, 124, 15, 0.15)); }
#crate-panel h2 { margin: 0; font-size: 15px; letter-spacing: 0.04em; text-transform: uppercase; color: #ecfccb; }
#crate-panel .cp-sub { font-size: 11px; color: #bef264; opacity: 0.85; }
#crate-panel .cp-close { background: none; border: 0; color: #d9f99d; font-size: 18px; cursor: pointer; }
#crate-panel ul { list-style: none; margin: 0; padding: 6px; overflow-y: auto; }
#crate-panel li button { width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px; margin: 2px 0;
  background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-left: 4px solid var(--c);
  border-radius: 8px; color: inherit; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
#crate-panel li button:hover { background: rgba(163, 230, 53, 0.14); border-color: rgba(163, 230, 53, 0.5); }
#crate-panel .cp-key { min-width: 18px; height: 18px; border-radius: 4px; background: rgba(0, 0, 0, 0.45); color: #d9f99d;
  font-size: 11px; display: inline-flex; align-items: center; justify-content: center; }
#crate-panel footer { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid rgba(255, 255, 255, 0.08); }
#crate-panel .cp-all { flex: 1; padding: 10px; border-radius: 8px; border: 0; cursor: pointer; font: inherit; font-weight: 700;
  background: #84cc16; color: #1a2e05; }
#crate-panel .cp-all:hover { background: #a3e635; }
#crate-panel .cp-hint { font-size: 11px; opacity: 0.7; align-self: center; }
`;

/**
 * @param {{ onTake: (lootId: string, index: number | 'all') => void, onClose?: () => void }} deps
 */
export function createCratePanel({ onTake, onClose }) {
  if (!document.getElementById('crate-panel-style')) {
    const style = document.createElement('style');
    style.id = 'crate-panel-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const el = document.createElement('div');
  el.id = 'crate-panel';
  el.className = 'hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Caja militar');
  document.body.appendChild(el);

  /** @type {{ id: string, ownerName?: string, airdrop?: boolean, contents: object[] } | null} */
  let crate = null;

  function render() {
    if (!crate) return;
    const title = crate.ownerName ? `Caja de ${escapeHtml(crate.ownerName)}` : crate.airdrop ? 'Paquete de suministros' : 'Caja militar';
    el.innerHTML = `
      <div class="cp-box">
        <header>
          <div><h2>${title}</h2><div class="cp-sub">${crate.contents.length} objeto(s)</div></div>
          <button type="button" class="cp-close" data-act="close" aria-label="Cerrar">✕</button>
        </header>
        <ul>${crate.contents
          .map(
            (e, i) => `<li><button type="button" data-idx="${i}" style="--c:${crateEntryColor(e)}">
              <span class="cp-key">${i < 9 ? i + 1 : '·'}</span><span>${iconSvg(KIND_ICON[e.kind] || 'package')}</span>
              <span>${escapeHtml(crateEntryLabel(e))}</span></button></li>`
          )
          .join('')}</ul>
        <footer>
          <button type="button" class="cp-all" data-act="all">Tomar todo (T)</button>
          <span class="cp-hint">E / Esc para cerrar</span>
        </footer>
      </div>`;
  }

  el.addEventListener('click', (ev) => {
    const btn = /** @type {HTMLElement} */ (ev.target).closest('button');
    if (!btn || !crate) return;
    if (btn.dataset.act === 'close') api.close();
    else if (btn.dataset.act === 'all') onTake(crate.id, 'all');
    else if (btn.dataset.idx !== undefined) onTake(crate.id, Number(btn.dataset.idx));
  });

  // En captura y cortando la propagación: con el panel abierto, E/Esc/T/1–9 son del panel (no abren el menú, no
  // cambian de arma ni vuelven a abrir la caja)
  window.addEventListener(
    'keydown',
    (e) => {
      if (!crate) return;
      let handled = true;
      if (e.code === 'KeyE' || e.code === 'Escape') {
        if (!e.repeat) api.close();
      } else if (e.code === 'KeyT') {
        if (!e.repeat) onTake(crate.id, 'all');
      } else if (/^Digit[1-9]$/.test(e.code)) {
        const i = Number(e.code.slice(5)) - 1;
        if (!e.repeat && i < crate.contents.length) onTake(crate.id, i);
      } else {
        handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    { capture: true }
  );

  const api = {
    /** @param {{ id: string, ownerName?: string, contents: object[] }} item */
    open(item) {
      crate = item;
      render();
      el.classList.remove('hidden');
    },
    /** Contenido nuevo de la caja (otro jugador o uno mismo tomó algo); se cierra si quedó vacía. */
    update(lootId, contents) {
      if (!crate || crate.id !== lootId) return;
      if (!contents.length) {
        api.close();
        return;
      }
      crate = { ...crate, contents };
      render();
    },
    close() {
      if (!crate) return;
      crate = null;
      el.classList.add('hidden');
      el.innerHTML = '';
      onClose?.();
    },
    isOpen: () => Boolean(crate),
    openId: () => crate?.id ?? null
  };
  return api;
}
