// tools/perf/tick_bench.mjs
// Coste del tick del servidor y bytes de world_tick sin navegador ni red: una sala de verdad (Rapier, malla de navegación
// y Detour Crowd) con N bots y los ticks dados a mano, con el reloj adelantado 50 ms por tick.
// Uso: node tools/perf/tick_bench.mjs <bots> [ticks=1800] [humanos=2]
//   BENCH_ROOT=<otra copia del repo> para comparar ramas; BENCH_SLOW=1 lista los ticks de más de 20 ms.
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const ROOT = path.resolve(process.env.BENCH_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const [BOTS, TICKS, HUMANS] = [8, 1800, 2].map((def, i) => Number(process.argv[2 + i] ?? def));

// Azar con semilla: la misma partida en cada ejecución (menos lo que dependa del tiempo real)
let s = Number(process.env.GAME_PERF_SEED ?? 20261211) >>> 0;
Math.random = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const { initPhysicsEngine } = await imp('shared/physics/rapierWorld.js');
await initPhysicsEngine({ loadAsset: (rel) => fs.readFile(path.join(ROOT, 'client', 'assets', 'models', rel)) });
const { GameRoom } = await imp('server/gameRoom.js');
const { NavService } = await imp('server/nav/navService.js');
const { Encoder } = await imp('node_modules/socket.io-parser/build/esm/index.js');
const wire = new Encoder();
const wireBytes = (name, data) => wire.encode({ type: 2, nsp: '/', data: [name, data] }).reduce((n, p) => n + (typeof p === 'string' ? Buffer.byteLength(p) + 1 : p.byteLength), 0);

let measuring = false;
const ticksB = [];
const others = new Map();
const io = {
  emit(name, data) {
    if (!measuring) return true;
    const b = wireBytes(name, data);
    if (name === 'world_tick') ticksB.push(b);
    else others.set(name, (others.get(name) || 0) + b);
    return true;
  },
  to() { return io; },
  except() { return io; }
};
const room = new GameRoom(io);
clearTimeout(room.tickInterval);
const nav = new NavService({ log: { info() {}, warn: console.warn } });
room.enableNavigation(nav);
room.enableMapAhead?.();
for (let i = 0; i < HUMANS; i++) room.addHumanPlayer({ id: `human-${i}`, emit() {}, join() {} }, `H${i}`);
await new Promise((r) => setTimeout(r, Number(process.env.BENCH_LOBBY_MS ?? 3000))); // la sala arma el mapa siguiente
let t0 = performance.now();
room.startGame({ autoFillBots: false, botCount: Math.min(8, BOTS), botDifficulty: 'normal' });
const startMs = performance.now() - t0;
for (let i = 8; i < BOTS; i++) {
  const b = room._spawnOneBot({ ignoreCap: true });
  room.boardPlane(b, room.players.size);
  b.ai.jumpDelay = 1.6 + Math.random() * (room.plane.maxDuration * 0.75);
}
await nav.request(room.seed);

const prof = new Map();
const add = (k, d) => prof.set(k, (prof.get(k) || 0) + d);
for (const m of ['updateBot', 'updateBotCrowd', 'runQueuedInputSteps', 'updateWildlife', 'updateVehicles', 'updateExplosives', 'updateDrones', 'recordPositionHistory', 'serializePlayers', 'serializeWildlife', 'serializeVehicles', 'updateSwimmingAndBreath', 'canPlayerReachLoot']) {
  const orig = room[m];
  if (typeof orig !== 'function') continue;
  room[m] = function (...a) {
    const a0 = performance.now();
    try { return orig.apply(this, a); } finally { add(m, performance.now() - a0); }
  };
}
const encode = room.tickEncoder.encode.bind(room.tickEncoder);
room.tickEncoder.encode = (...a) => {
  const a0 = performance.now();
  try { return encode(...a); } finally { add('encode', performance.now() - a0); }
};

const realNow = Date.now;
let now = realNow();
Date.now = () => now;
const durs = [];
measuring = true;
for (let i = 0; i < TICKS && room.phase === 'playing'; i++) {
  now += 50;
  room._tickClockMs = now;
  // Los humanos andan por el suelo para que haya interés de fauna y vehículos y filas que cambian
  t0 = performance.now();
  room.tick();
  const d = performance.now() - t0;
  durs.push(d);
  if (process.env.BENCH_SLOW && d > 20) console.error(`tick ${i}: ${d.toFixed(1)} ms`);
  if (i % 100 === 99) await new Promise((r) => setImmediate(r));
}
Date.now = realNow;
const q = (a, p) => { const x = [...a].sort((m, n) => m - n); return +(x[Math.min(x.length - 1, Math.floor(p * x.length))] ?? 0).toFixed(2); };
const ground = durs.slice(500);
const total = durs.reduce((a, b) => a + b, 0);
const sum = ticksB.reduce((a, b) => a + b, 0);
const sec = ticksB.length * 0.05;
console.log(JSON.stringify({
  bots: BOTS, humans: HUMANS, ticks: durs.length, startGameMs: Math.round(startMs),
  tickMs: { p50: q(durs, 0.5), p95: q(durs, 0.95), p99: q(durs, 0.99), max: q(durs, 1) },
  enSueloMs: { p50: q(ground, 0.5), p95: q(ground, 0.95), p99: q(ground, 0.99), max: q(ground, 1) },
  red: { KBs: +(sum / sec / 1024).toFixed(2), p50: q(ticksB, 0.5), p95: q(ticksB, 0.95), max: q(ticksB, 1), otrosKBs: +([...others.values()].reduce((a, b) => a + b, 0) / sec / 1024).toFixed(2) },
  perfilPct: Object.fromEntries([...prof.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([k, v]) => [k, +((100 * v) / total).toFixed(1)])),
  otros: Object.fromEntries([...others.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, Math.round(v / 1024)]))
}));
nav.dispose?.();
process.exit(0);
