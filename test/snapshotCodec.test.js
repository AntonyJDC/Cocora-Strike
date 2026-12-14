// Códec compacto de world_tick: ida y vuelta exacta, envío diferencial de lo frío e interés de la fauna
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldTickEncoder,
  WorldTickDecoder,
  KEYFRAME_TICKS,
  PLAYER_PRIVATE_FIELDS,
  WILDLIFE_INTEREST_RADIUS
} from '../shared/snapshotCodec.js';
import { GameRoom } from '../server/gameRoom.js';
import { PLAYER_STATE, PLAYER_INPUT_BUTTONS } from '../shared/config.js';

/** Bytes en el cable: JSON (socket.io pone un marcador por cada adjunto binario) + los adjuntos binarios. */
function wireBytes(msg) {
  let bin = 0;
  const json = JSON.stringify(msg, (k, v) => {
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) { bin += v.byteLength; return { _placeholder: true, num: 0 }; }
    return v;
  });
  return Buffer.byteLength(json) + bin;
}

function fullPlayer(id, overrides = {}) {
  return {
    id, name: `N-${id}`, isBot: false, colorIdx: 2, seatIndex: 1, cabinProgress: 0, alive: true, hp: 80,
    maxHp: 100, kills: 1, state: 'ground', x: 1.5, y: 2.25, z: -3.125, vx: 0.5, vz: -0.25, vy: 0, lastSeq: 42,
    yaw: 1.234, pitch: -0.1, onGround: true, animWalk: 0.5, moveMode: 'run', isSliding: false, isCrouching: true,
    jumpAltitude: 175.7, equipped: 'pistol', mag: 7, reserveAmmo: 24, medkits: 1, bandages: 2, isSwimming: false,
    breath: 100, isHealing: false, healingItem: null, reloading: false,
    unlockedWeapons: { pistol: true, rifle: false },
    weaponSkins: { pistol: 'v2:pistola-9mm' },
    throwables: { 'v2:molotov': 2 },
    character: 'selva',
    team: 'A',
    parachute: 'parachute_military',
    reviving: false,
    vehicleId: null,
    seat: -1,
    armor: 40,
    shield: 180,
    emote: 'salsa#1',
    drone: false,
    healEnd: 'done#2',
    downed: 0,
    ads: true,
    ...overrides
  };
}

const plane = { active: true, aircraftType: 'ch47', label: 'CH-47F', x: 1, y: 200, z: 2, vx: 3, vz: 4, yaw: 0.6, speed: 5, elapsed: 1.5, maxDuration: 60 };
const storm = { centerX: 0, centerZ: 0, radius: 300, targetRadius: 200, state: 'waiting', timer: 30, phaseIndex: 1, dps: 1 };

test('códec: ida y vuelta reconstruye exactamente el snapshot completo', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const players = { a: fullPlayer('a'), b: fullPlayer('b', { isBot: true, state: 'plane', alive: false }) };
  const wildlife = [{ id: 'w1', species: 'cow', x: 1, y: 2, z: 3, yaw: 0.5, hp: 50, maxHp: 50, aiState: 'idle', pose: 'graze', animPhase: 0.3 }];
  const snap = dec.decode(enc.encode({ t: 1000, players, wildlife, plane, storm, aliveCount: 2 }));
  assert.deepEqual(snap.players, players);
  assert.deepEqual(snap.wildlife, wildlife);
  assert.deepEqual(snap.plane, plane);
  assert.deepEqual(snap.storm, storm);
  assert.equal(snap.aliveCount, 2);
  assert.equal(snap.t, 1000);
});

test('códec: lo frío solo viaja al cambiar o en fotograma clave; el avión es un objeto nuevo por tick', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const p = fullPlayer('a');
  const frame = () => enc.encode({ t: 0, players: { a: p }, wildlife: [], plane, storm, aliveCount: 1 });
  const first = frame();
  assert.ok(first.pc && first.plc && first.s, 'primer tick = fotograma clave');
  const s1 = dec.decode(first);
  const second = frame();
  assert.equal(second.pc, undefined, 'sin cambios no se reenvía lo frío');
  assert.equal(second.plc, undefined, 'la parte fija del avión no se reenvía');
  const s2 = dec.decode(second);
  assert.notEqual(s2.plane, s1.plane, 'objeto nuevo: el cliente lo detecta como dato fresco');
  assert.equal(s2.plane.aircraftType, 'ch47');
  assert.equal(s2.storm.radius, 300, 'la tormenta se mantiene entre envíos');
  assert.equal(s2.players.a.name, 'N-a', 'lo frío sale de la caché');

  p.medkits = 2;
  const third = frame();
  assert.ok(third.pc?.a, 'un cambio de inventario viaja de inmediato');
  assert.equal(dec.decode(third).players.a.medkits, 2);

  // Un cliente nuevo sin caché recibe todo en el siguiente fotograma clave
  const late = new WorldTickDecoder();
  let snap = null;
  for (let i = 0; i < KEYFRAME_TICKS; i++) snap = late.decode(frame());
  assert.equal(snap.players.a.medkits, 2);
});

test('códec: la fauna lejana de todos los humanos no se envía', () => {
  const enc = new WorldTickEncoder({ binary: false });
  const near = { id: 'n', species: 'cow', x: 10, y: 0, z: 10, yaw: 0, hp: 1, maxHp: 1, aiState: 'idle', pose: 'idle', animPhase: 0 };
  const far = { ...near, id: 'f', x: WILDLIFE_INTEREST_RADIUS * 3 };
  const msg = enc.encode({ t: 0, players: {}, wildlife: [near, far], plane: null, storm, aliveCount: 0, interest: [{ x: 0, z: 0 }] });
  assert.deepEqual(msg.w.map((w) => w[0]), ['n']);
  assert.equal(msg.pl, null);
});

test('códec: una partida real con 2 humanos + 2 bots cabe holgadamente en 30 KB/s', () => {
  let bytes = 0;
  let ticks = 0;
  const io = { emit(ev, d) { if (ev === 'world_tick') { bytes += wireBytes(d); ticks++; } }, to() { return io; } };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno');
  room.addHumanPlayer({ id: 'h2', emit() {} }, 'Dos');
  room.startGame({ autoFillBots: false, botCount: 2 });
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  try {
    for (let i = 0; i < 20 * 30; i++) { t += 50; room.tick(); }
  } finally {
    Date.now = realNow;
  }
  const kbps = bytes / 1024 / (ticks / 20);
  assert.ok(kbps < 20, `world_tick ocupa ${kbps.toFixed(2)} KB/s (antes ~160 KB/s)`);
});

test('códec binario: valores fuera de columna (null, decimales de más, enteros enormes, >255 cadenas) viajan exactos', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const players = {};
  for (let i = 0; i < 300; i++) {
    players[`p${i}`] = fullPlayer(`p${i}`, {
      equipped: i === 0 ? null : `arma_${i}`, // 300 cadenas distintas: la tabla se llena y el resto se escapa
      hp: i === 1 ? 80.5 : 80,
      lastSeq: i === 2 ? 3e9 : 42,
      x: i === 3 ? 0.1 + 0.2 : 1.5,
      breath: i === 4 ? 300 : 100,
      mag: i === 5 ? undefined : 7
    });
  }
  const msg = enc.encode({ t: 5, players, wildlife: [], plane: null, storm, aliveCount: 300 });
  assert.ok(msg.pb instanceof ArrayBuffer && msg.bx.length > 0, 'binario con escapes');
  const snap = dec.decode(msg);
  const expected = new WorldTickDecoder().decode(new WorldTickEncoder({ binary: false }).encode({ t: 5, players, wildlife: [], plane: null, storm, aliveCount: 300 }));
  assert.deepStrictEqual(snap.players, expected.players);
  assert.equal(snap.players.p3.x, 0.1 + 0.2);
  assert.equal(snap.players.p2.lastSeq, 3e9);
});

test('códec binario: sin tabla de ids un cliente nuevo espera al fotograma clave', () => {
  const enc = new WorldTickEncoder();
  const p = { a: fullPlayer('a') };
  const frame = () => enc.encode({ t: 0, players: p, wildlife: [], plane: null, storm, aliveCount: 1 });
  frame(); // fotograma clave con pid
  const late = new WorldTickDecoder();
  late.seedPlayers(p); // el cliente nuevo ya tiene lo frío (game_started)
  assert.deepEqual(Object.keys(late.decode(frame()).players), [], 'sin pid todavía');
  let snap = null;
  for (let i = 1; i < KEYFRAME_TICKS; i++) snap = late.decode(frame());
  assert.deepEqual(Object.keys(snap.players), ['a']);
});

test('códec binario: en una partida real reconstruye lo mismo que JSON en cada tick y ocupa menos', () => {
  const room = new GameRoom({ emit() {}, to() { return this; } });
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno');
  room.startGame({ autoFillBots: true, botCount: 6 });
  const json = new WorldTickEncoder({ binary: false });
  const jsonDec = new WorldTickDecoder();
  const binDec = new WorldTickDecoder();
  const encodeBin = room.tickEncoder.encode.bind(room.tickEncoder);
  let compared = 0;
  let jsonBytes = 0;
  let binBytes = 0;
  room.tickEncoder.encode = (full) => {
    const copy = JSON.parse(JSON.stringify(full));
    const jm = json.encode(copy);
    const bm = encodeBin(full);
    jsonBytes += wireBytes(jm);
    binBytes += wireBytes(bm);
    assert.deepStrictEqual(binDec.decode(bm), jsonDec.decode(JSON.parse(JSON.stringify(jm))));
    compared++;
    return bm;
  };
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  try {
    for (let i = 0; i < 20 * 40; i++) { t += 50; room.tick(); }
  } finally {
    Date.now = realNow;
  }
  assert.ok(compared > 700, `ticks comparados: ${compared}`);
  assert.ok(binBytes < jsonBytes * 0.6, `binario ${binBytes} B vs JSON ${jsonBytes} B`);
});

test('códec binario: solo viajan los campos que cambian y un tick perdido nunca produce valores viejos', () => {
  const enc = new WorldTickEncoder();
  const p = { a: fullPlayer('a'), b: fullPlayer('b') };
  const frame = () => enc.encode({ t: 0, players: p, wildlife: [], plane: null, storm, aliveCount: 2 });
  const dec = new WorldTickDecoder();
  dec.seedPlayers(p);
  const k = frame();
  dec.decode(k);
  const still = frame();
  assert.ok(still.pb.byteLength < k.pb.byteLength / 4, `sin cambios: ${still.pb.byteLength} B vs ${k.pb.byteLength} B`);
  const s2 = dec.decode(still);
  assert.equal(s2.players.a.x, 1.5, 'lo que no cambió sale de la base');
  assert.equal(s2.players.b.hp, 80);
  // Se pierde un tick con cambios
  p.a.x = 99.125;
  frame();
  p.b.hp = 10;
  const after = dec.decode(frame());
  assert.equal(after.players.a, undefined, 'tras el salto no hay base: espera al fotograma clave');
  assert.equal(after.players.b, undefined);
  let snap = null;
  for (let i = 0; i < KEYFRAME_TICKS; i++) snap = dec.decode(frame());
  assert.equal(snap.players.a.x, 99.125);
  assert.equal(snap.players.b.hp, 10);
});

// ---------------- Vehículos ----------------
function vehicle(id, overrides = {}) {
  return { id, type: 'hummer', x: 10.125, y: 20.5, z: -4.25, heading: 1.571, pitch: 0.05, roll: -0.02, vx: 0, vy: 0, vz: 0, speed: 0, steer: 0, hp: 1500, occupants: '', flags: 9, rotor: 0, tyaw: 0, tpitch: 0, tammo: 0, tammo2: 0, treload: 0, treload2: 0, ...overrides };
}

test('vehículos: ida y vuelta exacta y fuera del fotograma clave solo viajan los que se mueven u ocupados', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const players = { a: fullPlayer('a', { state: 'vehicle', vehicleId: 'veh_2', seat: 0 }) };
  const parked = vehicle('veh_1');
  const moving = vehicle('veh_2', { type: 'moto', vx: 3.25, vz: -1.5, speed: 3.571, steer: 0.125, hp: 350, occupants: 'a', flags: 9 });
  const far = vehicle('veh_3', { x: 300, z: 300 });
  const interest = [{ x: 0, z: 0 }];
  const s0 = dec.decode(enc.encode({ t: 1, players, wildlife: [], plane: null, storm, aliveCount: 1, vehicles: [parked, moving, far], interest }));
  assert.deepEqual(s0.vehicles, [parked, moving], 'fotograma clave: todos los cercanos (el lejano no)');
  assert.equal(s0.players.a.vehicleId, 'veh_2');
  assert.equal(s0.players.a.seat, 0);
  const s1 = dec.decode(enc.encode({ t: 2, players, wildlife: [], plane: null, storm, aliveCount: 1, vehicles: [parked, moving, far], interest }));
  assert.deepEqual(s1.vehicles, [moving], 'después: solo el que se mueve o va ocupado');
});

test('vehículos: 14 en marcha y 20 jugadores caben en menos de 1.5 KB por tick', () => {
  const enc = new WorldTickEncoder();
  const players = {};
  for (let i = 0; i < 20; i++) players[`p${i}`] = fullPlayer(`p${i}`, { x: Math.round(i * 3137) / 1000, z: -Math.round(i * 1711) / 1000 });
  const vehicles = [];
  for (let i = 0; i < 14; i++) vehicles.push(vehicle(`veh_${i + 1}`, { x: Math.round(i * 7313.1) / 1000, z: Math.round(i * 2177) / 1000, vx: 5.123, vz: 2.871, speed: 5.877, occupants: `p${i}`, heading: Math.round(i * 412.3) / 1000 }));
  enc.encode({ t: 1, players, wildlife: [], plane: null, storm, aliveCount: 20, vehicles });
  let max = 0;
  for (let k = 0; k < 5; k++) {
    // El servidor manda los valores ya redondeados a milímetros (quantize), como con los jugadores
    for (const v of vehicles) {
      v.x = Math.round((v.x + 0.2731) * 1000) / 1000;
      v.heading = Math.round((v.heading + 0.0117) * 1000) / 1000;
    }
    for (const id in players) players[id].x = Math.round((players[id].x + 0.1) * 1000) / 1000;
    max = Math.max(max, wireBytes(enc.encode({ t: 2 + k, players, wildlife: [], plane: null, storm, aliveCount: 20, vehicles })));
  }
  assert.ok(max < 1.5 * 1024, `tick de ${max} bytes`);
});

test('códec: apuntar viaja en cada tick (un byte, solo al cambiar) y lo decide el servidor con el botón del paso', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const p = fullPlayer('a', { ads: false });
  const tick = () => {
    const msg = enc.encode({ t: 0, players: { a: p }, wildlife: [], plane: null, storm, aliveCount: 1 });
    return { bytes: wireBytes(msg), ads: dec.decode(msg).players.a.ads };
  };
  assert.equal(tick().ads, false);
  const still = tick().bytes;
  p.ads = true;
  const changed = tick();
  assert.equal(changed.ads, true);
  assert.ok(changed.bytes - still <= 1, `${changed.bytes - still} bytes de más`);

  const io = { emit() {}, to() { return io; } };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  const h = room.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno') || room.players.get('h1');
  room.startGame({ autoFillBots: false, botCount: 0 });
  Object.assign(h, { alive: true, state: PLAYER_STATE.GROUND, onGround: true, equipped: 'assault_rifle', reloadingUntil: 0, healingUntil: 0 });
  const step = (buttons) => {
    h.inputQueue = [{ seq: (h.lastProcessedSeq || 0) + 1, moveX: 0, moveZ: 0, yaw: 0, buttons, equipped: 'assault_rifle' }];
    room.runQueuedInputSteps(h);
    return room.serializePlayers()[h.id].ads;
  };
  assert.equal(step(PLAYER_INPUT_BUTTONS.ADS), true);
  h.reloadingUntil = Date.now() + 5000;
  assert.equal(room.serializePlayers()[h.id].ads, false, 'recargando no apunta');
  h.reloadingUntil = 0;
  assert.equal(step(0), false);
  step(PLAYER_INPUT_BUTTONS.ADS);
  h.equipped = 'fists';
  assert.equal(room.serializePlayers()[h.id].ads, false, 'sin arma no apunta');
});

// ---------------- Solo lo que cambia, fotograma clave a pedido, drones y lo privado ----------------
test('códec: un cambio frío manda solo ese campo y conserva los objetos que no cambiaron', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const p = fullPlayer('a');
  const frame = () => dec.decode(enc.encode({ t: 0, players: { a: p }, wildlife: [], plane: null, storm, aliveCount: 1 }));
  const skins = frame().players.a.weaponSkins;
  p.armor = 12;
  const raw = enc.encode({ t: 0, players: { a: p }, wildlife: [], plane: null, storm, aliveCount: 1 });
  assert.equal(raw.pc.a.length, 2, 'máscara y el valor nuevo');
  const s = dec.decode(raw);
  assert.equal(s.players.a.armor, 12);
  assert.equal(s.players.a.name, 'N-a');
  for (let i = 0; i < KEYFRAME_TICKS; i++) assert.equal(frame().players.a.weaponSkins, skins, 'el mismo objeto, también tras la clave');
  p.weaponSkins = { pistol: 'otra' };
  assert.deepEqual(frame().players.a.weaponSkins, { pistol: 'otra' });
});

test('códec: el fotograma clave a pedido pone al día a un cliente sin tocar lo de los demás', () => {
  const enc = new WorldTickEncoder();
  const old = new WorldTickDecoder();
  const late = new WorldTickDecoder();
  const players = { a: fullPlayer('a'), b: fullPlayer('b') };
  const parked = vehicle('veh_7', { x: 400 });
  const full = () => ({ t: 0, players, wildlife: [], plane, storm, aliveCount: 2, vehicles: [parked], interest: [{ x: 0, z: 0 }] });
  for (let i = 0; i < 5; i++) old.decode(enc.encode(full()));
  // Llega tarde: el diferencial no le sirve y lo sabe
  const missed = enc.encode(full());
  old.decode(missed);
  late.decode(missed);
  assert.equal(late.needsKeyframe, true);
  old.decode(enc.encode(full()));
  const s = late.decode(enc.encodeKeyframe(full()));
  assert.equal(late.needsKeyframe, false);
  assert.deepEqual(s.players, players);
  assert.deepEqual(s.vehicles, [parked], 'los vehículos de todo el mapa: ya no se repiten cada segundo');
  players.a.x = 7.5;
  players.b.armor = 3;
  const next = enc.encode(full());
  for (const d of [old, late]) {
    const r = d.decode(next);
    assert.deepEqual(r.players, players, 'a partir de ahí, el mismo diferencial vale para los dos');
    assert.equal(d.needsKeyframe, false);
  }
});

test('códec: un vehículo parado se manda al acercarse alguien y al cambiar, no en cada fotograma clave', () => {
  const enc = new WorldTickEncoder();
  const v = vehicle('veh_1', { x: 1000 });
  const at = (x) => enc.encode({ t: 0, players: {}, wildlife: [], plane: null, storm, aliveCount: 0, vehicles: [v], interest: [{ x, z: 0 }] });
  assert.equal(at(0).vb, undefined, 'lejos');
  assert.ok(at(1000).vb, 'alguien se acerca');
  assert.equal(at(1000).vb, undefined, 'ya lo tienen');
  v.hp = 900;
  assert.ok(at(1000).vb, 'le pegaron un tiro parado');
});

test('códec: los drones viajan en binario, lo fijo solo al cambiar, y al quedarse sin ninguno llega la lista vacía', () => {
  const enc = new WorldTickEncoder();
  const dec = new WorldTickDecoder();
  const atlas = { id: 'drone_1', type: 'atlas', owner: 'a', x: 1.25, y: 30.5, z: -8.75, yaw: 1.234, pitch: -0.2, hp: 40, maxHp: 40 };
  const halcon = { ...atlas, id: 'drone_2', type: 'halcon', owner: 'b', aimYaw: -2.5, ammo: { missile: 2, gbu: 1, bt500: 1 }, fired: [], leaving: false };
  const send = (drones) => {
    const m = enc.encode({ t: 0, players: {}, wildlife: [], plane: null, storm, aliveCount: 0, drones });
    return { m, s: dec.decode(m) };
  };
  assert.equal(send([]).s.drones, undefined, 'sin drones no se manda nada');
  assert.deepEqual(send([atlas, halcon]).s.drones, [atlas, halcon]);
  atlas.x = 2.5;
  const r = send([atlas, halcon]);
  assert.equal(r.m.dc, undefined);
  assert.deepEqual(r.s.drones, [atlas, halcon]);
  halcon.ammo = { missile: 1, gbu: 1, bt500: 1 };
  halcon.fired = ['ala_1'];
  assert.deepEqual(send([atlas, halcon]).s.drones, [atlas, halcon]);
  assert.deepEqual(send([]).s.drones, []);
  assert.equal(send([]).s.drones, undefined);
});

test('sala: la munición de reserva, las curas y los explosivos solo llegan a su dueño', () => {
  const sent = [];
  const io = { emit: (ev, d) => sent.push({ to: null, ev, d }), to: (to) => ({ emit: (ev, d) => sent.push({ to, ev, d }) }) };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h1', emit() {} }, 'Uno');
  room.addHumanPlayer({ id: 'h2', emit() {} }, 'Dos');
  room.startGame({ botCount: 0 });
  const self = sent.filter((e) => e.ev === 'self_state');
  assert.deepEqual(self.map((e) => e.to), ['h1', 'h2']);
  for (const e of sent.filter((x) => x.to === null && (x.ev === 'game_started' || x.ev === 'world_tick'))) {
    for (const p of Object.values(e.d.players || {})) for (const k of PLAYER_PRIVATE_FIELDS) assert.equal(p[k], undefined, k);
  }
  sent.length = 0;
  room.tick();
  assert.equal(sent.filter((e) => e.ev === 'self_state').length, 0, 'sin cambios no se repite');
  room.players.get('h2').medkits = 3;
  room.tick();
  const again = sent.filter((e) => e.ev === 'self_state');
  assert.deepEqual(again.map((e) => [e.to, e.d.medkits]), [['h2', 3]]);
  const dec = new WorldTickDecoder();
  dec.setSelf('h2', again[0].d);
  const key = room.tickEncoder.encodeKeyframe({ t: 0, players: room.serializePlayers(), wildlife: null, plane: null, storm, aliveCount: 2 });
  const snap = dec.decode(key);
  assert.equal(snap.players.h2.medkits, 3);
  assert.ok(!snap.players.h1.medkits);
});
