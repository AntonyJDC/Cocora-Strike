// client/js/net/network.js
// Cliente Socket.IO optimizado (desacopla ticks del servidor a 20 Hz del renderizado a 60+ FPS):
// - Interpolación de snapshots con retardo fijo (interpolation.js): los jugadores remotos se dibujan
//   ~100 ms en el pasado entre los dos snapshots del servidor que rodean ese instante, sin tirones
// - Liberación completa de memoria WebGL (avatar.dispose) al desconectarse o reiniciar partida
// - Soporte para animación canalizada de curación (2.0s) con partículas verdes ascendentes

import { syncShieldProp } from '../player/shieldProp.js';
import {
  CABIN_DISEMBARK_MS,
  ANIMATION_FEEL_CONFIG,
  MOVE_MODE,
  isProneMoveMode,
  PLAYER_STATE,
  WEAPONS,
  EXPLOSIVES
} from '/shared/mapData.js';
import { Frustum, Matrix4, Sphere, Vector3 } from 'three';
import { createVoxelAvatar } from '../player/avatar.js';
import { ensureSoldierCharacter, isSoldierCharacterReady } from '../player/soldierAvatar.js';
import { animationStride, fovZoomScale, avatarCastsShadow, overheadPlateOpacity, overheadPlateScale, ANIM_LOD_HIDDEN_FAR_STRIDE } from '../player/animLod.js';
import { syncAvatarLod, soldierPixels, prepareAvatarLods } from '../player/avatarLod.js';
import { ServerClock, SnapshotBuffer, createSampleOut } from './interpolation.js';
import { C2S, S2C } from '/shared/protocol.js';
import { rayHitsBody, hitboxPoseOf } from '/shared/hitbox.js';
import { planReload } from '/shared/reloadPlan.js';
import { WorldTickDecoder } from '/shared/snapshotCodec.js';
import { seatFacing } from '../player/vehicleDriving.js';
import { hideRemoteAvatar, showRemoteAvatar, cullRemoteAvatar, AVATAR_CULL_RADIUS, AVATAR_CULL_RADIUS_CHUTE, applyRemoteEmote, noteRemoteHealEnd, applyRemoteHealDrawn, applyRemoteReviveDrawn } from './remoteAvatarState.js';
import { syncReviveTarget } from '../player/reviveTarget.js';
import { initialSocketOptions, createTransportFallback, createArrivalStats, createResumeStore, dropWhileOffline, ALIVE_TIMEOUT_MS } from './socketTransport.js';

const _sample = createSampleOut();
const _lodFrustum = new Frustum();
const _lodProjView = new Matrix4();
const _lodSphere = new Sphere(undefined, AVATAR_CULL_RADIUS);
const _plateWorldPos = new Vector3();
const _aimBody = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, pose: 'stand' };
/** ms de creación de avatares por instantánea (el primero siempre entra): ~2-4 avatares; el resto, en las siguientes. */
export const AVATAR_CREATE_BUDGET_MS = 10;
/** Paquetes de entrada como máximo por envío (12 pasos cada uno): 3 cubren de sobra un fotograma de 0.25 s. */
export const MAX_INPUT_PACKETS_PER_SEND = 3;

// Placa de nombre y vida: visible solo cerca de la cámara (ver overheadPlateOpacity en animLod.js). En el modo
// Equipos la de los rivales va en rojo y los aliados no la llevan (tienen su marcador del color del bando, teamHud.js)
function updateOverheadPlate(avatar, camera, relation = null) {
  const plate = avatar.overheadPlate;
  if (!plate) return;
  plate.userData.setRelation?.(relation === 'enemy' ? 'enemy' : null);
  let opacity = 0;
  if (camera && relation !== 'ally' && relation !== 'down') {
    plate.getWorldPosition(_plateWorldPos);
    const e = camera.matrixWorld.elements;
    const distance = Math.hypot(_plateWorldPos.x - e[12], _plateWorldPos.y - e[13], _plateWorldPos.z - e[14]);
    opacity = overheadPlateOpacity(distance);
    const { baseScale } = plate.userData;
    if (baseScale) plate.scale.copy(baseScale).multiplyScalar(overheadPlateScale(distance));
  }
  plate.visible = opacity > 0;
  plate.material.opacity = opacity;
}

export class NetworkManager {
  constructor(scene, callbacks = {}) {
    this.scene = scene;
    this.callbacks = callbacks;
    // WebSocket directo (sin sondeo HTTP previo); sondeo solo si WebSocket no conecta (socketTransport.js)
    /** Se mandó la ficha para volver y el servidor aún no respondió. */
    this._resuming = false;
    // Volviendo, nada de juego hasta la respuesta: el servidor toma el primer mensaje por la señal de que la ficha nueva
    // llegó, y retira la anterior (server/connections.js)
    this.socket = dropWhileOffline(
      window.io(initialSocketOptions()),
      (event) => this._resuming && event !== C2S.JOIN_LOBBY && event !== C2S.ALIVE
    );
    this.transportFallback = createTransportFallback(this.socket.io.opts, (ms) => this.socket.io.timeout(ms));
    /** Intervalo entre instantáneas recibidas (?perf, mediciones). */
    this.snapshotArrivals = createArrivalStats();
    this.selfId = null;
    /** Jugador local como compañero que otro reanima: () => { avatar, alive } (main.js) o null. */
    this.localReviveTarget = null;

    this.remotePlayers = new Map();
    this.serverClock = new ServerClock();
    this.tickDecoder = new WorldTickDecoder();
    /** Ficha para volver al mismo jugador tras un corte (socketTransport.js: también tras recargar la pestaña). */
    this.resume = createResumeStore();
    this.matchId = null; // partida (o ronda) en curso: al volver de un corte se sabe si sigue siendo la misma
    this._resyncAskedAt = -Infinity;
    this.lastWorldTick = null; // último snapshot decodificado (útil para depuración y E2E)
    this.lastRenderTime = null;
    this.lastSendTime = 0;
    this._remoteEntityBuffer = [];

    this.registerSocketEvents();
  }

  registerSocketEvents() {
    const s = this.socket;

    // Conexión: con Wi-Fi inestable Socket.IO se reconecta solo, pero con OTRO id de socket. Se avisa y, al volver, se
    // entra con la ficha de reanudación: el servidor devuelve el mismo jugador (server/connections.js). Si ya no lo
    // espera, se reingresa con el mismo nombre (si la partida sigue, como espectador hasta la siguiente ronda).
    s.on('disconnect', (reason) => {
      if (this.kicked) return;
      this._lostConnection = true;
      this._joined = false;
      this._resuming = false;
      this.callbacks.onConnectionChange?.({ connected: false, reason });
    });
    s.on('connect', () => {
      if (!this._lostConnection) return;
      this._lostConnection = false;
      this.serverClock.reset();
      this.tickDecoder = new WorldTickDecoder();
      if (this.lastJoinName !== undefined && !this.kicked) this.joinLobby(this.lastJoinName);
      this.callbacks.onConnectionChange?.({ connected: true });
    });

    s.on('connect_error', (err) => {
      // Demasiadas conexiones (server/connections.js): Socket.IO no lo reintenta solo
      if (err?.message === 'lleno') {
        this.kicked = true;
        this.callbacks.onKicked?.({ reason: 'full' });
        return;
      }
      if (this.transportFallback.onConnectError()) console.warn('[net] WebSocket no conecta: se prueba con sondeo HTTP');
    });
    s.on('connect', () => {
      const engine = s.io.engine;
      this.transportFallback.onTransport(engine?.transport?.name);
      engine?.once?.('upgrade', (t) => this.transportFallback.onTransport(t?.name));
      this.snapshotArrivals.reset();
    });

    s.on(S2C.NETWORK_INFO, (data) => {
      this.callbacks.onNetworkInfo?.(data);
    });

    s.on(S2C.LOBBY_JOINED, (data) => {
      this.selfId = data.selfId;
      this._resuming = false;
      if (data.resumeToken) this.resume.save(data.resumeToken);
      else if (!this._joined && !data.resumed) this.resume.clear(); // entró como uno nuevo: la que había no es suya
      this._joined = true;
      this.callbacks.onLobbyJoined?.(data);
    });

    s.on(S2C.SELF_STATE, (data) => this.tickDecoder.setSelf(this.selfId, data));

    // De vuelta en la partida tras un corte, con el mismo jugador y el mundo como está ahora
    s.on(S2C.RESUMED, (data) => {
      const sameMatch = this.matchId === data.matchId;
      this.matchId = data.matchId;
      this.selfId = data.selfId;
      this.tickDecoder.seedPlayers(data.players);
      this.mergeSelf(data.players);
      if (!sameMatch) this.clearRemoteAvatars();
      this.syncSnapshotPlayers(data.players || {});
      this.callbacks.onResumed?.(data, sameMatch);
    });

    s.on(S2C.KICKED, (data) => {
      this.kicked = true;
      this.resume.clear();
      this.callbacks.onKicked?.(data);
    });

    s.on(S2C.LOBBY_STATE, (data) => {
      this.callbacks.onLobbyState?.(data);
    });

    s.on(S2C.LOBBY_CHAT_MESSAGE, (data) => {
      this.callbacks.onLobbyChat?.(data);
    });

    s.on(S2C.LOBBY_CHAT_HISTORY, (data) => {
      this.callbacks.onLobbyChatHistory?.(data);
    });

    s.on(S2C.GAME_STARTED, (data) => {
      this.matchId = data.matchId;
      this.tickDecoder.seedPlayers(data.players);
      this.mergeSelf(data.players);
      this.clearRemoteAvatars();
      this.syncSnapshotPlayers(data.players || {});
      this.callbacks.onGameStarted?.(data);
    });

    s.on(S2C.JOINED_MIDGAME, (data) => {
      this.matchId = data.matchId;
      this.selfId = data.selfId;
      this.clearRemoteAvatars();
      this.callbacks.onJoinedMidgame?.(data);
    });

    s.on(S2C.WORLD_TICK, (raw) => {
      // Mensaje compacto -> snapshot completo de siempre (ver shared/snapshotCodec.js)
      this.snapshotArrivals.record(performance.now());
      const snapshot = this.tickDecoder.decode(raw);
      if (this.tickDecoder.needsKeyframe) this.requestKeyframe();
      this.lastWorldTick = snapshot;
      this.serverClock.observe(snapshot.t, performance.now());
      this.syncSnapshotPlayers(snapshot.players || {}, snapshot.t);
      if (snapshot.drones) this.callbacks.onDrones?.(snapshot);
      this.callbacks.onWorldTick?.(snapshot);
    });

    s.on(S2C.PLAYER_SLID, (data) => {
      this.callbacks.onPlayerSlid?.(data);
    });

    s.on(S2C.PLAYER_CABIN_DISEMBARK, (data) => {
      const entry = this.remotePlayers.get(data?.playerId);
      if (entry) {
        entry.cabinDisembarking = true;
        entry.localCabinProg = Math.max(entry.localCabinProg || 0.01, 0.01);
      }
      this.callbacks.onPlayerCabinDisembark?.(data);
    });

    s.on(S2C.LOOT_PICKED, (data) => {
      this.callbacks.onLootPicked?.(data);
    });

    s.on(S2C.LOOT_SPAWNED, (data) => {
      this.callbacks.onLootSpawned?.(data);
    });

    s.on(S2C.CRATE_TAKEN, (data) => {
      this.callbacks.onCrateTaken?.(data);
    });

    s.on(S2C.GIFT_OPENED, (data) => {
      this.callbacks.onGiftOpened?.(data);
    });

    // Drones (server/room/drones.js)
    // (los que vuelan van en el world_tick)
    s.on(S2C.DRONE_ITEMS, (data) => this.callbacks.onDroneItems?.(data));
    s.on(S2C.DRONE_DESTROYED, (data) => this.callbacks.onDroneDestroyed?.(data));
    s.on(S2C.DRONE_FIRED, (data) => this.callbacks.onDroneFired?.(data));
    // Puentes (server/room/bridges.js): cayeron tramos
    s.on(S2C.BRIDGE_DAMAGED, (data) => this.callbacks.onBridgeDamaged?.(data));

    s.on(S2C.AIRDROP_INBOUND, (data) => {
      this.callbacks.onAirdropInbound?.(data);
    });

    s.on(S2C.AIRDROP_LANDED, (data) => {
      this.callbacks.onAirdropLanded?.(data);
    });

    s.on(S2C.WEAPON_DROPPED, (data) => {
      this.callbacks.onWeaponDropped?.(data);
    });

    s.on(S2C.DOOR_STATE_CHANGED, (data) => {
      this.callbacks.onDoorStateChanged?.(data);
    });

    s.on(S2C.WINDOW_BROKEN, (data) => {
      this.callbacks.onWindowBroken?.(data);
    });

    s.on(S2C.HOUSE_CHUNKS_DESTROYED, (data) => {
      this.callbacks.onHouseChunksDestroyed?.(data);
    });

    s.on(S2C.PING, (data) => this.callbacks.onPing?.(data));

    s.on(S2C.SHOT_FIRED, (data) => {
      const shooterEntry = this.remotePlayers.get(data.shooterId);
      if (shooterEntry) {
        // (los explosivos no llegan como disparo: su gesto va por PLAYER_THREW)
        if (data.weapon !== 'throwable') shooterEntry.avatar.triggerFireEffect(Boolean(data.suppressed));
      }
      this.callbacks.onShotFired?.(data);
    });

    s.on(S2C.PLAYER_DAMAGED, (data) => {
      const targetEntry = this.remotePlayers.get(data.targetId);
      if (targetEntry) {
        targetEntry.hp = data.hp;
        targetEntry.maxHp = data.maxHp || 100;
        targetEntry.avatar.setHealth(targetEntry.hp, targetEntry.maxHp);
        targetEntry.avatar.triggerDamageFlash();
        targetEntry.avatar.triggerHitReaction?.(Boolean(data.isHeadshot));
      }
      this.callbacks.onPlayerDamaged?.(data);
    });

    s.on(S2C.PLAYER_ELIMINATED, (data) => {
      this.callbacks.onPlayerEliminated?.(data);
    });

    s.on(S2C.WILDLIFE_HIT, (data) => {
      this.callbacks.onWildlifeHit?.(data);
    });

    s.on(S2C.WILDLIFE_AGGRO, (data) => {
      this.callbacks.onWildlifeAggro?.(data);
    });

    s.on(S2C.WILDLIFE_ATTACK, (data) => {
      this.callbacks.onWildlifeAttack?.(data);
    });

    s.on(S2C.WILDLIFE_KILLED, (data) => {
      this.callbacks.onWildlifeKilled?.(data);
    });

    s.on(S2C.RELOAD_COMPLETE, (data) => {
      this.callbacks.onReloadComplete?.(data);
    });

    s.on(S2C.AMMO_UPDATE, (data) => {
      this.callbacks.onAmmoUpdate?.(data);
    });

    s.on(S2C.HEAL_STARTED, (data) => {
      this.callbacks.onHealStarted?.(data);
    });

    s.on(S2C.HEAL_CANCELLED, (data) => {
      this.callbacks.onHealCancelled?.(data);
    });

    s.on(S2C.PLAYER_HEALED, (data) => {
      this.callbacks.onPlayerHealed?.(data);
    });

    // Explosivos: estallido, áreas de humo/fuego y aturdimiento propio
    s.on(S2C.VEHICLE_DESTROYED, (data) => {
      this.callbacks.onVehicleDestroyed?.(data);
    });
    s.on(S2C.VEHICLE_FLIP_PUSH, (data) => {
      this.callbacks.onVehicleFlipPush?.(data);
    });
    s.on(S2C.EXPLOSION, (data) => {
      this.callbacks.onExplosion?.(data);
    });

    s.on(S2C.AREA_EFFECT, (data) => {
      this.callbacks.onAreaEffect?.(data);
    });

    s.on(S2C.PLAYER_BURNING, (data) => {
      this.callbacks.onPlayerBurning?.(data);
    });

    s.on(S2C.STUNNED, (data) => {
      this.callbacks.onStunned?.(data);
    });

    // Alguien lanzó o colocó un explosivo (tarea 17): su avatar se agacha a colocar (Claymore, C4 apretado) o lanza
    s.on(S2C.PLAYER_THREW, (data) => {
      const e = this.remotePlayers.get(data?.playerId);
      const cfg = EXPLOSIVES[data?.type];
      if (e && cfg) e.avatar.triggerThrow?.(data.placed ? 'mine' : cfg.kind);
    });

    // Alguien pulsó su detonador de C4 (tarea 17): su avatar lo saca y lo pulsa (main.js onExplosiveDetonator)
    s.on(S2C.EXPLOSIVE_DETONATOR, (data) => {
      this.callbacks.onExplosiveDetonator?.(data);
    });

    s.on(S2C.GAME_OVER, (data) => {
      this.callbacks.onGameOver?.(data);
    });

    s.on(S2C.RETURNED_TO_LOBBY, () => {
      this.matchId = null;
      this.clearRemoteAvatars();
      this.callbacks.onReturnedToLobby?.();
    });

    // Modo Equipos
    s.on(S2C.TEAM_ROUND_OVER, (data) => {
      this.callbacks.onTeamRoundOver?.(data);
    });
    s.on(S2C.TEAM_REVIVE_STATE, (data) => {
      this.callbacks.onTeamReviveState?.(data);
    });
    s.on(S2C.TEAM_DOWNED, (data) => {
      this.callbacks.onTeamDowned?.(data);
    });
    s.on(S2C.TEAM_REVIVED, (data) => {
      this.callbacks.onTeamRevived?.(data);
    });
  }

  /** Relación de un jugador remoto con el local: 'ally', 'enemy' o null fuera del modo Equipos. */
  relationTo(entry) {
    if (!this.selfTeam || !entry.team) return null;
    return entry.team === this.selfTeam ? 'ally' : 'enemy';
  }

  syncSnapshotPlayers(playersObj, serverTime) {
    const activeIds = new Set(Object.keys(playersObj));
    this.selfTeam = playersObj[this.selfId]?.team || null;
    // Snapshots sin hora (p. ej. game_started) se fechan con la hora estimada del servidor
    const hasTime = Number.isFinite(serverTime);
    const t = hasTime ? serverTime : (this.serverClock.serverNow(performance.now()) ?? 0);

    for (const [id, entry] of this.remotePlayers.entries()) {
      if (!activeIds.has(id)) {
        this.callbacks.onRemoteGone?.(entry); // su sonido de curarse, si sonaba
        entry.avatar.root.removeFromParent();
        entry.avatar.dispose?.();
        this.remotePlayers.delete(id);
        this.onRemoteRemoved?.(id);
      }
    }

    // Avatares nuevos de una vez (28 muñecos de práctica al aterrizar, toda la sala al empezar): con un presupuesto por
    // instantánea; los que no caben se crean con las siguientes (20 por segundo) en vez de congelar un fotograma
    const createStart = performance.now();
    let created = 0;
    for (const [id, pData] of Object.entries(playersObj)) {
      if (id === this.selfId) continue;

      let entry = this.remotePlayers.get(id);
      if (!entry) {
        if (created > 0 && performance.now() - createStart > AVATAR_CREATE_BUDGET_MS) continue;
        created++;
        // Cada rival/aliado se ve con el personaje, paracaídas y apariencia de armas que eligió (viaja en el snapshot)
        const avatar = createVoxelAvatar(
          pData.name,
          pData.colorIdx,
          false,
          pData.weaponSkins,
          pData.character,
          pData.parachute
        );
        avatar.root.position.set(pData.x, pData.y, pData.z);
        avatar.root.rotation.set(0, pData.yaw || 0, 0);
        avatar.setHealth(pData.hp ?? 100, pData.maxHp ?? 100);
        // (oculto, el recorrido de la escena ya no entra en sus huesos: avatarMatrices.js. No usar aquí skipMatrixWhileHidden:
        // sustituiría su updateMatrixWorld y con él los atajos de las poses repetidas)
        this.scene.add(avatar.root);
        prepareAvatarLods(avatar);
        entry = {
          id,
          // Su personaje aún no cargó: sale con el soldado base y se rehace en cuanto esté (rebuildAvatar)
          characterPending: !isSoldierCharacterReady(pData.character),
          name: pData.name,
          avatar,
          hp: pData.hp ?? 100,
          maxHp: pData.maxHp ?? 100,
          seatIndex: pData.seatIndex || 0,
          cabinDisembarking: (pData.cabinProgress || 0) > 0,
          serverCabinProg: pData.cabinProgress || 0,
          localCabinProg: pData.cabinProgress || 0,
          buffer: new SnapshotBuffer(),
          yaw: pData.yaw || 0,
          pitch: pData.pitch || 0,
          animWalk: pData.animWalk || 0,
          localWalkPhase: pData.animWalk || 0,
          horizSpeed: 0,
          moveMode: pData.moveMode || MOVE_MODE.IDLE,
          isSliding: Boolean(pData.isSliding),
          isCrouching: Boolean(pData.isCrouching),
          isSwimming: Boolean(pData.isSwimming),
          isHealing: Boolean(pData.isHealing),
          dustAccum: 0,
          healPartAccum: 0,
          waterRippleAccum: 0,
          airControl: { vy: 0, moveFwd: 0, moveSide: 0 },
          state: pData.state,
          equipped: pData.equipped,
          alive: pData.alive,
          entityProxy: { x: pData.x, y: pData.y, z: pData.z, alive: true, state: PLAYER_STATE.GROUND },
          weaponSkins: pData.weaponSkins,
          // Para crear su doble en la repetición al morir (killcam.js)
          avatarInfo: { name: pData.name, colorIdx: pData.colorIdx, character: pData.character, parachute: pData.parachute, weaponSkins: pData.weaponSkins }
        };
        this.remotePlayers.set(id, entry);
        if (entry.characterPending) ensureSoldierCharacter(pData.character);
      } else {
        if (entry.characterPending && isSoldierCharacterReady(entry.avatarInfo.character) && (created === 0 || performance.now() - createStart < AVATAR_CREATE_BUDGET_MS)) {
          created++;
          this.rebuildAvatar(entry);
        }
        // Datos que deben reflejarse al instante (vida, muerte, arma, asiento)
        entry.seatIndex = pData.seatIndex ?? entry.seatIndex;
        entry.serverCabinProg = pData.cabinProgress || 0;
        if (entry.serverCabinProg > 0) entry.cabinDisembarking = true;
        entry.hp = pData.hp ?? entry.hp;
        entry.maxHp = pData.maxHp ?? entry.maxHp;
        entry.avatar.setHealth(entry.hp, entry.maxHp);
        entry.equipped = pData.equipped;
        entry.mag = pData.mag;
        entry.shield = pData.shield || 0;
        // Curas que lleva (lo último recibido: va por delante de lo que se dibuja; ver applySampledPose)
        entry.medkits = pData.medkits ?? entry.medkits;
        entry.bandages = pData.bandages ?? entry.bandages;
        // Resultado de su última curación ("done#n" | "cancel#n", campo frío): si llega "curó" después de haberla dado
        // por cortada (isHealing cayó un tick antes de curar), se corrige en el avatar mientras sale de la curación
        noteRemoteHealEnd(entry, pData.healEnd);
        // Muere o reaparece: sin la venda de antes
        if (Boolean(pData.alive) !== Boolean(entry.alive)) entry.avatar.clearBandage?.();
        entry.alive = pData.alive;
        // Recarga: el progreso se estima desde que empezó (el servidor solo envía si está recargando)
        if (pData.reloading && !entry.reloading) {
          // Mismo plan que el servidor, con el cargador que tenía al empezar (táctica o en vacío, cartuchos)
          entry.reloadStartLocal = performance.now();
          const w = WEAPONS[pData.equipped];
          const mag = pData.mag ?? entry.mag ?? 0;
          entry.reloadPlan = w ? planReload(pData.equipped, mag, Math.max(0, (w.magSize || 0) - mag)) : null;
          entry.avatar.setReloadPlan?.(entry.reloadPlan);
        } else if (!pData.reloading && entry.reloading) {
          entry.avatar.setReloadPlan?.(null);
        }
        entry.reloading = Boolean(pData.reloading);
        // Gesto (baile): "id#n" o '' (campo frío: llega al cambiar). Con el avatar oculto (sin animar) se guarda y se
        // da al volver a verse (showAvatar)
        applyRemoteEmote(entry, pData.emote);
        // Maneja un dron: el mando en las manos (campo frío)
        entry.drone = Boolean(pData.drone);
        entry.avatar.setDroneControl?.(entry.drone);
        // El objeto de apariencias solo cambia cuando el jugador elige otra (campo frío del snapshot)
        if (pData.weaponSkins && pData.weaponSkins !== entry.weaponSkins) {
          entry.weaponSkins = pData.weaponSkins;
          entry.avatar.setWeaponSkins?.(pData.weaponSkins);
        }
        // Armas que lleva (campo frío): las que no tiene en la mano se ven guardadas en el cuerpo (tpHolster.js)
        if (pData.unlockedWeapons && pData.unlockedWeapons !== entry.stowedFrom) {
          entry.stowedFrom = pData.unlockedWeapons;
          entry.avatar.setStowedWeapons?.(pData.unlockedWeapons);
        }
      }
      // Modo Equipos: bando (campo frío del snapshot). Si está reviviendo a un compañero se toma de lo que se dibuja
      // (applySampledPose), no de lo último recibido: así empieza y acaba a la vez que su posición dibujada, en el mismo
      // instante al que el servidor rebobina su caja de impacto acercada (shared/revive.js)
      entry.team = pData.team || null;
      entry.downed = pData.downed || 0; // abatido (modo Equipos)
      if (entry.reviving === undefined) applyRemoteReviveDrawn(entry, pData);
      // Curándose: con qué (venda o botiquín; campo frío del snapshot) para la animación de tercera persona (tpHeal.js)
      if (pData.healingItem) {
        entry.healingItem = pData.healingItem;
        entry.avatar?.setHealItem?.(pData.healingItem);
      }

      if (!hasTime) entry.buffer.clear();
      entry.buffer.push(t, pData.x, pData.y, pData.z, pData.yaw || 0, pData);
    }
  }

  /** Cambia el cuerpo provisional de un jugador por el de su personaje, en el mismo sitio y con lo que llevaba. */
  rebuildAvatar(entry) {
    entry.characterPending = false;
    const old = entry.avatar;
    const i = entry.avatarInfo;
    const avatar = createVoxelAvatar(i.name, i.colorIdx, false, entry.weaponSkins, i.character, i.parachute);
    avatar.root.position.copy(old.root.position);
    avatar.root.quaternion.copy(old.root.quaternion);
    avatar.root.visible = old.root.visible;
    (old.root.parent ?? this.scene).add(avatar.root);
    old.root.removeFromParent();
    old.dispose?.();
    entry.avatar = avatar;
    avatar.setHealth(entry.hp, entry.maxHp);
    entry.stowedFrom = null; // las armas guardadas, otra vez (llegan en este mismo snapshot)
    if (entry.reloading) avatar.setReloadPlan?.(entry.reloadPlan);
  }

  // Copia el estado de animación del snapshot interpolado, para que pose y posición coincidan
  applySampledPose(entry, data) {
    if (!data) return;
    applyRemoteReviveDrawn(entry, data);
    entry.pitch = data.pitch || 0;
    entry.animWalk = data.animWalk || 0;
    entry.moveMode = data.moveMode || MOVE_MODE.IDLE;
    entry.isSliding = Boolean(data.isSliding);
    entry.isCrouching = Boolean(data.isCrouching);
    entry.isSwimming = Boolean(data.isSwimming);
    entry.ads = Boolean(data.ads);
    // Empieza o deja de curarse en lo que se dibuja (a la vez que su animación, tpHeal.js): su sonido
    // Curándose: vida, curas y healEnd del último instante dibujado así. Al dejar de curarse, ¿curó o la cortó? Lo dice
    // healEnd del servidor o, sin él, lo último recibido (llega antes de lo que se dibuja). Mismo aviso que el
    // PLAYER_HEALED del jugador local (tpHeal.js: la venda queda puesta solo si curó). remoteAvatarState.js
    const heal = applyRemoteHealDrawn(entry, data);
    if (heal.changed) this.callbacks.onRemoteHeal?.(entry, heal.healing, heal.healDone);
    entry.state = data.state;
    entry.vehicleId = data.vehicleId ?? null;
    entry.seat = data.seat ?? -1;
  }

  /**
   * Oculta el avatar de un jugador remoto, que deja de animarse: lo que quedaba de su gesto (humo en el mundo, porro,
   * peso del clip) se quita ya (soldierAvatar.suspend) en vez de quedarse quieto hasta volver a animarlo.
   */
  hideAvatar(entry) {
    hideRemoteAvatar(entry);
  }

  /** Vuelve a mostrar el avatar; si estaba oculto, con el gesto que diga el servidor ahora. */
  showAvatar(entry) {
    showRemoteAvatar(entry);
  }

  updateInterpolation(dt, worldInstance = null, planeState = null, mapData = null, camera = null) {
    this.drawFrame = (this.drawFrame || 0) + 1; // para saber quién se animó en este fotograma (repetición al morir)
    const renderTime = this.serverClock.renderTime(performance.now());
    // Nivel de detalle de animación: frustum y zoom de la cámara de este fotograma (ver animLod.js)
    let lodZoom = 1;
    if (camera) {
      camera.updateMatrixWorld();
      _lodFrustum.setFromProjectionMatrix(_lodProjView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      lodZoom = fovZoomScale(camera.fov);
    }
    this.lastRenderTime = renderTime; // se envía con cada disparo (compensación de latencia)

    // Desacoplamiento Simulación vs Renderizado: interpola posiciones y fases de animación de TODOS los
    // jugadores remotos y bots en cada fotograma. Los que quedan fuera de cámara no se dibujan (cullRemoteAvatar: la
    // malla con piel lleva frustumCulled = false porque su caja no sigue la pose) y se animan a saltos (animLod.js).
    for (const entry of this.remotePlayers.values()) {
      const hasSample = entry.buffer.sample(renderTime, _sample);
      if (hasSample) this.applySampledPose(entry, _sample.data);

      // Modo Equipos con revivir: el caído queda tendido en el suelo (clip Dead) hasta que lo revivan o acabe la ronda
      const downedBody = !entry.alive && this.showDownedBodies && entry.state === PLAYER_STATE.DEAD && Boolean(entry.team);
      if ((!entry.alive && !downedBody) || entry.state === PLAYER_STATE.LOBBY) {
        this.hideAvatar(entry);
        continue;
      }

      if (entry.state === PLAYER_STATE.PLANE) {
        if (planeState && planeState.active && worldInstance) {
          const bayGroup = worldInstance.getActiveCabinBayGroup();
          if (bayGroup && entry.avatar.root.parent !== bayGroup) {
            bayGroup.add(entry.avatar.root);
          }
          if (entry.cabinDisembarking) {
            entry.localCabinProg = Math.min(
              1,
              Math.max(entry.localCabinProg || 0, entry.serverCabinProg || 0) + dt / (CABIN_DISEMBARK_MS / 1000)
            );
          } else {
            entry.localCabinProg = 0;
          }
          const localPose = worldInstance.sampleCabinDisembarkLocalPose(entry.seatIndex, entry.localCabinProg);
          this.showAvatar(entry);
          entry.avatar.root.position.set(localPose.x, localPose.y, localPose.z);
          entry.avatar.root.rotation.set(0, localPose.yaw, 0);
          entry.avatar.setWeapon(entry.equipped);
          const cabinMode = localPose.phase === 'sit' ? 'seated' : localPose.phase;
          // En la bodega todos van cerca: cada fotograma (en los teléfonos, cada 3: van sentados). Fuera de cámara ni se
          // dibujan ni casi se animan; antes, los 25 enteros en cada fotograma, también los de detrás
          let cabinStride = 1;
          if (camera && bayGroup) {
            bayGroup.updateWorldMatrix(true, false);
            _lodSphere.center.set(localPose.x, localPose.y + 0.9, localPose.z).applyMatrix4(bayGroup.matrixWorld);
            _lodSphere.radius = AVATAR_CULL_RADIUS;
            const onScreen = _lodFrustum.intersectsSphere(_lodSphere);
            cabinStride = onScreen ? ((worldInstance.animLodScale ?? 1) < 0.6 ? 3 : 1) : ANIM_LOD_HIDDEN_FAR_STRIDE;
            cullRemoteAvatar(entry, onScreen, false);
            if (onScreen) syncAvatarLod(entry.avatar, soldierPixels(_lodSphere.center.distanceTo(camera.position), camera.fov, worldInstance.viewHeightPx || 1080));
          }
          entry.avatar.setAnimationStride?.(cabinStride);
          const seatWorldYaw = (planeState.yaw || 0) + (localPose.yaw || 0);
          const relCabinYaw = Math.atan2(Math.sin((entry.yaw || 0) - seatWorldYaw), Math.cos((entry.yaw || 0) - seatWorldYaw));
          entry.avatar.setLookYawOffset?.(localPose.phase === 'sit' ? relCabinYaw : 0);
          entry.avatar.animate(localPose.walkCycle, 'plane', entry.equipped, entry.pitch || 0, cabinMode, dt, false, false, false);
          updateOverheadPlate(entry.avatar, camera, this.relationTo(entry));
        } else {
          this.hideAvatar(entry);
        }
        continue;
      }

      // Al desacoplarse de la rampa hacia skydiving/ground, reanclar el avatar al espacio global de la escena
      entry.cabinDisembarking = false;
      entry.localCabinProg = 0;
      if (entry.avatar.root.parent !== this.scene) {
        this.scene.add(entry.avatar.root);
      }

      let horizSpeed = 0;
      let sampleVy = 0;
      if (hasSample) {
        // Posición, velocidad y orientación interpoladas entre los snapshots que rodean renderTime
        entry.yaw = _sample.yaw;
        entry.avatar.root.position.set(_sample.x, _sample.y, _sample.z);
        horizSpeed = Math.hypot(_sample.vx || 0, _sample.vz || 0);
        sampleVy = _sample.vy || 0;
        entry.horizSpeed = horizSpeed;
      }

      if (mapData) {
        const curX = entry.avatar.root.position.x;
        const curY = entry.avatar.root.position.y;
        const curZ = entry.avatar.root.position.z;
        const minG = mapData.getTerrainHeightAt
          ? mapData.getTerrainHeightAt(curX, curZ)
          : mapData.getGroundHeightAt(curX, curZ, curY);
        if (entry.avatar.root.position.y < minG) {
          entry.avatar.root.position.y = minG;
        }
      }

      this.showAvatar(entry);
      entry.avatar.root.rotation.set(0, entry.yaw, 0);
      // Sentado en un vehículo: el cuerpo hacia el morro (como se dibuja el vehículo) y la cabeza hacia donde mira
      if (entry.state === PLAYER_STATE.VEHICLE) {
        const drawn = this.vehicleView?.drawnHeading(entry.vehicleId);
        const vh = drawn == null ? null : drawn + seatFacing(this.vehicleView.get(entry.vehicleId)?.type, entry.seat);
        if (vh != null) {
          entry.avatar.root.rotation.set(0, vh, 0);
          const ve = this.vehicleView.get(entry.vehicleId);
          this.vehicleView.orientSeated(ve, seatFacing(ve?.type, entry.seat), entry.avatar.root);
          entry.avatar.setLookYawOffset?.(Math.atan2(Math.sin(entry.yaw - vh), Math.cos(entry.yaw - vh)));
        }
      }
      // Conductor: manos en los mandos del vehículo tal como se dibuja (tarea 16: siguen al volante, al gas, al cíclico)
      const seatVeh = entry.state === PLAYER_STATE.VEHICLE ? this.vehicleView?.get(entry.vehicleId) : null;
      entry.avatar.setVehicleSeat?.(seatVeh?.root ?? null, seatVeh?.type, entry.seat);
      entry.avatar.setWeapon(entry.equipped);
      updateOverheadPlate(entry.avatar, camera, downedBody ? 'down' : this.relationTo(entry));

      let effectiveMode =
        entry.isSwimming && entry.moveMode !== MOVE_MODE.SWIM && entry.moveMode !== MOVE_MODE.SWIM_FAST && entry.moveMode !== MOVE_MODE.SWIM_IDLE
          ? MOVE_MODE.SWIM
          : entry.moveMode;

      // Reviviendo a un compañero: de rodillas junto al cuerpo con el botiquín en la mano
      const revivingPose = entry.reviving && entry.alive && entry.state === PLAYER_STATE.GROUND;
      if (revivingPose) {
        effectiveMode = MOVE_MODE.REVIVING;
      } else if (effectiveMode === MOVE_MODE.DIVE) {
        // Plancha en el aire: pose tumbada (soldierClips trata DIVE como cuerpo a tierra)
      } else if (isProneMoveMode(effectiveMode)) {
        // Cuerpo a tierra: arrastrándose o quieto según la velocidad real del avatar
        if (hasSample) effectiveMode = horizSpeed >= 0.12 ? MOVE_MODE.PRONE_CRAWL : MOVE_MODE.PRONE_IDLE;
      } else if (hasSample && entry.state === PLAYER_STATE.GROUND && !entry.isSwimming && !entry.isSliding && effectiveMode !== MOVE_MODE.VAULT) {
        if (Math.abs(sampleVy) > 2.4 && _sample.data?.onGround === false) {
          effectiveMode = sampleVy > 0.5 ? MOVE_MODE.JUMP : MOVE_MODE.FALL;
        } else if (horizSpeed >= ANIMATION_FEEL_CONFIG.sprintWeightThreshold) {
          effectiveMode = entry.isCrouching ? MOVE_MODE.CROUCH_WALK : MOVE_MODE.SPRINT;
        } else if (horizSpeed >= ANIMATION_FEEL_CONFIG.minMoveSpeedForWalk) {
          effectiveMode = entry.isCrouching ? MOVE_MODE.CROUCH_WALK : MOVE_MODE.WALK;
        } else if (horizSpeed < 0.12 && (effectiveMode === MOVE_MODE.WALK || effectiveMode === MOVE_MODE.SPRINT || effectiveMode === MOVE_MODE.CROUCH_WALK)) {
          effectiveMode = entry.isCrouching ? MOVE_MODE.CROUCH_IDLE : MOVE_MODE.IDLE;
        }
      }

      // Integrar y adelantar ligeramente la fase de zancada según el vector de velocidad real del avatar remoto
      let animPhaseToRender = entry.animWalk;
      if (hasSample) {
        const stepRate =
          effectiveMode === MOVE_MODE.SWIM || effectiveMode === MOVE_MODE.SWIM_FAST
            ? (effectiveMode === MOVE_MODE.SWIM_FAST ? 7.5 : 5.2)
            : effectiveMode === MOVE_MODE.SPRINT
            ? 13.0 * Math.max(0.65, Math.min(1.25, horizSpeed / 8.2))
            : effectiveMode === MOVE_MODE.CROUCH_WALK
            ? 7.0 * Math.max(0.55, Math.min(1.25, horizSpeed / 3.4))
            : horizSpeed >= ANIMATION_FEEL_CONFIG.minMoveSpeedForWalk
            ? 9.5 * Math.max(0.50, Math.min(1.25, horizSpeed / 5.5))
            : 0;
        if (_sample.teleported) {
          entry.localWalkPhase = entry.animWalk || 0;
        } else if (stepRate > 0) {
          entry.localWalkPhase = (entry.localWalkPhase || entry.animWalk || 0) + dt * stepRate;
        }
        const basePhase = stepRate > 0 ? entry.localWalkPhase : entry.animWalk;
        animPhaseToRender = basePhase + stepRate * ANIMATION_FEEL_CONFIG.remoteAnimLeadSec;
      }

      if (entry.avatar.setAnimationStride) {
        let stride = 1;
        if (camera) {
          const p = entry.avatar.root.position;
          const chute = entry.state === PLAYER_STATE.PARACHUTING;
          _lodSphere.center.set(p.x, p.y + (chute ? 3 : 0.9), p.z);
          _lodSphere.radius = chute ? AVATAR_CULL_RADIUS_CHUTE : AVATAR_CULL_RADIUS;
          const e = camera.matrixWorld.elements;
          const dist = Math.hypot(p.x - e[12], p.y + 0.9 - e[13], p.z - e[14]);
          // Con el alivio de rendimiento (core/perfRelief.js) los escalones del detalle de animación llegan antes
          const onScreen = _lodFrustum.intersectsSphere(_lodSphere);
          const animScale = worldInstance?.animLodScale ?? 1;
          stride = animationStride(dist / animScale, onScreen, lodZoom);
          // En los teléfonos, fuera de cámara casi nada: al volver a verse se anima en ese mismo fotograma con todo lo pendiente
          if (!onScreen && animScale < 0.6) stride *= 4;
          // Malla según lo que mide en pantalla (avatarLod.js)
          if (onScreen) syncAvatarLod(entry.avatar, soldierPixels(dist, camera.fov, worldInstance?.viewHeightPx || 1080));
          // Con el detalle dinámico bajo (core/detailScaler.js) o con alivio las sombras de soldados llegan menos lejos
          const shadowReach = (0.4 + 0.6 * (worldInstance?.detailScale ?? 1)) * (worldInstance?.avatarShadowScale ?? 1);
          entry.avatar.setCastShadows?.(avatarCastsShadow(dist / shadowReach, lodZoom, entry.avatar.castsShadows));
          cullRemoteAvatar(entry, onScreen, entry.avatar.castsShadows);
        }
        entry.avatar.setAnimationStride(stride);
      }

      if (hasSample && (entry.state === PLAYER_STATE.SKYDIVING || entry.state === PLAYER_STATE.PARACHUTING)) {
        const sy = Math.sin(entry.yaw || 0);
        const cy = Math.cos(entry.yaw || 0);
        const svx = _sample.vx || 0;
        const svz = _sample.vz || 0;
        const fwdV = svx * sy + svz * cy;
        const rightV = -svx * cy + svz * sy;
        entry.airControl.vy = sampleVy;
        entry.airControl.moveFwd = Math.max(-1, Math.min(1, (fwdV - 7.0) / 14.0));
        entry.airControl.moveSide = Math.max(-1, Math.min(1, rightV / 14.0));
      } else {
        entry.airControl.vy = sampleVy;
        entry.airControl.moveFwd = 0;
        entry.airControl.moveSide = 0;
      }

      entry.avatar.setDeployLoaded?.(!(entry.mag <= 0));
      entry.avatar.setAds?.(Boolean(entry.ads)); // apuntando con la mira: el arma a la cara (tpCarry.js)
      // Reanimando: las manos al pecho del compañero caído y el cuerpo hacia él (soldierAvatar.setReviveTarget)
      syncReviveTarget(entry.avatar, revivingPose, revivingPose ? this.reviveTargetEntry(entry.revivingId) : null);
      entry.avatar.setDowned?.(entry.downed > 0);
      entry.avatar.animate(
        animPhaseToRender,
        entry.state,
        entry.equipped,
        entry.pitch,
        effectiveMode,
        dt,
        entry.isSliding,
        entry.isCrouching,
        entry.isHealing || revivingPose,
        horizSpeed,
        entry.reloading
          ? Math.min(1, (performance.now() - (entry.reloadStartLocal || 0)) / Math.max(1, entry.reloadPlan?.durationMs || WEAPONS[entry.equipped]?.reloadMs || 1500))
          : -1,
        entry.airControl
      );
      // Escudo antidisturbios en el brazo o a la espalda (shieldProp.js)
      syncShieldProp(entry.avatar, { hp: entry.shield || 0, equipped: entry.equipped, state: entry.state, alive: entry.alive, healing: entry.isHealing, moveMode: entry.moveMode, emote: entry.avatar.emoteId, drone: entry.drone });
      // Lo dibujado, para la repetición al morir (replayRecorder.js)
      entry.drawnMode = effectiveMode;
      entry.drawnPhase = animPhaseToRender;
      entry.drawnSpeed = horizSpeed;
      entry.drawnFrame = this.drawFrame;

      if ((entry.isSwimming || effectiveMode === MOVE_MODE.SWIM || effectiveMode === MOVE_MODE.SWIM_FAST || effectiveMode === MOVE_MODE.SWIM_IDLE) && worldInstance) {
        const swimMoving = effectiveMode === MOVE_MODE.SWIM || effectiveMode === MOVE_MODE.SWIM_FAST;
        entry.waterRippleAccum += dt;
        if (entry.waterRippleAccum >= (swimMoving ? 0.14 : 0.34)) {
          entry.waterRippleAccum = 0;
          worldInstance.spawnWaterRipples?.(
            entry.avatar.root.position.x,
            entry.avatar.root.position.z,
            swimMoving,
            0.8
          );
        }
      }

      if (entry.isSliding && worldInstance) {
        entry.dustAccum += dt;
        if (entry.dustAccum >= 0.08) {
          entry.dustAccum = 0;
          worldInstance.spawnSlideDust(
            entry.avatar.root.position.x,
            entry.avatar.root.position.y,
            entry.avatar.root.position.z,
            entry.yaw
          );
        }
      }

      if (entry.isHealing && worldInstance) {
        entry.healPartAccum += dt;
        if (entry.healPartAccum >= 0.10) {
          entry.healPartAccum = 0;
          worldInstance.spawnHealParticles(
            entry.avatar.root.position.x,
            entry.avatar.root.position.y,
            entry.avatar.root.position.z
          );
        }
      }
    }
  }

  /** Transporte actual de Socket.IO ('websocket' o 'polling'), o null sin conexión (?perf). */
  get transportName() {
    return this.socket?.io?.engine?.transport?.name ?? null;
  }

  // Reutiliza buffer preasignado (cero arrays u objetos nuevos en cada frame de animate)
  getRemoteEntityList() {
    this._remoteEntityBuffer.length = 0;
    for (const entry of this.remotePlayers.values()) {
      if (entry.alive && entry.state === PLAYER_STATE.GROUND) {
        entry.entityProxy.x = entry.avatar.root.position.x;
        entry.entityProxy.y = entry.avatar.root.position.y;
        entry.entityProxy.z = entry.avatar.root.position.z;
        this._remoteEntityBuffer.push(entry.entityProxy);
      }
    }
    // Vehículos: no se atraviesan a pie
    this.vehicleView?.pushBodyProxies(this._remoteEntityBuffer);
    return this._remoteEntityBuffer;
  }

  /**
   * A cuántos metros de la cámara está lo que hay bajo la cruz: el jugador (su cuerpo como se dibuja: shared/hitbox.js) o el
   * vehículo más cercano en esa línea, o `maxDist`. En tercera persona la bala sale del arma, no de la cámara: tiene que ir a
   * ese punto. Antes iba a la pared o al cerro de detrás y, de camino, pasaba al lado de quien se tenía en la mira.
   * @param {{ x: number, y: number, z: number }} origin
   * @param {{ x: number, y: number, z: number }} dir
   * @param {number} maxDist
   * @param {string | null} [ownVehicleId] el que lleva uno mismo no cuenta
   */
  aimDistance(origin, dir, maxDist, ownVehicleId = null) {
    let best = maxDist;
    for (const e of this.remotePlayers.values()) {
      if (!e.alive || !e.avatar || e.state === PLAYER_STATE.PLANE) continue;
      const root = e.avatar.root;
      _aimBody.x = root.position.x;
      _aimBody.y = root.position.y;
      _aimBody.z = root.position.z;
      _aimBody.yaw = root.rotation.y;
      _aimBody.pitch = e.pitch || 0;
      _aimBody.pose = hitboxPoseOf(e);
      const hit = rayHitsBody(origin, dir, _aimBody, best);
      if (hit && hit.dist < best) best = hit.dist;
    }
    return this.vehicleView?.aimDistance?.(origin, dir, best, ownVehicleId) ?? best;
  }

  clearRemoteAvatars() {
    for (const entry of this.remotePlayers.values()) {
      entry.avatar.root.removeFromParent();
      entry.avatar.dispose?.();
    }
    this.remotePlayers.clear();
  }

  /**
   * Compañero que se reanima, por id: otro jugador remoto o el propio jugador local (localReviveTarget). null si no está.
   * @param {string | null} id
   * @returns {{ avatar?: any, alive?: boolean } | null}
   */
  reviveTargetEntry(id) {
    if (!id) return null;
    if (id === this.selfId) return this.localReviveTarget?.() ?? null;
    return this.remotePlayers.get(id) ?? null;
  }

  sendPlayerState(localPlayer) {
    const now = performance.now();
    // Cada ~33 ms (2 pasos de simulación): el servidor los consume a ritmo fijo (cola por tick), así que enviar
    // en lotes más pequeños reduce la latencia del movimiento y mantiene la cola pareja
    if (now - this.lastSendTime < 33) return;
    this.lastSendTime = now;

    if (!localPlayer.active || !localPlayer.alive) return;

    // Un fotograma lento (hasta 0.25 s = 15 pasos, core/loop.js) deja más pasos de los 12 que caben en un paquete
    // (server/validation.js): se mandan en varios, hasta MAX_INPUT_PACKETS_PER_SEND, para que no se acumulen
    for (let i = 0; i < MAX_INPUT_PACKETS_PER_SEND; i++) {
      const steps = localPlayer.flushPendingNetworkSteps?.();
      if (localPlayer.state !== PLAYER_STATE.PLANE && (!steps || steps.length === 0)) return;

      this.socket.emit(C2S.PLAYER_INPUT, {
        // Bailando, el cuerpo sigue mirando a donde empezó aunque la cámara orbite (player/emotes.js)
        yaw: Math.round((localPlayer.netYaw ?? localPlayer.yaw) * 10000) / 10000,
        pitch: Math.round(localPlayer.pitch * 10000) / 10000,
        steps: steps && steps.length > 0 ? steps : undefined
      });
      if (!steps || !localPlayer.pendingNetSteps?.length) return;
    }
  }

  sendSlideState(active) {
    this.socket.emit(C2S.PLAYER_SLIDE, { active });
  }

  /** Envía la apariencia de armas elegida (el servidor la valida y la reparte en el snapshot). */
  sendWeaponSkins(skins) {
    this.socket.emit(C2S.SET_WEAPON_SKINS, { skins });
  }

  /** Personaje y arma inicial elegidos en la sala. */
  sendLoadout(loadout) {
    this.socket.emit(C2S.SET_LOADOUT, loadout);
  }

  joinLobby(name) {
    this.lastJoinName = name;
    // Ya dentro (cambio de apodo): la ficha se guarda para cuando haga falta
    const token = this._joined ? null : this.resume.get();
    if (token) this._resuming = true;
    this.socket.emit(C2S.JOIN_LOBBY, token ? { name, resume: token } : { name });
  }

  /** Lo privado del propio jugador (SELF_STATE), en su fila de una lista completa de jugadores. */
  mergeSelf(players) {
    const me = players?.[this.selfId];
    if (me && this.tickDecoder.self) Object.assign(me, this.tickDecoder.self);
  }

  /** Faltan datos para reconstruir el world_tick (reconexión): se pide completo, como mucho una vez por segundo. */
  requestKeyframe() {
    const now = performance.now();
    if (now - this._resyncAskedAt < 1000) return;
    this._resyncAskedAt = now;
    this.socket.emit(C2S.WORLD_RESYNC);
  }

  /**
   * ¿Sigue viva la conexión? Al volver de la pantalla bloqueada o de cambiar de red, el socket puede parecer abierto y estar
   * muerto (Socket.IO tarda hasta 30 s en darse cuenta): sin respuesta en ALIVE_TIMEOUT_MS se cierra y se reconecta ya.
   */
  checkAlive() {
    const s = this.socket;
    if (!s.connected || this._checkingAlive) return;
    this._checkingAlive = true;
    const engine = s.io.engine;
    s.timeout(ALIVE_TIMEOUT_MS).emit(C2S.ALIVE, (err) => {
      this._checkingAlive = false;
      if (err && s.connected && s.io.engine === engine) engine.close();
    });
  }

  /** Pregunta al servidor y llama a `reply` cuando responde (ping del HUD: pingMeter.js). @returns {boolean} false sin conexión */
  askAlive(reply) {
    if (!this.socket.connected) return false;
    this.socket.emit(C2S.ALIVE, reply);
    return true;
  }

  configureBots(payload) {
    this.socket.emit(C2S.CONFIGURE_BOTS, payload);
  }

  addBot() {
    this.socket.emit(C2S.ADD_BOT);
  }

  clearBots() {
    this.socket.emit(C2S.CLEAR_BOTS);
  }

  /** Anfitrión: expulsar a otro jugador de la sala. */
  kickPlayer(targetId) {
    if (targetId) this.socket.emit(C2S.KICK_PLAYER, { targetId });
  }

  /** Práctica: poner los muñecos de tiro delante de uno. */
  practiceDummiesHere() {
    this.socket.emit(C2S.PRACTICE_DUMMIES_HERE, {});
  }

  /** Pide un gesto (baile) de shared/emotes.js, o lo corta con null; seq: último paso de entrada al pedirlo. */
  /** Marca (shared/pings.js): la reenvía el servidor a ti y a tus compañeros. */
  sendPing(ping) {
    this.socket.emit(C2S.PLAYER_PING, ping);
  }

  sendEmote(id, seq) {
    this.socket.emit(C2S.PLAYER_EMOTE, Number.isFinite(seq) && id ? { id, seq } : { id: id ?? null });
  }

  /** Anfitrión: ceder el mando de la sala a otro jugador. */
  transferHost(targetId) {
    if (targetId) this.socket.emit(C2S.TRANSFER_HOST, { targetId });
  }

  startGame(options = {}) {
    if (typeof options === 'boolean') {
      this.socket.emit(C2S.START_GAME, { autoFillBots: options });
    } else {
      this.socket.emit(C2S.START_GAME, options);
    }
  }

  requestJump() {
    this.socket.emit(C2S.PLAYER_JUMP);
  }

  requestShoot(payload) {
    // viewTime: instante del servidor que se veía en pantalla al disparar
    this.socket.emit(C2S.PLAYER_SHOOT, { ...payload, viewTime: this.lastRenderTime ?? undefined });
  }

  /** Disparo del arma del puesto del vehículo (shared/vehicleWeapons.js): { w, dir }. */
  requestVehicleFire(payload) {
    this.socket?.emit(C2S.VEHICLE_FIRE, { ...payload, viewTime: this.lastRenderTime ?? undefined });
  }

  /** Elige qué explosivo lanzable va en la mano (el servidor comprueba que lo tenga). */
  selectThrowable(type) {
    if (type) this.socket.emit(C2S.PLAYER_SELECT_THROWABLE, { type });
  }

  /** Detonador del C4: estallan todas las cargas pegadas del jugador (el servidor decide cuáles). */
  detonateCharges() {
    this.socket?.emit(C2S.PLAYER_DETONATE, {});
  }

  requestReload() {
    this.socket.emit(C2S.PLAYER_RELOAD);
  }

  /** Mensaje para el chat de la sala. */
  sendLobbyChat(text) {
    if (typeof text === 'string' && text.trim()) this.socket.emit(C2S.LOBBY_CHAT, { text });
  }

  /** Suelta el arma en la mano (queda en el suelo para que la recoja otro). */
  dropWeapon() {
    this.socket.emit(C2S.PLAYER_DROP_WEAPON);
  }

  requestSwitchWeapon(weapon) {
    this.socket.emit(C2S.PLAYER_SWITCH_WEAPON, { weapon });
  }

  requestHeal(itemType = 'medkit') {
    this.socket.emit(C2S.PLAYER_HEAL, { itemType });
  }

  cancelHeal() {
    this.socket.emit(C2S.PLAYER_CANCEL_HEAL);
  }

  requestPickup(lootId) {
    if (lootId) this.socket.emit(C2S.PLAYER_PICKUP, { lootId });
  }

  /** Caja militar: tomar una entrada (índice) o todo ('all'). */
  requestCrateTake(lootId, index) {
    if (lootId) this.socket.emit(C2S.CRATE_TAKE, { lootId, index });
  }

  // Vehículos (server/room/vehicles.js)
  vehicleEnter(vehicleId) {
    if (vehicleId) this.socket.emit(C2S.VEHICLE_ENTER, { vehicleId });
  }

  vehicleExit() {
    this.socket.emit(C2S.VEHICLE_EXIT);
  }

  vehicleSeat() {
    this.socket.emit(C2S.VEHICLE_SEAT);
  }

  /** J / K: despliega el dron guardado o entra / sale de su cámara. */
  droneUse(type) {
    this.socket.emit(C2S.DRONE_USE, { type });
  }

  /** Mando del dron que se controla (20 por segundo). */
  droneInput(input) {
    this.socket.emit(C2S.DRONE_INPUT, input);
  }

  /** Disparo del Halcón hacia donde apunta su cámara. */
  droneFire(weapon, dir) {
    this.socket.emit(C2S.DRONE_FIRE, { weapon, dir });
  }

  vehicleFlip(vehicleId) {
    if (vehicleId) this.socket.emit(C2S.VEHICLE_FLIP, { vehicleId });
  }

  requestInteractDoor(doorId) {
    if (doorId) this.socket.emit(C2S.PLAYER_INTERACT_DOOR, { doorId });
  }

  requestBreakWindow(windowId) {
    if (windowId) this.socket.emit(C2S.PLAYER_BREAK_WINDOW, { windowId });
  }

  /** Abandonar la partida en curso (queda eliminado). */
  forfeit() {
    this.socket.emit(C2S.PLAYER_FORFEIT);
  }

  resetLobby() {
    this.socket.emit(C2S.RESET_LOBBY);
  }

  // ---- Modo Equipos ----
  /** Elegir bando en la sala ('A', 'B' o null para que lo reparta el servidor). */
  setTeam(team) {
    this.socket.emit(C2S.SET_TEAM, { team });
  }

  /** Anfitrión: pasar a otro jugador de bando. */
  moveToTeam(targetId, team) {
    if (targetId) this.socket.emit(C2S.MOVE_TEAM, { targetId, team });
  }

  /** Anfitrión: opciones del modo Equipos. */
  setTeamConfig(config) {
    this.socket.emit(C2S.SET_TEAM_CONFIG, { config });
  }

  /** Mantener (active) o soltar la tecla de revivir junto al cuerpo de un aliado. */
  teamRevive(targetId, active) {
    if (targetId) this.socket.emit(C2S.TEAM_REVIVE, { targetId, active: Boolean(active) });
  }
}
