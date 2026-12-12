// client/js/ui/gameMenu.js
// Menú de partida (Esc). La partida NO se pausa (es multijugador): solo se suelta el ratón y se ofrecen opciones.
//   Vivo:      Continuar · Ajustes · Controles · Abandonar partida (pide confirmación)
//   Eliminado: Seguir mirando · Ajustes · Salir al lobby
// "Abandonar" y "Salir al lobby" son solo de este jugador: la partida sigue para los demás y él entra en la
// siguiente (el servidor devuelve a todos a la sala al terminar). Salir a la sala es abandonar. Sin humanos en pie
// (Battle Royale) o con todos fuera (Equipos), el servidor la termina en ese momento (endMatchIfNoHumans).

/**
 * @param {{
 *   isAlive: () => boolean,
 *   isPractice?: () => boolean,
 *   onArsenal?: () => void,
 *   onResume: () => void,
 *   onSettings: (tab?: string) => void,
 *   onForfeit: () => void,
 *   onLeave: () => void
 * }} deps
 */
export function createGameMenu({ isAlive, isPractice = () => false, onArsenal, onResume, onSettings, onForfeit, onLeave }) {
  const el = document.createElement('div');
  el.id = 'game-menu';
  el.className = 'spec-menu hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Menú de partida');
  el.innerHTML = `
    <div class="spec-menu-box">
      <div class="spec-menu-kicker"></div>
      <h2></h2>
      <button type="button" class="spec-btn spec-btn-primary" data-act="resume"></button>
      <button type="button" class="spec-btn spec-btn-arsenal" data-act="arsenal">Elegir arma (práctica)</button>
      <button type="button" class="spec-btn" data-act="settings">Ajustes</button>
      <button type="button" class="spec-btn" data-act="controls">Controles</button>
      <button type="button" class="spec-btn spec-btn-danger" data-act="forfeit">Abandonar partida</button>
      <button type="button" class="spec-btn" data-act="leave">Salir al lobby</button>
      <p class="spec-menu-note"></p>
    </div>`;
  document.body.appendChild(el);
  const $ = (sel) => el.querySelector(sel);
  const kicker = $('.spec-menu-kicker');
  const title = $('h2');
  const note = $('.spec-menu-note');
  const btn = (act) => $(`[data-act="${act}"]`);
  let confirmForfeit = false;

  function open() {
    const alive = isAlive();
    confirmForfeit = false;
    kicker.textContent = alive ? 'Partida en curso' : 'Eliminado';
    kicker.classList.toggle('alive', alive);
    title.textContent = alive ? 'Menú' : '¿Qué quieres hacer?';
    btn('resume').textContent = alive ? 'Continuar' : 'Seguir mirando';
    btn('forfeit').textContent = 'Abandonar partida';
    btn('controls').classList.toggle('hidden', !alive);
    btn('arsenal').classList.toggle('hidden', !(alive && isPractice()));
    btn('forfeit').classList.toggle('hidden', !alive);
    btn('leave').classList.toggle('hidden', alive);
    note.textContent = alive
      ? 'El juego no se detiene: los demás siguen jugando mientras estás en este menú.'
      : 'Si quedan otros jugadores, la partida sigue para ellos y entrarás en la siguiente; si solo quedan bots, termina y vuelves a la sala.';
    el.classList.remove('hidden');
  }
  function close() {
    el.classList.add('hidden');
  }
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'forfeit' && !confirmForfeit) {
      // Segundo clic para confirmar: abandonar no tiene vuelta atrás
      confirmForfeit = true;
      btn('forfeit').textContent = '¿Seguro? Pulsa otra vez';
      return;
    }
    if (act === 'arsenal') {
      onArsenal?.();
      return; // el menú sigue abierto debajo del arsenal
    }
    if (act === 'settings' || act === 'controls') {
      onSettings(act === 'controls' ? 'controles' : 'general');
      return; // el menú sigue abierto debajo de Ajustes
    }
    close();
    if (act === 'resume') onResume();
    else if (act === 'forfeit') onForfeit();
    else if (act === 'leave') onLeave();
  });

  return { open, close, isOpen: () => !el.classList.contains('hidden') };
}
