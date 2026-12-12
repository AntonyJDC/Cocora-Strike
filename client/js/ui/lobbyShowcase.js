// client/js/ui/lobbyShowcase.js
// Personaje del lobby en 3D: el uniforme elegido en el equipamiento, con su arma inicial (y la apariencia de la
// armería) en la mano, respirando en su pose de espera. Se gira arrastrando con el ratón.
// Tiene su propio lienzo WebGL transparente sobre el fondo del lobby; solo dibuja mientras el lobby está a la vista
// (a 30 fps como máximo) y libera el personaje anterior al cambiarlo.
// Los demás jugadores reales de la sala (no los bots) aparecen a los lados con su personaje, su arma y su
// apariencia, con el nombre y el nivel encima (como en la sala de espera de los shooters).

import * as THREE from 'three';
import { createVoxelAvatar } from '../player/avatar.js';
import { ensureSoldierCharacter, isSoldierCharacterReady } from '../player/soldierAvatar.js';
import { PLAYER_STATE, MOVE_MODE } from '/shared/mapData.js';
import { createContextSuspender } from './contextSuspender.js';

const FRAME_SEC = 1 / 30;
const IDLE_SPIN = 0.0; // rad/s de giro automático (0: quieto hasta que el jugador lo gire)
const BASE_YAW = 1.15; // de frente y un poco de tres cuartos (el modelo mira a +X sin girar)
// Con arma de fuego la pose de apuntado gira el torso: se compensa para que siga mirando a la cámara
const ARMED_YAW = 0.7;
const baseYawFor = (weapon) => (weapon && weapon !== 'fists' ? ARMED_YAW : BASE_YAW);
// Sitios de los compañeros: a los lados y un paso por detrás del jugador
const MATE_SLOTS = [
  { x: -1.15, z: -1.1 },
  { x: 1.15, z: -1.1 },
  { x: -2.15, z: -2.4 },
  { x: 2.15, z: -2.4 }
];
/** Corona amarilla junto al nombre del anfitrión de la sala. */
const HOST_CROWN = '<span class="lb-tag-host" title="Anfitrión de la sala" aria-label="Anfitrión">' +
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#facc15" stroke="#a16207" stroke-width="1.2" stroke-linejoin="round" ' +
  'd="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8z"/><circle cx="3" cy="7.5" r="1.6" fill="#facc15"/><circle cx="12" cy="4.5" r="1.6" fill="#facc15"/>' +
  '<circle cx="21" cy="7.5" r="1.6" fill="#facc15"/></svg></span>';
const HALF_FOV_TAN = Math.tan(THREE.MathUtils.degToRad(26 / 2));
const _proj = new THREE.Vector3();

let _shadowRes = null;
/** Sombra suave bajo los pies (textura radial generada una vez y compartida: antes una por compañero, sin liberar). */
function createContactShadow() {
  if (_shadowRes) {
    const mesh = new THREE.Mesh(_shadowRes.geo, _shadowRes.mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.01;
    return mesh;
  }
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1.6, 1.0),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.01;
  _shadowRes = { geo: mesh.geometry, mat: mesh.material };
  return mesh;
}

/**
 * @param {{ container: HTMLElement, isVisible: () => boolean, maxPixelRatio?: number }} opts maxPixelRatio: 1 en el
 *   teléfono (su DPR de 2.5-3 eran 6-9 veces los píxeles de un personaje que ocupa media pantalla)
 */
export function createLobbyShowcase({ container, isVisible, maxPixelRatio = 1.5 }) {
  const canvas = document.createElement('canvas');
  canvas.className = 'lb-showcase-canvas';
  container.appendChild(canvas);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(maxPixelRatio, window.devicePixelRatio || 1));

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#eaf6ff', '#4a5a3a', 1.6));
  const sun = new THREE.DirectionalLight('#fff1d6', 2.6);
  sun.position.set(2.4, 4.2, 3.2);
  scene.add(sun);
  const rim = new THREE.DirectionalLight('#9fd3ff', 1.4);
  rim.position.set(-2.6, 2.4, -2.8);
  scene.add(rim);
  scene.add(createContactShadow());

  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 30);
  const turntable = new THREE.Group();
  scene.add(turntable);

  let avatar = null;
  let current = { character: null, weapon: 'fists', skins: null };
  let selfLabel = { name: '', level: 1, host: false };
  /** Compañeros que llegaron con la sala tapada por la partida (setMates al volver). */
  let pendingMates = null;
  let selfEmote = ''; // baile del propio personaje ("id#n" o '')
  /** @type {Map<string, { info: any, avatar: any, group: THREE.Group, tag: HTMLElement, slot: number }>} */
  const mates = new Map();
  const tagLayer = document.createElement('div');
  tagLayer.className = 'lb-tags';
  container.appendChild(tagLayer);
  const selfTag = document.createElement('div');
  selfTag.className = 'lb-tag lb-tag-self';
  tagLayer.appendChild(selfTag);
  const moreTag = document.createElement('div');
  moreTag.className = 'lb-tag-more hidden';
  tagLayer.appendChild(moreTag);
  let yaw = BASE_YAW;
  let yawVel = 0;
  let dragging = false;
  let lastX = 0;
  let raf = 0;
  let acc = 0;
  let lastT = 0;
  // Programas de la GPU de lo que entra en escena (personaje, compañeros): se compilan en paralelo antes de dibujarlo.
  // Este lienzo tiene su propio contexto WebGL, así que nada se precalentó; el primer dibujo compilaba en el acto
  // (~0.3-0.6 s congelada la sala en la Iris Xe, tarea 14b). Mientras tanto el lienzo conserva el último fotograma.
  let ready = true;
  let compileToken = 0;
  // En partida el contexto se suelta (suspend): sus texturas, búferes, programas y el framebuffer con MSAA no se
  // comparten con el renderizador principal y solo ocupaban memoria (auditoría A7). Al volver a la sala se recupera.
  // (contextSuspender.js: espera a que acabe una compilación en curso y reintenta la recuperación si hace falta)
  /** @type {Promise<unknown> | null} */
  let compiling = null;
  function prepare() {
    if (!renderer.compileAsync) return;
    ready = false;
    if (ctx.suspended || renderer.getContext().isContextLost()) return; // se compila al recuperar el contexto
    const token = ++compileToken;
    const done = () => {
      if (token === compileToken) ready = true;
    };
    const p = renderer.compileAsync(scene, camera).then(done, done);
    compiling = p;
    p.then(() => {
      if (compiling === p) compiling = null;
    });
  }

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    frameCamera();
  }

  /** Encuadre de cuerpo entero; con compañeros se aleja lo justo para que quepan todos. */
  function frameCamera() {
    // Más cerca en pantallas anchas, más lejos si el contenedor es estrecho
    let dist = camera.aspect < 0.75 ? 7.0 : 5.9;
    for (const m of mates.values()) {
      const s = MATE_SLOTS[m.slot];
      dist = Math.max(dist, (Math.abs(s.x) + 0.55) / (HALF_FOV_TAN * camera.aspect) + s.z);
    }
    dist = Math.min(dist, 12);
    const lift = (dist - 5.9) * 0.06; // algo más alto al alejarse: se ven los nombres de los de atrás
    camera.position.set(0, 1.05 + lift, dist);
    camera.lookAt(0, 0.95 + lift * 0.5, -0.6 * Math.min(1, mates.size));
    camera.updateProjectionMatrix();
  }

  function tagHtml(name, level, self, host) {
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    return `<span class="lb-tag-lvl">${Number(level) || 1}</span><span class="lb-tag-name">${esc(name || 'Jugador')}</span>${self ? '<span class="lb-tag-you">TÚ</span>' : ''}${host ? HOST_CROWN : ''}`;
  }

  /** Coloca la etiqueta HTML sobre la cabeza (proyección de la cámara). */
  function placeTag(tag, x, y, z) {
    _proj.set(x, y, z).project(camera);
    const visible = _proj.z < 1 && Math.abs(_proj.x) < 1.1 && Math.abs(_proj.y) < 1.1;
    tag.style.display = visible ? '' : 'none';
    if (!visible) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    tag.style.transform = `translate(-50%, -100%) translate(${((_proj.x + 1) / 2) * w}px, ${((1 - _proj.y) / 2) * h}px)`;
  }

  /**
   * Personaje que aún no cargó (soldierAvatar.ensureSoldierCharacter): `then` cuando esté. @returns {boolean} si hay que esperar
   */
  function waitCharacter(character, then) {
    if (isSoldierCharacterReady(character)) return false;
    ensureSoldierCharacter(character).then(then);
    return true;
  }

  function buildMate(info, slot) {
    const group = new THREE.Group();
    const s = MATE_SLOTS[slot];
    group.position.set(s.x, 0, s.z);
    // Mirando hacia la cámara, girados un poco hacia el centro
    group.rotation.y = baseYawFor(info.weapon) - Math.sign(s.x) * 0.35;
    const shadow = createContactShadow();
    group.add(shadow);
    const av = createVoxelAvatar('', info.colorIdx || 0, true, info.weaponSkins || null, info.character || 'auto');
    av.setWeapon(info.weapon || 'fists');
    group.add(av.root);
    scene.add(group);
    prepare();
    const tag = document.createElement('div');
    tag.className = 'lb-tag';
    tag.innerHTML = tagHtml(info.name, info.level, false, info.host);
    tagLayer.appendChild(tag);
    const m = { info, avatar: av, group, tag, slot, phase: Math.random() * 10 };
    for (let i = 0; i < 40; i++) animateMate(m, 0.05);
    av.setEmote?.(info.emote || '');
    // Con el soldado base mientras llega su personaje
    waitCharacter(info.character, () => {
      if (mates.get(info.id) !== m) return; // se fue o ya cambió
      disposeMate(m);
      const fresh = buildMate(m.info, slot);
      fresh.skinsKey = m.skinsKey;
      mates.set(info.id, fresh);
    });
    return m;
  }

  function disposeMate(m) {
    m.group.removeFromParent();
    m.avatar.dispose?.();
    m.tag.remove();
  }

  function animateMate(m, dt) {
    m.avatar.animate(0, PLAYER_STATE.GROUND, m.info.weapon || 'fists', -0.05, MOVE_MODE.IDLE, dt, false, false, false, 0, -1);
  }

  function rebuild() {
    // Al elegir uno sin cargar se queda el de antes hasta que esté (un instante) en vez de pasar por el soldado base
    const wanted = current.character;
    if (avatar && waitCharacter(wanted, () => current.character === wanted && rebuild())) return;
    if (avatar) {
      avatar.root.removeFromParent();
      avatar.dispose?.();
      avatar = null;
    }
    avatar = createVoxelAvatar('', 0, true, current.skins, current.character || 'auto');
    avatar.setWeapon(current.weapon);
    turntable.add(avatar.root);
    prepare();
    // Unos pasos de animación para que arranque ya en su pose (sin un fotograma en pose T)
    for (let i = 0; i < 40; i++) stepAnimation(0.05);
    avatar.setEmote?.(selfEmote);
  }

  function stepAnimation(dt) {
    if (!avatar) return;
    avatar.animate(0, PLAYER_STATE.GROUND, current.weapon, -0.05, MOVE_MODE.IDLE, dt, false, false, false, 0, -1);
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (!ready || !isVisible() || document.hidden) {
      lastT = t;
      return;
    }
    const dt = Math.min(0.1, (t - (lastT || t)) / 1000);
    lastT = t;
    acc += dt;
    if (acc < FRAME_SEC) return;
    const step = acc;
    acc = 0;
    if (!dragging) {
      yaw += yawVel * step + IDLE_SPIN * step;
      yawVel *= Math.exp(-4 * step);
    }
    turntable.rotation.y = yaw;
    stepAnimation(step);
    for (const m of mates.values()) animateMate(m, step);
    renderer.render(scene, camera);
    // Nombres y niveles sobre las cabezas
    placeTag(selfTag, 0, 2.08, 0);
    for (const m of mates.values()) {
      const s = MATE_SLOTS[m.slot];
      placeTag(m.tag, s.x, 2.08, s.z);
    }
  }

  // Girar arrastrando (con inercia al soltar)
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    yawVel = 0;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    yaw += dx * 0.012;
    yawVel = dx * 0.6;
  });
  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('dblclick', () => {
    yaw = baseYawFor(current.weapon);
    yawVel = 0;
  });

  if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(container);
  window.addEventListener('resize', resize);
  resize();

  const ctx = createContextSuspender({
    isLost: () => renderer.getContext().isContextLost(),
    lose: () => renderer.forceContextLoss(),
    restore: () => renderer.forceContextRestore(),
    pendingCompile: () => compiling,
    nextFrame: (fn) => requestAnimationFrame(fn),
    // Contexto de vuelta (o nunca se soltó): three vuelve a subir todo al dibujar; antes se compilan los programas
    onResumed: () => {
      resize();
      prepare();
      startLoop();
    }
  });
  // (three escucha antes los mismos eventos: en webglcontextlost hace preventDefault, que permite recuperarlo)
  canvas.addEventListener('webglcontextlost', () => ctx.onContextLost());
  canvas.addEventListener('webglcontextrestored', () => ctx.onContextRestored());

  function startLoop() {
    cancelAnimationFrame(raf);
    lastT = 0;
    raf = requestAnimationFrame(frame);
  }

  return {
    /**
     * @param {{ character?: string, weapon?: string, skins?: Record<string, string> }} next
     */
    set(next) {
      const characterChanged = next.character !== undefined && next.character !== current.character;
      const skinsChanged = next.skins !== undefined && next.skins !== current.skins;
      const weaponChanged = next.weapon !== undefined && next.weapon !== current.weapon;
      current = { ...current, ...next };
      if (characterChanged || weaponChanged) {
        yaw = baseYawFor(current.weapon);
        yawVel = 0;
      }
      if (!avatar || characterChanged) rebuild();
      else {
        if (skinsChanged) avatar.setWeaponSkins?.(current.skins);
        avatar.setWeapon(current.weapon);
      }
    },
    /** Baile del propio personaje: valor "id#n" de shared/emotes.js o '' (lo reparte el servidor a toda la sala). */
    setSelfEmote(value) {
      selfEmote = typeof value === 'string' ? value : '';
      avatar?.setEmote?.(selfEmote);
    },
    /**
     * Al empezar una partida el servidor quita los bailes de la sala sin mandar un estado nuevo: sin esto, al volver a la
     * sala con la partida en curso la vitrina retomaba el último baile (en bucle, para siempre).
     */
    clearEmotes() {
      this.setSelfEmote('');
      for (const m of mates.values()) {
        m.info = { ...m.info, emote: '' };
        m.avatar.setEmote?.('');
      }
    },
    /** Nombre, nivel y si es el anfitrión (etiqueta sobre el personaje del centro). */
    setSelf({ name, level, host }) {
      selfLabel = { name: name ?? selfLabel.name, level: level ?? selfLabel.level, host: host ?? selfLabel.host };
      selfTag.innerHTML = tagHtml(selfLabel.name, selfLabel.level, true, selfLabel.host);
      selfTag.classList.toggle('hidden', !selfLabel.name);
    },
    /**
     * Compañeros de sala (solo humanos, sin uno mismo). Se reconstruye solo quien cambió de personaje.
     * @param {Array<{ id: string, name: string, level?: number, character?: string, weapon?: string,
     *   weaponSkins?: Record<string, string>, colorIdx?: number, host?: boolean }>} list
     */
    setMates(list) {
      // En partida no se ve: armar el avatar de quien se conecta daba un tirón a los que juegan
      if (ctx.suspended) {
        pendingMates = list;
        return;
      }
      pendingMates = null;
      const shown = (list || []).slice(0, MATE_SLOTS.length);
      const keep = new Set(shown.map((p) => p.id));
      for (const [id, m] of mates) {
        if (!keep.has(id)) {
          disposeMate(m);
          mates.delete(id);
        }
      }
      const used = new Set([...mates.values()].map((m) => m.slot));
      for (const info of shown) {
        const m = mates.get(info.id);
        const skinsKey = JSON.stringify(info.weaponSkins || null);
        if (m) {
          if (m.info.character !== info.character || m.skinsKey !== skinsKey) {
            const slot = m.slot;
            disposeMate(m);
            const fresh = buildMate(info, slot);
            fresh.skinsKey = skinsKey;
            mates.set(info.id, fresh);
          } else {
            if (m.info.weapon !== info.weapon) {
              m.avatar.setWeapon(info.weapon || 'fists');
              m.group.rotation.y = baseYawFor(info.weapon) - Math.sign(MATE_SLOTS[m.slot].x) * 0.35;
            }
            m.info = info;
            m.avatar.setEmote?.(info.emote || '');
            m.tag.innerHTML = tagHtml(info.name, info.level, false, info.host);
          }
          continue;
        }
        let slot = 0;
        while (used.has(slot)) slot++;
        used.add(slot);
        const fresh = buildMate(info, slot);
        fresh.skinsKey = skinsKey;
        mates.set(info.id, fresh);
      }
      const extra = (list || []).length - shown.length;
      moreTag.classList.toggle('hidden', extra <= 0);
      moreTag.textContent = extra > 0 ? `+${extra} en la sala` : '';
      frameCamera();
    },
    start() {
      startLoop();
    },
    stop() {
      cancelAnimationFrame(raf);
    },
    /**
     * Al empezar la partida: para el bucle y suelta el contexto WebGL con todo lo subido a él (los personajes siguen
     * armados en memoria; sus geometrías y texturas son las compartidas con el juego).
     */
    suspend() {
      if (ctx.suspended) return;
      cancelAnimationFrame(raf);
      compileToken++; // una compilación que acabe estando suspendido no marca la escena como lista
      ready = false;
      ctx.suspend();
    },
    /** Al volver a la sala: recupera el contexto (asíncrono: webglcontextrestored compila y vuelve a dibujar). */
    resume() {
      ctx.resume();
      if (pendingMates) this.setMates(pendingMates);
    },
    /** Depuración: ¿el contexto está suelto? */
    get suspended() {
      return ctx.suspended;
    },
    /** Depuración: el avatar del propio personaje (o null). */
    get selfAvatar() {
      return avatar;
    },
    /** Depuración: fija el giro del personaje. */
    setYaw(v) {
      yaw = v;
      yawVel = 0;
    }
  };
}
