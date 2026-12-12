// client/js/ui/pingMarkers.js
// Marcas en pantalla (shared/pings.js): un rombo de color con su ícono, el nombre (de quién y qué) y la distancia,
// sobre el punto marcado. Fuera de la vista se pega al borde con una flecha hacia donde está. La de enemigo sigue al
// enemigo mientras se le vea. Cada jugador tiene como mucho PING_MAX_PER_PLAYER marcas; marcar encima de una tuya
// del mismo tipo la quita. El minimapa las lee con list().

import { iconSvg } from './icons.js';
import * as THREE from 'three';
import { PING_KINDS, PING_MAX_PER_PLAYER, PING_TOGGLE_M } from '/shared/pings.js';

const EDGE_PAD = 46;
const _v = new THREE.Vector3();
const _camDir = new THREE.Vector3();

function injectStyle() {
  if (document.getElementById('ping-style')) return;
  const style = document.createElement('style');
  style.id = 'ping-style';
  style.textContent = `
    #ping-layer { position: fixed; inset: 0; pointer-events: none; z-index: 19; overflow: hidden; }
    .ping { position: absolute; left: 0; top: 0; display: flex; flex-direction: column; align-items: center;
      transform: translate(-50%, -100%); will-change: transform; transition: opacity .25s; }
    .ping-dia { width: 26px; height: 26px; transform: rotate(45deg); border: 2px solid #fff; border-radius: 4px;
      display: grid; place-items: center; box-shadow: 0 0 12px var(--c), 0 2px 6px rgba(0,0,0,.6); background: var(--c); }
    .ping-dia span { transform: rotate(-45deg); font: 900 14px/1 system-ui, sans-serif; color: #111; }
    .ping-txt { margin-top: 6px; padding: 2px 7px; border-radius: 4px; background: rgba(10,10,14,.72);
      font: 700 11px/1.25 system-ui, sans-serif; color: #fff; text-align: center; white-space: nowrap;
      border-left: 3px solid var(--c); text-shadow: 0 1px 2px #000; }
    .ping-txt b { color: var(--c); }
    .ping-dist { font-weight: 600; color: #e5e7eb; }
    .ping-arrow { position: absolute; top: 50%; left: 50%; width: 0; height: 0; display: none;
      border-left: 7px solid transparent; border-right: 7px solid transparent; border-bottom: 11px solid var(--c); }
    .ping.off .ping-arrow { display: block; }
    .ping.off .ping-txt { display: none; }
    .ping.pop .ping-dia { animation: pingPop .45s ease-out; }
    @keyframes pingPop { 0% { transform: rotate(45deg) scale(2.2); opacity: 0 } 100% { transform: rotate(45deg) scale(1); opacity: 1 } }
    .ping-ring { position: absolute; left: 50%; top: 13px; width: 26px; height: 26px; margin: -13px 0 0 -13px;
      border: 2px solid var(--c); border-radius: 50%; animation: pingRing 1.4s ease-out infinite; }
    @keyframes pingRing { 0% { transform: scale(.6); opacity: .9 } 100% { transform: scale(2.4); opacity: 0 } }
  `;
  document.head.appendChild(style);
}

const PING_ICON = { enemy: 'triangle-alert', loot: 'package', vehicle: 'car', go: 'arrow-down' };

/**
 * @param {{ camera: THREE.PerspectiveCamera, getSelfId: () => string | null, getSelfPos: () => {x:number,y:number,z:number},
 *   getTargetPos?: (id: string) => {x:number,y:number,z:number} | null, onAdd?: (ping: object, mine: boolean) => void }} deps
 *   getTargetPos: dónde se ve ahora el enemigo marcado (null si ya no se le ve)
 */
export function createPingMarkers({ camera, getSelfId, getSelfPos, getTargetPos = null, onAdd = null }) {
  injectStyle();
  const layer = document.createElement('div');
  layer.id = 'ping-layer';
  document.body.appendChild(layer);
  /** @type {Array<{ id: number, from: string, name: string, kind: string, x: number, y: number, z: number, label?: string, targetId?: string, born: number, ttl: number, el: HTMLElement, dist: HTMLElement }>} */
  const pings = [];

  function remove(i) {
    pings[i].el.remove();
    pings.splice(i, 1);
  }

  function build(p) {
    const spec = PING_KINDS[p.kind];
    const el = document.createElement('div');
    el.className = 'ping pop';
    el.style.setProperty('--c', spec.color);
    const ring = document.createElement('div');
    ring.className = 'ping-ring';
    const dia = document.createElement('div');
    dia.className = 'ping-dia';
    const icon = document.createElement('span');
    icon.innerHTML = iconSvg(PING_ICON[p.kind] || 'target');
    dia.appendChild(icon);
    const arrow = document.createElement('div');
    arrow.className = 'ping-arrow';
    const txt = document.createElement('div');
    txt.className = 'ping-txt';
    const what = document.createElement('b');
    what.textContent = p.label || spec.label;
    const who = document.createTextNode(p.from === getSelfId() ? '' : ` · ${p.name || ''}`);
    const dist = document.createElement('div');
    dist.className = 'ping-dist';
    txt.append(what, who, dist);
    el.append(ring, dia, arrow, txt);
    layer.appendChild(el);
    return { el, dist };
  }

  return {
    /** Marca que llegó del servidor (propia o de un compañero). */
    add(p) {
      if (!PING_KINDS[p.kind]) return;
      const mine = p.from === getSelfId();
      // Marcar encima de una marca propia del mismo tipo la quita
      for (let i = pings.length - 1; i >= 0; i--) {
        const q = pings[i];
        if (q.from === p.from && q.kind === p.kind && Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < PING_TOGGLE_M) {
          remove(i);
          return;
        }
      }
      // Como mucho unas pocas por jugador: la más vieja se va
      const own = pings.filter((q) => q.from === p.from);
      if (own.length >= PING_MAX_PER_PLAYER) remove(pings.indexOf(own[0]));
      const { el, dist } = build(p);
      pings.push({ ...p, born: performance.now(), ttl: PING_KINDS[p.kind].ttlMs, el, dist });
      onAdd?.(p, mine);
    },

    /** Marcas vivas (para el minimapa): { kind, x, z, color }. */
    list() {
      return pings.map((p) => ({ kind: p.kind, x: p.x, z: p.z, color: PING_KINDS[p.kind].color }));
    },

    clear() {
      while (pings.length) remove(pings.length - 1);
    },

    /** Coloca cada marca en pantalla (una vez por fotograma). */
    update() {
      const now = performance.now();
      const w = window.innerWidth;
      const h = window.innerHeight;
      const self = getSelfPos();
      camera.getWorldDirection(_camDir);
      for (let i = pings.length - 1; i >= 0; i--) {
        const p = pings[i];
        const age = now - p.born;
        if (age > p.ttl) {
          remove(i);
          continue;
        }
        // La de enemigo sigue al enemigo mientras se le vea
        if (p.targetId && getTargetPos) {
          const t = getTargetPos(p.targetId);
          if (t) {
            p.x = t.x;
            p.y = t.y + 1.9;
            p.z = t.z;
          }
        }
        _v.set(p.x, p.y, p.z);
        const behind = _v.clone().sub(camera.position).dot(_camDir) < 0;
        _v.project(camera);
        let sx = (_v.x * 0.5 + 0.5) * w;
        let sy = (-_v.y * 0.5 + 0.5) * h;
        if (behind) {
          sx = w - sx;
          sy = h - sy;
        }
        const off = behind || sx < EDGE_PAD || sx > w - EDGE_PAD || sy < EDGE_PAD || sy > h - EDGE_PAD;
        let rot = 0;
        if (off) {
          // Al borde, en la dirección del punto desde el centro de la pantalla
          const cx = w / 2;
          const cy = h / 2;
          const dx = sx - cx;
          let dy = sy - cy;
          if (behind && Math.abs(dy) < 1) dy = h; // justo detrás: abajo
          const k = Math.min((cx - EDGE_PAD) / Math.max(1e-3, Math.abs(dx)), (cy - EDGE_PAD) / Math.max(1e-3, Math.abs(dy)));
          sx = cx + dx * k;
          sy = cy + dy * k;
          rot = Math.atan2(dy, dx) + Math.PI / 2;
        }
        p.el.classList.toggle('off', off);
        p.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -50%)`;
        const arrow = p.el.querySelector('.ping-arrow');
        if (arrow) arrow.style.transform = `translate(-50%, -50%) rotate(${rot}rad) translateY(-26px)`;
        p.dist.textContent = `${Math.round(Math.hypot(p.x - self.x, p.y - self.y, p.z - self.z))} m`;
        // Se apaga en el último segundo
        p.el.style.opacity = String(Math.min(1, (p.ttl - age) / 1000));
      }
    }
  };
}
