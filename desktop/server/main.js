// desktop/server/main.js
// Cocora Strike Servidor (Electron): servidor dedicado con un panel para encenderlo, apagarlo y configurarlo.
// - El servidor del juego (server/index.js) corre en su propio proceso (utilityProcess). Manda su estado al panel cada
//   segundo por el canal interno de Electron (process.parentPort): jugadores conectados, fase, memoria.
// - El panel (server/admin/, el mismo de la administración web /admin) configura puerto, acceso (red local e Internet o solo este equipo), dirección pública
//   (WAN, DDNS o la URL de un proxy/túnel), proxy inverso y registro; muestra las direcciones para dar a los jugadores.
// - Los jugadores entran con el cliente (desktop/client) o con el navegador en http://IP:puerto.

import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setAppIdentity, SERVER_ICON_PATH } from '../common/appIdentity.js';
import {
  bindHost,
  lanAddressesFrom,
  loadServerSettings,
  saveServerSettings,
  sanitizeServerSettings,
  serverEnv,
  shareAddresses,
  validateServerSettings
} from '../common/serverSettings.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_BOOT_TIMEOUT_MS = 90000;
const LOG_LINES = 400;
/** Ajustes que solo se aplican al arrancar el proceso del servidor. */
const RESTART_KEYS = ['port', 'access', 'publicAddress', 'trustProxy', 'logConnections'];

setAppIdentity(app, 'Cocora Strike Servidor');
if (!app.requestSingleInstanceLock()) app.exit(0);
// El panel no dibuja nada pesado: la GPU queda libre para el juego si se juega en este mismo equipo
app.disableHardwareAcceleration();

const userData = app.getPath('userData');
const settingsFile = path.join(userData, 'server-settings.json');
const logFile = path.join(userData, 'server.log');
let settings = loadServerSettings(settingsFile);

/** @type {Electron.UtilityProcess | null} */
let child = null;
/** @type {BrowserWindow | null} */
let win = null;
let quitting = false;
let stopping = false;
/** @type {fs.WriteStream | null} */
let logStream = null;
/** @type {string[]} */
const logLines = [];

const state = {
  /** 'stopped' | 'starting' | 'running' | 'error' */
  status: 'stopped',
  error: '',
  startedAt: 0,
  /** Puerto e interfaz con los que corre el proceso actual (los guardados pueden ser otros hasta reiniciar). */
  runningPort: 0,
  runningAccess: '',
  publicIp: /** @type {string | null} */ (null),
  /** Último estado que mandó el servidor (fase, jugadores, bots, memoria). */
  live: /** @type {any} */ (null)
};

function lanAddresses() {
  return lanAddressesFrom(os.networkInterfaces());
}

function snapshot() {
  return {
    ...state,
    mode: 'desktop',
    caps: { control: true, editSettings: true, logToFile: true, logout: false },
    settings,
    pendingRestart:
      state.status === 'running' && (state.runningPort !== settings.port || state.runningAccess !== settings.access),
    addresses: shareAddresses(settings, lanAddresses(), state.publicIp),
    logFile,
    now: Date.now()
  };
}

function pushState() {
  win?.webContents.send('server:state', snapshot());
}

// ── Registro ────────────────────────────────────────────────────────────────────────────────────────────────

function openLogFile() {
  if (logStream || !settings.logToFile) return;
  logStream = fs.createWriteStream(logFile, { flags: 'a' });
}

function closeLogFile() {
  logStream?.end();
  logStream = null;
}

function log(line) {
  const stamped = `[${new Date().toLocaleTimeString('es-CO', { hour12: false })}] ${line}`;
  logLines.push(stamped);
  if (logLines.length > LOG_LINES) logLines.splice(0, logLines.length - LOG_LINES);
  logStream?.write(`${stamped}\n`);
  win?.webContents.send('server:log', stamped);
}

/** Corta la salida del proceso en líneas (un trozo puede traer media línea). */
function lineReader() {
  let rest = '';
  return (chunk) => {
    rest += chunk.toString();
    const parts = rest.split(/\r?\n/);
    rest = parts.pop() ?? '';
    for (const p of parts) if (p.trim()) log(p);
  };
}

// ── Proceso del servidor ────────────────────────────────────────────────────────────────────────────────────

function portFree(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, host);
  });
}

async function waitForServer(port) {
  const deadline = Date.now() + SERVER_BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!child) throw new Error('El servidor se cerró al arrancar (mira el registro).');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch {
      // aún no escucha
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('El servidor tardó demasiado en arrancar.');
}

async function startServer() {
  if (child || state.status === 'starting') return;
  const s = settings;
  state.status = 'starting';
  state.error = '';
  state.live = null;
  pushState();
  if (!(await portFree(s.port, bindHost(s)))) {
    state.status = 'error';
    state.error = `El puerto ${s.port} está ocupado (¿otro servidor abierto?). Cierra ese programa o cambia el puerto.`;
    log(state.error);
    pushState();
    return;
  }
  log(`Iniciando en el puerto ${s.port} (${s.access === 'local' ? 'solo este equipo' : 'red local e Internet'})…`);
  const proc = utilityProcess.fork(path.join(ROOT, 'server', 'index.js'), [], {
    env: { ...process.env, ...serverEnv(s) },
    stdio: 'pipe',
    serviceName: 'Cocora Strike - servidor'
  });
  child = proc;
  proc.stdout?.on('data', lineReader());
  proc.stderr?.on('data', lineReader());
  proc.on('message', (msg) => {
    if (msg?.type !== 'status') return;
    state.live = msg;
    pushState();
  });
  proc.once('exit', (code) => {
    if (child === proc) child = null;
    state.live = null;
    if (stopping || quitting) {
      state.status = 'stopped';
      log('Servidor detenido.');
    } else {
      state.status = 'error';
      state.error = `El servidor se cerró inesperadamente (código ${code}). Mira el registro.`;
      log(state.error);
    }
    pushState();
  });
  try {
    await waitForServer(s.port);
    state.status = 'running';
    state.startedAt = Date.now();
    state.runningPort = s.port;
    state.runningAccess = s.access;
    log('Servidor en línea.');
  } catch (err) {
    state.status = 'error';
    state.error = String(err?.message || err);
    log(state.error);
    proc.kill();
  }
  pushState();
}

function stopServer() {
  const proc = child;
  if (!proc) return Promise.resolve();
  stopping = true;
  return new Promise((resolve) => {
    proc.once('exit', () => {
      stopping = false;
      resolve();
    });
    proc.kill();
  });
}

async function restartServer() {
  await stopServer();
  await startServer();
}

// ── Panel ───────────────────────────────────────────────────────────────────────────────────────────────────

ipcMain.handle('server:get-state', () => ({ ...snapshot(), log: logLines }));
ipcMain.handle('server:start', () => startServer());
ipcMain.handle('server:stop', () => stopServer());
ipcMain.handle('server:restart', () => restartServer());

ipcMain.handle('server:save-settings', async (_e, raw) => {
  const errors = validateServerSettings(raw);
  if (Object.keys(errors).length) return { ok: false, errors };
  const prev = settings;
  settings = saveServerSettings(settingsFile, { ...prev, ...raw });
  if (settings.logToFile) openLogFile();
  else closeLogFile();
  const needsRestart = RESTART_KEYS.some((k) => prev[k] !== settings[k]);
  log('Configuración guardada.');
  pushState();
  if (needsRestart && child) await restartServer();
  return { ok: true, restarted: needsRestart && state.status !== 'stopped' };
});

// Ajustes de registro: se aplican al momento, sin reiniciar (salvo las entradas y salidas, que lee el servidor)
ipcMain.handle('server:set-logging', async (_e, { logToFile, logConnections }) => {
  const next = sanitizeServerSettings({ ...settings, logToFile, logConnections });
  const restart = next.logConnections !== settings.logConnections && !!child;
  settings = saveServerSettings(settingsFile, next);
  if (settings.logToFile) openLogFile();
  else closeLogFile();
  pushState();
  if (restart) await restartServer();
  return { ok: true };
});

ipcMain.handle('server:clear-log', () => {
  logLines.length = 0;
  return true;
});

ipcMain.handle('server:public-ip', async () => {
  try {
    const res = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(6000) });
    const { ip } = await res.json();
    if (typeof ip !== 'string' || !/^[0-9a-f.:]+$/i.test(ip)) throw new Error('respuesta inválida');
    state.publicIp = ip;
    pushState();
    return { ok: true, ip };
  } catch (err) {
    return { ok: false, error: `No se pudo consultar la IP pública (${err?.message || err}).` };
  }
});

ipcMain.handle('server:copy', (_e, text) => {
  clipboard.writeText(String(text).slice(0, 500));
  return true;
});

ipcMain.handle('server:open-logs', () => shell.openPath(userData));

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 600,
    show: false,
    title: 'Cocora Strike Servidor',
    backgroundColor: '#0b0d12',
    icon: SERVER_ICON_PATH,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true
    }
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Cerrar la ventana apaga el servidor: si hay jugadores, se pregunta antes
  win.on('close', (e) => {
    const humans = state.live?.humans?.length || 0;
    if (quitting || !child || humans === 0) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Cerrar el servidor', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
      title: 'Cocora Strike Servidor',
      message: `Hay ${humans} jugador${humans === 1 ? '' : 'es'} conectado${humans === 1 ? '' : 's'}.`,
      detail: 'Al cerrar se apaga el servidor y la partida en curso termina para todos.'
    });
    if (choice !== 0) e.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  // Mismo panel que la administración web (/admin): server/admin/
  win.loadFile(path.join(ROOT, 'server', 'admin', 'index.html'));
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on('before-quit', () => {
  quitting = true;
  child?.kill();
  closeLogFile();
});

app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  openLogFile();
  log(`Cocora Strike Servidor ${app.getVersion()} · configuración en ${settingsFile}`);
  createWindow();
  if (settings.autoStart) startServer();
});
