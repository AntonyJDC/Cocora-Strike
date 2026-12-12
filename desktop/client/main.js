// desktop/client/main.js
// Cocora Strike (cliente de escritorio, Electron): solo el juego, sin servidor.
// - Al abrir busca un servidor en este equipo (localhost:3000). Si no hay, muestra la pantalla de conexión
//   (connect.html) para escribir la IP, el nombre o la URL y el puerto: red local, Internet, proxy o túnel.
// - El juego se carga desde ese servidor (mismo código que sirve a los navegadores): cliente y servidor siempre van en
//   la misma versión.
// - Siempre la GPU dedicada y, si se eligió en Ajustes, sin vsync (common/clientSettings.js).

import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { setAppIdentity, ICON_PATH } from '../common/appIdentity.js';
import { chromiumSwitches, loadClientSettings, saveClientSettings, FPS_MODES } from '../common/clientSettings.js';
import { DEFAULT_SERVER_PORT, parseServerAddress } from '../common/serverAddress.js';

const LOCAL_URL = `http://localhost:${DEFAULT_SERVER_PORT}/`;
const CONNECT_PAGE = path.join(import.meta.dirname, 'connect.html');

setAppIdentity(app, 'Cocora Strike');
if (!app.requestSingleInstanceLock()) app.exit(0);

const settingsFile = path.join(app.getPath('userData'), 'desktop-settings.json');
let settings = loadClientSettings(settingsFile);
for (const [name, value] of chromiumSwitches(settings)) app.commandLine.appendSwitch(name, value);

/** @type {BrowserWindow | null} */
let win = null;
/** URL base del servidor del juego abierto ahora (null = pantalla de conexión). */
let serverUrl = /** @type {string | null} */ (null);
/** Qué muestra la pantalla de conexión al cargarse: buscar en este equipo o pedir la dirección (con un error). */
let connectView = { mode: 'auto', error: '' };

/**
 * ¿Hay un servidor de Cocora Strike en esa URL? Usa /health (estado y versión del servidor).
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
async function probe(url, timeoutMs) {
  try {
    const res = await fetch(new URL('health', url), { signal: AbortSignal.timeout(timeoutMs) });
    const body = res.ok ? await res.json().catch(() => null) : null;
    if (body?.status === 'ok' && typeof body.buildId === 'string') return { ok: true };
    return { ok: false, error: 'Esa dirección responde, pero no es un servidor de Cocora Strike.' };
  } catch (err) {
    const code = err?.cause?.code || err?.name;
    if (code === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT') {
      return { ok: false, error: 'El servidor no responde: revisa la IP, el puerto y el firewall o el router.' };
    }
    if (code === 'ECONNREFUSED') return { ok: false, error: 'Conexión rechazada: ¿el servidor está encendido en ese puerto?' };
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { ok: false, error: 'No se encontró ese nombre en la red.' };
    if (String(code).startsWith('ERR_TLS') || /certificate/i.test(String(err?.cause?.message))) {
      return { ok: false, error: 'El certificado HTTPS de esa dirección no es válido.' };
    }
    return { ok: false, error: `No se pudo conectar (${code || err?.message || err}).` };
  }
}

async function showConnect(mode, error = '') {
  connectView = { mode, error };
  try {
    await win?.loadFile(CONNECT_PAGE);
  } catch {
    // El jugador eligió seguir en la partida (beforeunload) o se canceló la carga
  }
  if (win?.webContents.getURL().startsWith('file:')) serverUrl = null;
}

async function openGame(url) {
  serverUrl = url;
  try {
    await win?.loadURL(url);
  } catch {
    // did-fail-load ya llevó de vuelta a la pantalla de conexión con el motivo
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Cocora Strike',
    backgroundColor: '#0b0d12',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      // El juego sigue al día aunque la ventana pierda el foco (es multijugador: no se puede pausar)
      backgroundThrottling: false
    }
  });
  win.once('ready-to-show', () => {
    win?.maximize();
    win?.show();
  });
  const wc = win.webContents;
  // Enlaces externos al navegador del sistema; dentro de la app solo el servidor elegido y la pantalla de conexión
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    const sameServer = serverUrl && url.startsWith(new URL(serverUrl).origin);
    if (!sameServer && !url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  // El servidor dejó de responder al cargar (o al recargar el juego): de vuelta a la pantalla de conexión
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !serverUrl) return; // -3: navegación cancelada (normal)
    showConnect('manual', `Se perdió la conexión con ${new URL(url).host} (${desc}).`);
  });
  wc.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') showConnect('manual', `El juego se cerró inesperadamente (${details.reason}).`);
  });
  // En partida el juego pide confirmar antes de salir (beforeunload): Electron no muestra diálogo por su cuenta
  wc.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Salir', 'Seguir jugando'],
      defaultId: 1,
      cancelId: 1,
      title: 'Cocora Strike',
      message: '¿Salir de la partida?',
      detail: 'La partida en curso se abandona.'
    });
    if (choice === 0) event.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  showConnect('auto');
}

// ── Puente con las páginas (preload.cjs) ────────────────────────────────────────────────────────────────────

ipcMain.on('desktop:get-settings', (event) => {
  event.returnValue = { fps: settings.fps };
});

ipcMain.handle('desktop:set-fps', (_event, mode) => {
  if (!FPS_MODES.includes(mode) || mode === settings.fps) return { fps: settings.fps };
  settings = saveClientSettings(settingsFile, { ...settings, fps: mode });
  // Las opciones de Chromium solo se aplican al arrancar
  app.relaunch();
  app.quit();
  return { fps: settings.fps };
});

ipcMain.handle('desktop:connect-view', () => ({ ...connectView, lastServer: settings.lastServer, localUrl: LOCAL_URL }));

ipcMain.handle('desktop:try-local', async () => {
  const r = await probe(LOCAL_URL, 1500);
  if (r.ok) await openGame(LOCAL_URL);
  return r;
});

ipcMain.handle('desktop:connect', async (_event, address, port) => {
  const parsed = parseServerAddress(address, port);
  if (!parsed.ok) return parsed;
  const r = await probe(parsed.url, 6000);
  if (!r.ok) return r;
  settings = saveClientSettings(settingsFile, { ...settings, lastServer: { address: String(address), port: String(port ?? '') } });
  await openGame(parsed.url);
  return { ok: true };
});

ipcMain.handle('desktop:change-server', () => showConnect('manual'));

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});
