// client/js/ui/armory.js
// Armería del lobby: el jugador elige la apariencia de cada arma (v1 clásica, v2 detallada, modelos de época del
// repo CocoraStrike, 15 armas blancas) con vista previa 3D giratoria. La elección se guarda en el navegador y se
// envía al servidor, que la reparte en el snapshot para que todos vean la apariencia que eligió cada jugador.
// La pestaña "Arsenal" muestra explosivos y armas pesadas sin mecánica de juego todavía (solo vista previa).

import * as THREE from 'three';
import { WEAPON_VARIANTS, ARSENAL_PREVIEW_ONLY, sanitizeWeaponSkins } from '/shared/weaponVariants.js';
import { createWeaponVariantMesh, createArsenalPreviewMesh } from '../player/weaponVariants.js';

const STORAGE_KEY = 'cocora.weaponSkins';
const TABS = [
  ['fists', 'Machete'],
  ['pistol', 'Makarov'],
  ['revolver', '.357'],
  ['shotgun', '870'],
  ['smg', 'MP5'],
  ['assault_rifle', 'M4A1'],
  ['rifle', 'AK-47'],
  ['sniper', 'AWM'],
  ['arsenal', 'Arsenal']
];

export function loadSavedWeaponSkins() {
  try {
    return sanitizeWeaponSkins(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return sanitizeWeaponSkins(null);
  }
}

function saveWeaponSkins(skins) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(skins));
  } catch {
    // navegador sin almacenamiento: la elección vale solo para esta sesión
  }
}

/**
 * @param {{ onChange: (skins: Record<string, string>) => void }} opts
 */
export function createArmory({ onChange }) {
  let skins = loadSavedWeaponSkins();
  let tab = 'assault_rifle';
  let previewId = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let model = null;
  let raf = 0;

  const overlay = document.createElement('div');
  overlay.id = 'armory-overlay';
  overlay.className = 'armory-overlay hidden';
  overlay.innerHTML = `
    <div class="armory-box" role="dialog" aria-label="Armería">
      <div class="armory-head">
        <h2>🔫 Armería · Apariencia de armas</h2>
        <button class="btn btn-ghost armory-close" type="button">Cerrar</button>
      </div>
      <div class="armory-tabs"></div>
      <div class="armory-body">
        <div class="armory-preview"><div class="armory-canvas-slot"></div><div class="armory-caption"></div></div>
        <ul class="armory-list"></ul>
      </div>
      <p class="armory-note">Solo cambia el aspecto (no la potencia). Los demás jugadores verán el arma que elijas.</p>
    </div>`;
  document.body.appendChild(overlay);
  const tabsEl = overlay.querySelector('.armory-tabs');
  const listEl = overlay.querySelector('.armory-list');
  const canvasSlot = overlay.querySelector('.armory-canvas-slot');
  let canvas = null;
  const caption = overlay.querySelector('.armory-caption');
  overlay.querySelector('.armory-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  for (const [id, label] of TABS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'armory-tab';
    b.dataset.tab = id;
    b.textContent = label;
    b.addEventListener('click', () => {
      tab = id;
      renderList();
    });
    tabsEl.appendChild(b);
  }

  function variantsOfTab() {
    return tab === 'arsenal' ? ARSENAL_PREVIEW_ONLY : WEAPON_VARIANTS[tab];
  }

  function renderList() {
    for (const b of tabsEl.children) b.classList.toggle('active', b.dataset.tab === tab);
    listEl.innerHTML = '';
    const list = variantsOfTab();
    const selected = tab === 'arsenal' ? previewId || list[0].id : skins[tab];
    for (const v of list) {
      const li = document.createElement('li');
      li.className = 'armory-item' + (v.id === selected ? ' selected' : '');
      const tag = v.source === 'glb' ? 'GLB' : 'Clásico'; // fuentes: 'glb' o 'cafetero' (shared/weaponVariants.js)
      li.innerHTML = `<span class="armory-name"></span><span class="armory-tag">${tag}</span>`;
      li.querySelector('.armory-name').textContent = v.label;
      li.addEventListener('click', () => select(v));
      listEl.appendChild(li);
    }
    showPreview(list.find((v) => v.id === selected) || list[0]);
  }

  function select(v) {
    if (tab === 'arsenal') {
      previewId = v.id;
    } else {
      skins = { ...skins, [tab]: v.id };
      saveWeaponSkins(skins);
      onChange(skins);
    }
    renderList();
  }

  function ensureRenderer() {
    if (renderer) return;
    // Canvas nuevo en cada apertura: el anterior perdió su contexto WebGL al cerrar
    canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = 260;
    canvasSlot.replaceChildren(canvas);
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
    scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight('#f8fafc', '#334155', 1.5));
    const key = new THREE.DirectionalLight('#fff7e6', 1.8);
    key.position.set(2, 3, 2.5);
    scene.add(key);
    camera = new THREE.PerspectiveCamera(32, canvas.width / canvas.height, 0.01, 20);
  }

  // La vista previa se arma en el fotograma siguiente (la lista y el panel se ven ya al hacer clic) y sus programas se
  // compilan en paralelo antes de dibujarla: antes abrir la armería creaba el contexto WebGL y compilaba en el mismo
  // clic (la sala se quedaba quieta un momento). Se dibuja a 30 FPS como el escaparate.
  let previewWanted = null;
  let previewRaf = 0;
  let ready = false;
  let compileToken = 0;
  let lastDraw = 0;
  function showPreview(v) {
    previewWanted = v;
    if (previewRaf) return;
    previewRaf = requestAnimationFrame(() => {
      previewRaf = 0;
      if (overlay.classList.contains('hidden') || !previewWanted) return;
      buildPreview(previewWanted);
    });
  }

  function buildPreview(v) {
    ensureRenderer();
    if (model) scene.remove(model);
    model = null;
    const m = tab === 'arsenal' ? createArsenalPreviewMesh(v) : createWeaponVariantMesh(tab, v.id);
    caption.textContent = v.label + (tab === 'arsenal' ? ' · vista previa (aún sin mecánica en partida)' : '');
    if (!m) return;
    // Centrar y encuadrar el modelo según su tamaño
    const holder = new THREE.Group();
    holder.add(m);
    const box = new THREE.Box3().setFromObject(m);
    const c = box.getCenter(new THREE.Vector3());
    m.position.sub(c);
    const size = box.getSize(new THREE.Vector3()).length() || 0.5;
    camera.position.set(0, size * 0.22, size * 1.55);
    camera.lookAt(0, 0, 0);
    model = holder;
    model.rotation.y = Math.PI / 2; // empieza de perfil (cañón hacia la derecha)
    scene.add(model);
    // Mientras compila, el lienzo conserva el último fotograma
    ready = false;
    const token = ++compileToken;
    const done = () => {
      if (token === compileToken) ready = true;
    };
    if (renderer.compileAsync) renderer.compileAsync(scene, camera).then(done, done);
    else done();
  }

  function loop(t = performance.now()) {
    raf = requestAnimationFrame(loop);
    if (!renderer || !ready || t - lastDraw < 1000 / 30 - 2) return;
    const step = Math.min(0.1, (t - (lastDraw || t)) / 1000);
    lastDraw = t;
    if (model) model.rotation.y += 0.72 * step; // lo de siempre: 0.012 por fotograma a 60 Hz
    renderer.render(scene, camera);
  }

  function open() {
    overlay.classList.remove('hidden');
    renderList();
    cancelAnimationFrame(raf);
    lastDraw = 0;
    raf = requestAnimationFrame(loop);
  }

  function close() {
    overlay.classList.add('hidden');
    cancelAnimationFrame(raf);
    cancelAnimationFrame(previewRaf);
    previewRaf = 0;
    previewWanted = null;
    ready = false;
    compileToken++;
    // Libera el contexto WebGL de la vista previa: no compite con el juego
    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
      renderer = null;
      scene = null;
      model = null;
    }
  }

  return {
    open,
    close,
    /** Abierta (tapa la sala entera: el escaparate no se dibuja mientras tanto). */
    isOpen: () => !overlay.classList.contains('hidden'),
    getSkins: () => skins
  };
}
