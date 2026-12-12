// server/index.js
// Servidor HTTP (Express) + WebSockets (Socket.IO) con soporte completo para Red Local (LAN / Wi-Fi)
// Escucha explícitamente en 0.0.0.0 e imprime en consola las direcciones IPv4 detectadas automáticamente.

import express from 'express';
import http from 'http';
import os from 'os';
import path from 'path';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { monitorEventLoopDelay } from 'perf_hooks';
import { Server } from 'socket.io';
import { GameRoom } from './gameRoom.js';
import { RateLimiter, sanitizers } from './validation.js';
import { C2S, S2C } from '../shared/protocol.js';
import { GAME_PHASE } from '../shared/config.js';
import { initPhysicsEngine } from '../shared/physics/rapierWorld.js';
import { NavService } from './nav/navService.js';
import { computeBuildId } from './buildId.js';
import { lanAddressesFrom, shareAddresses } from './lanAddresses.js';
import { LogBuffer } from './logBuffer.js';
import { adminConfigFromEnv, mountAdmin } from './adminWeb.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
// Configuración por variables de entorno; en un servidor propio también desde un archivo .env en la raíz del proyecto
// (ver .env.example). Las variables ya definidas en el sistema mandan sobre las del archivo.
const ENV_FILE = path.join(ROOT_DIR, '.env');
if (typeof process.loadEnvFile === 'function' && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
// Últimas líneas del registro para el panel de administración (/admin); todo sigue saliendo por stdout/stderr
const logBuffer = new LogBuffer().captureConsole();
const STARTED_AT = Date.now();
// Versión del código del cliente: los navegadores recargan solos si cambia (ver ./buildId.js)
const BUILD_ID = computeBuildId(ROOT_DIR);

/** IPv4 de la red local: las reales primero, las de adaptadores virtuales (VirtualBox, Hyper-V…) al final. */
function getLocalIPv4Addresses() {
  return lanAddressesFrom(os.networkInterfaces());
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
  connectionStateRecovery: { maxDisconnectionDuration: RECONNECT_GRACE_MS, skipMiddlewares: true }
});
/** Eliminaciones aplazadas de jugadores desconectados por la red (id de socket → temporizador). */
const pendingRemovals = new Map();

const PORT = Number(process.env.PORT) || 3000;
// Interfaz: todas (LAN y, con el puerto abierto en el router, Internet) o HOST=127.0.0.1 para solo este equipo
const HOST = process.env.HOST || '0.0.0.0';
// Dirección pública para compartir (IP de Internet, DDNS o URL de un proxy/túnel); solo informativa
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim();
// Detrás de un proxy inverso o túnel: la IP real del cliente llega en X-Forwarded-For
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Registro de entradas y salidas de jugadores (LOG_CONNECTIONS=0 lo apaga; el panel lo cambia en caliente)
let logConnections = process.env.LOG_CONNECTIONS !== '0';
if (TRUST_PROXY) app.set('trust proxy', true);

/** IP del cliente de un socket (la del proxy si se confía en él), sin el prefijo IPv4-mapeado. */
function clientIp(socket) {
  const fwd = TRUST_PROXY ? String(socket.handshake.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  return (fwd || socket.handshake.address || '').replace(/^::ffff:/, '');
}

// Servir Three.js y sus addons (GLTFLoader, OBJLoader, FontLoader, TextGeometry, BufferGeometryUtils) localmente desde node_modules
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
    publicUrl: PUBLIC_URL || null,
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
  socket.emit(S2C.NETWORK_INFO, { port: PORT, lanUrls: lanList, publicUrl: PUBLIC_URL || null, buildId: BUILD_ID });
  room.broadcastLobbyState();

  const limiter = new RateLimiter();

  // Registra un evento: aplica límite de frecuencia, sanitiza el payload y aísla errores
  // para que un mensaje malformado nunca tumbe el servidor.
  const on = (event, handler) => {
    const sanitize = sanitizers[event];
    socket.on(event, (raw) => {
      if (!limiter.allow(event)) return;
      const payload = sanitize ? sanitize(raw) : undefined;
      if (sanitize && payload === null) return;
      try {
        handler(payload);
      } catch (err) {
        console.error(`[${event}] error procesando mensaje de ${socket.id}:`, err);
      }
    });
  };

  on(C2S.JOIN_LOBBY, ({ name }) => {
    // addHumanPlayer confirma el id (LOBBY_JOINED) antes de difundir el estado de la sala
    room.addHumanPlayer(socket, name);
    if (logConnections) console.log(`[sala] entra ${room.players.get(socket.id)?.name || name} (${clientIp(socket)})`);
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
    if (logConnections && room.players.has(socket.id)) {
      console.log(`[sala] sale ${room.players.get(socket.id).name} (${clientIp(socket)}, ${reason})`);
    }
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

// ── Estado para los paneles de administración ─────────────────────────────────────────────────────────────────
// Jugadores conectados, fase, bots, memoria y retraso del bucle de eventos: lo usan el panel del servidor de escritorio
// (por el canal interno de Electron) y el panel web /admin.
function stateOf(p) {
  if (room.phase === GAME_PHASE.LOBBY) return 'En la sala';
  if (p.spectating) return 'Mirando';
  if (p.leftMatch) return 'Salió de la partida';
  return p.alive ? 'Jugando' : 'Eliminado';
}

function buildStatus() {
  const humans = [];
  let bots = 0;
  for (const p of room.players.values()) {
    if (p.isBot || p.isDummy) {
      bots++;
      continue;
    }
    const sock = io.sockets.sockets.get(p.id);
    humans.push({
      id: p.id,
      name: p.name,
      ip: sock ? clientIp(sock) : '',
      since: sock?.handshake.issued || null,
      state: stateOf(p),
      host: room.isHost(p.id),
      connected: !!sock
    });
  }
  return {
    type: 'status',
    phase: room.phase,
    humans,
    bots,
    eventLoopP95Ms: +(loopDelay.percentile(95) / 1e6).toFixed(1),
    rssMb: Math.round(process.memoryUsage().rss / 1048576)
  };
}

// Servidor de escritorio (desktop/server/main.js, utilityProcess): estado cada segundo por el canal interno de
// Electron, sin abrir rutas nuevas en la red. Con `npm start` no existe process.parentPort y no hace nada.
const parentPort = /** @type {any} */ (process).parentPort;
if (parentPort) setInterval(() => parentPort.postMessage(buildStatus()), 1000).unref();

// Panel de administración web (/admin): solo si hay ADMIN_PASSWORD (ver server/adminWeb.js)
const adminConfig = adminConfigFromEnv(process.env);
mountAdmin(app, {
  config: adminConfig,
  staticDir: path.join(__dirname, 'admin'),
  logBuffer,
  setLogConnections: (on) => {
    logConnections = on;
    console.log(`[admin] registro de entradas y salidas ${on ? 'activado' : 'desactivado'}`);
  },
  getState: (publicIp) => {
    const access = HOST === '127.0.0.1' || HOST === 'localhost' ? 'local' : 'all';
    const settings = { port: PORT, access, publicAddress: PUBLIC_URL, trustProxy: TRUST_PROXY, logToFile: false, logConnections, autoStart: true };
    return {
      mode: 'web',
      caps: { control: false, editSettings: false, logToFile: false, logout: true },
      status: 'running',
      error: '',
      startedAt: STARTED_AT,
      runningPort: PORT,
      runningAccess: access,
      pendingRestart: false,
      settings,
      env: [
        { name: 'PORT', value: String(PORT) },
        { name: 'HOST', value: HOST },
        { name: 'PUBLIC_URL', value: PUBLIC_URL || '(vacía)' },
        { name: 'TRUST_PROXY', value: TRUST_PROXY ? '1' : '0' },
        { name: 'LOG_CONNECTIONS', value: logConnections ? '1' : '0' },
        { name: 'ADMIN_USER', value: adminConfig.user },
        { name: 'ADMIN_PASSWORD', value: '(definida)' },
        { name: 'ADMIN_ALLOWED_IPS', value: adminConfig.allowedIps.join(', ') || '(cualquiera)' },
        { name: 'ADMIN_SESSION_HOURS', value: String(adminConfig.sessionMs / 3600000) }
      ],
      addresses: shareAddresses(settings, getLocalIPv4Addresses(), publicIp),
      live: buildStatus(),
      publicIp,
      now: Date.now()
    };
  }
});

server.listen(PORT, HOST, () => {
  const lanInterfaces = getLocalIPv4Addresses();
  console.log(`\n===================================================================`);
  console.log(`  BATALLA EN EL COCORA (Low-Poly 3D) - Servidor Multijugador LAN`);
  console.log(`  Escuchando en ${HOST === '0.0.0.0' ? 'todas las interfaces' : HOST} (${HOST}:${PORT})`);
  if (PUBLIC_URL) console.log(`  Dirección pública: ${PUBLIC_URL}`);
  if (TRUST_PROXY) console.log('  Detrás de proxy inverso: se usa X-Forwarded-For');
  console.log(adminConfig.enabled ? `  Administración web:        http://localhost:${PORT}/admin/` : '  Administración web: desactivada (define ADMIN_PASSWORD)');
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
