// App de escritorio (desktop/desktopSettings.js): ajustes que se leen antes de abrir la ventana y opciones de Chromium
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeDesktopSettings, loadDesktopSettings, saveDesktopSettings, chromiumSwitches } from '../desktop/desktopSettings.js';

test('desktop: ajustes inválidos o ausentes vuelven a vsync', () => {
  assert.deepEqual(sanitizeDesktopSettings(null), { fps: 'vsync' });
  assert.deepEqual(sanitizeDesktopSettings({ fps: 'turbo', otra: 1 }), { fps: 'vsync' });
  assert.deepEqual(sanitizeDesktopSettings({ fps: 'unlimited' }), { fps: 'unlimited' });
});

test('desktop: guardar y leer el archivo (corrupto = por defecto)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocora-desktop-'));
  const file = path.join(dir, 'desktop-settings.json');
  assert.deepEqual(loadDesktopSettings(file), { fps: 'vsync' }, 'sin archivo');
  saveDesktopSettings(file, { fps: 'unlimited' });
  assert.deepEqual(loadDesktopSettings(file), { fps: 'unlimited' });
  fs.writeFileSync(file, '{roto');
  assert.deepEqual(loadDesktopSettings(file), { fps: 'vsync' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('desktop: siempre la GPU dedicada; sin vsync solo en modo sin límite', () => {
  const names = (s) => chromiumSwitches(s).map(([n]) => n);
  assert.deepEqual(names({ fps: 'vsync' }), ['force_high_performance_gpu']);
  assert.deepEqual(names({ fps: 'unlimited' }), ['force_high_performance_gpu', 'disable-gpu-vsync', 'disable-frame-rate-limit']);
});
