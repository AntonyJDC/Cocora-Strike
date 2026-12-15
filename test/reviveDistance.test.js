// Reanimar a distancia: los bots se acercan hasta ~0.9 m del cuerpo antes de empezar; quien reanima desde más lejos
// acerca solo a la vista su cuerpo de rodillas (como mucho REVIVE_SHIFT_MAX) para que la mano llegue al pecho, y el
// cliente ofrece reanimar desde una distancia a la que eso basta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_TEAM_CONFIG } from '../shared/teamMode.js';
import { GameRoom } from '../server/gameRoom.js';
import { BOT_REVIVE_START_M, REVIVE_RANGE } from '../server/room/teams.js';
import { WATER_LEVEL } from '../shared/config.js';
import { isSwimmingAt } from '../shared/mapData.js';

const read = (rel) => fs.readFileSync(new URL(`../client/js/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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

/** Sala de Equipos 2v2 con un humano: el humano cae y queda su bot aliado. */
function roomWithDownedAlly() {
  const io = { emit() {}, to() { return io; } };
  const room = new GameRoom(io);
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h', emit() {} }, 'Humano');
  room.setPlayerTeam('h', 'A');
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, preset: '2v2', fillBots: true, planeDrop: false, revive: true });
  room.startGame({ teams: true });
  const h = room.players.get('h');
  const ally = [...room.players.values()].find((p) => p.isBot && p.team === h.team);
  const enemy = [...room.players.values()].find((p) => p.isBot && p.team !== h.team);
  room.damagePlayer(h, 999, enemy, 'rifle');
  assert.ok(h.alive && h.downed, 'abatido');
  assert.ok(h.deathPos);
  Object.assign(ally, { x: h.deathPos.x, y: h.deathPos.y, z: h.deathPos.z, state: 'ground', alive: true });
  return { room, h, ally };
}

test('bots: van hasta BOT_REVIVE_START_M del cuerpo (frenando al llegar) y solo entonces empiezan a revivir', () => {
  withFakeClock(() => {
    const { room, h, ally } = roomWithDownedAlly();
    assert.ok(BOT_REVIVE_START_M <= 0.95 && BOT_REVIVE_START_M >= 0.7);
    // A 1.95 m (donde antes empezaba) sigue acercándose, despacio
    ally.x = h.deathPos.x + 1.95;
    let g = room.botTeamGoal(ally);
    assert.equal(g.kind, 'revive');
    // (frena en el último tramo de su ruta: bots.js con arrive)
    assert.ok(g.speed > 7 && g.arrive && g.arrive.speed < 3 && g.arrive.within >= 2 && Math.abs(g.arrive.dist - 1.95) < 0.01, JSON.stringify(g));
    assert.equal(ally.reviving ?? null, null);
    // Lejos, a la carrera
    ally.x = h.deathPos.x + 8;
    g = room.botTeamGoal(ally);
    assert.ok(g.speed > 7);
    // A 0.85 m empieza
    ally.x = h.deathPos.x + 0.85;
    g = room.botTeamGoal(ally);
    assert.equal(g.speed, 0);
    assert.equal(ally.reviving?.targetId, 'h');
  });
});

test('bots: si algo no les deja acercarse, empiezan igual tras un momento cerca (sin pasar de REVIVE_RANGE)', () => {
  withFakeClock((advance) => {
    const { room, h, ally } = roomWithDownedAlly();
    ally.x = h.deathPos.x + 1.6;
    room.botTeamGoal(ally);
    advance(800);
    room.botTeamGoal(ally);
    assert.equal(ally.reviving ?? null, null, 'aún esperando a acercarse');
    advance(800);
    room.botTeamGoal(ally);
    assert.equal(ally.reviving?.targetId, 'h', 'atascado: empieza');
    assert.ok(1.6 <= REVIVE_RANGE * 0.75);
  });
});

test('reviveShiftFor: nada cerca, lo que falte después y como mucho REVIVE_SHIFT_MAX', async () => {
  // (el cliente la reexporta de shared/revive.js: la misma regla con la que el servidor mueve la caja de impacto)
  const mod = await import('../client/js/player/reviveTarget.js');
  const { reviveShiftFor, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX } = mod;
  assert.ok(REVIVE_SHIFT_MAX <= 0.9, 'tope pequeño');
  assert.equal(reviveShiftFor(0.5, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX), 0);
  assert.equal(reviveShiftFor(REVIVE_SHIFT_FROM, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX), 0);
  assert.ok(Math.abs(reviveShiftFor(REVIVE_SHIFT_FROM + 0.3, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX) - 0.3) < 1e-9);
  assert.equal(reviveShiftFor(5, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX), REVIVE_SHIFT_MAX);
  assert.equal(reviveShiftFor(NaN, REVIVE_SHIFT_FROM, REVIVE_SHIFT_MAX), 0);
  // El cliente ofrece reanimar desde donde, con el tope, la mano llega: pecho a ~0.25 m de la raíz del caído y alcance
  // medido en el arnés de ~1.87 m de la raíz al pecho con el cuerpo acercado REVIVE_SHIFT_MAX (sin acercar, ~1.0 m)
  const range = Number(/export const CLIENT_REVIVE_RANGE = ([\d.]+);/.exec(read('ui/teamHud.js'))[1]);
  assert.ok(range + 0.25 - REVIVE_SHIFT_MAX <= 1.0, `rango ${range}`);
  assert.ok(range < REVIVE_RANGE, 'margen para la latencia con el servidor');
  // Los bots, sin apenas acercar el cuerpo
  assert.ok(BOT_REVIVE_START_M + 0.25 - REVIVE_SHIFT_FROM <= 0.4);
});

test('soldierAvatar: solo se acerca el cuerpo de rodillas (la raíz no se mueve), suave, y el giro sale desde ahí', () => {
  const src = read('player/soldierAvatar.js');
  assert.match(src, /stepReviveShift\(dt\);\n\s*body\.position\.x = st\.reviveShiftX( \+ _gunnerShift\.x)?;\n\s*body\.position\.z = st\.reviveShiftZ( \+ _gunnerShift\.z)?;/);
  // (la regla y el fundido, los de shared/revive.js: los mismos que mueven la caja de impacto en el servidor)
  assert.match(src, /function stepReviveShift\(dt\) \{[\s\S]*?reviveShiftGoal\(0, 0, _reviveGoal\.x, _reviveGoal\.z, _shiftGoal\)[\s\S]*?stepReviveShiftToward\(_shiftCur, _shiftGoal, dt, grounded\)/);
  assert.match(src, /reviveYawFor\(_reviveGoal\.x - st\.reviveShiftX, _reviveGoal\.z - st\.reviveShiftZ, REVIVE_HIP_SIDE\)/);
  const fn = /function stepReviveShift\(dt\) \{[\s\S]*?\n {2}\}\n/.exec(src)[0];
  assert.doesNotMatch(fn, /root\.position/);
});

/** Orilla de agua de nadar: un punto en tierra (sin nadar) y otro en el agua a `gap` m hacia el agua. */
function bankOf(map, gap) {
  for (let z = -300; z <= 300; z += 7) {
    for (let x = -400; x <= 400; x += 0.5) {
      const y = map.getGroundHeightAt(x, z, 60);
      if (!Number.isFinite(y) || isSwimmingAt(map, x, y, z)) continue;
      for (const dir of [1, -1]) {
        const wx = x + dir * gap;
        const wy = Math.min(map.getGroundHeightAt(wx, z, 60), WATER_LEVEL - 1);
        // El agua empieza ya en el paso siguiente (a menos de medio metro)
        const sx = x + dir * 0.3;
        if (isSwimmingAt(map, wx, wy, z) && isSwimmingAt(map, sx, Math.min(map.getGroundHeightAt(sx, z, 60), WATER_LEVEL - 1), z)) {
          return { land: { x, y, z }, water: { x: wx, y: wy, z } };
        }
      }
    }
  }
  return null;
}

test('bots: cuerpo en agua de nadar a ~1 m de la orilla, van al punto de la orilla más cercano y lo reviven desde ahí', () => {
  withFakeClock(() => {
    const { room, h, ally } = roomWithDownedAlly();
    const bank = bankOf(room.map, 1.0);
    assert.ok(bank, 'hay una orilla en el mapa');
    h.deathPos = { ...bank.water };
    const spot = room.reviveSpotFor(h);
    assert.ok(spot?.wet, 'punto seco junto al cuerpo en el agua');
    assert.ok(!isSwimmingAt(room.map, spot.x, spot.y, spot.z));
    assert.ok(Math.hypot(spot.x - bank.water.x, spot.z - bank.water.z) <= 1.0 + 1e-6, 'el más cercano al cuerpo');
    // Tierra adentro (6 m), en dirección contraria al agua
    const dir = Math.sign(bank.water.x - bank.land.x);
    const ix = bank.land.x - dir * 6;
    const iy = room.map.getGroundHeightAt(ix, bank.land.z, 60);
    assert.ok(!isSwimmingAt(room.map, ix, iy, bank.land.z));
    Object.assign(ally, { x: ix, y: iy, z: bank.land.z, isSwimming: false, onGround: true });
    const g = room.botTeamGoal(ally);
    assert.equal(g.kind, 'revive', 'no se descarta el cuerpo');
    assert.ok(g.speed > 0);
    assert.ok(Math.hypot(g.goal.x - spot.x, g.goal.z - spot.z) < 1e-6, 'va al punto de la orilla, no al cuerpo');
    // En el punto: revive desde ahí
    Object.assign(ally, { x: spot.x, y: spot.y, z: spot.z });
    const g2 = room.botTeamGoal(ally);
    assert.equal(g2.speed, 0);
    assert.equal(ally.reviving?.targetId, 'h');
  });
});

test('bots: quietos sin poder revivir (p. ej. nadando) dejan ese cuerpo tras ~1 s y no se quedan parados para siempre', () => {
  withFakeClock((advance) => {
    const { room, h, ally } = roomWithDownedAlly();
    const bank = bankOf(room.map, 1.0);
    h.deathPos = { ...bank.water };
    const spot = room.reviveSpotFor(h);
    Object.assign(ally, { x: spot.x, y: spot.y, z: spot.z, isSwimming: true });
    let g = room.botTeamGoal(ally);
    assert.equal(g.kind, 'revive');
    assert.equal(g.speed, 0, 'quieto un momento');
    assert.equal(ally.reviving ?? null, null, 'nadando no revive');
    advance(600);
    assert.equal(room.botTeamGoal(ally).speed, 0);
    advance(600);
    g = room.botTeamGoal(ally);
    assert.notEqual(g?.kind, 'revive', 'lo deja');
    advance(3000);
    ally.isSwimming = false;
    assert.notEqual(room.botTeamGoal(ally)?.kind, 'revive', 'un rato');
    advance(6000);
    assert.equal(room.botTeamGoal(ally)?.kind, 'revive', 'después vuelve a por él');
  });
});

test('bots: la decisión de ir a por un cuerpo junto al agua no cambia mientras caminan por la orilla', () => {
  withFakeClock(() => {
    const { room, h, ally } = roomWithDownedAlly();
    const bank = bankOf(room.map, 1.0);
    h.deathPos = { ...bank.water };
    const dir = Math.sign(bank.water.x - bank.land.x);
    const kinds = new Set();
    // A lo largo de la orilla, a 4-6 m del cuerpo, con el agua delante
    for (let dz = -4; dz <= 4; dz += 0.5) {
      const z = bank.land.z + dz;
      const x = bank.land.x - dir * 3;
      const y = room.map.getGroundHeightAt(x, z, 60);
      if (isSwimmingAt(room.map, x, y, z)) continue;
      Object.assign(ally, { x, y, z, isSwimming: false });
      kinds.add(room.botTeamGoal(ally)?.kind ?? null);
    }
    assert.deepEqual([...kinds], ['revive'], 'siempre a por él');
  });
});

test('bots: un cuerpo en agua de nadar sin orilla al alcance no se busca (a nado no se revive)', () => {
  withFakeClock(() => {
    const { room, h, ally } = roomWithDownedAlly();
    // Lejos de la orilla: el primer punto de agua (a 3-8 m de tierra) sin tierra seca a 0.75·REVIVE_RANGE
    let bank = null;
    for (const gap of [3, 4, 5, 6, 8]) {
      const b = bankOf(room.map, gap);
      h.deathPos = b ? { ...b.water } : h.deathPos;
      if (b && room.reviveSpotFor(h) === null) {
        bank = b;
        break;
      }
    }
    assert.ok(bank, 'hay agua ancha sin orilla al alcance');
    Object.assign(ally, { x: bank.land.x, y: bank.land.y, z: bank.land.z, isSwimming: false });
    assert.notEqual(room.botTeamGoal(ally)?.kind, 'revive');
  });
});

test('bots.js: frena solo en el último tramo de la ruta; un enemigo o una ronda nueva reinician la espera junto al cuerpo', () => {
  const bots = fs.readFileSync(new URL('../server/room/bots.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // Sin la multitud de Detour: solo en el último tramo de la ruta a esquinas
  assert.match(bots, /if \(!crowdSteer && reviveArrive && isFinalNavLeg\(ai, waypoint, desiredGoal\) && reviveArrive\.dist <= reviveArrive\.within\) \{\n\s*moveSpeed = Math\.min\(moveSpeed, reviveArrive\.speed\);/);
  // Con la multitud (server/nav/botCrowd.js) la ruta rodea las paredes: frena por cercanía antes de pedir la dirección
  assert.match(bots, /if \(crowd && reviveArrive && reviveArrive\.dist <= reviveArrive\.within\) moveSpeed = Math\.min\(moveSpeed, reviveArrive\.speed\);/);
  assert.match(bots, /\} else if \(nearestEnemy\) \{\n\s*if \(bot\.reviving\) this\.cancelRevive\(bot\);[\s\S]*?ai\.reviveNearId = null;\n\s*ai\.reviveNearSince = 0;/);
  const teams = fs.readFileSync(new URL('../server/room/teams.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(teams, /p\.ai\.nextDecisionAt = 0;\n\s*p\.ai\.reviveNearId = null;\n\s*p\.ai\.reviveNearSince = 0;/);
});


test('isFinalNavLeg: sin malla o con el objetivo, sí; con la malla, en el último punto de la ruta (antes nunca)', async () => {
  const { isFinalNavLeg } = await import('../server/room/botNav.js');
  const goal = { x: 5, z: 5 };
  assert.equal(isFinalNavLeg({}, null, goal), true, 'sin malla');
  assert.equal(isFinalNavLeg({}, goal, goal), true);
  const path = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 5, z: 4.9 }];
  assert.equal(isFinalNavLeg({ navPath: path, navIdx: 1 }, path[1], goal), false, 'aún hay una esquina');
  assert.equal(isFinalNavLeg({ navPath: path, navIdx: 2 }, path[2], goal), true, 'último punto de la ruta');
  assert.equal(isFinalNavLeg({ navPath: [], navIdx: 0 }, { x: 1, z: 1 }, goal), false);
});
