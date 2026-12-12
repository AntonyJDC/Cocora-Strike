// server/admin/web.js — adaptador del panel para la versión web (/admin).
// El panel (panel.js) habla con window.cocoraServer. En la app de escritorio lo pone su preload (IPC con Electron);
// en el navegador no existe y este archivo lo crea sobre la API JSON de server/adminWeb.js (con la cookie de sesión).

(() => {
  if (window.cocoraServer) return; // app de escritorio

  const toLogin = () => {
    location.href = 'login';
  };

  async function call(url, body) {
    const res = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (res.status === 401) {
      toLogin();
      throw new Error('Sesión vencida');
    }
    return res.json();
  }

  let seq = 0;
  const stateListeners = [];
  const logListeners = [];

  async function poll() {
    try {
      const [state, log] = await Promise.all([call('api/state'), call(`api/log?since=${seq}`)]);
      for (const fn of stateListeners) fn(state);
      if (log.seq < seq) seq = 0; // el servidor se reinició: la secuencia empieza de nuevo
      else {
        seq = log.seq;
        for (const line of log.lines) for (const fn of logListeners) fn(line);
      }
    } catch {
      // sin conexión con el servidor: se reintenta en el próximo ciclo
    }
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Sin HTTPS no hay portapapeles moderno: copia clásica con un campo temporal
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    return true;
  }

  const unsupported = async () => ({ ok: false, errors: {} });

  window.cocoraServer = {
    getState: async () => {
      const [state, log] = await Promise.all([call('api/state'), call('api/log?since=0')]);
      seq = log.seq;
      return { ...state, log: log.lines };
    },
    start: unsupported,
    stop: unsupported,
    restart: unsupported,
    saveSettings: unsupported,
    setLogging: ({ logConnections }) => call('api/logging', { logConnections }),
    clearLog: () => call('api/clear-log', {}),
    publicIp: () => call('api/public-ip', {}),
    copy,
    openLogs: unsupported,
    onState: (fn) => stateListeners.push(fn),
    onLog: (fn) => logListeners.push(fn)
  };

  setInterval(poll, 1500);
})();
