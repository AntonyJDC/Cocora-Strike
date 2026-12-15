// client/js/ui/killfeed.js
// Feed de eliminaciones (esquina superior): un renglón por baja que desaparece a los 5.5 s.
import { setIconText } from './icons.js';

/**
 * @param {HTMLElement} killfeedEl contenedor #killfeed
 */
export function createKillfeed(killfeedEl) {
  const ui = { killfeed: killfeedEl };
  /** Icono y texto de la baja según cómo fue. */
  function killLine(killer, victim, reason) {
    if (reason === 'downed') return ['heart-pulse', killer ? `${killer} abatió a ${victim}` : `${victim} quedó abatido`];
    if (reason === 'storm') return ['zap', `La Tormenta consumió a ${victim}`];
    if (reason === 'bear') return ['paw-print', `Un Oso de Anteojos abatió a ${victim}`];
    if (reason === 'jaguar') return ['paw-print', `Un Jaguar Colombiano cazó a ${victim}`];
    if (reason === 'fall') return ['mountain', `${victim} cayó desde gran altura`];
    if (reason === 'drown') return ['waves', `${victim} se ahogó en el río Quindío`];
    if (reason === 'explosion') return ['bomb', killer === 'Una explosión' ? `${victim} murió en una explosión` : `${killer} voló a ${victim}`];
    if (reason === 'fire') return ['flame', killer === 'El fuego' ? `${victim} murió quemado` : `${killer} quemó a ${victim}`];
    if (reason === 'quit') return ['flag', `${victim} abandonó la partida`];
    return ['crosshair', `${killer} eliminó a ${victim}`];
  }

  function addKillfeedItem(killer, victim, reason) {
    const div = document.createElement('div');
    div.className = 'kill-item';
    const [icon, text] = killLine(killer, victim, reason);
    setIconText(div, icon, text);
    ui.killfeed.prepend(div);
    setTimeout(() => div.remove(), 5500);
  }

  return {
    add: addKillfeedItem,
    clear() {
      ui.killfeed.innerHTML = '';
    }
  };
}
