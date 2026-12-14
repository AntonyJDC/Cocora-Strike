// client/js/ui/settingsMenu.js
// Ventana de Ajustes (desde el lobby con el botón ⚙ o en partida desde el menú Esc). Pestañas:
//   General  — sensibilidad del ratón, invertir eje Y, campo de visión, contador de FPS, bloquear atajos del navegador;
//   Audio    — volumen general, música, ambiente, efectos y cada tipo de efecto (armas, explosiones, jugador…);
//   Gráficos — calidad automática / mínima / baja / media / alta (al momento, sin recargar), límite de FPS, ajuste
//              automático del rendimiento (core/frameGovernor.js) y WebGL o WebGPU (al recargar);
//              En teléfonos y tabletas, solo sus calidades; lo del PC (.set-pc: postproceso, WebGL, teclas) no sale;
//   Controles — tecla de cada acción (clic en la tecla y pulsar la nueva; Esc cancela).
// Todo se guarda al momento en el navegador (core/settings.js).

import {
  KEY_ACTIONS,
  getSettings,
  updateSettings,
  resetSettings,
  keyForAction,
  keyLabel,
  FOV_OFFSET_MIN,
  FOV_OFFSET_MAX,
  fovDegrees
} from '../core/settings.js';
import { readQualityPreset, resolveQualityId, clearAutoDowngrade, qualityChoices } from '../core/quality.js';
import { isMobileMode, needsHomeScreen, HOME_SCREEN_STEPS } from '../core/mobile.js';
import { readRenderBackend, readSavedRenderBackend, saveRenderBackend } from '../core/renderBackend.js';

const QUALITY_KEY = 'cocora.calidad';
const QUALITY_LABEL = { auto: 'Automática (recomendada)', minima: 'Mínima (PC muy modesto)', baja: 'Baja (más FPS)', media: 'Media', alta: 'Alta (más detalle)', movil_bajo: 'Baja (más FPS)', movil: 'Media', movil_alto: 'Alta (más detalle)' };
// Teclas que no se pueden asignar (las usa el navegador o el juego para otra cosa)
const RESERVED = new Set(['Escape', 'Tab', 'F5', 'F11', 'F12', 'MetaLeft', 'MetaRight']);

/**
 * @param {{ onClose?: () => void }} [deps]
 */
export function createSettingsMenu({ onClose, onQualityChange } = {}) {
  const mobile = isMobileMode();
  const choices = qualityChoices(mobile);
  const el = document.createElement('div');
  el.id = 'settings-menu';
  el.className = 'set-menu hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Ajustes');
  el.innerHTML = `
    <div class="set-box">
      <header class="set-head">
        <h2>Ajustes</h2>
        <button type="button" class="set-close" data-act="close" aria-label="Cerrar">✕</button>
      </header>
      <nav class="set-tabs" role="tablist">
        <button type="button" data-tab="general" class="active">General</button>
        <button type="button" data-tab="audio">Audio</button>
        <button type="button" data-tab="graficos">Gráficos</button>
        <button type="button" class="set-pc" data-tab="controles">Controles</button>
        <button type="button" data-tab="tactil" hidden>Táctil</button>
      </nav>
      <div class="set-body">
        <section data-pane="general">
          ${needsHomeScreen() ? `<p class="set-note">Pantalla completa en iPhone: ${HOME_SCREEN_STEPS}</p>` : ''}
          <label class="set-row"><span>Campo de visión</span>
            <input type="range" min="${FOV_OFFSET_MIN}" max="${FOV_OFFSET_MAX}" step="1" data-k="fov" aria-describedby="set-fov-note"><output></output></label>
          <div class="set-fov"><p class="set-note" id="set-fov-note"></p>
            <button type="button" class="set-fov-reset" data-act="fov-reset">De fábrica (${fovDegrees(0).first}°)</button></div>
          <label class="set-row set-pc"><span>Sensibilidad del ratón</span>
            <input type="range" min="0.2" max="3" step="0.05" data-k="sensitivity"><output></output></label>
          <label class="set-row set-sub set-pc"><span>Al apuntar (se ajusta sola al zoom de cada mira)</span>
            <input type="range" min="0.3" max="2" step="0.05" data-k="adsSensitivity"><output></output></label>
          <label class="set-row set-pc"><span>Invertir eje vertical</span>
            <input type="checkbox" data-k="invertY"></label>
          <label class="set-row"><span>Mostrar FPS y ping</span>
            <input type="checkbox" data-k="showFps"></label>
          <label class="set-row set-pc"><span>Pantalla completa al jugar (bloquea Ctrl+W y otros atajos del navegador)</span>
            <input type="checkbox" data-k="lockBrowserKeys"></label>
          <p class="set-note set-pc">Con la pantalla completa, Esc abre el menú del juego; para salir de ella mantén pulsado Esc.</p>
          <div class="set-row hidden" data-desktop-only><span>Servidor (${location.host})</span>
            <button type="button" class="spec-btn" data-desktop-change-server>Cambiar de servidor</button></div>
        </section>
        <section data-pane="audio" class="hidden">
          <label class="set-row"><span>Volumen general</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volMaster"><output></output></label>
          <label class="set-row"><span>Música</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volMusic"><output></output></label>
          <label class="set-row"><span>Efectos (todos)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volSfx"><output></output></label>
          <label class="set-row set-sub"><span>Armas (disparos, recargas)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volWeapons"><output></output></label>
          <label class="set-row set-sub"><span>Explosiones y granadas</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volExplosions"><output></output></label>
          <label class="set-row set-sub"><span>Jugador (pasos, saltos, voz)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volPlayer"><output></output></label>
          <label class="set-row set-sub"><span>Mundo (puertas, vidrios, animales)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volWorld"><output></output></label>
          <label class="set-row set-sub"><span>Avisos (impactos, recoger, victoria)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volUi"><output></output></label>
          <label class="set-row"><span>Ambiente (selva, viento)</span>
            <input type="range" min="0" max="1" step="0.05" data-k="volAmbience"><output></output></label>
        </section>
        <section data-pane="graficos" class="hidden">
          <label class="set-row"><span>Calidad gráfica</span>
            <select data-quality>
              ${choices.map((id) => `<option value="${id}">${QUALITY_LABEL[id]}</option>`).join('')}
            </select></label>
          <p class="set-note" data-quality-note></p>
          <label class="set-row"><span>Límite de FPS</span>
            <select data-k="fpsCap">
              <option value="0">Sin límite (la frecuencia de la pantalla)</option><option value="30">30</option><option value="45">45</option><option value="60">60</option><option value="90">90</option><option value="120">120</option><option value="144">144</option>
            </select></label>
          <label class="set-row${mobile ? '' : ' hidden'}"><span>Sincronización con la pantalla</span>
            <input type="checkbox" data-k="screenSync"></label>
          <p class="set-note${mobile ? '' : ' hidden'}">Activada: movimiento más parejo. Desactivada: llega justo al límite de FPS elegido, aunque
            el movimiento sea menos parejo. Se nota con un límite de 45, o de 60 en pantallas de 90 Hz; con 30 casi no cambia.</p>
          <label class="set-row hidden" data-desktop-only><span>Sincronización con la pantalla (vsync)</span>
            <select data-desktop-fps>
              <option value="vsync">Activada: FPS hasta los Hz del monitor, sin tearing</option>
              <option value="unlimited">Desactivada: todos los FPS que dé la gráfica</option>
            </select></label>
          <p class="set-note hidden" data-desktop-only>Solo en la app de escritorio. Cambiarla reinicia el juego. Desactivada
            baja el retraso del ratón aunque el monitor no muestre más imágenes que sus Hz (puede verse un corte horizontal).</p>
          <label class="set-row"><span>Ajuste automático del rendimiento</span>
            <input type="checkbox" data-k="autoPerf"></label>
          <p class="set-note">«Sin límite» llega hasta la frecuencia del monitor (en el navegador siempre va sincronizado
            con la pantalla). El ajuste automático baja la resolución o el detalle lejano solo cuando faltan fotogramas, según
            si el cuello es el procesador o la gráfica, y los recupera cuando sobra. Con un equipo justo, un límite de 30 o 45
            FPS da un ritmo más parejo.</p>
          <label class="set-row set-pc"><span>Brillo en fuego, explosiones y luces</span>
            <input type="checkbox" data-k="bloom"></label>
          <label class="set-row set-pc"><span>Color cinematográfico y viñeta</span>
            <input type="checkbox" data-k="colorGrade"></label>
          <p class="set-note set-pc">Solo en calidad media y alta, con WebGL.</p>
          <label class="set-row set-pc"><span>Usar WebGL (recomendado)</span>
            <input type="checkbox" data-webgl></label>
          <p class="set-note set-pc" data-webgl-note></p>
        </section>
        <!-- Táctil: solo en el móvil (la rellena core/touchControls.js y quita el hidden de su pestaña) -->
        <section data-pane="tactil" class="hidden"></section>
        <section data-pane="controles" class="hidden">
          <p class="set-note">Haz clic en una tecla y pulsa la nueva (Esc cancela). Los números 1–9 de las armas no cambian.</p>
          <div class="set-keys"></div>
        </section>
      </div>
      <footer class="set-foot">
        <button type="button" class="spec-btn" data-act="reset">Valores de fábrica</button>
        <button type="button" class="spec-btn spec-btn-primary" data-act="close">Listo</button>
      </footer>
    </div>`;
  document.body.appendChild(el);

  const keysBox = el.querySelector('.set-keys');
  const qualitySel = el.querySelector('[data-quality]');
  const qualityNote = el.querySelector('[data-quality-note]');
  const webglBox = el.querySelector('[data-webgl]');
  const webglNote = el.querySelector('[data-webgl-note]');
  // Lo que está funcionando en esta carga de la página (lo guardado cambia al tocar los ajustes)
  const activeBackend = readRenderBackend();
  let capturing = null; // id de la acción que espera tecla

  const fmt = {
    sensitivity: (v) => `${(+v).toFixed(2)}×`,
    adsSensitivity: (v) => `${(+v).toFixed(2)}×`,
    fov: (v) => `${fovDegrees(+v).first}°`,
    volMaster: (v) => `${Math.round(v * 100)}%`,
    volMusic: (v) => `${Math.round(v * 100)}%`,
    volSfx: (v) => `${Math.round(v * 100)}%`,
    volAmbience: (v) => `${Math.round(v * 100)}%`,
    volWeapons: (v) => `${Math.round(v * 100)}%`,
    volExplosions: (v) => `${Math.round(v * 100)}%`,
    volPlayer: (v) => `${Math.round(v * 100)}%`,
    volWorld: (v) => `${Math.round(v * 100)}%`,
    volUi: (v) => `${Math.round(v * 100)}%`
  };

  /** Debajo del control: cuánto se ve en cada cámara y, si no es el de fábrica, el botón para volver. */
  const fovNote = el.querySelector('#set-fov-note');
  const fovReset = el.querySelector('.set-fov-reset');
  function renderFov() {
    const off = getSettings().fov;
    const d = fovDegrees(off);
    fovNote.textContent = `Cuánto ves a los lados: 1.ª persona ${d.first}°, 3.ª persona ${d.third}°${off === 0 ? ' (de fábrica)' : ''}. El zoom de las miras no cambia.`;
    fovReset.hidden = off === 0;
  }

  function renderKeys() {
    keysBox.innerHTML = KEY_ACTIONS.map((a) => {
      const code = keyForAction(a.id);
      const changed = code !== a.code;
      const label = capturing === a.id ? 'Pulsa una tecla…' : keyLabel(code);
      return `<div class="set-key-row"><span>${a.label}</span>
        <button type="button" class="set-key${capturing === a.id ? ' capturing' : ''}${changed ? ' changed' : ''}" data-bind="${a.id}">${label}</button></div>`;
    }).join('');
  }

  function render() {
    const s = getSettings();
    for (const input of el.querySelectorAll('[data-k]')) {
      const k = input.dataset.k;
      if (input.type === 'checkbox') input.checked = Boolean(s[k]);
      else input.value = String(s[k]);
      const out = input.parentElement.querySelector('output');
      if (out) out.textContent = fmt[k] ? fmt[k](s[k]) : String(s[k]);
    }
    renderFov();
    const active = readQualityPreset().id;
    let saved = 'auto';
    try {
      saved = localStorage.getItem(QUALITY_KEY) || 'auto';
    } catch {}
    if (!choices.includes(saved)) saved = 'auto';
    qualitySel.value = saved;
    qualityNote.textContent =
      saved === 'auto'
        ? `Automática: ${mobile ? 'este teléfono' : 'este equipo'} usa «${QUALITY_LABEL[active]}». Si en partida no llega, baja un escalón sola.`
        : mobile
          ? 'Baja: menos plantas y menos nitidez, para que vaya más fluido. Alta: más detalle, gasta más batería. Parte del cambio se ve en la siguiente partida.'
          : 'Baja / Mínima: menos resolución, sombras y vegetación, y bordes sin suavizar. Mínima además cambia nitidez por velocidad: el arma en mano se ve algo más borrosa. Úsalas si el juego va a tirones.';
    const backend = readSavedRenderBackend();
    webglBox.checked = backend === 'webgl';
    webglNote.textContent =
      backend !== activeBackend
        ? 'El cambio de WebGL se aplica al recargar la página (fuera de partida se recarga sola al cerrar).'
        : backend === 'webgl'
          ? 'WebGL es el modo estable y el más rápido hoy. Desactívalo solo para probar WebGPU (experimental).'
          : 'Usando WebGPU (experimental). Si el juego va peor o se ve raro, vuelve a activar WebGL.';
    renderKeys();
  }

  el.addEventListener('input', (e) => {
    const input = e.target.closest('[data-k]');
    if (!input) return;
    const k = input.dataset.k;
    updateSettings({ [k]: input.type === 'checkbox' ? input.checked : Number(input.value) });
    const out = input.parentElement.querySelector('output');
    if (out && fmt[k]) out.textContent = fmt[k](getSettings()[k]);
    if (k === 'fov') renderFov();
  });

  // App de escritorio (desktop/preload.cjs): vsync on/off; las opciones de Chromium se fijan al arrancar (reinicia)
  const desktop = /** @type {any} */ (window).cocoraDesktop;
  const desktopFps = el.querySelector('[data-desktop-fps]');
  if (desktop) {
    for (const row of el.querySelectorAll('[data-desktop-only]')) row.classList.remove('hidden');
    desktopFps.value = desktop.getSettings().fps;
    desktopFps.addEventListener('change', () => desktop.setFpsMode(desktopFps.value));
    el.querySelector('[data-desktop-change-server]').addEventListener('click', () => desktop.changeServer());
  }

  webglBox.addEventListener('change', () => {
    saveRenderBackend(webglBox.checked ? 'webgl' : 'webgpu');
    render();
  });

  qualitySel.addEventListener('change', () => {
    try {
      if (qualitySel.value === 'auto') localStorage.removeItem(QUALITY_KEY);
      else localStorage.setItem(QUALITY_KEY, qualitySel.value);
    } catch {}
    clearAutoDowngrade();
    // Se aplica al momento (sombras, resolución, pasto, MSAA); la densidad de vegetación del mapa, en el próximo mapa
    const id = resolveQualityId(qualitySel.value);
    onQualityChange?.(id, QUALITY_LABEL[id]);
    render();
  });

  el.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      for (const t of el.querySelectorAll('[data-tab]')) t.classList.toggle('active', t === tab);
      for (const p of el.querySelectorAll('[data-pane]')) p.classList.toggle('hidden', p.dataset.pane !== tab.dataset.tab);
      el.querySelector('.set-body').scrollTop = 0; // cada pestaña empieza por arriba
      capturing = null;
      renderKeys();
      return;
    }
    const bind = e.target.closest('[data-bind]');
    if (bind) {
      capturing = capturing === bind.dataset.bind ? null : bind.dataset.bind;
      renderKeys();
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') close();
    else if (act === 'fov-reset') {
      updateSettings({ fov: 0 });
      render();
    }
    else if (act === 'reset') {
      resetSettings();
      try {
        localStorage.removeItem(QUALITY_KEY);
      } catch {}
      saveRenderBackend('webgl');
      capturing = null;
      render();
    }
    // Clic en el fondo oscuro: cerrar
    if (e.target === el) close();
  });

  /** Asigna la tecla a la acción; si otra acción la usaba, se intercambian. */
  function assign(actionId, code) {
    const keys = { ...getSettings().keys };
    const prev = keyForAction(actionId);
    for (const a of KEY_ACTIONS) {
      if (a.id !== actionId && keyForAction(a.id) === code) keys[a.id] = prev;
    }
    keys[actionId] = code;
    // Las que vuelven a su tecla de fábrica no se guardan
    for (const a of KEY_ACTIONS) if (keys[a.id] === a.code) delete keys[a.id];
    updateSettings({ keys });
  }

  // Fase de captura en window: llega antes que los atajos del juego y los detiene
  window.addEventListener(
    'keydown',
    (e) => {
      if (el.classList.contains('hidden')) return;
      e.stopImmediatePropagation();
      if (capturing) {
        e.preventDefault();
        if (e.code !== 'Escape' && !RESERVED.has(e.code) && !/^Digit[0-9]$/.test(e.code)) assign(capturing, e.code);
        capturing = null;
        renderKeys();
      } else if (e.code === 'Escape') {
        close();
      }
    },
    true
  );

  function open(tab = 'general') {
    capturing = null;
    render();
    el.querySelector(`[data-tab="${tab}"]`)?.click();
    el.classList.remove('hidden');
    el.querySelector('.set-body').scrollTop = 0; // oculta no se puede: guardaba el desplazamiento de la última vez
  }
  function close() {
    if (el.classList.contains('hidden')) return;
    capturing = null;
    el.classList.add('hidden');
    // La calidad se aplica al momento (onQualityChange); el motor de dibujo (WebGL/WebGPU) necesita recargar
    onClose?.({ needsReload: readSavedRenderBackend() !== activeBackend });
  }

  return { open, close, isOpen: () => !el.classList.contains('hidden'), isCapturing: () => capturing !== null };
}
