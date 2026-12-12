// client/js/ui/perfOverlay.js
// Diagnóstico de rendimiento, pensado para leerlo en un teléfono (activar con ?perf en la URL; sin él no hace nada).
// Panel: FPS y ritmo de los fotogramas, CPU y GPU por fotograma (la GPU solo si el navegador deja medirla), en qué se va la
// CPU, llamadas de dibujo y triángulos, resolución de la escena y del lienzo, DPR, frecuencia de la pantalla, GPU, calidad,
// estado del gobernador, memoria y red. «Copiar» lo deja en el portapapeles y «−» lo reduce a una línea.
// Con ?perf el resumen va además al servidor cada pocos segundos (net/…: C2S.PERF_REPORT), que lo escribe en su consola: así
// se leen los números de un teléfono sin cables. Solo se toca el DOM cada medio segundo.
//
// Importante: renderer.info se reinicia en cada render(), y después de la escena se dibuja el arma en primera
// persona; por eso afterMainRender() debe llamarse justo después de renderer.render(scene, camera).

import { C2S } from '../../../shared/protocol.js';

const REFRESH_MS = 500;
/** Ventana de las medias y los percentiles (lo que se lee y lo que se manda). */
const WINDOW_MS = 3000;
/** La GPU se mide en uno de cada tantos fotogramas: cada consulta cuesta algo. */
const GPU_EVERY = 4;

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
function quantile(sorted, p) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] : NaN;
}

/**
 * Frecuencia de la pantalla a partir de los intervalos entre requestAnimationFrame: los más cortos (los largos son
 * fotogramas perdidos), llevados a la frecuencia conocida más cercana.
 * @param {number[]} gaps ms
 * @returns {number | null} Hz
 */
export function refreshRateOf(gaps) {
  if (gaps.length < 20) return null;
  const s = [...gaps].sort((a, b) => a - b);
  const ms = quantile(s, 0.15);
  if (!(ms > 2)) return null;
  const hz = 1000 / ms;
  const known = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240].find((k) => Math.abs(k - hz) / k < 0.05);
  return known ?? Math.round(hz);
}

/** Temporizador de GPU (EXT_disjoint_timer_query_webgl2), o null si el navegador no lo ofrece (casi todos los móviles). */
function createGpuTimer(renderer) {
  const gl = renderer.isWebGLRenderer ? renderer.getContext() : null;
  const ext = gl?.getExtension?.('EXT_disjoint_timer_query_webgl2');
  if (!ext) return null;
  const pending = [];
  let frame = 0;
  let open = false;
  return {
    begin() {
      if (frame++ % GPU_EVERY || pending.length > 8) return;
      const q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      pending.push(q);
      open = true;
    },
    end() {
      if (!open) return;
      open = false;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
    },
    /** @param {number[]} out */
    poll(out) {
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) out.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    }
  };
}

function gpuNameOf(renderer) {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    return name.replace(/^ANGLE \(([^,]+), /, '').replace(/,? (OpenGL|Direct3D|D3D|Vulkan).*$/, '').replace(/\)$/, '').slice(0, 60);
  } catch {
    return '?';
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text); // solo en HTTPS o localhost
    return true;
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    t.style.cssText = 'position:fixed;left:0;top:0;opacity:0';
    document.body.appendChild(t);
    t.select();
    t.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

/**
 * Resumen en líneas cortas (panel y portapapeles).
 * @param {Record<string, any>} s lo que arma snapshot()
 */
export function perfLines(s) {
  const gpu = s.gpuMs === null ? 'GPU sin dato' : `GPU ${s.gpuMs} ms`;
  return [
    `${s.fps} FPS · fotograma ${s.p50}/${s.p95} ms · peor ${s.worst}`,
    `CPU ${s.cpuMs} (p95 ${s.cpu95}) ms · ${gpu}${s.cap ? ` · tope ${s.cap}` : ''} · ${s.hz ?? '?'} Hz`,
    `CPU en: ${s.parts || '-'}`,
    `${s.calls} llamadas · ${s.tris}k triángulos · ${s.players} jugadores`,
    `escena ${s.scene} · lienzo ${s.canvas} · pantalla ${s.css} ×${s.dpr}`,
    `calidad ${s.quality}${s.level ? ` (${s.level})` : ''} · gobernador ${s.governor}`,
    `${s.gpu} · ${s.cores ?? '?'} núcleos · ${s.mem ?? '?'} GB`,
    `texturas ${s.tex} · geometrías ${s.geo} · shaders ${s.programs}${s.heap ? ` · JS ${s.heap} MB` : ''}`,
    `red ${s.net} · ${s.state}`
  ];
}

/**
 * @param {{ renderer: any, world: any, net?: any, getState?: () => Record<string, any>,
 *   getSystems?: () => Array<[any, string, string]> }} deps
 *   getState: { quality, level, governor, cap, scene, state }; getSystems: [objeto, método, nombre corto] cuyo tiempo se
 *   desglosa (se envuelven al primer fotograma, solo con ?perf)
 * @returns {{ beginGpu: () => void, endGpu: () => void, afterMainRender: () => void, tick: (now: number, cpuMs?: number) => void } | null}
 *   null si ?perf no está activo
 */
export function createPerfOverlay({ renderer, world, net = null, getState = () => ({}), getSystems = () => [] }) {
  if (!new URLSearchParams(window.location.search).has('perf')) return null;

  const el = document.createElement('div');
  el.id = 'perf-overlay';
  // A la izquierda y a media altura: en el teléfono arriba va el mapa y abajo el joystick y los botones. No tapa los toques
  el.style.cssText =
    'position:fixed;left:max(6px,env(safe-area-inset-left));top:34%;z-index:99999;max-width:min(64vw,460px);padding:5px 7px;border-radius:6px;' +
    'background:rgba(0,0,0,.74);color:#b7f7c4;font:11px/1.35 ui-monospace,Menlo,Consolas,monospace;pointer-events:none;user-select:none';
  const text = document.createElement('div');
  text.style.cssText = 'white-space:pre-wrap;word-break:break-word';
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:6px;margin-top:4px';
  const button = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.style.cssText =
      'pointer-events:auto;touch-action:manipulation;min-width:44px;min-height:32px;padding:4px 10px;border:1px solid #4ade80;border-radius:5px;background:#052e16;color:#dcfce7;font:inherit';
    // Que el toque no llegue al juego (disparar, girar la cámara)
    for (const t of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown']) b.addEventListener(t, (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(b);
    });
    bar.appendChild(b);
    return b;
  };
  let compact = false;
  button('Copiar', 'Copiar el resumen', async (b) => {
    const ok = await copyText(perfLines(last ?? snapshot()).join('\n'));
    b.textContent = ok ? 'Copiado' : 'No se pudo';
    setTimeout(() => { b.textContent = 'Copiar'; }, 1500);
  });
  button('−', 'Reducir o ampliar', (b) => {
    compact = !compact;
    b.textContent = compact ? '+' : '−';
    draw();
  });
  el.append(text, bar);
  document.body.appendChild(el);

  const gpuTimer = createGpuTimer(renderer);
  const gpuName = gpuNameOf(renderer);
  const nav = /** @type {any} */ (navigator);
  let calls = 0;
  let triangles = 0;
  /** Muestras de la ventana: [hora, intervalo, CPU] */
  const frames = [];
  let gpuMs = [];
  let lastFrame = null;
  let drawnAt = 0;
  let sentAt = 0;
  /** @type {Record<string, any> | null} */
  let last = null;

  // Intervalos de TODOS los requestAnimationFrame (también los que el tope de FPS no dibuja): la frecuencia de la pantalla
  let rafGaps = [];
  let rafLast = null;
  let hz = null; // la mayor vista: con el hilo ocupado los rAF llegan a la mitad y parecería una pantalla de 30 Hz
  const raf = (t) => {
    if (rafLast !== null) rafGaps.push(t - rafLast);
    if (rafGaps.length > 240) rafGaps = rafGaps.slice(-120);
    rafLast = t;
    // En la sala (o cargando) el juego no dibuja a su ritmo: el resumen sale igual, con los fotogramas de la página
    const now = performance.now();
    if (now - (lastFrame ?? 0) > 1000 && now - drawnAt > 1000) publish(now);
    requestAnimationFrame(raf);
  };

  /** @type {Map<string, number>} tiempo de cada sistema desde el último resumen */
  let parts = new Map();
  let partsFrames = 0;
  let wrapped = false;
  function wrapSystems() {
    wrapped = true;
    for (const [obj, name, label] of getSystems()) {
      const fn = obj?.[name];
      if (typeof fn !== 'function') continue;
      parts.set(label, 0);
      obj[name] = function (...a) {
        const t = performance.now();
        try {
          return fn.apply(this, a);
        } finally {
          parts.set(label, (parts.get(label) || 0) + performance.now() - t);
        }
      };
    }
  }

  const pageFps = () => {
    const g = rafGaps.slice(-60);
    return g.length ? Math.round((1000 * g.length) / Math.max(1, g.reduce((a, b) => a + b, 0))) : 0;
  };

  function snapshot() {
    const d = frames.map((f) => f[1]).sort((a, b) => a - b);
    const c = frames.map((f) => f[2]).filter(Number.isFinite).sort((a, b) => a - b);
    const g = gpuMs.sort((a, b) => a - b);
    const sum = d.reduce((a, b) => a + b, 0);
    const st = getState() || {};
    const mem = renderer.info.memory;
    const canvas = renderer.domElement;
    const arrivals = net?.snapshotArrivals?.stats();
    const list = [...parts].map(([k, ms]) => /** @type {[string, number]} */ ([k, ms / Math.max(1, partsFrames)])).sort((a, b) => b[1] - a[1]);
    hz = Math.max(hz ?? 0, refreshRateOf(rafGaps) ?? 0) || null;
    return {
      fps: d.length ? Math.round((1000 * d.length) / Math.max(1, sum)) : pageFps(),
      p50: r1(quantile(d, 0.5)), p95: r1(quantile(d, 0.95)), worst: r1(d[d.length - 1]),
      cpuMs: r1(quantile(c, 0.5)), cpu95: r1(quantile(c, 0.95)), gpuMs: g.length ? r1(quantile(g, 0.5)) : null,
      hz, cap: st.cap || 0,
      parts: list.filter(([, ms]) => ms >= 0.05).slice(0, 8).map(([k, ms]) => `${k} ${ms.toFixed(1)}`).join(' · '),
      calls, tris: Math.round(triangles / 1000), players: net?.remotePlayers?.size ?? 0,
      scene: st.scene ?? '-', canvas: `${canvas.width}×${canvas.height}`, css: `${window.innerWidth}×${window.innerHeight}`, dpr: r1(window.devicePixelRatio || 1),
      quality: st.quality ?? '?', level: st.level ?? '', governor: st.governor ?? '-', state: st.state ?? '',
      gpu: gpuName, cores: nav.hardwareConcurrency ?? null, mem: nav.deviceMemory ?? null,
      tex: mem.textures, geo: mem.geometries, programs: renderer.info.programs?.length ?? 0,
      heap: /** @type {any} */ (performance).memory ? Math.round(/** @type {any} */ (performance).memory.usedJSHeapSize / 1048576) : null,
      net: `${net?.transportName ?? '-'}${arrivals ? ` ${arrivals.p50.toFixed(0)}/${arrivals.p95.toFixed(0)} ms` : ''}`,
      foliage: world.foliageTiles ? `${world.foliageVisibleTiles ?? '?'}/${world.foliageTiles.length}` : '-'
    };
  }

  function draw() {
    if (!last) return;
    const lines = perfLines(last);
    text.textContent = compact ? `${last.fps} FPS · CPU ${last.cpuMs} · ${last.gpuMs === null ? 'GPU ?' : `GPU ${last.gpuMs}`} · ${last.scene}` : lines.join('\n');
  }

  /** Rehace el resumen, lo pinta y, cada WINDOW_MS, lo manda al servidor. */
  function publish(now) {
    drawnAt = now;
    while (frames.length && frames[0][0] < now - WINDOW_MS) frames.shift();
    if (gpuMs.length > 60) gpuMs = gpuMs.slice(-40);
    last = snapshot();
    draw();
    if (now - sentAt < WINDOW_MS) return;
    sentAt = now;
    if (net?.socket?.connected) net.socket.emit(C2S.PERF_REPORT, last);
    // El desglose vuelve a empezar: cada resumen es de sus tres segundos
    parts = new Map([...parts.keys()].map((k) => [k, 0]));
    partsFrames = 0;
  }
  requestAnimationFrame(raf);

  return {
    /** Alrededor de los dibujos del fotograma (escena, pases y arma). */
    beginGpu() {
      gpuTimer?.begin();
    },
    endGpu() {
      gpuTimer?.end();
    },
    afterMainRender() {
      // WebGPURenderer: render.calls es acumulado; drawCalls es el del fotograma
      calls = renderer.info.render.drawCalls ?? renderer.info.render.calls;
      triangles = renderer.info.render.triangles;
    },
    /** Un fotograma dibujado: hora y tiempo del hilo principal. */
    tick(now, cpuMs = NaN) {
      if (!wrapped) wrapSystems();
      if (lastFrame !== null && now - lastFrame < 2000) frames.push([now, now - lastFrame, cpuMs]);
      lastFrame = now;
      partsFrames++;
      gpuTimer?.poll(gpuMs);
      if (now - drawnAt < REFRESH_MS) return;
      publish(now);
    }
  };
}
