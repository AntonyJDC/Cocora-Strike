// client/js/ui/practiceArsenal.js
// Arsenal del modo práctica (para probar): todas las armas y todos sus modelos en un panel. Se abre desde el menú
// de partida (Esc) y, al elegir una, se equipa al instante con ese modelo.
import { iconSvg } from './icons.js';
import { WEAPON_VARIANTS } from '/shared/weaponVariants.js';

/** Ranuras del arsenal de práctica (en partida: 1 machete, 2 una mano, 3 dos manos / pesadas, 4 bombas). */
const SLOTS = [
  ['pistol', '2 · Pistola'],
  ['revolver', '2 · Revólver'],
  ['shotgun', '3 · Escopeta'],
  ['smg', '3 · Subfusil'],
  ['assault_rifle', '3 · Fusil de asalto'],
  ['rifle', '3 · Fusil'],
  ['sniper', '3 · Francotirador'],
  ['lmg_m60', '3 · Ametralladora M249'],
  ['hmg_m2', '3 · Ametralladora M2 .50'],
  ['rocket_launcher', '3 · Lanzacohetes RPG-7'],
  ['javelin', '3 · Javelin'],
  ['mortar_60mm', '3 · Mortero 60 mm'],
  ['tatuco', '3 · Tatuco'],
  ['throwable', '4 · Explosivos'],
  ['fists', '1 · Armas blancas']
];

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {{ onPick: (slot: string, variantId: string) => void, onDummiesHere?: () => void, getCurrent: () => { equipped?: string, skins?: Record<string,string> } }} deps
 */
export function createPracticeArsenal({ onPick, onDummiesHere, getCurrent }) {
  const el = document.createElement('div');
  el.id = 'practice-arsenal';
  el.className = 'spec-menu practice-arsenal hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Arsenal de práctica');
  el.innerHTML = `
    <div class="pa-box">
      <header class="pa-head">
        <div>
          <div class="spec-menu-kicker alive">Modo práctica</div>
          <h2>Elige un arma</h2>
        </div>
        <button type="button" class="pa-close" data-act="close" aria-label="Cerrar">✕</button>
      </header>
      <div class="pa-tools">
        <p class="pa-note">Haz clic en un modelo para equiparlo. La munición no se acaba.</p>
        <button type="button" class="pa-dummies" data-act="dummies">${iconSvg('target')} Traer los muñecos aquí</button>
      </div>
      <div class="pa-body">
        ${SLOTS.filter(([slot]) => WEAPON_VARIANTS[slot]?.length)
          .map(
            ([slot, title]) => `<section class="pa-slot">
              <h3>${escapeHtml(title)}</h3>
              <div class="pa-grid">${WEAPON_VARIANTS[slot]
                .map((v) => `<button type="button" class="pa-item" data-slot="${slot}" data-variant="${escapeHtml(v.id)}">${escapeHtml(v.label)}</button>`)
                .join('')}</div>
            </section>`
          )
          .join('')}
      </div>
    </div>`;
  document.body.appendChild(el);

  /** Marca el modelo en uso de cada ranura y el arma en la mano. */
  function markCurrent() {
    const { equipped, skins = {} } = getCurrent() || {};
    for (const b of el.querySelectorAll('.pa-item')) {
      const slot = b.dataset.slot;
      const active = skins[slot] === b.dataset.variant;
      b.classList.toggle('active', active);
      b.classList.toggle('in-hand', active && slot === equipped);
    }
  }

  el.addEventListener('click', (e) => {
    if (e.target === el || e.target.closest('[data-act="close"]')) {
      close();
      return;
    }
    if (e.target.closest('[data-act="dummies"]')) {
      onDummiesHere?.();
      return;
    }
    const item = e.target.closest('.pa-item');
    if (!item) return;
    onPick(item.dataset.slot, item.dataset.variant);
  });

  function open() {
    markCurrent();
    el.classList.remove('hidden');
  }
  function close() {
    el.classList.add('hidden');
  }
  return { open, close, isOpen: () => !el.classList.contains('hidden') };
}
