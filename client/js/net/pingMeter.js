// client/js/net/pingMeter.js
// Ping del HUD: lo que tarda un mensaje en ir al servidor y volver (C2S.ALIVE, que solo responde). Se enseña la menor de
// las últimas medidas: la respuesta espera a que termine el fotograma en curso, así que cada una lleva de más hasta un
// fotograma (16-33 ms) que no es de la red, y un mensaje suelto que llegó tarde no hace bailar la cifra. Sin respuesta, la cifra sube sola
// con lo que se lleva esperando: un corte se ve al momento. Lógica pura (sin DOM): se prueba en Node.

/** Cada cuánto se mide (ms). El servidor admite 2 por segundo de este mensaje. */
export const PING_EVERY_MS = 2000;
/** Medidas entre las que se elige la menor. */
export const PING_SAMPLES = 3;
/** Espera sin respuesta (ms) a partir de la que se enseña el retraso que se va acumulando, y con la que se da por perdida. */
export const PING_LATE_MS = 800;
export const PING_LOST_MS = 6000;
/** Colores: hasta GOOD va bien, hasta OK se puede jugar, por encima se nota. */
export const PING_GOOD = 60;
export const PING_OK = 130;

/** @param {number} ms */
export function pingLevel(ms) {
  if (ms <= PING_GOOD) return 'good';
  if (ms <= PING_OK) return 'ok';
  return 'bad';
}

/**
 * @param {{ send: (reply: () => void) => boolean, onUpdate: (ms: number | null, level: string) => void, clock?: () => number }} o
 *   send: manda la pregunta y llama a reply al volver (false = sin conexión); onUpdate: null = sin conexión
 */
export function createPingMeter({ send, onUpdate, clock = () => performance.now() }) {
  let sentAt = -Infinity;
  let waiting = 0; // número de la pregunta sin respuesta (0 = ninguna)
  let seq = 0;
  /** @type {number[]} */
  let samples = [];
  const show = (ms) => onUpdate(ms, pingLevel(ms));

  return {
    /** Llamar a menudo (dos veces por segundo basta). */
    tick() {
      const now = clock();
      if (waiting) {
        const late = now - sentAt;
        if (late < PING_LOST_MS) {
          if (late > PING_LATE_MS) show(Math.round(late));
          return;
        }
        waiting = 0;
      }
      if (now - sentAt < PING_EVERY_MS) return;
      const id = ++seq;
      waiting = id;
      sentAt = now;
      const sent = send(() => {
        if (waiting !== id) return; // respuesta de una pregunta ya dada por perdida
        waiting = 0;
        samples.push(clock() - sentAt);
        if (samples.length > PING_SAMPLES) samples.shift();
        show(Math.max(1, Math.round(Math.min(...samples))));
      });
      if (sent) return;
      waiting = 0;
      samples = [];
      onUpdate(null, 'bad');
    }
  };
}
