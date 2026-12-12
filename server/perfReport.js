// server/perfReport.js
// Números de rendimiento que mandan los clientes abiertos con ?perf (client/js/ui/perfOverlay.js): una línea por cliente en la
// consola del servidor, para leer los de un teléfono sin cables. Nada de esto ocurre sin ?perf. Solo desde la red local, con
// los campos conocidos, textos cortos y limpios (van a una terminal) y un informe cada REPORT_MIN_MS por conexión.

import { C2S } from '../shared/protocol.js';

export const REPORT_MIN_MS = 1500;
const NUMBERS = ['fps', 'p50', 'p95', 'worst', 'cpuMs', 'cpu95', 'gpuMs', 'hz', 'cap', 'calls', 'tris', 'players', 'dpr', 'cores', 'mem', 'tex', 'geo', 'programs', 'heap'];
const TEXTS = { parts: 160, scene: 24, canvas: 24, css: 24, quality: 16, level: 24, governor: 60, state: 24, gpu: 60, net: 40, foliage: 16 };

/** ¿Dirección de la propia máquina o de la red local? (IPv4 privadas, enlace local e IPv6 equivalentes) */
export function isLanAddress(address) {
  const a = String(address || '').replace(/^::ffff:/i, '');
  if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(a)) return true;
  const m = /^172\.(\d{1,3})\./.exec(a);
  if (m) return Number(m[1]) >= 16 && Number(m[1]) <= 31;
  return a === '::1' || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe[89ab][0-9a-f]:/i.test(a);
}

/** Solo los campos conocidos; texto imprimible y recortado (nada de saltos de línea ni secuencias de la terminal). */
export function sanitizePerfReport(p) {
  if (p === null || typeof p !== 'object' || Array.isArray(p)) return null;
  const out = {};
  for (const k of NUMBERS) out[k] = typeof p[k] === 'number' && Number.isFinite(p[k]) ? Math.round(Math.max(-1, Math.min(1e7, p[k])) * 10) / 10 : null;
  for (const [k, max] of Object.entries(TEXTS)) {
    out[k] = typeof p[k] === 'string' ? p[k].slice(0, max).replace(/[^\p{L}\p{N} .,:;()/×·%+*\-_[\]]/gu, '?') : '';
  }
  return out;
}

/** Una línea para la consola. */
export function perfReportLine(who, r) {
  const v = (x) => (x === null ? '?' : x);
  return `[perf] ${who} · ${v(r.fps)} FPS (${v(r.p50)}/${v(r.p95)} ms, peor ${v(r.worst)}) · CPU ${v(r.cpuMs)}/${v(r.cpu95)} · GPU ${v(r.gpuMs)} · ${v(r.hz)} Hz${r.cap ? ` tope ${r.cap}` : ''}` +
    ` · ${v(r.calls)} llamadas ${v(r.tris)}k tri ${v(r.players)} jug · escena ${r.scene} lienzo ${r.canvas} pantalla ${r.css} ×${v(r.dpr)}` +
    ` · ${r.quality}${r.level ? ` ${r.level}` : ''} gob ${r.governor} · ${r.gpu} ${v(r.cores)}n ${v(r.mem)}GB · tex ${v(r.tex)} js ${v(r.heap)}MB · red ${r.net} · ${r.state} · en: ${r.parts}`;
}

/**
 * @param {{ on: Function }} io servidor de Socket.IO
 * @param {{ nameOf?: (socketId: string) => string | undefined, log?: (line: string) => void, now?: () => number }} [opts]
 */
export function attachPerfReports(io, { nameOf = () => undefined, log = console.log, now = Date.now } = {}) {
  io.on('connection', (socket) => {
    const address = String(socket.handshake?.address || '').replace(/^::ffff:/i, '');
    if (!isLanAddress(address)) return;
    let lastAt = -Infinity;
    socket.on(C2S.PERF_REPORT, (raw) => {
      const t = now();
      if (t - lastAt < REPORT_MIN_MS) return;
      lastAt = t;
      const r = sanitizePerfReport(raw);
      if (!r) return;
      const name = String(nameOf(socket.data?.playerId || socket.id) || 'sin nombre').replace(/[^\p{L}\p{N} _.-]/gu, '?').slice(0, 20);
      log(perfReportLine(`${new Date(t).toTimeString().slice(0, 8)} ${name} ${address}`, r));
    });
  });
}
