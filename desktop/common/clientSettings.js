// desktop/common/clientSettings.js
// Ajustes del cliente de escritorio que hay que saber ANTES de abrir la ventana (las opciones de Chromium se fijan al
// arrancar: cambiar el modo de fotogramas reinicia la app) y el último servidor usado. Lógica pura (sin Electron): se
// prueba con node:test.

import fs from 'node:fs';

/**
 * Modos de fotogramas:
 * - 'vsync': sincronizado con la pantalla (como el navegador; en un monitor de 75 Hz, 75 FPS sin tearing).
 * - 'unlimited': sin vsync ni tope de Chromium; la GPU dibuja todo lo que puede (menos retraso, puede haber tearing).
 */
export const FPS_MODES = Object.freeze(['vsync', 'unlimited']);

export const DEFAULT_CLIENT_SETTINGS = Object.freeze({ fps: 'vsync', lastServer: null });

/**
 * Ajustes válidos a partir de cualquier cosa (archivo corrupto, versión vieja): lo desconocido vuelve al valor por defecto.
 * @param {any} raw
 * @returns {{ fps: 'vsync' | 'unlimited', lastServer: { address: string, port: string } | null }}
 */
export function sanitizeClientSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const ls = s.lastServer;
  const lastServer =
    ls && typeof ls === 'object' && typeof ls.address === 'string' && ls.address.trim()
      ? { address: ls.address.trim().slice(0, 300), port: typeof ls.port === 'string' ? ls.port.trim().slice(0, 5) : '' }
      : null;
  return { fps: FPS_MODES.includes(s.fps) ? s.fps : DEFAULT_CLIENT_SETTINGS.fps, lastServer };
}

/** @param {string} file */
export function loadClientSettings(file) {
  try {
    return sanitizeClientSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return sanitizeClientSettings(null);
  }
}

/**
 * @param {string} file
 * @param {any} settings
 */
export function saveClientSettings(file, settings) {
  const clean = sanitizeClientSettings(settings);
  fs.writeFileSync(file, JSON.stringify(clean, null, 2));
  return clean;
}

/**
 * Opciones de Chromium para estos ajustes, como pares [nombre, valor?]:
 * - Siempre la GPU dedicada (en un PC con gráfica integrada y dedicada, como Ryzen G + RTX, Windows podía elegir la
 *   integrada para la app).
 * - Sin límite: sin vsync de la GPU y sin el tope de fotogramas del compositor.
 * @param {{ fps: string }} settings
 * @returns {Array<[string, string?]>}
 */
export function chromiumSwitches(settings) {
  const out = [['force_high_performance_gpu']];
  if (settings.fps === 'unlimited') out.push(['disable-gpu-vsync'], ['disable-frame-rate-limit']);
  return out;
}
