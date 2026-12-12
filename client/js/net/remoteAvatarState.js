// client/js/net/remoteAvatarState.js
// Estado de los avatares que se dibujan a partir del snapshot (network.js para los demás, controller.js para el
// jugador local), en funciones puras sobre la entrada (se prueban en Node sin el resto del cliente):
//   - ocultar / volver a mostrar un avatar que deja de animarse (humo, porro y peso del gesto fuera: suspend) y el gesto
//     del servidor guardado mientras tanto;
//   - el resultado de la curación de los demás (healEnd del servidor; healTimeline.remoteHealDone).

import { remoteHealDone, healEndVerdict } from '../player/healTimeline.js';
import { reviveTargetIdOf } from '../player/reviveTarget.js';

/**
 * El avatar deja de animarse (oculto): lo que quedaba de su gesto se quita ya (soldierAvatar.suspend), una sola vez.
 * @param {{ avatar?: any, avatarSuspended?: boolean }} holder entrada de network.js o el controlador local
 */
export function suspendAvatar(holder) {
  if (!holder.avatar || holder.avatarSuspended) return false;
  holder.avatarSuspended = true;
  holder.avatar.suspend?.();
  return true;
}

/** Oculta el avatar de un remoto (y lo suspende). @param {any} entry */
export function hideRemoteAvatar(entry) {
  entry.avatarShown = false;
  entry.avatar.root.visible = false;
  suspendAvatar(entry);
}

/** Lo vuelve a mostrar; si estaba suspendido, con el gesto que diga el servidor ahora. @param {any} entry */
export function showRemoteAvatar(entry) {
  entry.avatarShown = true;
  entry.avatar.root.visible = true;
  if (!entry.avatarSuspended) return;
  entry.avatarSuspended = false;
  entry.avatar.setEmote?.(entry.emote || '');
}

/** Radio (m) de la esfera con la que se recorta un soldado por el encuadre: cuerpo con el arma más larga en la mano. */
export const AVATAR_CULL_RADIUS = 2.5;
/** Con el paracaídas abierto: la vela queda unos metros por encima. */
export const AVATAR_CULL_RADIUS_CHUTE = 7;

/**
 * Recorte por encuadre de un remoto ya mostrado (showRemoteAvatar): no se dibuja si queda fuera de cámara y no proyecta
 * sombra (su sombra puede caer en pantalla aunque él no esté). Oculto, el recorrido de la escena se salta su rama
 * (network.js: skipMatrixWhileHidden); la boca del arma, el fuego y las trazadoras salen igual de donde está porque se
 * leen con getWorldPosition (recalcula su cadena). Se sigue animando a saltos (animLod.js), así que al volver a cámara
 * no salta. La lógica (avatarShown: muerto, en la sala...) es aparte de este recorte.
 * @param {any} entry
 * @param {boolean} onScreen su esfera toca el encuadre
 * @param {boolean} castsShadow proyecta sombra ahora (cerca: animLod.avatarCastsShadow)
 */
export function cullRemoteAvatar(entry, onScreen, castsShadow) {
  entry.avatarOnScreen = onScreen;
  entry.avatar.root.visible = entry.avatarShown !== false && (onScreen || castsShadow);
}

/**
 * Si reanima y a quién (campo `reviving` del snapshot: el id del compañero, o un booleano de servidores anteriores) según
 * lo que se dibuja de él (snapshot interpolado), no lo último recibido: la pose de rodillas y el cuerpo acercado
 * (shared/revive.js) empiezan y acaban a la vez que su posición dibujada, como la caja de impacto rebobinada del servidor.
 * @param {any} entry
 * @param {any} data
 */
export function applyRemoteReviveDrawn(entry, data) {
  entry.reviving = Boolean(data.reviving);
  entry.revivingId = reviveTargetIdOf(data.reviving);
}

/** Gesto del snapshot ("id#n" o ''): se guarda y, si el avatar se anima, se le da. @param {any} entry @param {unknown} value */
export function applyRemoteEmote(entry, value) {
  entry.emote = typeof value === 'string' ? value : '';
  if (!entry.avatarSuspended) entry.avatar.setEmote?.(entry.emote);
}

/**
 * healEnd recibido (lo último del servidor): si llega "curó" después de haber dado la curación por cortada (isHealing
 * cayó un tick antes de curar), se corrige el avatar mientras sale de la curación.
 * @param {any} entry
 * @param {unknown} healEnd
 */
export function noteRemoteHealEnd(entry, healEnd) {
  if (healEnd === undefined || healEnd === entry.healEnd) return;
  entry.healEnd = healEnd;
  if (entry.healVerdict === false && healEndVerdict(entry.healEnd, entry.healEndBase) === true) {
    entry.healVerdict = true;
    entry.avatar?.setHealDone?.(true);
  }
}

const _heal = { healing: false, healDone: false, changed: false };

/**
 * Lo que se dibuja de un remoto (snapshot interpolado `data`): curándose, guarda vida, curas y healEnd de ese instante;
 * al dejar de curarse decide si curó (remoteHealDone, con lo último recibido) y se lo dice al avatar. Devuelve
 * { healing, healDone, changed } (changed: empieza o deja de curarse en lo que se dibuja). Se llama por jugador y por
 * fotograma: el resultado es un objeto del módulo que se reutiliza (léelo antes de la siguiente llamada).
 * @param {any} entry
 * @param {any} data
 */
export function applyRemoteHealDrawn(entry, data) {
  const healing = Boolean(data.isHealing);
  let healDone = false;
  if (healing) {
    entry.healHp = data.hp ?? entry.healHp;
    entry.healItems = (data.medkits ?? 0) + (data.bandages ?? 0);
    entry.healEndBase = data.healEnd ?? entry.healEndBase;
    entry.healVerdict = null;
  } else if (entry.isHealing) {
    healDone = remoteHealDone(entry);
    entry.healVerdict = healDone;
    entry.avatar?.setHealDone?.(healDone);
  }
  _heal.changed = healing !== Boolean(entry.isHealing);
  entry.isHealing = healing;
  _heal.healing = healing;
  _heal.healDone = healDone;
  return _heal;
}
