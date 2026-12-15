// client/js/player/emotes.js
// Gestos (bailes) del jugador local: menú circular (tecla N), empezar y cortar el gesto y vista mientras dura.
// Mientras se baila la cámara pasa a tercera persona y gira alrededor del jugador sin girarlo (como en los battle
// royale): el cuerpo se queda mirando hacia donde miraba al empezar, también para los demás (netYaw).
// Moverse, saltar, disparar, agacharse o dejar el suelo cortan el gesto (el servidor también lo corta).

import { PLAYER_STATE, MOVE_MODE } from '/shared/mapData.js';
import { EMOTES, getEmote, emoteBlocker, emoteServerVerdict, EMOTE_CANCEL_SPEED } from '/shared/emotes.js';

/** Teclas de movimiento que cortan el gesto. */
const MOVE_KEYS = Object.freeze(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyC', 'KeyX', 'ControlLeft']);
/** Recorrido del ratón (px) para elegir un sector del menú. */
const WHEEL_PICK_PX = 40;
/** Tiempo máximo (ms) que un gesto pedido al soltar W espera a que el jugador termine de frenar. */
const EMOTE_BRAKE_WAIT_MS = 1000;

export const emoteMethods = {
  /**
   * Si ahora mismo se puede empezar un gesto (y seguirlo: si deja de poder, se corta). La regla es la del servidor
   * (shared/emotes.js emoteBlocker): curarse, reanimar, recargar, el arma emplazada o la M2 por su alza, preparar o
   * lanzar un explosivo y manejar un dron no dejan bailar. Con `motion` (por defecto), tampoco moviéndose más rápido que
   * EMOTE_CANCEL_SPEED con el estado predicho: el servidor corta el baile así, y al soltar W corriendo aún frena unos
   * pasos (el menú sí se abre: motion = false).
   * @param {boolean} [motion]
   */
  canEmote(motion = true) {
    if (!this.active || this.downed) return false;
    if (motion && Math.hypot(this.vx || 0, this.vz || 0) > EMOTE_CANCEL_SPEED) return false;
    return !emoteBlocker({
      alive: this.alive,
      ground: this.state === PLAYER_STATE.GROUND,
      swimming: this.isSwimming,
      sliding: this.isSliding,
      crouching: this.isCrouching,
      prone: this.isProne,
      healing: this.isHealing,
      reloading: this.reloading,
      reviving: this.isReviving,
      deployed: this.moveMode === MOVE_MODE.DEPLOYED,
      mounted: this.isMountFp?.(),
      throwing: this.grenadeCookStart != null || Boolean(this.throwPending),
      drone: this.droneControl?.isControlling?.()
    });
  },

  /**
   * Una acción con las manos (recargar, curarse, reanimar, subirse a un vehículo, lanzar o poner un explosivo, el
   * detonador, el dron) corta el gesto, como disparar; el servidor lo corta también al recibirla. El arma de primera
   * persona no vuelve a sacarse: la acción trae su propia animación.
   */
  interruptEmote() {
    if (this.emoteId) this.stopEmote(true);
  },

  /** Abre o cierra el menú de gestos (lo dibuja ui/emoteWheel.js a través de onEmoteMenuChange). */
  toggleEmoteMenu(open = !this.emoteMenuOpen) {
    open = Boolean(open) && this.canEmote(false);
    if (open === Boolean(this.emoteMenuOpen)) return;
    this.emoteMenuOpen = open;
    this.emoteWheelX = 0;
    this.emoteWheelY = 0;
    this.emoteWheelPick = -1;
    this.onEmoteMenuChange?.(open, -1);
  },

  /** Ratón con el menú abierto: la dirección del recorrido elige el sector (como una rueda). */
  emoteWheelMove(dx, dy) {
    const x = Math.max(-120, Math.min(120, (this.emoteWheelX || 0) + dx));
    const y = Math.max(-120, Math.min(120, (this.emoteWheelY || 0) + dy));
    this.emoteWheelX = x;
    this.emoteWheelY = y;
    let pick = -1;
    if (Math.hypot(x, y) >= WHEEL_PICK_PX) {
      // Sector 0 arriba, en el sentido de las agujas del reloj
      const ang = (Math.atan2(x, -y) + Math.PI * 2) % (Math.PI * 2);
      pick = Math.round(ang / ((Math.PI * 2) / EMOTES.length)) % EMOTES.length;
    }
    if (pick !== this.emoteWheelPick) {
      this.emoteWheelPick = pick;
      this.onEmoteMenuChange?.(true, pick);
    }
  },

  /**
   * Tecla con el menú abierto: 1..n eligen, N o Escape lo cierran. Devuelve true si la tecla era del menú.
   * @param {string} code
   */
  emoteMenuKey(code) {
    const m = /^Digit([1-9])$/.exec(code);
    if (m) {
      const def = EMOTES[Number(m[1]) - 1];
      this.toggleEmoteMenu(false);
      if (def) this.startEmote(def.id);
      return true;
    }
    if (code === 'KeyN' || code === 'Escape') {
      this.toggleEmoteMenu(false);
      return true;
    }
    return false;
  },

  /** Clic con el menú abierto: el sector señalado (o nada si el ratón está en el centro). */
  emoteMenuClick() {
    const def = EMOTES[this.emoteWheelPick];
    this.toggleEmoteMenu(false);
    if (def) this.startEmote(def.id);
  },

  /**
   * Empieza un gesto (y lo avisa al servidor). Si solo lo impide que aún frena (soltó W y sigue deslizando unos pasos),
   * queda en cola y empieza en cuanto para (updateEmote): antes se descartaba en silencio y parecía que no hacía nada.
   */
  startEmote(id) {
    const def = getEmote(id);
    if (!def) return false;
    if (!this.canEmote()) {
      if (this.canEmote(false) && !MOVE_KEYS.some((k) => this.keys[k])) {
        this.emoteQueued = { id: def.id, until: performance.now() + EMOTE_BRAKE_WAIT_MS };
        return true;
      }
      return false;
    }
    this.emoteQueued = null;
    this.emoteSeq = ((this.emoteSeq || 0) + 1) % 1000;
    this.emoteId = def.id;
    this.emoteValue = `${def.id}#L${this.emoteSeq}`;
    this.emoteEndsAt = def.loop ? Infinity : performance.now() + def.seconds * 1000;
    this.emoteYaw = this.yaw;
    // Hasta que el snapshot del servidor traiga un gesto nuevo (distinto del que tenía al pedirlo) no está confirmado;
    // con él va el último paso de entrada: el servidor decide con su estado en ese paso (syncEmoteFromServer)
    const seq = Number.isFinite(this.inputSeq) ? this.inputSeq : null;
    this.emoteHandshake = { confirmed: false, base: this.lastServerEmote || '', seq, seen: 0, sentAt: performance.now() };
    this.onEmoteRequest?.(def.id, seq);
    return true;
  },

  /**
   * Cada snapshot: el gesto del jugador local según el servidor ("id#n" o '') y su último paso simulado (lastSeq). Si el
   * servidor ya simuló el paso con que se pidió y no lo empezó (lo impedía algo con su estado en ese paso), o lo cortó
   * después (un golpe, por ejemplo), el cliente lo corta igual que al moverse (y vuelve a sacar el arma en primera
   * persona): así nunca se baila solo sin que los demás lo vean (shared/emotes.js emoteServerVerdict).
   * @param {unknown} value
   * @param {unknown} [lastSeq]
   * @param {number} [now]
   */
  syncEmoteFromServer(value, lastSeq, now = performance.now()) {
    const v = typeof value === 'string' ? value : '';
    this.lastServerEmote = v;
    if (!this.emoteId) return;
    const hs = (this.emoteHandshake ??= { confirmed: false, base: '', seq: null, seen: 0, sentAt: now });
    const verdict = emoteServerVerdict(hs, v, typeof lastSeq === 'number' ? lastSeq : null, now);
    if (verdict === 'confirm') hs.confirmed = true;
    // Rechazado: se avisa igualmente (por si el servidor lo empezara tarde) y el arma vuelve como al moverse
    else if (verdict === 'reject') this.stopEmote(true, true);
    else if (verdict === 'cut') this.stopEmote(false, true);
  },

  /**
   * Corta el gesto; notify=false cuando ya terminó solo (el servidor lo termina por su cuenta). redraw: al volver a la
   * primera persona el arma se saca de nuevo (sube desde abajo o con el clip de sacar del pack) en vez de aparecer de
   * golpe; no al cortarlo disparando o apuntando (el arma está lista ya en ese fotograma) ni con otra acción.
   */
  stopEmote(notify = true, redraw = false) {
    if (!this.emoteId) return;
    this.emoteId = null;
    this.emoteValue = '';
    if (redraw && this.viewMode === 'first') this.fpRig?.redrawWeapon?.();
    if (notify) this.onEmoteRequest?.(null);
  },

  /** Cada fotograma: fin del gesto o corte por moverse, disparar o dejar de poder hacerlo. */
  updateEmote() {
    if (this.emoteMenuOpen && !this.canEmote(false)) this.toggleEmoteMenu(false);
    const queued = this.emoteQueued;
    if (queued && !this.emoteId) {
      // En cola mientras frena: moverse, disparar, dejar de poder o tardar demasiado lo descartan
      const gaveUp = performance.now() > queued.until || MOVE_KEYS.some((k) => this.keys[k]) || this.mouseDownLeft || !this.canEmote(false);
      if (gaveUp) this.emoteQueued = null;
      else if (this.canEmote()) this.startEmote(queued.id);
    }
    if (!this.emoteId) return;
    if (performance.now() >= this.emoteEndsAt) {
      this.stopEmote(false, true);
      return;
    }
    // Disparar o apuntar: el arma de primera persona sale ya lista (dispara en este mismo fotograma)
    if (this.mouseDownLeft || this.pendingShotPress || this.aimingZoom) {
      this.stopEmote(true);
      return;
    }
    const moving = MOVE_KEYS.some((k) => this.keys[k]);
    if (moving) this.stopEmote(true, true);
    else if (!this.canEmote()) this.stopEmote(true);
  },

  /** Giro del cuerpo que se envía al servidor: bailando, el del principio del gesto (la cámara orbita sola). */
  get netYaw() {
    return this.emoteId && Number.isFinite(this.emoteYaw) ? this.emoteYaw : this.yaw;
  }
};
