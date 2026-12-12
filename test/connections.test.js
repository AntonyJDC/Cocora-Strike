// Conexiones de verdad (Socket.IO por WebSocket): volver al mismo jugador tras un corte, fichas de un solo uso, tope de
// jugadores y mensajes solo para quien entró en la sala
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { Server } from 'socket.io';
import { attachConnections, createRoomIo, ResumeTokens } from '../server/connections.js';
import { GameRoom } from '../server/gameRoom.js';
import { WorldTickDecoder } from '../shared/snapshotCodec.js';

const src = fs.readFileSync(new URL('../node_modules/socket.io/client-dist/socket.io.esm.min.js', import.meta.url));
const { io: connect } = await import(`data:text/javascript;base64,${src.toString('base64')}`);

async function withServer(opts, run) {
  const server = http.createServer();
  const io = new Server(server, { transports: ['websocket'] });
  const room = new GameRoom(createRoomIo(io));
  const conns = attachConnections(io, room, opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const clients = [];
  /** Cliente que anota todo lo que recibe. */
  const client = async () => {
    const s = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false, forceNew: true });
    s.log = [];
    s.onAny((ev, data) => s.log.push({ ev, data }));
    s.next = (ev, ms = 8000) => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`sin ${ev}`)), ms);
      s.once(ev, (d) => { clearTimeout(t); res(d); });
    });
    clients.push(s);
    await new Promise((res, rej) => { s.on('connect', res); s.on('connect_error', rej); });
    return s;
  };
  /** Corte de red: el socket muere sin despedirse. */
  const drop = async (s) => {
    const before = room.players.size;
    s.io.engine.transport.ws.close();
    await new Promise((r) => s.on('disconnect', r));
    await new Promise((r) => setTimeout(r, 60));
    return before;
  };
  try {
    await run({ room, client, drop, conns });
  } finally {
    for (const s of clients) s.disconnect();
    conns.dispose();
    clearTimeout(room.tickInterval);
    room.tickInterval = null;
    room.runScheduledTicks = () => {};
    await new Promise((r) => io.close(r));
    clearTimeout(room.tickInterval);
  }
}

const join = async (s, name, resume) => {
  const joined = s.next('lobby_joined');
  s.emit('join_lobby', { name, resume });
  return joined;
};

test('fichas: al azar, de un solo uso y solo la última de cada jugador', () => {
  const t = new ResumeTokens();
  const a = t.issue('p1');
  assert.match(a, /^[\w-]{32}$/);
  const b = t.issue('p1');
  assert.notEqual(a, b);
  assert.equal(t.take(a), null, 'la anterior ya no vale');
  assert.equal(t.take(b), 'p1');
  assert.equal(t.take(b), null, 'gastada');
  assert.equal(t.take(undefined), null);
  t.revoke('p1');
});

test('corte de red en partida: quien vuelve con su ficha sigue siendo el mismo jugador, vivo y con sus cosas', async () => {
  await withServer({}, async ({ room, client, drop }) => {
    const host = await client();
    await join(host, 'Anfitrión');
    const s = await client();
    const { selfId, resumeToken } = await join(s, 'Ana');
    const started = s.next('game_started');
    room.startGame({ botCount: 1 });
    const { matchId } = await started;
    const p = room.players.get(selfId);
    p.medkits = 4;
    p.lastProcessedSeq = 900;
    await drop(s);
    assert.equal(room.players.get(selfId), p, 'su cuerpo sigue en la partida');

    const back = await client();
    assert.notEqual(back.id, selfId, 'otro socket');
    const resumed = back.next('resumed');
    const joined = await join(back, 'Ana', resumeToken);
    const data = await resumed;
    assert.equal(joined.selfId, selfId);
    assert.equal(joined.resumed, true);
    assert.notEqual(joined.resumeToken, resumeToken, 'ficha nueva para la próxima');
    assert.equal(data.matchId, matchId);
    assert.equal(data.alive, true);
    assert.equal(room.players.get(selfId), p);
    assert.equal([...room.players.values()].filter((x) => !x.isBot).length, 2, 'sin cuerpo fantasma ni espectador');
    assert.equal(p.lastProcessedSeq, 0, 'una página recargada empieza a contar sus pasos desde uno');
    // Lo suyo y un fotograma completo solo para él
    const dec = new WorldTickDecoder();
    dec.setSelf(selfId, back.log.find((e) => e.ev === 'self_state').data);
    if (!back.log.some((e) => e.ev === 'world_tick')) await back.next('world_tick');
    const snap = dec.decode(back.log.find((e) => e.ev === 'world_tick').data);
    assert.equal(dec.needsKeyframe, false);
    assert.equal(snap.players[selfId].medkits, 4);
    // Los mensajes dirigidos a su jugador llegan al socket nuevo, y él puede jugar
    const healed = back.next('player_healed');
    room.io.to(selfId).emit('player_healed', { hp: 1 });
    await healed;
    const yaw = 1.5;
    back.emit('player_input', { yaw, pitch: 0 });
    await back.next('world_tick');
    await back.next('world_tick');
    assert.equal(p.yaw, yaw);
  });
});

test('ficha gastada, robada a medias o inventada: entra como uno nuevo', async () => {
  await withServer({}, async ({ room, client, drop }) => {
    const s = await client();
    const { selfId, resumeToken } = await join(s, 'Ana');
    const other = await client();
    for (const bad of ['x'.repeat(32), resumeToken.slice(0, 31), { token: 1 }]) {
      const r = await join(other, 'Intruso', bad);
      assert.notEqual(r.selfId, selfId);
      assert.ok(!r.resumed);
    }
    await drop(s);
    const a = await client();
    assert.equal((await join(a, 'Ana', resumeToken)).selfId, selfId);
    const b = await client();
    const r = await join(b, 'Ana', resumeToken);
    assert.notEqual(r.selfId, selfId, 'cada ficha vale para una conexión');
    assert.ok(room.players.has(selfId));
  });
});

test('el servidor aún no notó el corte: el socket nuevo toma el jugador y el viejo se cierra', async () => {
  await withServer({}, async ({ room, client }) => {
    const s = await client();
    const { selfId, resumeToken } = await join(s, 'Ana');
    const closed = new Promise((r) => s.on('disconnect', r));
    const b = await client();
    assert.equal((await join(b, 'Ana', resumeToken)).selfId, selfId);
    await closed;
    assert.deepEqual(s.log.filter((e) => e.ev === 'kicked').map((e) => e.data.reason), ['replaced']);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(room.players.has(selfId), 'cerrar el viejo no saca al jugador');
    assert.equal(room.isHost(selfId), true);
  });
});

test('sin volver a tiempo, el jugador sale; y cerrar la página a propósito lo saca ya', async () => {
  await withServer({ graceMs: 150, graceLobbyMs: 150 }, async ({ room, client, drop }) => {
    const host = await client();
    const h = await join(host, 'Anfitrión');
    const s = await client();
    const { selfId, resumeToken } = await join(s, 'Ana');
    await drop(s);
    assert.ok(room.players.has(selfId));
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(!room.players.has(selfId));
    const late = await client();
    assert.notEqual((await join(late, 'Ana', resumeToken)).selfId, selfId);
    late.disconnect();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal([...room.players.values()].filter((p) => !p.isBot).length, 1);
    // El anfitrión que pierde la red en la sala deja el mando a otro conectado
    const c = await client();
    const cj = await join(c, 'Caro');
    await drop(host);
    assert.equal(room.hostId, cj.selfId);
    assert.ok(room.players.has(h.selfId));
  });
});

test('quien no entró en la sala no recibe la partida, y una conexión nueva no repite la sala a todos', async () => {
  await withServer({}, async ({ room, client }) => {
    const s = await client();
    await join(s, 'Ana');
    await new Promise((r) => setTimeout(r, 60));
    s.log.length = 0;
    const watcher = await client();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(s.log.filter((e) => e.ev === 'lobby_state').length, 0);
    assert.equal(watcher.log.filter((e) => e.ev === 'lobby_state').length, 1, 'a quien se conecta, sí');
    room.startGame({ botCount: 1 });
    await s.next('world_tick');
    await s.next('world_tick');
    assert.equal(watcher.log.filter((e) => e.ev !== 'lobby_state' && e.ev !== 'network_info').length, 0);
  });
});

test('tope de jugadores: el que sobra recibe «sala llena» y no entra', async () => {
  await withServer({ maxHumans: 2 }, async ({ room, client }) => {
    for (const n of ['Ana', 'Beto']) await join(await client(), n);
    const c = await client();
    const kicked = c.next('kicked');
    c.emit('join_lobby', { name: 'Caro' });
    assert.deepEqual(await kicked, { reason: 'full', max: 2 });
    assert.equal([...room.players.values()].filter((p) => !p.isBot).length, 2);
  });
});

test('mapa por adelantado: el armado por pasos en la sala es el mismo que el de empezar, y la partida lo usa', async () => {
  const { generateCocoraMap } = await import('../shared/mapData.js');
  const room = new GameRoom({ emit() {}, to() { return this; } });
  clearTimeout(room.tickInterval);
  room.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno');
  room.enableMapAhead();
  const job = room.nextMap;
  for (let i = 0; i < 400 && !job.done; i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(job.done);
  const ref = generateCocoraMap(job.seed);
  assert.deepEqual([...job.map.heightGrid.slice(0, 500)], [...ref.heightGrid.slice(0, 500)]);
  assert.equal(job.map.colliders.allColliders.length, ref.colliders.allColliders.length);
  assert.deepEqual(job.map.lootSpawns, ref.lootSpawns);
  room.startGame({ botCount: 1 });
  assert.equal(room.map, job.map);
  assert.equal(room.seed, job.seed);
  // Se empieza antes de que acabe: se termina ahí mismo
  room.resetToLobby(false);
  const half = room.nextMap;
  half.steps.next();
  room.startGame({ botCount: 1 });
  assert.equal(room.map, half.map);
  assert.equal(room.map.seed, room.seed);
});
