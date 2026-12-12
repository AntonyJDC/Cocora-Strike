// client/js/player/killcam.js
// Repetición al morir (killcam): los últimos 10 s vistos desde los ojos de quien te eliminó, con sus manos y su arma
// (killcamViewmodel.js), hasta el momento en que te mata, que va en cámara lenta. Tú y los demás salen como dobles
// (avatares aparte, animados con lo grabado en replayRecorder.js). Si te alcanzó su dron, la vista es la del dron.
// Mientras dura: «REPETICIÓN», quién te eliminó con qué arma y a qué distancia, y su mira. Espacio, clic o Escape la
// saltan. Al acabar se vuelve al espectador que ya seguía a quien te eliminó.

import * as THREE from 'three';
import { syncShieldProp } from './shieldProp.js';
import { killcamTimeline, povAim } from './replayRecorder.js';
import {
  MOVE_MODE, PLAYER_STATE, PLAYER_EYE_HEIGHT, PLAYER_CROUCH_EYE_HEIGHT, PLAYER_SLIDE_EYE_HEIGHT, PLAYER_PRONE_EYE_HEIGHT
} from '/shared/mapData.js';
import { VEHICLE_TYPES } from '/shared/vehicles.js';
import { createVehicleModel } from '../world/vehicleModels.js';
import { DRONE_TYPES } from '/shared/drones.js';
import { WEAPON_VARIANTS } from '/shared/weaponVariants.js';
import { WEAPONS } from '/shared/config.js';
import { createDroneModel, droneGroups } from '../world/drones.js';
import { GAME_FONT } from '../ui/gameFont.js';

/** Proyectiles que salen: los que pasan a esta distancia del asesino o de la víctima (m). */
const PROJECTILE_NEAR_M = 80;
/** Drones que salen: los del asesino y los que pasan a esta distancia de los dos (m). */
const DRONE_NEAR_M = 60;
/** Explosiones que salen: a esta distancia de la víctima (m). */
const EXPLOSION_NEAR_M = 120;
/** Lo que te alcanzó «acabó» cerca de ti: a esta distancia de la víctima al morir (m). */
const HIT_NEAR_M = 14;
/** Otros jugadores que salen: los que pasan a esta distancia de alguno de los dos (m), como mucho MAX_BYSTANDERS. */
const BYSTANDER_NEAR_M = 90;
const MAX_BYSTANDERS = 8;
const POV_FOV = 72;
/** Capa que la cámara no dibuja (por capas y no con visible: el recorte de botín por distancia lo volvería a mostrar). */
const HIDDEN_LAYER = 5;
/** Muertes que no son de un disparo apuntado: la vista no se fuerza hacia ti. */
const UNAIMED_REASONS = new Set(['explosion', 'fire', 'drone', 'vehicle', 'runover']);
/** Cerca de la muerte, los otros tiros (fallados por la dispersión) no desvían la vista (ms). */
const KILL_AIM_MS = 300;
/** Ojos sentado en un vehículo, sobre la posición del cuerpo (m). */
const SEATED_EYE_HEIGHT = 1.4;
const DRONE_ROTOR_SPIN = { atlas: 38, halcon: 22 };
const DRONE_ROTOR_GROUP = /^(H[ée]lice_|rotor_helice)/;
const ROCKET_TYPES = new Set(['rocket', 'javelin', 'uav_missile', 'veh_missile', 'heli_rocket', 'tank_shell']);

/** Vehículos que salen en la repetición: los que ocupan los dos y los que pasan a esta distancia de ellos (m). */
const VEHICLE_NEAR_M = 45;
const MAIN_ROTOR_RAD_S = 42;
const TAIL_ROTOR_RAD_S = 95;

const _muzzle = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _look = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _box = new THREE.Box3();
const _lookTmp = new THREE.Vector3();
const _aim = { yaw: 0, pitch: 0 };

/** Altura de los ojos según cómo iba en ese fotograma. */
function eyeHeight(f) {
  if (f.veh) return SEATED_EYE_HEIGHT;
  if (f.sliding) return PLAYER_SLIDE_EYE_HEIGHT;
  if (String(f.mode).startsWith('prone')) return PLAYER_PRONE_EYE_HEIGHT;
  if (f.crouch || f.mode === MOVE_MODE.CROUCH_IDLE || f.mode === MOVE_MODE.CROUCH_WALK) return PLAYER_CROUCH_EYE_HEIGHT;
  return PLAYER_EYE_HEIGHT;
}

/** Interfaz de la repetición (DOM; los nombres van como texto, nunca como HTML). */
function createKillcamUi() {
  const style = document.createElement('style');
  style.textContent = `
    #killcam { position: fixed; inset: 0; pointer-events: none; z-index: 45; opacity: 0; visibility: hidden;
      transition: opacity .25s, visibility 0s .25s;
      font-family: ${GAME_FONT}; text-transform: uppercase; color: #fff; }
    #killcam.on { opacity: 1; visibility: visible; transition: opacity .25s; }
    body.killcam-on #hud-screen, body.killcam-on #damage-indicator, body.killcam-on #damage-flash,
    body.killcam-on #storm-vignette { visibility: hidden; }
    #killcam .kc-vig { position: absolute; inset: 0;
      background: linear-gradient(180deg, rgba(0,0,0,.65), transparent 14%, transparent 68%, rgba(0,0,0,.85)),
        radial-gradient(ellipse at center, transparent 62%, rgba(10,0,0,.5) 100%); }
    #killcam .kc-cross { position: absolute; left: 50%; top: 50%; width: 4px; height: 4px; margin: -2px 0 0 -2px;
      border-radius: 50%; background: #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.7); }
    #killcam .kc-hit { position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px;
      opacity: 0; transform: scale(1.7); }
    #killcam .kc-hit.go { opacity: 1; transform: scale(1); transition: transform .15s ease-out; }
    #killcam .kc-hit i { position: absolute; left: 50%; top: 50%; width: 8px; height: 2px; margin: -1px 0 0 -4px;
      background: #ff3b3b; box-shadow: 0 0 2px #000; }
    #killcam .kc-hit i:nth-child(1) { transform: rotate(45deg) translateX(-9px); }
    #killcam .kc-hit i:nth-child(2) { transform: rotate(135deg) translateX(-9px); }
    #killcam .kc-hit i:nth-child(3) { transform: rotate(225deg) translateX(-9px); }
    #killcam .kc-hit i:nth-child(4) { transform: rotate(315deg) translateX(-9px); }
    #killcam .kc-tag { position: absolute; top: 20px; left: 28px; display: flex; gap: 10px; align-items: center;
      font-size: 24px; font-weight: 700; font-style: italic; line-height: 1; letter-spacing: .18em; text-shadow: 0 2px 6px #000; }
    #killcam .kc-dot { width: 11px; height: 11px; border-radius: 50%; background: #ff3b3b; box-shadow: 0 0 12px #ff3b3b; }
    /* Solo parpadea con la repetición en pantalla: oculta seguía animándose toda la partida */
    #killcam.on .kc-dot { animation: kcBlink 1s steps(2) infinite; }
    @keyframes kcBlink { 50% { opacity: .2 } }
    #killcam .kc-slow { position: absolute; top: 52px; left: 49px; white-space: nowrap; font-size: 13px; line-height: 1;
      letter-spacing: .28em; color: #facc15; text-shadow: 0 2px 6px #000; opacity: 0; transition: opacity .2s; }
    #killcam .kc-slow.on { opacity: 1; }
    #killcam .kc-plate { position: absolute; left: 50%; bottom: 58px; transform: translate(-50%, 14px); width: max-content;
      max-width: 94vw; text-align: center; opacity: 0; transition: opacity .35s .15s, transform .35s .15s; }
    #killcam.on .kc-plate { opacity: 1; transform: translate(-50%, 0); }
    #killcam .kc-k { font-size: 13px; line-height: 1; letter-spacing: .42em; color: #ff6b6b; text-shadow: 0 1px 4px #000; }
    #killcam .kc-name { font-size: 40px; font-weight: 700; font-style: italic; line-height: 1.15; padding: 0 70px 3px;
      text-shadow: 0 3px 0 rgba(0,0,0,.65);
      background: linear-gradient(90deg, transparent, #ff3b3b 30%, #ff3b3b 70%, transparent) center bottom / 100% 3px no-repeat; }
    #killcam .kc-meta { font-size: 15px; line-height: 1; letter-spacing: .16em; color: #e2e8f0; margin-top: 8px;
      text-shadow: 0 1px 4px #000; }
    #killcam .kc-skip { position: absolute; left: 28px; bottom: 22px; font-size: 13px; line-height: 1; letter-spacing: .18em;
      color: rgba(255,255,255,.8); text-shadow: 0 1px 3px #000; }
    #killcam .kc-skip b { padding: 1px 6px; background: #fff; color: #0b0b10; text-shadow: none; margin-right: 8px;
      letter-spacing: .04em; }
    #killcam .kc-prog { position: absolute; left: 0; bottom: 0; height: 3px; width: 0; background: #ff3b3b; }
    @media (max-width: 760px) { #killcam .kc-skip { bottom: auto; top: 24px; left: auto; right: 16px; }
      #killcam .kc-name { font-size: 28px; padding: 0 30px 3px; } }
  `;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'killcam';
  const el = (cls, parent = root, tag = 'div') => {
    const e = document.createElement(tag);
    e.className = cls;
    parent.appendChild(e);
    return e;
  };
  el('kc-vig');
  el('kc-cross');
  const hit = el('kc-hit'); // la marca de baja: cuatro trazos cortos alrededor de la mira
  for (let i = 0; i < 4; i++) el('', hit, 'i');
  const tag = el('kc-tag');
  el('kc-dot', tag);
  tag.appendChild(document.createTextNode('REPETICIÓN'));
  const slow = el('kc-slow');
  slow.textContent = 'CÁMARA LENTA';
  const plate = el('kc-plate');
  const k = el('kc-k', plate);
  k.textContent = 'Te eliminó';
  const name = el('kc-name', plate);
  const meta = el('kc-meta', plate);
  const skip = el('kc-skip');
  const kb = document.createElement('b');
  kb.textContent = 'Espacio';
  skip.append(kb, document.createTextNode('Saltar repetición'));
  const prog = el('kc-prog');
  document.body.appendChild(root);
  return {
    show(killerName, metaText) {
      name.textContent = killerName || 'Desconocido';
      meta.textContent = metaText || '';
      hit.classList.remove('go');
      root.classList.add('on');
      document.body.classList.add('killcam-on');
    },
    hide() {
      root.classList.remove('on');
      document.body.classList.remove('killcam-on');
      slow.classList.remove('on');
    },
    setSlow(on) {
      slow.classList.toggle('on', on);
    },
    setProgress(k) {
      prog.style.width = `${Math.round(Math.max(0, Math.min(1, k)) * 1000) / 10}%`;
    },
    /** La marca de baja sobre la mira. */
    setKill(on) {
      hit.classList.toggle('go', on);
    }
  };
}

/** Nombre de lo que lanzó un proyectil (para la tarjeta). */
function projectileLabel(type) {
  const variant = WEAPON_VARIANTS.throwable.find((v) => v.id === type);
  if (variant) return variant.label;
  if (type === 'uav_missile') return DRONE_TYPES.halcon?.name || 'Misil del dron';
  if (type === 'uav_gbu12') return DRONE_TYPES.halcon?.name || 'Bomba del dron';
  const weapon = Object.values(WEAPONS).find((w) => w.projectile === type);
  return weapon?.name || 'Explosivo';
}

/**
 * @param {{
 *   scene: THREE.Scene, camera: THREE.PerspectiveCamera, recorder: ReturnType<import('./replayRecorder.js').createReplayRecorder>,
 *   makeAvatar: (info: object) => any,
 *   viewmodel: ReturnType<import('./killcamViewmodel.js').createKillcamViewmodel>,
 *   emitShot: (shot: object, muzzle: THREE.Vector3 | null, firstPerson: boolean) => void,
 *   realVehicleRoot?: (id: string) => THREE.Object3D | null,
 *   deathCrate?: (pos: {x:number,z:number}) => THREE.Object3D | null,
 *   makeProjectile?: (type: string) => THREE.Object3D, disposeProjectile?: (mesh: THREE.Object3D) => void,
 *   explode?: (data: object) => void
 * }} deps  viewmodel: las manos y el arma del que te mató  makeProjectile/disposeProjectile: mallas de granadas y cohetes; explode: estallido con su sonido  realVehicleRoot: el vehículo de verdad (se oculta mientras su doble sale en la repetición)
 */
export function createKillcam({
  scene, camera, recorder, makeAvatar, viewmodel, emitShot, realVehicleRoot = null, deathCrate = null,
  makeProjectile = null, disposeProjectile = null, explode = null
}) {
  let ui = null;
  let st = null; // repetición en curso
  const fA = recorder.makeFrame();
  const fB = recorder.makeFrame();
  const shotsBuf = [];

  function makeGhost(id) {
    const info = recorder.info(id);
    if (!info) return null;
    const av = makeAvatar(info);
    if (!av) return null;
    av.setAnimationStride?.(1);
    av.root.traverse((o) => { if (o.isSprite) o.visible = false; }); // sin la placa del nombre
    scene.add(av.root);
    return av;
  }

  function poseGhost(av, f, dt, dead) {
    if (!av) return;
    av.root.position.set(f.x, f.y, f.z);
    av.root.rotation.set(0, f.yaw, 0);
    av.setWeapon?.(f.equipped);
    av.setAds?.(f.ads);
    av.animate(f.phase, dead ? PLAYER_STATE.DEAD : f.state, f.equipped, f.pitch, f.mode, dt, f.sliding, f.crouch, f.healing, f.speed, -1);
    syncShieldProp(av, { hp: f.shield, equipped: f.equipped, state: f.state, alive: !dead, healing: f.healing, moveMode: f.mode });
  }

  const fV = recorder.makeFrame();

  /** Dobles de los vehículos de la escena: los que llevan a alguno de los dos o pasan cerca de ellos. */
  function makeVehicleGhosts(killerId, victimId, t0, t1) {
    const out = [];
    const step = 250;
    for (const vid of recorder.idsWithPrefix('veh:')) {
      const range = recorder.range(vid);
      const info = recorder.info(vid);
      if (!range || !info || range[1] < t0 || range[0] > t1 || !VEHICLE_TYPES[info.vehicleType]) continue;
      let used = false;
      for (let t = t0; t <= t1 && !used; t += step) {
        recorder.sample(vid, t, fV);
        for (const pid of [killerId, victimId]) {
          if (!recorder.sample(pid, t, fA)) continue;
          if (fA.veh === info.vehicleId || Math.hypot(fA.x - fV.x, fA.y - fV.y, fA.z - fV.z) < VEHICLE_NEAR_M) {
            used = true;
            break;
          }
        }
      }
      if (!used) continue;
      const root = createVehicleModel(info.vehicleType);
      scene.add(root);
      const real = realVehicleRoot?.(info.vehicleId) ?? null;
      if (real) real.visible = false;
      out.push({ vid, vehicleId: info.vehicleId, type: info.vehicleType, root, real });
    }
    return out;
  }

  /** Coloca un vehículo doble con su pose grabada en rt (ruedas, dirección y rotores como vehicles.js). */
  function poseVehicle(g, rt, rdt) {
    if (!recorder.sample(g.vid, rt, fV)) return;
    const r = g.root;
    r.position.set(fV.x, fV.y, fV.z);
    r.rotation.order = 'YXZ';
    r.rotation.set(-fV.pitch, fV.yaw, fV.roll);
    const parts = r.userData.parts;
    if (!parts) return;
    const wr = VEHICLE_TYPES[g.type].wheels[0]?.r || 0.4;
    for (const w of parts.wheels) w.rotation.x += (fV.speed * rdt) / wr;
    for (const p of parts.steerPivots) p.rotation.y = -fV.steer;
    const mount = VEHICLE_TYPES[g.type].mounts?.[0];
    if (mount) {
      g.turret ??= r.getObjectByName('turretPivot') || null;
      g.gun ??= r.getObjectByName('gunPivot') || null;
      if (g.turret) g.turret.rotation.y = fV.look;
      if (g.gun) g.gun.rotation.x = -(fV.phase - (mount.gunRest || 0));
    }
    if (parts.mainRotor) {
      parts.mainRotor.rotation.y += fV.rotor * MAIN_ROTOR_RAD_S * rdt;
      if (parts.tailRotor) parts.tailRotor.rotation.x += fV.rotor * TAIL_ROTOR_RAD_S * rdt;
      if (parts.rotorBlur) parts.rotorBlur.visible = fV.rotor > 0.7;
    }
    r.updateMatrixWorld(true);
  }

  /** El doble sentado: manos a los mandos de su vehículo doble (o se sueltan al bajar). */
  function seatGhost(av, f, vehicles) {
    const g = f?.veh ? vehicles.find((v) => v.vehicleId === f.veh) : null;
    av?.setVehicleSeat?.(g ? g.root : null, g?.type, f?.seat ?? -1);
  }

  /** ¿La pista `id` pasa a menos de `near` m del asesino o de la víctima entre t0 y t1? */
  function passesNear(id, killerId, victimId, t0, t1, near) {
    const range = recorder.range(id);
    if (!range || range[1] < t0 || range[0] > t1) return false;
    const a = Math.max(t0, range[0]);
    const b = Math.min(t1, range[1]);
    for (let t = a; t <= b + 1; t += 120) {
      recorder.sample(id, Math.min(t, b), fV);
      for (const pid of [killerId, victimId]) {
        if (recorder.sample(pid, Math.min(t, b), fA) && Math.hypot(fA.x - fV.x, fA.y - fV.y, fA.z - fV.z) < near) return true;
      }
    }
    return false;
  }

  /** Dobles de las granadas, cohetes y morteros que vuelan cerca de los dos. */
  function makeProjectileGhosts(killerId, victimId, t0, t1) {
    const out = [];
    if (!makeProjectile) return out;
    for (const id of recorder.idsWithPrefix('prj:')) {
      const info = recorder.info(id);
      if (!info || !passesNear(id, killerId, victimId, t0, t1, PROJECTILE_NEAR_M)) continue;
      let mesh = null;
      try {
        mesh = makeProjectile(info.type);
      } catch {
        mesh = null;
      }
      if (!mesh) continue;
      mesh.visible = false;
      scene.add(mesh);
      out.push({ id, type: info.type, mesh, range: recorder.range(id), rocket: ROCKET_TYPES.has(info.type), spin: 7 + Math.random() * 5 });
    }
    return out;
  }

  /** Coloca un proyectil doble: solo se ve mientras vuela; los cohetes miran hacia donde van y con el motor encendido. */
  function poseProjectile(g, rt, rdt) {
    const [a, b] = g.range;
    const flying = rt >= a && rt <= b;
    g.mesh.visible = flying;
    if (!flying) return;
    recorder.sample(g.id, rt, fV);
    g.mesh.position.set(fV.x, fV.y, fV.z);
    recorder.sample(g.id, Math.min(b, rt + 40), fA);
    _fwd.set(fA.x - fV.x, fA.y - fV.y, fA.z - fV.z);
    if (g.rocket) {
      if (_fwd.lengthSq() > 1e-6) g.mesh.lookAt(_lookTmp.copy(g.mesh.position).add(_fwd));
      if (g.mesh.userData.flame) g.mesh.userData.flame.visible = rt - a > 120;
    } else {
      g.mesh.rotation.x += g.spin * rdt;
      g.mesh.rotation.z += g.spin * 0.6 * rdt;
    }
  }

  /** Dobles de los drones: los del asesino y los que pasan cerca de los dos. */
  function makeDroneGhosts(killerId, victimId, t0, t1) {
    const out = [];
    for (const id of recorder.idsWithPrefix('drn:')) {
      const info = recorder.info(id);
      const spec = info && DRONE_TYPES[info.type];
      if (!spec) continue;
      const range = recorder.range(id);
      if (!range || range[1] < t0 || range[0] > t1) continue;
      if (info.owner !== killerId && !passesNear(id, killerId, victimId, t0, t1, DRONE_NEAR_M)) continue;
      const root = new THREE.Group();
      const holder = new THREE.Group();
      const model = createDroneModel(spec.model);
      if (model) {
        _box.setFromObject(model);
        model.position.y -= (_box.min.y + _box.max.y) / 2;
        holder.add(model);
      }
      root.add(holder);
      root.visible = false;
      scene.add(root);
      const groups = model ? droneGroups(model) : new Map();
      // Lo que ya había disparado el Halcón no se ve (aproximado: lo disparado al final de la grabación)
      for (const name of info.fired || []) {
        const g = groups.get(name);
        if (g) g.pivot.visible = false;
      }
      const rotors = [...groups].filter(([name]) => DRONE_ROTOR_GROUP.test(name)).map(([, g]) => g);
      out.push({ id, type: info.type, owner: info.owner, root, holder, rotors, range });
    }
    return out;
  }

  function poseDrone(g, rt, rdt) {
    const [a, b] = g.range;
    g.root.visible = rt >= a - 50 && rt <= b + 50;
    if (!g.root.visible) return;
    recorder.sample(g.id, rt, fV);
    g.root.position.set(fV.x, fV.y, fV.z);
    g.root.rotation.set(0, fV.yaw, 0);
    g.holder.rotation.x = fV.pitch;
    g.holder.rotation.z = fV.roll;
    const spin = (DRONE_ROTOR_SPIN[g.type] || 30) * rdt * Math.PI * 2;
    for (const r of g.rotors) r.pivot.rotation[r.axis] += spin;
  }

  /**
   * Lo que de verdad te alcanzó y no es una bala: un proyectil o un dron que acaba cerca de ti al morir. Su nombre va
   * en la tarjeta y, si es el dron, la repetición se ve desde él.
   */
  function pickFocus(projectiles, drones, killerId, victimId, tDeath, reason) {
    if (!recorder.sample(victimId, tDeath, fB)) return null;
    const nearVictim = (id, t) => recorder.sample(id, t, fV) && Math.hypot(fV.x - fB.x, fV.y - fB.y, fV.z - fB.z) < HIT_NEAR_M;
    // Proyectil: el último que termina su vuelo cerca de la víctima, poco antes de morir
    let best = null;
    for (const g of projectiles) {
      const end = g.range[1];
      if (end < tDeath - 1800 || end > tDeath + 500 || !nearVictim(g.id, end)) continue;
      if (!best || end > best.range[1]) best = g;
    }
    if (best) return { kind: 'projectile', id: best.id, from: Math.max(best.range[0], tDeath - 2600), to: best.range[1], label: projectileLabel(best.type) };
    // Dron: el del asesino si estaba cerca de la víctima al morir (o la mató un dron)
    for (const g of drones) {
      if (g.owner !== killerId) continue;
      if (reason === 'drone' || nearVictim(g.id, Math.min(tDeath, g.range[1]))) {
        return { kind: 'drone', id: g.id, from: Math.max(g.range[0], tDeath - 2600), to: Math.min(g.range[1], tDeath), label: DRONE_TYPES[g.type]?.name || 'Dron' };
      }
    }
    return null;
  }

  /** Dobles de los demás jugadores que pasaban por ahí (los de verdad se ocultan: están donde están ahora). */
  function makeBystanders(killerId, victimId, t0, t1) {
    const out = [];
    for (const id of recorder.idsWithPrefix('')) {
      if (out.length >= MAX_BYSTANDERS) break;
      if (id.includes(':') || id === killerId || id === victimId) continue;
      if (!passesNear(id, killerId, victimId, t0, t1, BYSTANDER_NEAR_M)) continue;
      const av = makeGhost(id);
      if (av) out.push({ id, av, range: recorder.range(id), frame: recorder.makeFrame() });
    }
    return out;
  }

  function poseBystander(g, rt, rdt, vehicles) {
    // Solo mientras hay grabación suya (si murió o aún no había aparecido, no sale)
    g.av.root.visible = rt >= g.range[0] - 100 && rt <= g.range[1] + 100;
    if (!g.av.root.visible || !recorder.sample(g.id, rt, g.frame)) return;
    seatGhost(g.av, g.frame, vehicles);
    poseGhost(g.av, g.frame, rdt, false);
  }

  /** Termina la repetición. */
  function finish() {
    if (!st) return;
    viewmodel.stop();
    st.crate?.traverse((o) => o.layers.set(0));
    for (const g of [st.killer, st.victim, ...st.bystanders.map((b) => b.av)]) {
      if (!g) continue;
      g.root.removeFromParent();
      g.dispose?.();
    }
    for (const v of st.vehicles) {
      v.root.removeFromParent(); // el modelo comparte geometría y materiales con los de verdad: no se liberan
      if (v.real) v.real.visible = true;
    }
    for (const p of st.projectiles) {
      p.mesh.removeFromParent();
      disposeProjectile?.(p.mesh);
    }
    for (const d of st.drones) d.root.removeFromParent(); // recursos compartidos con los de verdad
    camera.fov = st.savedFov;
    camera.updateProjectionMatrix();
    ui?.hide();
    window.removeEventListener('keydown', st.onKey, true);
    window.removeEventListener('mousedown', st.onKey, true);
    st = null;
  }

  return {
    /** Si hay una repetición en marcha. */
    get active() {
      return st !== null;
    },
    /** Para depurar: tramo, tiempo de la repetición y dónde están los dobles. */
    get debug() {
      return st
        ? { phase: st.phase, rt: st.rt - st.tl.tDeath, killer: st.killer.root.position.toArray(), victim: st.victim.root.position.toArray() }
        : null;
    },
    /**
     * Empieza la repetición de tu muerte. false si no hay grabación suficiente (sin asesino, tormenta, caída...).
     * @param {{ victimId: string, killerId: string | null, killerName: string, weaponLabel?: string, reason?: string,
     *   tDeath: number }} o
     *   reason: motivo de la muerte del servidor ('explosion', 'drone', 'vehicle', o el arma)
     */
    start({ victimId, killerId, killerName, weaponLabel, reason = '', tDeath }) {
      finish();
      if (!killerId || killerId === victimId) return false;
      const rk = recorder.range(killerId);
      const rv = recorder.range(victimId);
      if (!rk || !rv) return false;
      // El asesino tiene que estar grabado hasta la muerte y los dos al menos un segundo antes
      if (rk[1] < tDeath - 1500 || rv[1] < tDeath - 1500) return false;
      const first = Math.max(rk[0], rv[0]);
      if (tDeath - first < 1000) return false;
      const killer = makeGhost(killerId);
      const victim = makeGhost(victimId);
      if (!killer || !victim) {
        killer?.dispose?.();
        victim?.dispose?.();
        return false;
      }
      ui ??= createKillcamUi();
      const tl = killcamTimeline(tDeath, first);
      const vehicles = makeVehicleGhosts(killerId, victimId, tl.start, tl.end);
      const projectiles = makeProjectileGhosts(killerId, victimId, tl.start, tl.end);
      const drones = makeDroneGhosts(killerId, victimId, tl.start, tl.end);
      const bystanders = makeBystanders(killerId, victimId, tl.start, tl.end);
      const focus = pickFocus(projectiles, drones, killerId, victimId, tDeath, reason);
      recorder.sample(killerId, tDeath, fA);
      recorder.sample(victimId, tDeath, fB);
      const dist = Math.hypot(fA.x - fB.x, fA.y - fB.y, fA.z - fB.z);
      // Arma: la del disparo; si fue un explosivo o un dron, lo que te alcanzó; si te atropelló, su vehículo
      let label = weaponLabel || focus?.label || '';
      if (!label && fA.veh) label = VEHICLE_TYPES[vehicles.find((v) => v.vehicleId === fA.veh)?.type]?.name || '';
      ui.show(killerName, [label, `${Math.round(dist)} m`].filter(Boolean).join(' · '));
      // Hacia dónde mira en cada disparo; en el que te mata, a tu pecho
      let aimShots = recorder.shotsBetween(tl.start, tl.end + 400).filter((s) => s.shooterId === killerId);
      const aimed = !UNAIMED_REASONS.has(reason);
      if (aimed) {
        const chest = { x: fB.x, y: fB.y + eyeHeight(fB) * 0.7, z: fB.z };
        aimShots = aimShots.filter((s) => Math.abs(s.t - tDeath) > KILL_AIM_MS);
        aimShots.push({ t: tDeath, endPoint: chest });
      }
      st = {
        tl,
        rt: tl.start,
        killerId,
        victimId,
        killer,
        victim,
        vehicles,
        projectiles,
        drones,
        bystanders,
        focus,
        crate: null,
        aimShots,
        aimed,
        explosive: Boolean(focus) || reason === 'explosion' || reason === 'drone',
        boomN: 0,
        ids: new Set([killerId, victimId]),
        savedFov: camera.fov,
        fov: null,
        startedAt: performance.now(),
        phase: '',
        yaw: null,
        pitch: 0,
        eye: PLAYER_EYE_HEIGHT,
        onKey: null
      };
      // Saltar: Espacio, Escape o clic (se consume para que no dispare ni abra menús)
      st.onKey = (e) => {
        if (e.type === 'keydown' && e.code !== 'Space' && e.code !== 'Escape' && e.code !== 'Enter') return;
        if (e.target?.closest?.('#death-info')) return; // el botón de la información no la salta
        e.preventDefault();
        e.stopPropagation();
        finish();
      };
      window.addEventListener('keydown', st.onKey, true);
      window.addEventListener('mousedown', st.onKey, true);
      // Pose inicial sin saltos (unos pasos de animación para no empezar en pose T)
      recorder.sample(killerId, tl.start, fA);
      recorder.sample(victimId, tl.start, fB);
      for (const v of vehicles) poseVehicle(v, tl.start, 0);
      for (const p of projectiles) poseProjectile(p, tl.start, 0);
      for (const d of drones) poseDrone(d, tl.start, 0);
      seatGhost(killer, fA, vehicles);
      seatGhost(victim, fB, vehicles);
      for (let i = 0; i < 6; i++) {
        poseGhost(killer, fA, 0.05, false);
        poseGhost(victim, fB, 0.05, false);
      }
      killer.root.visible = false; // se ve desde sus ojos
      // Las armas que saca en el tramo, para que sus modelos se carguen antes de que le toque usarlas
      const weapons = new Set();
      for (let t = tl.start; t <= tl.end; t += 250) if (recorder.sample(killerId, t, fA)) weapons.add(fA.equipped);
      viewmodel.start(recorder.info(killerId), weapons);
      return true;
    },

    /**
     * Solo quedan `ms` antes de que algo la corte (la siguiente ronda): salta hacia adelante para que se vea la muerte.
     */
    fitInto(ms) {
      if (!st) return;
      const AFTER_MS = 3000; // lo que tardan la cámara lenta y el remate
      const from = st.tl.tDeath - Math.max(1200, ms - AFTER_MS);
      if (from <= st.rt) return;
      st.rt = from;
      st.yaw = null; // sin barrido de cámara en el salto
    },

    /** Para la repetición (p. ej. al volver a la sala). */
    stop: () => finish(),

    /**
     * Avanza la repetición y coloca la cámara (después de la cámara del espectador, que queda tapada).
     * @param {number} dt s reales del fotograma
     * @returns {boolean} si sigue activa
     */
    update(dt) {
      if (!st) return false;
      const { tl } = st;
      // Tope de tiempo real (a muy pocos FPS la repetición se haría eterna)
      if (performance.now() - st.startedAt > 20000) {
        finish();
        return false;
      }
      const speed = tl.speedAt(st.rt);
      const prevRt = st.rt;
      st.rt = Math.min(tl.end, st.rt + dt * 1000 * speed);
      const rdt = (st.rt - prevRt) / 1000; // segundos de la repetición (cámara lenta = pasos pequeños)
      const dead = st.rt >= tl.tDeath;

      // Primero los vehículos: los conductores se agarran a los mandos ya colocados
      for (const v of st.vehicles) poseVehicle(v, st.rt, rdt);
      for (const p of st.projectiles) poseProjectile(p, st.rt, rdt);
      for (const d of st.drones) poseDrone(d, st.rt, rdt);
      for (const b of st.bystanders) poseBystander(b, st.rt, rdt, st.vehicles);
      recorder.sample(st.killerId, st.rt, fA);
      recorder.sample(st.victimId, Math.min(st.rt, tl.tDeath), fB);
      // La caja que dejaste al morir (con su haz de luz) ya está en el mundo y te taparía en la repetición
      if (!st.crate && deathCrate) {
        st.crate = deathCrate(fB);
        st.crate?.traverse((o) => o.layers.set(HIDDEN_LAYER));
      }
      seatGhost(st.killer, fA, st.vehicles);
      seatGhost(st.victim, dead ? null : fB, st.vehicles);
      poseGhost(st.killer, fA, rdt, false);
      poseGhost(st.victim, fB, rdt, dead);

      // ---- Cámara: sus ojos, o su dron mientras vuela hacia ti ----
      const phase = tl.phaseAt(st.rt);
      st.phase = phase;
      ui.setSlow(phase === 'slow');
      ui.setKill(dead);
      ui.setProgress((st.rt - tl.start) / (tl.end - tl.start));
      const f = st.focus;
      const onDrone = f?.kind === 'drone' && st.rt >= f.from && st.rt <= f.to && recorder.sample(f.id, st.rt, fV);
      if (onDrone) {
        camera.position.set(fV.x, fV.y + 0.25, fV.z);
        camera.lookAt(_look.set(fB.x, fB.y + 1, fB.z));
        st.yaw = null; // al volver a sus ojos, sin barrido
      } else {
        const first = st.yaw === null;
        // Los ojos bajan y suben suave al agacharse
        st.eye = first ? eyeHeight(fA) : st.eye + (eyeHeight(fA) - st.eye) * (1 - Math.exp(-12 * dt));
        camera.position.set(fA.x, fA.y + st.eye, fA.z);
        // Tras matarte, se queda mirándote caer
        povAim(fA.look, fA.pitch, camera.position, st.aimShots, st.aimed ? Math.min(st.rt, tl.tDeath) : st.rt, _aim);
        // Suavizado para que no tiemble (los bots giran a saltos)
        const k = first ? 1 : 1 - Math.exp(-22 * dt);
        if (first) st.yaw = _aim.yaw;
        st.yaw += Math.atan2(Math.sin(_aim.yaw - st.yaw), Math.cos(_aim.yaw - st.yaw)) * k;
        st.pitch = first ? _aim.pitch : st.pitch + (_aim.pitch - st.pitch) * k;
        const cp = Math.cos(st.pitch);
        _look.set(Math.sin(st.yaw) * cp, Math.sin(st.pitch), Math.cos(st.yaw) * cp);
        camera.lookAt(_look.add(camera.position));
      }
      // Un temblor corto al impacto
      if (dead && st.rt - tl.tDeath < 120) {
        _q.setFromAxisAngle(_fwd.set(0, 0, 1), (Math.random() - 0.5) * 0.02);
        camera.quaternion.multiply(_q);
      }
      if (camera.fov !== POV_FOV) {
        camera.fov = POV_FOV;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();
      viewmodel.frame(rdt, fA, !onDrone);

      // Disparos de este tramo: los suyos salen del arma en pantalla; los demás, de la boca del arma de su doble
      for (const s of recorder.shotsBetween(prevRt, st.rt, shotsBuf)) {
        if (s.shooterId === st.killerId && !onDrone) {
          viewmodel.fire(s.weapon, s.suppressed);
          // La trazadora sale de donde se ve la boca: delante, a la derecha y por debajo de los ojos
          camera.getWorldDirection(_fwd);
          _right.crossVectors(_fwd, camera.up).normalize();
          _muzzle.copy(camera.position).addScaledVector(_fwd, 0.9).addScaledVector(_right, 0.16);
          _muzzle.y -= 0.13;
          emitShot(s, _muzzle, true);
          continue;
        }
        const ghost = s.shooterId === st.victimId ? st.victim : st.bystanders.find((b) => b.id === s.shooterId)?.av;
        if (!ghost) continue;
        let muzzle = null;
        if (ghost.getMuzzleWorldPosition && s.origin) {
          _muzzle.set(s.origin.x, s.origin.y, s.origin.z);
          ghost.root.updateMatrixWorld(true);
          muzzle = ghost.getMuzzleWorldPosition(_muzzle, _muzzle, true) || _muzzle;
        }
        emitShot(s, muzzle, false);
      }
      // Explosiones cerca de la víctima en este tramo (con su sonido)
      if (explode) {
        for (const ev of recorder.eventsBetween(prevRt, st.rt, shotsBuf)) {
          const d = ev.data;
          if (ev.kind !== 'explosion' || !d) continue;
          if (Math.hypot(d.x - fB.x, d.y - fB.y, d.z - fB.z) > EXPLOSION_NEAR_M) continue;
          explode({ ...d, id: `${d.id ?? 'boom'}_kc${++st.boomN}` });
        }
      }

      if (st.rt >= tl.end) {
        finish();
        return false;
      }
      return true;
    }
  };
}
