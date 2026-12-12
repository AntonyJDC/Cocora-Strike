// client/js/ui/vehicleSight.js
// Mira de las armas de los vehículos (shared/vehicles.js mounts[].sight): el periscopio del tanque (máscara redonda, cruz
// con marcas de distancia) y la mira de la rampa del camión (corchetes), y el círculo del cañón: dónde apunta de verdad
// el arma mientras la torreta gira hacia la mirada (el cañón del tanque y la rampa van más despacio que el ratón), también
// en tercera persona. Solo DOM; se actualiza una vez por fotograma y solo escribe lo que cambia.
import * as THREE from 'three';

const AIM_DIST_M = 160;
const _p = new THREE.Vector3();

const line = (x1, y1, x2, y2, w = 1.6) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${w}"/>`;
/** Cruz del artillero del tanque: V central, marcas horizontales y la escala de distancias debajo. */
function tankReticle() {
  let s = '<path d="M0 0 L-7 11 M0 0 L7 11" stroke-width="2"/>';
  for (const k of [-1, 1]) {
    s += line(k * 22, 0, k * 92, 0);
    for (let i = 1; i <= 4; i++) s += line(k * (22 + i * 16), -4, k * (22 + i * 16), i % 2 ? 4 : 8);
  }
  for (let i = 1; i <= 4; i++) s += line(-10 + i, 18 + i * 15, 10 - i, 18 + i * 15) + `<text x="16" y="${22 + i * 15}">${i * 100}</text>`;
  return s + line(0, 16, 0, 92, 1);
}
/** Mira de los misiles: corchetes y punto. */
function missileReticle() {
  let s = '<circle r="2.2" fill="currentColor" stroke="none"/><circle r="30" stroke-width="1.2" stroke-dasharray="6 5"/>';
  for (const x of [-1, 1]) for (const y of [-1, 1]) s += `<path d="M${x * 78} ${y * 34} V${y * 52} H${x * 60}" stroke-width="2.2"/>`;
  return s + line(-78, 0, -40, 0) + line(78, 0, 40, 0);
}

const CSS = `
#vehicle-sight { position: absolute; inset: 0; pointer-events: none; z-index: 12; }
#vehicle-sight.hidden, #vehicle-gun-circle.hidden { display: none; }
#vehicle-sight .vs-mask { position: absolute; inset: 0; background: radial-gradient(circle at 50% 50%, transparent 0 min(43vh, 43vw), rgba(0,0,0,.96) calc(min(43vh, 43vw) + 10px)); }
#vehicle-sight[data-kind='missile'] .vs-mask { background: radial-gradient(ellipse at 50% 50%, transparent 55%, rgba(0,0,0,.55) 100%); }
#vehicle-sight svg { position: absolute; left: 50%; top: 50%; width: 300px; height: 240px; transform: translate(-50%, -50%); overflow: visible;
  fill: none; stroke: currentColor; color: #14170f; }
#vehicle-sight[data-kind='missile'] svg { color: #9dffa8; filter: drop-shadow(0 0 2px #000a); }
#vehicle-sight text { font: 9px monospace; fill: currentColor; stroke: none; }
#vehicle-gun-circle { position: absolute; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border: 2px solid rgba(255,255,255,.85);
  border-radius: 50%; box-shadow: 0 0 3px #000c, inset 0 0 3px #000c; pointer-events: none; z-index: 12; }
#vehicle-gun-circle.busy { border-color: rgba(255,140,60,.9); border-style: dashed; }
`;

/**
 * @param {HTMLElement} parent contenedor del HUD de la partida
 */
export function createVehicleSight(parent) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const sight = document.createElement('div');
  sight.id = 'vehicle-sight';
  sight.className = 'hidden';
  sight.innerHTML = '<div class="vs-mask"></div><svg viewBox="-150 -120 300 240"></svg>';
  const circle = document.createElement('div');
  circle.id = 'vehicle-gun-circle';
  circle.className = 'hidden';
  parent.append(sight, circle);
  const svg = sight.querySelector('svg');
  let kind = '';
  let circleOn = false;
  let busy = false;
  let cx = NaN;
  let cy = NaN;

  function setKind(k) {
    if (k === kind) return;
    kind = k;
    sight.classList.toggle('hidden', !k);
    if (!k) return;
    sight.dataset.kind = k;
    svg.innerHTML = k === 'tank' ? tankReticle() : missileReticle();
  }
  function setCircle(on) {
    if (on === circleOn) return;
    circleOn = on;
    circle.classList.toggle('hidden', !on);
  }

  return {
    /** ¿Se ve la mira dibujada (la cruz normal sobra)? */
    get active() {
      return Boolean(kind);
    },
    /**
     * @param {any} lp jugador local
     * @param {THREE.PerspectiveCamera} camera
     * @param {number} width
     * @param {number} height
     */
    update(lp, camera, width, height) {
      const m = lp.alive && lp.active ? lp.vehicleMount?.() : null;
      const view = m ? lp.mountView() : null;
      const overlay = view === 'sight' ? m.mount.sight.overlay : '';
      setKind(overlay === 'tank' || overlay === 'missile' ? overlay : '');
      // Círculo del cañón: solo en los que lanzan proyectiles (las ametralladoras siguen a la mirada al momento)
      if (!m || !m.mount.turret || !m.mount.weapons.some((w) => w === 'tank_cannon' || w === 'truck_missile') || !lp.vehicleMountAimPoint(_p, AIM_DIST_M)) {
        setCircle(false);
        return;
      }
      _p.project(camera);
      const on = _p.z < 1 && Math.abs(_p.x) < 1.05 && Math.abs(_p.y) < 1.05;
      setCircle(on);
      if (!on) return;
      const x = Math.round((_p.x * 0.5 + 0.5) * width * 2) / 2;
      const y = Math.round((0.5 - _p.y * 0.5) * height * 2) / 2;
      if (x !== cx || y !== cy) {
        cx = x;
        cy = y;
        circle.style.transform = `translate(${x}px, ${y}px)`;
      }
      const loading = (lp.vehicleAmmo?.[0]?.reloadUntil ?? 0) > performance.now();
      if (loading !== busy) {
        busy = loading;
        circle.classList.toggle('busy', busy);
      }
    },
    hide() {
      setKind('');
      setCircle(false);
    }
  };
}
