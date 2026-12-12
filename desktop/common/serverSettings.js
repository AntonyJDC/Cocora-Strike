// desktop/common/serverSettings.js
// Configuración del servidor de escritorio (panel de desktop/server): puerto, acceso, dirección pública, proxy y
// registro. Se traduce a las variables de entorno que lee server/index.js. Lógica pura: se prueba con node:test.

import fs from 'node:fs';
export { lanAddressesFrom, shareAddresses } from '../../server/lanAddresses.js';

export const ACCESS_MODES = Object.freeze(['all', 'local']);

export const DEFAULT_SERVER_SETTINGS = Object.freeze({
  /** Puerto TCP del juego (HTTP + WebSocket). Para Internet hay que abrirlo en el router hacia este equipo. */
  port: 3000,
  /** 'all': red local e Internet (todas las interfaces); 'local': solo este equipo (127.0.0.1). */
  access: 'all',
  /** Dirección para compartir fuera de la red: IP pública, DDNS o URL de un proxy/túnel (solo informativa). */
  publicAddress: '',
  /** Detrás de un proxy inverso o túnel: la IP real del jugador llega en X-Forwarded-For. */
  trustProxy: false,
  /** Guardar el registro en server.log (si no, solo se ve en el panel). */
  logToFile: true,
  /** Anotar en el registro cada jugador que entra o sale. */
  logConnections: true,
  /** Arrancar el servidor al abrir la app. */
  autoStart: true
});

const bool = (v, def) => (typeof v === 'boolean' ? v : def);

/**
 * @param {any} raw
 * @returns {typeof DEFAULT_SERVER_SETTINGS}
 */
export function sanitizeServerSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_SERVER_SETTINGS;
  const port = Number(s.port);
  return {
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : d.port,
    access: ACCESS_MODES.includes(s.access) ? s.access : d.access,
    publicAddress: typeof s.publicAddress === 'string' ? s.publicAddress.trim().slice(0, 300) : d.publicAddress,
    trustProxy: bool(s.trustProxy, d.trustProxy),
    logToFile: bool(s.logToFile, d.logToFile),
    logConnections: bool(s.logConnections, d.logConnections),
    autoStart: bool(s.autoStart, d.autoStart)
  };
}

/**
 * Errores de lo que escribió el usuario en el panel (antes de guardar), por campo.
 * @param {any} raw
 * @returns {Record<string, string>}
 */
export function validateServerSettings(raw) {
  const errors = {};
  const port = Number(raw?.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) errors.port = 'Usa un puerto entre 1024 y 65535.';
  const pub = typeof raw?.publicAddress === 'string' ? raw.publicAddress.trim() : '';
  if (pub && !/^(https?:\/\/)?[a-z0-9.\-[\]:]+(:\d{1,5})?(\/\S*)?$/i.test(pub)) errors.publicAddress = 'Escribe una IP, un nombre o una URL.';
  return errors;
}

/** @param {string} file */
export function loadServerSettings(file) {
  try {
    return sanitizeServerSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return sanitizeServerSettings(null);
  }
}

/**
 * @param {string} file
 * @param {any} settings
 */
export function saveServerSettings(file, settings) {
  const clean = sanitizeServerSettings(settings);
  fs.writeFileSync(file, JSON.stringify(clean, null, 2));
  return clean;
}

/** Interfaz donde escucha el servidor. */
export function bindHost(settings) {
  return settings.access === 'local' ? '127.0.0.1' : '0.0.0.0';
}

/**
 * Variables de entorno para server/index.js.
 * @param {ReturnType<typeof sanitizeServerSettings>} settings
 */
export function serverEnv(settings) {
  return {
    PORT: String(settings.port),
    HOST: bindHost(settings),
    PUBLIC_URL: settings.publicAddress,
    TRUST_PROXY: settings.trustProxy ? '1' : '0',
    LOG_CONNECTIONS: settings.logConnections ? '1' : '0'
  };
}

