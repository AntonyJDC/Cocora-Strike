import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeChatText, sanitizers, CHAT_MAX_LENGTH } from '../server/validation.js';
import { C2S } from '../shared/protocol.js';
import { GameRoom } from '../server/gameRoom.js';
import { chatLineHtml } from '../client/js/ui/lobbyChat.js';

function createFakeIo() {
  const events = [];
  const io = { events, emit(name, data) { events.push({ name, data }); }, to() { return io; } };
  return io;
}

test('chat: el texto se limpia, se recorta y lo vacío no se envía', () => {
  assert.equal(sanitizeChatText('  hola​   mundo \n'), 'hola mundo');
  assert.equal(sanitizeChatText('x'.repeat(500)).length, CHAT_MAX_LENGTH);
  assert.equal(sanitizeChatText('   '), '');
  assert.equal(sanitizeChatText(42), '');
  assert.equal(sanitizers[C2S.LOBBY_CHAT]({ text: '  ' }), null);
  assert.deepEqual(sanitizers[C2S.LOBBY_CHAT]({ text: ' gg ' }), { text: 'gg' });
});

test('chat: el mensaje llega a todos, se guarda y quien entra recibe el historial', () => {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  const sent = [];
  room.addHumanPlayer({ id: 'a', emit() {} }, 'Ana');
  const msg = room.handleLobbyChat('a', 'hola sala');
  assert.equal(msg.name, 'Ana');
  assert.ok(io.events.some((e) => e.name === 'lobby_chat_message' && e.data.text === 'hola sala'));
  assert.equal(room.handleLobbyChat('nadie', 'x'), null, 'quien no está en la sala no escribe');
  room.addHumanPlayer({ id: 'b', emit: (name, data) => sent.push({ name, data }) }, 'Beto');
  const history = sent.find((e) => e.name === 'lobby_chat_history');
  assert.ok(history, 'el que entra recibe el historial');
  assert.equal(history.data.messages.at(-1).text, 'hola sala');
  for (let i = 0; i < 60; i++) room.handleLobbyChat('a', `m${i}`);
  assert.ok(room.lobbyChat.length <= 40, 'solo se guardan los últimos');
});

test('chat: en una partida de Equipos lo de quien juega es solo para su bando (ni enemigos, ni historial)', () => {
  const to = [];
  const io = { emit: (name) => to.push(['todos', name]), to: (id) => ({ emit: (name, data) => to.push([id, name, data]) }) };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  for (const id of ['a', 'b', 'c', 'd']) room.addHumanPlayer({ id, emit() {} }, id);
  for (const [id, team] of [['a', 'A'], ['b', 'A'], ['c', 'B'], ['d', 'B']]) room.players.get(id).team = team;
  room.phase = 'playing';
  room.teamMatch = /** @type {any} */ ({});
  to.length = 0;
  room.handleLobbyChat('a', 'Cúbreme');
  assert.deepEqual(to.map((e) => e[0]).sort(), ['a', 'b']);
  assert.equal(to[0][2].scope, 'team');
  assert.equal(room.lobbyChat.length, 0);
  // Quien ya salió a la sala le habla a la sala; y en Battle Royale, a todos
  room.players.get('c').leftMatch = true;
  to.length = 0;
  room.handleLobbyChat('c', 'hola');
  assert.deepEqual(to, [['todos', 'lobby_chat_message']]);
  room.teamMatch = null;
  to.length = 0;
  room.handleLobbyChat('a', 'Gracias');
  assert.deepEqual(to, [['todos', 'lobby_chat_message']]);
});

test('chat: la línea escapa el HTML y marca el mensaje propio', () => {
  const html = chatLineHtml({ id: 'm1', from: 'a', name: '<b>x</b>', text: '<img onerror=1>', t: 0 }, 'a');
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('lb-chat-self'));
});
