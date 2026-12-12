// client/js/player/vehicleDriving.js
// Conducir en el cliente. Funciones puras (teclas → entrada de conducción, fila del snapshot → estado del vehículo,
// datos del HUD) y métodos mezclados en LocalPlayerController:
// - El conductor predice su vehículo (this.vehiclePred) con el mismo stepPlayer/stepVehicle que el servidor y lo
//   reconcilia en reconcileWithServer (net/prediction.js) con la fila del vehículo del mismo tick.
// - El pasajero no simula nada: se sienta donde el vehículo se está dibujando (interpolado, como los demás).
// - La vista de vehículos (world/vehicles.js) dibuja el del conductor con su predicción, no con el snapshot.
import { PLAYER_INPUT_BUTTONS, PLAYER_STATE } from '../../../shared/config.js';
import { VEHICLE_TYPES, seatWorldPos, seatCanShoot, SEATED_FEET_BELOW_SEAT, SEATED_EYE_HEIGHT as SEATED_EYE, ROTOR_BYTE } from '../../../shared/vehicles.js';
import { WEAPONS } from '../../../shared/config.js';
import { createVehicleState } from '../../../shared/physics/vehicleController.js';
import { VEHICLE_WEAPONS, mountForSeat, mountAimTarget, stepMountAim, mountMuzzleWorld, mountEyeWorld, mountSightWorld, RELOAD_BYTE } from '../../../shared/vehicleWeapons.js';

const SIM_STEP = 1 / 60;
/** Cámara de 3ª persona dentro de un vehículo: distancia y altura del pivote sobre los pies del sentado. */
export const VEHICLE_CAM = Object.freeze({ dist: 7, pivotH: 2.1, alignAfterMs: 900, alignRate: 2.2, minAlignSpeed: 3 });
/** Altura de los ojos sentado, sobre los pies (asiento − SEATED_FEET_BELOW_SEAT); la de la pose sentada del soldado. */
export const SEATED_EYE_HEIGHT = SEATED_EYE;

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Teclas (códigos de fábrica, ya traducidos por mapKey) → entrada de conducción. W/S acelerador, A/D dirección
 * (+ derecha), Espacio freno de mano (JUMP), Shift turbo (SPRINT); en el helicóptero Espacio sube y C (CROUCH)
 * baja. No es una dirección del mundo: no se normaliza.
 * @param {Record<string, boolean>} keys
 * @param {{ moveX: number, moveZ: number, buttons: number }} [out]
 */
export function vehicleInputFromKeys(keys, out = { moveX: 0, moveZ: 0, buttons: 0 }) {
  out.moveZ = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  out.moveX = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  let b = 0;
  if (keys.Space) b |= PLAYER_INPUT_BUTTONS.JUMP;
  if (keys.ShiftLeft || keys.ShiftRight) b |= PLAYER_INPUT_BUTTONS.SPRINT;
  // Helicóptero: C (o Ctrl) baja; en tierra no hace nada
  if (keys.KeyC || keys.ControlLeft || keys.ControlRight) b |= PLAYER_INPUT_BUTTONS.CROUCH;
  out.buttons = b;
  return out;
}

/**
 * Tecla pulsada dentro de un vehículo: E baja, B cambia de asiento; el resto sigue su función normal (null).
 * @param {string} code
 * @returns {'exit' | 'seat' | null}
 */
export function vehicleKeyAction(code) {
  if (code === 'KeyE') return 'exit';
  if (code === 'KeyB') return 'seat';
  return null;
}

/**
 * Fila del world_tick (shared/snapshotCodec.js VEHICLE_FIELDS) → estado de vehicleController en `out`.
 * Los campos internos que no viajan (boostT, boostCd, flipT, yawRate) se conservan.
 * @param {Record<string, any>} row
 * @param {Record<string, any>} out
 */
export function vehicleStateFromRow(row, out) {
  out.type = row.type;
  out.x = row.x;
  out.y = row.y;
  out.z = row.z;
  out.heading = row.heading;
  out.pitch = row.pitch;
  out.roll = row.roll;
  out.vx = row.vx;
  out.vy = row.vy;
  out.vz = row.vz;
  out.speed = row.speed;
  out.steer = row.steer;
  out.hp = row.hp;
  out.rotor = (row.rotor || 0) / ROTOR_BYTE;
  const f = row.flags | 0;
  out.engine = Boolean(f & 1);
  out.flipped = Boolean(f & 2);
  out.onGround = Boolean(f & 8);
  return out;
}

/**
 * Asientos para el HUD: el propio, ocupados y libres.
 * @param {string} occupants ids por asiento unidos con ',' ('' = vacío)
 * @param {number} seatCount
 * @param {string} selfId
 * @returns {Array<'self' | 'taken' | 'free'>}
 */
export function seatLayout(occupants, seatCount, selfId) {
  const ids = occupants ? occupants.split(',') : [];
  const out = new Array(seatCount);
  for (let i = 0; i < seatCount; i++) {
    const id = ids[i] || '';
    out[i] = !id ? 'free' : id === selfId ? 'self' : 'taken';
  }
  return out;
}

const HELI_SEAT_NAMES = ['Piloto', 'Copiloto', 'Banca izquierda', 'Banca derecha'];

/**
 * Datos del panel de conducción: km/h (sin signo), vida en % (null si el tipo no tiene), nombre del asiento y, en el
 * helicóptero, la altura sobre el suelo (m) y si va sin piloto.
 * @param {{ type: string, speed: number, hp: number, altitude?: number, pilotless?: boolean }} veh
 * @param {number} seat
 */
export function vehicleHudInfo(veh, seat) {
  const t = VEHICLE_TYPES[veh.type];
  const flies = Boolean(t?.flight);
  return {
    name: t?.name || 'Vehículo',
    kmh: Math.round(Math.abs(veh.speed || 0) * 3.6),
    hpPct: t?.maxHp ? Math.max(0, Math.min(100, Math.round((veh.hp / t.maxHp) * 100))) : null,
    seatName: flies ? HELI_SEAT_NAMES[seat] || `Pasajero ${seat}` : seat === 0 ? 'Conductor' : t?.seats[seat]?.gunner ? 'Artillero' : `Pasajero ${seat}`,
    altitude: flies ? Math.max(0, Math.round(veh.altitude ?? 0)) : null,
    pilotless: flies && Boolean(veh.pilotless)
  };
}

/** Cámara de 3ª persona según el vehículo: el helicóptero, más lejos y más alto. */
export function vehicleCameraFor(type) {
  const t = VEHICLE_TYPES[type];
  if (t?.flight) return HELI_CAM;
  // Tanque y camión: más lejos y más alto, que se vea el vehículo entero y por encima del cañón
  if (t && t.height > 4) return TALL_CAM;
  return t && t.length > 7 ? BIG_CAM : VEHICLE_CAM;
}
export const BIG_CAM = Object.freeze({ dist: 11.5, pivotH: 3.4, alignAfterMs: 900, alignRate: 2.2, minAlignSpeed: 3 });
/** Camión lanzamisiles: por encima de la rampa, que no tape la mira. */
export const TALL_CAM = Object.freeze({ dist: 14, pivotH: 6.2, alignAfterMs: 900, alignRate: 2.2, minAlignSpeed: 3 });
export const HELI_CAM = Object.freeze({ dist: 12, pivotH: 3.5, alignAfterMs: 900, alignRate: 2.2, minAlignSpeed: 3 });

/** Hacia dónde mira el cuerpo sentado en ese asiento respecto al morro (bancas del helicóptero: hacia fuera). */
export function seatFacing(type, seat) {
  return VEHICLE_TYPES[type]?.seats[seat]?.facing ?? 0;
}

const _seatPos = { x: 0, y: 0, z: 0 };
const _aimTarget = { yaw: 0, pitch: 0, over: 0 };
const _aimDir = { x: 0, y: 0, z: 0 };

export const vehicleDrivingMethods = {
  /** ¿Va en un vehículo (según el servidor)? */
  inVehicle() {
    return this.state === PLAYER_STATE.VEHICLE;
  },

  /** ¿Va en un asiento desde el que se dispara (pasajero con canShoot)? El arma se ve aunque mire fuera del arco. */
  seatIsArmed() {
    if (this.state !== PLAYER_STATE.VEHICLE || !this.vehicleId) return false;
    const type = VEHICLE_TYPES[this.vehicleView?.get(this.vehicleId)?.type];
    const s = type?.seats[this.seat];
    return Boolean(s && !s.driver && s.canShoot);
  },

  /** ¿Puede disparar ahora desde su asiento? Mismo arco que el servidor (shared/vehicles.js seatCanShoot). */
  canFireFromSeat() {
    if (!this.seatIsArmed() || WEAPONS[this.equipped]?.deploy) return false;
    const e = this.vehicleView.get(this.vehicleId);
    const heading = this.vehicleRenderHeading ?? e.drawnHeading ?? 0;
    return seatCanShoot(VEHICLE_TYPES[e.type], this.seat, heading, this.yaw, this.pitch);
  },

  /**
   * Puesto de armas que maneja desde su asiento (shared/vehicleWeapons.js): { type, mount, index } o null.
   */
  vehicleMount() {
    if (this.state !== PLAYER_STATE.VEHICLE || !this.vehicleId) return null;
    const e = this.vehicleView?.get(this.vehicleId);
    const type = e && VEHICLE_TYPES[e.type];
    const i = mountForSeat(type, this.seat);
    return i < 0 ? null : { type, mount: type.mounts[i], index: i, entry: e };
  },

  /** El clic derecho dispara la segunda arma del puesto (cohetes del Little Bird): no hace zoom. */
  rightClickFiresVehicle() {
    return (this.vehicleMount()?.mount.weapons.length ?? 0) > 1;
  },

  /**
   * Cada fotograma: la torreta propia gira en el cliente hacia la mirada (a la misma velocidad que en el servidor) y se
   * dibuja así; al subir arranca de la del snapshot. Sin puesto, vuelve al snapshot.
   * @param {number} dt
   */
  updateVehicleMountAim(dt) {
    const m = this.vehicleMount();
    const view = this.vehicleView;
    if (!m) {
      if (this._mountAimFor) {
        view?.setMountAim?.(this._mountAimFor, null);
        this._mountAimFor = null;
      }
      return;
    }
    const a = (this._mountAim ??= { yaw: 0, pitch: 0 });
    if (this._mountAimFor !== this.vehicleId) {
      if (this._mountAimFor) view?.setMountAim?.(this._mountAimFor, null);
      const row = view?.latest(this.vehicleId);
      a.yaw = row?.tyaw || 0;
      a.pitch = row?.tpitch || 0;
      this._mountAimFor = this.vehicleId;
    }
    this.syncVehicleAmmo(m.mount, view?.latest(this.vehicleId), performance.now());
    const heading = this.vehicleRenderHeading ?? m.entry.drawnHeading ?? 0;
    // Inclinación del vehículo: la de la predicción si lo conduce, si no la de la última fila
    const tilt = (this.seat === 0 && this.vehiclePred) || view?.latest(this.vehicleId);
    mountAimTarget(m.mount, heading, this.yaw, this.pitch, _aimTarget, tilt?.pitch || 0, tilt?.roll || 0);
    // Por la mira la vista no pasa de los topes del arma (mirando más abajo se veía la propia carrocería de cerca)
    if (this.mountView() === 'sight' && this.viewMode === 'first') this.pitch -= _aimTarget.over;
    stepMountAim(a, m.mount, _aimTarget.yaw, _aimTarget.pitch, dt);
    view?.setMountAim?.(this.vehicleId, a);
  },

  /**
   * Cómo se ve su puesto en primera persona: 'sight' por su mira (clic derecho), 'seat' desde el asiento con las manos en
   * los mandos (la cabina del camión, el Little Bird), 'eye' detrás del arma; null sin puesto.
   * @returns {'sight' | 'seat' | 'eye' | null}
   */
  mountView() {
    const m = this.vehicleMount();
    if (!m) return null;
    if (m.mount.sight && this.aimingZoom) return 'sight';
    return m.mount.fpSeat ? 'seat' : 'eye';
  },

  /**
   * Ojo de la primera persona del puesto propio (gira con la torreta; la mira, también con el arma), en `out`; false si
   * no maneja uno o si lo ve desde el asiento.
   * @param {{ x: number, y: number, z: number }} out
   */
  vehicleMountEye(out) {
    const view = this.mountView();
    if (!view || view === 'seat') return false;
    const m = this.vehicleMount();
    const veh = this.vehicleView?.sample(this.vehicleId, this.vehicleRenderTime?.() ?? 0, (this._mountVeh ??= {}));
    if (!veh) return false;
    if (this.seat === 0 && this._vehRender) Object.assign(veh, this._vehRender);
    if (view === 'sight') mountSightWorld(veh, m.mount, this._mountAim?.yaw ?? 0, this._mountAim?.pitch ?? 0, out);
    else mountEyeWorld(veh, m.mount, this._mountAim?.yaw ?? 0, out);
    return true;
  },

  /**
   * Hacia dónde apunta el arma del puesto propio (mundo), para el círculo del cañón (ui/vehicleSight.js): un punto a
   * `dist` m de la boca; false sin puesto.
   * @param {{ x: number, y: number, z: number }} out
   * @param {number} dist
   */
  vehicleMountAimPoint(out, dist) {
    if (!this.vehicleMountMuzzle(out, _aimDir)) return false;
    out.x += _aimDir.x * dist;
    out.y += _aimDir.y * dist;
    out.z += _aimDir.z * dist;
    return true;
  },

  /**
   * Gatillo del puesto propio: clic izquierdo su primera arma, clic derecho la segunda (si tiene); la cadencia y la
   * munición las lleva el servidor, aquí solo se espacian los pedidos y se avisa del cargador vacío.
   * @param {number} dt
   * @param {boolean} pressed clic nuevo de este fotograma
   */
  processVehicleWeaponFire(dt, pressed) {
    const m = this.vehicleMount();
    if (!m || !this.alive) return;
    const now = performance.now();
    const st = (this._mountFire ??= { last: [0, 0] });
    const weapons = m.mount.weapons;
    for (let w = 0; w < weapons.length; w++) {
      const spec = VEHICLE_WEAPONS[weapons[w]];
      const held = w === 0 ? this.mouseDownLeft : this.aimingZoom;
      const want = w === 0 ? (spec.auto ? held || pressed : pressed) : held;
      if (!want || now - st.last[w] < spec.fireRateMs) continue;
      const ammo = this.vehicleAmmo?.[w];
      if (ammo && ammo.reloadUntil > now) continue;
      st.last[w] = now;
      // Hacia dónde apunta: la mirada si el cañón ya llegó; si no, el cañón (lo elige el servidor)
      const cp = Math.cos(this.pitch);
      this.onVehicleFireRequest?.({ w, dir: { x: Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: Math.cos(this.yaw) * cp } });
    }
  },

  /**
   * Boca del puesto propio en el mundo (para el fogonazo y la trazadora) y su dirección.
   * @param {{ x: number, y: number, z: number }} origin
   * @param {{ x: number, y: number, z: number }} dir
   * @param {number} [barrel] boca (las que se alternan: data.vbarrel)
   * @param {number} [w] arma del puesto
   */
  vehicleMountMuzzle(origin, dir, barrel = 0, w = 0) {
    const m = this.vehicleMount();
    const veh = m && this.vehicleView?.sample(this.vehicleId, this.vehicleRenderTime?.() ?? 0, (this._mountVeh ??= {}));
    if (!veh) return false;
    // Conduciendo se dibuja su predicción, no el snapshot
    if (this.seat === 0 && this._vehRender) Object.assign(veh, this._vehRender);
    mountMuzzleWorld(veh, m.mount, this._mountAim?.yaw ?? 0, this._mountAim?.pitch ?? 0, origin, dir, barrel, w);
    return true;
  },

  /**
   * SHOT_FIRED de un arma de vehículo propia: munición y recarga del puesto para el HUD.
   * @param {{ vw: number, vammo: number, vreload: number }} data
   */
  onVehicleWeaponShot(data) {
    const a = (this.vehicleAmmo ??= []);
    const w = data.vw | 0;
    a[w] = { ammo: data.vammo, reloadUntil: data.vreload ? performance.now() + data.vreload : 0 };
  },

  /**
   * Munición del puesto propio al subir: la que lleva el vehículo (fila del snapshot), no un cargador lleno; y al acabar
   * la recarga, lleno otra vez.
   * @param {import('../../../shared/vehicleWeapons.js').VehicleMount} mount
   * @param {Record<string, any> | null | undefined} row
   * @param {number} now performance.now()
   */
  syncVehicleAmmo(mount, row, now) {
    const a = (this.vehicleAmmo ??= []);
    for (let w = 0; w < mount.weapons.length; w++) {
      const spec = VEHICLE_WEAPONS[mount.weapons[w]];
      const own = a[w];
      if (!own) {
        const ammo = w === 0 ? row?.tammo : row?.tammo2;
        const left = ((w === 0 ? row?.treload : row?.treload2) || 0) / RELOAD_BYTE;
        if (ammo !== undefined) a[w] = { ammo, reloadUntil: left > 0 ? now + left * spec.reloadMs : 0 };
      } else if (own.ammo <= 0 && own.reloadUntil > 0 && now >= own.reloadUntil) {
        own.ammo = spec.magSize;
        own.reloadUntil = 0;
      }
    }
  },

  /** ¿Conduce (asiento 0)? */
  isDriving() {
    return this.state === PLAYER_STATE.VEHICLE && this.seat === 0;
  },

  /**
   * Del snapshot propio: vehículo y asiento. Al subir como conductor la predicción arranca del estado del servidor.
   * @param {Record<string, any>} me
   * @param {Record<string, any> | null} vehRow fila del vehículo en el mismo tick (o null)
   */
  syncVehicleFromServer(me, vehRow) {
    if (me.state === PLAYER_STATE.VEHICLE && me.vehicleId) {
      const changed = this.vehicleId !== me.vehicleId || this.seat !== me.seat;
      // La munición y la recarga son del puesto: las del anterior bloqueaban el disparo del nuevo («recargando»)
      if (changed) this.vehicleAmmo = null;
      const boarding = !this.vehicleId;
      this.vehicleId = me.vehicleId;
      this.seat = me.seat ?? 0;
      // Subir a un asiento sin arma: la recarga que sonaba se corta
      if (boarding && !this.seatIsArmed?.()) this.audio?.cancelReload?.();
      if (this.seat !== 0) this.vehiclePred = null;
      else if (vehRow && (changed || !this.vehiclePred)) {
        this.vehiclePred = vehicleStateFromRow(vehRow, createVehicleState(vehRow.type, vehRow.x, vehRow.y, vehRow.z, vehRow.heading));
        this._vehPrevHeading = undefined;
      }
      if (changed) this.lastMouseLookAt = 0; // la cámara se alinea con el rumbo en cuanto arranca
    } else if (this.vehicleId) {
      this.vehicleId = null;
      this.seat = -1;
      this.vehicleAmmo = null;
      this.vehiclePred = null;
      this.vehicleRenderHeading = null;
      this.vehicleView?.setPredicted(null, null);
    }
  },

  /**
   * Opciones de stepPlayer dentro del vehículo: el conductor simula su predicción; el pasajero se sienta en el
   * último estado del servidor (su posición de dibujo la corrige updateVehicleRender). null = aún sin vehículo.
   */
  vehicleStepOptions() {
    let veh = null;
    if (this.seat === 0) veh = this.vehiclePred;
    else {
      const row = this.vehicleView?.latest(this.vehicleId);
      if (row) veh = vehicleStateFromRow(row, (this._passengerVeh ??= {}));
    }
    if (!veh) return null;
    const o = (this._vehStepOptions ??= {});
    o.reloading = this.reloading;
    o.eventsOut = this._stepEvents;
    o.vehicle = veh;
    return o;
  },

  /**
   * Tras updateRenderInterpolation: el conductor entrega a la vista su vehículo predicho (con la misma interpolación
   * y suavizado que su propia posición); el pasajero se coloca en el asiento del vehículo tal como se dibuja.
   */
  updateVehicleRender() {
    const view = this.vehicleView;
    if (this.state !== PLAYER_STATE.VEHICLE || !this.vehicleId) {
      if (this._vehRenderActive) {
        view?.setPredicted(null, null);
        this._vehRenderActive = false;
      }
      return;
    }
    this._vehRenderActive = true;
    const r = (this._vehRender ??= {});
    if (this.seat === 0 && this.vehiclePred) {
      Object.assign(r, this.vehiclePred);
      r.x += this.renderOffsetX || 0;
      r.y += this.renderOffsetY || 0;
      r.z += this.renderOffsetZ || 0;
      if (this._vehPrevHeading !== undefined) {
        const back = 1 - Math.min(1, Math.max(0, this.simAccum / SIM_STEP));
        r.heading += wrap(this._vehPrevHeading - this.vehiclePred.heading) * back;
      }
      view?.setPredicted(this.vehicleId, r);
      // Sus teclas mueven los mandos del modelo (volante, puño del gas, manetas, cíclico, colectivo: tarea 16)
      view?.setDriverInput?.(this.vehicleId, this._vehInput);
      this.vehicleRenderHeading = r.heading;
      return;
    }
    view?.setPredicted(null, null);
    const s = view?.sample(this.vehicleId, this.vehicleRenderTime?.() ?? 0, r);
    if (!s) return;
    const type = VEHICLE_TYPES[s.type];
    if (!type) return;
    seatWorldPos(s, type, this.seat, _seatPos);
    this.renderOffsetX = _seatPos.x - this.x;
    this.renderOffsetY = _seatPos.y - SEATED_FEET_BELOW_SEAT - this.y;
    this.renderOffsetZ = _seatPos.z - this.z;
    this.vehicleRenderHeading = s.heading;
  },

  /** Conductor sin mover el ratón: la cámara vuelve poco a poco detrás del vehículo (sigue el rumbo con retraso). */
  updateVehicleCameraAlign(dt) {
    if (!this.isDriving() || !this.vehiclePred) return;
    // Quien maneja y apunta una torreta (tanque): la mirada es la puntería, no se la lleva el rumbo
    if (this.vehicleMount()) return;
    const v = this.vehiclePred;
    if (Math.abs(v.speed) < VEHICLE_CAM.minAlignSpeed) return;
    if (performance.now() - (this.lastMouseLookAt || 0) < VEHICLE_CAM.alignAfterMs) return;
    const k = 1 - Math.exp(-VEHICLE_CAM.alignRate * dt);
    // En marcha atrás también mira hacia el morro (como en los juegos de conducción)
    this.yaw += wrap(v.heading - this.yaw) * k;
    this.pitch += (-0.12 - this.pitch) * k;
  }
};
