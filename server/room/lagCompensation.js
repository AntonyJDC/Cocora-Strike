// server/room/lagCompensation.js
// Compensación de latencia para los disparos.
// El cliente dibuja a los demás jugadores y a la fauna un poco en el pasado (interpolación de
// snapshots). Para que un disparo acierte donde el tirador VIO al objetivo, el servidor guarda un
// historial corto de posiciones y comprueba el impacto contra la posición en ese instante.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import { hitboxPoseOf } from '../../shared/hitbox.js';

export const MAX_REWIND_MS = 300; // nunca rebobinar más que esto (limita el abuso)
const HISTORY_MS = 1000;

function pushHistory(entity, t) {
  if (!entity.posHistory) entity.posHistory = [];
  const h = entity.posHistory;
  // Vehículos: también su orientación (la caja de la carrocería gira con ellos)
  if (entity.heading !== undefined) {
    h.push({ t, x: entity.x, y: entity.y, z: entity.z, heading: entity.heading, pitch: entity.pitch || 0, roll: entity.roll || 0 });
  } else {
    h.push({
      t, x: entity.x, y: entity.y, z: entity.z, sx: entity.reviveShiftX || 0, sz: entity.reviveShiftZ || 0,
      yaw: entity.yaw || 0, pitch: entity.pitch || 0, pose: entity.weapons ? hitboxPoseOf(entity) : null
    });
  }
  while (h.length > 2 && t - h[0].t > HISTORY_MS) h.shift();
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Pose de un vehículo en el instante t (posición y orientación interpoladas; la actual si no hay historial).
 * @param {any} veh
 * @param {number} t
 * @param {any} out
 */
export function vehiclePoseAt(veh, t, out) {
  out.type = veh.type;
  const h = veh.posHistory;
  let a = null;
  let b = null;
  if (h && h.length && t !== null && t < h[h.length - 1].t) {
    if (t <= h[0].t) a = b = h[0];
    else {
      for (let i = h.length - 1; i > 0; i--) {
        if (h[i - 1].t <= t) {
          a = h[i - 1];
          b = h[i];
          break;
        }
      }
    }
  }
  if (!a) {
    out.x = veh.x;
    out.y = veh.y;
    out.z = veh.z;
    out.heading = veh.heading;
    out.pitch = veh.pitch || 0;
    out.roll = veh.roll || 0;
    return out;
  }
  const k = a === b ? 0 : (t - a.t) / (b.t - a.t || 1);
  out.x = a.x + (b.x - a.x) * k;
  out.y = a.y + (b.y - a.y) * k;
  out.z = a.z + (b.z - a.z) * k;
  out.heading = a.heading + wrap(b.heading - a.heading) * k;
  out.pitch = a.pitch + (b.pitch - a.pitch) * k;
  out.roll = a.roll + (b.roll - a.roll) * k;
  return out;
}

// Posición interpolada de una entidad en el instante t (o la actual si no hay historial). sx, sz: lo que se acerca la
// caja de impacto de quien reanima desde lejos (teams.js updateReviveShift), también rebobinado. yaw, pitch y pose: cómo
// tenía el cuerpo entonces (shared/hitbox.js)
export function positionAt(entity, t) {
  const h = entity.posHistory;
  if (!h || h.length === 0 || t === null || t >= h[h.length - 1].t) {
    return { x: entity.x, y: entity.y, z: entity.z, sx: entity.reviveShiftX || 0, sz: entity.reviveShiftZ || 0 };
  }
  if (t <= h[0].t) return { ...h[0] };
  for (let i = h.length - 1; i > 0; i--) {
    const a = h[i - 1];
    const b = h[i];
    if (a.t <= t) {
      const k = (t - a.t) / (b.t - a.t || 1);
      return {
        x: a.x + (b.x - a.x) * k,
        y: a.y + (b.y - a.y) * k,
        z: a.z + (b.z - a.z) * k,
        sx: (a.sx || 0) + ((b.sx || 0) - (a.sx || 0)) * k,
        sz: (a.sz || 0) + ((b.sz || 0) - (a.sz || 0)) * k,
        yaw: (a.yaw || 0) + wrap((b.yaw || 0) - (a.yaw || 0)) * k,
        pitch: k < 0.5 ? a.pitch : b.pitch,
        pose: k < 0.5 ? a.pose : b.pose
      };
    }
  }
  return { x: entity.x, y: entity.y, z: entity.z, sx: entity.reviveShiftX || 0, sz: entity.reviveShiftZ || 0 };
}

// Instante al que rebobinar un disparo, o null si no corresponde
export function resolveRewindTime(viewTime, now) {
  if (typeof viewTime !== 'number' || !Number.isFinite(viewTime)) return null;
  return Math.max(now - MAX_REWIND_MS, Math.min(now, viewTime));
}

export const lagCompensationMethods = {
  recordPositionHistory(now) {
    for (const p of this.players.values()) {
      if (p.alive && !p.spectating) pushHistory(p, now);
    }
    for (const a of this.wildlife.values()) {
      if (a.alive) pushHistory(a, now);
    }
    if (this.vehicles) for (const v of this.vehicles.values()) if (!v.destroyedAt) pushHistory(v, now);
  }
};
