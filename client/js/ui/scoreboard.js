// client/js/ui/scoreboard.js
// Tabla de la partida (se mantiene abierta mientras se pulsa Tab): cuántos siguen vivos y las bajas de cada jugador.
// Orden: vivos primero y, dentro de cada grupo, más bajas arriba. Tu fila va resaltada.
import { iconSvg } from './icons.js';
import { PLAYER_STATE } from '../../../shared/config.js';
import { TEAMS } from '../../../shared/teamMode.js';

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Filas ordenadas para la tabla (función pura: la usan la vista y las pruebas).
 * @param {Record<string, {name?: string, alive?: boolean, kills?: number, isBot?: boolean, state?: string}>} players
 * @param {string|null} selfId
 */
export function scoreboardRows(players, selfId) {
  return Object.entries(players || {})
    .filter(([, p]) => p && p.state !== PLAYER_STATE.LOBBY && !p.isDummy)
    .map(([id, p]) => ({
      id,
      name: p.name || 'Jugador',
      alive: p.alive !== false,
      kills: Math.max(0, Number(p.kills) | 0),
      isBot: Boolean(p.isBot),
      isSelf: id === selfId,
      team: p.team || null
    }))
    .sort((a, b) => Number(b.alive) - Number(a.alive) || b.kills - a.kills || a.name.localeCompare(b.name));
}

/**
 * Modo equipos: separa las filas por bando. Tu equipo va primero; dentro de cada uno se
 * mantiene el orden de scoreboardRows. Los jugadores sin bando (espectadores) van al final.
 * @param {ReturnType<typeof scoreboardRows>} rows
 * @param {{A:number,B:number}|null} [score]
 */
export function scoreboardTeamGroups(rows, score = null) {
  const selfTeam = rows.find((r) => r.isSelf)?.team;
  const order = selfTeam === 'B' ? ['B', 'A'] : ['A', 'B'];
  const groups = order.map((id) => {
    const members = rows.filter((r) => r.team === id);
    return {
      id,
      label: TEAMS[id].label,
      color: TEAMS[id].color,
      isMine: id === selfTeam,
      score: score ? Number(score[id]) || 0 : null,
      alive: members.filter((r) => r.alive).length,
      kills: members.reduce((n, r) => n + r.kills, 0),
      rows: members
    };
  });
  const loose = rows.filter((r) => r.team !== 'A' && r.team !== 'B');
  if (loose.length) {
    groups.push({ id: null, label: 'Sin equipo', color: '#94a3b8', isMine: false, score: null, alive: loose.filter((r) => r.alive).length, kills: 0, rows: loose });
  }
  return groups;
}

function rowHtml(r, i) {
  return `<tr class="${r.alive ? '' : 'sb-dead'} ${r.isSelf ? 'sb-self' : ''}">
          <td>${i + 1}</td>
          <td>${escapeHtml(r.name)}${r.isSelf ? ' <span class="sb-tag">TÚ</span>' : ''}${r.isBot ? ' <span class="sb-tag sb-bot">BOT</span>' : ''}</td>
          <td><strong>${r.kills}</strong></td>
          <td>${r.alive ? '<span class="sb-state-alive">Vivo</span>' : '<span class="sb-state-dead">Eliminado</span>'}</td>
        </tr>`;
}

export function createScoreboard() {
  const el = document.createElement('div');
  el.id = 'scoreboard';
  el.className = 'scoreboard hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Tabla de la partida');
  el.innerHTML = `
    <div class="sb-box">
      <header class="sb-head">
        <h2>Tabla de la partida</h2>
        <div class="sb-stats"><span class="sb-alive"></span><span class="sb-total"></span><span class="sb-mykills"></span></div>
      </header>
      <table class="sb-table">
        <thead><tr><th>#</th><th>Jugador</th><th>Bajas</th><th>Estado</th></tr></thead>
        <tbody></tbody>
      </table>
      <p class="sb-note">Suelta <kbd>Tab</kbd> para volver al juego</p>
    </div>`;
  document.body.appendChild(el);
  const tbody = el.querySelector('tbody');
  const aliveEl = el.querySelector('.sb-alive');
  const totalEl = el.querySelector('.sb-total');
  const myKillsEl = el.querySelector('.sb-mykills');
  let lastKey = '';

  /**
   * Redibuja solo si algo cambió (se llama en cada tick mientras está abierta).
   * @param {object} [teams] partida por equipos (con `score`); null = todos contra todos.
   */
  function update(players, selfId, teams = null) {
    if (el.classList.contains('hidden')) return;
    const rows = scoreboardRows(players, selfId);
    const scoreKey = teams?.score ? `${teams.score.A}-${teams.score.B}` : '';
    const key = scoreKey + '#' + rows.map((r) => `${r.id}:${r.alive ? 1 : 0}:${r.kills}:${r.name}:${r.team}`).join('|');
    if (key === lastKey) return;
    lastKey = key;
    const alive = rows.filter((r) => r.alive).length;
    const me = rows.find((r) => r.isSelf);
    aliveEl.innerHTML = `${iconSvg('user')} Vivos <strong>${alive}</strong>`;
    totalEl.innerHTML = `${iconSvg('users')} Jugadores <strong>${rows.length}</strong>`;
    myKillsEl.innerHTML = me ? `${iconSvg('crosshair')} Tus bajas <strong>${me.kills}</strong>` : '';
    if (!teams) {
      tbody.innerHTML = rows.map(rowHtml).join('');
      return;
    }
    tbody.innerHTML = scoreboardTeamGroups(rows, teams.score)
      .map((g) => {
        const score = g.score != null ? `<span class="sb-team-score">${g.score}</span>` : '';
        const mine = g.isMine ? ' <span class="sb-tag sb-team-mine">TU EQUIPO</span>' : '';
        const head = `<tr class="sb-team-head" style="--team:${g.color}"><td colspan="4">
            ${score}<span class="sb-team-name">${escapeHtml(g.label)}</span>${mine}
            <span class="sb-team-meta">${g.alive}/${g.rows.length} vivos · ${g.kills} bajas</span>
          </td></tr>`;
        const body = g.rows.length
          ? g.rows.map(rowHtml).join('')
          : '<tr class="sb-team-empty"><td colspan="4">Sin jugadores</td></tr>';
        return head + body;
      })
      .join('');
  }

  return {
    show(players, selfId, teams = null) {
      el.classList.remove('hidden');
      lastKey = '';
      update(players, selfId, teams);
    },
    hide() {
      el.classList.add('hidden');
    },
    update,
    isOpen: () => !el.classList.contains('hidden')
  };
}
