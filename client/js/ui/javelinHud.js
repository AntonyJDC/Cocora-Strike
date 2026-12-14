// client/js/ui/javelinHud.js
// Retícula de fijado del Javelin: cuatro esquinas en el centro de la pantalla que se cierran mientras fija (gris) y
// se ponen rojas al fijar. Sin mira puesta, un aviso de cómo se usa.

import { isMobileMode } from '../core/mobile.js';

let root = null;
let label = null;

function ensure() {
  if (root) return;
  const css = document.createElement('style');
  css.textContent = `
#javelin-lock{position:fixed;left:50%;top:50%;width:120px;height:90px;transform:translate(-50%,-50%);pointer-events:none;z-index:40;display:none}
#javelin-lock .jc{position:absolute;width:18px;height:18px;border:2px solid rgba(220,230,220,.85);transition:all .08s linear}
#javelin-lock .tl{border-right:none;border-bottom:none}#javelin-lock .tr{border-left:none;border-bottom:none}
#javelin-lock .bl{border-right:none;border-top:none}#javelin-lock .br{border-left:none;border-top:none}
#javelin-lock.locked .jc{border-color:#ef4444;box-shadow:0 0 6px rgba(239,68,68,.8)}
#javelin-lock .jl{position:absolute;left:50%;top:100%;transform:translate(-50%,8px);font:700 12px/1 system-ui,sans-serif;
letter-spacing:.12em;color:#e5e7eb;text-shadow:0 1px 2px #000;white-space:nowrap}
#javelin-lock.locked .jl{color:#f87171}`;
  document.head.appendChild(css);
  root = document.createElement('div');
  root.id = 'javelin-lock';
  root.innerHTML = '<div class="jc tl"></div><div class="jc tr"></div><div class="jc bl"></div><div class="jc br"></div><div class="jl"></div>';
  label = root.querySelector('.jl');
  document.body.appendChild(root);
}

/**
 * @param {null | {aiming:boolean, progress:number, locked:boolean, lockId:string|null, hasTarget:boolean}} st
 *   null oculta la retícula (otra arma, muerto, etc.)
 */
export function updateJavelinHud(st) {
  if (!st) {
    if (root) root.style.display = 'none';
    return;
  }
  ensure();
  root.style.display = 'block';
  root.classList.toggle('locked', st.locked);
  // Las esquinas se cierran sobre el blanco a medida que avanza el fijado
  const k = st.aiming ? st.progress : 0;
  const w = 120 - 70 * k;
  const h = 90 - 50 * k;
  const pos = [
    ['tl', 0, 0],
    ['tr', w - 18, 0],
    ['bl', 0, h - 18],
    ['br', w - 18, h - 18]
  ];
  root.style.width = `${w}px`;
  root.style.height = `${h}px`;
  for (const [cls, x, y] of pos) {
    const el = root.querySelector(`.${cls}`);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }
  label.textContent = !st.aiming
    ? isMobileMode() ? 'TOCA APUNTAR PARA FIJAR' : 'CLIC DERECHO PARA APUNTAR Y FIJAR'
    : st.locked
    ? st.lockId
      ? st.lockId.startsWith('veh_') ? 'FIJADO · VEHÍCULO' : 'FIJADO · BLANCO'
      : 'FIJADO'
    : st.hasTarget
    ? 'FIJANDO…'
    : 'SIN BLANCO';
}
