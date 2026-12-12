// Cliente de escritorio: ajustes (desktop/common/clientSettings.js) y dirección del servidor (serverAddress.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeClientSettings, loadClientSettings, saveClientSettings, chromiumSwitches } from '../desktop/common/clientSettings.js';
import { parseServerAddress, isLocalUrl } from '../desktop/common/serverAddress.js';

test('cliente: ajustes inválidos o ausentes vuelven a vsync y sin último servidor', () => {
  assert.deepEqual(sanitizeClientSettings(null), { fps: 'vsync', lastServer: null });
  assert.deepEqual(sanitizeClientSettings({ fps: 'turbo', lastServer: 'x', otra: 1 }), { fps: 'vsync', lastServer: null });
  assert.deepEqual(sanitizeClientSettings({ fps: 'unlimited', lastServer: { address: ' 10.0.0.5 ', port: 3000 } }), {
    fps: 'unlimited',
    lastServer: { address: '10.0.0.5', port: '' }
  });
});

test('cliente: guardar y leer el archivo (corrupto = por defecto)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocora-cliente-'));
  const file = path.join(dir, 'desktop-settings.json');
  assert.deepEqual(loadClientSettings(file), { fps: 'vsync', lastServer: null }, 'sin archivo');
  saveClientSettings(file, { fps: 'unlimited', lastServer: { address: '192.168.1.20', port: '4000' } });
  assert.deepEqual(loadClientSettings(file), { fps: 'unlimited', lastServer: { address: '192.168.1.20', port: '4000' } });
  fs.writeFileSync(file, '{roto');
  assert.deepEqual(loadClientSettings(file), { fps: 'vsync', lastServer: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cliente: siempre la GPU dedicada; sin vsync solo en modo sin límite', () => {
  const names = (s) => chromiumSwitches(s).map(([n]) => n);
  assert.deepEqual(names({ fps: 'vsync' }), ['force_high_performance_gpu']);
  assert.deepEqual(names({ fps: 'unlimited' }), ['force_high_performance_gpu', 'disable-gpu-vsync', 'disable-frame-rate-limit']);
});

test('dirección: IP de red local, con puerto del campo, por defecto o escrito en la dirección', () => {
  assert.equal(parseServerAddress('192.168.1.20').url, 'http://192.168.1.20:3000/');
  assert.equal(parseServerAddress('192.168.1.20', '4000').url, 'http://192.168.1.20:4000/');
  assert.equal(parseServerAddress(' 192.168.1.20:5000 ', '4000').url, 'http://192.168.1.20:5000/', 'manda el de la dirección');
  assert.equal(parseServerAddress('localhost').url, 'http://localhost:3000/');
});

test('dirección: Internet, DDNS, proxy y túnel', () => {
  assert.equal(parseServerAddress('mi-servidor.ddns.net', '3000').url, 'http://mi-servidor.ddns.net:3000/');
  assert.equal(parseServerAddress('http://203.0.113.7:3000').url, 'http://203.0.113.7:3000/');
  // Con esquema y sin puerto: el del esquema (proxy https en 443)
  assert.equal(parseServerAddress('https://cocora.ejemplo.com').url, 'https://cocora.ejemplo.com/');
  assert.equal(parseServerAddress('https://cocora.ejemplo.com', '8443').url, 'https://cocora.ejemplo.com:8443/');
  assert.equal(parseServerAddress('https://ejemplo.com/cocora').url, 'https://ejemplo.com/cocora/', 'publicado en una subruta');
  assert.equal(parseServerAddress('[::1]', '3000').url, 'http://[::1]:3000/');
});

test('dirección: entradas inválidas con un mensaje claro', () => {
  for (const [addr, port] of [
    ['', ''],
    ['192.168.1.300', ''],
    ['ftp://servidor', ''],
    ['usuario:clave@servidor', ''],
    ['servidor con espacios', ''],
    ['192.168.1.20', 'abc'],
    ['192.168.1.20', '70000']
  ]) {
    const r = parseServerAddress(addr, port);
    assert.equal(r.ok, false, `${addr} ${port}`);
    assert.ok(r.error.length > 10);
  }
});

test('dirección: ¿es este equipo?', () => {
  assert.equal(isLocalUrl('http://localhost:3000/'), true);
  assert.equal(isLocalUrl('http://127.0.0.1:3000/'), true);
  assert.equal(isLocalUrl('http://192.168.1.20:3000/'), false);
});
