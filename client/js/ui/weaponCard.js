// client/js/ui/weaponCard.js
// Tarjeta del arma del suelo a la que se mira: sus características y, frente a la que se llevaría a cambio, qué mejora (verde)
// y qué empeora (rojo). Se rehace solo al cambiar de arma mirada o de arma en mano (hud.js la actualiza a 10 Hz).

import { WEAPONS } from '/shared/config.js';
import { compareWeapons } from '/shared/weaponStats.js';
import { weaponGroupOf, weaponHeldInGroup } from '/shared/weaponGroups.js';
import { SIGHTS } from '/shared/sights.js';

const ARROW = { 1: '▲', 0: '', '-1': '▼' };
const CLS = { 1: 'up', 0: '', '-1': 'down' };

/** Arma con la que se compara: la del mismo grupo que se soltaría (con todo el arsenal, la que esté en la mano). */
export function heldForCompare(player, type) {
  const held = weaponHeldInGroup(player, type);
  if (held) return held;
  const eq = player.equipped;
  return player.fullArsenal && eq !== type && weaponGroupOf(eq) === weaponGroupOf(type) ? eq : null;
}

/** Lo que cambió de una a otra, en pocas letras ("+5"). */
function delta(row) {
  if (!row.sign) return '';
  const d = row.value - row.held.value;
  const abs = Math.abs(d);
  return `${d > 0 ? '+' : '−'}${abs < 10 && abs % 1 > 0.05 ? abs.toFixed(1).replace('.', ',') : Math.round(abs)}`;
}

/** @param {{ parent: HTMLElement, player: any, label: (item: any) => string }} deps */
export function createWeaponCard({ parent, player, label }) {
  const el = document.createElement('div');
  el.className = 'weapon-card hidden';
  el.setAttribute('aria-live', 'polite');
  parent.appendChild(el);
  let shown = '';

  return {
    /** @param {any | null} item objeto del suelo al que se mira (null = ninguno) */
    update(item) {
      const spec = item ? WEAPONS[item.type] : null;
      const isWeapon = Boolean(spec && !spec.throwable && item.type !== 'fists');
      const held = isWeapon ? heldForCompare(player, item.type) : null;
      const same = isWeapon && !held && player.weapons?.[item.type]?.unlocked && !player.fullArsenal;
      const key = isWeapon ? `${item.id}|${held}|${same}` : '';
      if (key === shown) return;
      shown = key;
      el.classList.toggle('hidden', !isWeapon);
      if (!isWeapon) return;
      const rows = compareWeapons(item.type, held);
      const up = rows.filter((r) => r.sign > 0).length;
      const down = rows.filter((r) => r.sign < 0).length;
      el.textContent = '';
      const head = document.createElement('div');
      head.className = 'wc-head';
      const name = document.createElement('strong');
      name.textContent = label({ ...item, sight: null, suppressor: false });
      head.append(name);
      if (held) {
        const score = document.createElement('span');
        score.innerHTML = `<i class="up">▲ ${up}</i> <i class="down">▼ ${down}</i>`;
        head.append(score);
      }
      const sub = document.createElement('div');
      sub.className = 'wc-sub';
      sub.textContent = held ? `Frente a tu ${WEAPONS[held]?.name || held}` : same ? 'Ya llevas una: suma munición' : 'No llevas un arma en esta ranura';
      const list = document.createElement('div');
      list.className = 'wc-rows';
      for (const r of rows) {
        const line = document.createElement('div');
        line.className = `wc-row ${CLS[r.sign]}`;
        for (const t of [r.label, r.text, `${ARROW[r.sign]}${delta(r)}`]) {
          const s = document.createElement('span');
          s.textContent = t;
          line.append(s);
        }
        list.append(line);
      }
      el.append(head, sub, list);
      const extras = [item.sight && SIGHTS[item.sight]?.short, item.suppressor && 'Silenciador'].filter(Boolean);
      if (extras.length) {
        const ex = document.createElement('div');
        ex.className = 'wc-extra';
        ex.textContent = `Trae: ${extras.join(' + ')}`;
        el.append(ex);
      }
    }
  };
}
