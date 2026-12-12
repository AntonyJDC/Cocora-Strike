// server/room/vehicleWeapons.js
// Armas de los vehículos en el servidor (shared/vehicleWeapons.js): cada tick el puesto gira hacia donde mira quien
// lo maneja; VEHICLE_FIRE dispara su arma desde la boca de la torreta: bala con el mismo disparo autoritativo que las
// armas de mano (combat.js, con el origen de la torreta) o proyectil con launchHeavyProjectile (explosives.js). La
// munición es del vehículo: al vaciarse un arma se recarga sola.
import { GAME_PHASE, PLAYER_STATE, WEAPONS } from '../../shared/config.js';
import { S2C } from '../../shared/protocol.js';
import { VEHICLE_TYPES } from '../../shared/vehicles.js';
import {
  VEHICLE_WEAPONS, mountForSeat, mountAimTarget, stepMountAim, mountMuzzleWorld, createMountState, nextRound, reloadByte
} from '../../shared/vehicleWeapons.js';

/** Arma de vehículo con la balística de su arma de mano (caída de bala y de daño) para el disparo de bala. */
const BULLET_SPECS = new Map(
  Object.entries(VEHICLE_WEAPONS)
    .filter(([, w]) => w.kind === 'bullet')
    .map(([id, w]) => {
      const b = WEAPONS[w.ballistics] || {};
      return [id, Object.freeze({
        ...b, ...w, id, pellets: 1, magSize: w.magSize, deploy: undefined,
        muzzleVelocity: b.muzzleVelocity, bulletGravity: b.bulletGravity, zeroRange: b.zeroRange,
        falloffStart: b.falloffStart, falloffEnd: b.falloffEnd, minDamageMult: b.minDamageMult
      })];
    })
);
/** El tiro va hacia donde apunta el cliente si no se aparta más que esto (rad) del cañón del servidor. */
const AIM_TOLERANCE = 0.12;

const _target = { yaw: 0, pitch: 0 };
const _origin = { x: 0, y: 0, z: 0 };
const _dir = { x: 0, y: 0, z: 0 };

/**
 * Recarga que le falta al arma `w` del primer puesto, en un byte (fila del snapshot: serializeVehicle).
 * @param {any} veh
 * @param {number} w
 * @param {number} now
 */
export function mountReloadByte(veh, w, now) {
  const until = veh.mounts?.[0]?.reloadUntil[w];
  if (!until) return 0;
  return reloadByte(until, now, VEHICLE_WEAPONS[VEHICLE_TYPES[veh.type].mounts[0].weapons[w]].reloadMs);
}

export const vehicleWeaponsMethods = {
  /** Estado de las armas de un vehículo recién creado (sus puestos a 0/0 y los cargadores llenos). */
  initVehicleMounts(veh) {
    veh.mounts = createMountState(VEHICLE_TYPES[veh.type]);
  },

  /** Cada tick: cada puesto ocupado gira hacia la mirada de quien lo maneja; los vacíos se quedan donde estaban. */
  updateVehicleMounts(dt, now = Date.now()) {
    if (!this.vehicles) return;
    for (const veh of this.vehicles.values()) {
      const type = VEHICLE_TYPES[veh.type];
      if (!type?.mounts || veh.destroyedAt) continue;
      if (!veh.mounts) this.initVehicleMounts(veh);
      type.mounts.forEach((m, i) => {
        const st = veh.mounts[i];
        // Recarga sola de lo que se vació
        for (let w = 0; w < m.weapons.length; w++) {
          if (st.ammo[w] <= 0 && st.reloadUntil[w] > 0 && now >= st.reloadUntil[w]) {
            st.ammo[w] = VEHICLE_WEAPONS[m.weapons[w]].magSize;
            st.reloadUntil[w] = 0;
          }
        }
        const id = veh.occupants[m.seat];
        const p = id ? this.players.get(id) : null;
        if (!p?.alive || !Number.isFinite(p.yaw)) return;
        mountAimTarget(m, veh.heading, p.yaw, Number.isFinite(p.pitch) ? p.pitch : 0, _target, veh.pitch, veh.roll);
        stepMountAim(st, m, _target.yaw, _target.pitch, dt);
      });
    }
  },

  /**
   * Clic de quien maneja un puesto: dispara su arma `w` (0 clic izquierdo, 1 clic derecho).
   * @param {string} socketId
   * @param {{ w: number, dir: { x: number, y: number, z: number }, viewTime: number | null }} payload
   */
  handleVehicleFire(socketId, payload) {
    if (this.phase !== GAME_PHASE.PLAYING) return;
    const p = this.players.get(socketId);
    if (!p?.alive || p.state !== PLAYER_STATE.VEHICLE) return;
    const veh = this.vehicleOf(p);
    const type = veh && VEHICLE_TYPES[veh.type];
    if (!veh || veh.destroyedAt || !type) return;
    const mi = mountForSeat(type, p.seat);
    if (mi < 0) return;
    if (!veh.mounts) this.initVehicleMounts(veh);
    const mount = type.mounts[mi];
    const st = veh.mounts[mi];
    const w = payload.w === 1 && mount.weapons.length > 1 ? 1 : 0;
    const wid = mount.weapons[w];
    const spec = VEHICLE_WEAPONS[wid];
    const now = Date.now();
    if (st.ammo[w] <= 0 || now - st.lastShot[w] < spec.fireRateMs * 0.82) return;
    // Proyectiles que se ven en el vehículo (misiles, cohetes): sale el primero que queda, de su riel o su tubo (los
    // clientes quitan ese mismo con la munición: roundLoaded); las balas alternan las bocas
    const barrel = spec.kind === 'projectile' ? nextRound(st.ammo[w], spec.magSize) : st.barrel++;
    st.ammo[w] -= 1;
    st.lastShot[w] = now;
    if (st.ammo[w] <= 0) st.reloadUntil[w] = now + spec.reloadMs;
    if (p.emote || p.emotePending) this.stopEmote?.(p);

    mountMuzzleWorld(veh, mount, st.yaw, st.pitch, _origin, _dir, barrel, w);
    // Hacia donde apunta el cliente si está cerca del cañón (la torreta del servidor va un pelo por detrás)
    const d = payload.dir;
    const len = d ? Math.hypot(d.x, d.y, d.z) : 0;
    let dir = { x: _dir.x, y: _dir.y, z: _dir.z };
    if (len > 1e-6) {
      const c = { x: d.x / len, y: d.y / len, z: d.z / len };
      if (Math.acos(Math.max(-1, Math.min(1, c.x * _dir.x + c.y * _dir.y + c.z * _dir.z))) <= AIM_TOLERANCE) dir = c;
    }
    const origin = { x: _origin.x, y: _origin.y, z: _origin.z };
    const extra = { vehicleId: veh.id, vweapon: wid, mount: mi, vw: w, vbarrel: barrel, vammo: st.ammo[w], vreload: st.reloadUntil[w] ? spec.reloadMs : 0 };
    if (spec.kind === 'bullet') {
      this.executeAuthoritativeShot(p, origin, dir, wid, 1, payload.viewTime ?? null, null, 0, { spec: BULLET_SPECS.get(wid), origin, extra });
      return;
    }
    this.launchHeavyProjectile(p, origin, dir, { projectile: spec.projectile, range: spec.range }, now);
    this.io.emit(S2C.SHOT_FIRED, {
      shooterId: p.id,
      weapon: spec.sound,
      origin,
      endPoint: origin,
      extraEnds: [],
      hitPlayer: false,
      mag: 0,
      reserveAmmo: p.reserveAmmo,
      dir,
      ...extra
    });
  }
};
