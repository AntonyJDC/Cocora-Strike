// client/js/ui/teamLobby.js
// Panel del modo Equipos en la sala: tamaño (2 vs 2, 4 vs 4 o personalizada), los dos bandos con sus jugadores
// (cada uno elige el suyo; el anfitrión puede mover a los demás) y las opciones de la partida, que solo cambia el
// anfitrión. Los bandos pueden quedar disparejos; los huecos se rellenan con bots si la opción está activa.

import { iconSvg } from './icons.js';
import {
  TEAMS,
  TEAM_PRESETS,
  TEAM_SIZE_MAX,
  ROUNDS_TO_WIN_OPTIONS,
  ROUND_TIME_OPTIONS,
  REVIVE_SEC_OPTIONS,
  REVIVE_HP_OPTIONS,
  START_HP_OPTIONS,
  ZONE_SIZES,
  STORM_DELAY_OPTIONS,
  STORM_CLOSE_OPTIONS,
  STORM_FINAL_RADIUS_OPTIONS,
  TEAM_WEAPON_MODES,
  DEFAULT_TEAM_CONFIG,
  teamWeaponLabel
} from '/shared/teamMode.js';
import { escapeHtml } from './elements.js';

const DIFFICULTY_LABEL = { easy: 'Fácil', normal: 'Normal', hard: 'Difícil' };

const fmtTime = (s) => (s === 0 ? 'Sin límite' : s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

/** Apartados en que se muestran las opciones. */
const GROUPS = { match: 'Partida', players: 'Jugadores', zone: 'Zona', bots: 'Bots y fauna' };

/** Opciones (clave, apartado, etiqueta, valores y su texto). Los booleanos van como Sí/No. */
const FIELDS = [
  { key: 'planeDrop', group: 'match', label: 'Saltar del avión', bool: true },
  { key: 'roundsToWin', group: 'match', label: 'Rondas para ganar', values: ROUNDS_TO_WIN_OPTIONS, text: (v) => `Primero a ${v}` },
  { key: 'roundTimeSec', group: 'match', label: 'Tiempo por ronda', values: ROUND_TIME_OPTIONS, text: fmtTime },
  { key: 'weapons', group: 'match', label: 'Armas', values: TEAM_WEAPON_MODES, text: teamWeaponLabel },
  { key: 'loot', group: 'match', label: 'Botín en el mapa', bool: true },
  { key: 'friendlyFire', group: 'players', label: 'Fuego aliado', bool: true },
  { key: 'revive', group: 'players', label: 'Revivir aliados', bool: true },
  { key: 'reviveSec', group: 'players', label: 'Tiempo para revivir', values: REVIVE_SEC_OPTIONS, text: (v) => `${v} s`, dependsOn: 'revive' },
  { key: 'reviveHp', group: 'players', label: 'Vida al revivir', values: REVIVE_HP_OPTIONS, text: (v) => `${v} HP`, dependsOn: 'revive' },
  { key: 'startHp', group: 'players', label: 'Vida inicial', values: START_HP_OPTIONS, text: (v) => `${v} HP` },
  { key: 'zone', group: 'zone', label: 'Zona de combate', values: Object.keys(ZONE_SIZES), text: (v) => (ZONE_SIZES[v].fullMap ? `${ZONE_SIZES[v].label} (todo el valle)` : `${ZONE_SIZES[v].label} (${ZONE_SIZES[v].radius * 2} m)`) },
  { key: 'stormCloseSec', group: 'zone', label: 'Cierre de la zona', values: STORM_CLOSE_OPTIONS, text: (v) => (v === 0 ? 'No se cierra' : `En ${fmtTime(v)}`) },
  { key: 'stormDelaySec', group: 'zone', label: 'Empieza a cerrarse', values: STORM_DELAY_OPTIONS, text: (v) => (v === 0 ? 'Al aterrizar' : `${fmtTime(v)} después`), dependsOn: 'stormCloseSec' },
  { key: 'stormFinalRadius', group: 'zone', label: 'Zona final', values: STORM_FINAL_RADIUS_OPTIONS, text: (v) => `${v * 2} m de ancho`, dependsOn: 'stormCloseSec' },
  { key: 'fillBots', group: 'bots', label: 'Rellenar con bots', bool: true },
  { key: 'botDifficulty', group: 'bots', label: 'Dificultad de los bots', values: Object.keys(DIFFICULTY_LABEL), text: (v) => DIFFICULTY_LABEL[v], dependsOn: 'fillBots' },
  { key: 'wildlife', group: 'bots', label: 'Fauna (osos, jaguares)', bool: true }
];

/**
 * @param {{ root: HTMLElement, net: object, audio: object, getSelfId: () => string|null }} deps
 */
export function createTeamLobby({ root, net, audio, getSelfId }) {
  let state = null; // último LOBBY_STATE
  let config = { ...DEFAULT_TEAM_CONFIG };
  const isHost = () => Boolean(state?.hostId) && state.hostId === getSelfId();

  root.innerHTML = `
    <div class="tm-presets" role="group" aria-label="Tamaño de los equipos"></div>
    <div class="tm-columns">
      <section class="tm-col" data-team="A"></section>
      <section class="tm-col tm-col-none" data-team=""></section>
      <section class="tm-col" data-team="B"></section>
    </div>
    <div class="tm-config"></div>
    <p class="tm-note lb-drawer-note"></p>`;
  const presetsEl = root.querySelector('.tm-presets');
  const configEl = root.querySelector('.tm-config');
  const noteEl = root.querySelector('.tm-note');
  const cols = {
    A: root.querySelector('[data-team="A"]'),
    none: root.querySelector('[data-team=""]'),
    B: root.querySelector('[data-team="B"]')
  };

  function sendConfig(patch) {
    audio?.init?.();
    config = { ...config, ...patch };
    net.setTeamConfig(config);
  }

  // ---- Clics: elegir bando, mover jugadores (anfitrión), tamaño ----
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    audio?.init?.();
    audio?.playSelect?.();
    const team = btn.dataset.team || null;
    if (btn.dataset.act === 'join') net.setTeam(team);
    else if (btn.dataset.act === 'move' && isHost()) net.moveToTeam(btn.dataset.id, team);
    else if (btn.dataset.act === 'preset' && isHost()) {
      const preset = btn.dataset.preset;
      const size = TEAM_PRESETS[preset].teamSize ?? config.teamSize;
      sendConfig({ preset, teamSize: size });
    }
  });
  configEl.addEventListener('change', (e) => {
    const el = e.target.closest('[data-key]');
    if (!el || !isHost()) return;
    const key = el.dataset.key;
    let value = el.value;
    if (el.dataset.bool) value = value === 'true';
    else if (/^-?\d+$/.test(value)) value = Number(value);
    sendConfig({ [key]: value });
  });

  function playerRow(p, selfId, host) {
    const self = p.id === selfId;
    const moves = host && !self
      ? ['A', 'B']
          .filter((t) => t !== p.team)
          .map((t) => `<button type="button" class="chip-btn tm-move" data-act="move" data-team="${t}" data-id="${escapeHtml(p.id)}" title="Pasar a ${escapeHtml(p.name)} al equipo ${TEAMS[t].label}" style="--tm-c:${TEAMS[t].color}">→ ${TEAMS[t].label}</button>`)
          .join('')
      : '';
    return `<li class="player-chip tm-player${self ? ' tm-self' : ''}">
      <span>${escapeHtml(p.name)}</span>
      <span class="chip-tag">${self ? 'TÚ' : ''}${p.id === state.hostId ? ` ${iconSvg('crown')}` : ''}</span>
      ${moves ? `<span class="chip-actions">${moves}</span>` : ''}
    </li>`;
  }

  function renderColumn(key, players, selfId, host, myTeam) {
    const el = cols[key];
    const team = key === 'none' ? null : key;
    const size = config.teamSize;
    const bots = team && config.fillBots ? Math.max(0, size - players.length) : 0;
    const joinBtn =
      myTeam === team
        ? ''
        : `<button type="button" class="tm-join" data-act="join" data-team="${team || ''}">${team ? 'Unirme' : 'Sin bando'}</button>`;
    const title = team
      ? `<span class="tm-dot" style="background:${TEAMS[team].color}"></span>Equipo ${TEAMS[team].label}`
      : 'Sin bando';
    const count = team ? `<span class="tm-count">${players.length}/${size}</span>` : '';
    el.style.setProperty('--tm-c', team ? TEAMS[team].color : '#64748b');
    el.innerHTML = `
      <header class="tm-col-head"><strong>${title}</strong>${count}</header>
      <ul class="tm-list">${players.map((p) => playerRow(p, selfId, host)).join('') || `<li class="tm-empty">${team ? 'Nadie todavía' : 'Se reparten al empezar'}</li>`}</ul>
      ${bots ? `<p class="tm-bots">+ ${bots} bot${bots === 1 ? '' : 's'} al empezar</p>` : ''}
      ${team && players.length > size ? '<p class="tm-bots tm-warn">Más jugadores que el tamaño elegido: los bandos quedan disparejos</p>' : ''}
      ${joinBtn}`;
  }

  function renderConfig(host) {
    const fields = FIELDS.map((f) => {
      const disabled = !host || (f.dependsOn && !config[f.dependsOn]);
      const options = f.bool
        ? [true, false].map((v) => `<option value="${v}"${config[f.key] === v ? ' selected' : ''}>${v ? 'Sí' : 'No'}</option>`).join('')
        : f.values.map((v) => `<option value="${v}"${config[f.key] === v ? ' selected' : ''}>${escapeHtml(f.text(v))}</option>`).join('');
      const html = `<div class="config-field"><label>${f.label}</label>
        <select data-key="${f.key}" aria-label="${f.label}"${f.bool ? ' data-bool="1"' : ''}${disabled ? ' disabled' : ''}>${options}</select></div>`;
      return { group: f.group, html };
    });
    if (config.preset === 'custom') {
      const sizes = Array.from({ length: TEAM_SIZE_MAX }, (_, i) => i + 1)
        .map((n) => `<option value="${n}"${config.teamSize === n ? ' selected' : ''}>${n} por equipo</option>`)
        .join('');
      fields.unshift({ group: 'match', html: `<div class="config-field"><label>Tamaño de cada equipo</label>
        <select data-key="teamSize" aria-label="Tamaño de cada equipo"${host ? '' : ' disabled'}>${sizes}</select></div>` });
    }
    configEl.innerHTML = Object.entries(GROUPS)
      .map(([id, title]) => `<section class="tm-group"><h3>${title}</h3>${fields.filter((f) => f.group === id).map((f) => f.html).join('')}</section>`)
      .join('');
  }

  /** Redibuja con el estado de la sala (lista de jugadores, bandos, anfitrión y opciones). */
  function render(data) {
    state = data;
    if (data.teamConfig) config = { ...DEFAULT_TEAM_CONFIG, ...data.teamConfig };
    const selfId = getSelfId();
    const host = isHost();
    const humans = (data.players || []).filter((p) => !p.isBot);
    const myTeam = humans.find((p) => p.id === selfId)?.team || null;
    presetsEl.innerHTML = Object.entries(TEAM_PRESETS)
      .map(([id, p]) => `<button type="button" class="tm-preset${config.preset === id ? ' selected' : ''}" data-act="preset" data-preset="${id}"${host ? '' : ' disabled'}>${p.label}</button>`)
      .join('');
    renderColumn('A', humans.filter((p) => p.team === 'A'), selfId, host, myTeam);
    renderColumn('none', humans.filter((p) => p.team !== 'A' && p.team !== 'B'), selfId, host, myTeam);
    renderColumn('B', humans.filter((p) => p.team === 'B'), selfId, host, myTeam);
    renderConfig(host);
    noteEl.textContent = host
      ? 'Tú configuras la partida. Gana la ronda el equipo que elimine al otro; si se acaba el tiempo, el que tenga más gente en pie. Mantén E junto al cuerpo de un aliado para revivirlo.'
      : `Solo el anfitrión cambia las opciones e inicia la partida. Elige tu bando con «Unirme».`;
  }

  return { render };
}
