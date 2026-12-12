// Administración web del servidor (server/adminWeb.js) y registro en memoria (server/logBuffer.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { adminConfigFromEnv, ipAllowed, mountAdmin } from '../server/adminWeb.js';
import { LogBuffer } from '../server/logBuffer.js';

const STATIC_DIR = path.resolve(import.meta.dirname, '..', 'server', 'admin');

test('admin: configuración desde el entorno', () => {
  assert.equal(adminConfigFromEnv({}).enabled, false, 'sin contraseña no hay panel');
  const c = adminConfigFromEnv({ ADMIN_PASSWORD: 'secreta-larga', ADMIN_ALLOWED_IPS: ' 10.0.0.0/8, 203.0.113.7 ', ADMIN_SESSION_HOURS: '2' });
  assert.equal(c.enabled, true);
  assert.equal(c.user, 'admin');
  assert.deepEqual(c.allowedIps, ['10.0.0.0/8', '203.0.113.7']);
  assert.equal(c.sessionMs, 2 * 3600 * 1000);
});

test('admin: IPs y redes permitidas', () => {
  assert.equal(ipAllowed('1.2.3.4', []), true, 'lista vacía = todas');
  assert.equal(ipAllowed('10.20.30.40', ['10.0.0.0/8']), true);
  assert.equal(ipAllowed('::ffff:10.20.30.40', ['10.0.0.0/8']), true, 'IPv4 mapeada');
  assert.equal(ipAllowed('11.0.0.1', ['10.0.0.0/8']), false);
  assert.equal(ipAllowed('192.168.1.77', ['192.168.1.0/24', '203.0.113.7']), true);
  assert.equal(ipAllowed('203.0.113.7', ['203.0.113.7']), true);
  assert.equal(ipAllowed('::1', ['::1']), true);
  assert.equal(ipAllowed('203.0.113.8', ['203.0.113.7', 'basura/xx']), false);
});

test('logBuffer: guarda, pide lo nuevo y limpia', () => {
  const b = new LogBuffer(3);
  b.push('uno');
  b.push('dos\ntres');
  b.push('cuatro');
  const all = b.since(0);
  assert.equal(all.seq, 4);
  assert.deepEqual(all.lines.map((l) => l.replace(/^\[[^\]]+\] /, '')), ['dos', 'tres', 'cuatro'], 'tope de 3 líneas');
  assert.deepEqual(b.since(3).lines.length, 1);
  b.clear();
  assert.equal(b.since(0).lines.length, 0);
  const fake = { log() {}, info() {}, warn() {}, error() {} };
  b.captureConsole(fake);
  fake.warn('aviso %d', 7);
  assert.match(b.since(0).lines[0], /aviso 7$/);
});

/** Servidor de prueba con /admin montado; devuelve una función para hacer peticiones. */
async function withAdmin(env, fn) {
  const app = express();
  const logBuffer = new LogBuffer();
  let logConnections = true;
  mountAdmin(app, {
    config: adminConfigFromEnv(env),
    staticDir: STATIC_DIR,
    logBuffer,
    setLogConnections: (on) => (logConnections = on),
    getState: (publicIp) => ({ mode: 'web', logConnections, publicIp })
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (p, opts = {}) => fetch(base + p, { redirect: 'manual', ...opts });
  try {
    await fn(req, { logBuffer, get logConnections() { return logConnections; } });
  } finally {
    server.close();
  }
}

const login = (req, user, password) =>
  req('/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user, password }).toString()
  });

test('admin: sin ADMIN_PASSWORD el panel no existe', async () => {
  await withAdmin({}, async (req) => {
    assert.equal((await req('/admin/')).status, 404);
    assert.equal((await req('/admin/api/state')).status, 404);
  });
});

test('admin: sin sesión, al login (páginas) o 401 (API)', async () => {
  await withAdmin({ ADMIN_PASSWORD: 'clave-de-prueba' }, async (req) => {
    const page = await req('/admin/');
    assert.equal(page.status, 303);
    assert.equal(page.headers.get('location'), '/admin/login');
    assert.equal((await req('/admin/api/state')).status, 401);
    const loginPage = await req('/admin/login');
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /Contraseña/);
    assert.equal(loginPage.headers.get('x-frame-options'), 'DENY');
    assert.equal((await req('/admin')).status, 301, '/admin sin barra');
  });
});

test('admin: contraseña incorrecta no entra y se limita por IP', async () => {
  await withAdmin({ ADMIN_PASSWORD: 'clave-de-prueba' }, async (req) => {
    const bad = await login(req, 'admin', 'otra');
    assert.equal(bad.status, 303);
    assert.equal(bad.headers.get('location'), 'login?error=1');
    assert.equal(bad.headers.get('set-cookie'), null);
    for (let i = 0; i < 8; i++) await login(req, 'admin', 'otra');
    // Bloqueado: ni la contraseña buena entra hasta que pase la ventana
    const blocked = await login(req, 'admin', 'clave-de-prueba');
    assert.equal(blocked.headers.get('location'), 'login?error=2');
  });
});

test('admin: con sesión ve el estado, cambia el registro y sale', async () => {
  await withAdmin({ ADMIN_PASSWORD: 'clave-de-prueba', ADMIN_USER: 'dairo' }, async (req, ctx) => {
    const ok = await login(req, 'dairo', 'clave-de-prueba');
    assert.equal(ok.status, 303);
    const cookie = ok.headers.get('set-cookie');
    assert.match(cookie, /cocora_admin=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    const auth = { headers: { Cookie: cookie.split(';')[0] } };

    const state = await req('/admin/api/state', auth);
    assert.equal(state.status, 200);
    assert.equal((await state.json()).mode, 'web');
    assert.equal((await req('/admin/', auth)).status, 200, 'el panel');

    ctx.logBuffer.push('hola');
    const log = await (await req('/admin/api/log?since=0', auth)).json();
    assert.ok(log.lines.some((l) => l.endsWith('hola')));

    // Cambios solo con JSON (un formulario de otra página no puede)
    const form = await req('/admin/api/logging', { method: 'POST', headers: { ...auth.headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'logConnections=false' });
    assert.equal(form.status, 415);
    const set = await req('/admin/api/logging', { method: 'POST', headers: { ...auth.headers, 'Content-Type': 'application/json' }, body: '{"logConnections":false}' });
    assert.equal(set.status, 200);
    assert.equal(ctx.logConnections, false);

    const out = await req('/admin/logout', { method: 'POST', ...auth });
    assert.equal(out.status, 303);
    assert.equal((await req('/admin/api/state', auth)).status, 401, 'la sesión ya no vale');
  });
});

test('admin: IP fuera de la lista permitida', async () => {
  await withAdmin({ ADMIN_PASSWORD: 'clave-de-prueba', ADMIN_ALLOWED_IPS: '10.0.0.0/8' }, async (req) => {
    assert.equal((await req('/admin/login')).status, 403);
  });
});
