// desktop/main.js
// App de escritorio (Electron): anfitrión y jugador en un solo ejecutable.
// - Arranca el servidor de la sala (server/index.js) en su propio proceso (utilityProcess): la simulación de la partida
//   y los bots usan otro núcleo y no le quitan tiempo a la ventana ni a la entrada del jugador.
// - Abre el juego en una ventana sin barra de menús, siempre con la GPU dedicada y, si se eligió en Ajustes, sin límite
//   de fotogramas (desktopSettings.js). Los demás en la red se unen como hoy: con este ejecutable o con el navegador en
//   la dirección LAN que muestra la sala.
// - Puerto 3000 o el siguiente libre (si hay otro servidor abierto); la sala muestra la dirección correcta.

import { app, BrowserWindow, Menu, dialog, ipcMain, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { chromiumSwitches, loadDesktopSettings, saveDesktopSettings, FPS_MODES } from './desktopSettings.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIRST_PORT = 3000;
const SERVER_BOOT_TIMEOUT_MS = 90000;

// Una sola instancia: abrir el acceso directo otra vez trae la ventana al frente (dos servidores pelearían el puerto)
if (!app.requestSingleInstanceLock()) app.exit(0);

const settingsFile = path.join(app.getPath('userData'), 'desktop-settings.json');
let settings = loadDesktopSettings(settingsFile);
for (const [name, value] of chromiumSwitches(settings)) app.commandLine.appendSwitch(name, value);

/** @type {Electron.UtilityProcess | null} */
let server = null;
let quitting = false;
/** @type {BrowserWindow | null} */
let win = null;

/** ¿Se puede escuchar en este puerto (en todas las interfaces, como el servidor)? */
function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '0.0.0.0');
  });
}

async function findFreePort(start, tries = 20) {
  for (let p = start; p < start + tries; p++) if (await portFree(p)) return p;
  throw new Error(`No hay un puerto libre entre ${start} y ${start + tries - 1}`);
}

/** Servidor de la sala en su propio proceso; su salida va a server.log (en la carpeta de datos de la app). */
function startServer(port) {
  const log = fs.createWriteStream(path.join(app.getPath('userData'), 'server.log'), { flags: 'w' });
  const child = utilityProcess.fork(path.join(ROOT, 'server', 'index.js'), [], {
    env: { ...process.env, PORT: String(port) },
    stdio: 'pipe',
    serviceName: 'Cocora Strike - servidor'
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  child.once('exit', (code) => {
    server = null;
    if (quitting) return;
    dialog.showErrorBox('Cocora Strike', `El servidor de la partida se cerró (código ${code}).\nDetalles en:\n${log.path}`);
    app.quit();
  });
  return child;
}

/** Espera a que el servidor responda (carga la física y el primer mapa antes de escuchar). */
async function waitForServer(port) {
  const deadline = Date.now() + SERVER_BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!server) throw new Error('El servidor se cerró al arrancar');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/next-seed`);
      if (res.ok) return;
    } catch {
      // aún no escucha
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('El servidor tardó demasiado en arrancar');
}

const LOADING_HTML = `<!doctype html><meta charset="utf-8"><title>Cocora Strike</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e5e7eb;
font:600 18px system-ui,sans-serif;letter-spacing:.08em">PREPARANDO LA SALA…</body>`;

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Cocora Strike',
    backgroundColor: '#0b0d12',
    icon: path.join(ROOT, 'desktop', 'icon.png'),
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
  // Enlaces externos al navegador del sistema, nunca dentro de la app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // En partida el juego pide confirmar antes de cerrar (beforeunload): Electron no muestra diálogo por su cuenta
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Salir', 'Seguir jugando'],
      defaultId: 1,
      cancelId: 1,
      title: 'Cocora Strike',
      message: '¿Salir del juego?',
      detail: 'La partida en curso se abandona.'
    });
    if (choice === 0) event.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(LOADING_HTML)}`);
  return win;
}

ipcMain.on('desktop:get-settings', (event) => {
  event.returnValue = settings;
});

ipcMain.handle('desktop:set-fps', (_event, mode) => {
  if (!FPS_MODES.includes(mode) || mode === settings.fps) return settings;
  settings = saveDesktopSettings(settingsFile, { ...settings, fps: mode });
  // Las opciones de Chromium solo se aplican al arrancar
  app.relaunch();
  app.quit();
  return settings;
});

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on('before-quit', () => {
  quitting = true;
  server?.kill();
});

app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  createWindow();
  try {
    const port = await findFreePort(FIRST_PORT);
    server = startServer(port);
    await waitForServer(port);
    await win?.loadURL(`http://localhost:${port}/`);
  } catch (err) {
    dialog.showErrorBox('Cocora Strike', `No se pudo iniciar la sala:\n${err?.message || err}`);
    app.quit();
  }
});
