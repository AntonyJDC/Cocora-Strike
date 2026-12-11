// client/js/ui/mainMenu.js
// Lobby principal (estilo menú de battle royale): tarjetas de equipamiento a la izquierda, perfil arriba y abajo a
// la derecha el modo elegido (se cambia en su propia pantalla) sobre el botón JUGAR. La lógica de la sala (anfitrión, bots, inicio) sigue en
// lobby.js: el botón JUGAR pulsa la acción real del modo elegido y copia su estado (activo o no).

import { CHARACTER_OPTIONS, STARTING_WEAPON_OPTIONS, PARACHUTE_OPTIONS } from '/shared/loadout.js';
import { loadStats, levelOf } from './playerStats.js';

const MODES = {
  br: { button: 'btnStartSolo', label: 'Battle Royale' },
  teams: { button: 'btnStartTeams', label: 'Equipos' },
  practice: { button: 'btnStartPractice', label: 'Práctica' }
};
const MODE_KEY = 'cocora.menuMode';

/**
 * @param {{ ui: object, audio: object }} deps
 */
export function createMainMenu({ ui, audio }) {
  const root = ui.lobbyScreen;
  const $ = (id) => document.getElementById(id);
  const playBtn = $('lb-play');
  const playMode = $('lb-play-mode');
  const modeArt = $('lb-mode-card-art');
  const modeConfig = $('lb-mode-config');
  const drawers = {
    mode: $('lb-drawer-mode'),
    loadout: $('lb-drawer-loadout'),
    room: $('lb-drawer-room'),
    teams: $('lb-drawer-teams'),
    controls: $('lb-drawer-controls')
  };
  let mode = (() => {
    try {
      const m = localStorage.getItem(MODE_KEY);
      return Object.hasOwn(MODES, m) ? m : 'br';
    } catch {
      return 'br';
    }
  })();
  let characterImages = new Map();
  let weaponImages = new Map();
  let parachuteImages = new Map();
  let loadout = { character: 'auto', weapon: 'fists', parachute: 'auto' };

  // ---- Modos y botón JUGAR ----
  function selectMode(next) {
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* sin almacenamiento */
    }
    for (const b of root.querySelectorAll('.lb-mode')) b.classList.toggle('selected', b.dataset.mode === mode);
    playMode.textContent = MODES[mode].label;
    // La tarjeta de encima de JUGAR lleva el mismo dibujo que el modo en la pantalla de elegir
    const art = root.querySelector(`.lb-mode[data-mode="${mode}"] .lb-mode-art`);
    modeArt.dataset.art = mode;
    modeArt.innerHTML = art?.innerHTML || '';
    modeConfig.classList.toggle('hidden', mode !== 'teams');
    syncPlayState();
  }

  /** El botón JUGAR refleja la acción del modo (lobby.js la desactiva si no eres el anfitrión). */
  function syncPlayState() {
    const action = ui[MODES[mode].button];
    playBtn.disabled = !action || action.disabled;
    playBtn.title = action?.title || '';
  }

  for (const b of root.querySelectorAll('.lb-mode')) {
    b.addEventListener('click', () => {
      audio.init();
      audio.playSelect?.();
      selectMode(b.dataset.mode);
      if (b.dataset.mode === 'teams') openDrawer('teams');
      else closeDrawers();
    });
  }
  $('lb-mode-card').addEventListener('click', () => {
    audio.init();
    audio.playSelect?.();
    openDrawer('mode');
  });
  modeConfig.addEventListener('click', () => openDrawer('teams'));
  playBtn.addEventListener('click', () => {
    audio.init();
    const action = ui[MODES[mode].button];
    if (action && !action.disabled) action.click();
  });
  // lobby.js cambia `disabled` de las acciones al saber quién es el anfitrión: se copia al botón JUGAR
  const observer = new MutationObserver(syncPlayState);
  for (const key of ['btnStartSolo', 'btnStartMatch', 'btnStartPractice', 'btnStartTeams']) {
    if (ui[key]) observer.observe(ui[key], { attributes: true, attributeFilter: ['disabled', 'title'] });
  }

  // ---- Paneles ----
  function openDrawer(name) {
    audio.init();
    for (const [k, el] of Object.entries(drawers)) el?.classList.toggle('hidden', k !== name);
  }
  function closeDrawers() {
    for (const el of Object.values(drawers)) el?.classList.add('hidden');
  }
  for (const el of Object.values(drawers)) {
    el?.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('.lb-drawer-close')) closeDrawers();
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !root.classList.contains('hidden')) closeDrawers();
  });
  $('lb-card-loadout')?.addEventListener('click', () => openDrawer('loadout'));
  $('lb-room-chip')?.addEventListener('click', () => openDrawer('room'));

  // ---- Perfil ----
  function renderStats() {
    const s = loadStats();
    const { level, progress } = levelOf(s);
    $('lb-level').textContent = `NV. ${level}`;
    $('lb-xp-fill').style.width = `${Math.round(progress * 100)}%`;
    $('lb-stat-wins').textContent = String(s.wins);
    $('lb-stat-kills').textContent = String(s.kills);
    $('lb-stat-games').textContent = String(s.games);
  }

  function renderLoadoutSummary() {
    const character = CHARACTER_OPTIONS.find((o) => o.id === loadout.character) || CHARACTER_OPTIONS[0];
    const weapon = STARTING_WEAPON_OPTIONS.find((o) => o.id === loadout.weapon) || STARTING_WEAPON_OPTIONS[0];
    const parachute = PARACHUTE_OPTIONS.find((o) => o.id === loadout.parachute) || PARACHUTE_OPTIONS[0];
    $('lb-loadout-character').textContent = character.label;
    $('lb-loadout-weapon').textContent = `Paracaídas: ${parachute.label}`;
    const artImg = parachuteImages.get(parachute.id === 'auto' ? 'parachute_military' : parachute.id) || weaponImages.get(weapon.id);
    const wEl = $('lb-loadout-weapon-img');
    if (artImg) wEl.src = artImg;
    else wEl.removeAttribute('src');
    // Retrato del perfil: el personaje elegido (con 'auto', el soldado de selva, que es el que se ve)
    const portrait = characterImages.get(character.id === 'auto' ? 'selva' : character.id);
    const avatar = root.querySelector('.lb-avatar');
    if (portrait) {
      $('lb-avatar-img').src = portrait;
      avatar.classList.add('has-image');
    } else avatar.classList.remove('has-image');
  }

  selectMode(mode);
  renderStats();

  return {
    /** Personaje y arma elegidos (actualiza la tarjeta de equipamiento y el retrato). */
    setLoadout(next) {
      loadout = { ...next };
      renderLoadoutSummary();
    },
    setCharacterImages(images) {
      characterImages = images;
      renderLoadoutSummary();
    },
    setWeaponImages(images) {
      weaponImages = images;
      renderLoadoutSummary();
    },
    setParachuteImages(images) {
      parachuteImages = images;
      renderLoadoutSummary();
    },
    refreshStats: renderStats,
    /** Pulsa JUGAR con el modo elegido (para "Jugar otra vez"). */
    play: () => playBtn.click(),
    syncPlayState,
    closeDrawers,
    /** Modo elegido en el menú ('br', 'teams' o 'practice'). */
    getMode: () => mode
  };
}
