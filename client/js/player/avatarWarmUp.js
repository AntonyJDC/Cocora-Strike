// client/js/player/avatarWarmUp.js
// Avatares de muestra (cada personaje como rival y uno como jugador local) para que sus programas de la GPU estén
// enlazados y sus texturas subidas antes de la partida: el cuerpo con piel (opaco y, el local, transparente para el
// fundido de cámara), los guantes de cinco dedos, la placa con el nombre, el paracaídas y las armas en tercera persona
// (también la medida del apoyo de la mano izquierda de las armas largas, tpSupport.js).
// Antes se enlazaban al verse por primera vez: al subir al avión y al aterrizar en práctica (los 28 muñecos), con
// fotogramas de 0.5-1.7 s en la Iris Xe (tarea 14b).
// Compilar no basta con ANGLE (D3D11): el primer dibujo de cada programa aún enlazaba 100-250 ms. main.js lo hace en la
// sala, en momentos libres y sin entrada del jugador (runWhenIdle), con el plan de avatarWarmPlan.js (un avatar o una
// pieza o una textura por tramo; cada pieza en una escena mínima: quality.js drawIsolated). Si la partida empieza
// antes de acabar, lo que falte se hace en la transición (la escena aún no se dibuja). El grupo NO está en la escena
// (ni la cola de calentamiento ni warmUpGpu lo recorren); se conservan sus materiales para que three no libere sus
// programas.
import * as THREE from 'three';
import { createVoxelAvatar } from './avatar.js';
import { CHARACTER_VARIANTS, AUTO_VARIANT_COUNT } from './characterModels.js';
import { prepareAvatarLods } from './avatarLod.js';

/**
 * Avatares de muestra: [personaje, local]. Cada personaje como rival (primero los uniformes que reparte 'auto', los de
 * los bots) y uno como jugador local (materiales transparentes para el fundido de cámara: el mismo tipo de material en
 * todos los personajes, así que basta uno).
 * @param {(id: string) => boolean} [ready] solo los personajes ya cargados (los demás se añaden al llegar)
 * @returns {[string, boolean][]}
 */
export function avatarWarmSpecs(ready = () => true) {
  const ids = CHARACTER_VARIANTS.map((v) => v.id).filter(ready);
  const auto = ids.slice(0, AUTO_VARIANT_COUNT);
  /** @type {[string, boolean][]} */
  const out = [['base', true], ...auto.map((id) => /** @type {[string, boolean]} */ ([id, false])), ['base', false]];
  for (const id of ids.slice(AUTO_VARIANT_COUNT)) out.push([id, false]);
  return out;
}

/**
 * Grupo (fuera de la escena) para los avatares de muestra: diminuto y muy por debajo del suelo.
 * @returns {THREE.Group}
 */
export function createAvatarWarmGroup() {
  const group = new THREE.Group();
  group.name = 'avatarWarmUp';
  group.position.set(0, -4000, 0);
  group.scale.setScalar(1e-3);
  group.updateMatrixWorld(true);
  return group;
}

/**
 * Añade al grupo un avatar del personaje `id` (rival o local) con todas sus armas, todo visible y con sus matrices de
 * mundo calculadas (las piezas se dibujan sueltas, drawIsolated).
 * @param {THREE.Group} group
 * @param {string} id
 * @param {boolean} local
 * @returns {THREE.Object3D}
 */
export function addWarmAvatar(group, id, local) {
  const avatar = createVoxelAvatar('-', 0, local, null, id, 'auto');
  // Venda, rollo, estuche e inyector de curarse (tpHeal.js): su venda medida en este cuerpo y sus materiales, ya
  avatar.prepareHeal?.();
  prepareAvatarLods(avatar); // cuerpo y armas con menos triángulos para los lejanos: aquí, no al llegar los bots
  const root = avatar.root;
  // Apoyo de la mano izquierda de las armas largas (tpSupport.js; una vez por modelo): si no, se medía con rayos en el
  // primer fotograma con el arma en la mano. Una medida por tramo del calentamiento (avatarWarmPlan: warmTasks), con
  // las piezas visibles u ocultas como en el juego (se apuntan ahora, antes de hacer visible todo aquí abajo)
  const tasks = /** @type {any} */ (avatar).supportWarmTasks?.();
  if (tasks?.length) root.userData.warmTasks = tasks;
  root.traverse((o) => {
    o.visible = true;
  });
  group.add(root);
  root.updateMatrixWorld(true);
  return root;
}

/** Tiempo (ms) sin ratón ni teclado antes de seguir calentando: mientras el jugador usa el menú, nada. */
const INPUT_QUIET_MS = 400;
/** Tiempo libre mínimo (ms) que debe quedar en el momento libre del navegador para dar un paso. */
const IDLE_MIN_MS = 12;

/**
 * Da los pasos de `worker` (avatarWarmPlan.createAvatarWarmWorker) uno por momento libre del navegador
 * (requestIdleCallback con al menos IDLE_MIN_MS libres), solo si `canRun()` (en la sala) y sin entrada reciente del
 * jugador (ratón, teclado, rueda en los últimos INPUT_QUIET_MS, ni entrada pendiente). Se resuelve al acabar. `stats`
 * guarda el paso más largo (ms) y cuántos se dieron.
 * @param {{ step: () => string | null, done: () => boolean }} worker
 * @param {{ canRun: () => boolean, stats?: { maxStepMs: number, steps: number, maxKind?: string } }} opts
 * @returns {Promise<void>}
 */
export function runWhenIdle(worker, { canRun, stats = { maxStepMs: 0, steps: 0 } }) {
  return new Promise((resolve) => {
    let lastInput = 0;
    const onInput = () => {
      lastInput = performance.now();
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];
    for (const t of events) window.addEventListener(t, onInput, { passive: true, capture: true });
    const finish = () => {
      for (const t of events) window.removeEventListener(t, onInput, { capture: true });
      resolve();
    };
    const hasIdle = typeof requestIdleCallback === 'function';
    const schedule = () => (hasIdle ? requestIdleCallback(tick) : setTimeout(() => tick(null), 50));
    const tick = (/** @type {IdleDeadline | null} */ deadline) => {
      if (worker.done()) return finish();
      if (!canRun()) {
        setTimeout(schedule, 500); // fuera de la sala: se mira de vez en cuando (se sigue al volver)
        return;
      }
      const pending = /** @type {any} */ (navigator).scheduling?.isInputPending?.() === true;
      const quiet = performance.now() - lastInput > INPUT_QUIET_MS && !pending;
      const room = deadline ? deadline.timeRemaining() > IDLE_MIN_MS : true;
      if (quiet && room) {
        const t0 = performance.now();
        const kind = worker.step();
        const ms = performance.now() - t0;
        stats.steps++;
        if (ms > stats.maxStepMs) {
          stats.maxStepMs = Math.round(ms);
          stats.maxKind = kind || '';
        }
      }
      schedule();
    };
    schedule();
  });
}
