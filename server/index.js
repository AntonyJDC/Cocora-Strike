// server/index.js
// Servidor HTTP (Express) + WebSockets (Socket.IO) con soporte completo para Red Local (LAN / Wi-Fi)
// Escucha explícitamente en 0.0.0.0 e imprime en consola las direcciones IPv4 detectadas automáticamente.

import express from 'express';
import http from 'http';
import os from 'os';
import path from 'path';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import { monitorEventLoopDelay } from 'perf_hooks';
import { Server } from 'socket.io';
import { GameRoom } from './gameRoom.js';
import { RateLimiter, sanitizers, guardedHandler, MAX_CLIENT_MESSAGE_BYTES } from './validation.js';
import { C2S, S2C } from '../shared/protocol.js';
import { initPhysicsEngine } from '../shared/physics/rapierWorld.js';
import { NavService } from './nav/navService.js';
import { computeBuildId } from './buildId.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
// Versión del código del cliente: los navegadores recargan solos si cambia (ver ./buildId.js)
const BUILD_ID = computeBuildId(ROOT_DIR);

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const [ifaceName, entries] of Object.entries(nets)) {
    if (!entries) continue;
    for (const net of entries) {
      const familyV4 = net.family === 'IPv4' || net.family === 4;
      if (familyV4 && !net.internal) {
        addresses.push({ interface: ifaceName, address: net.address });
      }
    }
  }
  // Priorizar rangos típicos de Wi-Fi / LAN doméstica (192.168.x.x / 10.x.x.x)
  addresses.sort((a, b) => {
    const score = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
    return score(a.address) - score(b.address);
  });
  return addresses;
}

const app = express();
const server = http.createServer(app);
// Wi-Fi/LAN inestable: con connectionStateRecovery un corte breve (< RECONNECT_GRACE_MS) recupera el MISMO id de
// socket y los paquetes perdidos; mientras tanto el jugador sigue en la sala (ver 'disconnect' más abajo).
// perMessageDeflate apagado: los world_tick ya van comprimidos en binario y deflate solo añadía latencia y CPU.
const RECONNECT_GRACE_MS = 15000;
// Transportes: el cliente entra directo por WebSocket (client/js/net/socketTransport.js); el sondeo HTTP queda solo como
// respaldo para una red que no deje pasar WebSocket (con sondeo las instantáneas llegaban a ráfagas).
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  perMessageDeflate: false,
  // Un mensaje del cliente se parsea y se sanea antes del límite de ritmo: tope de 64 KB (por defecto, 1 MB)
  maxHttpBufferSize: MAX_CLIENT_MESSAGE_BYTES,
  // Latido cada 10 s (por defecto 25) con la espera de siempre (20 s): un teléfono que pierde el Wi-Fi sin cerrar la
  // conexión (cambio de red, pantalla apagada) se da por perdido en ≤ 30 s en vez de 45. Su cuerpo deja antes la partida
  // y, si vuelve, la sesión ya está guardada para recuperarla con el mismo id (connectionStateRecovery). La espera no
  // baja de 20 s: un equipo justo puede tener el hilo principal ocupado >10 s al armar el mapa o empezar la partida, y
  // con 10 s se le cortaba la conexión
  pingInterval: 10000,
  pingTimeout: 20000,
  connectionStateRecovery: { maxDisconnectionDuration: RECONNECT_GRACE_MS, skipMiddlewares: true }
});
/** Eliminaciones aplazadas de jugadores desconectados por la red (id de socket → temporizador). */
const pendingRemovals = new Map();

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Servir Three.js y sus addons (GLTFLoader, OBJLoader, FontLoader, TextGeometry, BufferGeometryUtils) localmente desde node_modules
// Sin icono propio: el navegador lo pide igual y cada carga dejaba dos «404 (Not Found)» en la consola
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use('/vendor/three', express.static(path.join(ROOT_DIR, 'node_modules', 'three', 'build')));
app.use('/vendor/three-addons', express.static(path.join(ROOT_DIR, 'node_modules', 'three', 'examples', 'jsm')));
// Motor de colisión Rapier (WASM embebido, build determinista): el mismo que usa el servidor
// three.quarks (explosiones, client/js/world/quarksExplosions.js) y su núcleo quarks.core
app.use('/vendor/three.quarks', express.static(path.join(ROOT_DIR, 'node_modules', 'three.quarks', 'dist')));
// pmndrs/postprocessing (brillo y nitidez, client/js/core/postFx.js)
app.use('/vendor/postprocessing', express.static(path.join(ROOT_DIR, 'node_modules', 'postprocessing', 'build')));
app.use('/vendor/quarks.core', express.static(path.join(ROOT_DIR, 'node_modules', 'quarks.core', 'dist')));
app.use('/vendor/three-mesh-bvh', express.static(path.join(ROOT_DIR, 'node_modules', 'three-mesh-bvh', 'build')));
// Grafo de animación (Animouse) y sus dependencias ESM, resueltas por el importmap de index.html
app.use('/vendor/animouse', express.static(path.join(ROOT_DIR, 'node_modules', 'animouse', 'dist')));
app.use('/vendor/ferrsign', express.static(path.join(ROOT_DIR, 'node_modules', 'ferrsign', 'dist')));
app.use('/vendor/delaunator', express.static(path.join(ROOT_DIR, 'node_modules', 'delaunator')));
app.use('/vendor/robust-predicates', express.static(path.join(ROOT_DIR, 'node_modules', 'robust-predicates')));
app.use('/vendor/rapier', express.static(path.join(ROOT_DIR, 'node_modules', '@dimforge', 'rapier3d-deterministic-compat', 'dist')));
// Servir estáticamente la carpeta de modelos externos "/Modelos 3D" (soportando espacio codificado %20 en HTTP)
app.use(['/Modelos 3D', '/Modelos%203D'], express.static(path.join(ROOT_DIR, 'Modelos 3D')));
// Servir módulo determinista compartido
app.use('/shared', express.static(path.join(ROOT_DIR, 'shared')));
// Servir frontend estático
app.use(express.static(path.join(ROOT_DIR, 'client')));

// Mundo de colisión Rapier con las mallas reales de las edificaciones GLB: se carga antes de generar el primer mapa.
// PHYSICS=legacy desactiva Rapier y deja los raycasts analíticos anteriores.
if (process.env.PHYSICS !== 'legacy') {
  try {
    await initPhysicsEngine({
      loadAsset: (rel) => fs.readFile(path.join(ROOT_DIR, 'client', 'assets', 'models', rel))
    });
    console.log('[physics] Rapier listo (colisiones exactas con terreno y edificaciones)');
  } catch (err) {
    console.warn('[physics] Rapier no disponible, se usan los raycasts anteriores:', err?.message || err);
  }
}

const room = new GameRoom(io);
// Rutas de los bots por malla de navegación (Recast en otro hilo; desactivable con NAV=0)
if (process.env.NAV !== '0') room.enableNavigation(new NavService());

// Semilla del mapa de la próxima partida: el cliente arma ese mapa al cargar (no tiene que esperar la sala)
app.get('/api/next-seed', (_req, res) => {
  res.json({ seed: room.nextSeed });
});

// Retraso del bucle de eventos (GC, disco, CPU que se lleva el navegador en el mismo portátil): /health?perf
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

app.get('/health', (req, res) => {
  const lanList = getLocalIPv4Addresses().map((n) => `http://${n.address}:${PORT}`);
  const body = {
    status: 'ok',
    phase: room.phase,
    players: room.players.size,
    botDifficulty: room.botDifficulty,
    lanUrls: lanList,
    buildId: BUILD_ID
  };
  // ?perf: duración y retraso del tick (últimos 60 s) y retraso del bucle de eventos (desde el último ?perf=reset)
  if (req.query.perf !== undefined) {
    const ms = (ns) => +(ns / 1e6).toFixed(2);
    body.perf = {
      tick: room.tickStats.snapshot(),
      eventLoopMs: { p50: ms(loopDelay.percentile(50)), p95: ms(loopDelay.percentile(95)), max: ms(loopDelay.max) }
    };
    if (req.query.perf === 'reset') loopDelay.reset();
  }
  res.json(body);
});

io.on('connection', (socket) => {
  // Reconexión recuperada: el jugador nunca salió de la sala, se cancela su eliminación aplazada
  const pending = pendingRemovals.get(socket.id);
  if (pending) {
    clearTimeout(pending);
    pendingRemovals.delete(socket.id);
  }
  const lanList = getLocalIPv4Addresses().map((n) => `http://${n.address}:${PORT}`);
  socket.emit(S2C.NETWORK_INFO, { port: PORT, lanUrls: lanList, buildId: BUILD_ID });
  room.broadcastLobbyState();

  const limiter = new RateLimiter();

  // Registra un evento: aplica límite de frecuencia, sanitiza el payload y aísla errores
  // para que un mensaje malformado nunca tumbe el servidor.
  const on = (event, handler) => {
    socket.on(event, guardedHandler({
      event,
      limiter,
      sanitize: sanitizers[event],
      handler,
      onError: (err) => console.error(`[${event}] error procesando mensaje de ${socket.id}:`, err)
    }));
  };

  on(C2S.JOIN_LOBBY, ({ name }) => {
    // addHumanPlayer confirma el id (LOBBY_JOINED) antes de difundir el estado de la sala
    room.addHumanPlayer(socket, name);
  });
  // Controles de sala: solo el anfitrión (primer humano). El resto se ignora en silencio.
  const hostOnly = (fn) => (payload) => {
    if (room.isHost(socket.id)) fn(payload);
  };
  on(C2S.CONFIGURE_BOTS, hostOnly((cfg) => room.configureBots(cfg)));
  on(C2S.ADD_BOT, hostOnly(() => room.addBot()));
  on(C2S.CLEAR_BOTS, hostOnly(() => room.clearBots()));
  on(C2S.START_GAME, hostOnly((opts) => room.startGame(opts)));
  on(C2S.SET_WEAPON_SKINS, ({ skins }) => room.setWeaponSkins(socket.id, skins));
  on(C2S.SET_LOADOUT, ({ loadout, level }) => room.setLoadout(socket.id, loadout, level));
  on(C2S.PLAYER_SELECT_THROWABLE, ({ type }) => room.handleSelectThrowable(socket.id, type));
  on(C2S.PLAYER_DETONATE, () => room.handleDetonate(socket.id));
  on(C2S.PLAYER_JUMP, () => room.handlePlayerJump(socket.id));
  on(C2S.PLAYER_INPUT, (data) => room.handlePlayerInput(socket.id, data));
  on(C2S.PLAYER_SLIDE, (data) => room.handlePlayerSlide(socket.id, data));
  on(C2S.PLAYER_SHOOT, (data) => room.handleShoot(socket.id, data));
  on(C2S.PLAYER_RELOAD, () => room.handleReload(socket.id));
  on(C2S.PLAYER_SWITCH_WEAPON, ({ weapon }) => room.handleSwitchWeapon(socket.id, weapon));
  on(C2S.PLAYER_HEAL, ({ itemType }) => room.handleHeal(socket.id, itemType));
  on(C2S.PLAYER_CANCEL_HEAL, () => room.handleCancelHeal(socket.id));
  on(C2S.PLAYER_PICKUP, ({ lootId }) => room.handlePickup(socket.id, lootId));
  on(C2S.CRATE_TAKE, ({ lootId, index }) => room.handleCrateTake(socket.id, lootId, index));
  on(C2S.PLAYER_DROP_WEAPON, () => room.handleDropWeapon(socket.id));
  on(C2S.LOBBY_CHAT, ({ text }) => room.handleLobbyChat(socket.id, text));
  on(C2S.PLAYER_INTERACT_DOOR, ({ doorId }) => room.handleInteractDoor(socket.id, doorId));
  on(C2S.PLAYER_BREAK_WINDOW, ({ windowId }) => room.handleBreakWindow(socket.id, windowId));
  on(C2S.RESET_LOBBY, hostOnly(() => room.resetToLobby(false)));
  // El anfitrión gestiona la sala: pasar el mando o expulsar a alguien
  on(C2S.TRANSFER_HOST, ({ targetId }) => room.transferHost(socket.id, targetId));
  on(C2S.KICK_PLAYER, ({ targetId }) => {
    if (!room.canKick(socket.id, targetId)) return;
    const target = io.sockets.sockets.get(targetId);
    const byName = room.players.get(socket.id)?.name || 'El anfitrión';
    if (target) {
      target.emit(S2C.KICKED, { by: byName });
      target.disconnect(true); // al cerrarse, removePlayer lo saca de la sala
    } else {
      room.removePlayer(targetId);
    }
  });
  on(C2S.PLAYER_FORFEIT, () => room.handleForfeit(socket.id));
  // Práctica: traer los muñecos de tiro delante del jugador
  on(C2S.PRACTICE_DUMMIES_HERE, () => room.handlePracticeDummiesHere(socket.id));
  // Gestos (bailes): empezar uno o cortarlo
  on(C2S.PLAYER_PING, (data) => room.handlePing(socket.id, data));
  on(C2S.PLAYER_EMOTE, (data) => room.handleEmote(socket.id, data?.id ?? null, data?.seq));
  // Modo Equipos: elegir bando, el anfitrión mueve a otros y configura; mantener E junto a un aliado caído
  on(C2S.SET_TEAM, ({ team }) => room.setPlayerTeam(socket.id, team));
  on(C2S.MOVE_TEAM, ({ targetId, team }) => room.moveToTeam(socket.id, targetId, team));
  on(C2S.SET_TEAM_CONFIG, hostOnly(({ config }) => room.setTeamConfig(config)));
  on(C2S.TEAM_REVIVE, (data) => room.handleTeamRevive(socket.id, data));
  // Vehículos: subir, bajar, cambiar de asiento y enderezar (server/room/vehicles.js)
  on(C2S.VEHICLE_ENTER, ({ vehicleId }) => room.handleVehicleEnter(socket.id, vehicleId));
  on(C2S.VEHICLE_EXIT, () => room.handleVehicleExit(socket.id));
  on(C2S.VEHICLE_SEAT, () => room.handleVehicleSeat(socket.id));
  on(C2S.VEHICLE_FLIP, ({ vehicleId }) => room.handleVehicleFlip(socket.id, vehicleId));
  on(C2S.VEHICLE_FIRE, (data) => room.handleVehicleFire(socket.id, data));
  // Drones (server/room/drones.js): J/K, mando y disparo del Halcón
  on(C2S.DRONE_USE, ({ type }) => room.handleDroneUse(socket.id, type));
  on(C2S.DRONE_INPUT, (data) => room.handleDroneInput(socket.id, data));
  on(C2S.DRONE_FIRE, (data) => room.handleDroneFire(socket.id, data));

  socket.on('disconnect', (reason) => {
    // Corte de red (no cierre voluntario): se espera un poco por si vuelve con el mismo id
    const networkDrop = reason === 'transport close' || reason === 'transport error' || reason === 'ping timeout';
    if (!networkDrop) {
      room.removePlayer(socket.id);
      return;
    }
    const id = socket.id;
    pendingRemovals.set(id, setTimeout(() => {
      pendingRemovals.delete(id);
      room.removePlayer(id);
    }, RECONNECT_GRACE_MS + 1000));
  });
});

server.listen(PORT, HOST, () => {
  const lanInterfaces = getLocalIPv4Addresses();
  console.log(`\n===================================================================`);
  console.log(`  BATALLA EN EL COCORA (Low-Poly 3D) - Servidor Multijugador LAN`);
  console.log(`  Escuchando en todas las interfaces (${HOST}:${PORT})`);
  console.log(`-------------------------------------------------------------------`);
  console.log(`  -> En esta computadora:    http://localhost:${PORT}`);
  if (lanInterfaces.length > 0) {
    for (const item of lanInterfaces) {
      console.log(`  -> En tu Red Wi-Fi / LAN:  http://${item.address}:${PORT}  (${item.interface})`);
    }
  } else {
    console.log(`  -> En tu Red Wi-Fi / LAN:  (No se detectó interfaz LAN activa)`);
  }
  console.log(`===================================================================\n`);
});
