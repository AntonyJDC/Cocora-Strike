import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TEAM_CONFIG,
  sanitizeTeamConfig,
  isAlly,
  timeoutRoundWinner,
  assignMissingTeams,
  teamStormPhases,
  advanceTeamStorm,
  ZONE_SIZES
} from '../shared/teamMode.js';
import { STORM_STATE, PLAYER_STATE } from '../shared/config.js';
import { VEHICLE_SPAWNS } from '../shared/vehicles.js';
import { teamSpawnSlots, REVIVE_RANGE } from '../server/room/teams.js';
import { sanitizers } from '../server/validation.js';
import { C2S } from '../shared/protocol.js';
import { GameRoom } from '../server/gameRoom.js';

function createFakeIo() {
  const events = [];
  const io = {
    events,
    emit(name, data) {
      events.push({ name, data });
    },
    to() {
      return io;
    }
  };
  return io;
}

function createFakeSocket(id) {
  return { id, emit() {} };
}

function withFakeClock(fn) {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    return fn((ms) => {
      now += ms;
    });
  } finally {
    Date.now = realNow;
  }
}

/** Sala con dos humanos en bandos distintos y la configuración dada (sin el temporizador real; en tierra). */
function teamRoom(config = {}) {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer(createFakeSocket('a1'), 'Amarillo1');
  room.addHumanPlayer(createFakeSocket('b1'), 'Azul1');
  room.setPlayerTeam('a1', 'A');
  room.setPlayerTeam('b1', 'B');
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, fillBots: false, planeDrop: false, ...config });
  room.startGame({ teams: true });
  return { io, room, a: room.players.get('a1'), b: room.players.get('b1') };
}

test('teamMode: la configuración se valida y los tamaños fijos mandan', () => {
  const c = sanitizeTeamConfig({ preset: '2v2', teamSize: 7, roundsToWin: 99, weapons: 'nada', friendlyFire: 'sí' });
  assert.equal(c.teamSize, 2);
  assert.equal(c.roundsToWin, DEFAULT_TEAM_CONFIG.roundsToWin);
  assert.equal(c.weapons, DEFAULT_TEAM_CONFIG.weapons);
  assert.equal(c.friendlyFire, DEFAULT_TEAM_CONFIG.friendlyFire);
  assert.equal(c.planeDrop, true, 'saltar del avión viene marcado por defecto');
  const custom = sanitizeTeamConfig({ preset: 'custom', teamSize: 6, weapons: 'sniper', roundTimeSec: 0, planeDrop: false });
  assert.equal(custom.teamSize, 6);
  assert.equal(custom.weapons, 'sniper');
  assert.equal(custom.roundTimeSec, 0);
  assert.equal(custom.planeDrop, false);
  assert.equal(sanitizeTeamConfig({ preset: 'custom', teamSize: 50 }).teamSize, 8);
});

test('teamMode: aliados, reparto de bandos y ganador por tiempo', () => {
  assert.ok(isAlly({ id: '1', team: 'A' }, { id: '2', team: 'A' }));
  assert.ok(!isAlly({ id: '1', team: 'A' }, { id: '1', team: 'A' }));
  assert.ok(!isAlly({ id: '1', team: null }, { id: '2', team: null }), 'en Battle Royale nadie es aliado');
  const ps = [{ team: 'A' }, { team: null }, { team: null }, { team: null }];
  assignMissingTeams(ps);
  assert.deepEqual(ps.map((p) => p.team), ['A', 'B', 'A', 'B']);
  assert.equal(timeoutRoundWinner([{ team: 'A', alive: true, hp: 10 }, { team: 'B', alive: true, hp: 90 }]), 'B');
  assert.equal(timeoutRoundWinner([{ team: 'A', alive: true, hp: 50 }, { team: 'A', alive: true, hp: 5 }, { team: 'B', alive: true, hp: 100 }]), 'A');
  assert.equal(timeoutRoundWinner([{ team: 'A', alive: true, hp: 50 }, { team: 'B', alive: true, hp: 50 }]), null);
});

test('teamMode: los puestos de salida no se pisan y miran al otro bando', () => {
  const slots = teamSpawnSlots({ x: 0, z: 0 }, { x: 0, z: 50 }, 8);
  assert.equal(slots.length, 8);
  for (let i = 0; i < slots.length; i++) {
    assert.ok(Math.abs(slots[i].yaw) < 1e-9, 'mira hacia +z');
    for (let j = i + 1; j < slots.length; j++) {
      assert.ok(Math.hypot(slots[i].x - slots[j].x, slots[i].z - slots[j].z) > 2, 'puestos separados');
    }
  }
});

test('teamMode: la validación de mensajes descarta bandos y opciones inválidos', () => {
  assert.equal(sanitizers[C2S.SET_TEAM]({ team: 'C' }), null);
  assert.deepEqual(sanitizers[C2S.SET_TEAM]({ team: null }), { team: null });
  assert.equal(sanitizers[C2S.START_GAME]({ teams: true }).teams, true);
  const cfg = sanitizers[C2S.SET_TEAM_CONFIG]({ config: { roundsToWin: 5, weapons: 'hack', planeDrop: false } }).config;
  assert.equal(cfg.roundsToWin, 5);
  assert.equal(cfg.weapons, DEFAULT_TEAM_CONFIG.weapons);
  assert.equal(cfg.planeDrop, false);
  assert.deepEqual(sanitizers[C2S.TEAM_REVIVE]({ targetId: 'x', active: 1 }), { targetId: 'x', active: false });
});

test('teamMode: sin avión la ronda empieza en tierra, en bandos y sin bots si no se piden', () => {
  const { io, room, a, b } = teamRoom({ weapons: 'shotgun', startHp: 150 });
  assert.equal(room.phase, 'playing');
  assert.equal(room.plane, null);
  assert.equal(room.players.size, 2);
  assert.equal(a.team, 'A');
  assert.equal(b.team, 'B');
  for (const p of [a, b]) {
    assert.equal(p.state, 'ground');
    assert.equal(p.hp, 150);
    assert.equal(p.maxHp, 150);
    assert.equal(p.equipped, 'shotgun');
    assert.ok(p.weapons.shotgun.unlocked);
  }
  // Con «solo esta arma» no hay armas en el suelo
  for (const item of room.loot.values()) assert.ok(!['pistol', 'rifle', 'sniper', 'throwable', 'melee'].includes(item.type));
  const started = io.events.find((e) => e.name === 'game_started');
  assert.equal(started.data.plane, null);
  assert.equal(started.data.teams.round, 1);
  assert.deepEqual(started.data.teams.score, { A: 0, B: 0 });
});

test('teamMode: por defecto la ronda empieza saltando del avión sobre la zona y todos llegan a tierra', () => {
  assert.equal(DEFAULT_TEAM_CONFIG.planeDrop, true);
  withFakeClock((advance) => {
    const { io, room, a, b } = teamRoom({ planeDrop: true, roundTimeSec: 120, preset: '2v2', fillBots: true });
    assert.ok(room.plane, 'hay avión');
    assert.equal(a.state, 'plane');
    assert.equal(b.state, 'plane');
    const started = io.events.find((e) => e.name === 'game_started');
    assert.ok(started.data.plane);
    // El avión pasa por encima del centro de la zona
    const { centerX, centerZ } = room.storm;
    const p = room.plane;
    const t = -((p.x - centerX) * p.vx + (p.z - centerZ) * p.vz) / (p.vx * p.vx + p.vz * p.vz);
    assert.ok(Math.hypot(p.x + p.vx * t - centerX, p.z + p.vz * t - centerZ) < 1);
    // El reloj de la ronda descuenta el vuelo y la caída
    assert.ok(room.teamMatch.roundEndsAt - Date.now() > 120_000);
    for (let i = 0; i < 20 * 45; i++) {
      advance(50);
      room.tick();
    }
    // Los humanos bajan con su propio cliente (aquí no hay): al acabar el vuelo ya no están en el avión.
    // Los bots saltan solos y aterrizan (y, si cayeron junto a uno, ya pueden ir en un vehículo).
    for (const q of [a, b]) assert.notEqual(q.state, 'plane', `${q.name} debió salir del avión`);
    const bots = Array.from(room.players.values()).filter((q) => q.isBot);
    assert.equal(bots.length, 2);
    for (const q of bots) assert.ok(['ground', 'vehicle', 'dead'].includes(q.state), `${q.name} debió aterrizar (${q.state})`);
    // Nadie muere por la caída (se abre el paracaídas)
    const falls = io.events.filter((e) => e.name === 'player_eliminated' && e.data.reason === 'fall');
    assert.equal(falls.length, 0, JSON.stringify(io.events.filter((e) => e.name === 'player_eliminated').map((e) => e.data)));
  });
});

test('teamMode: sin fuego aliado los compañeros no se hacen daño; con él, sí', () => {
  const { room, a } = teamRoom();
  room.addHumanPlayer(createFakeSocket('a2'), 'Amarillo2');
  const a2 = room.players.get('a2');
  // El que entra a mitad de partida espera a la siguiente ronda
  assert.equal(a2.spectating, true);
  Object.assign(a2, { team: 'A', alive: true, spectating: false, hp: 100 });
  room.damagePlayer(a2, 30, a, 'rifle');
  assert.equal(a2.hp, 100);

  const ff = teamRoom({ friendlyFire: true });
  ff.room.addHumanPlayer(createFakeSocket('a2'), 'Amarillo2');
  const mate = ff.room.players.get('a2');
  Object.assign(mate, { team: 'A', alive: true, spectating: false, hp: 100 });
  ff.room.damagePlayer(mate, 30, ff.a, 'rifle');
  assert.equal(mate.hp, 70);
});

test('teamMode: eliminar al otro bando gana la ronda y la partida al llegar a las rondas pedidas', () => {
  withFakeClock((advance) => {
    const { io, room, a, b } = teamRoom({ roundsToWin: 2 });
    room.damagePlayer(b, 999, a, 'rifle');
    let over = io.events.filter((e) => e.name === 'team_round_over');
    assert.equal(over.length, 1);
    assert.equal(over[0].data.winner, 'A');
    assert.deepEqual(over[0].data.score, { A: 1, B: 0 });
    assert.equal(a.kills, 1);
    // Entre rondas nadie recibe daño
    room.damagePlayer(a, 50, null, 'storm');
    assert.equal(a.hp, 100);

    // Tras la pausa empieza la ronda 2 con todos vivos
    for (let i = 0; i < 120; i++) {
      advance(50);
      room.tick();
    }
    assert.equal(room.teamMatch.round, 2);
    assert.ok(b.alive);
    room.damagePlayer(b, 999, a, 'rifle');
    over = io.events.filter((e) => e.name === 'team_round_over');
    assert.equal(over.length, 2);
    assert.equal(over[1].data.matchOver, true);
    for (let i = 0; i < 120 && room.phase === 'playing'; i++) {
      advance(50);
      room.tick();
    }
    assert.equal(room.phase, 'ended');
    const gameOver = io.events.find((e) => e.name === 'game_over');
    assert.equal(gameOver.data.teams.winner, 'A');
    assert.equal(gameOver.data.ranking.find((r) => r.id === 'a1').placement, 1);
    // De vuelta a la sala, nadie conserva bando de partida (Battle Royale vuelve a ser todos contra todos)
    room.resetToLobby(false);
    assert.equal(room.teamMatch, null);
    assert.equal(a.team, null);
  });
});

test('teamMode: se revive a un aliado manteniendo junto a su cuerpo', () => {
  withFakeClock((advance) => {
    const { io, room, a, b } = teamRoom({ reviveSec: 2, reviveHp: 40 });
    room.addHumanPlayer(createFakeSocket('a2'), 'Amarillo2');
    const a2 = room.players.get('a2');
    Object.assign(a2, { team: 'A', alive: true, spectating: false, hp: 100, x: a.x + 1, y: a.y, z: a.z, state: 'ground' });
    room.damagePlayer(a2, 999, b, 'rifle');
    assert.ok(a2.alive && a2.downed, 'queda abatido');
    assert.ok(a2.deathPos);
    assert.equal(room.teamMatch.roundState, 'fighting', 'su bando sigue en pie');

    // Lejos del cuerpo no se puede
    a.x = a2.deathPos.x + REVIVE_RANGE + 3;
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.equal(a.reviving, null);
    // Junto al cuerpo, y tras el tiempo pedido, vuelve
    a.x = a2.deathPos.x + 1;
    a.z = a2.deathPos.z;
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.ok(a.reviving);
    // Un rival no puede revivirlo
    room.handleTeamRevive('b1', { targetId: 'a2', active: true });
    assert.equal(b.reviving ?? null, null);
    for (let i = 0; i < 45; i++) {
      advance(50);
      room.tick();
    }
    assert.equal(a2.alive, true);
    assert.equal(a2.downed, false);
    assert.equal(a2.hp, 40);
    assert.ok(io.events.some((e) => e.name === 'team_revived' && e.data.playerId === 'a2'));
  });
});

test('teamMode: rellenar con bots completa los bandos y los bots no se atacan entre sí', () => {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer(createFakeSocket('h'), 'Humano');
  room.setTeamConfig({ preset: '2v2', fillBots: true, roundTimeSec: 60 });
  room.startGame({ teams: true });
  const all = Array.from(room.players.values());
  assert.equal(all.length, 4);
  assert.equal(all.filter((p) => p.team === 'A').length, 2);
  assert.equal(all.filter((p) => p.team === 'B').length, 2);
  withFakeClock((advance) => {
    for (let i = 0; i < 20 * 30 && room.phase === 'playing'; i++) {
      advance(50);
      room.tick();
      for (const p of room.players.values()) {
        assert.ok(p.hp >= 0 && p.hp <= p.maxHp, `hp fuera de rango: ${p.hp}`);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z));
      }
    }
  });
  const friendlyKills = io.events.filter((e) => e.name === 'player_eliminated' && e.data.teamKill);
  assert.equal(friendlyKills.length, 0);
});

test('teamMode: la zona se cierra por pasos hasta el radio final y 0 la deja fija', () => {
  const cfg = { stormDelaySec: 30, stormCloseSec: 120, stormFinalRadius: 8 };
  const zone = ZONE_SIZES.small;
  const phases = teamStormPhases(cfg, zone);
  assert.equal(phases.length, 3);
  assert.equal(phases[0].waitSec, 30, 'la primera espera es el retraso configurado');
  assert.equal(phases.at(-1).targetRadius, 8);
  for (let i = 1; i < phases.length; i++) assert.ok(phases[i].targetRadius < phases[i - 1].targetRadius);
  const closingTime = phases.reduce((n, ph, i) => n + ph.shrinkSec + (i ? ph.waitSec : 0), 0);
  assert.ok(Math.abs(closingTime - 120) < 1e-6, 'encoger + pausas = tiempo de cierre');
  assert.deepEqual(teamStormPhases({ ...cfg, stormCloseSec: 0 }, zone), [], 'sin cierre: zona fija');

  const storm = { state: STORM_STATE.WAITING, phaseIndex: 0, timer: phases[0].waitSec, radius: zone.radius, targetRadius: zone.radius, dps: 0 };
  for (let t = 0; t < 200; t += 0.5) advanceTeamStorm(storm, phases, 0.5, STORM_STATE);
  assert.equal(storm.state, STORM_STATE.CLOSED);
  assert.equal(storm.radius, 8);
  assert.ok(storm.dps > phases.at(-1).dps, 'cerrada, la tormenta pega más');
});

test('teamMode: soltar el arma la deja en el suelo con su munición y un aliado la recoge', () => {
  const { io, room, a, b } = teamRoom();
  a.weapons.pistol.unlocked = true;
  a.weapons.pistol.mag = 5;
  a.equipped = 'pistol';
  const reserveBefore = b.reserveAmmo;
  const item = room.handleDropWeapon('a1');
  assert.ok(item, 'se creó el botín');
  assert.equal(item.type, 'pistol');
  assert.equal(item.mag, 5);
  assert.equal(a.weapons.pistol.unlocked, false);
  assert.equal(a.equipped, 'fists');
  assert.ok(room.loot.has(item.id));
  assert.ok(io.events.some((e) => e.name === 'loot_spawned' && e.data.items[0].id === item.id));
  assert.equal(room.handleDropWeapon('a1'), null, 'con el machete no se suelta nada');

  room.applyLootToPlayer(b, item);
  assert.equal(b.weapons.pistol.unlocked, true);
  assert.equal(b.weapons.pistol.mag, 5, 'trae la munición que tenía, sin regalo');
  assert.equal(b.reserveAmmo, reserveBefore);
  assert.ok(!room.loot.has(item.id));
});

test('teamMode: los vehículos se reponen en cada ronda (y nadie sigue sentado)', () => {
  withFakeClock((advance) => {
    const { room, a, b } = teamRoom({ roundsToWin: 3 });
    const hum = [...room.vehicles.values()].find((v) => v.type === 'hummer');
    const moto = [...room.vehicles.values()].find((v) => v.type === 'moto');
    const motoSpawn = { x: moto.x, z: moto.z };
    room.damageVehicle(hum, 99999, null, 'explosive');
    assert.ok(hum.destroyedAt > 0);
    moto.x += 30;
    moto.occupants[0] = a.id;
    a.state = PLAYER_STATE.VEHICLE;
    a.vehicleId = moto.id;
    a.seat = 0;
    room.damagePlayer(b, 999, a, 'rifle');
    for (let i = 0; i < 120 && room.teamMatch.round < 2; i++) {
      advance(50);
      room.tick();
    }
    assert.equal(room.teamMatch.round, 2);
    assert.equal(room.vehicles.size, VEHICLE_SPAWNS.length);
    for (const v of room.vehicles.values()) {
      assert.equal(v.destroyedAt, 0, `${v.id} entero`);
      assert.ok(v.occupants.every((o) => o === null), `${v.id} vacío`);
    }
    const moto2 = [...room.vehicles.values()].find((v) => v.type === 'moto');
    assert.ok(Math.hypot(moto2.x - motoSpawn.x, moto2.z - motoSpawn.z) < 1, 'la moto vuelve a su punto');
    assert.notEqual(a.state, PLAYER_STATE.VEHICLE);
    assert.equal(a.vehicleId, null);
  });
});

test('teamMode: «Mapa completo» usa todo el valle con las bases en lados opuestos', () => {
  assert.equal(sanitizeTeamConfig({ zone: 'full' }).zone, 'full');
  const { room } = teamRoom({ zone: 'full', stormCloseSec: 0 });
  const { A, B } = room.teamMatch.bases;
  assert.ok(Math.hypot(A.x - B.x, A.z - B.z) > 250, 'bases bien separadas');
  for (const b of [A, B]) assert.ok(Math.abs(b.x) < 300 && Math.abs(b.z) < 300, 'bases dentro del mapa');
  assert.equal(room.storm.radius, ZONE_SIZES.full.radius);
});

test('teamMode: el inicio de ronda manda el mismo estado del mundo que una partida normal (con el daño de casas y puentes)', () => {
  const { io } = teamRoom();
  const started = io.events.filter((e) => e.name === 'game_started').at(-1)?.data;
  assert.ok(started, 'se emitió game_started');
  for (const key of ['loot', 'doors', 'brokenWindows', 'houseDamage', 'bridgeDamage', 'wildlife']) {
    assert.ok(Array.isArray(started[key]), `game_started.${key}`);
  }
});

test('teamMode: volver a la sala es abandonar (no se le revive ni vuelve en la ronda siguiente)', () => {
  withFakeClock((advance) => {
    const { io, room, a, b } = teamRoom({ roundsToWin: 3 });
    room.addHumanPlayer(createFakeSocket('a2'), 'Amarillo2');
    const a2 = room.players.get('a2');
    Object.assign(a2, { team: 'A', alive: true, spectating: false, hp: 100, x: a.x + 1, y: a.y, z: a.z, state: 'ground' });
    room.handleForfeit('a2');
    assert.equal(a2.alive, false);
    assert.equal(room.phase, 'playing', 'quedan humanos en la partida');
    // Junto a su cuerpo no se le puede revivir: se fue
    a.x = a2.deathPos.x + 1;
    a.z = a2.deathPos.z;
    room.handleTeamRevive('a1', { targetId: 'a2', active: true });
    assert.equal(a.reviving ?? null, null);
    // Ronda siguiente: los demás vuelven, él no
    room.damagePlayer(b, 999, a, 'rifle');
    for (let i = 0; i < 120; i++) {
      advance(50);
      room.tick();
    }
    assert.equal(room.teamMatch.round, 2);
    assert.ok(a.alive && b.alive);
    assert.equal(a2.alive, false);
    assert.ok(io.events.some((e) => e.name === 'player_eliminated' && e.data.victimId === 'a2' && e.data.reason === 'quit'));
  });
});

test('teamMode: si todos los humanos salen a la sala, la partida termina aunque queden bots', () => {
  const io = createFakeIo();
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer(createFakeSocket('h'), 'Humano');
  room.setTeamConfig({ preset: '2v2', fillBots: true, planeDrop: false, roundTimeSec: 60 });
  room.startGame({ teams: true });
  assert.equal(room.phase, 'playing');
  room.handleForfeit('h');
  assert.equal(room.phase, 'lobby', 'los bots no siguen jugando solos');
  assert.ok(io.events.some((e) => e.name === 'game_over'));
  assert.equal(room.teamMatch, null);
});
