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

test('GameRoom: cae el último humano y quedan bots: la partida termina ya (no espera a que los bots acaben)', () => {
  const { io, room, human } = startedRoom(1);
  room.damagePlayer(human(1), 100, null, 'storm');
  assert.equal(room.phase, 'ended', 'sin humanos en pie termina');
  const over = io.events.find((e) => e.name === 'game_over');
  assert.ok(over, 'cuenta como partida jugada (GAME_OVER)');
  assert.equal(over.data.ranking.filter((r) => r.placement === 1).length, 1, 'un solo ganador');
  assert.ok(room.players.get(over.data.winnerId)?.isBot, 'gana un bot vivo');
  // «Salir al lobby» desde la pantalla final, sin nadie más mirando: la sala vuelve sin esperar al anfitrión
  room.handleForfeit('h1');
  assert.equal(room.phase, 'lobby');
  assert.ok(io.events.some((e) => e.name === 'returned_to_lobby'));
  assert.equal(human(1).leftMatch, false, 'la marca se limpia para la siguiente');
});

test('GameRoom: volver a la sala es abandonar; si sale el último humano, la partida termina y la sala vuelve', () => {
  const { io, room } = startedRoom(1);
  room.handleForfeit('h1'); // vivo: «Abandonar partida» / volver a la sala
  const out = io.events.find((e) => e.name === 'player_eliminated' && e.data.victimId === 'h1');
  assert.equal(out?.data.reason, 'quit', 'queda eliminado: «Abandonó la partida»');
  assert.equal(room.phase, 'lobby', 'sin humanos la partida no sigue con los bots solos');
  assert.ok(io.events.some((e) => e.name === 'game_over'));
});

test('GameRoom: con otro humano en pie la partida sigue; cuando cae el último, termina', () => {
  const { io, room, human } = startedRoom(2);
  room.damagePlayer(human(1), 100, null, 'storm');
  room.handleForfeit('h1');
  assert.equal(room.phase, 'playing', 'H2 sigue vivo');
  room.damagePlayer(human(2), 100, null, 'storm');
  assert.equal(room.phase, 'ended', 'ningún humano en pie');
  assert.ok(io.events.some((e) => e.name === 'game_over'));
  room.handleForfeit('h2'); // H2 mira la pantalla final y sale: ya nadie mira
  assert.equal(room.phase, 'lobby');
});

test('GameRoom: si el último humano en pie se desconecta y los demás ya salieron, la partida termina', () => {
  const { room } = startedRoom(2);
  room.handleForfeit('h1');
  assert.equal(room.phase, 'playing');
  room.removePlayer('h2');
  assert.equal(room.phase, 'lobby');
});

test('GameRoom: si el último que miraba se desconecta y los demás ya esperan en la sala, la partida termina', () => {
  const { room, human } = startedRoom(2);
  for (const i of [1, 2]) room.damagePlayer(human(i), 100, null, 'storm');
  room.handleForfeit('h1');
  assert.equal(room.phase, 'ended', 'H2 sigue mirando la pantalla final');
  room.removePlayer('h2');
  assert.equal(room.phase, 'lobby', 'antes H1 esperaba a que los bots acabaran');
});

test('GameRoom: alguien sale de la sala de espera y los demás siguen en ella', () => {
  const room = new GameRoom(createFakeIo());
  clearInterval(room.tickInterval);
  for (const id of ['a', 'b']) room.addHumanPlayer(createFakeSocket(id), id);
  room.removePlayer('a');
  assert.equal(room.phase, 'lobby');
  assert.ok(room.players.has('b'));
  assert.equal(room.hostId, 'b');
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
