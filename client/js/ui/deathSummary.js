// client/js/ui/deathSummary.js
// Resumen de muerte: quién te eliminó, con qué, a qué distancia, el daño que recibiste, el que le hiciste y la vida con
// la que quedó, y cómo te fue en la partida. Se arma solo en el cliente con los avisos de daño (player_damaged). El
// panel está cerrado: abajo queda un aviso para abrirlo (tecla I) mientras ves la repetición o espectas.

import { WEAPONS } from '../../../shared/config.js';
import { GAME_FONT } from './gameFont.js';

/** Solo cuenta el daño de este tiempo antes de morir (ms). */
export const DAMAGE_WINDOW_MS = 30000;
const TOGGLE_KEY = 'KeyI';

const SOURCE_LABELS = {
  explosion: 'Explosión',
  fire: 'Fuego',
  drone: 'Dron',
  runover: 'Atropello',
  vehicle: 'Explosión del vehículo',
  storm: 'La tormenta',
  fall: 'Caída',
  drown: 'Ahogamiento',
  bear: 'Oso de Anteojos',
  jaguar: 'Jaguar'
};

/** Nombre visible del arma o de la causa del daño. */
export function damageSourceLabel(source) {
  return WEAPONS[source]?.name || SOURCE_LABELS[source] || 'Desconocido';
}

/** Daño de un aviso: lo que bajó de vida (sin pasarse de la que quedaba) más lo que absorbió el blindaje. */
function damageOf(data, hpBefore) {
  const hp = Number.isFinite(hpBefore) ? Math.min(data.damage || 0, Math.max(0, hpBefore)) : data.damage || 0;
  return hp + (data.armorDamage || 0);
}

const total = (list) => ({ damage: Math.round(list.reduce((sum, e) => sum + e.damage, 0)), hits: list.length });

/** Registro del daño recibido y hecho por el jugador local. */
export function createDamageLog({ windowMs = DAMAGE_WINDOW_MS } = {}) {
  let received = [];
  let dealt = [];
  let match = { damage: 0, hits: 0, headshots: 0 }; // lo que has hecho en toda la partida
  const recent = (list, now) => list.filter((e) => now - e.t <= windowMs);

  return {
    /** Un golpe que recibiste. hpBefore: tu vida justo antes. */
    addReceived(data, hpBefore, now) {
      received = recent(received, now);
      received.push({
        attackerId: data.attackerId || null,
        source: data.source,
        damage: damageOf(data, hpBefore),
        headshot: Boolean(data.isHeadshot),
        t: now
      });
    },
    /** Un golpe tuyo a otro. hpBefore: la vida que tenía. */
    addDealt(data, hpBefore, now) {
      dealt = recent(dealt, now);
      const damage = damageOf(data, hpBefore);
      dealt.push({ targetId: data.targetId, damage, t: now });
      match.damage += damage;
      match.hits += 1;
      if (data.isHeadshot) match.headshots += 1;
    },
    clear() {
      received = [];
      dealt = [];
      match = { damage: 0, hits: 0, headshots: 0 };
    },
    /** Tu daño, impactos y tiros a la cabeza de toda la partida. */
    matchTotals() {
      return { ...match, damage: Math.round(match.damage) };
    },
    /**
     * Resumen de tu muerte.
     * @param {{ selfId: string, killerId: string | null, killerName: string, reason: string, now: number,
     *   selfPos?: {x:number,y:number,z:number}, killer?: {x?:number,y?:number,z?:number,hp?:number,alive?:boolean} | null,
     *   nameOf?: (id: string) => string | undefined }} o
     */
    summarize({ selfId, killerId, killerName, reason, now, selfPos, killer = null, nameOf = () => undefined }) {
      const hits = recent(received, now);
      const byPlayer = Boolean(killerId) && killerId !== selfId;
      const isFromKiller = (e) => (byPlayer ? e.attackerId === killerId : !e.attackerId && e.source === reason);

      // Los demás que te pegaron, juntando los golpes de cada uno
      const others = new Map();
      for (const e of hits) {
        if (isFromKiller(e)) continue;
        const self = e.attackerId === selfId;
        const key = e.attackerId && !self ? e.attackerId : e.source;
        const label = e.attackerId && !self ? nameOf(e.attackerId) || 'Otro jugador' : damageSourceLabel(e.source);
        const row = others.get(key) || { label, damage: 0 };
        row.damage += e.damage;
        others.set(key, row);
      }

      let distance = null;
      if (byPlayer && selfPos && Number.isFinite(killer?.x) && Number.isFinite(killer?.z)) {
        distance = Math.round(Math.hypot(killer.x - selfPos.x, (killer.y ?? selfPos.y) - selfPos.y, killer.z - selfPos.z));
      }
      const fromKiller = hits.filter(isFromKiller);

      return {
        killerName: killerName || 'Desconocido',
        byPlayer,
        cause: damageSourceLabel(reason),
        headshot: Boolean(fromKiller.at(-1)?.headshot),
        distance,
        received: total(fromKiller),
        others: [...others.values()]
          .map((r) => ({ label: r.label, damage: Math.round(r.damage) }))
          .filter((r) => r.damage > 0)
          .sort((a, b) => b.damage - a.damage)
          .slice(0, 3),
        dealt: byPlayer ? total(recent(dealt, now).filter((e) => e.targetId === killerId)) : null,
        killerHp: byPlayer && killer?.alive !== false && Number.isFinite(killer?.hp) ? Math.max(0, Math.round(killer.hp)) : null
      };
    }
  };
}

const hitsText = ({ damage, hits }) => (hits ? `${damage} en ${hits} ${hits === 1 ? 'impacto' : 'impactos'}` : '0');

/** Filas [etiqueta, valor, secundaria] de cómo caíste. */
export function deathSummaryRows(s) {
  const rows = [['Causa', s.headshot ? `${s.cause} · a la cabeza` : s.cause]];
  if (s.distance !== null) rows.push(['Distancia', `${s.distance} m`]);
  rows.push(['Daño recibido', hitsText(s.received)]);
  if (s.dealt) rows.push(['Daño que le hiciste', hitsText(s.dealt)]);
  if (s.killerHp !== null) rows.push(['Vida que le quedó', `${s.killerHp} HP`]);
  for (const o of s.others) rows.push([`También: ${o.label}`, String(o.damage), true]);
  return rows;
}

/**
 * @typedef {{ placement: number | null, total: number | null, survivedMs: number, kills: number,
 *   damage: number, hits: number, headshots: number }} MatchResult  placement: null donde no hay puesto (Equipos, práctica)
 */

/** Tiempo como m:ss. */
export function formatSurvival(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Tu rendimiento en la partida: [etiqueta, valor]. */
export function matchStats(m) {
  return [
    ['Tiempo vivo', formatSurvival(m.survivedMs)],
    ['Bajas', String(m.kills)],
    ['Daño hecho', String(m.damage)],
    ['Impactos', String(m.hits)],
    ['A la cabeza', String(m.headshots)]
  ];
}

const CSS = `
#death-info { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 46; display: none;
  flex-direction: column; align-items: center; gap: 10px; pointer-events: none; color: #fff; font-family: ${GAME_FONT};
  text-transform: uppercase; }
#death-info.on { display: flex; }
body:has(#gameover-screen:not(.hidden)) #death-info { display: none; }
#death-info .di-toggle { pointer-events: auto; cursor: pointer; display: flex; align-items: center; gap: 9px;
  padding: 7px 16px; border: 0; background: rgba(8, 8, 12, .72); color: #e2e8f0; font: inherit; font-size: 13px;
  letter-spacing: .2em; text-transform: uppercase; white-space: nowrap;
  clip-path: polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%); }
#death-info .di-toggle b { min-width: 20px; padding: 1px 5px; background: #fff; color: #0b0b10; letter-spacing: 0; }
#death-info .di-panel { display: none; width: min(640px, calc(100vw - 24px)); gap: 28px; padding: 18px 28px 20px;
  background: linear-gradient(180deg, rgba(14, 12, 18, .94), rgba(8, 8, 12, .94));
  clip-path: polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px); }
#death-info.open .di-panel { display: flex; }
body:has(#death-info.open) #killcam .kc-plate { visibility: hidden; } /* quedaría detrás del panel */
#death-info .di-col { flex: 1; min-width: 0; }
#death-info .di-head { font-size: 17px; font-weight: 700; font-style: italic; letter-spacing: .16em; color: #ff5a5a;
  padding-bottom: 7px; margin-bottom: 4px;
  background: linear-gradient(90deg, #ff3b3b, transparent) left bottom / 100% 2px no-repeat; }
#death-info .di-col + .di-col .di-head { color: #facc15;
  background-image: linear-gradient(90deg, #facc15, transparent); }
#death-info .di-row { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; font-size: 14px;
  letter-spacing: .08em; color: #94a3b8; }
#death-info .di-row span:last-child { color: #fff; font-weight: 700; text-align: right; }
#death-info .di-row.sub { font-size: 12px; }
@media (max-width: 620px) { #death-info .di-panel { flex-direction: column; gap: 12px; } }
`;

/** Aviso de abajo y panel con la información (los nombres van como texto, nunca como HTML). */
export function createDeathInfo({ parent = document.body } = {}) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const el = (className, text, tag = 'div') => {
    const e = document.createElement(tag);
    e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const root = el('');
  root.id = 'death-info';
  const panel = el('di-panel');
  const button = el('di-toggle', undefined, 'button');
  button.type = 'button';
  const label = el('', '', 'span');
  button.append(el('', 'I', 'b'), label);
  root.append(panel, button);
  parent.appendChild(root);

  function setOpen(open) {
    root.classList.toggle('open', open);
    label.textContent = open ? 'Ocultar información' : 'Mostrar información';
  }
  const toggle = () => setOpen(!root.classList.contains('open'));
  button.addEventListener('click', () => {
    toggle();
    button.blur(); // si no, Espacio volvería a pulsarlo
  });
  window.addEventListener('keydown', (e) => {
    if (e.code !== TOGGLE_KEY || e.repeat || e.ctrlKey || e.metaKey || !root.classList.contains('on')) return;
    if (e.target?.tagName === 'INPUT') return;
    toggle();
  });

  function column(title, rows) {
    const col = el('di-col');
    col.appendChild(el('di-head', title));
    for (const [name, value, sub] of rows) {
      const row = el(sub ? 'di-row sub' : 'di-row');
      row.append(el('', name, 'span'), el('', value, 'span'));
      col.appendChild(row);
    }
    return col;
  }

  return {
    /** Deja el aviso abajo, con el panel cerrado. */
    show(summary, match) {
      const own = matchStats(match);
      if (match.placement) own.unshift(['Puesto', match.total ? `#${match.placement} de ${match.total}` : `#${match.placement}`]);
      panel.replaceChildren(column('Cómo caíste', [['Quién', summary.killerName], ...deathSummaryRows(summary)]), column('Tu partida', own));
      setOpen(false);
      root.classList.add('on');
    },
    hide() {
      root.classList.remove('on', 'open');
    }
  };
}
