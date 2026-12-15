// client/js/player/grenadeThrow.js
// Explosivos lanzables del jugador local (la ranura de la tecla 4), con atajo y cocinado:
// - [G] mantener: saca el explosivo en mano (desde cualquier arma) y, si es de mecha (granadas, bombas de tubo y
//   caseras), quita el seguro y empieza a contar ("cocinar"). Al soltar se lanza hacia la mira y se vuelve al arma
//   que se tenía.
// - Con el explosivo ya en mano, el clic izquierdo hace lo mismo: mantener cocina, soltar lanza.
// Si se mantiene más que la mecha, se suelta solo y explota en la mano: el servidor recibe el tiempo cocinado (cookMs)
// con el lanzamiento y adelanta la espoleta lo mismo. Métodos mezclados en LocalPlayerController.
// Al soltar el botón empieza el gesto de lanzar (throwMotion.js: lo que falte de preparar, impulso y latigazo) y el
// lanzamiento se manda en el fotograma en que la mano suelta (plan.releaseS), con el cocinado de ese instante; el
// viewmodel lee el reloj del gesto (fpRig.throwClock) y en primera persona el proyectil del mundo sale de la mano
// (emitLocalLaunch → world/localLaunch.js). Con G se vuelve al arma de antes al acabar de seguir el lanzamiento.
// Tarea 17: la Claymore se planta (gesto de colocar, sin proyectil propio: aparece la del servidor) y el C4 se aprieta
// contra la superficie que se mira si está a su alcance (o se lanza suave y se pega donde choque). Con cargas puestas, el
// detonador: clic derecho mantenido con el C4 en mano (o en mano sin cargas en la mochila) lo saca, el pulgar quita el
// seguro y el clic izquierdo lo aprieta (todas las cargas del jugador estallan: onDetonateRequest → PLAYER_DETONATE).

import { PLAYER_STATE, EXPLOSIVES, WEAPONS, THROWABLE_WEAPON_ID, EXPLOSIVE_GRAVITY } from '/shared/mapData.js';
import { canCookExplosive } from '/shared/grenade.js';
import { throwTraits, planThrow, pressTraits } from './throwMotion.js';
import { createLaunch, predictThrowLaunch, predictRocketLaunch } from '../world/localLaunch.js';
import { castGrenadeRay } from '/shared/grenade.js';
import { DETONATOR_MIN_EQUIP_MS } from '/shared/placedExplosives.js';

const _launch = createLaunch();
const _launchFrom = { x: 0, y: 0, z: 0 };
const _eye = { x: 0, y: 0, z: 0 };
const _look = { x: 0, y: 0, z: 0 };
/** Tiempo mínimo entre dos pulsaciones del detonador (ms). */
const DETONATE_COOLDOWN_MS = 700;
/** Margen sobre el mínimo del servidor con el C4 en mano antes de pulsar (relojes y red distintos). */
const DETONATE_EQUIP_MARGIN_MS = 80;

export const grenadeThrowMethods = {
  /** ¿Lleva algún explosivo lanzable? */
  hasThrowables() {
    for (const n of Object.values(this.throwables || {})) if (n > 0) return true;
    return false;
  },

  /** ¿Tiene cargas de C4 puestas con el C4 en mano? (main.js pone plantedCharges desde la lista del servidor) */
  detonatorReady() {
    const type = this.weaponSkins?.[THROWABLE_WEAPON_ID];
    return this.equipped === THROWABLE_WEAPON_ID && Boolean(EXPLOSIVES[type]?.remote) && (this.plantedCharges || 0) > 0;
  },

  /**
   * ¿El detonador está en la mano? Con cargas puestas: mientras se mantiene el clic derecho, o siempre si no quedan
   * cargas en la mochila; nunca a medio colocar.
   */
  detonatorUp() {
    if (!this.detonatorReady() || this.grenadeCookStart != null || (this.throwPending && !this.throwPending.sent)) return false;
    const type = this.weaponSkins?.[THROWABLE_WEAPON_ID];
    return Boolean(this.aimingZoom) || !((this.throwables?.[type] || 0) > 0);
  },

  /** Aprieta el detonador (cuando el seguro ya está quitado: fpRig.detonatorArmed). */
  pressDetonator(now = performance.now()) {
    if (now - (this.lastDetonateAt || 0) < DETONATE_COOLDOWN_MS) return false;
    this.lastDetonateAt = now;
    this.detonatePending = false;
    this.interruptEmote?.(); // el detonador corta el baile (el servidor también)
    this.fpRig?.pressDetonator?.();
    this.avatar?.triggerDetonator?.(); // en tercera persona (y para quien mire al propio avatar)
    this.audio?.playDetonatorClick?.(); // la palanca del detonador
    this.onDetonateRequest?.();
    return true;
  },

  /** ¿Hay una superficie a menos de `reach` m en la mira? (el C4 se aprieta contra ella en vez de lanzarse) */
  surfaceInReach(reach) {
    const map = this.currentMap;
    if (!map || !this.camera) return false;
    this.camera.updateMatrixWorld();
    const e = this.camera.matrixWorld.elements;
    _eye.x = e[12];
    _eye.y = e[13];
    _eye.z = e[14];
    _look.x = -e[8];
    _look.y = -e[9];
    _look.z = -e[10];
    const l = Math.hypot(_look.x, _look.y, _look.z) || 1;
    return Boolean(castGrenadeRay(map, _eye.x, _eye.y, _eye.z, _look.x / l, _look.y / l, _look.z / l, reach));
  },

  /** Total de explosivos que lleva (para el HUD). */
  throwableCount() {
    let total = 0;
    for (const n of Object.values(this.throwables || {})) total += n > 0 ? n : 0;
    return total;
  },

  canUseThrowable() {
    return this.active && this.alive && this.state === PLAYER_STATE.GROUND && !this.isSwimming && Boolean(this.currentMap);
  },

  /**
   * Empieza a preparar un lanzamiento. source: 'key' (G, vuelve al arma anterior al lanzar) o 'mouse' (clic con el
   * explosivo en mano).
   */
  startGrenadeCook(source = 'key', now = performance.now()) {
    if (this.downed) return false;
    if (this.grenadeCookStart != null || !this.canUseThrowable() || !this.hasThrowables()) return false;
    if (source === 'mouse' && this.detonatorUp()) return false; // con el detonador en la mano el clic lo aprieta
    this.interruptEmote?.(); // sacar un explosivo corta el baile (player/emotes.js)
    // El brazo aún no soltó el anterior: queda en cola y empieza en cuanto sale (updateThrowGesture); ya soltado
    // (siguiendo o bajando), se prepara el siguiente
    if (this.throwPending && !this.throwPending.sent) {
      this.throwQueued = { source, released: false };
      return false;
    }
    if (this.throwPending) this.endThrowGesture();
    if (this.equipped !== THROWABLE_WEAPON_ID) {
      if (source !== 'key') return false;
      this.grenadeReturnWeapon = this.equipped;
      this.selectOrCycleThrowable(); // saca el explosivo en mano (el tipo elegido o el primero que quede)
      if (this.equipped !== THROWABLE_WEAPON_ID) {
        this.grenadeReturnWeapon = null;
        return false;
      }
    }
    const cfg = EXPLOSIVES[this.weaponSkins?.[THROWABLE_WEAPON_ID]];
    this.grenadeCookSource = source;
    this.grenadeCookStart = now;
    this.grenadeCookFuseMs = canCookExplosive(cfg) ? cfg.fuseMs : 0;
    if (this.grenadeCookFuseMs > 0) this.onGrenadePin?.();
    return true;
  },

  /**
   * Suelta (G arriba, clic arriba o mecha agotada): empieza el gesto de lanzar; el lanzamiento sale en su fotograma de
   * soltar (updateGrenadeCook) o en el acto si la mecha se agotó.
   */
  releaseGrenade(source = null, now = performance.now()) {
    if (this.grenadeCookStart == null) {
      // Soltado el que estaba en cola antes de empezar: saldrá como un clic rápido
      if (this.throwQueued && (!source || source === this.throwQueued.source)) this.throwQueued.released = true;
      return false;
    }
    if (source && source !== this.grenadeCookSource) return false;
    const fuse = this.grenadeCookFuseMs || 0;
    const cookStart = this.grenadeCookStart;
    this.grenadeCookStart = null;
    const skin = this.weaponSkins?.[THROWABLE_WEAPON_ID];
    const cfg = EXPLOSIVES[skin];
    const heldS = Math.max(0, now - cookStart) / 1000;
    let traits = throwTraits(skin, cfg);
    // C4 con una superficie a su alcance: se aprieta contra ella (el servidor lo pega ahí mismo)
    if (cfg?.place === 'c4' && this.surfaceInReach(cfg.placeReach || 2)) traits = pressTraits(traits);
    const plan = planThrow(traits, heldS, fuse > 0 && now - cookStart >= fuse);
    this.throwPending = { plan, beganAt: now, cookStart, fuse, sent: false };
    this.throwClockNow = 0;
    this.fpRig?.beginThrow?.(plan);
    if (plan.releaseS <= 0) return this.flushPendingThrow(now);
    return true;
  },

  /**
   * Manda ya el lanzamiento pendiente (fotograma de soltar, mecha agotada o cambio de arma antes de soltar: el disparo
   * llega al servidor antes que el cambio). Devuelve si salió.
   */
  flushPendingThrow(now = performance.now()) {
    const t = this.throwPending;
    if (!t || t.sent) return false;
    t.sent = true;
    const cookMs = t.fuse > 0 ? Math.min(t.fuse, Math.max(0, now - t.cookStart)) : 0;
    const thrown = this.canUseThrowable() && this.equipped === THROWABLE_WEAPON_ID && this.throwHeldExplosive(cookMs);
    if (thrown) {
      this.fpRig?.releaseThrowNow?.();
    } else {
      this.endThrowGesture(true);
      this.returnFromThrowable();
    }
    return thrown;
  },

  /** Reloj del gesto para el viewmodel (antes de su update; s desde que se soltó el botón, -1 = sin lanzar). */
  syncThrowRig(now = performance.now()) {
    const t = this.throwPending;
    this.throwClockNow = t ? Math.max(0, now - t.beganAt) / 1000 : -1;
    if (this.fpRig) {
      this.fpRig.throwClock = this.throwClockNow;
      this.fpRig.throwNone = !this.hasThrowables(); // sin ninguno: la mano queda vacía tras lanzar el último
      this.fpRig.detonatorWanted = this.detonatorUp(); // el detonador sube en lugar del C4 (fpThrow.stepDetonator)
    }
    // Aviso de los controles del detonador la primera vez que se tiene a mano (cada vez que vuelve a haber cargas)
    const ready = this.detonatorReady();
    if (ready && !this.detonatorHinted) {
      const left = this.throwables?.[this.weaponSkins?.[THROWABLE_WEAPON_ID]] || 0;
      this.onDeployHint?.(left > 0 ? 'Mantén el clic derecho para sacar el detonador y haz clic para detonar el C4' : 'Haz clic para detonar el C4');
    }
    this.detonatorHinted = ready;
  },

  /** Fin del gesto (acabado, cancelado o se prepara el siguiente). */
  endThrowGesture(cancel = false) {
    this.throwPending = null;
    if (cancel) this.throwQueued = null;
    this.throwClockNow = -1;
    if (this.fpRig) {
      this.fpRig.throwClock = -1;
      if (cancel) this.fpRig.cancelThrow?.();
      else this.fpRig.endThrow?.(); // ya, no al siguiente update: el que se prepara ahora quita su anilla
    }
  },

  /** Gesto de lanzar en curso: soltar en su fotograma, volver al arma de antes tras seguir y acabar. */
  updateThrowGesture(now) {
    const t = this.throwPending;
    if (!t) return;
    if (!t.sent && (!this.alive || this.state !== PLAYER_STATE.GROUND || this.equipped !== THROWABLE_WEAPON_ID)) {
      // Muerto, en el agua o fuera del suelo antes de soltar: no sale (como antes al cancelar el cocinado)
      this.endThrowGesture(true);
      this.grenadeReturnWeapon = null;
      return;
    }
    // El reloj del fotograma (el mismo que vio el viewmodel); si este fotograma no se sincronizó, el real con margen
    const real = Math.max(0, now - t.beganAt) / 1000;
    const clock = this.throwClockNow >= 0 ? Math.max(this.throwClockNow, real - 0.05) : real;
    // La mecha se agota antes del fotograma de soltar: sale ya (explota en la mano, como mantenida de más)
    const burnt = t.fuse > 0 && now - t.cookStart >= t.fuse;
    if (!t.sent && (clock >= t.plan.releaseS || burnt)) {
      this.flushPendingThrow(now);
      // Lo que se pulsó durante la ventana: empieza ahora (y si ya se soltó, sale como un clic rápido)
      const q = this.throwQueued;
      this.throwQueued = null;
      if (q && this.startGrenadeCook(q.source, now) && q.released) this.releaseGrenade(q.source, now);
      if (this.throwPending !== t) return;
    }
    if (t.sent && this.grenadeReturnWeapon && clock >= t.plan.returnS) this.returnFromThrowable();
    if (this.throwPending === t && clock >= t.plan.endS) this.endThrowGesture();
  },

  /**
   * Primera persona: el proyectil propio sale del explosivo en la mano o del cohete del tubo en el fotograma del
   * lanzamiento (world/localLaunch.js); slot = lo que se manda al servidor (origen y dirección).
   */
  emitLocalLaunch(slot, wSpec) {
    if (this.viewMode !== 'first' || !this.onLocalLaunch || !this.fpRig) return;
    let from = null;
    if (wSpec.throwable) {
      const type = this.weaponSkins?.[THROWABLE_WEAPON_ID];
      const cfg = EXPLOSIVES[type];
      // Claymore plantada y C4 apretado: no vuelan (aparece el del servidor donde se puso)
      if (!cfg || cfg.place === 'claymore' || this.throwPending?.plan.style === 'press') return;
      predictThrowLaunch(slot.origin, slot.dir, cfg, this.vx, this.vz, EXPLOSIVE_GRAVITY, _launch);
      _launch.type = type;
      this.camera.updateMatrixWorld();
      from = this.fpRig.getThrowReleaseWorld?.(_launchFrom, this.camera) || null;
    } else if (wSpec.projectile && !wSpec.deploy && !wSpec.lockOn && EXPLOSIVES[wSpec.projectile] && !EXPLOSIVES[wSpec.projectile].lob) {
      predictRocketLaunch(slot.origin, slot.dir, EXPLOSIVES[wSpec.projectile], EXPLOSIVE_GRAVITY, _launch, wSpec.projectile);
      _launch.type = wSpec.projectile;
      this.camera.updateMatrixWorld();
      from = this.fpRig.getRocketWorld?.(_launchFrom, this.camera) || null;
    } else {
      return;
    }
    _launch.fromX = from ? from.x : _launch.x;
    _launch.fromY = from ? from.y : _launch.y;
    _launch.fromZ = from ? from.z : _launch.z;
    _launch.active = true;
    this.onLocalLaunch(_launch);
  },

  /** Lanza el explosivo en mano por el mismo camino que un disparo (el servidor lo recibe como PLAYER_SHOOT). */
  throwHeldExplosive(cookMs = 0) {
    const wState = this.weapons?.[THROWABLE_WEAPON_ID];
    if (!wState?.unlocked) return false;
    if (this.isHealing) this.cancelClientHeal?.(false);
    this.endSlide?.();
    this.pendingCookMs = cookMs;
    const ok = this.executeSinglePostCameraShot(this.currentMap, WEAPONS[THROWABLE_WEAPON_ID], wState);
    this.pendingCookMs = 0;
    // Tercera persona: agacharse a colocar (Claymore, C4 apretado contra la superficie) o lanzar (también el C4 lanzado)
    const cfg = EXPLOSIVES[this.weaponSkins?.throwable];
    const placed = cfg?.place === 'claymore' || this.throwPending?.plan.style === 'press';
    if (ok) this.avatar?.triggerThrow?.(placed ? 'mine' : cfg?.kind);
    return ok;
  },

  /** Tras un lanzamiento con G se vuelve al arma que se tenía en mano. */
  returnFromThrowable() {
    const back = this.grenadeReturnWeapon;
    this.grenadeReturnWeapon = null;
    if (!back || back === THROWABLE_WEAPON_ID || this.equipped !== THROWABLE_WEAPON_ID) return;
    if (back === 'fists' || this.weapons?.[back]?.unlocked) this.trySwitchWeapon(back);
  },

  /** Clic izquierdo con el explosivo en mano (lo llama processWeaponFireAfterCamera). */
  processThrowableMouse(pressed, now = performance.now()) {
    // Detonador en la mano: el clic lo aprieta (en cuanto el pulgar haya quitado el seguro: updateGrenadeCook)
    if (pressed && this.detonatorUp()) {
      this.detonatePending = true;
      return;
    }
    if (pressed) this.startGrenadeCook('mouse', now);
    else if (!this.mouseDownLeft) this.releaseGrenade('mouse', now);
  },

  /**
   * Cada fotograma (tras el viewmodel): el gesto de lanzar en curso; si se cocina más que la mecha se suelta solo
   * (explota en la mano); al morir se cancela.
   */
  updateGrenadeCook(now = performance.now()) {
    this.updateThrowGesture(now);
    // Cuándo se sacó el arma en mano (el servidor exige el C4 en mano DETONATOR_MIN_EQUIP_MS antes de detonar)
    if (this.equipped !== this.detEquipSeen) {
      this.detEquipSeen = this.equipped;
      this.detEquippedAt = now;
    }
    if (this.detonatePending) {
      // En primera persona espera al pulgar (seguro quitado); en tercera, al mínimo del servidor: un clic recién sacado
      // queda pendiente y sale en cuanto vale (sin gesto, clic ni espera de recarga para nada)
      const held = now - this.detEquippedAt >= DETONATOR_MIN_EQUIP_MS + DETONATE_EQUIP_MARGIN_MS;
      if (!this.detonatorUp()) this.detonatePending = false;
      else if (held && (this.viewMode !== 'first' || !this.fpRig || this.fpRig.detonatorArmed?.())) this.pressDetonator(now);
    }
    if (this.grenadeCookStart == null) return;
    if (!this.alive || this.state !== PLAYER_STATE.GROUND || this.equipped !== THROWABLE_WEAPON_ID) {
      this.grenadeCookStart = null;
      this.grenadeReturnWeapon = null;
      return;
    }
    const fuse = this.grenadeCookFuseMs || 0;
    if (fuse > 0 && now - this.grenadeCookStart >= fuse) this.releaseGrenade(null, now);
  },

  /** Mecha restante (ms) mientras se cocina, o -1 (sin cocinar o explosivo sin mecha). */
  grenadeCookLeftMs(now = performance.now()) {
    // Soltado pero aún en la mano (gesto de lanzar): la mecha sigue ardiendo hasta que sale
    const t = this.throwPending;
    if (this.grenadeCookStart == null && t && !t.sent && t.fuse > 0) return Math.max(0, t.fuse - (now - t.cookStart));
    if (this.grenadeCookStart == null || !(this.grenadeCookFuseMs > 0)) return -1;
    return Math.max(0, this.grenadeCookFuseMs - (now - this.grenadeCookStart));
  }
};
