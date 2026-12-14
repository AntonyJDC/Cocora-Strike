// client/js/world/vehicles.js
// Vehículos en la escena del cliente: se crean al llegar en el world_tick (sección `vehicles`), se interpolan entre
// snapshots con el mismo reloj de render que los jugadores remotos, giran las ruedas y viran la dirección, y la
// carcasa de uno destruido se queda 20 s ennegrecida. El vehículo que conduce el jugador local se dibuja con su
// predicción (setPredicted), no con el snapshot (que llega con retraso).
import * as THREE from 'three';
import { createVehicleModel, applyVehicleControls } from './vehicleModels.js';
import { createControls, controlTargetsFromInput, controlTargetsFromState, stepControls } from './vehicleControls.js';
import { VEHICLE_TYPES, ROTOR_BYTE, SEATED_FEET_BELOW_SEAT } from '../../../shared/vehicles.js';
import { PLAYER_STATE } from '../../../shared/config.js';
import { trackSpeeds, ramp } from './vehicleReload.js';
import { poseTracks, TANK_TRACK } from './vehicleTracks.js';
import { createVehicleRig, applyVehicleRig, rigShot, rigRow, claimLaunch, ejectWorld, wreckRig } from './vehicleRig.js';

/** Segundos que la carcasa de un vehículo destruido sigue en la escena. */
export const CARCASS_SEC = 20;
/** De ellos, los últimos, hundiéndose en el suelo. */
const CARCASS_SINK_SEC = 2.5;
const MAX_STATES = 8;
const TICK_MS = 50;
const STALE_GAP_MS = 200;
/** Hasta dónde del vehículo se busca quién lanzó un proyectil (m): el camión mide 10 y el misil ya salió unos metros. */
const CLAIM_RANGE_M = 22;
const NUM_FIELDS = ['x', 'y', 'z', 'pitch', 'roll', 'vx', 'vy', 'vz', 'speed', 'steer', 'rotor'];
/** Vueltas por segundo del rotor principal y del de cola a régimen. */
const MAIN_ROTOR_RAD_S = 42;
const TAIL_ROTOR_RAD_S = 95;

/** Diferencia de ángulos en (−π, π]. */
const wrap = (a) => {
  let d = a % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d <= -Math.PI) d += Math.PI * 2;
  return d;
};

/**
 * Estado entre `a` y `b` (f en 0..1); el rumbo por el camino más corto.
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @param {number} f
 * @param {Record<string, any>} out
 */
export function interpolateVehicle(a, b, f, out) {
  for (const k of NUM_FIELDS) out[k] = a[k] + (b[k] - a[k]) * f;
  out.heading = wrap(a.heading + wrap(b.heading - a.heading) * f);
  // Torreta (shared/vehicleWeapons.js): su giro por el camino más corto
  out.tyaw = wrap((a.tyaw || 0) + wrap((b.tyaw || 0) - (a.tyaw || 0)) * f);
  out.tpitch = (a.tpitch || 0) + ((b.tpitch || 0) - (a.tpitch || 0)) * f;

  out.type = b.type;
  out.flags = b.flags;
  out.hp = b.hp;
  out.occupants = b.occupants;
  return out;
}


/**
 * Carcasa negra: todas las mallas del vehículo, salvo lo que lleva colgado y no es suyo (un C4 pegado: explosivesFx
 * marca userData.placedExplosive; si luego cae al suelo conserva su material y su testigo).
 * @param {THREE.Object3D} o
 */
function burnMeshes(o) {
  if (o.userData.placedExplosive) return;
  if (o.isMesh) o.material = _burnt;
  for (const c of o.children) burnMeshes(c);
}
let _burnt = null;

const _tracks = { left: 0, right: 0 };
const _seatQ = new THREE.Quaternion();
const _seatUp = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);

/**
 * @param {THREE.Object3D} scene
 */
export function createVehicleView(scene, { onReloadCue = null } = {}) {
  const group = new THREE.Group();
  group.name = 'vehicles';
  group.matrixAutoUpdate = false; // contenedor en el origen; cada vehículo recalcula la suya
  scene.add(group);
  /** @type {Map<string, any>} */
  const entries = new Map();
  const _s = {};
  // Objetivo de los mandos (vehicleControls.js), reutilizado
  const _target = createControls();
  _burnt ??= new THREE.MeshStandardMaterial({ color: '#1b1a18', roughness: 1 });

  function sampleEntry(e, renderTime, out) {
    const st = e.states;
    if (st.length === 1 || renderTime <= st[0].t) return st[0];
    if (renderTime >= st[st.length - 1].t) return st[st.length - 1];
    let i = st.length - 2;
    while (i > 0 && st[i].t > renderTime) i--;
    const a = st[i];
    const b = st[i + 1];
    return interpolateVehicle(a, b, (renderTime - a.t) / Math.max(1, b.t - a.t), out);
  }

  function apply(e, s, dt) {
    const r = e.root;
    r.position.set(s.x, s.y, s.z);
    r.rotation.set(0, 0, 0);
    r.rotation.order = 'YXZ';
    // Mismo orden que shared/vehicles.js (vehicleLocalToWorld): rumbo, cabeceo (morro arriba) y alabeo
    r.rotation.y = s.heading;
    r.rotation.x = -s.pitch;
    r.rotation.z = s.roll;
    const parts = r.userData.parts;
    const t = VEHICLE_TYPES[e.type];
    const spin = (s.speed * dt) / (t.wheels[0]?.r || 0.4);
    for (const w of parts.wheels) w.rotation.x += spin;
    // Orugas: cada una a su velocidad (girando, la de fuera va más deprisa), incluso girando en el sitio
    if (e.tracks && dt > 0) {
      const turn = e.lastHeading === undefined ? 0 : wrap(s.heading - e.lastHeading) / dt;
      e.lastHeading = s.heading;
      trackSpeeds(s.speed, Math.abs(turn) < 4 ? turn : 0, TANK_TRACK.x, _tracks);
      const dl = _tracks.left * dt;
      const dr = _tracks.right * dt;
      if (Math.abs(dl) + Math.abs(dr) > 2e-4) {
        e.tracks.left += dl;
        e.tracks.right += dr;
        poseTracks(e.tracks.links, e.tracks.wheels, e.tracks.left, e.tracks.right);
      }
    }
    // Dirección: + es a la derecha, que en el modelo es girar hacia −X (rotación negativa sobre +Y)
    for (const p of parts.steerPivots) p.rotation.y = -s.steer;
    // Helicóptero: rotores según el régimen y el disco difuminado a partir del 70 %
    if (parts.mainRotor) {
      const r = s.rotor || 0;
      parts.mainRotor.rotation.y += r * MAIN_ROTOR_RAD_S * dt;
      if (parts.tailRotor) parts.tailRotor.rotation.x += r * TAIL_ROTOR_RAD_S * dt;
      if (parts.rotorBlur) parts.rotorBlur.visible = r > 0.7;
    }
    // Mandos (tarea 16): las teclas del conductor local; en los demás, lo que hace el vehículo (aceleración, cabeceo,
    // alabeo, velocidad vertical). Volante (tres veces el giro de las ruedas), puño del gas, manetas, cíclico, colectivo
    if (dt > 0) {
      if (e.driverInput) controlTargetsFromInput(e.type, e.driverInput, s.speed, _target);
      else controlTargetsFromState(e.type, s, e.prevSpeed, dt, _target);
      stepControls(e.controls, _target, dt);
      e.prevSpeed = s.speed;
    }
    applyVehicleControls(parts, e.controls, s.steer);
    // Torreta, arma, misiles y retroceso (vehicleRig.js): las del jugador que la maneja aquí van con su puntería local;
    // la munición y la recarga, las de la última fila del servidor. La carcasa quemada se queda como estaba
    const rig = e.rig;
    if (rig && !e.burnt) {
      const yaw = e.mountAim ? e.mountAim.yaw : s.tyaw || 0;
      const pitch = e.mountAim ? e.mountAim.pitch : s.tpitch || 0;
      applyVehicleRig(rig, e.states[e.states.length - 1] || s, yaw, pitch, dt);
      // Balanceo del casco al disparar: solo se ve (la simulación no lo sabe)
      r.rotation.x -= rig.rock.pitch;
      r.rotation.z += rig.rock.roll;
    }
  }

  return {
    group,
    /**
     * Estados del servidor (los que llegaron en este tick).
     * @param {Array<Record<string, any>>} list
     * @param {number} serverTime
     */
    applySnapshot(list, serverTime) {
      for (const v of list || []) {
        let e = entries.get(v.id);
        if (!e) {
          const root = createVehicleModel(v.type);
          group.add(root);
          e = { id: v.id, type: v.type, root, states: [], predicted: null, destroyedFor: 0, burnt: false, controls: createControls(), driverInput: null, prevSpeed: NaN };
          // Los mandos también en el modelo: el soldado que conduce los lee (dedos a la maneta al frenar)
          root.userData.controls = e.controls;
          e.rig = createVehicleRig(v.type, root);
          if (e.rig) e.rig.onCue = onReloadCue;
          const links = root.getObjectByName('trackLinks');
          e.tracks = links ? { links, wheels: root.getObjectByName('trackWheels'), left: 0, right: 0 } : null;
          entries.set(v.id, e);
        }
        // El rotor viaja en un byte: aquí se guarda 0..1, como en la predicción del piloto
        const st = { t: serverTime, ...v, rotor: (v.rotor || 0) / ROTOR_BYTE };
        const last = e.states[e.states.length - 1];
        if (e.rig) rigRow(e.rig, st, last);
        if (last && last.t >= serverTime) e.states[e.states.length - 1] = st;
        else {
          // Parado solo llega en los fotogramas clave: al arrancar, sin esto se interpolaba desde hace segundos
          if (last && serverTime - last.t > STALE_GAP_MS) e.states.push({ ...last, t: serverTime - TICK_MS });
          e.states.push(st);
        }
        if (e.states.length > MAX_STATES) e.states.shift();
      }
    },
    /** El jugador local conduce `id`: se dibuja con este estado (o null para volver al snapshot). */
    setPredicted(id, state) {
      for (const e of entries.values()) {
        if (e.id !== id) {
          e.predicted = null;
          e.driverInput = null;
        }
      }
      const e = entries.get(id);
      if (e) {
        e.predicted = state;
        // Se coloca ya: las manos del conductor (viewmodel) se apoyan en el volante en este mismo fotograma
        if (state) {
          apply(e, state, 0);
          e.root.updateMatrixWorld(true);
        } else e.driverInput = null;
      }
    },
    /**
     * Teclas del conductor local (vehicleDriving.vehicleInputFromKeys) para los mandos de su vehículo en este fotograma;
     * se olvidan al dejar de conducir (setPredicted con null o con otro vehículo).
     * @param {string} id
     * @param {{ moveX: number, moveZ: number, buttons: number } | null} input
     */
    setDriverInput(id, input) {
      const e = entries.get(id);
      if (e) e.driverInput = input;
    },
    /**
     * @param {number} dt
     * @param {number} renderTime hora de servidor que se dibuja (reloj de interpolación)
     */
    update(dt, renderTime) {
      for (const e of entries.values()) {
        const st = e.states;
        if (!st.length) continue;
        const s = e.predicted || sampleEntry(e, renderTime, _s);
        apply(e, s, dt);
        e.drawnHeading = s.heading;
        // Lo dibujado, para la repetición al morir (replayRecorder.js)
        e.drawnSpeed = s.speed || 0;
        e.drawnSteer = s.steer || 0;
        e.drawnRotor = s.rotor || 0;
        // Destruido: carcasa negra y, a los 20 s, fuera
        if (st[st.length - 1].flags & 4) {
          if (!e.burnt) {
            e.burnt = true;
            burnMeshes(e.root);
          }
          e.destroyedFor += dt;
          // Los cañones se vencen y, al final, la carcasa se hunde (antes desaparecía de golpe)
          if (e.rig) wreckRig(e.rig, e.destroyedFor);
          const sink = ramp(e.destroyedFor, CARCASS_SEC - CARCASS_SINK_SEC, CARCASS_SEC);
          if (sink > 0) e.root.position.y -= sink * ((VEHICLE_TYPES[e.type]?.height || 2) + 0.3);
          if (e.destroyedFor >= CARCASS_SEC) {
            group.remove(e.root);
            entries.delete(e.id);
          }
        }
      }
    },
    /**
     * El jugador local maneja la torreta de `id`: se dibuja con su puntería (o null para volver al snapshot).
     * @param {string} id
     * @param {{ yaw: number, pitch: number } | null} aim
     */
    setMountAim(id, aim) {
      const e = entries.get(id);
      if (e) e.mountAim = aim;
    },
    /**
     * SHOT_FIRED de un arma del vehículo: retroceso, balanceo del casco, fogonazo de las ametralladoras y miniguns.
     * @param {{ vehicleId: string, vw?: number, vbarrel?: number }} data
     */
    onShot(data) {
      const e = entries.get(data.vehicleId);
      if (e?.rig && !e.burnt) rigShot(e.rig, data.vw | 0, data.vbarrel | 0);
    },
    /**
     * Ventana de expulsión del arma que disparó (de ahí salen las vainas), en el mundo, o null.
     * @param {{ vehicleId: string, vweapon?: string, vbarrel?: number }} data
     * @param {THREE.Vector3} out
     */
    ejectPoint(data, out) {
      const rig = entries.get(data.vehicleId)?.rig;
      return rig ? ejectWorld(rig, data.vweapon, data.vbarrel | 0, out) : null;
    },
    /**
     * Un proyectil de vehículo recién visto en (x, y, z): de qué riel o tubo salió (el vehículo más cercano que acaba de
     * perder uno de ese tipo), o null. Lo usa explosivesFx para que arranque donde estaba el misil.
     * @param {string} type
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {{ rig: any, w: number, k: number } | null}
     */
    claimLaunch(type, x, y, z) {
      let best = null;
      let bd = CLAIM_RANGE_M * CLAIM_RANGE_M;
      for (const e of entries.values()) {
        if (!e.rig || e.rig.launched.claimed) continue;
        const p = e.root.position;
        const d = (p.x - x) ** 2 + (p.y - y) ** 2 + (p.z - z) ** 2;
        if (d < bd) {
          bd = d;
          best = e;
        }
      }
      const c = best && claimLaunch(best.rig, type);
      return c ? { rig: best.rig, w: c.w, k: c.k } : null;
    },
    /** Entrada del vehículo `id` (o null). */
    get(id) {
      return entries.get(id) || null;
    },
    /** Vehículo más cercano a (x, z) dentro de maxDist (por su centro), o null. */
    nearest(x, z, maxDist) {
      let best = null;
      let bd = maxDist;
      for (const e of entries.values()) {
        if (e.destroyedFor > 0 || e.burnt) continue;
        const p = e.root.position;
        const d = Math.hypot(p.x - x, p.z - z) - VEHICLE_TYPES[e.type].length / 2;
        if (d <= bd) {
          bd = d;
          best = e;
        }
      }
      return best;
    },
    /**
     * Estado del vehículo `id` en renderTime (interpolado entre snapshots), copiado en `out`; null si no se conoce.
     * @param {string} id
     * @param {number} renderTime
     * @param {Record<string, any>} out
     */
    sample(id, renderTime, out) {
      const e = entries.get(id);
      if (!e || !e.states.length) return null;
      const s = sampleEntry(e, renderTime, out);
      return s === out ? out : Object.assign(out, s);
    },
    /**
     * Cuerpo sentado inclinado con el vehículo tal como se dibuja (una cuesta, el helicóptero ladeado, el balanceo del
     * disparo): `obj` llega con los pies a SEATED_FEET_BELOW_SEAT del asiento en vertical y se gira sobre él. Derecho, el
     * torso de quien pilota se salía por el costado al ladearse.
     * @param {any} e entrada del vehículo
     * @param {number} facing hacia dónde mira el asiento respecto al morro
     * @param {THREE.Object3D} obj
     */
    orientSeated(e, facing, obj) {
      if (!e) return;
      _seatUp.copy(_Y).applyQuaternion(e.root.quaternion);
      obj.position.y += SEATED_FEET_BELOW_SEAT;
      obj.position.addScaledVector(_seatUp, -SEATED_FEET_BELOW_SEAT);
      obj.quaternion.copy(e.root.quaternion).multiply(_seatQ.setFromAxisAngle(_Y, facing));
    },
    /** Rumbo con que se dibujó el vehículo `id` en el último update (null si no está). */
    drawnHeading(id) {
      return entries.get(id)?.drawnHeading ?? null;
    },
    /** Último estado conocido del vehículo `id` (servidor) o null. */
    latest(id) {
      const e = entries.get(id);
      return e && e.states.length ? e.states[e.states.length - 1] : null;
    },
    /**
     * Añade a `out` los círculos del cuerpo de cada vehículo como obstáculos para la separación del jugador local
     * (shared/physics/collision.js applyEntitySeparation: x, y, z, radius); el servidor aparta igual.
     * @param {any[]} out
     */
    pushBodyProxies(out) {
      for (const e of entries.values()) {
        const t = VEHICLE_TYPES[e.type];
        if (!t) continue;
        e.proxies ??= t.bodyCircles.map((c) => ({ x: 0, y: 0, z: 0, radius: c.r, alive: true, state: PLAYER_STATE.GROUND, cz: c.z }));
        const p = e.root.position;
        const fx = Math.sin(e.root.rotation.y);
        const fz = Math.cos(e.root.rotation.y);
        for (const pr of e.proxies) {
          pr.x = p.x + fx * pr.cz;
          pr.y = p.y;
          pr.z = p.z + fz * pr.cz;
          out.push(pr);
        }
      }
    },
    /** Como NetworkManager.aimDistance, con las carrocerías (cilindros de su cuerpo) y sin el vehículo propio. */
    aimDistance(origin, dir, maxDist, skipId = null) {
      let best = maxDist;
      for (const e of entries.values()) {
        const t = VEHICLE_TYPES[e.type];
        if (!t || e.id === skipId || e.destroyedFor > 0) continue;
        const p = e.root.position;
        const fx = Math.sin(e.root.rotation.y);
        const fz = Math.cos(e.root.rotation.y);
        for (const c of t.bodyCircles) {
          const ox = origin.x - p.x - fx * c.z;
          const oz = origin.z - p.z - fz * c.z;
          const a = dir.x * dir.x + dir.z * dir.z;
          const b = ox * dir.x + oz * dir.z;
          const h = b * b - a * (ox * ox + oz * oz - c.r * c.r);
          if (a < 1e-6 || h < 0) continue;
          const d = (-b - Math.sqrt(h)) / a;
          const y = origin.y + dir.y * d - p.y;
          if (d > 0.5 && d < best && y > 0 && y < t.height) best = d;
        }
      }
      return best;
    },
    /** Recorre los vehículos conocidos (entradas con id, type, root). */
    forEach(fn) {
      for (const e of entries.values()) fn(e);
    },
    clear() {
      for (const e of entries.values()) group.remove(e.root);
      entries.clear();
    }
  };
}
