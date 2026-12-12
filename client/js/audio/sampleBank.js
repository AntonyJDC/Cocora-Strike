// client/js/audio/sampleBank.js
// Sonidos grabados (CC0 / CC-BY, ver client/assets/sounds/CREDITOS.md) sobre el motor Web Audio existente:
// - Banco de muestras con variantes (cada disparo/chapuzón elige una al azar y varía un poco el tono).
// - Bucles de ambiente (bosque, río) y de motor del avión con volumen y filtro dinámicos.
// Si una muestra no cargó, el método devuelve false y el SoundEngine usa su sonido sintetizado de siempre.
// Se mezcla en SoundEngine.prototype (usa this.ctx, this.sfxGain, this._acquireVoiceSlot...).

import { assetUrl } from '../core/assetUrl.js';
import { pickVariant } from './sfxRegistry.js';

const BASE = assetUrl('/assets/sounds/');
/**
 * Los ~300 sonidos bajan detrás de lo que hace falta para ver la sala: comparten con los modelos las 6 conexiones del
 * navegador y en un Wi-Fi lento los frenaban.
 */
export const LOW_PRIORITY = Object.freeze({ priority: /** @type {'low'} */ ('low') });

/**
 * Nombre lógico -> archivos (variantes). Solo se cargan los que existen; el resto queda sintetizado.
 * El catálogo exacto lo genera tools/build_sounds.py (ver client/assets/sounds/manifest.json).
 */
let _manifest = null;

/**
 * Bucles largos de ambiente y motor: se decodifican a 24 kHz en vez de la frecuencia del contexto (48 kHz). Son
 * sonidos de fondo sin agudos importantes y ocupan casi la mitad de la memoria del banco (el bosque, 45 s en
 * estéreo, pasaba de 17 MB); así el banco decodificado baja de ~48 a ~36 MB sin tocar armas ni impactos.
 * Lo mismo los disparos lejanos (_far, _sup_far): suenan desde 60 m (30 m silenciados), donde el aire y el filtro
 * de distancia ya se comieron lo de encima de 12 kHz. Igual las explosiones lejanas, el eco del valle y los bucles de
 * motor (tools/build_sfx.mjs ya los guarda a 24 kHz).
 */
export const LOW_RATE_SAMPLE = /^(amb_|plane_engine$|shot_\w+_far$|exp_(far|echo)$|veh_(hummer|moto|heli)_)/;
const LOW_RATE_HZ = 24000;
/**
 * Explosiones cercanas, lanzadores, derrape, frenada y choque: largos y graves, pero con chasquido; a 32 kHz (hasta
 * 16 kHz) ocupan un tercio menos decodificados sin perder el golpe.
 */
export const MID_RATE_SAMPLE = /^(exp_|launch_|veh_(skid|brake|crash)$)/;
const MID_RATE_HZ = 32000;
/**
 * Raros (Claymore, aturdidora, cohete, mortero, chatarra, lanzadores, vehículos, recargas de las pesadas, golpes de
 * machete en madera/metal, vidrio, chapa): no se decodifican al arrancar sino al empezar la primera partida
 * (loadDeferredSamples) o antes, en la sala, un archivo por rato libre (deferredSamplesWorker con runWhenIdle). Medido
 * en Chrome con ANGLE/D3D11 (tools/sound/measure_audio_boot.mjs): decodificar todo el
 * banco nuevo de golpe tardaba 0,93 s más que el anterior.
 */
export const DEFERRED_SAMPLE =
  /^(exp_(claymore|stun|stun_far|metal|rocket|mortar)$|launch_|veh_|rl_(lmg|hmg|tube|mortar|revolver|sniper)_|melee_hit_(metal|wood)$|imp_glass$|step_metal$|mech_sniper_bolt$)/;

export const sampleBankMethods = {
  /** Carga el manifiesto y todas las muestras en paralelo (no bloquea si algo falla). */
  loadSampleBank() {
    if (!this.ctx) return Promise.resolve();
    // Una sola carga por motor: las llamadas siguientes esperan la misma promesa
    this._sampleBankPromise ??= this._loadSampleBankOnce();
    return this._sampleBankPromise;
  },

  async _loadSampleBankOnce() {
    this.samples = new Map();
    this.loops = new Map();
    try {
      _manifest ??= await (await fetch(BASE + 'manifest.json')).json();
    } catch (err) {
      console.warn('[audio] sin manifiesto de sonidos grabados:', err?.message || err);
      return;
    }
    // Ganancia de mezcla por muestra (dB): lo que a un disparo no le cupo bajo el techo de pico del archivo
    this.sampleGains = new Map(Object.entries(_manifest.gains || {}).map(([name, db]) => [name, 10 ** (Number(db) / 20)]));
    this._deferredSamples = Object.entries(_manifest.samples || {}).filter(([name]) => DEFERRED_SAMPLE.test(name));
    await this._decodeSamples(Object.entries(_manifest.samples || {}).filter(([name]) => !DEFERRED_SAMPLE.test(name)));
  },

  /** Decodifica los raros (DEFERRED_SAMPLE). Se llama al empezar la partida; una sola vez. */
  loadDeferredSamples() {
    if (!this.ctx) return Promise.resolve();
    this._deferredPromise ??= this.loadSampleBank().then(async () => {
      if (!this._prepareDeferred()) return;
      const items = this._deferredQueue.splice(0);
      for (const it of items) this._decodeDeferredOne(it);
      await Promise.all([...this._deferredInFlight]);
    });
    return this._deferredPromise;
  },

  /**
   * Trabajador para runWhenIdle (client/js/player/avatarWarmUp.js): cada paso empieza a decodificar UN archivo diferido
   * y no da otro hasta que ese termina; done() cuando no queda ninguno. Antes de que cargue el banco no hace nada.
   * @returns {{ step: () => string | null, done: () => boolean }}
   */
  deferredSamplesWorker() {
    return {
      step: () => {
        if (!this._prepareDeferred() || this._deferredInFlight.size || !this._deferredQueue.length) return null;
        this._decodeDeferredOne(this._deferredQueue.shift());
        return 'sonido';
      },
      done: () => Boolean(this._deferredQueue && !this._deferredQueue.length && !this._deferredInFlight.size)
    };
  },

  /** Cola de archivos diferidos (una vez cargado el banco). false si aún no hay banco. */
  _prepareDeferred() {
    if (this._deferredQueue) return true;
    if (!this._deferredSamples) return false;
    this._deferredQueue = [];
    this._deferredInFlight = new Set();
    this._deferredParts = new Map();
    for (const [name, files] of this._deferredSamples) {
      this._deferredParts.set(name, { bufs: new Array(files.length), left: files.length });
      files.forEach((file, i) => this._deferredQueue.push({ name, file, i }));
    }
    return true;
  },

  _decodeDeferredOne(it) {
    const p = this._decodeSample(it.file, this._rateOf(it.name)).then((buf) => {
      const part = this._deferredParts.get(it.name);
      part.bufs[it.i] = buf;
      if (--part.left === 0) {
        const ok = part.bufs.filter(Boolean);
        if (ok.length) this.samples.set(it.name, ok);
        this._applyAliases();
      }
    }).finally(() => this._deferredInFlight.delete(p));
    this._deferredInFlight.add(p);
    return p;
  },

  _rateOf(name) {
    return LOW_RATE_SAMPLE.test(name) ? LOW_RATE_HZ : MID_RATE_SAMPLE.test(name) ? MID_RATE_HZ : 0;
  },

  async _decodeSamples(entries) {
    await Promise.all(entries.map(([name, files]) =>
      Promise.all(files.map((f) => this._decodeSample(f, this._rateOf(name)))).then((buffers) => {
        const ok = buffers.filter(Boolean);
        if (ok.length) this.samples.set(name, ok);
      })
    ));
    this._applyAliases();
  },

  /** Nombres del banco anterior que suenan con las muestras nuevas (mismos búferes: no se decodifica dos veces). */
  _applyAliases() {
    for (const [alias, target] of Object.entries(_manifest?.aliases || {})) {
      if (!this.samples.has(alias) && this.samples.has(target)) {
        this.samples.set(alias, this.samples.get(target));
        if (this.sampleGains.has(target)) this.sampleGains.set(alias, this.sampleGains.get(target));
      }
    }
  },

  async _decodeSample(file, rateHz = 0) {
    try {
      const data = await (await fetch(BASE + file, LOW_PRIORITY)).arrayBuffer();
      // A menor frecuencia: un contexto sin conexión decodifica remuestreando (el contexto principal lo reproduce)
      if (rateHz > 0 && rateHz < this.ctx.sampleRate && typeof OfflineAudioContext === 'function') {
        try {
          return await new OfflineAudioContext(2, 1, rateHz).decodeAudioData(data.slice(0));
        } catch {
          // navegador sin soporte: decodificación normal
        }
      }
      return await this.ctx.decodeAudioData(data);
    } catch (err) {
      console.warn(`[audio] no se pudo cargar ${file}:`, err?.message || err);
      return null;
    }
  },

  hasSample(name) {
    return Boolean(this.samples?.get(name));
  },

  /**
   * Reproduce una variante de una muestra con atenuación por distancia y paneo estéreo.
   * lowpass: corte en Hz (0 = sin filtro); sin darlo, el filtro por distancia de siempre (desde 20 m).
   * output: nodo de destino propio (p. ej. la sala del disparo en primera persona) en vez del bus con paneo.
   * flat: sin la atenuación por distancia de aquí (el llamador ya puso el nivel con su propia curva, ver sfxEngine.js).
   * La variante no repite la anterior del mismo nombre.
   * La voz creada queda en this._lastSampleVoice (los disparos la marcan para cortar colas en ráfaga).
   * @returns {boolean} false si la muestra no está disponible (el llamador usa el sonido sintetizado)
   */
  playSample(
    name,
    { volume = 1, distance = 0, maxHear = 120, sourcePos = null, pitch = 1, jitter = 0.05, when = 0, lowpass = null, priority = null, output = null, flat = false } = {}
  ) {
    const list = this.samples?.get(name);
    if (!this.ctx || this.muted || !list) return false;
    if (distance > maxHear) return true; // existe pero no se oye a esta distancia
    const now = this.ctx.currentTime;
    const t = when || now;
    const src = this.ctx.createBufferSource();
    this._lastVariant ??= new Map();
    const vi = pickVariant(list.length, this._lastVariant.get(name) ?? -1);
    this._lastVariant.set(name, vi);
    src.buffer = list[vi];
    src.playbackRate.value = pitch * (1 - jitter + Math.random() * jitter * 2);
    const gain = this.ctx.createGain();
    // Atenuación suave (cuadrática) y algo de pérdida de agudos con la distancia, como en el sonido real
    const atten = flat ? 1 : Math.max(0.03, 1 - distance / maxHear);
    gain.gain.value = volume * (this.sampleGains?.get(name) ?? 1) * atten * atten;
    let tail = gain;
    const cutoff = lowpass ?? (distance > 20 ? Math.max(900, 16000 * (1 - distance / maxHear)) : 0);
    src.connect(gain);
    if (cutoff) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      gain.connect(f);
      tail = f;
    }
    if (output) tail.connect(output);
    else this._connectSpatialTarget(tail, distance > 0.25 ? sourcePos : null);
    const dur = src.buffer.duration / src.playbackRate.value;
    this._lastSampleVoice = this._acquireVoiceSlot(src, gain, t, t + dur, distance, priority);
    src.start(t);
    return true;
  },

  /**
   * Bucle continuo (ambiente o motor). Devuelve un control con setLevel(volumen, filtro) y stop().
   * No ocupa voces del pool: son pocos y duran toda la partida.
   */
  startLoop(name, { volume = 0, lowpass = 20000 } = {}) {
    const list = this.samples?.get(name);
    if (!this.ctx || !list) return null;
    if (this.loops.has(name)) return this.loops.get(name);
    const src = this.ctx.createBufferSource();
    src.buffer = list[0];
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = lowpass;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ambienceGain || this.sfxGain);
    // Empieza en un punto al azar del bucle para que no suene igual cada partida
    src.start(this.ctx.currentTime, Math.random() * src.buffer.duration);
    const ctl = {
      src,
      gain,
      filter,
      setLevel: (v, cutoff = null, rate = null, glide = 0.35) => {
        const now = this.ctx.currentTime;
        gain.gain.setTargetAtTime(Math.max(0, v), now, glide);
        if (cutoff) filter.frequency.setTargetAtTime(cutoff, now, glide);
        if (rate) src.playbackRate.setTargetAtTime(rate, now, glide);
      },
      stop: () => {
        try {
          src.stop();
        } catch {
          // ya detenido
        }
        this.loops.delete(name);
      }
    };
    this.loops.set(name, ctl);
    return ctl;
  },

  /**
   * Ambiente de partida, llamado cada fotograma con el estado del jugador:
   * - bosque/viento de fondo siempre (más bajo dentro del avión),
   * - río según la cercanía al agua,
   * - motor del avión según la distancia (dentro de la bodega, apagado por el fuselaje: filtro grave).
   * @param {{ inGame: boolean, riverProximity: number, planeDistance: number, inPlane: boolean, altitude: number, swimming: boolean, wind?: number, fireProximity?: number }} s
   */
  updateAmbience(s) {
    if (!this.ctx || !this.samples) return;
    if (!s.inGame && !this.loops.size) return; // en el lobby no hace falta arrancar los bucles
    const forest = this.loops.get('amb_forest') || this.startLoop('amb_forest');
    const river = this.loops.get('amb_river') || this.startLoop('amb_river');
    const engine = this.loops.get('plane_engine') || this.startLoop('plane_engine', { lowpass: 2400 });
    const wind = this.loops.get('amb_wind') || this.startLoop('amb_wind', { lowpass: 3000 });
    const fire = this.loops.get('amb_fire') || this.startLoop('amb_fire');
    if (!s.inGame) {
      forest?.setLevel(0, null, null, 0.6);
      river?.setLevel(0, null, null, 0.6);
      engine?.setLevel(0, null, null, 0.4);
      wind?.setLevel(0, null, null, 0.4);
      fire?.setLevel(0, null, null, 0.4);
      return;
    }
    // Viento de caída libre (más agudo y rápido cuanto más fuerte) y crepitar del fuego cercano
    const w = s.wind || 0;
    wind?.setLevel(0.75 * w, 900 + 5200 * w, 0.85 + 0.35 * w, 0.25);
    fire?.setLevel(0.6 * (s.fireProximity || 0) ** 1.5, null, null, 0.3);
    const high = Math.max(0, Math.min(1, (s.altitude - 25) / 60)); // en el aire el ambiente del suelo se pierde
    forest?.setLevel(s.inPlane ? 0.02 : 0.32 * (1 - high * 0.85), s.swimming ? 900 : 12000);
    river?.setLevel(s.inPlane ? 0 : 0.55 * s.riverProximity * (1 - high), s.swimming ? 700 : 14000);
    if (engine) {
      if (s.inPlane) engine.setLevel(0.55, 900, 1.0); // dentro de la bodega: rugido grave y constante
      else {
        const near = Math.max(0, 1 - s.planeDistance / 420);
        engine.setLevel(0.5 * near * near, 1400 + 2600 * near, 0.92 + near * 0.08);
      }
    }
  },

  stopAmbience() {
    for (const ctl of [...(this.loops?.values() || [])]) ctl.stop();
  }
};
