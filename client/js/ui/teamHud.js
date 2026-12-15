// client/js/ui/teamHud.js
// Interfaz del modo Equipos en partida: marcador de rondas arriba (con quién sigue en pie en cada bando), avisos de
// inicio y fin de ronda, el nombre de cada aliado sobre su cabeza y, sobre el cuerpo de un aliado caído, la marca
// para revivirlo (mantener E cerca) con su barra de progreso.

import * as THREE from 'three';
import { TEAMS, isTeamId } from '/shared/teamMode.js';
import { escapeHtml } from './elements.js';
import { keyHint } from '../core/settings.js';

/**
 * Distancia (m) a la que se ofrece revivir: menos que la del servidor (2,6 m, que deja margen a la latencia) para que
 * la mano de quien reanima llegue al pecho del caído (a ~0.25 m de su raíz) con el cuerpo acercado como mucho
 * REVIVE_SHIFT_MAX (shared/revive.js; el servidor mueve igual la caja de impacto): llega hasta ~1.87 m de la raíz al
 * pecho (medido en el arnés, reviveTpSeq). Antes era 2,3 m y desde ahí se quedaba de rodillas sin tocarlo.
 */
export const CLIENT_REVIVE_RANGE = 1.6;
const ALLY_TAG_MAX_DIST = 140;

const _v = new THREE.Vector3();

/**
 * @param {{ camera: THREE.Camera, getSelfId: () => string|null, localPlayer: object, net: object,
 *   getPlayers: () => Record<string, any> }} deps
 */
export function createTeamHud({ camera, getSelfId, localPlayer, net, getPlayers }) {
  const root = document.createElement('div');
  root.className = 'tm-hud hidden';
  root.innerHTML = `
    <div class="tm-score">
      <div class="tm-side" data-team="A"><span class="tm-side-name"></span><span class="tm-side-pips"></span></div>
      <div class="tm-score-mid"><span class="tm-score-num" data-team="A">0</span><span class="tm-score-sep">–</span><span class="tm-score-num" data-team="B">0</span></div>
      <div class="tm-side" data-team="B"><span class="tm-side-name"></span><span class="tm-side-pips"></span></div>
      <div class="tm-clock hidden"></div>
    </div>
    <div class="tm-banner hidden"></div>
    <div class="tm-downed hidden"><strong>ABATIDO</strong><b></b><span>Arrástrate hacia un compañero para que te reviva</span></div>
    <div class="tm-revive-bar hidden"><span class="tm-revive-text"></span><span class="tm-revive-track"><i></i></span></div>
    <div class="tm-markers"></div>`;
  document.body.appendChild(root);
  const banner = root.querySelector('.tm-banner');
  const markersEl = root.querySelector('.tm-markers');
  const reviveBar = root.querySelector('.tm-revive-bar');
  const reviveText = root.querySelector('.tm-revive-text');
  const reviveFill = root.querySelector('.tm-revive-track i');
  const clockEl = root.querySelector('.tm-clock');
  const downedEl = root.querySelector('.tm-downed');
  const downedTime = downedEl.querySelector('b');
  const pipsEl = { A: root.querySelector('[data-team="A"] .tm-side-pips'), B: root.querySelector('[data-team="B"] .tm-side-pips') };
  const scoreEl = { A: root.querySelector('.tm-score-num[data-team="A"]'), B: root.querySelector('.tm-score-num[data-team="B"]') };
  for (const t of ['A', 'B']) {
    const side = root.querySelector(`.tm-side[data-team="${t}"]`);
    side.style.setProperty('--tm-c', TEAMS[t].color);
    side.querySelector('.tm-side-name').textContent = TEAMS[t].label;
    scoreEl[t].style.color = TEAMS[t].color;
  }

  let active = false;
  let info = null; // resumen de la partida (GAME_STARTED.teams)
  let bannerTimer = 0;
  /** Revividas en curso: targetId -> { reviverId, start, ms } */
  const revives = new Map();
  /** Marcadores en pantalla reutilizados por id de jugador */
  const markers = new Map();
  let lastPipsKey = '';
  /** Hora local (performance.now) en que acaba la ronda, o 0 si no tiene límite */
  let roundEndsLocal = 0;

  function showBanner(html, ms = 2600, cls = '') {
    banner.innerHTML = html;
    banner.className = `tm-banner ${cls}`;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => banner.classList.add('hidden'), ms);
  }

  function myTeam() {
    const me = getPlayers()?.[getSelfId()];
    return isTeamId(me?.team) ? me.team : null;
  }

  /** Nueva ronda (GAME_STARTED con teams). */
  function start(teams) {
    info = teams;
    active = true;
    revives.clear();
    roundEndsLocal = teams.roundTimeLeftMs > 0 ? performance.now() + teams.roundTimeLeftMs : 0;
    clockEl.classList.toggle('hidden', !roundEndsLocal);
    root.classList.remove('hidden');
    scoreEl.A.textContent = String(teams.score.A);
    scoreEl.B.textContent = String(teams.score.B);
    const toWin = teams.config.roundsToWin;
    const matchPoint = teams.score.A === toWin - 1 || teams.score.B === toWin - 1;
    setTimeout(() => {
      const t = myTeam();
      const mine = t ? `<span style="color:${TEAMS[t].color}">Equipo ${TEAMS[t].label}</span>` : '';
      showBanner(
        `<small>${matchPoint && toWin > 1 ? 'Punto de partida' : `Primero a ${toWin}`}</small><strong>RONDA ${teams.round}</strong>${mine ? `<em>Juegas en el ${mine}</em>` : ''}`,
        3200,
        'tm-banner-start'
      );
    }, 120);
  }

  function hide() {
    active = false;
    info = null;
    revives.clear();
    root.classList.add('hidden');
    banner.classList.add('hidden');
    reviveBar.classList.add('hidden');
    downedEl.classList.add('hidden');
    document.body.classList.remove('is-downed');
    for (const m of markers.values()) m.remove();
    markers.clear();
  }

  /** Fin de una ronda (TEAM_ROUND_OVER). */
  function roundOver(data) {
    if (!info) return;
    info.score = data.score;
    scoreEl.A.textContent = String(data.score.A);
    scoreEl.B.textContent = String(data.score.B);
    revives.clear();
    const t = myTeam();
    const won = data.winner && data.winner === t;
    const reason = data.reason === 'time' ? 'Se acabó el tiempo' : 'Equipo eliminado';
    const head = data.winner
      ? `<strong style="color:${TEAMS[data.winner].color}">${won ? '¡RONDA GANADA!' : t ? 'RONDA PERDIDA' : `RONDA PARA ${escapeHtml(data.winnerLabel).toUpperCase()}`}</strong>`
      : '<strong>EMPATE</strong>';
    const next = data.matchOver ? 'Fin de la partida' : `Siguiente ronda en ${Math.round(data.nextInMs / 1000)} s`;
    showBanner(
      `<small>${reason} · Ronda ${data.round}</small>${head}<em><b style="color:${TEAMS.A.color}">${data.score.A}</b> – <b style="color:${TEAMS.B.color}">${data.score.B}</b> · ${next}</em>`,
      data.nextInMs - 300,
      won ? 'tm-banner-win' : data.winner ? 'tm-banner-lose' : ''
    );
  }

  function reviveState(data) {
    if (data.active) revives.set(data.targetId, { reviverId: data.reviverId, start: performance.now(), ms: data.ms });
    else if (revives.get(data.targetId)?.reviverId === data.reviverId) revives.delete(data.targetId);
  }

  function revived(data) {
    revives.delete(data.playerId);
  }

  /** Aliado caído más cercano a menos de CLIENT_REVIVE_RANGE (para mantener E), o null. */
  function nearestRevivable() {
    if (!active || !info?.config.revive || !localPlayer.alive || localPlayer.downed) return null;
    const players = getPlayers() || {};
    const t = myTeam();
    let best = null;
    let bestD = CLIENT_REVIVE_RANGE;
    for (const p of Object.values(players)) {
      if (!p || !p.alive || !p.downed || p.team !== t || p.id === getSelfId()) continue;
      const d = Math.hypot(p.x - localPlayer.x, p.z - localPlayer.z);
      if (d < bestD && Math.abs(p.y - localPlayer.y) < 2.5) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  function marker(id) {
    let el = markers.get(id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'tm-marker';
      markersEl.appendChild(el);
      markers.set(id, el);
    }
    return el;
  }

  /** Pone un marcador en la posición 3D (devuelve false si queda detrás de la cámara). */
  function place(el, x, y, z) {
    _v.set(x, y, z).project(camera);
    if (_v.z > 1 || _v.z < -1) return false;
    const sx = (_v.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-_v.y * 0.5 + 0.5) * window.innerHeight;
    el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
    return true;
  }

  /** display y clase del marcador solo si cambian. */
  function setDisplay(el, v) {
    if (el._display !== v) el.style.display = el._display = v;
  }
  function setClass(el, v) {
    if (el._class !== v) el.className = el._class = v;
  }

  function update() {
    if (!active) return;
    const players = getPlayers() || {};
    const selfId = getSelfId();
    const t = myTeam();

    // Reloj de la ronda (debajo del marcador)
    if (roundEndsLocal) {
      const secs = Math.max(0, Math.ceil((roundEndsLocal - performance.now()) / 1000));
      const txt = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      if (clockEl.textContent !== txt) clockEl.textContent = txt;
    }

    // Quién sigue en pie en cada bando (puntos encendidos / apagados)
    const lists = { A: [], B: [] };
    for (const p of Object.values(players)) if (p && isTeamId(p.team) && !p.isDummy) lists[p.team].push(!p.alive ? 0 : p.downed ? 1 : 2);
    const key = `${lists.A.join('')}|${lists.B.join('')}`;
    if (key !== lastPipsKey) {
      lastPipsKey = key;
      for (const side of ['A', 'B']) {
        const alive = lists[side].filter((a) => a === 2).length; // en pie
        pipsEl[side].innerHTML =
          lists[side].sort((a, b) => b - a).map((a) => `<i class="${a === 2 ? 'on' : a === 1 ? 'down' : ''}"></i>`).join('') + `<b>${alive}</b>`;
      }
    }

    // Nombres sobre los aliados y marcas de revivir sobre los caídos
    const seen = new Set();
    const now = performance.now();
    // Abatido: cuánto queda para desangrarse (mientras lo reviven, el servidor detiene el reloj)
    const myDowned = localPlayer.alive ? localPlayer.downed : 0;
    downedEl.classList.toggle('hidden', !myDowned);
    document.body.classList.toggle('is-downed', Boolean(myDowned)); // sin panel de armas ni curas (style.css)
    if (myDowned && downedTime.textContent !== `${myDowned} s`) downedTime.textContent = `${myDowned} s`;

    const near = nearestRevivable();
    for (const p of Object.values(players)) {
      if (!p || p.id === selfId || !t || p.team !== t) continue;
      const entry = net.remotePlayers?.get(p.id);
      if (!p.alive) continue; // muerto: ya no se puede revivir
      const pos = entry ? entry.avatar.root.position : p;
      const d = Math.hypot(pos.x - localPlayer.x, pos.z - localPlayer.z);
      if (!p.downed && d > ALLY_TAG_MAX_DIST) continue;
      const el = marker(p.id);
      seen.add(p.id);
      if (!place(el, pos.x, pos.y + (p.downed ? 0.9 : 2.25), pos.z)) {
        setDisplay(el, 'none');
        continue;
      }
      // En cada fotograma solo cambia la posición (place): lo demás se escribe al cambiar (cada escritura del estilo o de
      // la clase invalidaba el estilo del marcador aunque fuera el mismo valor)
      setDisplay(el, '');
      if (el._color !== TEAMS[t].color) el.style.setProperty('--tm-c', (el._color = TEAMS[t].color));
      if (!p.downed) {
        setClass(el, 'tm-marker tm-marker-ally');
        // Nombre, vida y una flecha del color del bando: se distingue de un rival (placa roja) a cualquier distancia
        const html = `<span>${escapeHtml(p.name)}</span><i style="width:${Math.max(0, Math.min(100, (p.hp / (p.maxHp || 100)) * 100))}%"></i><u>▼</u>`;
        if (el._html !== html) el.innerHTML = el._html = html;
      } else {
        const rv = revives.get(p.id);
        const prog = rv ? Math.min(1, (now - rv.start) / rv.ms) : 0;
        setClass(el, `tm-marker tm-marker-down${near?.id === p.id ? ' tm-near' : ''}`);
        const label = rv ? 'Reviviendo…' : near?.id === p.id ? `Mantén ${keyHint('interact')} para revivir` : `${Math.round(d)} m · ${p.downed} s`;
        const html = `<b>✚</b><span>${escapeHtml(p.name)}</span><em>${label}</em><i style="width:${(prog * 100).toFixed(0)}%"></i>`;
        if (el._html !== html) el.innerHTML = el._html = html;
      }
    }
    for (const [id, el] of markers) {
      if (!seen.has(id)) {
        el.remove();
        markers.delete(id);
      }
    }

    // Barra central: reviviendo a alguien o siendo revivido
    let bar = null;
    for (const [targetId, rv] of revives) {
      if (rv.reviverId === selfId) bar = { text: `Reviviendo a ${players[targetId]?.name || 'tu compañero'}`, rv };
      else if (targetId === selfId) bar = { text: `${players[rv.reviverId]?.name || 'Un compañero'} te está reviviendo`, rv };
    }
    reviveBar.classList.toggle('hidden', !bar);
    if (bar) {
      reviveText.textContent = bar.text;
      reviveFill.style.width = `${Math.min(100, ((now - bar.rv.start) / bar.rv.ms) * 100).toFixed(0)}%`;
    }
  }

  return {
    start,
    hide,
    roundOver,
    reviveState,
    revived,
    update,
    nearestRevivable,
    isActive: () => active,
    showBanner
  };
}
