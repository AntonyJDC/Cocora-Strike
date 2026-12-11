// client/js/ui/loadoutPicker.js
// Selector de la sala: tarjetas de personaje, paracaídas y arma inicial (con su imagen 3D). Se guarda en el navegador
// y se envía al servidor, que lo valida y sincroniza con el resto de la sala. Las imágenes las pone main.js cuando los
// modelos están listos (ui/loadoutPortraits.js); hasta entonces cada tarjeta muestra un icono.
import { iconSvg } from './icons.js';
import { CHARACTER_OPTIONS, STARTING_WEAPON_OPTIONS, PARACHUTE_OPTIONS, sanitizeLoadout } from '/shared/loadout.js';

const STORAGE_KEY = 'cocora.loadout.v1';
// Icono que se ve mientras el retrato 3D carga ('auto' = al azar según tu color)
const iconFor = (id, fallback) => (id === 'auto' ? 'dices' : fallback);

export function loadSavedLoadout() {
  try {
    return sanitizeLoadout(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return sanitizeLoadout(null);
  }
}

function saveLoadout(loadout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loadout));
  } catch {
    /* almacenamiento no disponible: se usa solo en esta sesión */
  }
}

function buildCards(container, options, fallbackIcon, onPick) {
  const cards = new Map();
  if (!container) return cards;
  container.replaceChildren(
    ...options.map((o) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'loadout-card';
      btn.dataset.id = o.id;
      btn.setAttribute('role', 'radio');
      btn.title = `${o.label} · ${o.hint}`;
      const art = document.createElement('span');
      art.className = 'loadout-card-art';
      art.innerHTML = iconSvg(iconFor(o.id, fallbackIcon));
      const name = document.createElement('span');
      name.className = 'loadout-card-name';
      name.textContent = o.label;
      const hint = document.createElement('span');
      hint.className = 'loadout-card-hint';
      hint.textContent = o.hint;
      btn.append(art, name, hint);
      btn.addEventListener('click', () => onPick(o.id));
      cards.set(o.id, { btn, art });
      return btn;
    })
  );
  container.setAttribute('role', 'radiogroup');
  return cards;
}

function markSelected(cards, id) {
  for (const [cid, { btn }] of cards) {
    const on = cid === id;
    btn.classList.toggle('selected', on);
    btn.setAttribute('aria-checked', String(on));
  }
}

function setImages(cards, images) {
  for (const [id, url] of images) {
    const card = cards.get(id);
    if (!card || !url) continue;
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.draggable = false;
    card.art.replaceChildren(img);
    card.art.classList.add('has-image');
  }
}

/**
 * @param {{ characterContainer: HTMLElement|null, weaponContainer?: HTMLElement|null, parachuteContainer?: HTMLElement|null, onChange: (l: {character: string, weapon: string, parachute: string}) => void }} opts
 */
export function createLoadoutPicker({ characterContainer, weaponContainer = null, parachuteContainer = null, onChange }) {
  let current = loadSavedLoadout();
  const pick = (patch) => {
    current = sanitizeLoadout({ ...current, ...patch });
    markSelected(characterCards, current.character);
    markSelected(weaponCards, current.weapon);
    markSelected(parachuteCards, current.parachute);
    saveLoadout(current);
    onChange?.(current);
  };
  const characterCards = buildCards(characterContainer, CHARACTER_OPTIONS, 'user', (id) => pick({ character: id }));
  const weaponCards = buildCards(weaponContainer, STARTING_WEAPON_OPTIONS, 'crosshair', (id) => pick({ weapon: id }));
  const parachuteCards = buildCards(parachuteContainer, PARACHUTE_OPTIONS, 'umbrella', (id) => pick({ parachute: id }));
  markSelected(characterCards, current.character);
  markSelected(weaponCards, current.weapon);
  markSelected(parachuteCards, current.parachute);
  return {
    get: () => ({ ...current }),
    setCharacterImages: (images) => setImages(characterCards, images),
    setWeaponImages: (images) => setImages(weaponCards, images),
    setParachuteImages: (images) => setImages(parachuteCards, images)
  };
}
