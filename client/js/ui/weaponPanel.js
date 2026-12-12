// client/js/ui/weaponPanel.js
// Panel del arma en el móvil (lo que en el PC son teclas): cambiar o quitar la mira, poner o quitar el silenciador y
// soltar el arma. Se abre manteniendo el dedo en la ranura del arma en mano o tocando su nombre (core/touchControls.js),
// justo encima de la barra. Solo enseña lo que se puede hacer ahora.

import { iconSvg } from './icons.js';
import { SIGHTS, compatibleSights } from '../../../shared/sights.js';
import { canSuppress } from '../../../shared/suppressor.js';

/** Nombre corto de cada mira (caben en un botón). */
const SIGHT_TEXT = { red_dot: 'Punto rojo', reflex: 'Réflex', holo: 'Holo 1.25x', x1_5: '1.5x', x2: '2x', x2_5: '2.5x', x3: '3x', x4: '4x', night: 'Nocturna' };

/**
 * Opciones del arma en mano, en orden.
 * @param {{ equipped: string, sights?: Record<string, boolean> | null, suppressorOwned?: boolean, suppressorOn?: boolean }} who
 * @param {{ sight: string, canDrop: boolean }} now mira montada y si se puede soltar el arma
 * @returns {{ act: 'sight' | 'suppressor' | 'drop', id?: string, icon: string, text: string, on: boolean }[]}
 */
export function weaponPanelItems(who, { sight, canDrop }) {
  /** @type {ReturnType<typeof weaponPanelItems>} */
  const out = [];
  const owned = compatibleSights(who.equipped).filter((id) => who.sights?.[id]);
  if (owned.length) {
    out.push({ act: 'sight', id: 'iron', icon: 'ban', text: 'Sin mira', on: sight === 'iron' });
    for (const id of owned) out.push({ act: 'sight', id, icon: SIGHTS[id].scope ? 'telescope' : 'target', text: SIGHT_TEXT[id] || SIGHTS[id].short, on: sight === id });
  }
  if (who.suppressorOwned && canSuppress(who.equipped)) out.push({ act: 'suppressor', icon: 'volume-x', text: 'Silenciador', on: who.suppressorOn !== false });
  if (canDrop) out.push({ act: 'drop', icon: 'arrow-down-to-line', text: 'Soltar arma', on: false });
  return out;
}

/** ¿Hay algo que cambiar (mira o silenciador)? Para la marca de la ranura; soltar el arma no cuenta. */
export const weaponHasOptions = (who) =>
  Boolean((who.suppressorOwned && canSuppress(who.equipped)) || (who.sights && compatibleSights(who.equipped).some((id) => who.sights[id])));

/**
 * @param {HTMLElement} parent
 * @param {{ getItems: () => ReturnType<typeof weaponPanelItems>, onPick: (item: ReturnType<typeof weaponPanelItems>[number]) => void }} deps
 */
export function createWeaponPanel(parent, { getItems, onPick }) {
  const el = document.createElement('div');
  el.className = 'tc-wpanel hidden';
  el.setAttribute('role', 'menu');
  parent.appendChild(el);
  let items = [];
  const close = () => el.classList.add('hidden');
  el.addEventListener('pointerup', (e) => {
    const i = /** @type {Element} */ (e.target).closest?.('[data-i]')?.getAttribute('data-i');
    if (i === null || i === undefined) return;
    close();
    onPick(items[Number(i)]);
  });
  return {
    el,
    close,
    isOpen: () => !el.classList.contains('hidden'),
    /** Devuelve false si no hay nada que ofrecer. */
    open() {
      items = getItems();
      if (!items.length) return false;
      el.innerHTML = items.map((it, i) => `<button type="button" role="menuitem" data-i="${i}" data-act="${it.act}"${it.on ? ' class="on"' : ''}>${iconSvg(it.icon)}<span>${it.text}</span></button>`).join('');
      el.classList.remove('hidden');
      return true;
    }
  };
}
