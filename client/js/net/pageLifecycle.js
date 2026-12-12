// client/js/net/pageLifecycle.js
// La página oculta y la que se cierra (pensado para el teléfono: cambiar de aplicación, apagar la pantalla).
// - Oculta: requestAnimationFrame ya se para solo (no se dibuja ni se simula); la conexión sigue abierta para no perder
//   el sitio en la partida. Se avisa (onHidden) para soltar lo que no hace falta (el audio en el teléfono).
// - Visible otra vez: si la conexión se cayó mientras tanto (el sistema congela la pestaña y el servidor la da por
//   perdida) se vuelve a conectar al momento, sin esperar al siguiente reintento; y se avisa (onVisible) con el tiempo
//   que estuvo oculta para volver a medir el reloj del servidor y que el gobernador no cuente ese "fotograma".
// - Cerrada o recargada (pagehide sin caché): la conexión se cierra a propósito. El servidor saca al jugador al momento;
//   antes lo trataba como un corte de red y dejaba su cuerpo 16 s en la partida (o el nombre dos veces en la sala).
// - Vuelta desde la caché de páginas (pageshow persisted): se reconecta.
// Sin DOM propio: recibe document, window y el socket (se prueba con objetos falsos).

/**
 * @param {{
 *   doc: { hidden: boolean, addEventListener: Function, removeEventListener: Function },
 *   win: { addEventListener: Function, removeEventListener: Function },
 *   socket: { connected: boolean, active?: boolean, connect: () => any, disconnect: () => any },
 *   onHidden?: () => void,
 *   onVisible?: (hiddenMs: number, reconnecting: boolean) => void,
 *   canReconnect?: () => boolean,
 *   now?: () => number
 * }} opts canReconnect: false si el servidor echó al jugador (no se vuelve a conectar solo)
 * @returns {{ dispose: () => void }}
 */
export function installPageLifecycle({ doc, win, socket, onHidden, onVisible, canReconnect = () => true, now = () => performance.now() }) {
  let hiddenAt = doc.hidden ? now() : null;
  /** Reconecta si la conexión está caída y nadie lo está intentando (desconexión a mano o caché de páginas). */
  const reconnect = () => {
    if (socket.connected || socket.active || !canReconnect()) return false;
    socket.connect();
    return true;
  };
  const onVisibility = () => {
    if (doc.hidden) {
      hiddenAt ??= now();
      onHidden?.();
      return;
    }
    const ms = hiddenAt === null ? 0 : Math.max(0, now() - hiddenAt);
    hiddenAt = null;
    // socket.active: Socket.IO ya reintenta (con su espera); si se cayó y no reintenta, se conecta ya
    const reconnecting = !socket.connected;
    reconnect();
    onVisible?.(ms, reconnecting);
  };
  const onPageHide = (e) => {
    if (e?.persisted) return; // a la caché de páginas: puede volver tal cual (pageshow)
    socket.disconnect();
  };
  const onPageShow = (e) => {
    if (e?.persisted) reconnect();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  return {
    dispose() {
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('pagehide', onPageHide);
      win.removeEventListener('pageshow', onPageShow);
    }
  };
}
