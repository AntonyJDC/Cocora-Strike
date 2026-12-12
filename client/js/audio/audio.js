// client/js/audio/audio.js
// Sintetizador Web Audio API en tiempo real (cero archivos externos):
// - Planificador lookahead sobre reloj de hardware (AudioContext.currentTime) sin jitter de setInterval
// - Gestor de polifonía con límite estricto de 24 voces (robo de la voz más lejana/antigua)
// - Offset aleatorio en noiseBuffer y micro-variación de pitch para eliminar efecto metralleta robótico
// - Espacialización direccional (StereoPannerNode / PannerNode) relativa a la cámara del jugador
// - Sonidos grabados (armas, explosiones, agua, ambiente y avión) desde sampleBank.js; el sintetizador queda de respaldo

import { assetUrl } from '../core/assetUrl.js';
import { sampleBankMethods, LOW_PRIORITY } from './sampleBank.js';
import { sfxMethods } from './sfxEngine.js';
import { SFX_MIX, NO_PIN_EXPLOSIVES, INTERACT_SOUNDS, INTERACT_HEAR_M } from './sfxRegistry.js';
import { interactCues } from '../player/interactTimeline.js';
import { SUPPRESSED_MAX_HEAR } from '../../../shared/suppressor.js';
import { vehicleBase } from '../../../shared/vehicles.js';
import {
  chooseShotSample, compressorMakeupGain, buildRoomImpulse, shouldChokeTail, WEAPON_BUS_COMPRESSOR, MASTER_LIMITER,
  SHOT_VOLUME, SHOT_BUS_GAIN, SHOT_PITCH_JITTER, OWN_ROOM_SEND, TAIL_CHOKE_TAU_S
} from './shotMix.js';

/** Volumen de la música del lobby (en partida queda en 0). */
const MUSIC_VOLUME = 0.3;
// Tema del lobby: «Epic Boss Battle» de Juhani Junkala (CC0, bucle perfecto). Ver assets/sounds/CREDITOS.md
const MUSIC_TRACK_URL = assetUrl('/assets/sounds/music/epic_boss_battle.ogg');

/**
 * Prioridad de voz en el pool: al llenarse se roba primero la de menor prioridad (y dentro de ella la más
 * lejana/antigua). Los sonidos del propio jugador (pasos, salto, paracaídas, recogida) nunca ceden ante disparos
 * o ambiente lejano de bots.
 */
export const VOICE_PRIORITY = Object.freeze({ FAR: 0, NORMAL: 1, LOCAL: 2 });
/** Más allá de esta distancia un sonido se considera de fondo (prioridad FAR). */
const FAR_VOICE_DIST = 60;
/** Fundido al robar una voz (evita el "pop" de cortar la envolvente en seco). */
const STEAL_FADE_SEC = 0.012;


/** Arma del juego -> receta de disparo del banco sintetizado (los fusiles de asalto usan la de fusil). */

const DEFAULT_AUDIO_CFG = {
  maxVoices: 24,
  lookaheadIntervalMs: 40,
  scheduleAheadTimeSec: 0.12,
  noiseBufferDurationSec: 1.6,
  spatialNearRefDist: 1.8,
  maxPanAbs: 0.94
};

const BANDAGE_RUSTLE_OFFSETS_SEC = [0, 0.44, 0.90, 1.38];
const GLASS_CHIME_FREQS = [2450, 3180, 3890];
const PICKUP_BASE_HZ = 880;
const RELOAD_OFFSETS = [0, 0.14];
const VICTORY_NOTES = [523.25, 659.25, 783.99, 1046.5];

/**
 * Calcula el valor de paneo estéreo [-maxPanAbs, +maxPanAbs] respecto a la posición y orientación (yaw)
 * de la cámara del oyente en coordenadas del mundo (+Z adelante con yaw=0, -X derecha, +X izquierda).
 */
export function computeStereoPan(
  listenerX,
  listenerZ,
  listenerYaw,
  sourceX,
  sourceZ,
  nearRefDist = DEFAULT_AUDIO_CFG.spatialNearRefDist,
  maxPanAbs = DEFAULT_AUDIO_CFG.maxPanAbs
) {
  const dx = sourceX - listenerX;
  const dz = sourceZ - listenerZ;
  const dist = Math.hypot(dx, dz);
  if (!Number.isFinite(dist) || dist < 0.2) return 0;

  // Vector derecha de la cámara: forward = (sin(yaw), 0, cos(yaw)) => right = forward x up = (-cos(yaw), 0, sin(yaw))
  const rightX = -Math.cos(listenerYaw);
  const rightZ = Math.sin(listenerYaw);
  const rawPan = (dx * rightX + dz * rightZ) / dist;
  const nearScale = Math.min(1, dist / Math.max(0.1, nearRefDist));
  const pan = rawPan * nearScale;
  return Math.max(-maxPanAbs, Math.min(maxPanAbs, pan));
}

/** Categorías de efectos con volumen propio (además del general de efectos). */
/** Motores: a cuántos metros dejan de oírse y su carácter (tono en ralentí, marchas, subida y armónico). */
const VEHICLE_ENGINE_HEAR_M = 90;
const VEHICLE_ENGINE = {
  hummer: { idleHz: 38, gears: 4, gearSpan: 6, rise: 0.9, subRatio: 0.5, filterHz: 520, volume: 0.22 },
  moto: { idleHz: 72, gears: 5, gearSpan: 5.5, rise: 1.1, subRatio: 2, filterHz: 1400, volume: 0.16 },
  // Helicóptero: turbina aguda (sin marchas) y el golpeteo de las palas (chop) por modulación de amplitud
  helicopter: { idleHz: 180, gears: 1, gearSpan: 99, rise: 0.25, subRatio: 0.25, filterHz: 900, volume: 0.24, chopHz: 11 }
};
const HELI_HEAR_M = 260;

export const SFX_CATEGORIES = Object.freeze(['weapons', 'explosions', 'player', 'world', 'ui']);
const SFX_CATEGORY_METHODS = {
  weapons: ['playShot', 'playReload', 'playSelect', 'playThrow', 'playGrenadePin', 'playDetonatorClick', 'playBulletImpact', 'playBulletFlyby'],
  explosions: ['playExplosion', 'playSmokeGrenade', 'playMolotov', 'playGrenadeBounce'],
  player: ['playFootstep', 'playJump', 'playVault', 'playSlide', 'playFallImpact', 'playDamage', 'playStunRing',
    'playParachuteOpen', 'playParachuteClose', 'playBandagingStart', 'playHealAt', 'playSwimStroke', 'playDrowning', 'playSplash'],
  world: ['playDoorToggle', 'playDoorBreak', 'playGlassBreak', 'playGiftOpen', 'playAnimalAlert', 'playVehicleCrash', 'playSkid', 'playPedal',
    'playInteractSound', 'playInteractCues'],
  ui: ['playHitmarker', 'playPickup', 'playVictory']
};

// Lanzadores: sonido propio (cohete / explosión pequeña); las ametralladoras ya tienen grabación propia
const LAUNCHER_IDS = new Set(['rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco']);
// Superficies con pisada grabada (la chapa: bota real sobre piedra + lámina sintetizada, tools/sound/sfxSources.mjs)
const STEP_SURFACES = new Set(['grass', 'stone', 'wood', 'sand', 'water', 'metal']);

export class SoundEngine {
  constructor(config = DEFAULT_AUDIO_CFG) {
    this.cfg = { ...DEFAULT_AUDIO_CFG, ...config };
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.noiseBuffer = null;
    this.muted = false;
    // Volúmenes del menú de Ajustes (0..1), multiplican el nivel de fábrica de cada canal
    this.vol = { master: 1, music: 1, sfx: 1, ambience: 1 , ...Object.fromEntries(SFX_CATEGORIES.map((c) => [c, 1])) };
    /** Buses por categoría de efecto (armas, explosiones…), todos colgando de sfxGain */
    this.catGains = {};
    /** Categoría del sonido que se está reproduciendo (la pone el envoltorio de cada play*) */
    this._cat = null;

    // Estado del planificador lookahead de música ambiental
    this.musicWanted = true; // el juego arranca en el menú/lobby

    // Registro de polifonía activa (tope estricto de 24 voces)
    this.activeVoices = [];
    this.activeBandageVoices = [];

    // Estado espacial del oyente (cámara local)
    this.listenerX = 0;
    this.listenerY = 0;
    this.listenerZ = 0;
    this.listenerYaw = 0;

    // Banco sintetizado (recetas de CocoraStrikeUnity): nombre -> AudioBuffer[]; se llena en ratos libres
    // Ambiente del valle: viento, río, grillos y pájaros
    this.ambient = null;
  }

  init(customCtx = null) {
    if (this.ctx) {
      this.ensureRunning();
      return;
    }

    if (customCtx) {
      this.ctx = customCtx;
    } else {
      const g = typeof window !== 'undefined' ? window : globalThis;
      const AudioCtx = g.AudioContext || g.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    }

    this._installAutoResume();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.75 * this.vol.master;
    // Limitador suave al final: nada pasa de ~-1 dBFS aunque coincidan explosiones y ráfagas
    this.masterGain.connect(this._dynamics(MASTER_LIMITER, this.ctx.destination));

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = 0.85 * this.vol.sfx;
    this.sfxGain.connect(this.masterGain);
    for (const c of SFX_CATEGORIES) {
      const g = this.ctx.createGain();
      g.gain.value = this.vol[c] ?? 1;
      g.connect(this._sfxOut());
      this.catGains[c] = g;
    }
    // Bus de disparos: compresor (une los tiros y contiene ráfagas y tiroteos) y la ganancia que recupera el nivel,
    // hacia el bus de armas (su volumen del menú). Recargas y selección no pasan por él.
    this._shotBus = this.ctx.createGain();
    this._shotComp = this._dynamics(WEAPON_BUS_COMPRESSOR, this.catGains.weapons, SHOT_BUS_GAIN);
    this._shotBus.connect(this._shotComp);
    // Bus de explosiones con su compresor suave (sfxEngine.js)
    this._initSfxBuses();

    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = this.musicWanted ? MUSIC_VOLUME * this.vol.music : 0;
    this.musicGain.connect(this.masterGain);

    // Bus de ambiente (bosque, río, motor del avión): independiente de la música
    this.ambienceGain = this.ctx.createGain();
    this.ambienceGain.gain.value = 0.9 * this.vol.ambience;
    this.ambienceGain.connect(this.masterGain);

    const sampleRate = this.ctx.sampleRate || 44100;
    const length = Math.floor(sampleRate * this.cfg.noiseBufferDurationSec);
    this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    if (this.musicWanted) this.startAmbientMusic();
    // Las muestras grabadas cargan en segundo plano; mientras tanto suena el sintetizador
    this.loadSampleBank().catch(() => {});
  }

  /**
   * DynamicsCompressorNode -> ganancia 1/makeup -> destino. Devuelve la entrada (o el destino, sin soporte). El nodo
   * sube por su cuenta todo lo que pasa por él (makeup de la especificación): la ganancia detrás lo deshace para que
   * solo actúe sobre los picos.
   */
  _dynamics(settings, destination, postGain = 1) {
    if (typeof this.ctx.createDynamicsCompressor !== 'function') {
      // Sin compresor: al menos la ganancia de después (el nivel de los disparos no cambia)
      if (postGain === 1) return destination;
      const g = this.ctx.createGain();
      g.gain.value = postGain;
      g.connect(destination);
      return g;
    }
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = settings.threshold;
    comp.knee.value = settings.knee;
    comp.ratio.value = settings.ratio;
    comp.attack.value = settings.attack;
    comp.release.value = settings.release;
    const trim = this.ctx.createGain();
    trim.gain.value = postGain / compressorMakeupGain(settings);
    comp.connect(trim);
    trim.connect(destination);
    comp._trim = trim; // para medir la mezcla sin compresor (tools/sound/compare_weapon_sounds.mjs)
    return comp;
  }

  /**
   * Bus del disparo propio (primera persona): la toma es mono; una sala corta estéreo compartida (un solo
   * ConvolverNode para todos los disparos) le da amplitud y cuerpo sin el peine de mezclar retardos. Se crea al primer
   * disparo propio.
   */
  _ownShotBus() {
    if (this._ownBus) return this._ownBus;
    const bus = this.ctx.createGain();
    const out = this._shotBus || this.catGains.weapons || this.sfxGain;
    bus.connect(out);
    if (typeof this.ctx.createConvolver === 'function') {
      try {
        const rate = this.ctx.sampleRate || 48000;
        const [l, r] = buildRoomImpulse(rate, 0.4, 7);
        const ir = this.ctx.createBuffer(2, l.length, rate);
        ir.getChannelData(0).set(l);
        ir.getChannelData(1).set(r);
        const room = this.ctx.createConvolver();
        room.normalize = false;
        room.buffer = ir;
        const send = this.ctx.createGain();
        send.gain.value = OWN_ROOM_SEND;
        bus.connect(room);
        room.connect(send);
        send.connect(out);
      } catch {
        // sin sala: el disparo propio suena seco, en mono
      }
    }
    this._ownBus = bus;
    return bus;
  }

  /**
   * Reanuda el contexto si el navegador lo dejó en 'suspended' (autoplay, pestaña en segundo plano) o
   * 'interrupted' (Safari/iOS tras una llamada o al bloquear). El reloj currentTime se congela mientras está
   * suspendido, así que la cola del planificador sigue siendo válida al reanudar.
   */
  ensureRunning() {
    const ctx = this.ctx;
    if (!ctx || typeof ctx.resume !== 'function') return;
    if (ctx.state !== 'suspended' && ctx.state !== 'interrupted') return;
    try {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Sin gesto del usuario el navegador puede negarse: se reintenta en la siguiente interacción
    }
  }

  /** Escucha cualquier interacción (y el regreso a la pestaña) para reanudar el audio automáticamente. */
  _installAutoResume() {
    if (this._autoResumeInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    this._autoResumeInstalled = true;
    const kick = () => this.ensureRunning();
    const opts = { capture: true, passive: true };
    for (const type of ['pointerdown', 'mousedown', 'keydown', 'touchstart']) {
      window.addEventListener(type, kick, opts);
    }
    window.addEventListener('focus', kick);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) kick();
      });
    }
    // Si el sistema suspende el contexto con la pestaña visible, se intenta reanudar en cuanto se pueda
    if (this.ctx && 'onstatechange' in this.ctx) {
      this.ctx.onstatechange = () => {
        if (typeof document === 'undefined' || !document.hidden) kick();
      };
    }
  }

  /**
   * Música solo en el lobby: en partida se apaga con un fundido corto y deja oír el ambiente, las armas y el avión.
   * @param {boolean} on
   */
  setMusicEnabled(on) {
    this.musicWanted = Boolean(on);
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;
    const g = this.musicGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (on) {
      this.startAmbientMusic();
      g.linearRampToValueAtTime(MUSIC_VOLUME * this.vol.music, now + 1.2);
    } else {
      g.linearRampToValueAtTime(0, now + 1.0);
      clearTimeout(this._musicStopTimer);
      this._musicStopTimer = setTimeout(() => {
        if (!this.musicWanted) this.stopAmbientMusic();
      }, 1100);
    }
  }

  dispose() {
    this.stopAmbientMusic();
    this.stopBandaging();
    this.activeVoices.length = 0;
  }

  updateListener(x, y, z, yaw) {
    if (Number.isFinite(x)) this.listenerX = x;
    if (Number.isFinite(y)) this.listenerY = y;
    if (Number.isFinite(z)) this.listenerZ = z;
    if (Number.isFinite(yaw)) this.listenerYaw = yaw;
  }

  toggleMute() {
    this.init();
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.75 * this.vol.master, this.ctx.currentTime, 0.03);
    }
    return this.muted;
  }

  /** Volúmenes del menú de Ajustes: { master, music, sfx, ambience } entre 0 y 1. */
  setVolumes({ master = 1, music = 1, sfx = 1, ambience = 1, ...cats } = {}) {
    this.vol = { master, music, sfx, ambience };
    for (const c of SFX_CATEGORIES) this.vol[c] = Number.isFinite(cats[c]) ? cats[c] : 1;
    if (!this.ctx || !this.masterGain) return;
    const t = this.ctx.currentTime;
    for (const c of SFX_CATEGORIES) this.catGains[c]?.gain.setTargetAtTime(this.vol[c], t, 0.03);
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.75 * master, t, 0.03);
    this.sfxGain.gain.setTargetAtTime(0.85 * sfx, t, 0.03);
    this.ambienceGain?.gain.setTargetAtTime(0.9 * ambience, t, 0.03);
    if (this.musicWanted) {
      this.musicGain.gain.cancelScheduledValues(t);
      this.musicGain.gain.setTargetAtTime(MUSIC_VOLUME * music, t, 0.05);
    }
  }

  // ==================== MÚSICA DEL LOBBY ====================

  /** Música del lobby: el tema épico grabado, en bucle sin cortes (se descarga la primera vez que hace falta). */
  startAmbientMusic() {
    // Fuera del navegador (pruebas) no hay de dónde descargar el tema
    if (this._musicSrc || !this.ctx || typeof location === 'undefined') return;
    this._musicBufferPromise ??= fetch(MUSIC_TRACK_URL, LOW_PRIORITY)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
      .then((data) => this.ctx.decodeAudioData(data))
      .catch((err) => {
        console.warn('[audio] no se pudo cargar la música del lobby:', err?.message || err);
        this._musicBufferPromise = null;
        return null;
      });
    const token = (this._musicToken = (this._musicToken || 0) + 1);
    this._musicBufferPromise.then((buffer) => {
      // Mientras cargaba pudo empezar la partida (o volver a pedirse): solo suena la última petición vigente
      if (!buffer || !this.musicWanted || this._musicSrc || token !== this._musicToken) return;
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(this.musicGain);
      src.start();
      this._musicSrc = src;
    });
  }

  /**
   * Para el tema y suelta su audio decodificado: 123 s en estéreo float32 son unas 47 MB que en partida no suenan
   * (auditoría A6). Al volver a la sala se vuelve a pedir (sale de la caché HTTP) y a decodificar fuera del hilo principal.
   */
  stopAmbientMusic() {
    this._musicToken = (this._musicToken || 0) + 1;
    if (this._musicSrc) {
      try {
        this._musicSrc.stop();
      } catch {}
      this._musicSrc.disconnect();
      this._musicSrc = null;
    }
    this._musicBufferPromise = null;
  }

  // ==================== GESTOR DE VOCES (TOPE 24) Y ESPACIALIZACIÓN ====================

  _pruneFinishedVoices(now) {
    const list = this.activeVoices;
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (!v.ended && v.endTime > now) {
        list[write++] = v;
      }
    }
    list.length = write;
  }

  /**
   * Registra una voz en el pool (tope estricto cfg.maxVoices). Si está lleno roba la de menor prioridad y,
   * dentro de ella, la más lejana y luego la más antigua. Una voz nueva de menor prioridad que todas las activas
   * no roba a nadie: se reproduce muda y se libera sola (así un tiroteo de bots nunca tapa los pasos propios).
   * @param {number|null} [priority] VOICE_PRIORITY; por defecto NORMAL, o FAR si suena lejos
   */
  _acquireVoiceSlot(source, gainNode, startTime, endTime, distance = 0, priority = null) {
    if (!this.ctx) return null;
    const now = this.ctx.currentTime;
    this._pruneFinishedVoices(now);
    const prio = priority ?? (distance > FAR_VOICE_DIST ? VOICE_PRIORITY.FAR : VOICE_PRIORITY.NORMAL);

    const entry = {
      source,
      gainNode,
      startTime,
      endTime,
      distance,
      priority: prio,
      ended: false
    };
    if (source && 'onended' in source) {
      // Al terminar se desconecta el grafo (fuente -> filtros -> ganancia) para no dejar nodos huérfanos
      source.onended = () => {
        entry.ended = true;
        try {
          source.disconnect?.();
          gainNode?.disconnect?.();
        } catch {
          // ya desconectado
        }
      };
    }

    const maxVoices = this.cfg.maxVoices;
    if (this.activeVoices.length >= maxVoices) {
      let victimIdx = 0;
      for (let i = 1; i < this.activeVoices.length; i++) {
        const v = this.activeVoices[i];
        const b = this.activeVoices[victimIdx];
        if (v.priority !== b.priority) {
          if (v.priority < b.priority) victimIdx = i;
        } else if (
          v.distance > b.distance + 0.5 ||
          (Math.abs(v.distance - b.distance) <= 0.5 && v.startTime < b.startTime)
        ) {
          victimIdx = i;
        }
      }
      const victim = this.activeVoices[victimIdx];
      if (victim.priority > prio) {
        // Todas las voces activas importan más: la nueva suena muda y no entra al pool
        this._muteVoiceNode(gainNode, now);
        entry.ended = true;
        return entry;
      }
      this._silenceVoice(victim, now);
      const last = this.activeVoices.pop();
      if (victimIdx < this.activeVoices.length) {
        this.activeVoices[victimIdx] = last;
      }
    }

    this.activeVoices.push(entry);
    return entry;
  }

  _muteVoiceNode(gainNode, now) {
    const g = gainNode?.gain;
    if (!g) return;
    g.cancelScheduledValues?.(now);
    g.setValueAtTime(0, now);
  }

  /** Detiene una voz robada con un fundido muy corto (sin clic) y la deja liberarse sola. */
  _silenceVoice(voice, now) {
    if (!voice || voice.ended) return;
    voice.ended = true;
    try {
      const g = voice.gainNode?.gain;
      if (g) {
        const current = Number.isFinite(g.value) ? g.value : 0.0001;
        g.cancelScheduledValues?.(now);
        g.setValueAtTime(Math.max(0.0001, current), now);
        g.linearRampToValueAtTime(0, now + STEAL_FADE_SEC);
      }
      voice.source?.stop(Math.max(now + STEAL_FADE_SEC + 0.004, voice.startTime || 0));
    } catch {
      // Ignorar si el nodo ya había finalizado en el hilo de audio
    }
  }

  _pickRandomNoiseOffset(clipDurationSec) {
    if (!this.noiseBuffer) return 0;
    const maxOffset = Math.max(0, this.noiseBuffer.duration - clipDurationSec - 0.025);
    return maxOffset > 0 ? Math.random() * maxOffset : 0;
  }

  /**
   * Conecta un nodo de ganancia de efecto hacia sfxGain pasando por un StereoPannerNode
   * (o PannerNode de respaldo) cuando existe posición mundial de la fuente sonora.
   */
  /** Bus de salida del efecto en curso: el de su categoría (volumen propio) o el general de efectos. */
  _sfxOut() {
    return this._busOverride || (this._cat && this.catGains[this._cat]) || this.sfxGain;
  }

  _connectSpatialTarget(node, sourcePos = null) {
    if (!this.ctx || !sourcePos || !Number.isFinite(sourcePos.x) || !Number.isFinite(sourcePos.z)) {
      node.connect(this._sfxOut());
      return 0;
    }

    const pan = computeStereoPan(
      this.listenerX,
      this.listenerZ,
      this.listenerYaw,
      sourcePos.x,
      sourcePos.z,
      this.cfg.spatialNearRefDist,
      this.cfg.maxPanAbs
    );

    if (Math.abs(pan) < 0.01) {
      node.connect(this._sfxOut());
      return 0;
    }

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, this.ctx.currentTime);
      node.connect(panner);
      panner.connect(this._sfxOut());
      return pan;
    }

    if (typeof this.ctx.createPanner === 'function') {
      const panner = this.ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.setPosition(pan, 0, 1 - Math.abs(pan));
      node.connect(panner);
      panner.connect(this._sfxOut());
      return pan;
    }

    node.connect(this._sfxOut());
    return 0;
  }

  // ==================== EFECTOS DE COMBATE Y AMBIENTE ====================

  /**
   * Disparo de un arma. El propio (el llamador pasa distancia 0 y sin posición) suena con su toma de primera persona.
   * @param {boolean} [own] disparo del jugador local; por defecto se deduce de distancia 0 sin posición
   */
  playShot(weaponId = 'pistol', distance = 0, sourcePos = null, suppressed = false, own = distance === 0 && !sourcePos) {
    if (!this.ctx || this.muted) return;
    // Propio: corta la recarga en curso, vaina al suelo y bombeo/cerrojo (sfxEngine.js)
    if (own && weaponId !== 'fists') this._sfxOwnShot(weaponId);
    if (suppressed && weaponId !== 'fists' && !LAUNCHER_IDS.has(weaponId)) {
      this._playSuppressedShot(weaponId, distance, distance > 0.25 ? sourcePos : null, own);
      return;
    }
    const maxHear = weaponId === 'sniper' ? 380 : 220;
    if (distance > maxHear) return;
    const atten = Math.max(0.04, 1 - distance / maxHear);
    const now = this.ctx.currentTime;
    // Ligera variación orgánica de tono (+/-4%) para evitar timbre idéntico en ráfagas automáticas
    const pitchJitter = 1 - SHOT_PITCH_JITTER + Math.random() * SHOT_PITCH_JITTER * 2;
    const spatialPos = distance > 0.25 ? sourcePos : null;

    if (this._playShotSample(weaponId, distance, spatialPos, maxHear, own)) return;
    if (LAUNCHER_IDS.has(weaponId)) {
      this._playLauncher(weaponId, distance, spatialPos);
      return;
    }

    if (weaponId === 'fists') {
      this.playFilteredNoise(0.11, 1450 * pitchJitter, 620, 0.28 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      return;
    }

    if (weaponId === 'shotgun') {
      this._playPunchOsc('sawtooth', 125 * pitchJitter, 28, 0.22, 0.58 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.24, 980 * pitchJitter, 220, 0.68 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      if (distance < 35) {
        // Pump de corredera programado directamente en el reloj de hardware (sin setTimeout)
        this.playFilteredNoise(0.06, 2600, 1400, 0.16 * atten, {
          when: now + 0.23,
          distance,
          sourcePos: spatialPos,
          playbackRate: 0.97 + Math.random() * 0.06
        });
      }
      return;
    }

    if (weaponId === 'smg') {
      this._playPunchOsc('triangle', 275 * pitchJitter, 68, 0.065, 0.34 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.07, 2600 * pitchJitter, 780, 0.38 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      return;
    }

    if (weaponId === 'sniper') {
      this._playPunchOsc('sawtooth', 155 * pitchJitter, 24, 0.34, 0.65 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.38, 2800 * pitchJitter, 190, 0.72 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      const echoOsc = this.ctx.createOscillator();
      const echoGain = this.ctx.createGain();
      echoOsc.type = 'sine';
      echoOsc.frequency.setValueAtTime(95, now + 0.16);
      echoOsc.frequency.exponentialRampToValueAtTime(34, now + 0.55);
      echoGain.gain.setValueAtTime(0.22 * atten, now + 0.16);
      echoGain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
      echoOsc.connect(echoGain);
      this._connectSpatialTarget(echoGain, spatialPos);
      this._acquireVoiceSlot(echoOsc, echoGain, now + 0.16, now + 0.58, distance);
      echoOsc.start(now + 0.16);
      echoOsc.stop(now + 0.58);
      return;
    }

    if (weaponId === 'revolver') {
      this._playPunchOsc('sawtooth', 168 * pitchJitter, 34, 0.19, 0.54 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.20, 1850 * pitchJitter, 310, 0.60 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      return;
    }

    if (weaponId === 'assault_rifle') {
      this._playPunchOsc('sawtooth', 215 * pitchJitter, 52, 0.10, 0.43 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.11, 2150 * pitchJitter, 520, 0.48 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      return;
    }

    if (weaponId === 'rifle') {
      this._playPunchOsc('sawtooth', 175 * pitchJitter, 42, 0.12, 0.46 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos
      });
      this.playFilteredNoise(0.13, 1650 * pitchJitter, 440, 0.52 * atten, {
        when: now,
        distance,
        sourcePos: spatialPos,
        playbackRate: pitchJitter
      });
      return;
    }

    this._playPunchOsc('triangle', 225 * pitchJitter, 52, 0.085, 0.40 * atten, {
      when: now,
      distance,
      sourcePos: spatialPos
    });
    this.playFilteredNoise(0.09, 2300 * pitchJitter, 560, 0.44 * atten, {
      when: now,
      distance,
      sourcePos: spatialPos,
      playbackRate: pitchJitter
    });
  }

  _playPunchOsc(type, startFreq, endFreq, duration, volume, opts = null) {
    if (!this.ctx) return null;
    const when = opts?.when ?? this.ctx.currentTime;
    const distance = opts?.distance ?? 0;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, when);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), when + duration);
    this._shapeEnvelope(g.gain, when, opts?.attack || 0, volume, duration + 0.01);
    osc.connect(g);
    this._connectSpatialTarget(g, opts?.sourcePos || null);
    const voice = this._acquireVoiceSlot(osc, g, when, when + duration + 0.02, distance, opts?.priority ?? null);
    osc.start(when);
    osc.stop(when + duration + 0.02);
    return voice;
  }

  playFilteredNoise(duration, startFreq, endFreq, volume, opts = null) {
    if (!this.ctx || !this.noiseBuffer) return null;
    const when = opts?.when ?? this.ctx.currentTime;
    const distance = opts?.distance ?? 0;
    const playbackRate = opts?.playbackRate ?? (0.95 + Math.random() * 0.10);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    if (src.playbackRate) {
      src.playbackRate.value = playbackRate;
    }

    const filter = this.ctx.createBiquadFilter();
    filter.type = opts?.filterType || 'bandpass';
    filter.Q.value = opts?.q ?? 1.2;
    filter.frequency.setValueAtTime(startFreq, when);
    filter.frequency.exponentialRampToValueAtTime(Math.max(70, endFreq), when + duration);

    const g = this.ctx.createGain();
    this._shapeEnvelope(g.gain, when, opts?.attack || 0, volume, duration);

    src.connect(filter);
    filter.connect(g);
    this._connectSpatialTarget(g, opts?.sourcePos || null);

    const clipDur = duration + 0.02;
    const randomOffset = this._pickRandomNoiseOffset(clipDur * playbackRate);
    const voice = this._acquireVoiceSlot(src, g, when, when + clipDur, distance, opts?.priority ?? null);
    src.start(when, randomOffset, clipDur);
    return voice;
  }

  /** Envolvente: ataque lineal opcional (sin clic) y caída exponencial hasta el final. */
  _shapeEnvelope(param, when, attack, volume, total) {
    const peak = Math.max(0.001, volume);
    if (attack > 0) {
      param.setValueAtTime(0.0001, when);
      param.linearRampToValueAtTime(peak, when + attack);
    } else {
      param.setValueAtTime(peak, when);
    }
    param.exponentialRampToValueAtTime(0.001, when + Math.max(total, attack + 0.005));
  }

  /** Variación sutil de tono por evento (±amount) para que ningún efecto suene idéntico dos veces. */
  _vary(amount = 0.06) {
    return 1 - amount + Math.random() * amount * 2;
  }

  // Sonido rítmico de vendaje / botiquín programado en AudioContext.currentTime (cancelable sin setTimeout)
  playBandagingStart(itemType = 'medkit', durationMs = 2000) {
    this.stopBandaging();
    if (!this.ctx || this.muted) return;
    this.cancelReload(); // curarse deja el arma: la recarga se corta
    // Venda (tela y cinta) o botiquín (cremallera, tela, cinta, inyector) en secuencia (sfxEngine.js)
    if (this._sfxHeal(itemType, durationMs)) return;

    const now = this.ctx.currentTime;
    if (this.hasSample('cloth')) {
      // Roce de tela grabado al ritmo del vendaje
      for (let i = 0; i < BANDAGE_RUSTLE_OFFSETS_SEC.length; i++) {
        this.playSample('cloth', { volume: 0.4, when: now + BANDAGE_RUSTLE_OFFSETS_SEC[i], jitter: 0.1, priority: VOICE_PRIORITY.LOCAL });
      }
      return;
    }
    for (let i = 0; i < BANDAGE_RUSTLE_OFFSETS_SEC.length; i++) {
      const when = now + BANDAGE_RUSTLE_OFFSETS_SEC[i];
      const v1 = this.playFilteredNoise(0.24, 2100, 950, 0.20, { when, distance: 0 });
      const v2 = this._playPunchOsc('sine', 380, 510, 0.09, 0.08, { when, distance: 0 });
      if (v1) this.activeBandageVoices.push(v1);
      if (v2) this.activeBandageVoices.push(v2);
    }
  }

  stopBandaging() {
    const now = this.ctx ? this.ctx.currentTime : 0;
    while (this.activeBandageVoices.length > 0) {
      const v = this.activeBandageVoices.pop();
      this._silenceVoice(v, now);
    }
  }

  // Sonido contundente de impacto contra el suelo por caída de altura (>4.5m)
  playFallImpact(damage = 25) {
    if (!this.ctx || this.muted) return;
    const scale = Math.min(1.3, 0.65 + damage / 90);
    // Cuerpo que cae contra el suelo y roce de ropa (grabados); sin muestras, golpe sintetizado
    if (this.playSample('body_fall', { volume: Math.min(1, 0.75 * scale), jitter: 0.05, priority: VOICE_PRIORITY.LOCAL })) {
      this.playSample('cloth', { volume: 0.4, pitch: 0.9, priority: VOICE_PRIORITY.LOCAL });
      return;
    }
    this._playPunchOsc('sine', 98, 22, 0.28, 0.58 * scale);
    this._playPunchOsc('triangle', 160, 36, 0.20, 0.38 * scale);
    this.playFilteredNoise(0.22, 720, 160, 0.52 * scale);
  }

  /**
   * Paso del jugador local según el material bajo los pies (ver shared/footstepSurface.js).
   * Correr: más fuerte, algo más brillante y con un roce extra de suela.
   * @param {string|boolean} surface 'grass' | 'stone' | 'wood' | 'metal' | 'sand' | 'water' (true = agua, por compatibilidad)
   * @param {boolean} isSprinting
   */
  playFootstep(surface = 'grass', isSprinting = false) {
    if (!this.ctx || this.muted) return;
    const mat = surface === true ? 'water' : surface === false || !surface ? 'grass' : surface;
    const t = this.ctx.currentTime;
    const p = this._vary(0.07);
    const v = (isSprinting ? 1.35 : 1) * (0.85 + Math.random() * 0.15);
    const bright = isSprinting ? 1.12 : 1;
    const local = (attack, extra = null) => ({ when: t, priority: VOICE_PRIORITY.LOCAL, attack, ...extra });
    this._groundSurface = mat; // las vainas del disparo propio caen sobre lo que se pisa

    // Pisada grabada según el material
    const stepSample = `step_${STEP_SURFACES.has(mat) ? mat : 'grass'}`;
    if (this.playSample(stepSample, { volume: (isSprinting ? SFX_MIX.stepSprint : SFX_MIX.stepWalk) * v, pitch: isSprinting ? 1.06 : 1, jitter: 0.08, priority: VOICE_PRIORITY.LOCAL })) {
      return;
    }

    switch (mat) {
      case 'stone':
        // Concreto/empedrado/interior: transiente duro de tacón + cuerpo medio corto
        this.playFilteredNoise(0.028, 3400 * p * bright, 2600, 0.11 * v, local(0.001, { filterType: 'highpass', q: 0.7 }));
        this.playFilteredNoise(0.05, 1500 * p * bright, 700, 0.08 * v, local(0.002, { q: 1.6 }));
        this._playPunchOsc('sine', 125 * p, 70, 0.045, 0.07 * v, local(0.002));
        break;
      case 'wood':
        // Madera: golpe hueco resonante (tablas) con un armónico y algo de crujido
        this._playPunchOsc('sine', 205 * p, 150 * p, 0.08, 0.12 * v, local(0.002));
        this._playPunchOsc('triangle', 410 * p, 300 * p, 0.045, 0.04 * v, local(0.002));
        this.playFilteredNoise(0.05, 1200 * p * bright, 600, 0.06 * v, local(0.003, { q: 2.2 }));
        break;
      case 'metal':
        // Lámina/techo de zinc: chasquido agudo y dos parciales inarmónicos que vibran un instante
        this.playFilteredNoise(0.03, 3800 * p, 3000, 0.1 * v, local(0.001, { filterType: 'highpass', q: 0.8 }));
        this._playPunchOsc('sine', 840 * p, 790 * p, 0.16, 0.035 * v, local(0.002));
        this._playPunchOsc('sine', 1290 * p, 1220 * p, 0.12, 0.025 * v, local(0.002));
        this._playPunchOsc('sine', 140 * p, 90, 0.06, 0.08 * v, local(0.002));
        break;
      case 'sand':
        // Arena/grava: pisada blanda y granulada, sin golpe grave marcado
        this.playFilteredNoise(0.09, 650 * p * bright, 300, 0.1 * v, local(0.008, { q: 0.6 }));
        this.playFilteredNoise(0.06, 4600 * p, 3600, 0.03 * v, local(0.005, { filterType: 'highpass', q: 0.5 }));
        break;
      case 'water':
        // Charco/orilla: salpicadura con burbuja ascendente ("plop")
        this.playFilteredNoise(0.12, 1900 * p * bright, 800, 0.15 * v, local(0.004, { q: 0.9 }));
        this._playPunchOsc('sine', 600 * p, 1100 * p, 0.05, 0.03 * v, local(0.004));
        break;
      default:
        // Pasto/tierra: crujido suave, roce de hojas y un golpe sordo
        this.playFilteredNoise(0.07, 900 * p * bright, 380, 0.11 * v, local(0.004, { q: 0.8 }));
        this.playFilteredNoise(0.05, 3200 * p, 2400, 0.03 * v, local(0.006, { q: 1.0 }));
        this._playPunchOsc('sine', 85 * p, 55, 0.05, 0.07 * v, local(0.003));
        break;
    }
    if (isSprinting && mat !== 'water') {
      // Roce de suela al impulsarse (solo al correr)
      this.playFilteredNoise(0.04, 2200 * p, 1500, 0.035, {
        when: t + 0.035,
        priority: VOICE_PRIORITY.LOCAL,
        attack: 0.004,
        q: 1.1
      });
    }
  }

  /**
   * Salto: golpe grave de empuje (barrido corto 138 -> 88 Hz) + roce de ropa/aire (paso-banda ascendente, ~140 ms).
   * @param {boolean} isSprinting
   */
  playJump(isSprinting = false) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const p = this._vary(0.07);
    const v = isSprinting ? 1.15 : 1;
    const local = (attack, extra = null) => ({ when: t, priority: VOICE_PRIORITY.LOCAL, attack, ...extra });
    // Impulso de los pies contra el suelo y roce de ropa (grabados)
    if (this.playSample('jump', { volume: 0.55 * v, jitter: 0.06, priority: VOICE_PRIORITY.LOCAL })) {
      this.playSample('cloth', { volume: 0.25 * v, pitch: 1.1, jitter: 0.08, priority: VOICE_PRIORITY.LOCAL });
      return;
    }
    this._playPunchOsc('sine', 138 * p, 88 * p, 0.09, 0.3 * v, local(0.004));
    this._playPunchOsc('triangle', 72 * p, 52, 0.07, 0.1 * v, local(0.004));
    this.playFilteredNoise(0.14, 1050 * p, 2500 * p, 0.12 * v, local(0.022, { q: 0.9 }));
    this.playFilteredNoise(0.03, 3300 * p, 2800, 0.05 * v, local(0.002, { filterType: 'highpass', q: 0.7 }));
  }

  /** Cambio de arma: doble clic mecánico (selector y encaje), sin tono musical. */
  playSelect() {
    if (!this.ctx || this.muted) return;
    if (this.playSample('weapon_select', { volume: 0.45, jitter: 0.06, priority: VOICE_PRIORITY.LOCAL })) return;
    const t = this.ctx.currentTime;
    const p = this._vary(0.05);
    const local = (when, extra = null) => ({ when, priority: VOICE_PRIORITY.LOCAL, attack: 0.001, ...extra });
    this.playFilteredNoise(0.03, 3600 * p, 2800, 0.14, local(t, { filterType: 'highpass', q: 0.8 }));
    this._playPunchOsc('square', 2300 * p, 1700, 0.018, 0.03, local(t));
    this.playFilteredNoise(0.04, 1900 * p, 1200, 0.12, local(t + 0.07, { q: 1.8 }));
    this._playPunchOsc('triangle', 900 * p, 620, 0.03, 0.04, local(t + 0.07));
  }

  playSplash(strength = 1) {
    if (!this.ctx || this.muted) return;
    const s = Math.max(0.4, Math.min(1.4, strength));
    if (this.playSample(s > 1 ? 'splash_big' : 'splash', { volume: 0.55 * s, jitter: 0.08, priority: VOICE_PRIORITY.LOCAL })) return;
    this.playFilteredNoise(0.42, 2400, 260, 0.34 * s);
    this._playPunchOsc('sine', 180, 60, 0.18, 0.16 * s);
  }

  playSwimStroke() {
    if (!this.ctx || this.muted) return;
    // Brazada: chapoteo corto, más agudo y suave que un chapuzón
    if (this.playSample('splash', { volume: 0.16, pitch: 1.3, jitter: 0.12, lowpass: 3200, priority: VOICE_PRIORITY.LOCAL })) return;
    this.playFilteredNoise(0.26, 1500, 520, 0.14);
  }

  playDrowning() {
    if (!this.ctx || this.muted) return;
    // La toma dura varios segundos: no se superpone si el daño por ahogo llega seguido
    const now = this.ctx.currentTime;
    if (this.hasSample('drowning')) {
      if (now - (this._lastDrownAt || -99) < 3.6) return;
      this._lastDrownAt = now;
      this.playSample('drowning', { volume: 0.45, jitter: 0.03, priority: VOICE_PRIORITY.LOCAL });
      return;
    }
    this._playPunchOsc('sine', 420, 140, 0.16, 0.12);
    this.playFilteredNoise(0.2, 700, 220, 0.16);
  }

  /**
   * Explosión (cañones del AC-130, y en el futuro granadas): crujido cercano o retumbo grave lejano.
   * @param {number} distance
   * @param {{x:number,y:number,z:number}|null} sourcePos
   */
  playExplosion(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    // Por tipo (sourcePos es el evento del servidor: type, kind, r), con retardo, eco y bus propio (sfxEngine.js)
    if (this._sfxExplosion(distance, sourcePos)) return;
    const pos = distance > 0.25 ? sourcePos : null;
    const far = distance > 140;
    if (this.playSample(far && this.hasSample('explosion_far') ? 'explosion_far' : 'explosion', {
      volume: far ? 1.0 : 0.85, distance, maxHear: 650, sourcePos: pos, jitter: 0.08
    })) return;
    const atten = Math.max(0.05, 1 - distance / 650);
    this._playPunchOsc('sine', 90, 24, 0.7, 0.7 * atten, { distance, sourcePos: pos });
    this.playFilteredNoise(0.9, 1800, 120, 0.6 * atten, { distance, sourcePos: pos });
  }

  /**
   * Disparo con muestra grabada: propia (primera persona, por la sala estéreo), cercana o lejana según la distancia
   * (ver chooseShotSample). Devuelve false si no hay muestra y se sintetiza.
   */
  _playShotSample(weaponId, distance, sourcePos, maxHear, own = false) {
    if (!this.samples) return false;
    if (weaponId === 'fists') {
      return this.playSample('melee_swing', { volume: 0.5, distance, maxHear: 40, sourcePos, jitter: 0.1 });
    }
    // Los lanzadores van por _playLauncher
    if (LAUNCHER_IDS.has(weaponId)) return false;
    const pick = chooseShotSample(weaponId, { distance, own, maxHear }, (n) => this.hasSample(n));
    if (!pick) return false;
    return this._playShotPick(weaponId, pick, distance, sourcePos, maxHear);
  }

  /**
   * Reproduce la muestra elegida por el bus de disparos y, en ráfaga, apaga la cola del disparo anterior del mismo
   * tirador; solo si el nuevo de verdad suena (si el pool lleno lo deja mudo, la cola anterior sigue entera).
   */
  _playShotPick(weaponId, pick, distance, sourcePos, maxHear) {
    this._lastSampleVoice = null;
    this._busOverride = this._shotBus || null;
    let ok;
    try {
      ok = this.playSample(pick.name, {
        volume: SHOT_VOLUME,
        distance,
        maxHear,
        sourcePos,
        pitch: pick.pitch,
        jitter: pick.jitter,
        lowpass: pick.lowpass,
        output: pick.own ? this._ownShotBus() : null
      });
    } finally {
      this._busOverride = null;
    }
    const v = this._lastSampleVoice;
    if (v && !v.ended) {
      this._chokeShotTail(weaponId, pick.own, sourcePos, v);
      v.shotWeapon = weaponId;
      v.shotOwn = pick.own;
      v.shotX = sourcePos ? sourcePos.x : NaN;
      v.shotZ = sourcePos ? sourcePos.z : NaN;
    }
    return ok;
  }

  /**
   * Ráfagas: la cola (1-2 s) de cada disparo se apilaba con las siguientes y llenaba el pool de voces. El disparo
   * nuevo funde en ~90 ms la del anterior del mismo arma y tirador; el último de la ráfaga conserva la suya entera.
   */
  _chokeShotTail(weaponId, own, sourcePos, except = null) {
    const now = this.ctx.currentTime;
    const x = sourcePos ? sourcePos.x : NaN;
    const z = sourcePos ? sourcePos.z : NaN;
    for (const v of this.activeVoices) {
      if (v === except || !shouldChokeTail(v, weaponId, own, x, z, now)) continue;
      v.choked = true;
      const g = v.gainNode?.gain;
      if (g) {
        g.cancelScheduledValues?.(now);
        g.setValueAtTime(g.value, now);
        g.setTargetAtTime(0, now + 0.015, TAIL_CHOKE_TAU_S);
      }
      const end = now + 0.015 + TAIL_CHOKE_TAU_S * 7;
      try {
        v.source?.stop(end);
      } catch {
        // ya detenida
      }
      v.endTime = Math.min(v.endTime, end);
    }
  }

  /**
   * Disparo con silenciador: muestras _sup / _sup_far hechas para eso (cuerpo apagado sin cambiar el tono, mecanismo
   * y, en las supersónicas, el chasquido de la bala), con el tono natural ±2 % y solo el filtro normal de distancia.
   * Se oye a SUPPRESSED_MAX_HEAR metros como mucho.
   */
  _playSuppressedShot(weaponId, distance, sourcePos, own = false) {
    const maxHear = weaponId === 'sniper' ? SUPPRESSED_MAX_HEAR * 1.3 : SUPPRESSED_MAX_HEAR;
    if (distance > maxHear) return;
    const pick = this.samples && chooseShotSample(weaponId, { distance, own, suppressed: true, maxHear }, (n) => this.hasSample(n));
    if (pick && this._playShotPick(weaponId, pick, distance, sourcePos, maxHear)) return;
    // Sin muestras (aún cargando): soplido sordo y clic del cerrojo sintetizados
    const atten = Math.max(0.05, 1 - distance / maxHear);
    const jitter = 0.98 + Math.random() * 0.04;
    const opts = { distance, sourcePos };
    this.playFilteredNoise(0.1, 1100 * jitter, 380, 0.34 * atten, { ...opts, playbackRate: jitter });
    if (distance < 25) this.playFilteredNoise(0.035, 4200 * jitter, 2600, 0.1 * atten, opts);
  }

  /** Disparo de lanzacohetes o mortero: golpe grave y soplido de gases. */
  _playLauncher(weaponId, distance, sourcePos) {
    if (this._sfxLaunch(weaponId, distance, sourcePos)) return;
    const rocket = weaponId === 'rocket_launcher' || weaponId === 'javelin';
    if (this.playSample(rocket ? 'rocket_launch' : 'blast_small', { volume: rocket ? 0.9 : 0.75, pitch: rocket ? 1 : 0.8, distance, maxHear: 300, sourcePos, jitter: 0.05 })) {
      return;
    }
    const atten = Math.max(0.05, 1 - distance / 300);
    const mortar = !rocket;
    this._playPunchOsc('sine', mortar ? 70 : 95, 30, mortar ? 0.45 : 0.3, 0.75 * atten, { distance, sourcePos });
    this.playFilteredNoise(mortar ? 0.35 : 0.8, mortar ? 900 : 2400, 180, 0.55 * atten, { distance, sourcePos });
  }

  // ==================== VEHÍCULOS ====================

  /**
   * Motor de un vehículo cercano: una voz continua por vehículo (diente de sierra + armónico, paso bajo), con el
   * tono de la marcha según la velocidad y la carga (acelerador), el volumen por distancia y paneo estéreo.
   * Se llama cada fotograma por vehículo con el motor en marcha; pruneVehicleEngines apaga los que dejaron de oírse.
   * @param {string} id
   * @param {'hummer' | 'moto' | 'helicopter'} type
   * @param {number} speed m/s (con signo)
   * @param {number} load 0..1 (acelerador / turbo)
   * @param {{ x: number, y: number, z: number }} pos
   */
  updateVehicleEngine(id, type, speed, load, pos, dt = null) {
    if (!this.ctx || !this.sfxGain) return;
    // Bucles de motor grabados (sintetizados por pulsos de escape) con frenadas; sin ellos, los osciladores de antes
    if (this._sfxEngine(id, type, speed, load, pos, dt)) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dist = Math.hypot(pos.x - this.listenerX, (pos.y || 0) - this.listenerY, pos.z - this.listenerZ);
    const near = Math.max(0, 1 - dist / (type === 'helicopter' ? HELI_HEAR_M : VEHICLE_ENGINE_HEAR_M));
    this.vehicleVoices ??= new Map();
    let v = this.vehicleVoices.get(id);
    if (!v) {
      if (near <= 0) return;
      const osc = ctx.createOscillator();
      const sub = ctx.createOscillator();
      osc.type = 'sawtooth';
      sub.type = type === 'moto' ? 'square' : 'triangle';
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 2.2;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const subGain = ctx.createGain();
      subGain.gain.value = type === 'moto' ? 0.35 : 0.8;
      osc.connect(filter);
      sub.connect(subGain);
      subGain.connect(filter);
      filter.connect(gain);
      const pan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (pan) {
        gain.connect(pan);
        pan.connect(this.catGains.world || this.sfxGain);
      } else gain.connect(this.catGains.world || this.sfxGain);
      osc.start(now);
      sub.start(now);
      // Golpeteo de las palas: un LFO suma y resta a la ganancia (el "wop-wop" sigue al régimen)
      let lfo = null;
      let lfoGain = null;
      if (type === 'helicopter') {
        lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfoGain = ctx.createGain();
        lfoGain.gain.value = 0;
        lfo.connect(lfoGain);
        lfoGain.connect(gain.gain);
        lfo.start(now);
      }
      v = { osc, sub, filter, gain, pan, type, seen: now, lfo, lfoGain };
      this.vehicleVoices.set(id, v);
    }
    v.seen = now;
    const cfg = VEHICLE_ENGINE[vehicleBase(type)] || VEHICLE_ENGINE.hummer;
    const s = Math.abs(speed);
    // Marchas: el tono sube dentro de cada una y cae un poco al cambiar
    const gear = Math.min(cfg.gears - 1, Math.floor(s / cfg.gearSpan));
    const inGear = Math.min(1, (s - gear * cfg.gearSpan) / cfg.gearSpan);
    const f = cfg.idleHz * (1 + gear * 0.18 + inGear * cfg.rise) * (1 + load * 0.12);
    v.osc.frequency.setTargetAtTime(f, now, 0.06);
    v.sub.frequency.setTargetAtTime(f * cfg.subRatio, now, 0.06);
    v.filter.frequency.setTargetAtTime(cfg.filterHz * (0.6 + 0.4 * near) * (1 + load * 0.8), now, 0.08);
    const level = near * near * cfg.volume * (0.55 + 0.3 * load + 0.15 * Math.min(1, s / 10));
    v.gain.gain.setTargetAtTime(this.muted ? 0 : level, now, 0.08);
    if (v.lfo) {
      // Para el helicóptero `load` es el régimen del rotor: el chop se acelera y se marca con él
      v.lfo.frequency.setTargetAtTime(2 + cfg.chopHz * load, now, 0.1);
      v.lfoGain.gain.setTargetAtTime(this.muted ? 0 : level * 0.85 * load, now, 0.1);
    }
    if (v.pan) {
      const p = computeStereoPan(this.listenerX, this.listenerZ, this.listenerYaw, pos.x, pos.z, this.cfg.spatialNearRefDist, this.cfg.maxPanAbs);
      v.pan.pan.setTargetAtTime(p, now, 0.05);
    }
  }

  /** Apaga los motores que no se actualizaron hace `maxAgeSec` (lejos, apagados, destruidos o fuera de la partida). */
  pruneVehicleEngines(maxAgeSec = 0.25) {
    this._sfxPruneEngines(maxAgeSec);
    if (!this.ctx || !this.vehicleVoices) return;
    const now = this.ctx.currentTime;
    for (const [id, v] of this.vehicleVoices) {
      if (now - v.seen <= maxAgeSec) continue;
      v.gain.gain.setTargetAtTime(0, now, 0.05);
      v.osc.stop(now + 0.3);
      v.sub.stop(now + 0.3);
      v.lfo?.stop(now + 0.3);
      this.vehicleVoices.delete(id);
    }
  }

  /** Choque de un vehículo: golpe grave, chapa y cristales según la fuerza (m/s perdidos). */
  playVehicleCrash(strength = 8, distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    const pos = distance > 0.25 ? sourcePos : null;
    if (this._sfxCrash(strength, distance, pos)) return;
    const k = Math.min(1, strength / 20);
    const atten = Math.max(0.05, 1 - distance / 160);
    this._playPunchOsc('sine', 70 + 30 * k, 28, 0.35 + 0.2 * k, (0.35 + 0.45 * k) * atten, { distance, sourcePos: pos });
    this.playFilteredNoise(0.45 + 0.3 * k, 2600, 300, (0.3 + 0.35 * k) * atten, { distance, sourcePos: pos, q: 0.8 });
    this.playFilteredNoise(0.25, 5200, 3600, 0.12 * k * atten, { distance, sourcePos: pos, q: 6 });
  }

  /** Derrape: chirrido de las llantas (ruido estrecho que baja de tono). */
  playSkid(intensity = 1, distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    const atten = Math.max(0.05, 1 - distance / 120);
    const pos = distance > 0.25 ? sourcePos : null;
    if (this._sfxSkid(intensity, distance, pos)) return;
    this.playFilteredNoise(0.38, 2100 * this._vary(0.08), 1500, 0.16 * Math.min(1, intensity) * atten, { distance, sourcePos: pos, q: 9, attack: 0.03 });
  }

  /** Bicicleta: el clic de la cadena y el pedal (cada vuelta de biela). */
  playPedal(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    const atten = Math.max(0, 1 - distance / 30);
    if (atten <= 0) return;
    const pos = distance > 0.25 ? sourcePos : null;
    this.playFilteredNoise(0.035, 4200 * this._vary(0.1), 3000, 0.09 * atten, { distance, sourcePos: pos, q: 4 });
  }

  /** Granada de humo: estallido sordo y siseo largo del humo. */
  playSmokeGrenade(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    const pos = distance > 0.25 ? sourcePos : null;
    const atten = Math.max(0.05, 1 - distance / 160);
    if (this.playSample('smoke_hiss', { volume: 0.55, distance, maxHear: 160, sourcePos: pos, jitter: 0.05 })) return;
    this._playPunchOsc('sine', 120, 60, 0.12, 0.35 * atten, { distance, sourcePos: pos });
    this.playFilteredNoise(3.2, 5200, 2600, 0.22 * atten, { distance, sourcePos: pos });
  }

  /** Molotov: vidrio que se rompe y llamarada. */
  playMolotov(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    this.playGlassBreak(distance, sourcePos);
    const pos = distance > 0.25 ? sourcePos : null;
    if (this.playSample('fire_burst', { volume: 0.8, distance, maxHear: 180, sourcePos: pos, jitter: 0.05 })) return;
    const atten = Math.max(0.05, 1 - distance / 180);
    this.playFilteredNoise(1.6, 700, 260, 0.5 * atten, { distance, sourcePos: pos });
  }

  /**
   * Silbido de la granada de mortero (o la pipeta del tatuco) que cae (tarea 18): tono que baja y crece durante los
   * `seconds` que le quedan, más el soplido del aire; se oye cerca del punto de caída.
   * @param {number} distance m del oyente al punto donde va a caer
   * @param {{x:number,y:number,z:number}} sourcePos punto de caída
   * @param {number} seconds lo que le falta para caer
   */
  playIncomingShell(distance, sourcePos, seconds) {
    if (!this.ctx || this.muted) return;
    const atten = Math.max(0, 1 - distance / 140);
    if (atten <= 0.02) return;
    const dur = Math.max(0.4, Math.min(2.2, seconds));
    this._playPunchOsc('sine', 1650, 620, dur, 0.09 * atten, { attack: dur * 0.75, distance, sourcePos });
    this.playFilteredNoise(dur, 2600, 900, 0.07 * atten, { attack: dur * 0.8, distance, sourcePos, q: 3 });
  }

  /** Pitidos del fijado del Javelin: 'seek' mientras fija, 'locked' fijado, 'denied' disparo sin fijar. */
  playLockTone(kind) {
    if (!this.ctx || this.muted) return;
    if (kind === 'locked') this._playPunchOsc('square', 1480, 1480, 0.06, 0.05, { priority: VOICE_PRIORITY.LOCAL });
    else if (kind === 'denied') this._playPunchOsc('square', 220, 180, 0.12, 0.06, { priority: VOICE_PRIORITY.LOCAL });
    else this._playPunchOsc('square', 880, 880, 0.05, 0.04, { priority: VOICE_PRIORITY.LOCAL });
  }

  /** Lanzar un explosivo: anilla/seguro y silbido del brazo. */
  /** Lanzamiento: seguro (si no se quitó ya al cocinar) y silbido del brazo. */
  playThrow({ pin = true, type = null } = {}) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    // C4, Claymore, molotov y bomba de tubo no tienen anilla
    if (pin && !NO_PIN_EXPLOSIVES.includes(type)) this.playGrenadePin(type);
    if (!this.playSample('throw_whoosh', { volume: 0.5, when: t + 0.12, jitter: 0.08, priority: VOICE_PRIORITY.LOCAL })) {
      this.playFilteredNoise(0.2, 900, 2400, 0.18, { when: t + 0.12 });
    }
  }

  /** Rebote de una granada contra el suelo o una pared. */
  playGrenadeBounce(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted) return;
    this.playSample('grenade_bounce', { volume: 0.45, distance, maxHear: 45, sourcePos: distance > 0.25 ? sourcePos : null, jitter: 0.1 });
  }

  /** Aturdido: pitido agudo en los oídos que se apaga (grabación de acúfeno tras una explosión). */
  playStunRing(ms = 3000) {
    if (!this.ctx || this.muted) return;
    if (this.playSample('stun_ring', { volume: 0.32, priority: VOICE_PRIORITY.LOCAL })) return;
    this._playPunchOsc('sine', 3400, 3150, Math.max(0.8, ms / 1000), 0.12);
  }

  playVault() {
    if (!this.ctx || this.muted) return;
    if (this.playSample('jump', { volume: 0.45, pitch: 0.92, jitter: 0.06, priority: VOICE_PRIORITY.LOCAL })) {
      this.playSample('cloth', { volume: 0.4, pitch: 0.95, jitter: 0.08, priority: VOICE_PRIORITY.LOCAL });
      return;
    }
    this.playFilteredNoise(0.16, 950, 420, 0.24);
    this._playPunchOsc('triangle', 165, 72, 0.11, 0.22);
  }

  playDoorToggle(isOpen = true, distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 55) return;
    if (this.playSample(isOpen ? 'door_open' : 'door_close', { volume: 0.7, distance, maxHear: 55, sourcePos, jitter: 0.06 })) return;
    const atten = Math.max(0.05, 1 - distance / 55);
    const opts = { distance, sourcePos };
    this._playPunchOsc('triangle', isOpen ? 190 : 250, isOpen ? 290 : 120, 0.14, 0.24 * atten, opts);
    this.playFilteredNoise(0.10, 820, 340, 0.18 * atten, opts);
  }

  /** Seguro de la granada al quitarlo (clic metálico corto). */
  playGrenadePin(type = null) {
    if (!this.ctx || this.muted) return;
    if (this._sfxPin(type)) return; // anilla y cuchara (sfxEngine.js); nada en C4, Claymore, molotov y bomba de tubo
    this._playPunchOsc('square', 2600, 1700, 0.045, 0.1, null);
    this._playPunchOsc('triangle', 900, 1400, 0.06, 0.08, { when: this.ctx.currentTime + 0.05 });
  }

  playDoorBreak(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 95) return;
    if (this.playSample('door_break', { volume: 0.95, distance, maxHear: 95, sourcePos, jitter: 0.06 })) return;
    const atten = Math.max(0.05, 1 - distance / 95);
    const opts = { distance, sourcePos };
    this._playPunchOsc('sawtooth', 145, 36, 0.26, 0.48 * atten, opts);
    this.playFilteredNoise(0.28, 1250, 220, 0.52 * atten, opts);
  }

  playGlassBreak(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 85) return;
    if (this.playSample('glass_break', { volume: 0.85, distance, maxHear: 85, sourcePos, jitter: 0.07 })) return;
    const atten = Math.max(0.05, 1 - distance / 85);
    const now = this.ctx.currentTime;
    this.playFilteredNoise(0.22, 5400, 1900, 0.36 * atten, { when: now, distance, sourcePos });
    for (let idx = 0; idx < GLASS_CHIME_FREQS.length; idx++) {
      const freq = GLASS_CHIME_FREQS[idx];
      const when = now + idx * 0.028;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, when);
      g.gain.setValueAtTime(0.16 * atten, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.11);
      osc.connect(g);
      this._connectSpatialTarget(g, sourcePos);
      this._acquireVoiceSlot(osc, g, when, when + 0.12, distance);
      osc.start(when);
      osc.stop(when + 0.12);
    }
  }

  /**
   * Un sonido de los gestos de las manos (sfxRegistry.INTERACT_SOUNDS): el propio (distance 0) o el de otro jugador
   * cerca. Sin la muestra, un roce de ruido filtrado.
   * @param {string} name
   * @param {number} [distance]
   * @param {{ x: number, y: number, z: number } | null} [sourcePos]
   * @param {number} [delay] s desde ahora
   */
  playInteractSound(name, distance = 0, sourcePos = null, delay = 0) {
    const layers = INTERACT_SOUNDS[name];
    if (!layers || !this.ctx || this.muted || distance > INTERACT_HEAR_M) return false;
    const now = this.ctx.currentTime + Math.max(0, delay);
    const local = distance <= 0.25;
    for (const l of layers) {
      const when = now + l.delay;
      if (l.beep) {
        this._playPunchOsc('sine', l.beep, l.beep, l.dur, l.gain * (local ? 1 : Math.max(0.05, 1 - distance / INTERACT_HEAR_M)), { when, distance, sourcePos: local ? null : sourcePos, priority: local ? VOICE_PRIORITY.LOCAL : null });
        continue;
      }
      const ok = this.playSample(l.sample, { volume: l.gain, pitch: l.pitch, distance, maxHear: INTERACT_HEAR_M, sourcePos: local ? null : sourcePos, when, jitter: 0.06, priority: local ? VOICE_PRIORITY.LOCAL : null });
      if (!ok) this.playFilteredNoise(0.08, 2200 * l.pitch, 900 * l.pitch, 0.12 * l.gain, { when, distance, sourcePos: local ? null : sourcePos });
    }
    return true;
  }

  /**
   * Los sonidos de un gesto entero, programados a su tiempo (tercera persona propia y los demás jugadores; la primera
   * persona los da fotograma a fotograma desde la animación: fpInteract onInteractCue).
   * @param {string} kind
   * @param {boolean} [push] puertas: empujar o tirar
   * @param {number} [distance]
   * @param {{ x: number, y: number, z: number } | null} [sourcePos]
   */
  playInteractCues(kind, push = true, distance = 0, sourcePos = null) {
    if (kind === 'flip') return this.playInteractSound('shove', distance, sourcePos);
    const list = interactCues(kind, push);
    for (let i = 0; i < list.length; i++) this.playInteractSound(list[i].name, distance, sourcePos, list[i].t);
    return list.length > 0;
  }

  /** Regalo abierto: papel que se rasga y un arpegio de campanitas (mayor, hacia arriba). */
  playGiftOpen(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 60) return;
    const atten = Math.max(0.05, 1 - distance / 60);
    const now = this.ctx.currentTime;
    this.playFilteredNoise(0.18, 3200, 1400, 0.22 * atten, { when: now, distance, sourcePos, filterType: 'bandpass', q: 0.8 });
    const notes = [1046.5, 1318.5, 1568, 2093];
    notes.forEach((freq, idx) => {
      const when = now + 0.12 + idx * 0.07;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, when);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(0.14 * atten, when + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.5);
      osc.connect(g);
      this._connectSpatialTarget(g, sourcePos);
      this._acquireVoiceSlot(osc, g, when, when + 0.52, distance);
      osc.start(when);
      osc.stop(when + 0.52);
    });
  }

  playSlide(distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 90) return;
    if (this.playSample('slide', { volume: 0.7, distance, maxHear: 90, sourcePos: distance > 0.25 ? sourcePos : null, jitter: 0.06 })) return;
    const atten = Math.max(0.08, 1 - distance / 90);
    const opts = { distance, sourcePos };
    this.playFilteredNoise(0.62, 1350, 320, 0.36 * atten, opts);
    this._playPunchOsc('triangle', 140, 52, 0.35, 0.18 * atten, opts);
  }

  playAnimalAlert(species = 'bear', distance = 0, sourcePos = null) {
    if (!this.ctx || this.muted || distance > 140) return;
    const bear = species === 'bear';
    if (this.playSample(bear ? 'animal_bear' : 'animal_jaguar', { volume: 0.9, pitch: bear ? 0.72 : 1.05, distance, maxHear: 140, sourcePos, jitter: 0.06 })) return;
    const atten = Math.max(0.08, 1 - distance / 140);
    const now = this.ctx.currentTime;
    const opts = { when: now, distance, sourcePos };

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (species === 'bear') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(135, now);
      osc.frequency.linearRampToValueAtTime(92, now + 0.22);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.55);
      this.playFilteredNoise(0.48, 420, 180, 0.32 * atten, opts);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.linearRampToValueAtTime(165, now + 0.16);
      osc.frequency.exponentialRampToValueAtTime(85, now + 0.42);
      this.playFilteredNoise(0.36, 950, 320, 0.34 * atten, opts);
    }

    g.gain.setValueAtTime(0.32 * atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    osc.connect(g);
    this._connectSpatialTarget(g, sourcePos);
    this._acquireVoiceSlot(osc, g, now, now + 0.56, distance);
    osc.start(now);
    osc.stop(now + 0.56);
  }

  /**
   * Apertura del paracaídas en dos fases (~550 ms): chasquido seco del arnés/tela y, enseguida, el golpe
   * profundo del aire inflando la vela (paso-bajo que barre de 180 a 950 Hz y cae suave) con un aleteo final.
   */
  /** Cerrar el paracaídas: tela que se suelta y el viento que vuelve a golpear. */
  playParachuteClose() {
    if (!this.ctx || this.muted) return;
    if (this.playSample('parachute_close', { volume: 0.6, pitch: 0.9, jitter: 0.05, priority: VOICE_PRIORITY.LOCAL })) return;
    this.playFilteredNoise(0.35, 1400, 500, 0.3, { priority: VOICE_PRIORITY.LOCAL });
  }

  playParachuteOpen() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const p = this._vary(0.06);
    const local = (when, attack, extra = null) => ({ when, attack, priority: VOICE_PRIORITY.LOCAL, ...extra });
    if (this.playSample('parachute_open', { volume: 0.75, jitter: 0.05, priority: VOICE_PRIORITY.LOCAL })) return;
    // Sin muestras: apertura sintetizada en dos fases
    // Fase 1: liberación (ruido paso-alto muy corto + tic del broche)
    this.playFilteredNoise(0.06, 2800 * p, 1900, 0.3, local(t, 0.002, { filterType: 'highpass', q: 0.8 }));
    this._playPunchOsc('square', 1500 * p, 600, 0.025, 0.04, local(t, 0.001));
    // Fase 2: la vela se llena de aire
    const t2 = t + 0.07;
    this.playFilteredNoise(0.46, 180 * p, 950 * p, 0.5, local(t2, 0.06, { filterType: 'lowpass', q: 0.9 }));
    this._playPunchOsc('sine', 78 * p, 44, 0.28, 0.22, local(t2 + 0.01, 0.03));
    this.playFilteredNoise(0.24, 720 * p, 380, 0.06, local(t2 + 0.2, 0.03, { q: 1.4 }));
  }

  playHitmarker(isHeadshot = false) {
    if (!this.ctx || this.muted) return;
    if (this.playSample(isHeadshot ? 'ui_headshot' : 'ui_hit', { volume: SFX_MIX.ui, jitter: 0.02, priority: VOICE_PRIORITY.LOCAL })) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isHeadshot ? 2150 : 1480, now);
    if (isHeadshot) osc.frequency.setValueAtTime(2650, now + 0.045);
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this._sfxOut());
    this._acquireVoiceSlot(osc, g, now, now + 0.12, 0);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  /** Recibir daño: quejido del jugador (grabado); sin muestras, golpe grave sintetizado. */
  playDamage() {
    if (!this.ctx || this.muted) return;
    if (this.playSample('hurt', { volume: 0.6, jitter: 0.04, priority: VOICE_PRIORITY.LOCAL })) return;
    this._playPunchOsc('sine', 125, 38, 0.18, 0.45);
  }

  /**
   * Recogida de objeto: clic metálico breve (~35 ms) y cierre del seguro, seguidos de una confirmación
   * armónica limpia y baja (dos parciales en quinta, ~880 y ~1320 Hz), sin sonar a arcade.
   */
  /** Golpe contra un escudo antidisturbios: «clonc» metálico (al romperse, un crujido más largo). */
  playShieldHit(broken = false) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const p = this._vary(0.08);
    const local = (when, attack, extra = null) => ({ when, attack, priority: VOICE_PRIORITY.LOCAL, ...extra });
    this.playFilteredNoise(0.05, 3200 * p, 2200, 0.22, local(t, 0.001, { q: 1.4 }));
    this._playPunchOsc('square', 620 * p, 540 * p, 0.09, 0.07, local(t, 0.001));
    this._playPunchOsc('triangle', 1480 * p, 1400 * p, 0.16, 0.05, local(t + 0.004, 0.002));
    if (broken) {
      this.playFilteredNoise(0.38, 1800, 500, 0.3, local(t + 0.05, 0.004, { q: 0.8 }));
      this._playPunchOsc('sawtooth', 300, 90, 0.3, 0.08, local(t + 0.05, 0.004));
    }
  }

  /** Marca (ping): dos notas cortas; la de enemigo, más aguda y urgente. */
  playPing(kind = 'go') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const local = (when, attack) => ({ when, attack, priority: VOICE_PRIORITY.LOCAL });
    const base = kind === 'enemy' ? 1320 : kind === 'loot' ? 990 : 880;
    this._playPunchOsc('sine', base, base, 0.12, 0.09, local(t, 0.004));
    this._playPunchOsc('sine', base * 1.5, base * 1.5, 0.1, 0.12, local(t + 0.085, 0.004));
    if (kind === 'enemy') this._playPunchOsc('triangle', base * 2, base * 2, 0.05, 0.06, local(t + 0.17, 0.003));
  }

  playPickup() {
    if (!this.ctx || this.muted) return;
    if (this.playSample('pickup', { volume: 0.55, jitter: 0.06, priority: VOICE_PRIORITY.LOCAL })) return;
    const t = this.ctx.currentTime;
    const p = this._vary(0.04);
    const local = (when, attack, extra = null) => ({ when, attack, priority: VOICE_PRIORITY.LOCAL, ...extra });
    this.playFilteredNoise(0.035, 4300 * p, 3400, 0.2, local(t, 0.001, { filterType: 'highpass', q: 0.9 }));
    this._playPunchOsc('triangle', 2500 * p, 1900, 0.03, 0.05, local(t, 0.001));
    this.playFilteredNoise(0.03, 2400 * p, 1700, 0.11, local(t + 0.05, 0.001, { q: 1.6 }));
    const base = PICKUP_BASE_HZ * p;
    this._playPunchOsc('sine', base, base * 0.995, 0.2, 0.07, local(t + 0.06, 0.006));
    this._playPunchOsc('sine', base * 1.5, base * 1.49, 0.16, 0.04, local(t + 0.065, 0.006));
  }

  /**
   * Recarga: con weaponId, sus piezas en los momentos del plan (shared/reloadPlan.js; sin plan, uno táctico); sin él,
   * el fin de la recarga (si la secuencia ya sonó no se repite el clic de cierre).
   * @param {string|null} [weaponId]
   * @param {object|null} [plan]
   */
  playReload(weaponId = null, plan = null) {
    if (!this.ctx || this.muted) return;
    // Piezas grabadas por fases (sfxEngine.js); sin ellas, el clic de cierre grabado o sintetizado
    if (this._sfxReload(weaponId, plan)) return;
    if (!weaponId && this.playSample('weapon_select', { volume: 0.35, pitch: 1.1, jitter: 0.04, priority: VOICE_PRIORITY.LOCAL })) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < RELOAD_OFFSETS.length; i++) {
      const when = now + RELOAD_OFFSETS[i];
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(i === 0 ? 440 : 620, when);
      g.gain.setValueAtTime(0.14, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
      osc.connect(g);
      g.connect(this._sfxOut());
      this._acquireVoiceSlot(osc, g, when, when + 0.05, 0);
      osc.start(when);
      osc.stop(when + 0.05);
    }
  }

  playVictory() {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < VICTORY_NOTES.length; i++) {
      const f = VICTORY_NOTES[i];
      const when = now + i * 0.09;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, when);
      g.gain.setValueAtTime(0.28, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.45);
      osc.connect(g);
      g.connect(this._sfxOut());
      this._acquireVoiceSlot(osc, g, when, when + 0.46, 0);
      osc.start(when);
      osc.stop(when + 0.46);
    }
  }
}

// Banco de sonidos grabados (playSample, bucles de ambiente y motor del avión) y efectos de todo lo que no es disparo
Object.assign(SoundEngine.prototype, sampleBankMethods, sfxMethods);

// Cada efecto suena por el bus de su categoría (volumen configurable en Ajustes → Audio). Un efecto llamado desde
// otro (p. ej. el vidrio del molotov) conserva la categoría del de fuera.
for (const [cat, methods] of Object.entries(SFX_CATEGORY_METHODS)) {
  for (const name of methods) {
    const orig = SoundEngine.prototype[name];
    if (typeof orig !== 'function') continue;
    SoundEngine.prototype[name] = function (...args) {
      if (this._cat) return orig.apply(this, args);
      this._cat = cat;
      try {
        return orig.apply(this, args);
      } finally {
        this._cat = null;
      }
    };
  }
}
