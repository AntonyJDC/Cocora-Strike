// Volver a la partida tras un corte, en el cliente (client/js/main.js): los avisos de la red se ejecutan tal como están en el
// archivo, con un entorno de mentira (la página entera necesita un navegador)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GAME_PHASE, PLAYER_STATE, MOVE_MODE } from '../shared/config.js';

const mainSrc = fs.readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const METHODS = ['onLobbyJoined', 'onGameStarted', 'onResumed', 'onTeamRevived', 'onGameOver', 'onReturnedToLobby'];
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
