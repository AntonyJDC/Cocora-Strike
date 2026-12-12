// Gesto (baile) del jugador local y servidor de acuerdo, sin ventanas de tiempo: el cliente manda con la petición su
// último paso de entrada; el servidor decide cuando ha simulado ese paso (su estado ya es el del cliente al pedirlo) y
// el cliente da el baile por rechazado solo cuando el snapshot muestra que el servidor ya pasó de ese paso (dos veces).
// Si el servidor no lo empezó o lo cortó, el cliente lo corta con el mismo camino que moverse (el arma de primera
// persona se vuelve a sacar).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GameRoom } from '../server/gameRoom.js';
import { sanitizers } from '../server/validation.js';
import { C2S } from '../shared/protocol.js';
import { PLAYER_INPUT_BUTTONS } from '../shared/config.js';
import { EMOTE_START_GRACE_MS, EMOTE_PENDING_MAX_MS, EMOTE_CONFIRM_SAFETY_MS, emoteServerVerdict } from '../shared/emotes.js';

const read = (rel) => fs.readFileSync(new URL(`../client/js/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function withClock(fn) {
  const realNow = Date.now;
  const clock = { now: 1_000_000 };
  Date.now = () => clock.now;
  try {
    return fn(clock);
  } finally {
    Date.now = realNow;
  }
}

function roomOnGround() {
  const io = { emit() {}, to() { return io; } };
  const r = new GameRoom(io);
  clearInterval(r.tickInterval);
  r.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno');
  r.addHumanPlayer({ id: 'h2', emit() {} }, 'Dos');
  r.startGame({ practice: true });
  const me = r.players.get('h1');
  // En tierra de verdad (los pasos de entrada se simulan con el terreno)
  const y = r.map.getTerrainHeightAt(40, 10);
  Object.assign(me, { state: 'ground', x: 40, y, z: 10, vx: 0, vy: 0, vz: 0, onGround: true, alive: true, isCrouching: false, isProne: false, isSliding: false, isSwimming: false });
  return { r, me };
}

/** Pasos de entrada quietos (como los del cliente); en los de `press` se pulsa C (agacharse es un interruptor). */
function steps(me, from, to, press = []) {
  const out = [];
  for (let seq = from; seq <= to; seq++) {
    out.push({ seq, moveX: 0, moveZ: 0, yaw: me.yaw || 0, pitch: 0, buttons: press.includes(seq) ? PLAYER_INPUT_BUTTONS.CROUCH : 0, equipped: me.equipped });
  }
  return out;
}

test('servidor, cola atrasada: se pidió de pie tras agacharse; con 30 pasos en cola (más de 200 ms) el baile empieza al simular el paso', () => {
  withClock((clock) => {
    const { r, me } = roomOnGround();
    const base = me.lastProcessedSeq || 0;
    // Se agacha en el primer paso y se levanta en el 16 (medio segundo de pasos en cola, como con Wi-Fi); pide el baile
    // con el último
    r.handlePlayerInput('h1', { yaw: 0, pitch: 0, steps: steps(me, base + 1, base + 30, [base + 1, base + 16]) });
    r.handleEmote('h1', 'salsa', base + 30);
    assert.equal(me.emote, '');
    assert.equal(me.emotePending?.seq, base + 30, 'espera al paso');
    let sawCrouch = false;
    let started = -1;
    for (let i = 0; i < 20 && started < 0; i++) {
      clock.now += 50;
      r.tick();
      if (me.isCrouching) sawCrouch = true;
      if (me.emote) started = i;
      if (!me.emote) assert.ok(me.emotePending, `sigue en espera en el tick ${i} (paso ${me.lastProcessedSeq})`);
    }
    assert.ok(sawCrouch, 'el servidor pasó por los pasos agachado');
    assert.match(me.emote, /^salsa#\d+$/, 'empieza al llegar al paso');
    assert.ok(me.lastProcessedSeq >= base + 30);
    assert.ok((started + 1) * 50 > EMOTE_START_GRACE_MS, 'después de lo que daba la ventana de tiempo de antes');
  });
});

test('servidor: si al llegar al paso algo lo impide, se descarta una vez (no se reintenta); el tope de seguridad lo quita', () => {
  withClock((clock) => {
    const { r, me } = roomOnGround();
    const base = me.lastProcessedSeq || 0;
    r.handlePlayerInput('h1', { yaw: 0, pitch: 0, steps: steps(me, base + 1, base + 6, [base + 1]) });
    r.handleEmote('h1', 'salsa', base + 6);
    for (let i = 0; i < 4; i++) {
      clock.now += 50;
      r.tick();
    }
    assert.equal(me.emote, '', 'agachado en ese paso: rechazado');
    assert.equal(me.emotePending, null, 'decidido una sola vez');
    // Paso que no llega nunca: tope de seguridad
    r.handleEmote('h1', 'salsa', base + 500);
    assert.ok(me.emotePending);
    clock.now += EMOTE_PENDING_MAX_MS + 60;
    r.tick();
    assert.equal(me.emotePending, null);
    assert.equal(me.emote, '');
  });
});

test('servidor: paso ya simulado y nada lo impide, empieza ya; impedido, rechazado ya; cliente sin seq, la espera corta de antes', () => {
  withClock((clock) => {
    const { r, me } = roomOnGround();
    me.lastProcessedSeq = 100;
    r.handleEmote('h1', 'raya', 90);
    assert.match(me.emote, /^raya#\d+$/);
    r.handleEmote('h1', null);
    me.isCrouching = true;
    r.handleEmote('h1', 'raya', 100);
    assert.equal(me.emote, '');
    assert.equal(me.emotePending, null, 'rechazado sin espera');
    // Cliente anterior (sin seq)
    r.handleEmote('h1', 'salsa');
    assert.equal(me.emotePending?.seq, null);
    me.isCrouching = false;
    clock.now += 50;
    r.updateEmote(me, Date.now());
    assert.match(me.emote, /^salsa#\d+$/);
    r.handleEmote('h1', null);
    me.isCrouching = true;
    r.handleEmote('h1', 'salsa');
    r.updateEmote(me, Date.now() + EMOTE_START_GRACE_MS + 10);
    assert.equal(me.emotePending, null);
  });
});

test('servidor: pedido al soltar W corriendo (aún frenando en ese paso), espera a que pare y no empieza para cortarse', () => {
  withClock((clock) => {
    const { r, me } = roomOnGround();
    const base = me.lastProcessedSeq || 0;
    const run = [];
    for (let seq = base + 1; seq <= base + 20; seq++) {
      run.push({ seq, moveX: 0, moveZ: 1, yaw: 0, pitch: 0, buttons: PLAYER_INPUT_BUTTONS.SPRINT, equipped: me.equipped });
    }
    r.handlePlayerInput('h1', { yaw: 0, pitch: 0, steps: [...run, ...steps(me, base + 21, base + 22)] });
    for (let i = 0; i < 8; i++) {
      clock.now += 50;
      r.tick();
    }
    assert.equal(me.lastProcessedSeq, base + 22);
    assert.ok(Math.hypot(me.vx, me.vz) > 1.2, `aún frena (${Math.hypot(me.vx, me.vz).toFixed(2)} m/s)`);
    // Pedido con el paso ya simulado: no empieza todavía
    r.handleEmote('h1', 'salsa', base + 22);
    assert.equal(me.emote, '');
    assert.ok(me.emotePending, 'espera a que pare');
    // Siguen pasos quietos: empieza al parar y no se corta
    r.handlePlayerInput('h1', { yaw: 0, pitch: 0, steps: steps(me, base + 23, base + 50) });
    let began = false;
    let cut = false;
    for (let i = 0; i < 12; i++) {
      clock.now += 50;
      r.tick();
      if (me.emote) began = true;
      else if (began) cut = true;
    }
    assert.ok(began, 'empieza al parar');
    assert.equal(cut, false, 'no se corta');
    assert.match(me.emote, /^salsa#\d+$/);
  });
});

test('cliente: canEmote no deja empezar moviéndose (estado predicho); el menú sí se abre', async () => {
  const { pl, sent } = fakeLocalPlayer(await loadEmoteMethods());
  pl.vx = 3;
  pl.vz = 0;
  assert.equal(pl.canEmote(), false);
  assert.equal(pl.canEmote(false), true);
  pl.toggleEmoteMenu(true);
  assert.equal(pl.emoteMenuOpen, true, 'el menú se abre');
  pl.updateEmote();
  assert.equal(pl.emoteMenuOpen, true, 'y no se cierra por ir frenando');
  pl.vx = 0.5;
  assert.equal(pl.canEmote(), true);
  assert.equal(pl.startEmote('salsa'), true, 'parado (bajo EMOTE_CANCEL_SPEED): sí');
  assert.equal(sent.length, 1);
});

test('cliente: pedido al soltar W (aún frenando) no se pierde: espera y empieza al parar', async () => {
  // Antes se descartaba en silencio: al soltar W y pulsar el gesto, no hacía nada
  const { pl, sent } = fakeLocalPlayer(await loadEmoteMethods());
  pl.vx = 3;
  assert.equal(pl.startEmote('salsa'), true, 'aceptado (en cola)');
  assert.ok(!pl.emoteId, 'todavía no baila');
  assert.equal(sent.length, 0, 'ni se pide al servidor frenando (lo cortaría)');
  pl.updateEmote();
  assert.ok(!pl.emoteId);
  pl.vx = 0.4; // ya paró
  pl.updateEmote();
  assert.equal(pl.emoteId, 'salsa', 'empieza en cuanto para');
  assert.equal(sent[0][0], 'salsa');
  // Volver a moverse mientras espera lo descarta
  const b = fakeLocalPlayer(await loadEmoteMethods());
  b.pl.vx = 3;
  b.pl.startEmote('salsa');
  b.pl.keys.KeyW = true;
  b.pl.updateEmote();
  b.pl.keys.KeyW = false;
  b.pl.vx = 0;
  b.pl.updateEmote();
  assert.ok(!b.pl.emoteId, 'moverse lo cancela');
  assert.equal(b.sent.length, 0);
  // Con una tecla de movimiento pulsada no se encola (se está moviendo a propósito)
  const c = fakeLocalPlayer(await loadEmoteMethods());
  c.pl.vx = 3;
  c.pl.keys.KeyW = true;
  assert.equal(c.pl.startEmote('salsa'), false);
});

test('validación: seq entero opcional', () => {
  const s = sanitizers[C2S.PLAYER_EMOTE];
  assert.deepEqual(s({ id: 'salsa', seq: 42 }), { id: 'salsa', seq: 42 });
  assert.deepEqual(s({ id: 'salsa' }), { id: 'salsa' });
  assert.deepEqual(s({ id: 'salsa', seq: 1.5 }), { id: 'salsa' });
  assert.deepEqual(s({ id: 'salsa', seq: -3 }), { id: 'salsa' });
  assert.deepEqual(s({ id: null, seq: 9 }), { id: null });
});

test('emoteServerVerdict: confirma con un valor nuevo; rechaza solo cuando el servidor pasó del paso en dos snapshots', () => {
  const st = (seq, base = '') => ({ confirmed: false, base, seq, seen: 0, sentAt: 0 });
  const a = st(50);
  // Ida y vuelta lenta: muchos snapshots con lastSeq por detrás y más de un segundo, sin rechazar
  for (let t = 0; t < 2000; t += 50) assert.equal(emoteServerVerdict(a, '', 30 + Math.floor(t / 100), t), null);
  assert.equal(emoteServerVerdict(a, '', 50, 2100), null, 'justo en el paso: aún no');
  assert.equal(emoteServerVerdict(a, '', 51, 2150), null, 'primer snapshot pasado el paso: aún no (un tick)');
  assert.equal(emoteServerVerdict(a, '', 52, 2200), 'reject');
  const b = st(50);
  assert.equal(emoteServerVerdict(b, '', 51, 100), null);
  assert.equal(emoteServerVerdict(b, 'salsa#4', 52, 150), 'confirm', 'el servidor lo empezó');
  // El gesto de antes sigue llegando en snapshots que ya iban de camino: no confirma el nuevo
  const c = st(50, 'salsa#3');
  assert.equal(emoteServerVerdict(c, 'salsa#3', 40, 100), null);
  assert.equal(emoteServerVerdict(c, 'salsa#4', 51, 150), 'confirm');
  // Sin seq (o un servidor que no contesta): solo el tope de seguridad
  const d = st(null);
  assert.equal(emoteServerVerdict(d, '', 999, EMOTE_CONFIRM_SAFETY_MS - 1), null);
  assert.equal(emoteServerVerdict(d, '', 999, EMOTE_CONFIRM_SAFETY_MS), 'reject');
  const ok = { confirmed: true, base: '', seq: 50, seen: 0, sentAt: 0 };
  assert.equal(emoteServerVerdict(ok, 'salsa#4', 60, 5000), null);
  assert.equal(emoteServerVerdict(ok, '', 61, 5050), 'cut', 'el servidor lo cortó (un golpe)');
});

/** emoteMethods del cliente (player/emotes.js) con sus imports '/shared/...' apuntando al disco. */
async function loadEmoteMethods() {
  const shared = new URL('../shared/', import.meta.url).href;
  const src = read('player/emotes.js').replace(/from '\/shared\//g, `from '${shared}`);
  const mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
  return mod.emoteMethods;
}

function fakeLocalPlayer(emoteMethods) {
  const sent = [];
  let redraws = 0;
  const pl = {
    active: true, alive: true, state: 'ground', keys: {}, yaw: 0.3, viewMode: 'first', inputSeq: 200,
    fpRig: { redrawWeapon: () => { redraws++; } },
    onEmoteRequest: (id, seq) => sent.push([id, seq])
  };
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(emoteMethods))) Object.defineProperty(pl, k, d);
  return { pl, sent, redraws: () => redraws };
}

test('cliente: manda su último paso; con la vuelta lenta no corta, y rechazado lo corta al pasar el servidor de ese paso', async () => {
  const { pl, sent, redraws } = fakeLocalPlayer(await loadEmoteMethods());
  pl.syncEmoteFromServer('', 180);
  assert.ok(pl.startEmote('salsa'));
  assert.deepEqual(sent[0], ['salsa', 200]);
  const t0 = pl.emoteHandshake.sentAt;
  // Un segundo de snapshots con el servidor por detrás (cola atrasada, Wi-Fi): sigue bailando
  for (let i = 0; i < 20; i++) pl.syncEmoteFromServer('', 180 + i, t0 + 50 * i);
  assert.equal(pl.emoteId, 'salsa');
  pl.syncEmoteFromServer('', 201, t0 + 1050);
  assert.equal(pl.emoteId, 'salsa', 'un snapshot pasado el paso: espera un tick');
  pl.syncEmoteFromServer('', 204, t0 + 1100);
  assert.equal(pl.emoteId, null, 'rechazado');
  assert.deepEqual(sent[1], [null, undefined]);
  assert.equal(redraws(), 1, 'el arma de primera persona se vuelve a sacar');
});

test('cliente: confirmado sigue bailando aunque pase tiempo; si el servidor lo corta, se corta sin volver a avisar', async () => {
  const { pl, sent, redraws } = fakeLocalPlayer(await loadEmoteMethods());
  pl.syncEmoteFromServer('', 190);
  pl.startEmote('vallenato');
  const t0 = pl.emoteHandshake.sentAt;
  pl.syncEmoteFromServer('vallenato#7', 201, t0 + 600);
  pl.syncEmoteFromServer('vallenato#7', 260, t0 + 5000);
  assert.equal(pl.emoteId, 'vallenato');
  pl.syncEmoteFromServer('', 261, t0 + 5050);
  assert.equal(pl.emoteId, null);
  assert.equal(sent.length, 1);
  assert.equal(redraws(), 1);
});

test('cliente: la petición lleva el seq a la red y cada snapshot pasa lastSeq', () => {
  assert.match(read('main.js'), /localPlayer\.syncEmoteFromServer\?\.\(me\.emote, me\.lastSeq\);/);
  assert.match(read('main.js'), /localPlayer\.onEmoteRequest = \(id, seq\) => net\.sendEmote\(id, seq\);/);
  assert.match(read('net/network.js'), /sendEmote\(id, seq\) \{\n\s*this\.socket\.emit\(C2S\.PLAYER_EMOTE, Number\.isFinite\(seq\) && id \? \{ id, seq \} : \{ id: id \?\? null \}\);/);
  const idx = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(idx, /room\.handleEmote\(socket\.id, data\?\.id \?\? null, data\?\.seq\)/);
});
