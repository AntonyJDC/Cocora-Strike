// Volver a la partida tras un corte, en el cliente (client/js/main.js): los avisos de la red se ejecutan tal como están en el
// archivo, con un entorno de mentira (la página entera necesita un navegador)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GAME_PHASE, PLAYER_STATE, MOVE_MODE } from '../shared/config.js';

const mainSrc = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const METHODS = ['onLobbyJoined', 'onGameStarted', 'onJoinedMidgame', 'onResumed', 'onTeamRevived', 'onGameOver', 'onReturnedToLobby'];
const FUNCTIONS = ['standUpRevived'];

/** Método del objeto de avisos de la red, con su nombre, hasta su «  },» o el cierre del objeto. */
function methodSource(name) {
  const i = mainSrc.search(new RegExp(`^ {2}${name}\\(`, 'm'));
  assert.ok(i >= 0, `${name} en main.js`);
  return mainSrc.slice(i, mainSrc.slice(i).search(/\n {2}\},?\n/) + i + 4);
}
function functionSource(name) {
  const i = mainSrc.indexOf(`\nfunction ${name}(`);
  return i < 0 ? '' : mainSrc.slice(i, mainSrc.indexOf('\n}\n', i) + 2);
}

/** Cualquier cosa de la página que no importa aquí: se puede llamar, leer y escribir. */
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : k === Symbol.iterator ? [][Symbol.iterator].bind([]) : (t[k] ??= anything())),
  set: (t, k, v) => { t[k] = v; return true; },
  apply: () => anything()
});

/**
 * Los avisos de main.js sobre `state` (variables del módulo: localPlayer, leftMatch...). Lo que no está en `state` es
 * `anything()`.
 */
function page(state) {
  const env = new Proxy(state, {
    has: (_, k) => typeof k === 'string',
    get: (t, k) => {
      if (k === Symbol.unscopables) return undefined;
      if (k in t) return t[k];
      if (k in globalThis) return globalThis[k];
      return (t[k] = anything());
    }
  });
  const src = `with (env) { ${FUNCTIONS.map(functionSource).join('\n')}\n return { ${METHODS.map(methodSource).join(',\n')} }; }`;
  return new Function('env', src)(env);
}

const makeState = (extra = {}) => {
  const toasts = [];
  const localPlayer = Object.assign(anything(), {
    active: true, alive: true, state: PLAYER_STATE.GROUND, x: 1, y: 2, z: 3, hp: 100, maxHp: 100, equipped: 'fists', weapons: {}
  }, extra.localPlayer);
  return {
    GAME_PHASE, PLAYER_STATE, MOVE_MODE, toasts,
    world: Object.assign(anything(), { builtSeed: 7 }),
    net: Object.assign(anything(), { selfId: 'yo' }),
    hud: Object.assign(anything(), { showToast: (t) => toasts.push(t) }),
    leftMatch: false,
    practiceMatch: false,
    playAgainPending: false,
    teamMatch: null,
    planeState: null,
    applyMatchWorld: () => null,
    ...extra,
    localPlayer
  };
};
const resumedData = (me) => ({ alive: true, seed: 7, plane: null, teams: { config: {} }, players: { yo: { hp: 40, maxHp: 100, equipped: 'fists', ...me } } });

test('caído y revivido mientras no había conexión: al volver se levanta junto a su cuerpo, no sigue de espectador', () => {
  const st = makeState({ localPlayer: { alive: false, state: PLAYER_STATE.DEAD, hp: 0 } });
  page(st).onResumed(resumedData({ x: 50, y: 6, z: -20 }), true);
  const p = st.localPlayer;
  assert.equal(p.alive, true);
  assert.equal(p.state, PLAYER_STATE.GROUND);
  assert.deepEqual([p.x, p.y, p.z, p.hp], [50, 6, -20, 40]);
  assert.equal(p.onGround, true);
});

test('revivido con conexión: lo mismo, por el aviso del servidor', () => {
  const st = makeState({ localPlayer: { alive: false, state: PLAYER_STATE.DEAD, hp: 0 } });
  page(st).onTeamRevived({ playerId: 'yo', reviverName: 'Ana', x: 5, y: 6, z: 7, hp: 30, maxHp: 100 });
  const p = st.localPlayer;
  assert.deepEqual([p.alive, p.state, p.x, p.y, p.z, p.hp], [true, PLAYER_STATE.GROUND, 5, 6, 7, 30]);
  assert.deepEqual(st.toasts, ['Ana te revivió']);
});

test('volver vivo a la misma partida no lo mueve: lo coloca la reconciliación', () => {
  const st = makeState();
  page(st).onResumed(resumedData({ x: 50, y: 6, z: -20 }), true);
  assert.deepEqual([st.localPlayer.x, st.localPlayer.y, st.localPlayer.z], [1, 2, 3]);
});

test('empezó otra ronda mientras no estaba (caído o mirando): entra vivo en su puesto', () => {
  for (const state of [PLAYER_STATE.DEAD, PLAYER_STATE.SPECTATING]) {
    const st = makeState({ localPlayer: { alive: false, state, hp: 0 } });
    page(st).onResumed(resumedData({ x: 50, y: 6, z: -20, hp: 100, yaw: 0 }), false);
    const p = st.localPlayer;
    assert.deepEqual([p.alive, p.state, p.x, p.y, p.z, p.hp], [true, PLAYER_STATE.GROUND, 50, 6, -20, 100], state);
  }
});

/** NetworkManager de verdad con un socket y un sessionStorage de mentira. */
async function withNetwork(stored, run) {
  const { register } = await import('node:module');
  register(new URL('../tools/perf/loader.mjs', import.meta.url).href);
  const { NetworkManager } = await import('../client/js/net/network.js');
  const saved = new Map(stored ? [['cocora.reanudar', stored]] : []);
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
  const handlers = {};
  const sent = [];
  const manager = { opts: {}, engine: { transport: { name: 'websocket' }, once() {} }, timeout() {} };
  const socket = {
    io: manager,
    connected: true,
    on: (ev, fn) => (handlers[ev] ??= []).push(fn),
    emit: (ev, data) => sent.push({ ev, data })
  };
  const before = { window: globalThis.window, storage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') };
  globalThis.window = { io: () => socket };
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true });
  try {
    const net = new NetworkManager({ add() {}, remove() {} });
    const fire = (ev, data) => { for (const fn of handlers[ev] || []) fn(data); };
    const cut = () => { socket.connected = false; fire('disconnect', 'transport close'); sent.length = 0; };
    const back = () => { socket.connected = true; fire('connect'); };
    fire('connect');
    await run({ net, sent, fire, cut, back, saved: () => saved.get('cocora.reanudar') });
  } finally {
    if (before.window === undefined) delete globalThis.window;
    else globalThis.window = before.window;
    if (before.storage) Object.defineProperty(globalThis, 'sessionStorage', before.storage);
    else delete globalThis.sessionStorage;
  }
}

test('la ficha no se suelta hasta que el servidor responde: otro corte a mitad la vuelve a mandar', async () => {
  await withNetwork('ficha-1', async ({ net, sent, fire, cut, back, saved }) => {
    net.joinLobby('Ana');
    assert.deepEqual(sent, [{ ev: 'join_lobby', data: { name: 'Ana', resume: 'ficha-1' } }]);
    assert.equal(saved(), 'ficha-1', 'una página recargada en este momento aún la tiene');
    cut(); // sin respuesta
    back();
    assert.deepEqual(sent, [{ ev: 'join_lobby', data: { name: 'Ana', resume: 'ficha-1' } }]);
    fire('lobby_joined', { selfId: 'p1', resumeToken: 'ficha-2', resumed: true });
    assert.equal(saved(), 'ficha-2');
    // Cambio de apodo, ya dentro: ni manda la ficha ni la pierde
    sent.length = 0;
    net.joinLobby('Anita');
    fire('lobby_joined', { selfId: 'p1' });
    assert.deepEqual(sent, [{ ev: 'join_lobby', data: { name: 'Anita' } }]);
    assert.equal(saved(), 'ficha-2');
    cut();
    back();
    assert.equal(sent[0].data.resume, 'ficha-2');
    // El servidor ya no lo esperaba: entra como nuevo, con otra ficha (o sin ella)
    fire('lobby_joined', { selfId: 'p9', resumeToken: 'ficha-3' });
    assert.equal(saved(), 'ficha-3');
    cut();
    back();
    fire('lobby_joined', { selfId: 'p10' });
    assert.equal(saved(), undefined);
  });
  await withNetwork('ficha-1', async ({ fire, saved }) => {
    fire('kicked', { reason: 'replaced' });
    assert.equal(saved(), undefined, 'expulsado: no se vuelve');
  });
});

test('mientras espera la respuesta no manda nada de juego: el servidor lo tomaría por recibida', async () => {
  await withNetwork('ficha-1', async ({ net, sent, fire }) => {
    net.joinLobby('Ana');
    net.requestJump();
    net.sendSlideState(true);
    assert.deepEqual(sent.map((m) => m.ev), ['join_lobby']);
    fire('lobby_joined', { selfId: 'p1', resumeToken: 'ficha-2', resumed: true });
    net.requestJump();
    assert.deepEqual(sent.map((m) => m.ev), ['join_lobby', 'player_jump']);
  });
});

test('el final de una partida se cuenta y suena una sola vez aunque llegue otra vez al volver (o tras recargar)', async () => {
  const saved = new Map();
  const before = ['localStorage', 'sessionStorage'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const store = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
  for (const [k] of before) Object.defineProperty(globalThis, k, { value: store, configurable: true });
  try {
    let sounds = 0;
    const shown = [];
    /** La página con su perfil (ui/playerStats.js); otra `copia` es la página recargada. */
    const open = async (copy) => {
      const stats = await import(`../client/js/ui/playerStats.js?${copy}`);
      const st = makeState({ ...stats, audio: Object.assign(anything(), { playVictory: () => sounds++ }), lobby: Object.assign(anything(), { renderGameOver: (...a) => shown.push(a) }) });
      return { over: (d) => page(st).onGameOver(d), stats };
    };
    const over = { matchId: 3, endedAt: 1000, winnerId: 'yo', ranking: [{ id: 'yo', kills: 2, placement: 1 }] };
    const a = await open('a');
    a.over(over);
    assert.deepEqual([a.stats.loadStats(), sounds], [{ games: 1, wins: 1, kills: 2 }, 1]);
    a.over({ ...over });
    const b = await open('b');
    b.over({ ...over });
    assert.deepEqual([b.stats.loadStats(), sounds], [{ games: 1, wins: 1, kills: 2 }, 1]);
    assert.equal(shown.length, 3, 'la pantalla final sí sale');
    // La partida siguiente, y la número 3 de un servidor reiniciado
    b.over({ ...over, matchId: 4, endedAt: 2000 });
    b.over({ ...over, endedAt: 9000 });
    assert.deepEqual([b.stats.loadStats().games, sounds], [3, 3]);
  } finally {
    for (const [k, d] of before) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
});

test('salió a la sala a mitad de partida: no se queda «fuera» en la siguiente ni si la sala volvió durante un corte', () => {
  // Otra ronda empieza: entra en ella
  let st = makeState({ leftMatch: true, localPlayer: { active: false } });
  page(st).onGameStarted(resumedData({ x: 1, y: 2, z: 3 }));
  assert.equal(st.leftMatch, false);
  assert.equal(st.localPlayer.active, true);
  // O la mira, si ya había empezado y entra a la mitad
  st = makeState({ leftMatch: true, localPlayer: { active: false } });
  page(st).onResumed({ ...resumedData({}), alive: false }, false);
  assert.deepEqual([st.leftMatch, st.localPlayer.active, st.localPlayer.alive], [false, true, false]);
  // Todos volvieron a la sala mientras no tenía conexión: el aviso se perdió
  st = makeState({ leftMatch: true, localPlayer: { active: false } });
  page(st).onLobbyJoined({ selfId: 'yo', phase: GAME_PHASE.LOBBY, resumed: true });
  assert.equal(st.leftMatch, false);
  // La partida sigue: continúa en la sala
  st = makeState({ leftMatch: true, localPlayer: { active: false } });
  page(st).onLobbyJoined({ selfId: 'yo', phase: GAME_PHASE.PLAYING, resumed: true });
  assert.equal(st.leftMatch, true);
});
