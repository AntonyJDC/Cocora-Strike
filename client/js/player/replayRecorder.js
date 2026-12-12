// client/js/player/replayRecorder.js
// Grabadora de los últimos segundos de cada jugador para la repetición al morir (killcam.js). Sin three: se prueba
// con node (test/killcam.test.js).
// Guarda, a ritmo acotado, lo que se dibujó de cada avatar (posición, giro y los datos con que se animó) en un anillo
// por jugador con objetos reutilizados, y los disparos con su instante. Los tiempos son de performance.now() (ms) del
// fotograma dibujado, así repetición y disparos van en la misma escala.

/** Segundos antes de la muerte que se repiten. */
export const KILLCAM_LEAD_S = 10;
/** Segundos de historia por jugador: se sigue grabando mientras se ve la pantalla de eliminado y la repetición (con su
 * cámara lenta), así que hace falta margen sobre KILLCAM_LEAD_S para que no se pise lo que aún no se ha visto. */
export const REPLAY_HISTORY_S = 22;
/** Fotogramas por segundo que se guardan como mucho (la repetición interpola entre ellos). */
export const REPLAY_HZ = 30;

const SLOTS = Math.ceil(REPLAY_HISTORY_S * REPLAY_HZ) + 4;
const MIN_GAP_MS = 1000 / REPLAY_HZ - 2;

function makeFrame() {
  return {
    t: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, phase: 0, speed: 0,
    look: 0, // hacia dónde mira (en un vehículo no es hacia donde está girado el cuerpo, yaw)
    state: null, mode: null, equipped: 'fists', sliding: false, crouch: false, healing: false, ads: false, shield: 0,
    // Vehículos: alabeo, dirección y rotor; y en los jugadores, en qué vehículo y asiento van
    roll: 0, steer: 0, rotor: 0, veh: null, seat: -1
  };
}

function lerpAngle(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

export function createReplayRecorder() {
  /** @type {Map<string, { frames: ReturnType<typeof makeFrame>[], head: number, count: number, info: object }>} */
  const tracks = new Map();
  /** Disparos recientes: { t, shooterId, origin, endPoint, weapon, hitPlayer } */
  const shots = [];
  /** Otros sucesos recientes (explosiones): { t, kind, data } */
  const events = [];

  function track(id) {
    let tr = tracks.get(id);
    if (!tr) {
      tr = { frames: [], head: 0, count: 0, info: {} };
      tracks.set(id, tr);
    }
    return tr;
  }

  /** i-ésimo fotograma guardado, del más viejo (0) al más nuevo (count - 1). */
  function at(tr, i) {
    return tr.frames[(tr.head - tr.count + i + SLOTS) % SLOTS];
  }

  return {
    /**
     * Guarda un fotograma (se ignora si el anterior es de hace menos de 1/REPLAY_HZ s).
     * @param {string} id
     * @param {number} t ms
     * @param {Partial<ReturnType<typeof makeFrame>>} f
     * @param {object} [info] nombre, personaje, color y apariencias (para crear su doble en la repetición)
     */
    record(id, t, f, info) {
      const tr = track(id);
      if (info) tr.info = info;
      if (tr.count > 0 && t - at(tr, tr.count - 1).t < MIN_GAP_MS) return;
      let slot = tr.frames[tr.head];
      if (!slot) slot = tr.frames[tr.head] = makeFrame();
      slot.t = t;
      slot.x = f.x ?? 0;
      slot.y = f.y ?? 0;
      slot.z = f.z ?? 0;
      slot.yaw = f.yaw ?? 0;
      slot.pitch = f.pitch ?? 0;
      slot.look = f.look ?? slot.yaw;
      slot.phase = f.phase ?? 0;
      slot.speed = f.speed ?? 0;
      slot.state = f.state ?? null;
      slot.mode = f.mode ?? null;
      slot.equipped = f.equipped ?? 'fists';
      slot.sliding = Boolean(f.sliding);
      slot.crouch = Boolean(f.crouch);
      slot.healing = Boolean(f.healing);
      slot.ads = Boolean(f.ads);
      slot.shield = f.shield ?? 0;
      slot.roll = f.roll ?? 0;
      slot.steer = f.steer ?? 0;
      slot.rotor = f.rotor ?? 0;
      slot.veh = f.veh ?? null;
      slot.seat = f.seat ?? -1;
      tr.head = (tr.head + 1) % SLOTS;
      tr.count = Math.min(SLOTS, tr.count + 1);
      // Además de por número, por tiempo (a pocos FPS el anillo abarcaría demasiado)
      const cutoff = t - REPLAY_HISTORY_S * 1000;
      while (tr.count > 1 && at(tr, 0).t < cutoff) tr.count--;
    },

    /** Un disparo (con su instante ya pasado a la escala de lo dibujado). */
    recordShot(t, shot) {
      shots.push({ t, ...shot });
      const cutoff = t - REPLAY_HISTORY_S * 1000;
      while (shots.length && shots[0].t < cutoff) shots.shift();
      if (shots.length > 1200) shots.splice(0, shots.length - 1200);
    },

    /** Un suceso (p. ej. una explosión), con su instante en la escala de lo dibujado. */
    recordEvent(t, ev) {
      events.push({ t, ...ev });
      const cutoff = t - REPLAY_HISTORY_S * 1000;
      while (events.length && events[0].t < cutoff) events.shift();
      if (events.length > 200) events.splice(0, events.length - 200);
    },

    /** Sucesos con t0 < t <= t1 (en orden). */
    eventsBetween(t0, t1, out = []) {
      out.length = 0;
      for (const e of events) if (e.t > t0 && e.t <= t1) out.push(e);
      return out;
    },

    /** Olvida las pistas que ya no se mueven desde hace más que el historial (proyectiles que estallaron, etc.). */
    prune(now) {
      const cutoff = now - REPLAY_HISTORY_S * 1000;
      for (const [id, tr] of tracks) if (tr.count === 0 || at(tr, tr.count - 1).t < cutoff) tracks.delete(id);
    },

    /** Datos del jugador (para crear su doble) o null si no hay grabación. */
    info(id) {
      return tracks.get(id)?.info ?? null;
    },

    /** [primer, último] instante grabado del jugador, o null. */
    range(id) {
      const tr = tracks.get(id);
      if (!tr || tr.count === 0) return null;
      return [at(tr, 0).t, at(tr, tr.count - 1).t];
    },

    /**
     * Pose interpolada en el instante t (antes del primero o después del último, se queda en ese extremo).
     * Lo continuo (posición, giro, mirada, fase de paso, velocidad) se interpola; lo discreto es el del más viejo.
     * @returns {boolean} false si no hay grabación de ese jugador
     */
    sample(id, t, out) {
      const tr = tracks.get(id);
      if (!tr || tr.count === 0) return false;
      let a = at(tr, 0);
      let b = a;
      if (t >= at(tr, tr.count - 1).t) {
        a = b = at(tr, tr.count - 1);
      } else if (t > a.t) {
        let lo = 0;
        let hi = tr.count - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (at(tr, mid).t <= t) lo = mid;
          else hi = mid;
        }
        a = at(tr, lo);
        b = at(tr, hi);
      }
      const span = b.t - a.t;
      const k = span > 1e-6 ? Math.min(1, Math.max(0, (t - a.t) / span)) : 0;
      // Un salto grande (teletransporte, subir a un vehículo) no se interpola
      const jump = Math.hypot(b.x - a.x, b.z - a.z) > 20;
      const kk = jump ? 0 : k;
      out.t = t;
      out.x = a.x + (b.x - a.x) * kk;
      out.y = a.y + (b.y - a.y) * kk;
      out.z = a.z + (b.z - a.z) * kk;
      out.yaw = lerpAngle(a.yaw, b.yaw, kk);
      out.pitch = a.pitch + (b.pitch - a.pitch) * kk;
      out.look = lerpAngle(a.look, b.look, kk);
      out.phase = a.phase + (b.phase - a.phase) * kk;
      out.speed = a.speed + (b.speed - a.speed) * kk;
      out.state = a.state;
      out.mode = a.mode;
      out.equipped = a.equipped;
      out.sliding = a.sliding;
      out.crouch = a.crouch;
      out.healing = a.healing;
      out.ads = a.ads;
      out.shield = a.shield;
      out.roll = a.roll + (b.roll - a.roll) * kk;
      out.steer = a.steer + (b.steer - a.steer) * kk;
      out.rotor = a.rotor + (b.rotor - a.rotor) * kk;
      out.veh = a.veh;
      out.seat = a.seat;
      return true;
    },

    /** Disparos con t0 < t <= t1 (en orden). */
    shotsBetween(t0, t1, out = []) {
      out.length = 0;
      for (const s of shots) if (s.t > t0 && s.t <= t1) out.push(s);
      return out;
    },

    /** Ids grabados que empiezan por `prefix` (p. ej. 'veh:'). */
    idsWithPrefix(prefix) {
      const out = [];
      for (const id of tracks.keys()) if (id.startsWith(prefix)) out.push(id);
      return out;
    },

    /** Quita a un jugador que se fue. */
    forget(id) {
      tracks.delete(id);
    },

    clear() {
      tracks.clear();
      shots.length = 0;
      events.length = 0;
    },

    /** Fotograma vacío para usar con sample(). */
    makeFrame
  };
}

/**
 * Línea de tiempo de la repetición: los KILLCAM_LEAD_S segundos antes de la muerte a velocidad normal, cámara lenta
 * en el disparo que mata y un remate corto.
 * @param {number} tDeath ms (instante dibujado de la muerte)
 * @param {number} firstT ms (lo más viejo grabado de los dos)
 */
export function killcamTimeline(tDeath, firstT) {
  const SLOW_FROM_MS = 350; // cámara lenta desde este tiempo antes de la muerte...
  const SLOW_TO_MS = 300; // ...hasta este tiempo después
  const TAIL_MS = 900; // remate tras la muerte
  const start = Math.max(firstT, tDeath - KILLCAM_LEAD_S * 1000);
  const slowFrom = tDeath - SLOW_FROM_MS;
  const slowTo = tDeath + SLOW_TO_MS;
  const end = tDeath + TAIL_MS;
  return {
    start,
    end,
    tDeath,
    slowFrom,
    slowTo,
    /** Velocidad de la repetición en el instante rt (1 = tiempo real). */
    speedAt(rt) {
      if (rt < slowFrom - 200) return 1;
      if (rt < slowFrom) return 1 - 0.65 * ((rt - (slowFrom - 200)) / 200); // frenada suave
      if (rt < slowTo) return 0.35;
      return 0.7;
    },
    /** Tramo actual: 'lead' (antes), 'slow' (el disparo) o 'tail' (el remate). */
    phaseAt(rt) {
      if (rt < slowFrom) return 'lead';
      if (rt < slowTo) return 'slow';
      return 'tail';
    }
  };
}

/** Cuánto antes y después de un disparo la vista se ajusta a su trayectoria (ms). */
const AIM_SNAP_MS = 280;

/**
 * Hacia dónde mira quien te eliminó en el instante rt. Cerca de un disparo suyo la vista se alinea con la bala (los
 * bots no graban la inclinación y así el que mata siempre apunta a donde dio).
 * @param {number} look rad, mirada grabada
 * @param {number} pitch rad, inclinación grabada
 * @param {{x:number,y:number,z:number}} eye sus ojos
 * @param {{ t: number, endPoint?: {x:number,y:number,z:number} }[]} shots sus disparos
 * @param {number} rt ms
 * @param {{ yaw: number, pitch: number }} out
 */
export function povAim(look, pitch, eye, shots, rt, out) {
  out.yaw = look;
  out.pitch = pitch;
  let shot = null;
  let gap = AIM_SNAP_MS;
  for (const s of shots) {
    const d = Math.abs(s.t - rt);
    if (s.endPoint && d < gap) {
      gap = d;
      shot = s;
    }
  }
  if (!shot) return out;
  const dx = shot.endPoint.x - eye.x;
  const dy = shot.endPoint.y - eye.y;
  const dz = shot.endPoint.z - eye.z;
  const flat = Math.hypot(dx, dz);
  if (flat < 0.5) return out;
  const k = Math.min(1, (1 - gap / AIM_SNAP_MS) * 1.6); // pegada a la bala en el instante del disparo
  out.yaw = lerpAngle(look, Math.atan2(dx, dz), k);
  out.pitch = pitch + (Math.atan2(dy, flat) - pitch) * k;
  return out;
}
