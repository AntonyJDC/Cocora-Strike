// client/js/ui/lobbyChat.js
// Chat de la sala: lista de mensajes y caja de texto en la columna derecha del lobby. El servidor reparte cada
// mensaje a todos y manda los últimos a quien entra (LOBBY_CHAT_HISTORY). Enter envía y Esc suelta la caja.

import { iconSvg } from './icons.js';
import { TEAMS } from '../../../shared/teamMode.js';
import { escapeHtml } from './elements.js';
import { isMobileMode } from '../core/mobile.js';

/** Largo máximo (el servidor también recorta). */
export const CHAT_INPUT_MAX = 160;
/** Mensajes que se dejan en pantalla. */
const MAX_SHOWN = 60;

/** HH:MM local de un instante. */
export function chatTime(t) {
  const d = new Date(Number(t) || Date.now());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** HTML de una línea del chat (pura; la usan la vista y las pruebas). */
export function chatLineHtml(msg, selfId) {
  const self = msg.from === selfId;
  const color = TEAMS[msg.team]?.color;
  const nameStyle = color ? ` style="color:${color}"` : '';
  return `<li class="lb-chat-line${self ? ' lb-chat-self' : ''}">`
    + `<time>${chatTime(msg.t)}</time>`
    + `<b${nameStyle}>${escapeHtml(msg.name || 'Jugador')}${self ? ' (tú)' : ''}:</b> `
    + `<span>${escapeHtml(msg.text)}</span></li>`;
}

/**
 * @param {{ root: HTMLElement, net: { sendLobbyChat: (text: string) => void }, getSelfId: () => string|null }} deps
 */
export function createLobbyChat({ root, net, getSelfId }) {
  root.innerHTML = `
    <header class="lb-chat-head">${iconSvg('message-square')} Chat de la sala</header>
    <ul class="lb-chat-list" aria-live="polite"><li class="lb-chat-empty">Nadie ha escrito todavía. ¡Saluda!</li></ul>
    <form class="lb-chat-form" autocomplete="off">
      <input type="text" class="lb-chat-input" maxlength="${CHAT_INPUT_MAX}" placeholder="${isMobileMode() ? 'Escribe a la sala…' : 'Pulsa Enter para escribir a la sala…'}" aria-label="Mensaje para la sala" spellcheck="false" />
      <button type="submit" class="lb-chat-send" title="Enviar">➤</button>
    </form>`;
  const list = root.querySelector('.lb-chat-list');
  const input = root.querySelector('.lb-chat-input');
  const seen = new Set();
  // Desvanecido arriba solo si hay mensajes ocultos por encima; la rueda desplaza el chat y no la sala
  const updateFade = () => list.classList.toggle('has-more', list.scrollTop > 2);
  list.addEventListener('scroll', updateFade, { passive: true });
  list.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  root.querySelector('.lb-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    net.sendLobbyChat(text.slice(0, CHAT_INPUT_MAX));
    input.value = '';
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // que las teclas del chat no lleguen a los atajos de la sala (M = silenciar, etc.)
    if (e.key === 'Escape') input.blur();
  });

  // Enter en la sala (sin otra caja de texto activa) pone el cursor en el chat, como en los shooters de consola
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.repeat) return;
    if (root.closest('.overlay-screen')?.classList.contains('hidden') || !root.offsetParent) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    e.preventDefault();
    input.focus();
  });

  function add(msg) {
    if (!msg || seen.has(msg.id)) return;
    seen.add(msg.id);
    list.querySelector('.lb-chat-empty')?.remove();
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.insertAdjacentHTML('beforeend', chatLineHtml(msg, getSelfId()));
    while (list.children.length > MAX_SHOWN) list.firstElementChild.remove();
    if (nearBottom || msg.from === getSelfId()) list.scrollTop = list.scrollHeight;
    updateFade();
  }

  return {
    add,
    /** Historial al entrar a la sala. */
    setHistory(messages) {
      for (const m of messages || []) add(m);
      list.scrollTop = list.scrollHeight;
      updateFade();
    }
  };
}
