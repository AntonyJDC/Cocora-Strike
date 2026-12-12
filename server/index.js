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
import { MAX_CLIENT_MESSAGE_BYTES } from './validation.js';
import { createStaticFiles } from './staticFiles.js';
import { attachConnections, createRoomIo, DEFAULT_MAX_HUMANS } from './connections.js';
import { initPhysicsEngine } from '../shared/physics/rapierWorld.js';
import { NavService } from './nav/navService.js';
import { attachPerfReports } from './perfReport.js';
import { computeBuildId } from './buildId.js';
import { GAME_PHASE } from '../shared/config.js';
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

let _lan = { at: -Infinity, list: [] };
/** Direcciones de la red local. Preguntarlas a Windows tarda ~15 ms (con el tick parado): se recuerdan 15 s. */
function getLocalIPv4Addresses() {
  if (performance.now() - _lan.at < 15000) return _lan.list;
  // Las reales primero; las de adaptadores virtuales (VirtualBox, Hyper-V…) al final (server/lanAddresses.js)
  const addresses = lanAddressesFrom(os.networkInterfaces());
  _lan = { at: performance.now(), list: addresses };
  return addresses;
}

const app = express();
const server = http.createServer(app);
// Wi-Fi/LAN inestable: quien se cae vuelve a su jugador con una ficha (server/connections.js) y recibe el mundo como está.
// Sin la recuperación de Socket.IO (connectionStateRecovery): guardaba más de un minuto de world_tick, sumaba un id a cada
// mensaje difundido, solo servía si el servidor ya había notado el corte y al volver reenviaba cientos de instantáneas.
// perMessageDeflate apagado: los world_tick ya van comprimidos en binario y deflate solo añadía latencia y CPU.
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
  // (si vuelve antes con su ficha, el servidor cambia el socket sin esperar al latido). La espera no
  // baja de 20 s: un equipo justo puede tener el hilo principal ocupado >10 s al armar el mapa o empezar la partida, y
  // con 10 s se le cortaba la conexión
  pingInterval: 10000,
  pingTimeout: 20000
});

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

// Sin icono propio: el navegador lo pide igual y cada carga dejaba dos «404 (Not Found)» en la consola
app.get('/favicon.ico', (req, res) => res.status(204).end());
// Todo local, sin CDN: el juego, lo compartido, los modelos externos y las librerías de node_modules que resuelve el
// importmap de index.html. Con versión en la dirección, comprimido y con caché de un año: server/staticFiles.js
const vendor = (url, ...dir) => ({ url: `/vendor/${url}`, dir: path.join(ROOT_DIR, 'node_modules', ...dir), vendor: true });
const statics = createStaticFiles({
  indexFile: path.join(ROOT_DIR, 'client', 'index.html'),
  mounts: [
    { url: '/', dir: path.join(ROOT_DIR, 'client') },
    { url: '/shared', dir: path.join(ROOT_DIR, 'shared') }, // módulo determinista compartido
    { url: '/Modelos 3D', dir: path.join(ROOT_DIR, 'Modelos 3D') },
    vendor('three', 'three', 'build'),
    vendor('three-addons', 'three', 'examples', 'jsm'),
    vendor('three-mesh-bvh', 'three-mesh-bvh', 'build'),
    vendor('three.quarks', 'three.quarks', 'dist'), // explosiones (client/js/world/quarksExplosions.js) y su núcleo
    vendor('quarks.core', 'quarks.core', 'dist'),
    vendor('postprocessing', 'postprocessing', 'build'), // brillo y nitidez (client/js/core/postFx.js)
    vendor('animouse', 'animouse', 'dist'), // grafo de animación y sus dependencias ESM
    vendor('ferrsign', 'ferrsign', 'dist'),
    vendor('delaunator', 'delaunator'),
    vendor('robust-predicates', 'robust-predicates'),
    vendor('rapier', '@dimforge', 'rapier3d-deterministic-compat', 'dist') // el mismo motor de colisión que el servidor
  ]
});
await statics.warm(); // la primera visita no espera
app.use(statics.middleware);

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

const room = new GameRoom(createRoomIo(io));
// Clientes abiertos con ?perf: sus números, en esta consola (server/perfReport.js)
attachPerfReports(io, { nameOf: (id) => room.players.get(id)?.name });
// Rutas de los bots por malla de navegación (Recast en otro hilo; desactivable con NAV=0)
if (process.env.NAV !== '0') room.enableNavigation(new NavService());
room.enableMapAhead();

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

const maxHumans = Math.max(1, Math.floor(Number(process.env.MAX_PLAYERS)) || DEFAULT_MAX_HUMANS);
const connections = attachConnections(io, room, {
  maxHumans,
  networkInfo: () => ({
    port: PORT,
    lanUrls: getLocalIPv4Addresses().map((n) => `http://${n.address}:${PORT}`),
    publicUrl: PUBLIC_URL || null,
    buildId: BUILD_ID
  }),
  // Registro de entradas y salidas (LOG_CONNECTIONS; el panel lo cambia en caliente)
  onJoin: (socket, playerId, resumed) => {
    if (logConnections) console.log(`[sala] ${resumed ? 'vuelve' : 'entra'} ${room.players.get(playerId)?.name || playerId} (${clientIp(socket)})`);
  },
  onLeave: (socket, playerId, reason, waiting) => {
    if (!logConnections) return;
    const name = room.players.get(playerId)?.name || playerId;
    console.log(`[sala] ${waiting ? 'se cortó' : 'sale'} ${name} (${clientIp(socket)}, ${reason}${waiting ? '; se le espera' : ''})`);
  }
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
    const sock = connections.socketOf(p.id);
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
