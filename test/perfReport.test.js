// Diagnóstico de ?perf: frecuencia de la pantalla, resumen legible y el informe que el servidor escribe en su consola
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshRateOf, perfLines } from '../client/js/ui/perfOverlay.js';
import { isLanAddress, sanitizePerfReport, perfReportLine, attachPerfReports, REPORT_MIN_MS } from '../server/perfReport.js';
import { C2S } from '../shared/protocol.js';

const sample = {
  fps: 22, p50: 44.1, p95: 66.7, worst: 120.4, cpuMs: 31.2, cpu95: 48, gpuMs: null, hz: 120, cap: 30, parts: 'dibujo 18.2 · soldados 6.1', calls: 410, tris: 620,
  players: 9, scene: '718×332', canvas: '844×390', css: '844×390', dpr: 3, quality: 'movil', level: '', governor: 'gpu 2/9 cpu 1/5', state: 'ground',
  gpu: 'Adreno (TM) 619', cores: 8, mem: 4, tex: 250, geo: 900, programs: 120, heap: 210, net: 'websocket 50/63 ms', foliage: '12/80'
};

test('frecuencia de la pantalla: la de los fotogramas cortos, aunque muchos se pierdan', () => {
  const gaps = (hz, lost) => Array.from({ length: 120 }, (_, i) => (1000 / hz) * (i % 10 < lost ? 3 : 1) + (i % 3) * 0.2);
  for (const hz of [60, 90, 120, 144, 165]) assert.equal(refreshRateOf(gaps(hz, 7)), hz);
  assert.equal(refreshRateOf([16, 16]), null, 'aún no se sabe');
});

test('el resumen cabe en líneas cortas y dice lo que hace falta', () => {
  const lines = perfLines(sample);
  assert.ok(lines.every((l) => l.length < 110));
  const all = lines.join('\n');
  for (const part of ['22 FPS', 'CPU 31.2', 'GPU sin dato', '120 Hz', '410 llamadas', '620k', '718×332', '×3', 'movil', 'Adreno (TM) 619', 'dibujo 18.2', 'tope 30']) assert.ok(all.includes(part), part);
});

test('informe: solo la red local, campos conocidos y texto limpio para la terminal', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:192.168.1.40', '10.0.0.2', '172.20.1.1', 'fe80::1', 'fd12:3456::1']) assert.ok(isLanAddress(a), a);
  for (const a of ['8.8.8.8', '172.40.1.1', '2001:db8::1', '', undefined]) assert.ok(!isLanAddress(a), String(a));
  const r = sanitizePerfReport({ ...sample, gpu: '\u001b[31mrojo\nfalso [perf] otro', fps: 'x', sobra: 1, parts: 'a'.repeat(5000) });
  assert.equal(r.sobra, undefined);
  assert.equal(r.fps, null);
  assert.ok([...Object.values(r).join("")].every((ch) => ch >= " "), "sin saltos ni secuencias de la terminal");
  assert.equal(r.parts.length, 160);
  assert.equal(sanitizePerfReport('x'), null);
  const line = perfReportLine('Ana', sanitizePerfReport(sample));
  assert.ok(line.includes('22 FPS') && line.includes('Adreno (TM) 619') && !line.includes('\n'));
});

test('el servidor escribe una línea por informe, con límite de ritmo y sin mirar a los de fuera de la red', () => {
  const lines = [];
  let t = 0;
  let onConnection;
  attachPerfReports({ on: (_, fn) => { onConnection = fn; } }, { nameOf: (id) => (id === 's1' ? 'Ana' : undefined), log: (l) => lines.push(l), now: () => t });
  const connect = (id, address) => {
    const handlers = {};
    onConnection({ id, handshake: { address }, data: {}, on: (ev, fn) => { handlers[ev] = fn; } });
    return handlers[C2S.PERF_REPORT];
  };
  const send = connect('s1', '::ffff:192.168.1.40');
  send(sample);
  send(sample);
  t += REPORT_MIN_MS;
  send(sample);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('Ana 192.168.1.40'));
  assert.equal(connect('s2', '8.8.8.8'), undefined);
});
