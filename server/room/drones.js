// server/room/drones.js
// Drones del evento de Navidad (shared/drones.js): Atlas X1 (reconocimiento, se estrella contra casas y personajes) y
// Halcón MQ-X (órbita con láser, misiles y bombas). Inventario de drones de cada jugador, despliegue, control remoto,
// vuelo, choques, daño, derribo y bono por baja.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import { PLAYER_STATE, raycastVoxels, EXPLOSIVES } from '../../shared/mapData.js';
import { S2C, quantize } from '../../shared/protocol.js';
import { claymoreDamageFactor } from '../../shared/placedExplosives.js';
import { bodyXZ } from '../../shared/revive.js';

const _body = { x: 0, z: 0 };
import {
  DRONE_TYPES,
  DRONE_KILL_BONUS_TEST,
  HALCON_WEAPONS,
  halconAmmo,
  stepAtlasFlight,
  droneSphereHit,
  halconOrbitPose
} from '../../shared/drones.js';

/** El Atlas sigue el último mando hasta este tiempo sin mensajes nuevos (ms); luego se queda flotando. */
const INPUT_STALE_MS = 400;
/** Choque contra un personaje: distancia horizontal al eje del cuerpo (m) y alto del cuerpo (m). */
const PLAYER_HIT_RADIUS = 0.75;
const PLAYER_HIT_HEIGHT = 1.9;

const _pose = { x: 0, y: 0, z: 0, yaw: 0 };

export const dronesMethods = {
  resetDrones() {
    this.drones = new Map();
    this.nextDroneId = 1;
    this._dronesWereActive = false;
    for (const p of this.players.values()) {
      p.droneItems = { atlas: 0, halcon: 0 };
      p.droneControl = null;
    }
  },

  /** Inventario de drones del jugador (para su panel y las teclas J / K). */
  sendDroneItems(p, message = null) {
    if (!p || p.isBot) return;
    const active = {};
    for (const d of this.drones?.values() || []) if (d.owner === p.id) active[d.type] = d.id;
    this.io.to(p.id).emit(S2C.DRONE_ITEMS, { items: { ...p.droneItems }, active, control: p.droneControl, message });
  },

  /** Da un dron al jugador (uno de cada tipo guardado). Devuelve false si ya lo tenía. */
  grantDroneItem(p, type, message = null) {
    if (!p || p.isBot || !DRONE_TYPES[type]) return false;
    p.droneItems ??= { atlas: 0, halcon: 0 };
    if (p.droneItems[type] >= 1) return false;
    p.droneItems[type] = 1;
    this.sendDroneItems(p, message);
    return true;
  },

  /** Bono por baja (modo TEST: cada baja da el Halcón si no tiene uno guardado ni en el aire). */
  onDroneKillBonus(killer) {
    if (!DRONE_KILL_BONUS_TEST || !killer || killer.isBot) return;
    if (this.activeDroneOf(killer, 'halcon')) return;
    this.grantDroneItem(killer, 'halcon', 'BONO (modo TEST): ¡Halcón MQ-X desbloqueado! Estás listo para ver su potencia · pulsa K para activarlo');
  },

  activeDroneOf(p, type) {
    for (const d of this.drones?.values() || []) if (d.owner === p.id && d.type === type) return d;
    return null;
  },

  /** J (Atlas) / K (Halcón): sin dron en el aire lo despliega (si lo tiene); con él en el aire, entra o sale de su cámara. */
  handleDroneUse(socketId, type) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || !DRONE_TYPES[type] || !this.drones) return;
    const active = this.activeDroneOf(p, type);
    if (active) {
      p.droneControl = p.droneControl === active.id ? null : active.id;
      this.sendDroneItems(p);
      return;
    }
    if (p.state !== PLAYER_STATE.GROUND || !(p.droneItems?.[type] >= 1)) return;
    p.droneItems[type] = 0;
    const d = type === 'atlas' ? this.spawnAtlas(p) : this.spawnHalcon(p);
    p.droneControl = d.id;
    if (p.emote || p.emotePending) this.stopEmote?.(p); // manejar el dron corta el baile (y el pedido)
    this.sendDroneItems(p, type === 'atlas'
      ? 'Atlas X1 en el aire · W/A/S/D, Espacio sube, C baja · choca contra casas o enemigos para explotarlo · J vuelve a tu personaje'
      : 'Halcón MQ-X en órbita · apunta con el láser, clic dispara, 1/2/3 cambia de arma · K vuelve a tu personaje');
  },

  spawnAtlas(p) {
    const yaw = Number(p.yaw) || 0;
    const id = `drone_${this.nextDroneId++}`;
    const d = {
      id,
      type: 'atlas',
      owner: p.id,
      x: p.x + Math.sin(yaw) * 1.2,
      y: p.y + 1.8,
      z: p.z + Math.cos(yaw) * 1.2,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw,
      pitch: -0.2,
      hp: DRONE_TYPES.atlas.hp,
      input: null,
      inputAt: 0
    };
    this.drones.set(id, d);
    return d;
  },

  spawnHalcon(p) {
    const spec = DRONE_TYPES.halcon;
    // La órbita gira alrededor de donde se activó, a `altitude` sobre lo más alto bajo el círculo
    let top = p.y;
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      for (const r of [0, spec.orbitRadius * 0.5, spec.orbitRadius]) {
        top = Math.max(top, this.map.getTerrainHeightAt(p.x + Math.cos(a) * r, p.z + Math.sin(a) * r));
      }
    }
    const id = `drone_${this.nextDroneId++}`;
    const ang = Math.random() * Math.PI * 2;
    const d = {
      id,
      type: 'halcon',
      owner: p.id,
      cx: p.x,
      cz: p.z,
      altY: top + spec.altitude,
      ang,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      pitch: -0.9,
      aimYaw: 0,
      aimPitch: -0.9,
      hp: spec.hp,
      ammo: halconAmmo(),
      fired: [],
      nextShotAt: 0,
      leavingAt: 0
    };
    halconOrbitPose(d.cx, d.cz, d.altY, d.ang, _pose);
    Object.assign(d, { x: _pose.x, y: _pose.y, z: _pose.z, yaw: _pose.yaw });
    this.drones.set(id, d);
    return d;
  },

  /** Mando del Atlas (movimiento) o puntería del Halcón (yaw / pitch de la cámara). */
  handleDroneInput(socketId, data) {
    const p = this.players.get(socketId);
    const d = p?.droneControl ? this.drones?.get(p.droneControl) : null;
    if (!d || d.owner !== p.id) return;
    if (d.type === 'atlas') {
      d.input = { mx: data.mx, mz: data.mz, up: data.up, yaw: data.yaw, pitch: data.pitch };
      d.inputAt = Date.now();
    } else {
      d.aimYaw = data.yaw;
      d.aimPitch = Math.max(-1.55, Math.min(0.2, data.pitch));
    }
  },

  /** Halcón: dispara el arma elegida hacia donde apunta el láser (`dir`, desde la cámara del Halcón). */
  handleDroneFire(socketId, data) {
    const p = this.players.get(socketId);
    const d = p?.droneControl ? this.drones?.get(p.droneControl) : null;
    if (!d || d.type !== 'halcon' || d.owner !== p.id || d.leavingAt) return;
    const w = HALCON_WEAPONS[data.weapon];
    const now = Date.now();
    if (!w || !(d.ammo[data.weapon] > 0) || now < d.nextShotAt) return;
    const dir = data.dir;
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const n = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
    if (n.y > -0.05) return; // el láser marca el suelo, no el cielo
    const origin = { x: d.x, y: d.y - 1.2, z: d.z };
    const range = DRONE_TYPES.halcon.laserRange;
    const hit = raycastVoxels(this.map, origin, n, range);
    const aim = hit.hit ? hit.point : { x: origin.x + n.x * range, y: origin.y + n.y * range, z: origin.z + n.z * range };
    const part = w.parts[w.count - d.ammo[data.weapon]];
    d.ammo[data.weapon] -= 1;
    if (part) d.fired.push(part);
    d.nextShotAt = now + w.cooldownMs;
    // Sale de debajo del ala (las bombas caen primero; el misil sale disparado hacia el punto)
    const cfg = EXPLOSIVES[w.projectile];
    const s = data.weapon === 'missile' ? cfg.speed * 0.6 : 12;
    const fx = Math.sin(d.yaw);
    const fz = Math.cos(d.yaw);
    const pr = this.spawnProjectile(w.projectile, p, origin.x, origin.y, origin.z, fx * s, data.weapon === 'missile' ? -4 : -10, fz * s, now, 0);
    Object.assign(pr, { guided: true, guideStage: 'dive', tx: aim.x, ty: aim.y, tz: aim.z, startX: origin.x, startZ: origin.z, apexY: origin.y });
    this.io.emit(S2C.DRONE_FIRED, { droneId: d.id, weapon: data.weapon, x: quantize(aim.x, 1), y: quantize(aim.y, 1), z: quantize(aim.z, 1) });
    // Sin armas: se despide
    if (d.ammo.missile + d.ammo.gbu + d.ammo.bt500 === 0) {
      d.leavingAt = now + DRONE_TYPES.halcon.leaveSec * 1000;
      this.sendDroneItems(p, 'El Halcón gastó todas sus armas y se retira');
    }
  },

  updateDrones(dt, now) {
    if (!this.drones) return;
    for (const d of [...this.drones.values()]) {
      const owner = this.players.get(d.owner);
      if (!owner || !owner.alive) {
        this.destroyDrone(d, null, 'owner');
        continue;
      }
      if (d.type === 'atlas') this.stepAtlas(d, owner, dt, now);
      else this.stepHalcon(d, owner, dt);
    }
    if (this.drones.size || this._dronesWereActive) {
      this.io.emit(S2C.DRONES, { drones: this.serializeDrones() });
      this._dronesWereActive = this.drones.size > 0;
    }
  },

  stepAtlas(d, owner, dt, now) {
    const spec = DRONE_TYPES.atlas;
    const controlled = owner.droneControl === d.id && Date.now() - d.inputAt < INPUT_STALE_MS;
    const px = d.x;
    const py = d.y;
    const pz = d.z;
    stepAtlasFlight(d, controlled ? d.input : null, dt);
    // Alcance y techo: no se aleja más de maxRange de quien lo maneja ni sube más de maxAltitude
    const dx = d.x - owner.x;
    const dz = d.z - owner.z;
    const dist = Math.hypot(dx, dz);
    if (dist > spec.maxRange) {
      d.x = owner.x + (dx / dist) * spec.maxRange;
      d.z = owner.z + (dz / dist) * spec.maxRange;
    }
    const ceiling = this.map.getTerrainHeightAt(d.x, d.z) + spec.maxAltitude;
    if (d.y > ceiling) {
      d.y = ceiling;
      d.vy = Math.min(0, d.vy);
    }
    const speed = Math.hypot(d.vx, d.vy, d.vz);
    // Contra un personaje (que no sea su dueño): lo golpea y explota
    for (const t of this.players.values()) {
      if (t.id === d.owner || !t.alive || t.state === PLAYER_STATE.PLANE || t.spectating) continue;
      // (el cuerpo, acercado si reanima desde lejos: shared/revive.js bodyXZ)
      bodyXZ(t, _body);
      if (Math.hypot(_body.x - d.x, _body.z - d.z) > PLAYER_HIT_RADIUS + spec.radius) continue;
      if (d.y < t.y - spec.radius || d.y > t.y + PLAYER_HIT_HEIGHT + spec.radius) continue;
      if (speed >= spec.crashSpeed * 0.6) {
        this.damagePlayer(t, spec.crashPlayerDamage, owner, 'drone', false, { x: d.x, y: d.y, z: d.z });
        this.crashDrone(d, owner, now);
        return;
      }
    }
    const hit = droneSphereHit(this.map, d.x, d.y, d.z, spec.radius);
    if (!hit) return;
    if (speed >= spec.crashSpeed) {
      // Choque fuerte: explota ahí (la onda rompe la casa contra la que se estrelló)
      this.crashDrone(d, owner, now);
      return;
    }
    // Choque suave: se queda donde estaba (contra el suelo, apoyado encima)
    if (hit.kind === 'terrain') {
      d.y = hit.ground + spec.radius;
      d.vy = Math.max(0, d.vy);
    } else {
      d.x = px;
      d.y = py;
      d.z = pz;
      d.vx = d.vy = d.vz = 0;
    }
  },

  /** El Atlas se estrella: explosión pequeña (daña casas, puertas, ventanas y personajes cercanos) y se pierde. */
  crashDrone(d, owner, now) {
    const blast = DRONE_TYPES.atlas.crashBlast;
    const cfg = { kind: 'frag', radius: blast.radius, damage: blast.damage };
    this.io.emit(S2C.EXPLOSION, { id: `drone_${d.id}`, type: 'drone', kind: 'frag', x: quantize(d.x, 2), y: quantize(d.y, 2), z: quantize(d.z, 2), r: blast.radius });
    this.applyBlast(d.x, d.y, d.z, cfg, owner, now);
    this.destroyDrone(d, null, 'crash');
  },

  stepHalcon(d, owner, dt) {
    const spec = DRONE_TYPES.halcon;
    if (d.leavingAt) {
      // Se va en línea recta y desaparece
      d.x += Math.sin(d.yaw) * spec.speed * 1.4 * dt;
      d.z += Math.cos(d.yaw) * spec.speed * 1.4 * dt;
      d.y += 4 * dt;
      if (Date.now() >= d.leavingAt) this.destroyDrone(d, null, 'left');
      return;
    }
    d.ang += (spec.speed / spec.orbitRadius) * dt;
    halconOrbitPose(d.cx, d.cz, d.altY, d.ang, _pose);
    // Velocidad (la usa el Javelin para adelantarse al blanco)
    d.vx = (_pose.x - d.x) / dt;
    d.vy = 0;
    d.vz = (_pose.z - d.z) / dt;
    d.x = _pose.x;
    d.y = _pose.y;
    d.z = _pose.z;
    d.yaw = _pose.yaw;
  },

  /** Daño a un dron (balas o explosiones). */
  damageDrone(d, dmg, attackerId = null) {
    if (!this.drones?.has(d.id) || !(dmg > 0)) return;
    d.hp -= dmg;
    if (d.hp <= 0) this.destroyDrone(d, attackerId, 'shot');
  },

  /** Quita el dron del aire y se lo avisa a su dueño (`reason`: shot, crash, owner, left). */
  destroyDrone(d, attackerId, reason) {
    if (!this.drones?.delete(d.id)) return;
    const owner = this.players.get(d.owner);
    if (owner && owner.droneControl === d.id) owner.droneControl = null;
    this.io.emit(S2C.DRONE_DESTROYED, { droneId: d.id, type: d.type, reason, x: quantize(d.x, 2), y: quantize(d.y, 2), z: quantize(d.z, 2) });
    const name = DRONE_TYPES[d.type].name;
    const attacker = attackerId ? this.players.get(attackerId) : null;
    const msg =
      reason === 'shot'
        ? `${attacker ? `${attacker.name} derribó` : 'Derribaron'} tu ${name}`
        : reason === 'crash'
        ? `Tu ${name} se estrelló`
        : null;
    if (owner) this.sendDroneItems(owner, msg);
  },

  /**
   * Onda expansiva sobre los drones (applyBlast). yaw (Claymore): el mismo cono delante y rebufo cerca que a los
   * jugadores (claymoreDamageFactor); un dron detrás o a un lado, lejos, no recibe nada.
   */
  blastDrones(x, y, z, cfg, owner, yaw = null) {
    for (const d of [...(this.drones?.values() || [])]) {
      const dist = Math.max(0, Math.hypot(d.x - x, d.y - y, d.z - z) - DRONE_TYPES[d.type].radius);
      if (dist > cfg.radius) continue;
      const k = yaw === null ? 1 - 0.8 * (dist / cfg.radius) : claymoreDamageFactor(cfg, yaw, d.x - x, d.z - z, dist);
      if (k > 0) this.damageDrone(d, cfg.damage * k, owner ? owner.id : null);
    }
  },

  /** Rayo de bala contra los drones (esferas). Devuelve { drone, dist, point } o null. */
  rayHitsDrone(origin, dir, maxDist, shooterId) {
    let best = null;
    for (const d of this.drones?.values() || []) {
      if (d.owner === shooterId) continue;
      const r = DRONE_TYPES[d.type].radius;
      const ox = origin.x - d.x;
      const oy = origin.y - d.y;
      const oz = origin.z - d.z;
      const b = ox * dir.x + oy * dir.y + oz * dir.z;
      const c = ox * ox + oy * oy + oz * oz - r * r;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t < 0 || t > maxDist || (best && t >= best.dist)) continue;
      best = { drone: d, dist: t, point: { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t } };
    }
    return best;
  },

  serializeDrones() {
    const out = [];
    for (const d of this.drones.values()) {
      const e = {
        id: d.id,
        type: d.type,
        owner: d.owner,
        x: quantize(d.x, 2),
        y: quantize(d.y, 2),
        z: quantize(d.z, 2),
        yaw: quantize(d.yaw, 3),
        pitch: quantize(d.type === 'halcon' ? d.aimPitch : d.pitch, 3),
        hp: Math.max(0, Math.round(d.hp)),
        maxHp: DRONE_TYPES[d.type].hp
      };
      if (d.type === 'halcon') {
        e.aimYaw = quantize(d.aimYaw, 3);
        e.ammo = d.ammo;
        e.fired = d.fired;
        e.leaving = Boolean(d.leavingAt);
      }
      out.push(e);
    }
    return out;
  }
};
