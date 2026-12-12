// server/logBuffer.js
// Últimas líneas del registro del servidor en memoria, para el panel de administración web (/admin). Envuelve
// console.log/warn/error: lo de siempre sigue saliendo por la salida estándar (stdout/stderr, lo que recogen Docker,
// pm2 o systemd) y además queda aquí con hora y número de secuencia para pedir solo lo nuevo.

import { format } from 'node:util';

export class LogBuffer {
  /** @param {number} [max] líneas que se guardan */
  constructor(max = 500) {
    this.max = max;
    /** @type {Array<{ seq: number, line: string }>} */
    this.lines = [];
    this.seq = 0;
  }

  /** @param {string} text */
  push(text) {
    const time = new Date().toLocaleTimeString('es-CO', { hour12: false });
    for (const part of String(text).split(/\r?\n/)) {
      if (!part.trim()) continue;
      this.lines.push({ seq: ++this.seq, line: `[${time}] ${part}` });
    }
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  /**
   * Líneas posteriores a una secuencia (0 = todas las guardadas).
   * @param {number} since
   */
  since(since = 0) {
    return { seq: this.seq, lines: this.lines.filter((l) => l.seq > since).map((l) => l.line) };
  }

  clear() {
    this.lines.length = 0;
  }

  /** Copia en el búfer todo lo que se escriba con console.log/info/warn/error (sin dejar de escribirlo). */
  captureConsole(target = console) {
    for (const level of ['log', 'info', 'warn', 'error']) {
      const original = target[level].bind(target);
      target[level] = (...args) => {
        original(...args);
        this.push(format(...args));
      };
    }
    return this;
  }
}
