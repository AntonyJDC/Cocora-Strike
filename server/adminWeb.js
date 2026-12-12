// server/adminWeb.js
// Panel de administración web (/admin): el mismo panel del servidor de escritorio (server/admin/), servido por el
// propio servidor Node para cuando se publica en un VPS o en la nube. Se activa y se protege con variables de entorno:
//
//   ADMIN_PASSWORD       contraseña (obligatoria: sin ella /admin no existe)
//   ADMIN_USER           usuario (por defecto "admin")
//   ADMIN_ALLOWED_IPS    IPs o redes que pueden abrirlo, separadas por comas (p. ej. "203.0.113.7,10.0.0.0/8");
//                        vacío = cualquiera que tenga la contraseña
//   ADMIN_SESSION_HOURS  duración de la sesión (por defecto 12)
//
// Seguridad: cookie de sesión HttpOnly + SameSite=Strict (+ Secure con HTTPS), comparación de contraseña en tiempo
// constante, límite de intentos por IP, peticiones de cambio solo con JSON, sin caché y sin poder meterse en un iframe.
// Detrás de un proxy (TRUST_PROXY=1) la IP y el HTTPS se toman de X-Forwarded-For / X-Forwarded-Proto.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const COOKIE = 'cocora_admin';
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_TRIES = 8;

/**
 * @param {Record<string, string | undefined>} env
 */
export function adminConfigFromEnv(env) {
  const password = env.ADMIN_PASSWORD || '';
  const hours = Number(env.ADMIN_SESSION_HOURS);
  return {
    enabled: password.length > 0,
    user: (env.ADMIN_USER || 'admin').trim(),
    password,
    allowedIps: String(env.ADMIN_ALLOWED_IPS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    sessionMs: (Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : 12) * 3600 * 1000
  };
}

function ipv4ToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/**
 * ¿La IP está en la lista? Admite IPs exactas (v4 o v6) y redes IPv4 en notación CIDR. Lista vacía = todas.
 * @param {string} ip
 * @param {string[]} list
 */
export function ipAllowed(ip, list) {
  if (!list.length) return true;
  const clean = String(ip || '').replace(/^::ffff:/, '');
  const asInt = ipv4ToInt(clean);
  for (const entry of list) {
    if (entry === clean) return true;
    const [net, bitsRaw] = entry.split('/');
    const bits = Number(bitsRaw);
    const netInt = ipv4ToInt(net);
    if (asInt == null || netInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if ((asInt & mask) === (netInt & mask)) return true;
  }
  return false;
}

/** Comparación en tiempo constante (sobre el resumen, para no filtrar la longitud). */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}

/**
 * Monta /admin en la app de Express.
 * @param {import('express').Express} app
 * @param {{
 *   config: ReturnType<typeof adminConfigFromEnv>,
 *   staticDir: string,
 *   getState: (publicIp: string | null) => any,
 *   logBuffer: import('./logBuffer.js').LogBuffer,
 *   setLogConnections: (on: boolean) => void,
 *   now?: () => number
 * }} opts
 */
export function mountAdmin(app, { config, staticDir, getState, logBuffer, setLogConnections, now = Date.now }) {
  const router = express.Router();
  /** token → { expires } */
  const sessions = new Map();
  /** ip → { count, resetAt } */
  const tries = new Map();
  let publicIp = /** @type {string | null} */ (null);
  const loginHtml = fs.readFileSync(path.join(staticDir, 'login.html'), 'utf8');

  router.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'"
    });
    if (!config.enabled) {
      res.status(404).type('text').send('Panel de administración desactivado: define ADMIN_PASSWORD para activarlo.');
      return;
    }
    if (!ipAllowed(req.ip, config.allowedIps)) {
      res.status(403).type('text').send('Acceso no permitido desde esta IP.');
      return;
    }
    next();
  });

  const validSession = (req) => {
    const token = readCookie(req, COOKIE);
    const s = token && sessions.get(token);
    if (!s) return false;
    if (s.expires < now()) {
      sessions.delete(token);
      return false;
    }
    return true;
  };

  // ── Entrar y salir ──────────────────────────────────────────────────────────────────────────────────────
  const sendLogin = (res, error = '') =>
    res.type('html').send(loginHtml.replace('<!--ERROR-->', error ? `<div class="banner error">${error}</div>` : ''));

  router.get('/login', (req, res) => {
    if (validSession(req)) return res.redirect(303, './');
    const msg = { '1': 'Usuario o contraseña incorrectos.', '2': 'Demasiados intentos: espera unos minutos.' }[String(req.query.error)];
    sendLogin(res, msg || '');
  });

  router.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    const ip = req.ip || '';
    const t = tries.get(ip);
    if (t && t.resetAt > now() && t.count >= LOGIN_MAX_TRIES) return res.redirect(303, 'login?error=2');
    const okUser = safeEqual(req.body?.user ?? '', config.user);
    const okPass = safeEqual(req.body?.password ?? '', config.password);
    if (!(okUser && okPass)) {
      const cur = t && t.resetAt > now() ? t : { count: 0, resetAt: now() + LOGIN_WINDOW_MS };
      cur.count++;
      tries.set(ip, cur);
      console.warn(`[admin] intento de acceso fallido desde ${ip}`);
      return res.redirect(303, 'login?error=1');
    }
    tries.delete(ip);
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { expires: now() + config.sessionMs });
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.secure,
      path: '/admin',
      maxAge: config.sessionMs
    });
    console.log(`[admin] sesión iniciada desde ${ip}`);
    res.redirect(303, './');
  });

  router.post('/logout', (req, res) => {
    sessions.delete(readCookie(req, COOKIE));
    res.clearCookie(COOKIE, { path: '/admin' });
    res.redirect(303, 'login');
  });

  // Estilos de la página de entrada (sin sesión)
  router.get('/ui.css', (_req, res) => res.sendFile(path.join(staticDir, 'ui.css')));

  // ── Todo lo demás pide sesión ───────────────────────────────────────────────────────────────────────────
  router.use((req, res, next) => {
    if (validSession(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sesión vencida' });
    res.redirect(303, `${req.baseUrl}/login`);
  });

  // Cambios: solo JSON (un formulario de otra página no puede mandarlo; además la cookie es SameSite=Strict)
  const jsonOnly = (req, res, next) => (req.is('application/json') ? next() : res.status(415).json({ error: 'Se espera JSON' }));
  const json = express.json({ limit: '4kb' });

  router.get('/api/state', (_req, res) => res.json(getState(publicIp)));
  router.get('/api/log', (req, res) => res.json(logBuffer.since(Number(req.query.since) || 0)));
  router.post('/api/logging', jsonOnly, json, (req, res) => {
    if (typeof req.body?.logConnections === 'boolean') setLogConnections(req.body.logConnections);
    res.json({ ok: true });
  });
  router.post('/api/clear-log', jsonOnly, json, (_req, res) => {
    logBuffer.clear();
    res.json({ ok: true });
  });
  router.post('/api/public-ip', jsonOnly, json, async (_req, res) => {
    try {
      const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(6000) });
      const { ip } = await r.json();
      if (typeof ip !== 'string' || !/^[0-9a-f.:]+$/i.test(ip)) throw new Error('respuesta inválida');
      publicIp = ip;
      res.json({ ok: true, ip });
    } catch (err) {
      res.json({ ok: false, error: `No se pudo consultar la IP pública (${err?.message || err}).` });
    }
  });

  router.use(express.static(staticDir, { index: 'index.html' }));

  // /admin sin barra: las rutas relativas del panel (api/…) necesitan /admin/
  // (Express sin enrutado estricto trata /admin y /admin/ igual: se mira la ruta escrita)
  app.get('/admin', (req, res, next) => (req.originalUrl.split('?')[0] === '/admin' ? res.redirect(301, '/admin/') : next()));
  app.use('/admin', router);
  return { sessions };
}
