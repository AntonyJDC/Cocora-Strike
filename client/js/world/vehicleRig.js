// client/js/world/vehicleRig.js
// Armas de un vehículo dibujado (world/vehicles.js tiene uno por vehículo con torreta o armas): gira la torreta y el
// arma, quita el misil o el cohete que se disparó y trae los nuevos en la recarga (world/vehicleAmmo.js, con la munición
// y la recarga de la fila del servidor: igual para todos y para quien llega tarde), retroceso del cañón y balanceo del
// casco (world/vehicleReload.js), cañones de las miniguns que giran, fogonazo de las ametralladoras y, para el
// proyectil recién lanzado, de qué riel o tubo sale (claimLaunch → explosivesFx).
// Todo es dibujo: ni la puntería ni la boca de los disparos lo usan. Sin asignaciones por fotograma.
import * as THREE from 'three';
import { VEHICLE_TYPES } from '../../../shared/vehicles.js';
import { VEHICLE_WEAPONS, roundLoaded } from '../../../shared/vehicleWeapons.js';
import { poseTruckRams, poseTruckReload, poseLoaderPosts, poseHeliRocket, heliRocketAt, TRUCK_MISSILE } from './vehicleAmmo.js';
import {
  createReloadClock, stepReloadClock, truckReloadPose, RELOAD_CUES, rocketReloadPush, rocketPairsIn, recoilAt, WEAPON_RECOIL,
  createRock, kickRock, stepRock, stepMinigunSpin, MINIGUN, ramp
} from './vehicleReload.js';

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const _pose = { stow: 0, door: 0, rise: 1, slide: 1, seat: 1, fins: 1, arm: 0, visible: 1 };
/** Lo que dura el fogonazo de una ametralladora (s). */
const FLASH_SEC = 0.045;
/** Un disparo aún puede reclamar su riel hasta estos segundos después (el proyectil llega en el snapshot siguiente). */
const CLAIM_SEC = 0.6;
const _rail = new THREE.Vector3();

/**
 * @param {string} type
 * @param {THREE.Object3D} root modelo del vehículo (vehicleModels.createVehicleModel)
 * @returns {any | null} null si el tipo no lleva armas
 */
export function createVehicleRig(type, root) {
  const mount = VEHICLE_TYPES[type]?.mounts?.[0];
  if (!mount || !root.userData.mountCount) return null;
  const get = (n) => root.getObjectByName(n) || null;
  const missiles = [];
  for (let k = 0; ; k++) {
    const m = get(`round_${k}`);
    if (!m) break;
    missiles.push({ node: m, fins: m.getObjectByName('missileFins') || null, cradle: get(`loaderCradle_${k}`) });
  }
  return {
    type,
    root,
    mount,
    turret: get('turretPivot'),
    gun: get('gunPivot'),
    recoil: get('gunRecoil'),
    flashes: [get('mgFlash_0'), get('mgFlash_1')].filter(Boolean),
    flashT: 0,
    missiles,
    rails: get('launchRail'),
    ramTubes: get('ramTubes'),
    ramRods: get('ramRods'),
    doors: get('hatchDoors'),
    posts: get('loaderPosts'),
    rockets: get('heliRockets'),
    rocketPush: null,
    spinners: [get('minigun_L'), get('minigun_R')].filter(Boolean),
    spin: 0,
    spinHold: 0,
    clocks: mount.weapons.map(() => createReloadClock()),
    /** Segundos desde el último disparo de cada arma. */
    since: mount.weapons.map(() => Infinity),
    climb: 0,
    rock: createRock(),
    aimYaw: 0,
    aimPitch: 0,
    /** Último proyectil que se fue: qué arma, cuál y hace cuánto (claimLaunch). */
    launched: { w: -1, k: -1, age: Infinity, claimed: true },
    /** Aviso de sonido de la recarga: (nombre, posición del mundo). */
    onCue: null,
    cueP: -1
  };
}

/**
 * Fila nueva del servidor: si a un arma de proyectil le falta uno más que antes, de ahí salió el que llega en ese mismo
 * snapshot (claimLaunch).
 * @param {any} rig
 * @param {Record<string, any>} row
 * @param {Record<string, any> | null} last
 */
export function rigRow(rig, row, last) {
  if (!last) return;
  for (let w = 0; w < rig.clocks.length; w++) {
    const spec = VEHICLE_WEAPONS[rig.mount.weapons[w]];
    const ammo = w === 0 ? row.tammo : row.tammo2;
    const before = w === 0 ? last.tammo : last.tammo2;
    if (spec.kind !== 'projectile' || !(before > ammo)) continue;
    rig.launched.w = w;
    rig.launched.k = spec.magSize - ammo - 1;
    rig.launched.age = 0;
    rig.launched.claimed = false;
  }
}

/**
 * Disparo (SHOT_FIRED) de un arma del vehículo: retroceso, balanceo, fogonazo y miniguns.
 * @param {any} rig
 * @param {number} w arma
 * @param {number} [barrel] boca (las miniguns se alternan)
 */
export function rigShot(rig, w, barrel = 0) {
  const id = rig.mount.weapons[w];
  const r = WEAPON_RECOIL[id];
  if (!r) return;
  rig.since[w] = 0;
  rig.climb = Math.min(0.05, rig.climb + r.climb);
  if (r.rock) kickRock(rig.rock, rig.aimYaw, r.rock);
  if (id === 'heli_minigun') rig.spinHold = MINIGUN.holdSec;
  if (rig.flashes.length && VEHICLE_WEAPONS[id].kind === 'bullet') {
    const f = rig.flashes[barrel % rig.flashes.length];
    f.visible = true;
    f.rotation.z = Math.random() * Math.PI;
    rig.flashT = FLASH_SEC;
  }
}

/** Misiles del camión: los que quedan, en su riel; recargando, los nuevos suben de la plataforma. */
function updateTruck(rig, pitch) {
  const clock = rig.clocks[0];
  const spec = VEHICLE_WEAPONS[rig.mount.weapons[0]];
  const reloading = clock.left > 0;
  if (reloading) truckReloadPose(1 - clock.left, _pose);
  for (let k = 0; k < rig.missiles.length; k++) {
    const m = rig.missiles[k];
    const loaded = roundLoaded(k, clock.ammo, spec.magSize);
    if (reloading) {
      m.node.visible = _pose.visible > 0;
      poseTruckReload(m.node, m.cradle, m.fins, rig.mount, k, _pose);
    } else {
      m.node.visible = loaded;
      if (m.moved !== false) {
        // En su sitio exacto, con las aletas abiertas
        const p = rig.mount.muzzles[k];
        m.node.position.set(p[0] - rig.mount.gun[0], p[1] - rig.mount.gun[1], p[2] - rig.mount.gun[2]);
        m.fins?.scale.set(1, 1, 1);
        if (m.cradle) m.cradle.visible = false;
      }
    }
    m.moved = reloading;
  }
  if (rig.doors) rig.doors.position.y = reloading ? -0.06 * _pose.door : 0;
  if (rig.posts) {
    if (reloading && rig.missiles[0]?.cradle) poseLoaderPosts(rig.posts, rig.missiles[0].cradle.position.y, _pose.arm > 0.01);
    else rig.posts.visible = false;
  }
  if (rig.ramTubes && rig.ramRods) poseTruckRams(rig.ramTubes, rig.ramRods, rig.mount, pitch);
}

/** Cohetes del Little Bird: cada uno en su tubo; recargando entran por parejas. Solo se tocan los que cambian. */
function updateRockets(rig) {
  const w = rig.mount.weapons.indexOf('heli_rocket');
  if (w < 0) return;
  const clock = rig.clocks[w];
  const mag = VEHICLE_WEAPONS.heli_rocket.magSize;
  rig.rocketPush ??= new Float32Array(mag).fill(-1);
  for (let k = 0; k < mag; k++) {
    const push = clock.left > 0 ? rocketReloadPush(k, mag, 1 - clock.left) : roundLoaded(k, clock.ammo, mag) ? 1 : 0;
    if (Math.abs(push - rig.rocketPush[k]) < 1e-4) continue;
    rig.rocketPush[k] = push;
    poseHeliRocket(rig.rockets, k, push);
  }
}

/** Sonidos de la recarga, una vez cada uno al pasar por su momento. */
function reloadCues(rig) {
  if (!rig.onCue) return;
  const cues = RELOAD_CUES[rig.mount.weapons[0]];
  if (cues) {
    const left = rig.clocks[0].left;
    const p = left > 0 ? 1 - left : 1;
    // Quien llega a media recarga no oye de golpe los que ya pasaron
    if (rig.cueP < 0 || p < rig.cueP) rig.cueP = left > 0 ? (p < 0.03 ? 0 : p) : 1;
    for (let i = 0; i < cues.length; i++) if (rig.cueP < cues[i][0] && p >= cues[i][0]) rig.onCue(cues[i][1], rig.root.position);
    rig.cueP = p;
  } else if (rig.rockets) {
    const w = rig.mount.weapons.indexOf('heli_rocket');
    const n = rig.clocks[w].left > 0 ? rocketPairsIn(VEHICLE_WEAPONS.heli_rocket.magSize, 1 - rig.clocks[w].left) : 0;
    if (n > rig.cueP && rig.cueP >= 0) rig.onCue('rocketIn', rig.root.position);
    rig.cueP = n;
  }
}

/**
 * Un fotograma de las armas del vehículo.
 * @param {any} rig
 * @param {Record<string, any>} row última fila del servidor (munición y recarga)
 * @param {number} yaw hacia dónde apunta el puesto (ejes del vehículo)
 * @param {number} pitch
 * @param {number} dt
 */
export function applyVehicleRig(rig, row, yaw, pitch, dt) {
  const { mount, clocks } = rig;
  for (let w = 0; w < clocks.length; w++) {
    const spec = VEHICLE_WEAPONS[mount.weapons[w]];
    const ammo = (w === 0 ? row.tammo : row.tammo2) ?? spec.magSize;
    stepReloadClock(clocks[w], ammo, (w === 0 ? row.treload : row.treload2) || 0, spec.reloadMs / 1000, dt);
    rig.since[w] += dt;
  }
  rig.launched.age += dt;
  rig.climb *= Math.exp(-9 * dt);
  stepRock(rig.rock, dt);
  // Rampa guardada (recta y horizontal) mientras sube la recarga
  let vy = yaw;
  let vp = pitch;
  if (rig.missiles.length && clocks[0].left > 0) {
    const stow = truckReloadPose(1 - clocks[0].left, _pose).stow;
    vy = wrap(yaw) * (1 - stow);
    vp = pitch * (1 - stow);
  } else if (mount.weapons[0] === 'tank_cannon' && clocks[0].left > 0) {
    // El cargador automático del T-72: el cañón sube al ángulo de carga, entra el obús y vuelve a apuntar
    const p = 1 - clocks[0].left;
    const load = ramp(p, 0.26, 0.4) * (1 - ramp(p, 0.76, 0.96));
    vp = pitch + (0.055 - pitch) * load;
  }
  rig.aimYaw = yaw;
  rig.aimPitch = pitch;
  if (rig.turret) rig.turret.rotation.y = vy;
  if (rig.gun) rig.gun.rotation.x = -(vp + rig.climb - (mount.gunRest || 0));
  if (rig.recoil) {
    const r = WEAPON_RECOIL[mount.weapons[0]];
    rig.recoil.position.z = r ? -r.kickM * recoilAt(rig.since[0], r) : 0;
  }
  if (rig.missiles.length) updateTruck(rig, vp + rig.climb);
  if (rig.rockets) updateRockets(rig);
  if (rig.spinners.length) {
    rig.spinHold -= dt;
    rig.spin = stepMinigunSpin(rig.spin, rig.spinHold > 0, dt);
    if (rig.spin > 0) for (let i = 0; i < rig.spinners.length; i++) rig.spinners[i].rotation.z += (i ? -1 : 1) * rig.spin * MINIGUN.maxRad * dt;
  }
  if (rig.flashT > 0) {
    rig.flashT -= dt;
    if (rig.flashT <= 0) for (const f of rig.flashes) f.visible = false;
  }
  reloadCues(rig);
}

/**
 * Vehículo destruido: el arma se vence hasta su tope de abajo, la torreta se ladea un poco y no quedan fogonazos ni
 * elevadores a medias. Los misiles y cohetes que no se dispararon siguen en su sitio.
 * @param {any} rig
 * @param {number} t s desde que estalló
 */
export function wreckRig(rig, t) {
  if (t > 1.2 && rig.wrecked) return;
  rig.wrecked = t > 1.2;
  const k = ramp(t, 0.05, 1);
  const { mount } = rig;
  if (rig.wreckFrom === undefined) {
    rig.wreckFrom = rig.gun ? rig.gun.rotation.x : 0;
    for (const f of rig.flashes) f.visible = false;
    if (rig.recoil) rig.recoil.position.z = 0;
  }
  if (rig.gun) {
    const down = -(Math.max(mount.pitchMin, -0.14) - (mount.gunRest || 0));
    rig.gun.rotation.x = rig.wreckFrom + (down - rig.wreckFrom) * k;
    if (rig.ramTubes && rig.ramRods) poseTruckRams(rig.ramTubes, rig.ramRods, mount, (mount.gunRest || 0) - rig.gun.rotation.x);
  }
  if (rig.turret) rig.turret.rotation.z = 0.05 * k;
}

/**
 * Punta y orientación del riel o tubo del que acaba de salir un proyectil de ese tipo, en el mundo; false si este
 * vehículo no lanzó ninguno ahora mismo. Se llama cada fotograma mientras el proyectil se separa del riel.
 * @param {any} rig
 * @param {number} k cuál
 * @param {number} w arma
 * @param {THREE.Vector3} pos
 * @param {THREE.Quaternion} quat
 */
export function launchSlotWorld(rig, w, k, pos, quat) {
  const id = rig.mount.weapons[w];
  if (id === 'truck_missile' && rig.rails) {
    const p = rig.mount.muzzles[k];
    if (!p) return false;
    rig.rails.updateWorldMatrix(true, false);
    pos.set(p[0] - rig.mount.gun[0], p[1] - rig.mount.gun[1], p[2] - rig.mount.gun[2]).applyMatrix4(rig.rails.matrixWorld);
    rig.rails.getWorldQuaternion(quat);
    return true;
  }
  if (id === 'heli_rocket' && rig.rockets) {
    rig.rockets.updateWorldMatrix(true, false);
    heliRocketAt(k, _rail).applyMatrix4(rig.rockets.matrixWorld);
    pos.copy(_rail);
    rig.rockets.getWorldQuaternion(quat);
    return true;
  }
  return false;
}

/**
 * ¿Salió de este vehículo el proyectil `projectile` que se acaba de ver? Devuelve de qué arma y cuál, una vez.
 * @param {any} rig
 * @param {string} projectile
 * @returns {{ w: number, k: number } | null}
 */
export function claimLaunch(rig, projectile) {
  const l = rig.launched;
  if (l.claimed || l.age > CLAIM_SEC || VEHICLE_WEAPONS[rig.mount.weapons[l.w]]?.projectile !== projectile) return null;
  l.claimed = true;
  return { w: l.w, k: l.k };
}

/** Ventana de expulsión de cada ametralladora respecto al pivote del arma (m; −X, la derecha del artillero). */
const EJECT = Object.freeze({
  turret_m2: [[-0.1, 0.0, 0.2]],
  turret_m240: [[-0.07, -0.04, 0.12]],
  heli_minigun: [[0.94, -0.04, 0.0], [-0.94, -0.04, 0.0]]
});
/**
 * @param {any} rig
 * @param {string | undefined} weapon
 * @param {number} barrel
 * @param {THREE.Vector3} out
 */
export function ejectWorld(rig, weapon, barrel, out) {
  const list = EJECT[weapon];
  if (!list || !rig.gun) return null;
  const p = list[barrel % list.length];
  rig.gun.updateWorldMatrix(true, false);
  return out.set(p[0], p[1], p[2]).applyMatrix4(rig.gun.matrixWorld);
}

/** Largo del misil (para el rebufo: sale por la cola). */
export const LAUNCH_TAIL = Object.freeze({ truck_missile: TRUCK_MISSILE.length, heli_rocket: 0.95 });
