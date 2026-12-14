// shared/protocol.js
// Protocolo de red compartido por servidor (Node) y cliente (navegador): nombres de los mensajes Socket.IO y
// cuantización de números en los snapshots. Los valores en cable son EXACTAMENTE los mismos strings de siempre;
// centralizarlos evita errores tipográficos silenciosos (un evento mal escrito nunca llega y no da error).
// @ts-check

/** Mensajes cliente -> servidor. */
export const C2S = Object.freeze({
  /** { name, resume?: ficha de LOBBY_JOINED para volver a su jugador tras un corte (server/connections.js) } */
  JOIN_LOBBY: 'join_lobby',
  /** ¿Sigue viva la conexión? Con acuse de recibo (al volver de la pantalla bloqueada). */
  ALIVE: 'alive',
  CONFIGURE_BOTS: 'configure_bots',
  ADD_BOT: 'add_bot',
  CLEAR_BOTS: 'clear_bots',
  START_GAME: 'start_game',
  RESET_LOBBY: 'reset_lobby',
  PLAYER_FORFEIT: 'player_forfeit',
  /** Faltó algún world_tick (reconexión): pide un fotograma clave solo para él (shared/snapshotCodec.js). */
  WORLD_RESYNC: 'world_resync',
  PLAYER_INPUT: 'player_input',
  PLAYER_JUMP: 'player_jump',
  PLAYER_SLIDE: 'player_slide',
  PLAYER_SHOOT: 'player_shoot',
  PLAYER_RELOAD: 'player_reload',
  PLAYER_SWITCH_WEAPON: 'player_switch_weapon',
  PLAYER_HEAL: 'player_heal',
  PLAYER_CANCEL_HEAL: 'player_cancel_heal',
  PLAYER_PICKUP: 'player_pickup',
  CRATE_TAKE: 'crate_take', // { lootId, index: número de entrada | 'all' }
  PLAYER_DROP_WEAPON: 'player_drop_weapon',
  LOBBY_CHAT: 'lobby_chat',
  PLAYER_INTERACT_DOOR: 'player_interact_door',
  PLAYER_BREAK_WINDOW: 'player_break_window',
  SET_WEAPON_SKINS: 'set_weapon_skins',
  SET_LOADOUT: 'set_loadout',
  PLAYER_SELECT_THROWABLE: 'player_select_throwable',
  // Detonador del C4 (tarea 17): estallan todas las cargas pegadas del jugador (sin datos)
  PLAYER_DETONATE: 'player_detonate',
  KICK_PLAYER: 'kick_player',
  TRANSFER_HOST: 'transfer_host',
  PRACTICE_DUMMIES_HERE: 'practice_dummies_here',
  /** Marca (shared/pings.js): { kind: 'enemy'|'loot'|'vehicle'|'go', x, y, z, label?, targetId? } */
  PLAYER_PING: 'player_ping',
  PLAYER_EMOTE: 'player_emote', // { id: gesto de shared/emotes.js | null para cortarlo, seq?: último paso de entrada }
  // Vehículos (server/room/vehicles.js): subir { vehicleId }, bajar, siguiente asiento, enderezar { vehicleId }
  VEHICLE_ENTER: 'vehicle_enter',
  VEHICLE_EXIT: 'vehicle_exit',
  VEHICLE_SEAT: 'vehicle_seat',
  VEHICLE_FLIP: 'vehicle_flip',
  // Arma del puesto del vehículo que maneja (shared/vehicleWeapons.js): { w: 0 clic izquierdo | 1 derecho, dir, viewTime }
  VEHICLE_FIRE: 'vehicle_fire',
  // Modo Equipos
  SET_TEAM: 'set_team',
  MOVE_TEAM: 'move_team',
  SET_TEAM_CONFIG: 'set_team_config',
  TEAM_REVIVE: 'team_revive',
  // Drones (server/room/drones.js): J/K { type } despliega o entra/sale de su cámara; mando { mx, mz, up, yaw, pitch };
  // disparo del Halcón { weapon, dir }
  DRONE_USE: 'drone_use',
  DRONE_INPUT: 'drone_input',
  DRONE_FIRE: 'drone_fire',
  /** Diagnóstico de un cliente abierto con ?perf: resumen de rendimiento para la consola del servidor (server/perfReport.js) */
  PERF_REPORT: 'perf_report'
});

/** Mensajes servidor -> cliente. */
export const S2C = Object.freeze({
  NETWORK_INFO: 'network_info',
  LOBBY_JOINED: 'lobby_joined',
  LOBBY_STATE: 'lobby_state',
  GAME_STARTED: 'game_started',
  JOINED_MIDGAME: 'joined_midgame',
  /** De vuelta en su partida tras un corte: el mundo como está ahora y su inventario (server/room/lobby.js). */
  RESUMED: 'resumed',
  WORLD_TICK: 'world_tick',
  /** Lo privado del propio jugador (munición de reserva, curas, explosivos, accesorios), solo al cambiar. */
  SELF_STATE: 'self_state',
  PLAYER_JUMPED: 'player_jumped',
  PLAYER_SLID: 'player_slid',
  PLAYER_CABIN_DISEMBARK: 'player_cabin_disembark',
  LOOT_PICKED: 'loot_picked',
  LOOT_SPAWNED: 'loot_spawned',
  CRATE_TAKEN: 'crate_taken', // contenido nuevo de una caja (y el inventario de quien tomó)
  GIFT_OPENED: 'gift_opened', // un regalo se abrió (queda desarmado); sus objetos llegan en loot_spawned
  DRONE_ITEMS: 'drone_items', // drones guardados del jugador, cuál tiene en el aire y si lo controla (+ aviso)
  DRONE_DESTROYED: 'drone_destroyed', // un dron cayó (derribado, estrellado, sin dueño o se retiró)
  DRONE_FIRED: 'drone_fired', // el Halcón lanzó un arma hacia el punto del láser
  BRIDGE_DAMAGED: 'bridge_damaged', // cayeron tramos de un puente { bridge, sections, x, y, z } (server/room/bridges.js)
  AIRDROP_INBOUND: 'airdrop_inbound', // avión de suministros en camino: ruta, altura y tiempos (server/room/airdrops.js)
  AIRDROP_LANDED: 'airdrop_landed', // el paquete tocó suelo: ya es una caja de botín
  WEAPON_DROPPED: 'weapon_dropped',
  LOBBY_CHAT_MESSAGE: 'lobby_chat_message',
  LOBBY_CHAT_HISTORY: 'lobby_chat_history',
  DOOR_STATE_CHANGED: 'door_state_changed',
  WINDOW_BROKEN: 'window_broken',
  HOUSE_CHUNKS_DESTROYED: 'house_chunks_destroyed',
  /** Marca de un compañero o propia: { id, from, name, kind, x, y, z, label?, targetId? } */
  PING: 'ping',
  SHOT_FIRED: 'shot_fired',
  PLAYER_DAMAGED: 'player_damaged',
  PLAYER_ELIMINATED: 'player_eliminated',
  WILDLIFE_HIT: 'wildlife_hit',
  WILDLIFE_AGGRO: 'wildlife_aggro',
  WILDLIFE_ATTACK: 'wildlife_attack',
  WILDLIFE_KILLED: 'wildlife_killed',
  RELOAD_COMPLETE: 'reload_complete',
  /** Munición que entró durante una recarga que sigue (cargador dentro, cada cartucho de la escopeta). */
  AMMO_UPDATE: 'ammo_update',
  /** Vehículo destruido: explosión en (x, y, z); killerId = quien lo destruyó. */
  VEHICLE_DESTROYED: 'vehicle_destroyed',
  /** Alguien empuja un vehículo volcado (cada aviso aceptado de mantener E): { vehicleId, playerId, done }. */
  VEHICLE_FLIP_PUSH: 'vehicle_flip_push',
  HEAL_STARTED: 'heal_started',
  HEAL_CANCELLED: 'heal_cancelled',
  PLAYER_HEALED: 'player_healed',
  GAME_OVER: 'game_over',
  EXPLOSION: 'explosion',
  AREA_EFFECT: 'area_effect',
  STUNNED: 'stunned',
  PLAYER_BURNING: 'player_burning',
  /**
   * Alguien lanzó o colocó un explosivo: { playerId, type, placed } (gesto en tercera persona: agacharse a colocar si
   * placed, si no lanzar).
   */
  PLAYER_THREW: 'player_threw',
  /** Alguien pulsó su detonador de C4: { playerId } (su avatar saca el detonador y lo pulsa; se oye el clic cerca). */
  EXPLOSIVE_DETONATOR: 'explosive_detonator',
  RETURNED_TO_LOBBY: 'returned_to_lobby',
  KICKED: 'kicked',
  // Modo Equipos
  TEAM_ROUND_OVER: 'team_round_over',
  TEAM_REVIVE_STATE: 'team_revive_state',
  TEAM_REVIVED: 'team_revived',
  TEAM_DOWNED: 'team_downed'
});

/**
 * Redondea a `decimals` decimales para reducir el tamaño del JSON en cable (snapshots a 20 Hz).
 * Equivale a `Number(value.toFixed(decimals))`, con -0 convertido en 0 (el códec binario no distingue el signo del cero).
 * @param {number} value
 * @param {number} decimals
 * @returns {number}
 */
export function quantize(value, decimals) {
  return Number(value.toFixed(decimals)) + 0;
}
