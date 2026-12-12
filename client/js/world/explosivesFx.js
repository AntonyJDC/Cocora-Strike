// client/js/world/explosivesFx.js
// Efectos de los explosivos (el servidor decide trayectorias, daño y áreas; aquí solo se dibujan):
//   - proyectiles en vuelo (granadas, cargas, minas, cohetes y morteros) interpolados entre ticks del servidor;
//   - estallido: destello, bola de fuego, onda de polvo y esquirlas; destello blanco de la aturdidora;
//   - áreas: nube de humo que tapa la vista (también desde dentro) y fuego del molotov.
//   - proyectil propio en primera persona (launchLocal, localLaunch.js): sale de la mano o del cohete del tubo en el
//     fotograma del lanzamiento (frenado por la primera pared que cruce) y se entrega en el tiempo al del servidor
//     cuando este empieza a moverse en pantalla (localLaunch.startHandoff / stepHandoff: siempre avanza).
//   - explosivos colocados (tarea 17, lista `placed` del world_tick: shared/placedExplosives.packPlaced): la Claymore
//     plantada con las patas abiertas mirando a su yaw y, armada, su sensor (línea roja fina que crece desde el emisor;
//     aditiva: se ve más de noche); el C4 plano contra la superficie (su +Y del modelo a la normal) con un testigo que
//     parpadea, colgado del vehículo dibujado si va pegado a uno (getVehicleRoot).
//   - armas pesadas (tarea 18, shared/heavyFlight.js): el cohete sale sin humo y a los pocos metros enciende el motor
//     (llama y estela); el Javelin sale despacio sin motor y enciende después; al disparar (launchBlast), el rebufo de
//     humo y polvo detrás del RPG-7, los gases de expulsión del Javelin por las dos puntas y el fogonazo y la columna de
//     humo de la boca del mortero y del tatuco.
// Geometrías y materiales base compartidos; cada efecto clona solo el material cuya opacidad anima.

import * as THREE from 'three';
import { WEAPON_VARIANTS } from '/shared/weaponVariants.js';
import { createWeaponVariantMesh, disposeWeaponMesh } from '../player/weaponVariants.js';
import { markSharedCocoraResource } from './cocoraAssets.js';
import { createLaunch, ghostPoint, matchesLaunch, LAUNCH_HANDOFF, createHandoff, startHandoff, stepHandoff, renderedAge, FIRST_SEEN_AGE } from './localLaunch.js';
import { castGrenadeRay } from '/shared/grenade.js';
import { unpackPlaced } from '/shared/placedExplosives.js';
import { createClaymoreModel, setClaymoreLegs, CLAYMORE_EMITTER_Y } from './explosiveModels.js';
import { ROCKET_FLIGHT, rocketLit, javelinLit } from '/shared/heavyFlight.js';
import { EXPLOSIVE_GRAVITY } from '/shared/config.js';
import { createVehicleProjectile } from './vehicleAmmo.js';

/** Escala inicial del cohete propio en el fotograma del disparo (como el del tubo del viewmodel; localLaunch.js). */
const GHOST_SHELL_SCALE0 = 0.5;
const THROWABLE_IDS = new Set(WEAPON_VARIANTS.throwable.map((v) => v.id));
const CLAYMORE_TYPE = 'glb:landmine';
const MAX_PUFFS_PER_SMOKE = 16;
/** Efectos al disparar un arma pesada (launchBlast): más lejos de BLAST_FAR_M solo el destello; de BLAST_CULL_M, nada. */
const BLAST_FAR_M = 90;
const BLAST_CULL_M = 260;

// Recursos compartidos (se crean una vez)
const sphereGeo = new THREE.IcosahedronGeometry(1, 2);
const puffGeo = new THREE.IcosahedronGeometry(1, 1);
const ringGeo = new THREE.RingGeometry(0.7, 1, 28);
ringGeo.rotateX(-Math.PI / 2);
const shardGeo = new THREE.BoxGeometry(0.06, 0.06, 0.14);
const flameGeo = new THREE.ConeGeometry(0.28, 1, 7, 1, true);
flameGeo.translate(0, 0.5, 0);
const scorchGeo = new THREE.CircleGeometry(1, 20);
scorchGeo.rotateX(-Math.PI / 2);

const baseMats = {
  fireball: new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  core: new THREE.MeshBasicMaterial({ color: '#fff4c2', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  dust: new THREE.MeshBasicMaterial({ color: '#8a7a66', transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  smoke: new THREE.MeshLambertMaterial({ color: '#b9bec4', transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  darkSmoke: new THREE.MeshLambertMaterial({ color: '#3b3734', transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  shard: new THREE.MeshBasicMaterial({ color: '#ffcf6b' }),
  flame: new THREE.MeshBasicMaterial({ color: '#ff7a1a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
  flameCore: new THREE.MeshBasicMaterial({ color: '#ffd166', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
  scorch: new THREE.MeshBasicMaterial({ color: '#15110d', transparent: true, opacity: 0.55, depthWrite: false }),
  rocketBody: new THREE.MeshLambertMaterial({ color: '#4b5320' }),
  rocketTip: new THREE.MeshLambertMaterial({ color: '#2b2b2b' }),
  trail: new THREE.MeshBasicMaterial({ color: '#d6d3d1', transparent: true, depthWrite: false })
};

// Cohete y proyectil de mortero: piezas simples (se ven pocos metros y muy rápido)
const rocketBodyGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.5, 8);
rocketBodyGeo.rotateX(Math.PI / 2);
const rocketTipGeo = new THREE.ConeGeometry(0.045, 0.16, 8);
rocketTipGeo.rotateX(Math.PI / 2);
rocketTipGeo.translate(0, 0, 0.33);
const shellGeo = new THREE.CapsuleGeometry(0.05, 0.18, 3, 8);
shellGeo.rotateX(Math.PI / 2);
// También las del módulo que usa la llama del cohete y del Javelin (cono y esfera): al quitar el proyectil
// (disposeWeaponMesh) se liberaban, y la esfera es la de todas las bolas de fuego, que se volvían a subir a la GPU
for (const g of [rocketBodyGeo, rocketTipGeo, shellGeo, sphereGeo, puffGeo, ringGeo, shardGeo, flameGeo, scorchGeo]) markSharedCocoraResource(g);

// Colocados: sensor de la Claymore (caja de 1 m a lo largo de +Z, escalada a su largo) y testigo del C4
const sensorGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5);
const sensorMat = new THREE.MeshBasicMaterial({ color: '#ff2a1f', transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending });
const ledGeo = new THREE.SphereGeometry(0.006, 8, 6);
const ledMat = new THREE.MeshBasicMaterial({ color: '#ff2a1f', transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
for (const r of [sensorGeo, sensorMat, ledGeo, ledMat]) markSharedCocoraResource(r);
/** Grosor del sensor (m) y lo que tarda en tenderse al armarse (s). */
const SENSOR_W = 0.006;
const SENSOR_GROW_S = 0.35;
/** El sensor del servidor empieza 0.1 m delante del centro de la mina; el dibujado, en la lente (0.02 m). */
const SENSOR_FROM = 0.02;
const SENSOR_LEAD = 0.1 - SENSOR_FROM;
/** El C4 del servidor queda 3 cm fuera de la superficie (no se hunde): el modelo se apoya en ella. */
const C4_SINK = 0.027;

/**
 * Una malla oculta por material de las explosiones, el humo y el cohete (grupo diminuto y bajo el suelo), para añadirla
 * a la escena ANTES del primer precalentado (core/quality.js: warmUpGpu la compila y la cola de calentamiento, warmGroups,
 * la dibuja una vez): así la primera explosión no enlaza sus programas en ese fotograma (~40-90 ms cada uno en la
 * Iris Xe, tarea 14b).
 * @returns {THREE.Group}
 */
export function createExplosivesWarmGroup() {
  const warm = new THREE.Group();
  warm.name = 'explosivesFxWarm';
  warm.visible = false;
  warm.position.set(0, -4000, 0);
  warm.scale.setScalar(1e-3);
  // Cada material con la geometría con la que se usa de verdad: con ANGLE (D3D11) el primer dibujo con otra geometría
  // aún costaba ~165 ms (humo del RPG con la malla de calentamiento en caja, medido)
  const geoOf = {
    fireball: sphereGeo, core: sphereGeo, dust: ringGeo, smoke: puffGeo, darkSmoke: puffGeo, shard: shardGeo, flame: flameGeo,
    flameCore: flameGeo, scorch: scorchGeo, rocketBody: rocketBodyGeo, rocketTip: rocketTipGeo, trail: puffGeo
  };
  for (const [k, m] of Object.entries(baseMats)) warm.add(new THREE.Mesh(geoOf[k] || shardGeo, m));
  warm.add(new THREE.Mesh(shellGeo, baseMats.rocketBody));
  for (const t of ['veh_missile', 'heli_rocket', 'tank_shell']) warm.add(createVehicleProjectile(t).mesh);
  warm.updateMatrixWorld(true);
  return warm;
}

/** Malla de un proyectil en vuelo (también la usa la repetición al morir, killcam.js). */
/** Proyectiles con motor de las armas de vehículo (shared/vehicleWeapons.js): se dibujan como cohetes con su llama. */
const VEHICLE_ROCKETS = new Set(['veh_missile', 'heli_rocket']);

export function createProjectileMesh(type) {
  if (THROWABLE_IDS.has(type)) return createWeaponVariantMesh('throwable', type);
  const g = new THREE.Group();
  // Misil, cohete y obús de los vehículos: los mismos que se ven puestos en ellos (vehicleAmmo.js), con la punta en el
  // origen y la llama en la cola
  const veh = createVehicleProjectile(type);
  if (veh) {
    g.add(veh.mesh);
    const glow = new THREE.Mesh(sphereGeo, baseMats.core);
    if (veh.flame > 0) {
      const flame = new THREE.Group();
      const cone = new THREE.Mesh(flameGeo, baseMats.flameCore);
      cone.rotation.x = -Math.PI / 2;
      cone.scale.set(0.15 * veh.flame, 0.5 * veh.flame, 0.15 * veh.flame);
      glow.scale.setScalar(0.055 * veh.flame);
      flame.add(cone, glow);
      flame.position.z = -veh.tail;
      flame.visible = false;
      g.add(flame);
      g.userData.flame = flame;
    } else {
      // Trazador en la base del obús: a 170 m/s es lo único que se ve de él
      glow.scale.setScalar(0.085);
      glow.position.z = -veh.tail;
      g.add(glow);
    }
    g.userData.tail = veh.tail;
    g.userData.isShell = true;
    return g;
  }
  if (type === 'rocket' || type === 'javelin') {
    g.add(new THREE.Mesh(rocketBodyGeo, baseMats.rocketBody), new THREE.Mesh(rocketTipGeo, baseMats.rocketTip));
    // Llama del motor por detrás (apagada hasta que enciende): cono y núcleo aditivos
    const flame = new THREE.Group();
    const cone = new THREE.Mesh(flameGeo, baseMats.flameCore);
    cone.rotation.x = -Math.PI / 2;
    cone.scale.set(0.16, 0.42, 0.16);
    const glow = new THREE.Mesh(sphereGeo, baseMats.core);
    glow.scale.setScalar(0.07);
    flame.add(cone, glow);
    flame.position.z = -0.26;
    flame.visible = false;
    g.add(flame);
    g.userData.flame = flame;
  } else {
    g.add(new THREE.Mesh(shellGeo, baseMats.rocketBody));
  }
  g.userData.isShell = true;
  return g;
}

/**
 * @param {THREE.Scene} scene
 * @param {() => any} getMap mapa actual (altura del suelo para el humo y el fuego)
 */
export function createExplosivesFx(scene, getMap, { onBounce = null, addLightAnchor = null, onScorch = null, getVehicleRoot = null, onIncoming = null, smokePuffs = MAX_PUFFS_PER_SMOKE, quarks = null,
  claimVehicleLaunch = null, launchSlotWorld = null } = {}) {
  // Humo de granada con menos bolas (calidad «movil»: cada bola es una capa transparente a pantalla completa dentro de
  // la nube): más grandes para que la nube tape lo mismo
  const puffCount = Math.max(4, Math.min(MAX_PUFFS_PER_SMOKE, Math.round(smokePuffs)));
  const puffGrow = Math.min(1.35, Math.sqrt(MAX_PUFFS_PER_SMOKE / puffCount));
  const root = new THREE.Group();
  root.name = 'explosivesFx';
  scene.add(root);

  /** id -> { mesh, type, a: {t,x,y,z}, b: {t,x,y,z}, spin, handoff? } */
  const projectiles = new Map();
  // Proyectil propio (primera persona): un fantasma por lanzamiento hasta que llega el del servidor. Una malla por tipo,
  // creada la primera vez y reutilizada
  // matchedId: el del servidor que se le emparejó; stopped: chocó con una pared (se queda ahí hasta la entrega)
  const ghost = { L: createLaunch(), age: 0, mesh: null, meshes: new Map(), spin: 9, trailAccum: 0, matchedId: null, stopped: false, trail: null };
  const _ghostPos = new THREE.Vector3();
  const _ghostPrev = new THREE.Vector3();
  const _handShown = { x: 0, y: 0, z: 0 };
  /** efectos con vida: { group, age, life, update(e, dt) } */
  const effects = [];
  /** id del área -> efecto (para no duplicarla) */
  const areas = new Map();
  /**
   * Luz puntual de un efecto. Con addLightAnchor (world/lights.js) es un anclaje que toma una de las luces del pool
   * fijo del mundo solo mientras brilla, con prioridad sobre las lámparas: cada PointLight propia encarecía todos
   * los píxeles iluminados aun apagada (~0,75 ms cada una en el pueblo con la UHD 620).
   */
  function makeLight(color, distance, decay) {
    if (addLightAnchor) {
      const a = addLightAnchor(root, color, 0, distance, decay, 0, 0, 0, true);
      a.userData.light.priority = true;
      a.visible = false;
      return {
        position: a.position,
        color: a.userData.light.color,
        get intensity() {
          return a.userData.light.intensity;
        },
        set intensity(v) {
          a.userData.light.intensity = v;
          a.visible = v > 0.001;
        }
      };
    }
    const l = new THREE.PointLight(color, 0, distance, decay);
    root.add(l);
    return l;
  }
  // Luz de los estallidos: una sola, reutilizada
  const blastLight = makeLight('#ffb15c', 30, 2);
  let blastLightTimer = 0;
  let blastPeak = 0;
  let blastDur = 0.3;
  // Luz del fuego: también una sola (la del molotov más reciente)
  const fireLight = makeLight('#ff8a3d', 18, 2);
  let fireLightOwner = null;

  function groundY(x, y, z) {
    const map = getMap();
    if (!map?.getFloorBelowY) return y;
    return map.getFloorBelowY(x, y + 0.5, z);
  }

  function addEffect(group, life, update) {
    root.add(group);
    const e = { group, age: 0, life, update };
    effects.push(e);
    return e;
  }

  function disposeEffect(e) {
    e.onEnd?.();
    e.group.removeFromParent();
    e.group.traverse((o) => {
      if (o.material && !Object.values(baseMats).includes(o.material)) o.material.dispose();
    });
  }

  // ---------------------------------------------------------------- proyectiles
  /**
   * Lanzamiento propio en primera persona (grenadeThrow.emitLocalLaunch): el fantasma sale de src.from en este
   * fotograma por la trayectoria que calculará el servidor.
   * @param {import('./localLaunch.js').Launch} src
   */
  function launchLocal(src) {
    const L = ghost.L;
    for (const k of ['type', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'g', 'fromX', 'fromY', 'fromZ', 'motor', 'dx', 'dy', 'dz']) L[k] = src[k];
    L.active = true;
    ghost.age = 0;
    ghost.trailAccum = 0;
    ghost.matchedId = null;
    ghost.stopped = false;
    let mesh = ghost.meshes.get(src.type);
    if (!mesh) {
      mesh = createProjectileMesh(src.type);
      ghost.meshes.set(src.type, mesh);
      root.add(mesh);
    }
    if (ghost.mesh && ghost.mesh !== mesh) ghost.mesh.visible = false;
    ghost.mesh = mesh;
    mesh.visible = true;
    mesh.rotation.set(0, 0, 0);
    ghostPoint(L, 0, mesh.position);
    mesh.scale.setScalar(mesh.userData.isShell ? GHOST_SHELL_SCALE0 : 1);
    if (mesh.userData.isShell) mesh.lookAt(mesh.position.x + L.vx, mesh.position.y + L.vy, mesh.position.z + L.vz);
  }

  function hideGhost() {
    ghost.L.active = false;
    if (ghost.mesh) ghost.mesh.visible = false;
    if (ghost.trail) {
      quarks?.endTrail(ghost.trail);
      ghost.trail = null;
    }
  }

  function syncProjectiles(list, t) {
    const seen = new Set();
    const time = Number.isFinite(t) ? t : performance.now();
    for (const [id, type, x, y, z] of list || []) {
      seen.add(id);
      let p = projectiles.get(id);
      if (!p) {
        const mesh = createProjectileMesh(type);
        mesh.position.set(x, y, z);
        root.add(mesh);
        p = { mesh, type, a: { t: time, x, y, z }, b: { t: time, x, y, z }, spin: 6 + Math.random() * 6, trailAccum: 0, handoff: null, age: FIRST_SEEN_AGE, bornT: time, lit: false };
        projectiles.set(id, p);
        // Misil o cohete de un vehículo: arranca donde estaba puesto, en su riel o su tubo, y de ahí pasa a su trayectoria
        const from = mesh.userData.tail ? claimVehicleLaunch?.(type, x, y, z) : null;
        if (from) p.rail = { ...from, t: 0 };
        // El propio lanzado en primera persona: se ve el fantasma hasta que este empiece a moverse en pantalla
        if (ghost.L.active && ghost.mesh?.visible && matchesLaunch(ghost.L, type, x, y, z, ghost.age)) {
          ghost.L.active = false;
          ghost.matchedId = id;
          p.handoff = { wait: true, h: createHandoff() };
          mesh.visible = false;
        }
      } else {
        p.a = p.b;
        p.b = { t: time, x, y, z };
        // Rebote de un lanzable: la velocidad vertical pasa de caer a subir (o se frena en seco)
        const span = p.b.t - p.a.t;
        if (span > 0 && THROWABLE_IDS.has(type)) {
          const vy = (p.b.y - p.a.y) / (span / 1000);
          if (p.lastVy !== undefined && p.lastVy < -2.5 && vy > -0.6) onBounce?.(x, y, z);
          p.lastVy = vy;
        }
      }
    }
    for (const [id, p] of projectiles) if (!seen.has(id)) removeProjectile(id, p);
  }

  function removeProjectile(id, p = projectiles.get(id)) {
    if (!p) return;
    quarks?.endTrail(p.trail);
    if (p.handoff?.wait) hideGhost();
    disposeWeaponMesh(p.mesh);
    projectiles.delete(id);
  }

  // ---------------------------------------------------------------- colocados (Claymore, C4)
  /** id -> { mesh, type, owner, vehicleId, mine, sensor, armed, grow, len, attached } */
  const placed = new Map();
  let lastPlacedList = null;
  const _seenPlaced = new Set();
  let ledClock = 0;
  const _n = new THREE.Vector3();
  const _f = new THREE.Vector3();
  const _x = new THREE.Vector3();
  const _basis = new THREE.Matrix4();

  /** Orienta el C4: el +Y del modelo a la normal y su +Z hacia donde miraba quien lo puso (o hacia arriba en paredes). */
  function orientCharge(mesh, nx, ny, nz, yaw) {
    _n.set(nx, ny, nz).normalize();
    _f.set(Math.sin(yaw), 0, Math.cos(yaw)).addScaledVector(_n, -_f.dot(_n));
    if (_f.lengthSq() < 0.04) _f.set(0, 1, 0).addScaledVector(_n, -_n.y);
    if (_f.lengthSq() < 1e-6) _f.set(0, 0, 1);
    _f.normalize();
    _x.crossVectors(_n, _f);
    mesh.quaternion.setFromRotationMatrix(_basis.makeBasis(_x, _n, _f));
  }

  /** Coloca la malla en su sitio (mundo o vehículo) según la entrada del servidor. */
  function placeEntry(e, u) {
    const m = e.mesh;
    if (u.vehicleId) {
      const vr = getVehicleRoot?.(u.vehicleId) || null;
      e.attached = Boolean(vr);
      if (vr && m.parent !== vr) vr.add(m);
      else if (!vr && m.parent !== root) root.add(m);
      m.visible = Boolean(vr);
      orientCharge(m, u.lnx, u.lny, u.lnz, 0);
      m.position.set(u.lx - _n.x * C4_SINK, u.ly - _n.y * C4_SINK, u.lz - _n.z * C4_SINK);
      return;
    }
    if (m.parent !== root) root.add(m);
    e.attached = true;
    m.visible = true;
    if (e.mine) {
      m.rotation.set(0, u.yaw, 0);
      m.position.set(u.x, u.y, u.z);
    } else {
      orientCharge(m, u.nx, u.ny, u.nz, u.yaw);
      m.position.set(u.x - _n.x * C4_SINK, u.y - _n.y * C4_SINK, u.z - _n.z * C4_SINK);
    }
  }

  function createPlacedEntry(u) {
    const mine = u.type === CLAYMORE_TYPE;
    const mesh = mine ? createClaymoreModel() : createWeaponVariantMesh('throwable', u.type);
    // Marca: el vehículo quemado no le cambia el material (world/vehicles.js) aunque vaya colgado de él
    mesh.userData.placedExplosive = true;
    const e = { mesh, type: u.type, owner: u.owner, vehicleId: u.vehicleId, mine, sensor: null, armed: false, grow: 0, len: 0, attached: false, sig: '' };
    if (mine) {
      setClaymoreLegs(mesh, 1);
      const sensor = new THREE.Mesh(sensorGeo, sensorMat);
      sensor.name = 'claymore_sensor';
      sensor.position.set(0, CLAYMORE_EMITTER_Y, SENSOR_FROM);
      sensor.visible = false;
      sensor.frustumCulled = false;
      mesh.add(sensor);
      e.sensor = sensor;
    } else {
      const led = new THREE.Mesh(ledGeo, ledMat);
      led.position.set(0.03, 0.075, -0.03);
      mesh.add(led);
    }
    root.add(mesh);
    return e;
  }

  /**
   * Lista de colocados del servidor (la misma referencia mientras no cambie: entonces no hace nada).
   * @param {any[] | null | undefined} list
   */
  function syncPlaced(list) {
    if (!list || list === lastPlacedList) return;
    lastPlacedList = list;
    _seenPlaced.clear();
    for (const a of list) {
      const u = unpackPlaced(a);
      _seenPlaced.add(u.id);
      let e = placed.get(u.id);
      if (!e) {
        e = createPlacedEntry(u);
        placed.set(u.id, e);
      }
      e.vehicleId = u.vehicleId;
      placeEntry(e, u);
      if (e.mine) {
        // Sigue la cuesta: inclinado su pendiente y más largo lo que sube
        e.len = Math.max(0, u.sensorLen + SENSOR_LEAD) * Math.hypot(1, u.sensorSlope);
        if (e.sensor) e.sensor.rotation.x = -Math.atan(u.sensorSlope);
        if (u.armed && !e.armed) e.grow = 0;
        e.armed = u.armed;
      }
    }
    for (const id of placed.keys()) if (!_seenPlaced.has(id)) removePlaced(id);
  }

  function removePlaced(id) {
    const e = placed.get(id);
    if (!e) return;
    placed.delete(id);
    if (e.mine) e.mesh.removeFromParent();
    else disposeWeaponMesh(e.mesh);
  }

  /** Sensores que se tienden, testigos que parpadean y cargas que esperan a que se dibuje su vehículo. */
  function updatePlaced(dt) {
    if (placed.size === 0) return;
    ledClock += dt;
    // Testigo del C4: destello corto cada segundo
    ledMat.opacity = ledClock % 1 < 0.12 ? 1 : 0.12;
    for (const e of placed.values()) {
      if (e.sensor) {
        if (e.armed && e.len > 0) {
          e.grow = Math.min(1, e.grow + dt / SENSOR_GROW_S);
          e.sensor.visible = true;
          e.sensor.scale.set(SENSOR_W, SENSOR_W, Math.max(1e-3, e.len * e.grow));
        } else e.sensor.visible = false;
      }
      if (!e.attached && e.vehicleId && lastPlacedList) lastPlacedList = null; // se vuelve a colocar en el próximo tick
    }
  }

  /** Cuántos colocados de un tipo tiene un jugador (el detonador del C4 se ofrece con alguno). */
  function countPlaced(type, owner) {
    let n = 0;
    for (const e of placed.values()) if (e.type === type && e.owner === owner) n++;
    return n;
  }

  const _dir = new THREE.Vector3();
  /** Fantasma del proyectil propio: por su trayectoria, girando (lanzables) o con estela (cohete). */
  function updateGhost(dt) {
    const m = ghost.mesh;
    if (!m?.visible) return;
    ghost.age += dt;
    // Sin emparejar a tiempo (el servidor no lo aceptó): fuera
    if (ghost.age > (ghost.L.active ? LAUNCH_HANDOFF.matchS : LAUNCH_HANDOFF.matchS * 2)) {
      hideGhost();
      return;
    }
    if (ghost.stopped) return;
    _ghostPrev.copy(m.position);
    ghostPoint(ghost.L, ghost.age, m.position);
    // Una pared entre el fotograma anterior y este (un rayo por fotograma, con la física del mapa): se queda en ella
    const map = getMap();
    if (map?.physics?.raycastNormal) {
      _dir.subVectors(m.position, _ghostPrev);
      const len = _dir.length();
      if (len > 1e-4) {
        _dir.multiplyScalar(1 / len);
        const hit = castGrenadeRay(map, _ghostPrev.x, _ghostPrev.y, _ghostPrev.z, _dir.x, _dir.y, _dir.z, len);
        if (hit) {
          m.position.copy(_ghostPrev).addScaledVector(_dir, Math.max(0, hit.t - 0.08));
          ghost.stopped = true;
          return;
        }
      }
    }
    if (m.userData.isShell) {
      const L = ghost.L;
      // El cohete del tubo se ve más corto que el del mundo (0.66 m): sale a su tamaño y crece mientras converge
      const k = Math.min(1, ghost.age / LAUNCH_HANDOFF.convergeS);
      m.scale.setScalar(GHOST_SHELL_SCALE0 + (1 - GHOST_SHELL_SCALE0) * k * k * (3 - 2 * k));
      m.lookAt(m.position.x + L.vx, m.position.y + L.vy - L.g * ghost.age, m.position.z + L.vz);
      // Motor: llama y estela desde que enciende (sale del tubo sin humo)
      const lit = motorLit(ghost.L.type, ghost.age);
      showFlame(m, lit, ghost.age);
      if (lit && quarks) {
        // Estela de three.quarks (humo por metro recorrido)
        ghost.trail ??= quarks.startTrail(ghost.L.type, m.position.x, m.position.y, m.position.z);
        quarks.moveTrail(ghost.trail, m.position.x, m.position.y, m.position.z);
      } else {
        ghost.trailAccum += dt;
        if (lit && ghost.trailAccum > 0.03) {
          ghost.trailAccum = 0;
          spawnPuff(m.position.x, m.position.y, m.position.z, 0.12, 0.7, baseMats.trail, 0.55, 0.9);
        }
      }
    } else {
      m.rotation.x += dt * ghost.spin;
      m.rotation.z += dt * ghost.spin * 0.6;
    }
  }

  function updateProjectiles(dt, renderTime) {
    updateGhost(dt);
    for (const p of projectiles.values()) {
      const span = p.b.t - p.a.t;
      let k = 1;
      if (span > 0 && Number.isFinite(renderTime)) k = Math.max(0, Math.min(1.3, (renderTime - p.a.t) / span));
      let x = p.a.x + (p.b.x - p.a.x) * k;
      let y = p.a.y + (p.b.y - p.a.y) * k;
      let z = p.a.z + (p.b.z - p.a.z) * k;
      _dir.set(p.b.x - p.a.x, p.b.y - p.a.y, p.b.z - p.a.z);
      const moving = _dir.lengthSq() > 1e-4;
      const ho = p.handoff;
      if (ho) {
        if (ho.wait) {
          // Entrega cuando el del servidor ya avanza en pantalla (o si el fantasma se quitó): desde donde está el
          // fantasma, adelantado en el tiempo (el del servidor va más joven por la misma trayectoria)
          if (ghost.mesh?.visible && !(span > 0 && k > 0)) continue;
          ho.wait = false;
          if (ghost.mesh?.visible && !ghost.stopped) {
            startHandoff(ghost.L, ghost.age, ghost.mesh.position, x, y, z, ho.h);
            // El motor sigue como en el fantasma (el del servidor se dibuja más joven: no se apaga la llama)
            p.lit = motorLit(ghost.L.type, ghost.age);
            p.mesh.rotation.copy(ghost.mesh.rotation);
            x = ghost.mesh.position.x;
            y = ghost.mesh.position.y;
            z = ghost.mesh.position.z;
          } else {
            p.handoff = null;
          }
          hideGhost();
          p.mesh.visible = true;
        } else if (stepHandoff(ghost.L, ho.h, dt, x, y, z, _handShown)) {
          x = _handShown.x;
          y = _handShown.y;
          z = _handShown.z;
        } else {
          p.handoff = null;
        }
      }
      p.mesh.position.set(x, y, z);
      if (p.mesh.userData.tail) {
        placeVehicleProjectile(p, dt, moving, x, y, z);
        continue;
      }
      // Edad en el instante dibujado (con el retardo de interpolación), no la de cuando llegó
      p.age = Number.isFinite(renderTime) ? renderedAge(p.bornT, renderTime) : p.age + dt;
      if (p.mesh.userData.isShell) {
        if (moving) p.mesh.lookAt(x + _dir.x, y + _dir.y, z + _dir.z);
        // Estela de humo y llama del cohete desde que enciende el motor
        const lit = p.lit || motorLit(p.type, p.age);
        if (lit && !p.lit && p.type === 'javelin' && p.mesh.visible) ignitionPuff(x, y, z);
        p.lit = lit;
        showFlame(p.mesh, lit && p.mesh.visible, p.age);
        if (lit && quarks && p.mesh.visible) {
          p.trail ??= quarks.startTrail(p.type, x, y, z);
          quarks.moveTrail(p.trail, x, y, z);
        } else {
          p.trailAccum += dt;
          if (moving && lit && p.trailAccum > 0.03) {
            p.trailAccum = 0;
            spawnPuff(x, y, z, 0.12, 0.7, baseMats.trail, 0.55, 0.9);
          }
        }
      } else if (moving) {
        p.mesh.rotation.x += dt * p.spin;
        p.mesh.rotation.z += dt * p.spin * 0.6;
      }
      if (onIncoming && !p.whistled && (p.type === 'mortar' || p.type === 'tatuco') && span > 0) warnIncoming(p, x, y, z, span);
    }
  }

  const _railPos = new THREE.Vector3();
  const _railQ = new THREE.Quaternion();
  const _tail = new THREE.Vector3();
  /** Lo que tarda el misil en pasar del riel a su trayectoria desde que echa a andar (s). */
  const RAIL_LEAVE_SEC = 0.24;
  /**
   * Proyectil de un vehículo: la punta en (x, y, z), mirando hacia donde va. Recién lanzado está en su riel (que sigue
   * moviéndose con el vehículo) con el motor encendido, y lo deja sin saltos; humo y llama por la cola.
   */
  function placeVehicleProjectile(p, dt, moving, x, y, z) {
    const m = p.mesh;
    if (moving) m.lookAt(x + _dir.x, y + _dir.y, z + _dir.z);
    if (p.rail) {
      if (moving) p.rail.t += dt;
      const u = p.rail.t / RAIL_LEAVE_SEC;
      if (u >= 1 || !launchSlotWorld?.(p.rail.rig, p.rail.w, p.rail.k, _railPos, _railQ)) p.rail = null;
      else {
        const k = u * u * (3 - 2 * u);
        m.position.lerpVectors(_railPos, m.position, k);
        m.quaternion.slerpQuaternions(_railQ, m.quaternion, k);
      }
    }
    p.age += dt;
    if (!VEHICLE_ROCKETS.has(p.type)) return; // el obús no lleva motor
    showFlame(m, true, p.age);
    _tail.set(0, 0, -m.userData.tail).applyQuaternion(m.quaternion).add(m.position);
    // Los cohetes del helicóptero no sueltan humo hasta salir del tubo (a quien pilota le tapaba la vista)
    if (p.rail && p.type === 'heli_rocket') return;
    if (quarks) {
      p.trail ??= quarks.startTrail(p.type, _tail.x, _tail.y, _tail.z);
      quarks.moveTrail(p.trail, _tail.x, _tail.y, _tail.z);
    } else {
      p.trailAccum += dt;
      if (moving && p.trailAccum > 0.03) {
        p.trailAccum = 0;
        spawnPuff(_tail.x, _tail.y, _tail.z, 0.12, p.type === 'veh_missile' ? 1.1 : 0.6, baseMats.trail, 0.55, 0.9);
      }
    }
  }

  /**
   * Disparo de un arma de proyectil de un vehículo (main.js onShotFired), visto por todos:
   * - 'cannon': llamarada larga en la boca, humo hacia delante y a los lados y el polvo que levanta el golpe bajo ella;
   * - 'missile' / 'podrocket': rebufo por la cola del misil o del lanzador (`tail`), polvo en el suelo detrás.
   * @param {'cannon' | 'missile' | 'podrocket'} kind
   * @param {{x:number,y:number,z:number}} pos boca (punta del misil)
   * @param {{x:number,y:number,z:number}} dir unitaria
   * @param {number} tail m de la boca a la cola
   * @param {number} [dist] m de la cámara
   */
  function vehicleBlast(kind, pos, dir, tail, dist = 0) {
    if (dist > BLAST_CULL_M * 1.5) return;
    _bd.set(dir.x, dir.y, dir.z).normalize();
    const { x, y, z } = pos;
    const rnd = (a) => (Math.random() - 0.5) * a;
    if (kind === 'cannon') {
      if (quarks) quarks.flare(x + _bd.x * 0.7, y + _bd.y * 0.7, z + _bd.z * 0.7, 2.3);
      flash(x + _bd.x * 0.3, y + _bd.y * 0.3, z + _bd.z * 0.3, quarks ? 0.22 : 0.7, 0.06);
      tongue(x, y, z, 2.6, 0.5, 0.09);
      if (dist > BLAST_FAR_M * 1.6) return;
      flashLight(x, y, z, '#ffbf70', 26, 0.2);
      if (quarks) {
        quarks.jet(x, y, z, _bd, { count: 18, speed: 24, spread: 0.16, size: 1.3, life: 2.2, along: 1.6, color: [0.74, 0.72, 0.69, 0.75] });
        // A los lados de la boca, y el polvo que levanta el golpe de aire en el suelo
        _bs.set(-_bd.z, 0.12, _bd.x);
        quarks.jet(x, y, z, _bs, { count: 5, speed: 9, spread: 0.3, size: 0.8, life: 1.3, color: [0.8, 0.78, 0.74, 0.6] });
        _bs.set(_bd.z, 0.12, -_bd.x);
        quarks.jet(x, y, z, _bs, { count: 5, speed: 9, spread: 0.3, size: 0.8, life: 1.3, color: [0.8, 0.78, 0.74, 0.6] });
        const gy = groundY(x, y, z);
        if (y - gy < 3.5) quarks.jet(x, gy + 0.3, z, _bs.set(_bd.x, 0.1, _bd.z), { count: 12, speed: 8, spread: 0.95, size: 1.5, life: 2, along: 1, color: [0.62, 0.55, 0.45, 0.5] });
        return;
      }
      // Humo: un chorro hacia delante que se frena y dos bocanadas a los lados
      for (let i = 0; i < 6; i++) {
        const sp = 15 - i * 2.2;
        drift(x + _bd.x * 0.3, y, z + _bd.z * 0.3, _bd.x * sp + rnd(1.4), _bd.y * sp + rnd(0.8), _bd.z * sp + rnd(1.4), 0.28, 1.5 + i * 0.12, i % 3 ? baseMats.smoke : baseMats.darkSmoke, 0.5, 1.7 + i * 0.18, 3.1);
      }
      for (const s of [-1, 1]) drift(x, y, z, -_bd.z * s * 5 + _bd.x * 2, 0.5, _bd.x * s * 5 + _bd.z * 2, 0.22, 1.2, baseMats.smoke, 0.42, 1.2, 3.4);
      // Polvo que levanta el golpe de aire bajo la boca
      const gy = groundY(x, y, z) + 0.08;
      if (y - gy < 3.5) {
        const ring = new THREE.Mesh(ringGeo, baseMats.dust.clone());
        ring.position.set(x, gy, z);
        addEffect(ring, 0.75, (e) => {
          const k = e.age / e.life;
          ring.scale.setScalar(0.6 + 3.6 * Math.sqrt(k));
          ring.material.opacity = 0.5 * (1 - k);
        });
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          drift(x + Math.cos(a) * 0.8, gy + 0.1, z + Math.sin(a) * 0.8, Math.cos(a) * 3.2, 0.5, Math.sin(a) * 3.2, 0.25, 1.1, baseMats.smoke, 0.34, 1.5, 2.6);
        }
      }
      return;
    }
    // Rebufo: por la cola, hacia atrás
    const big = kind === 'missile';
    const tx = x - _bd.x * tail;
    const ty = y - _bd.y * tail;
    const tz = z - _bd.z * tail;
    if (quarks && big) quarks.flare(tx - _bd.x * 0.8, ty - _bd.y * 0.8, tz - _bd.z * 0.8, 2);
    flash(tx - _bd.x * 0.2, ty - _bd.y * 0.2, tz - _bd.z * 0.2, big ? 0.24 : 0.08, 0.08);
    if (dist > BLAST_FAR_M * 1.6) return;
    flashLight(tx, ty, tz, '#ffc27a', big ? 18 : 6, big ? 0.35 : 0.14);
    if (quarks) {
      _bs.copy(_bd).negate();
      if (!big) {
        quarks.jet(tx, ty, tz, _bs, { count: 5, speed: 13, spread: 0.14, size: 0.5, life: 0.9, color: [0.82, 0.81, 0.78, 0.6] });
        return;
      }
      quarks.jet(tx, ty, tz, _bs, { count: 22, speed: 26, spread: 0.2, size: 1.6, life: 2.8, along: 2.5, color: [0.85, 0.83, 0.79, 0.8] });
      // Contra el suelo detrás del camión: polvo que se abre
      const gy = groundY(tx + _bs.x * 3, ty, tz + _bs.z * 3);
      if (ty - gy < 7) quarks.jet(tx + _bs.x * 3, gy + 0.4, tz + _bs.z * 3, _bs.setY(0.06).normalize(), { count: 14, speed: 12, spread: 0.7, size: 2, life: 2.6, along: 2, color: [0.6, 0.53, 0.43, 0.55] });
      return;
    }
    const n = big ? 9 : 3;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1);
      const sp = (big ? 13 : 9) * (1 - 0.6 * k) * (0.85 + Math.random() * 0.3);
      drift(tx, ty, tz, -_bd.x * sp + rnd(big ? 3 : 1), -_bd.y * sp + rnd(big ? 1.6 : 0.6), -_bd.z * sp + rnd(big ? 3 : 1), big ? 0.3 : 0.1, big ? 1.3 + 0.9 * k : 0.55, i % 3 ? baseMats.smoke : baseMats.darkSmoke, big ? 0.55 : 0.4, big ? 1.6 + k : 0.8, 2.6);
    }
    const gy = groundY(tx - _bd.x * 2, ty, tz - _bd.z * 2);
    if (big && ty - gy < 6) {
      for (let i = 0; i < 6; i++) {
        const a = Math.atan2(-_bd.x, -_bd.z) + ((i + 0.5) / 6 - 0.5) * 2.4;
        drift(tx - _bd.x * 2, gy + 0.2, tz - _bd.z * 2, Math.sin(a) * 5.5, 0.4, Math.cos(a) * 5.5, 0.35, 1.7, baseMats.smoke, 0.42, 2, 2);
      }
    }
  }

  /** Lengua de fuego breve a lo largo de _bd (cañón del tanque). */
  function tongue(x, y, z, len, r, life) {
    const m = new THREE.Mesh(flameGeo, baseMats.flameCore.clone());
    m.position.set(x, y, z);
    m.quaternion.setFromUnitVectors(_upY, _bd);
    addEffect(m, life, (e) => {
      const k = e.age / e.life;
      m.scale.set(r * 3 * (0.5 + 0.6 * k), len * (0.6 + 0.5 * k), r * 3 * (0.5 + 0.6 * k));
      m.material.opacity = 1 - k;
    });
  }
  const _upY = new THREE.Vector3(0, 1, 0);

  /**
   * Granada de mortero o pipeta que ya cae: cuando le queda poco para el suelo, avisa una vez (onIncoming: el silbido)
   * con el punto donde va a caer y lo que le falta. Parábola con la velocidad de los dos últimos ticks.
   */
  function warnIncoming(p, x, y, z, span) {
    const s = span / 1000;
    const vy = (p.b.y - p.a.y) / s;
    if (vy > -3) return;
    const g = EXPLOSIVE_GRAVITY; // la granada de mortero no lleva otra
    const h = y - groundY(x, y, z);
    if (h <= 0) return;
    // y + vy t - g t² / 2 = suelo
    const eta = (vy + Math.sqrt(vy * vy + 2 * g * h)) / g;
    if (eta > 1.8) return;
    p.whistled = true;
    const vx = (p.b.x - p.a.x) / s;
    const vz = (p.b.z - p.a.z) / s;
    onIncoming(x + vx * eta, y - h, z + vz * eta, eta);
  }

  /** ¿Motor encendido a esta edad (s)? Cohete y Javelin (shared/heavyFlight.js); los demás no llevan motor. */
  function motorLit(type, age) {
    if (type === 'rocket') return rocketLit(ROCKET_FLIGHT.rocket, age);
    if (type === 'javelin') return javelinLit(age);
    return false;
  }

  /** Llama del motor (parpadea); sin asignaciones. */
  function showFlame(mesh, on, age) {
    const f = mesh.userData.flame;
    if (!f) return;
    f.visible = on;
    if (on) f.scale.set(1, 1, 0.75 + 0.5 * Math.abs(Math.sin(age * 57)));
  }

  /** Encendido del motor de vuelo del Javelin en el aire: un golpe de humo y un destello pequeño. */
  function ignitionPuff(x, y, z) {
    spawnPuff(x, y, z, 0.2, 1.1, baseMats.smoke, 0.7, 1.2, 0.2);
    flash(x, y, z, 0.25, 0.08);
  }

  /** Destello aditivo breve (núcleo) de radio r. */
  function flash(x, y, z, r, life) {
    const m = new THREE.Mesh(sphereGeo, baseMats.core.clone());
    m.position.set(x, y, z);
    addEffect(m, life, (e) => {
      const k = e.age / e.life;
      m.scale.setScalar(r * (0.6 + 0.8 * k));
      m.material.opacity = 1 - k;
    });
  }

  /**
   * Bocanada que se desplaza con velocidad (m/s) que se frena (drag 1/s) mientras crece y se desvanece; dt real.
   */
  function drift(x, y, z, vx, vy, vz, r0, r1, mat, opacity, life, drag = 2.5) {
    const m = new THREE.Mesh(puffGeo, mat.clone());
    m.position.set(x, y, z);
    m.scale.setScalar(r0);
    let ux = vx;
    let uy = vy;
    let uz = vz;
    addEffect(m, life, (e, dt) => {
      const k = e.age / e.life;
      const f = Math.exp(-drag * dt);
      ux *= f;
      uy = uy * f + 0.35 * dt; // el humo caliente sube
      uz *= f;
      m.position.x += ux * dt;
      m.position.y += uy * dt;
      m.position.z += uz * dt;
      m.scale.setScalar(r0 + (r1 - r0) * Math.sqrt(k));
      m.material.opacity = opacity * (1 - k) * (1 - k);
    });
  }

  const _bd = new THREE.Vector3();
  const _bs = new THREE.Vector3();
  /**
   * Efectos al disparar un arma pesada (main.js onShotFired), vistos por todos:
   * - 'rocket' (RPG-7): rebufo detrás del tubo (destello, cono de humo y polvo levantado del suelo) y la bocanada de la
   *   carga de lanzamiento por delante. pos = cola del tubo, dir = hacia donde sale el cohete.
   * - 'javelin': lanzamiento suave, solo gases blancos por las dos puntas del tubo (sin llama).
   * - 'mortar' / 'tatuco': fogonazo en la boca, columna de humo a lo largo del tubo y polvo de la base. pos = boca,
   *   dir = eje del tubo.
   * @param {'rocket'|'javelin'|'mortar'|'tatuco'} kind
   * @param {{x:number,y:number,z:number}} pos
   * @param {{x:number,y:number,z:number}} dir unitaria
   * @param {number} [dist] m de la cámara: más allá de BLAST_FAR_M solo el destello; más allá de BLAST_CULL_M, nada
   */
  function launchBlast(kind, pos, dir, dist = 0) {
    if (dist > BLAST_CULL_M) return;
    _bd.set(dir.x, dir.y, dir.z).normalize();
    const { x, y, z } = pos;
    if (dist > BLAST_FAR_M) {
      // Lejos: solo un destello (el humo y el polvo no se distinguen a esa distancia y costaban ~11 mallas y una luz)
      if (kind !== 'javelin') flash(x, y, z, kind === 'rocket' ? 0.6 : 0.45, 0.08);
      return;
    }
    if (kind === 'rocket' || kind === 'javelin') {
      const rocket = kind === 'rocket';
      const back = rocket ? 6.5 : 3;
      if (rocket) {
        flash(x - _bd.x * 0.3, y - _bd.y * 0.3, z - _bd.z * 0.3, 0.26, 0.07);
        flashLight(x, y, z, '#ffc27a', 6, 0.18);
      }
      // Cono de gases hacia atrás: las primeras rápidas y finas, las últimas lentas y anchas
      const n = rocket ? 7 : 3;
      for (let i = 0; i < n; i++) {
        const k = i / Math.max(1, n - 1);
        const sp = back * (1 - 0.55 * k) * (0.85 + Math.random() * 0.3);
        const sx = (Math.random() - 0.5) * (rocket ? 2.4 : 1.2);
        const sy = (Math.random() - 0.5) * (rocket ? 1.4 : 0.8);
        drift(x, y, z, -_bd.x * sp + sx, -_bd.y * sp + sy, -_bd.z * sp + (Math.random() - 0.5) * (rocket ? 2.4 : 1.2), 0.12, rocket ? 0.75 + 0.5 * k : 0.45, i % 2 && rocket ? baseMats.darkSmoke : baseMats.smoke, rocket ? 0.5 : 0.4, rocket ? 1.2 + 0.6 * k : 0.9, 2.4);
      }
      // Polvo levantado del suelo detrás (si está cerca). Con el material del humo: el del polvo solo se precalienta con
      // la geometría del anillo y dibujarlo con la de las bocanadas enlazaría otro programa en ese fotograma
      const gy = groundY(x - _bd.x * 1.5, y, z - _bd.z * 1.5);
      if (rocket && y - gy < 2.6) {
        for (let i = 0; i < 3; i++) {
          _bs.set(x - _bd.x * (1.2 + i), gy + 0.15, z - _bd.z * (1.2 + i));
          drift(_bs.x, _bs.y, _bs.z, -_bd.x * 1.5 + (Math.random() - 0.5), 0.4, -_bd.z * 1.5 + (Math.random() - 0.5), 0.2, 0.9, baseMats.smoke, 0.4, 1.3, 1.5);
        }
      }
      // Bocanada de la carga de lanzamiento por la boca (el tubo mide ~1 m)
      const fx = x + _bd.x * 1.05;
      const fy = y + _bd.y * 1.05;
      const fz = z + _bd.z * 1.05;
      drift(fx, fy, fz, _bd.x * 2.5, _bd.y * 2.5, _bd.z * 2.5, 0.08, rocket ? 0.4 : 0.3, baseMats.smoke, 0.45, 0.7, 3);
      return;
    }
    // Mortero y tatuco: fogonazo y humo por la boca, a lo largo del tubo; polvo alrededor de la base
    const tatuco = kind === 'tatuco';
    flash(x + _bd.x * 0.12, y + _bd.y * 0.12, z + _bd.z * 0.12, tatuco ? 0.24 : 0.16, 0.05);
    flashLight(x, y + 0.3, z, '#ffc27a', tatuco ? 5 : 4, 0.15);
    for (let i = 0; i < 4; i++) {
      const sp = 7 - i * 1.4;
      drift(x, y, z, _bd.x * sp + (Math.random() - 0.5) * 0.6, _bd.y * sp, _bd.z * sp + (Math.random() - 0.5) * 0.6, 0.1, tatuco ? 0.85 : 0.6, tatuco ? baseMats.darkSmoke : baseMats.smoke, 0.5, 1.5 + i * 0.3, 2.8);
    }
    const gy = groundY(x, y, z) + 0.06;
    const ring = new THREE.Mesh(ringGeo, baseMats.dust.clone());
    ring.position.set(x - _bd.x * 0.6, gy, z - _bd.z * 0.6);
    addEffect(ring, 0.6, (e) => {
      const k = e.age / e.life;
      ring.scale.setScalar(0.3 + 1.1 * Math.sqrt(k));
      ring.material.opacity = 0.45 * (1 - k);
    });
  }

  // ---------------------------------------------------------------- piezas de efectos
  function spawnPuff(x, y, z, r0, r1, mat, opacity, life, rise = 0.6) {
    const m = new THREE.Mesh(puffGeo, mat.clone());
    m.position.set(x, y, z);
    m.scale.setScalar(r0);
    addEffect(m, life, (e) => {
      const k = e.age / e.life;
      m.scale.setScalar(r0 + (r1 - r0) * Math.sqrt(k));
      m.position.y += rise * 0.016;
      m.material.opacity = opacity * (1 - k);
    });
  }

  function explode(data) {
    // El propio estalló: el emparejado, o uno que nunca llegó a verse (contra una pared cercana) junto al fantasma; los
    // de los demás ya se estaban dibujando y no lo tocan
    const unseen = !projectiles.has(data.id) && !placed.has(data.id);
    removeProjectile(data.id);
    removePlaced(data.id);
    if (ghost.mesh?.visible && (data.id === ghost.matchedId || (unseen && ghost.L.active && ghost.mesh.position.distanceTo(_ghostPos.set(data.x, data.y, data.z)) < 6))) hideGhost();
    const { x, y, z } = data;
    const r = data.r || 5;
    if (data.kind === 'smoke') {
      spawnPuff(x, y + 0.2, z, 0.3, 1.6, baseMats.smoke, 0.8, 0.8);
      return;
    }
    // Granada fallida (chocó antes de armarse la espoleta, tarea 18): solo un golpe de polvo pequeño
    if (data.kind === 'dud') {
      spawnPuff(x, y + 0.05, z, 0.08, 0.45, baseMats.smoke, 0.5, 0.6, 0.3);
      return;
    }
    if (data.kind === 'stun') {
      // Destello blanco cegador y un anillo en el suelo
      const flash = new THREE.Mesh(sphereGeo, baseMats.core.clone());
      flash.position.set(x, y + 0.4, z);
      addEffect(flash, 0.35, (e) => {
        const k = e.age / e.life;
        flash.scale.setScalar(0.5 + k * 3.5);
        flash.material.opacity = 1 - k;
      });
      flashLight(x, y + 1, z, '#ffffff', 9, 0.25);
      return;
    }
    // Con three.quarks (quarksExplosions.js, solo WebGL): bola de fuego, humo, chispas y tierra con partículas; aquí
    // quedan el núcleo blanco, la luz, la onda de polvo y el quemado
    const fancy = quarks ? quarks.burst(data) : false;
    const big = data.kind === 'fire' ? 0.45 : Math.min(1.6, r / 5);
    // Claymore: la onda y la metralla van hacia delante (cono de su yaw)
    const aimed = Number.isFinite(data.yaw);
    const fwdX = aimed ? Math.sin(data.yaw) : 0;
    const fwdZ = aimed ? Math.cos(data.yaw) : 0;
    // Núcleo y bola de fuego
    const core = new THREE.Mesh(sphereGeo, baseMats.core.clone());
    const ball = fancy ? null : new THREE.Mesh(sphereGeo, baseMats.fireball.clone());
    core.position.set(x + fwdX * 0.7, y + 0.5 * big, z + fwdZ * 0.7);
    const fireGroup = new THREE.Group();
    fireGroup.add(core);
    if (ball) {
      ball.position.copy(core.position);
      fireGroup.add(ball);
    }
    addEffect(fireGroup, 0.55, (e) => {
      const k = e.age / e.life;
      core.scale.setScalar(big * (0.6 + 1.6 * Math.sqrt(k)));
      ball?.scale.setScalar(big * (1 + 2.6 * Math.sqrt(k)));
      core.material.opacity = Math.max(0, 1 - k * 2.2);
      if (ball) {
        ball.material.opacity = 0.9 * (1 - k);
        ball.position.y += 0.02;
      }
    });
    flashLight(x, y + 1.2, z, '#ffb15c', 14 * big, 0.3);
    if (data.kind === 'fire') return;

    // Onda de polvo a ras de suelo
    const gy = groundY(x, y, z) + 0.06;
    const ring = new THREE.Mesh(ringGeo, baseMats.dust.clone());
    ring.position.set(x, gy, z);
    addEffect(ring, 0.7, (e) => {
      const k = e.age / e.life;
      ring.scale.setScalar(0.5 + r * 1.1 * Math.sqrt(k));
      ring.material.opacity = 0.55 * (1 - k);
    });
    if (fancy) {
      if (onScorch) onScorch(x, y, z, r);
      else addScorchMark(x, gy, z, r);
      return;
    }
    // Humo oscuro que sube
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      spawnPuff(x + Math.cos(a) * 0.6 * big, y + 0.4 + Math.random() * 0.6, z + Math.sin(a) * 0.6 * big, 0.4 * big, 2.1 * big, baseMats.darkSmoke, 0.65, 2.4 + Math.random(), 1.2);
    }
    // Esquirlas incandescentes con gravedad
    const shards = new THREE.Group();
    const vel = [];
    for (let i = 0; i < 14; i++) {
      const s = new THREE.Mesh(shardGeo, baseMats.shard);
      s.position.set(x, y + 0.3, z);
      const a = aimed ? Math.atan2(fwdZ, fwdX) + (Math.random() - 0.5) * 1.05 : Math.random() * Math.PI * 2;
      const up = aimed ? 0.5 + Math.random() * 3 : 3 + Math.random() * 7;
      const out = aimed ? 12 + Math.random() * 10 : 5 + Math.random() * 9;
      vel.push(new THREE.Vector3(Math.cos(a) * out, up, Math.sin(a) * out));
      shards.add(s);
    }
    addEffect(shards, 0.9, (e, dt) => {
      for (let i = 0; i < shards.children.length; i++) {
        const s = shards.children[i];
        vel[i].y -= 16 * dt;
        s.position.addScaledVector(vel[i], dt);
        s.lookAt(s.position.x + vel[i].x, s.position.y + vel[i].y, s.position.z + vel[i].z);
      }
      shards.visible = e.age < e.life * 0.95;
    });
    // Quemado que queda en el suelo y en las paredes cercanas (world/decals.js); sin él, una mancha temporal
    if (onScorch) onScorch(x, y, z, r);
    else addScorchMark(x, gy, z, r);
  }

  /** Mancha temporal de quemado (sin decals.js). */
  function addScorchMark(x, gy, z, r) {
    const scorch = new THREE.Mesh(scorchGeo, baseMats.scorch.clone());
    scorch.position.set(x, gy + 0.01, z);
    scorch.scale.setScalar(r * 0.35);
    addEffect(scorch, 25, (e) => {
      scorch.material.opacity = 0.55 * Math.min(1, (e.life - e.age) / 5);
    });
  }

  function flashLight(x, y, z, color, intensity, dur) {
    blastLight.position.set(x, y, z);
    blastLight.color.set(color);
    blastLight.intensity = intensity;
    blastLightTimer = dur;
    blastPeak = intensity;
    blastDur = dur;
  }

  // ---------------------------------------------------------------- áreas de humo y fuego
  function addArea(data) {
    if (areas.has(data.id)) return;
    const life = (data.durationMs || 10000) / 1000;
    const r = data.r || 5;
    const gy = groundY(data.x, data.y, data.z);
    // three.quarks (solo WebGL): llamas y humo con partículas. La nube de humo conserva sus bolas (son las que tapan la
    // vista, también desde dentro) y suma volutas con textura
    const qArea = quarks ? quarks.startArea(data, data.x, gy, data.z) : null;
    let qEnded = false;
    const endQ = () => {
      if (qArea && !qEnded) {
        qEnded = true;
        quarks.endArea(qArea);
      }
    };
    if (data.kind === 'smoke') {
      // Nube densa: bolas que crecen, se mueven despacio y se desvanecen al final
      const group = new THREE.Group();
      const puffs = [];
      for (let i = 0; i < puffCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const d = Math.sqrt(Math.random()) * r * 0.75;
        const m = new THREE.Mesh(puffGeo, baseMats.smoke.clone());
        if (data.color) m.material.color.set(data.color); // humo de color (p. ej. verde del paquete aéreo)
        const size = r * (0.35 + Math.random() * 0.3) * puffGrow;
        m.position.set(data.x + Math.cos(a) * d, gy + size * 0.55 + Math.random() * r * 0.35, data.z + Math.sin(a) * d);
        m.userData = { size, drift: (Math.random() - 0.5) * 0.25, phase: Math.random() * 6 };
        group.add(m);
        puffs.push(m);
      }
      const e = addEffect(group, life, (ef) => {
        const grow = Math.min(1, ef.age / 2.5);
        const fade = Math.min(1, (ef.life - ef.age) / 3);
        if (ef.life - ef.age < 3.5) endQ();
        for (const m of puffs) {
          const u = m.userData;
          m.scale.setScalar(u.size * (0.25 + 0.75 * grow) * (1 + 0.05 * Math.sin(ef.age * 0.7 + u.phase)));
          m.position.x += u.drift * 0.01;
          m.material.opacity = 0.82 * grow * fade;
        }
      });
      e.onEnd = endQ;
      areas.set(data.id, e);
    } else if (data.kind === 'fire') {
      // Llamas que titilan sobre el suelo + mancha negra
      const group = new THREE.Group();
      const flames = [];
      const n = qArea ? 0 : Math.round(6 + r * 3);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const d = Math.sqrt(Math.random()) * r * 0.9;
        const fx = data.x + Math.cos(a) * d;
        const fz = data.z + Math.sin(a) * d;
        const fy = groundY(fx, gy, fz);
        const f = new THREE.Mesh(flameGeo, (i % 3 === 0 ? baseMats.flameCore : baseMats.flame).clone());
        f.position.set(fx, fy, fz);
        f.userData = { h: 0.6 + Math.random() * 1.1, phase: Math.random() * 10 };
        group.add(f);
        flames.push(f);
      }
      const scorch = new THREE.Mesh(scorchGeo, baseMats.scorch.clone());
      scorch.position.set(data.x, gy + 0.03, data.z);
      scorch.scale.setScalar(r);
      group.add(scorch);
      // El suelo queda chamuscado después de apagarse
      onScorch?.(data.x, gy, data.z, r * 1.2);
      fireLight.position.set(data.x, gy + 1, data.z);
      let smokeAccum = 0;
      const e = addEffect(group, life, (ef, dt) => {
        const fade = Math.min(1, (ef.life - ef.age) / 1.5);
        for (const f of flames) {
          const u = f.userData;
          const flick = 0.75 + 0.25 * Math.sin(ef.age * 14 + u.phase) + 0.1 * Math.sin(ef.age * 31 + u.phase * 2);
          f.scale.set(1, u.h * flick * fade, 1);
          f.material.opacity = 0.85 * fade;
        }
        if (fireLightOwner === e) fireLight.intensity = (3 + Math.sin(ef.age * 20) * 0.8) * fade;
        if (ef.life - ef.age < 1.2) endQ();
        smokeAccum += dt;
        if (!qArea && smokeAccum > 0.35 && fade > 0.3) {
          smokeAccum = 0;
          spawnPuff(data.x + (Math.random() - 0.5) * r, gy + 1.2, data.z + (Math.random() - 0.5) * r, 0.3, 1.4, baseMats.darkSmoke, 0.45, 2.2, 1.5);
        }
      });
      fireLightOwner = e;
      e.onEnd = endQ;
      e.fire = { x: data.x, z: data.z, r };
      areas.set(data.id, e);
    }
  }

  // ---------------------------------------------------------------- bucle
  // ---------------------------------------------------------------- jugadores en llamas
  /** key -> { until, getPos, accum } */
  const burning = new Map();
  /**
   * Llamas sobre un jugador que arde (el servidor avisa con PLAYER_BURNING).
   * @param {string} key id del jugador
   * @param {number} ms cuánto más arde
   * @param {() => ({x:number,y:number,z:number}|null)} getPos posición actual de sus pies (null si ya no se ve)
   */
  function setBurning(key, ms, getPos) {
    const b = burning.get(key);
    const until = performance.now() + ms;
    if (b) {
      b.until = Math.max(b.until, until);
      b.getPos = getPos;
    } else burning.set(key, { until, getPos, accum: 0 });
  }

  function updateBurning(dt) {
    const now = performance.now();
    for (const [key, b] of burning) {
      const pos = now < b.until ? b.getPos() : null;
      if (!pos) {
        burning.delete(key);
        continue;
      }
      b.accum += dt;
      if (b.accum < 0.06) continue;
      b.accum = 0;
      // Lenguas de fuego que suben por el cuerpo y algo de humo oscuro
      const ox = (Math.random() - 0.5) * 0.5;
      const oz = (Math.random() - 0.5) * 0.5;
      const h = 0.3 + Math.random() * 1.3;
      spawnPuff(pos.x + ox, pos.y + h, pos.z + oz, 0.12, 0.32, Math.random() < 0.35 ? baseMats.flameCore : baseMats.flame, 0.9, 0.35, 2.2);
      if (Math.random() < 0.25) spawnPuff(pos.x + ox, pos.y + 1.7, pos.z + oz, 0.15, 0.55, baseMats.darkSmoke, 0.4, 1.1, 1.6);
    }
  }

  function update(dt, renderTime) {
    quarks?.update(dt);
    updateProjectiles(dt, renderTime);
    updatePlaced(dt);
    updateBurning(dt);
    if (blastLightTimer > 0) {
      blastLightTimer -= dt;
      blastLight.intensity = Math.max(0, blastPeak * (blastLightTimer / (blastDur || 0.3)));
    }
    for (let i = effects.length - 1; i >= 0; i--) {
      const e = effects[i];
      e.age += dt;
      if (e.age >= e.life) {
        disposeEffect(e);
        effects.splice(i, 1);
        if (fireLightOwner === e) {
          fireLightOwner = null;
          fireLight.intensity = 0;
        }
        for (const [id, a] of areas) if (a === e) areas.delete(id);
        continue;
      }
      e.update(e, dt);
    }
  }

  function reset() {
    quarks?.reset();
    burning.clear();
    hideGhost();
    for (const [id, p] of projectiles) removeProjectile(id, p);
    for (const id of [...placed.keys()]) removePlaced(id);
    lastPlacedList = null;
    for (const e of effects) disposeEffect(e);
    effects.length = 0;
    areas.clear();
    blastLight.intensity = 0;
    blastLightTimer = 0;
    fireLight.intensity = 0;
    fireLightOwner = null;
  }

  /** 0..1: cuán cerca está un punto del fuego activo más próximo (para el bucle de crepitar). */
  function fireProximity(x, z) {
    let best = 0;
    for (const e of areas.values()) {
      const d = e.fire ? Math.hypot(e.fire.x - x, e.fire.z - z) : Infinity;
      if (d === Infinity) continue;
      const k = 1 - Math.max(0, d - e.fire.r) / 28;
      if (k > best) best = Math.min(1, k);
    }
    return best;
  }

  return { syncProjectiles, syncPlaced, countPlaced, explode, addArea, update, reset, fireProximity, setBurning, launchLocal, launchBlast, vehicleBlast };
}
