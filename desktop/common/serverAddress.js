// desktop/common/serverAddress.js
// Dirección del servidor que escribe el jugador en el cliente de escritorio → URL base del juego.
// Acepta red local, red externa y servicios publicados:
//   192.168.1.20            + puerto (vacío = 3000)
//   192.168.1.20:4000       (el puerto escrito manda sobre el campo)
//   mi-servidor.ddns.net    + puerto
//   http://203.0.113.7:3000
//   https://cocora.ejemplo.com   (sin puerto: el del esquema, 443; útil detrás de un túnel o proxy)
// Lógica pura: se prueba con node:test.

export const DEFAULT_SERVER_PORT = 3000;

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function validHost(host) {
  const v4 = IPV4_RE.exec(host);
  if (v4) return v4.slice(1).every((n) => Number(n) <= 255);
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true; // IPv6 entre corchetes
  return HOST_RE.test(host);
}

/**
 * @param {string} addressInput IP, nombre o URL
 * @param {string} [portInput] puerto (opcional)
 * @returns {{ ok: true, url: string, label: string } | { ok: false, error: string }}
 */
export function parseServerAddress(addressInput, portInput = '') {
  const raw = String(addressInput ?? '').trim();
  const portRaw = String(portInput ?? '').trim();
  if (!raw) return { ok: false, error: 'Escribe la IP, el nombre o la URL del servidor.' };
  // Validar aquí: URL ignora en silencio un puerto fuera de rango al asignarlo
  if (portRaw && !(/^\d{1,5}$/.test(portRaw) && Number(portRaw) >= 1 && Number(portRaw) <= 65535)) {
    return { ok: false, error: 'El puerto debe ser un número entre 1 y 65535.' };
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let u;
  try {
    u = new URL(hasScheme ? raw : `http://${raw}`);
  } catch {
    return { ok: false, error: 'La dirección no es válida.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Solo se admiten direcciones http:// o https://.' };
  if (u.username || u.password) return { ok: false, error: 'La dirección no puede llevar usuario ni contraseña.' };
  if (!validHost(u.hostname)) return { ok: false, error: 'La dirección no es válida.' };

  // Puerto: el escrito en la dirección; si no, el del campo; si no, 3000 sin esquema o el del esquema con él
  if (!u.port) {
    if (portRaw) u.port = portRaw;
    else if (!hasScheme) u.port = String(DEFAULT_SERVER_PORT);
  }
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'El puerto debe ser un número entre 1 y 65535.' };

  // El juego vive en la raíz del servidor (o en la ruta escrita, si está publicado bajo una subruta)
  const pathname = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  const url = `${u.protocol}//${u.host}${pathname}`;
  return { ok: true, url, label: `${u.host}${pathname === '/' ? '' : pathname}` };
}

/** ¿La URL apunta a este mismo equipo? */
export function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  } catch {
    return false;
  }
}
