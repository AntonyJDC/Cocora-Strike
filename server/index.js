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
import { MAX_CLIENT_MESSAGE_BYTES } from './validation.js';
import { attachConnections, createRoomIo, DEFAULT_MAX_HUMANS } from './connections.js';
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

const room = new GameRoom(createRoomIo(io));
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
attachConnections(io, room, {
  maxHumans,
  networkInfo: () => ({ port: PORT, lanUrls: getLocalIPv4Addresses().map((n) => `http://${n.address}:${PORT}`), buildId: BUILD_ID })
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
