import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorldTickDecoder } from '../shared/snapshotCodec.js';
import { GameRoom } from '../server/gameRoom.js';

function createFakeIo() {
  const events = [];
  const io = {
    events,
    emit(name, data) { events.push({ name, data }); },
    to() { return io; }
  };
  return io;
}

function createFakeSocket(id) {
  const sent = [];
  return { id, sent, emit(name, data) { sent.push({ name, data }); } };
}

function withFakeClock(fn) {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    return fn((ms) => { now += ms; });
  } finally {
    Date.now = realNow;
  }
}

test('GameRoom: una partida con bots corre sin errores y respeta invariantes', () => {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);

  const human = createFakeSocket('human-1');
  room.addHumanPlayer(human, 'Tester');
  room.configureBots({ botDifficulty: 'normal', botCount: 6 });
  room.startGame({ autoFillBots: false, botCount: 6 });
  assert.equal(room.phase, 'playing');
  assert.equal(room.players.size, 7);

  withFakeClock((advance) => {
    for (let i = 0; i < 20 * 90 && room.phase === 'playing'; i++) {
      advance(50);
      room.tick();
      for (const p of room.players.values()) {
        assert.ok(p.hp >= 0 && p.hp <= p.maxHp, `hp fuera de rango: ${p.hp}`);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
      }
    }
  });

  // El cable va compacto (shared/snapshotCodec.js): se decodifica como lo hace el cliente
  const decoder = new WorldTickDecoder();
  let snap = null;
  let sawWildlife = false;
  for (const e of io.events) {
    if (e.name !== 'world_tick') continue;
    snap = decoder.decode(e.data);
    if (snap.wildlife) sawWildlife = true;
  }
  assert.ok(snap, 'no se emitió world_tick');
  assert.ok(snap.players['human-1']);
  assert.equal(snap.players['human-1'].name, 'Tester');
  assert.ok(sawWildlife, 'la fauna debe enviarse periódicamente');
  assert.equal(typeof snap.aliveCount, 'number');
});

/** Sala en partida con `humans` humanos y 4 bots, todos en tierra. */
function startedRoom(humans) {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  for (let i = 1; i <= humans; i++) room.addHumanPlayer(createFakeSocket(`h${i}`), `H${i}`);
  room.startGame({ autoFillBots: false, botCount: 4 });
  for (const p of room.players.values()) p.state = 'ground';
  return { io, room, human: (i) => room.players.get(`h${i}`) };
}

test('GameRoom: eliminado y fuera de la partida, si solo quedan bots la partida termina y la sala vuelve', () => {
  const { io, room, human } = startedRoom(1);
  room.damagePlayer(human(1), 100, null, 'storm');
  assert.equal(room.phase, 'playing', 'los bots siguen: todavía no termina');
  room.handleForfeit('h1'); // «Salir al lobby» estando eliminado
  assert.equal(room.phase, 'lobby');
  const over = io.events.find((e) => e.name === 'game_over');
  assert.ok(over, 'cuenta como partida jugada (GAME_OVER)');
  assert.equal(over.data.ranking.filter((r) => r.placement === 1).length, 1, 'un solo ganador');
  assert.ok(io.events.some((e) => e.name === 'returned_to_lobby'));
  assert.equal(human(1).leftMatch, false, 'la marca se limpia para la siguiente');
});

test('GameRoom: con otro humano jugando (o mirando), salir eliminado no corta la partida', () => {
  const { room, human } = startedRoom(2);
  room.damagePlayer(human(1), 100, null, 'storm');
  room.handleForfeit('h1');
  assert.equal(room.phase, 'playing', 'H2 sigue vivo');
  // H2 muere pero sigue mirando: tampoco se corta
  room.damagePlayer(human(2), 100, null, 'storm');
  assert.equal(room.phase, 'playing');
  room.handleForfeit('h2');
  assert.equal(room.phase, 'lobby');
});

test('GameRoom: si el último que miraba se desconecta y los demás ya esperan en la sala, la partida termina', () => {
  const { room, human } = startedRoom(2);
  for (const i of [1, 2]) room.damagePlayer(human(i), 100, null, 'storm');
  room.handleForfeit('h1');
  assert.equal(room.phase, 'playing', 'H2 sigue mirando');
  room.removePlayer('h2');
  assert.equal(room.phase, 'lobby', 'antes H1 esperaba a que los bots acabaran');
});

test('GameRoom: en la sala los gestos terminan solos (los de bucle tras unas vueltas) y se avisa a la sala', () => {
  withFakeClock((advance) => {
    const io = createFakeIo();
    const room = new GameRoom(io);
    clearInterval(room.tickInterval);
    const p = room.addHumanPlayer(createFakeSocket('s1'), 'Bailarin');
    room.handleEmote('s1', 'raya');
    assert.match(p.emote, /^raya#/);
    advance(5000);
    room.tick();
    assert.match(p.emote, /^raya#/, 'aún dura (5.9 s)');
    advance(1200);
    io.events.length = 0;
    room.tick();
    assert.equal(p.emote, '', 'el servidor lo apaga (antes quedaba para siempre)');
    assert.ok(io.events.some((e) => e.name === 'lobby_state' && e.data.players.find((q) => q.id === 's1')?.emote === ''));
    room.handleEmote('s1', 'salsa');
    advance(7900 * 2 + 100);
    room.tick();
    assert.equal(p.emote, '', 'un baile en bucle en la sala dura unas vueltas, no para siempre');
  });
});

test('GameRoom: eliminado y en la sala con la partida de otro en curso, el gesto se baila en la sala', () => {
  withFakeClock((advance) => {
    const { io, room, human } = startedRoom(2);
    room.handleForfeit('h1'); // abandona (queda eliminado y fuera); H2 sigue jugando
    assert.equal(room.phase, 'playing');
    io.events.length = 0;
    room.handleEmote('h1', 'raya'); // desde el botón Bailes de la sala (sin número de paso)
    assert.match(human(1).emote, /^raya#/, 'antes se descartaba por estar muerto');
    assert.ok(io.events.some((e) => e.name === 'lobby_state'), 'la vitrina de la sala se entera');
    advance(6000);
    room.tick();
    assert.equal(human(1).emote, '', 'y termina a su hora');
    // Quien sigue vivo en la partida mantiene las reglas de partida (no es un gesto de sala)
    assert.equal(room.emotesAsLobby(human(2)), false);
  });
});

test('GameRoom: entrar al lobby limpia y recorta el apodo', () => {
  const room = new GameRoom(createFakeIo());
  clearInterval(room.tickInterval);
  const p = room.addHumanPlayer(createFakeSocket('s1'), '   Un apodo demasiado largo   ');
  assert.equal(p.name, 'Un apodo demasia');
  const q = room.addHumanPlayer(createFakeSocket('s2'), '');
  assert.ok(q.name.length > 0);
});
