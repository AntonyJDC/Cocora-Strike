// client/js/world/gunFx.js
// Efectos de disparo en el mundo: vainas que salen expulsadas por la derecha del arma, giran, rebotan en el suelo y
// quedan unos segundos; y humo que sale de la boca del cañón y sube despacio.
// - Vainas: dos InstancedMesh (latón y cartucho rojo de escopeta) con física simple en CPU (gravedad, rebote
//   contra el piso, rozamiento). Al llenarse el pool se recicla la más vieja.
// - Humo: pool fijo de sprites con textura suave; cada uno crece y se desvanece.
// Solo visual: cada cliente lo dibuja para los disparos cercanos (los lejanos no se verían).

import * as THREE from 'three';

const CASING_CAPACITY = 140;
const SHELL_CAPACITY = 40;
const SMOKE_POOL = 72;
const CHIP_CAPACITY = 120;
const SPARK_POOL = 24;
const PENDING_POOL = 24; // vainas demoradas (cerrojo, corredera) a la espera
const CASING_LIFE = 9; // s que una vaina queda en el suelo
const CASING_FADE = 1.2; // s del final en que se encoge hasta desaparecer
const MAX_FX_DISTANCE = 90;
const GRAVITY = 9.8;

// Tamaño de la vaina (radio, largo en m) y humo por arma; sin vaina: revólver (no expulsa), armas blancas y lanzadores
const CASINGS = {
  pistol: { r: 0.0048, l: 0.019 },
  smg: { r: 0.0048, l: 0.019 },
  assault_rifle: { r: 0.0052, l: 0.045 },
  rifle: { r: 0.0058, l: 0.039 },
  // Cerrojo: la vaina sale al accionarlo, no al disparar (en primera persona con el pack manda su clip: casingDelay)
  sniper: { r: 0.0068, l: 0.064, delay: 0.42 },
  lmg_m60: { r: 0.0058, l: 0.051 },
  hmg_m2: { r: 0.0095, l: 0.099 },
  // Corredera: el cartucho sale al bombear (ídem)
  shotgun: { shell: true, r: 0.0105, l: 0.068, delay: 0.27 },
  // Revólver: no expulsa al disparar; los seis casquillos caen juntos al abrir el tambor (emitDrop)
  revolver: { r: 0.0048, l: 0.029, noEject: true }
};
const SMOKE = {
  pistol: 0.7,
  revolver: 0.9,
  smg: 0.6,
  assault_rifle: 0.8,
  rifle: 0.9,
  sniper: 1.3,
  shotgun: 1.4,
  lmg_m60: 0.9,
  hmg_m2: 1.4,
  rocket_launcher: 2.6,
  javelin: 2.6,
  mortar_60mm: 2.2,
  tatuco: 2.0
};

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _pm = new THREE.Vector3();
const _pf = new THREE.Vector3();

function smokeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, 'rgba(230,230,228,0.75)');
  grad.addColorStop(0.45, 'rgba(200,200,198,0.35)');
  grad.addColorStop(1, 'rgba(180,180,178,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Chispa: punto blanco-anaranjado muy brillante en el centro. */
function sparkTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,250,230,1)');
  grad.addColorStop(0.3, 'rgba(255,190,90,0.9)');
  grad.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCasingBatch(scene, geo, material, capacity) {
  const mesh = new THREE.InstancedMesh(geo, material, capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.name = 'shellCasings';
  scene.add(mesh);
  const items = [];
  let next = 0;
  return {
    mesh,
    items,
    spawn(x, y, z, vx, vy, vz, scale, life = CASING_LIFE) {
      const it = items[next] || (items[next] = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0, wx: 0, wy: 0, wz: 0, age: 0, rest: false, scale: 1, bounces: 0, life: CASING_LIFE });
      Object.assign(it, { x, y, z, vx, vy, vz, age: 0, rest: false, scale, bounces: 0, life });
      it.rx = Math.random() * Math.PI;
      it.ry = Math.random() * Math.PI;
      it.rz = Math.PI / 2;
      it.wx = (Math.random() - 0.5) * 30;
      it.wy = (Math.random() - 0.5) * 20;
      it.wz = (Math.random() - 0.5) * 30;
      next = (next + 1) % capacity;
      mesh.count = Math.min(capacity, Math.max(mesh.count, items.length));
    },
    clear() {
      items.length = 0;
      mesh.count = 0;
      next = 0;
    }
  };
}

/**
 * @param {THREE.Scene} scene
 * @param {() => any} getMap mapa vigente (piso para que las vainas reboten)
 * @param {() => {x:number,y:number,z:number}} getViewer posición del jugador local
 */
export function createGunFx(scene, getMap, getViewer) {
  // Vainas: cilindros pequeños de latón con un poco de brillo; cartuchos rojos con base dorada
  const brass = new THREE.MeshStandardMaterial({ color: '#c9a03a', metalness: 0.85, roughness: 0.32 });
  const red = new THREE.MeshStandardMaterial({ color: '#b91c1c', metalness: 0.1, roughness: 0.55 });
  const casingGeo = new THREE.CylinderGeometry(1, 1, 1, 8);
  const casings = createCasingBatch(scene, casingGeo, brass, CASING_CAPACITY);
  const shells = createCasingBatch(scene, casingGeo, red, SHELL_CAPACITY);
  // Astillas del impacto: trocitos oscuros que saltan de la superficie y caen
  const chipMat = new THREE.MeshLambertMaterial({ color: '#5b524a' });
  const chips = createCasingBatch(scene, new THREE.BoxGeometry(1, 1, 1), chipMat, CHIP_CAPACITY);

  // Chispas: puntos brillantes aditivos que salen disparados y se apagan en un instante
  const sparkTex = sparkTexture();
  const sparks = [];
  for (let i = 0; i < SPARK_POOL; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: sparkTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    sp.visible = false;
    sp.renderOrder = 3;
    scene.add(sp);
    sparks.push({ sp, age: 0, life: 0.1, vx: 0, vy: 0, vz: 0 });
  }
  let sparkNext = 0;
  function spawnSpark(x, y, z, vx, vy, vz) {
    const s = sparks[sparkNext];
    sparkNext = (sparkNext + 1) % SPARK_POOL;
    Object.assign(s, { age: 0, life: 0.07 + Math.random() * 0.08, vx, vy, vz });
    s.sp.position.set(x, y, z);
    s.sp.scale.set(0.035, 0.035, 0.035);
    s.sp.visible = true;
  }

  // Humo: sprites reciclados
  const smokeTex = smokeTexture();
  const smoke = [];
  for (let i = 0; i < SMOKE_POOL; i++) {
    const mat = new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, opacity: 0 });
    const sp = new THREE.Sprite(mat);
    sp.visible = false;
    sp.renderOrder = 2;
    scene.add(sp);
    smoke.push({ sp, age: 0, life: 1, vx: 0, vy: 0, vz: 0, size0: 0.1, size1: 0.5, alpha: 0.5 });
  }
  let smokeNext = 0;

  function spawnSmoke(x, y, z, vx, vy, vz, size0, size1, life, alpha, tint = 0xffffff, rise = 0.35) {
    const s = smoke[smokeNext];
    smokeNext = (smokeNext + 1) % SMOKE_POOL;
    Object.assign(s, { age: 0, life, vx, vy, vz, size0, size1, alpha, rise });
    s.sp.material.color.setHex(tint);
    s.sp.position.set(x, y, z);
    s.sp.material.rotation = Math.random() * Math.PI * 2;
    s.sp.visible = true;
  }

  /**
   * Un disparo: humo en la boca del cañón y una vaina expulsada hacia la derecha.
   * casingDelay: demora (s) de la vaina según el pack de primera persona en mano (client/js/player/packCasing.js:
   * al bombear, al echar atrás el cerrojo, tras la vaina que anima el propio pack); null/undefined = la del arma;
   * negativa (PACK_NO_CASING) = sin vaina (el pack no reprodujo el disparo).
   * view: cámara de primera persona del tirador: la vaina demorada sale de donde esté el arma al expulsarla (la boca y
   * la dirección se guardan respecto a la cámara), no de donde estaba al disparar.
   * smoke / smokeScale: dónde nace el humo y su tamaño (primera persona apuntando: centrado bajo la cruz y más tenue,
   * muzzleProject.muzzleSmokeOrigin); sin dar, en la boca y entero.
   * @param {{ weapon: string, muzzle: {x:number,y:number,z:number}, forward: {x:number,y:number,z:number},
   *   casingDelay?: number | null, view?: THREE.Camera | null, smoke?: {x:number,y:number,z:number} | null,
   *   smokeScale?: number, eject?: {x:number,y:number,z:number} | null }} shot eject: la ventana de expulsión, si está
   *   lejos de donde se supone por la boca (las ametralladoras de los vehículos)
   */
  function emitShot({ weapon, muzzle, forward, casingDelay = null, view = null, smoke = null, smokeScale = 1, eject = null }) {
    if (!muzzle || !forward) return;
    const viewer = getViewer();
    if (viewer && Math.hypot(muzzle.x - viewer.x, muzzle.y - viewer.y, muzzle.z - viewer.z) > MAX_FX_DISTANCE) return;
    const fl = Math.hypot(forward.x, forward.y, forward.z) || 1;
    const fx = forward.x / fl;
    const fy = forward.y / fl;
    const fz = forward.z / fl;
    // Derecha del tirador (horizontal) = adelante x arriba = (-fz, 0, fx)
    const rl = Math.hypot(fz, fx) || 1;
    const rx = -fz / rl;
    const rz = fx / rl;

    // Humo: un soplo rápido hacia delante y volutas que suben despacio
    const amount = (SMOKE[weapon] ?? 0.7) * (smokeScale > 0 ? smokeScale : 1);
    const s = smoke || muzzle;
    if (amount > 0) {
      spawnSmoke(s.x + fx * 0.05, s.y + fy * 0.05, s.z + fz * 0.05, fx * 1.6, fy * 1.6 + 0.25, fz * 1.6, 0.05 * amount, 0.32 * amount, 0.55, 0.5);
      spawnSmoke(s.x, s.y, s.z, fx * 0.25 + (Math.random() - 0.5) * 0.15, 0.45, fz * 0.25, 0.04 * amount, 0.42 * amount, 1.3 + Math.random() * 0.5, 0.32);
    }

    // Vaina: sale de la ventana de expulsión (un poco atrás de la boca), hacia la derecha y arriba
    const cfg = CASINGS[weapon];
    if (!cfg || cfg.noEject) return;
    if (casingDelay !== null && casingDelay < 0) return;
    const delay = casingDelay ?? cfg.delay ?? 0;
    if (delay > 0) {
      // Cerrojo o corredera: sale un momento después, al accionarlos (pool fijo; lleno, se recicla el más viejo)
      const p = pending[pendingNext];
      pendingNext = (pendingNext + 1) % PENDING_POOL;
      p.active = true;
      p.t = delay;
      p.cfg = cfg;
      p.weapon = weapon;
      p.view = view;
      _pm.set(muzzle.x, muzzle.y, muzzle.z);
      _pf.set(fx, fy, fz);
      if (view) {
        view.updateMatrixWorld();
        view.worldToLocal(_pm);
        _pf.transformDirection(view.matrixWorldInverse);
      }
      p.mx = _pm.x;
      p.my = _pm.y;
      p.mz = _pm.z;
      p.fx = _pf.x;
      p.fy = _pf.y;
      p.fz = _pf.z;
      return;
    }
    ejectCasing(cfg, weapon, muzzle, fx, fy, fz, rx, rz, eject);
  }

  /** Cerrojos y correderas pendientes (la vaina sale al accionarlos). */
  const pending = Array.from({ length: PENDING_POOL }, () => ({ active: false, t: 0, cfg: null, weapon: '', view: null, mx: 0, my: 0, mz: 0, fx: 0, fy: 0, fz: 0 }));
  let pendingNext = 0;

  /** Expulsa una vaina pendiente: con cámara, desde la boca y la dirección de ahora respecto a ella. */
  function ejectPending(p) {
    _pm.set(p.mx, p.my, p.mz);
    _pf.set(p.fx, p.fy, p.fz);
    if (p.view) {
      p.view.localToWorld(_pm);
      _pf.transformDirection(p.view.matrixWorld);
    }
    const rl = Math.hypot(_pf.z, _pf.x) || 1;
    ejectCasing(p.cfg, p.weapon, _pm, _pf.x, _pf.y, _pf.z, -_pf.z / rl, _pf.x / rl);
  }

  function ejectCasing(cfg, weapon, muzzle, fx, fy, fz, rx, rz, eject = null) {
    const back = weapon === 'pistol' ? 0.12 : 0.32;
    const ex = eject ? eject.x : muzzle.x - fx * back + rx * 0.03;
    const ey = eject ? eject.y : muzzle.y - fy * back + 0.02;
    const ez = eject ? eject.z : muzzle.z - fz * back + rz * 0.03;
    const side = 2.2 + Math.random() * 1.1;
    const up = 1.6 + Math.random() * 1.0;
    const batch = cfg.shell ? shells : casings;
    batch.spawn(ex, ey, ez, rx * side - fx * 0.4, up, rz * side - fz * 0.4, cfg);
  }

  /**
   * Impacto de una bala: contra una superficie levanta polvo del material, astillas y un par de chispas; contra un
   * jugador o animal, una pequeña nube de sangre.
   * @param {{x:number,y:number,z:number}} point
   * @param {{x:number,y:number,z:number}} from origen del disparo (de dónde vino la bala)
   * @param {boolean} [flesh] la bala dio en un jugador o animal
   */
  function emitImpact(point, from, flesh = false) {
    if (!point) return;
    const viewer = getViewer();
    if (viewer && Math.hypot(point.x - viewer.x, point.y - viewer.y, point.z - viewer.z) > MAX_FX_DISTANCE) return;
    // Rebote hacia el tirador (aproximación de la normal sin raycast)
    let bx = (from?.x ?? point.x) - point.x;
    let by = (from?.y ?? point.y) - point.y;
    let bz = (from?.z ?? point.z) - point.z;
    const bl = Math.hypot(bx, by, bz) || 1;
    bx /= bl;
    by /= bl;
    bz /= bl;
    if (flesh) {
      spawnSmoke(point.x, point.y, point.z, bx * 0.6, 0.1, bz * 0.6, 0.06, 0.28, 0.35, 0.75, 0x8b0f0f, -0.6);
      spawnSmoke(point.x, point.y, point.z, -bx * 0.9, 0.2, -bz * 0.9, 0.04, 0.22, 0.3, 0.6, 0x7f1d1d, -0.6);
      return;
    }
    // Polvo del material: un soplo rápido que sale de la pared y se queda flotando
    spawnSmoke(point.x + bx * 0.05, point.y + by * 0.05, point.z + bz * 0.05, bx * 1.4, by * 1.4 + 0.2, bz * 1.4, 0.07, 0.45, 0.7, 0.75, 0xb8ab98, 0.05);
    spawnSmoke(point.x + bx * 0.08, point.y, point.z + bz * 0.08, bx * 0.5, 0.15, bz * 0.5, 0.06, 0.6, 1.2, 0.5, 0xa89a86, 0.1);
    // Astillas
    const nChips = 3 + ((Math.random() * 3) | 0);
    for (let i = 0; i < nChips; i++) {
      const sx = bx * (1.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 2.4;
      const sy = by * 2 + 1 + Math.random() * 2.2;
      const sz = bz * (1.5 + Math.random() * 2.5) + (Math.random() - 0.5) * 2.4;
      const size = 0.012 + Math.random() * 0.016;
      chips.spawn(point.x + bx * 0.03, point.y + by * 0.03, point.z + bz * 0.03, sx, sy, sz, { r: size, l: size }, 1.6 + Math.random());
    }
    // Chispas (algunas veces, como cuando la bala pega en piedra o metal)
    if (Math.random() < 0.7) {
      for (let i = 0; i < 2; i++) {
        spawnSpark(point.x + bx * 0.02, point.y + by * 0.02, point.z + bz * 0.02, bx * 7 + (Math.random() - 0.5) * 6, by * 7 + Math.random() * 4, bz * 7 + (Math.random() - 0.5) * 6);
      }
    }
  }

  function stepCasings(batch, dt, map) {
    const { mesh, items } = batch;
    let any = false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      it.age += dt;
      const cfg = it.scale;
      if (it.age > it.life) {
        _m.makeScale(0, 0, 0);
        mesh.setMatrixAt(i, _m);
        continue;
      }
      any = true;
      if (!it.rest) {
        it.vy -= GRAVITY * dt;
        it.x += it.vx * dt;
        it.y += it.vy * dt;
        it.z += it.vz * dt;
        it.rx += it.wx * dt;
        it.ry += it.wy * dt;
        it.rz += it.wz * dt;
        const floor = map?.getFloorBelowY ? map.getFloorBelowY(it.x, it.y + 0.25, it.z) : -Infinity;
        if (it.y <= floor + cfg.r) {
          it.y = floor + cfg.r;
          if (Math.abs(it.vy) > 0.9 && it.bounces < 3) {
            // Rebote metálico: pierde casi toda la energía y gira más
            it.vy = -it.vy * 0.32;
            it.vx *= 0.45;
            it.vz *= 0.45;
            it.wx *= 0.6;
            it.wz *= 0.6;
            it.bounces++;
          } else {
            it.rest = true;
            it.rx = Math.PI / 2; // queda acostada
            it.rz = 0;
          }
        }
      }
      // Últimos segundos: se encoge (no hay transparencia por instancia)
      const fade = Math.min(1, Math.max(0, (it.life - it.age) / Math.min(CASING_FADE, it.life * 0.4)));
      _p.set(it.x, it.y, it.z);
      _q.setFromEuler(_e.set(it.rx, it.ry, it.rz));
      _s.set(cfg.r * fade, cfg.l * fade, cfg.r * fade);
      _m.compose(_p, _q, _s);
      mesh.setMatrixAt(i, _m);
    }
    if (items.length) mesh.instanceMatrix.needsUpdate = true;
    return any;
  }

  /**
   * Casquillos que caen juntos (revólver al abrir el tambor): `count` vainas desde `pos`, casi sin impulso.
   * @param {{ weapon: string, pos: {x:number,y:number,z:number}, count: number }} drop
   */
  function emitDrop({ weapon, pos, count }) {
    const cfg = CASINGS[weapon];
    if (!cfg || !pos) return;
    const viewer = getViewer();
    if (viewer && Math.hypot(pos.x - viewer.x, pos.y - viewer.y, pos.z - viewer.z) > MAX_FX_DISTANCE) return;
    const batch = cfg.shell ? shells : casings;
    for (let i = 0; i < count; i++) {
      const a = (i / Math.max(1, count)) * Math.PI * 2;
      batch.spawn(pos.x + Math.cos(a) * 0.012, pos.y, pos.z + Math.sin(a) * 0.012, Math.cos(a) * 0.25, -0.4 - Math.random() * 0.4, Math.sin(a) * 0.25, cfg);
    }
  }

  function update(dt) {
    const map = getMap();
    for (let i = 0; i < PENDING_POOL; i++) {
      const it = pending[i];
      if (!it.active) continue;
      it.t -= dt;
      if (it.t > 0) continue;
      it.active = false;
      ejectPending(it);
      it.view = null;
    }
    stepCasings(casings, dt, map);
    stepCasings(shells, dt, map);
    stepCasings(chips, dt, map);
    for (const s of sparks) {
      if (!s.sp.visible) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.sp.visible = false;
        continue;
      }
      s.vy -= GRAVITY * dt;
      s.sp.position.x += s.vx * dt;
      s.sp.position.y += s.vy * dt;
      s.sp.position.z += s.vz * dt;
      s.sp.material.opacity = 1 - s.age / s.life;
    }
    for (const s of smoke) {
      if (!s.sp.visible) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.sp.visible = false;
        continue;
      }
      const k = s.age / s.life;
      const drag = Math.exp(-2.5 * dt);
      s.vx *= drag;
      s.vz *= drag;
      s.vy = s.vy * drag + s.rise * dt; // el humo caliente sube; el polvo y la sangre caen
      s.sp.position.x += s.vx * dt;
      s.sp.position.y += s.vy * dt;
      s.sp.position.z += s.vz * dt;
      const size = s.size0 + (s.size1 - s.size0) * Math.sqrt(k);
      s.sp.scale.set(size, size, size);
      s.sp.material.opacity = s.alpha * (1 - k) * Math.min(1, s.age * 12);
    }
  }

  function clear() {
    for (const p of pending) {
      p.active = false;
      p.view = null;
    }
    casings.clear();
    shells.clear();
    chips.clear();
    for (const s of sparks) s.sp.visible = false;
    for (const s of smoke) s.sp.visible = false;
  }

  return { emitShot, emitDrop, emitImpact, update, clear };
}
