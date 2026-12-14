// test/heavyArming.test.js
// Espoleta con seguro de las armas pesadas (tarea 18, ronda 2): como las de verdad, la granada de mortero, la pipeta del
// tatuco, el cohete del RPG-7 y el misil del Javelin no se arman hasta haber recorrido unos metros. Si chocan antes
// (un techo, una palma o un muñeco justo en la boca) es una granada fallida: se quita sin estallar y sin daño.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { S2C } from '../shared/protocol.js';
import { ARMING_CONFIG, WEAPONS, MOVE_MODE, DEPLOY_CONFIG, PLAYER_STATE } from '../shared/config.js';
import { lobArmClear } from '../shared/heavyFlight.js';
import { solveLobVelocity } from '../shared/ballistics.js';

/** Sala con un jugador en el suelo y, si se da `roofY`, un techo plano a esa altura sobre él (rayos del mundo). */
function room(roofY = null) {
  const events = [];
  const io = { emit(ev, d) { events.push([ev, d]); }, to() { return io; } };
  const r = new GameRoom(io);
  clearInterval(r.tickInterval);
  r.addHumanPlayer({ id: 'a', emit() {} }, 'Ana');
  r.startGame({});
  const a = r.players.get('a');
  // Mundo de prueba: suelo plano en y = 0 y, si hay, un techo infinito en roofY (sin el relieve del mapa)
  const base = r.map;
  r.map = Object.create(base);
  r.map.getFloorBelowY = () => 0;
  r.map.doors = [];
  r.map.windows = [];
  r.map.physics = {
    world: {},
    raycast(ox, oy, oz, dx, dy, dz, maxDist) {
      if (roofY === null || dy <= 0 || oy >= roofY) return null;
      const t = (roofY - oy) / dy;
      return t <= maxDist ? { t, collider: null } : null;
    }
  };
  r.damageHousesByBlast = () => {};
  Object.assign(a, { state: PLAYER_STATE.GROUND, x: 0, y: 0, z: 0, yaw: 0, hp: 100, alive: true, moveMode: MOVE_MODE.DEPLOYED, deployTimer: DEPLOY_CONFIG.setupSec });
  for (const w of ['mortar_60mm', 'tatuco', 'rocket_launcher', 'javelin']) {
    a.weapons[w].unlocked = true;
    a.weapons[w].mag = 1;
  }
  return { r, a, events };
}

function fly(r, seconds = 8) {
  let now = Date.now();
  for (let t = 0; t < seconds && r.projectiles.size; t += 0.05) {
    now += 50;
    r.updateExplosives(0.05, now);
  }
}

const blasts = (events) => events.filter(([ev, d]) => ev === S2C.EXPLOSION && d.kind !== 'dud');
const duds = (events) => events.filter(([ev, d]) => ev === S2C.EXPLOSION && d.kind === 'dud');

test('config: distancias de armado de la espoleta (m) para mortero, tatuco, RPG-7 y Javelin', () => {
  for (const type of ['mortar', 'tatuco', 'rocket', 'javelin']) {
    const c = ARMING_CONFIG[type];
    assert.ok(c && c.armM >= 2.5 && c.armM <= 10, type);
  }
});

test('mortero bajo un techo: la granada choca sin armar y es fallida (sin estallido ni daño al artillero)', () => {
  for (const [w, type] of [['mortar_60mm', 'mortar'], ['tatuco', 'tatuco']]) {
    const { r, a, events } = room(2.2);
    a.equipped = w;
    a.lastShotAt = 0;
    const origin = { x: 0.3, y: 0.75, z: 0.3 };
    r.handleShoot('a', { origin, dir: { x: 0, y: 0.3, z: 1 }, target: { x: 0, y: 0, z: 40 } });
    assert.equal(r.projectiles.size, 1, `${w}: sale`);
    fly(r);
    assert.equal(r.projectiles.size, 0, `${w}: se quita`);
    assert.equal(blasts(events).length, 0, `${w}: sin estallido`);
    assert.equal(duds(events).length, 1, `${w}: fallida (los clientes hacen un golpe seco)`);
    assert.equal(duds(events)[0][1].type, type);
    assert.equal(a.hp, 100, `${w}: el artillero ileso`);
  }
});

test('mortero a cielo abierto: estalla en el punto pedido como siempre', () => {
  const { r, a, events } = room(null);
  a.equipped = 'mortar_60mm';
  a.lastShotAt = 0;
  r.handleShoot('a', { origin: { x: 0.3, y: 0.75, z: 0.3 }, dir: { x: 0, y: 0.3, z: 1 }, target: { x: 0, y: 0, z: 40 } });
  fly(r);
  const b = blasts(events);
  assert.equal(b.length, 1);
  assert.ok(Math.hypot(b[0][1].x - 0, b[0][1].z - 40) < 1, `cae en el punto (${b[0][1].x}, ${b[0][1].z})`);
  assert.equal(duds(events).length, 0);
});

test('RPG-7: contra una pared a 2 m no se arma (fallido); a 12 m estalla', () => {
  for (const [wallZ, armed] of [[2, false], [12, true]]) {
    const { r, a, events } = room(null);
    // Pared vertical en z = wallZ
    r.map.physics.raycast = (ox, oy, oz, dx, dy, dz, maxDist) => {
      if (dz <= 0 || oz >= wallZ) return null;
      const t = (wallZ - oz) / dz;
      return t <= maxDist ? { t, collider: null } : null;
    };
    a.moveMode = MOVE_MODE.IDLE;
    a.equipped = 'rocket_launcher';
    a.lastShotAt = 0;
    r.handleShoot('a', { origin: { x: 0, y: 1.6, z: 0 }, dir: { x: 0, y: 0, z: 1 } });
    fly(r, 3);
    assert.equal(r.projectiles.size, 0);
    assert.equal(blasts(events).length, armed ? 1 : 0, `pared a ${wallZ} m`);
    assert.equal(duds(events).length, armed ? 0 : 1, `pared a ${wallZ} m`);
    assert.equal(a.hp, 100);
  }
});

test('un muñeco pegado a la boca no hace estallar la granada encima del artillero', () => {
  const { r, a, events } = room(null);
  r.addHumanPlayer({ id: 'd', emit() {} }, 'Muñeco');
  const d = r.players.get('d');
  // Justo delante y encima de la boca: el primer tramo del vuelo lo atraviesa
  Object.assign(d, { state: PLAYER_STATE.GROUND, x: 0.3, y: 0.2, z: 0.6, hp: 100, alive: true, spectating: false, isDummy: true, maxHp: 100 });
  a.equipped = 'mortar_60mm';
  a.lastShotAt = 0;
  r.handleShoot('a', { origin: { x: 0.3, y: 0.75, z: 0.3 }, dir: { x: 0, y: 0.3, z: 1 }, target: { x: 0.3, y: 0, z: 1.2 + 20 } });
  // Unos pasos: aún sin armar, cruza al muñeco
  let now = Date.now();
  for (let i = 0; i < 4; i++) {
    now += 50;
    r.updateExplosives(0.05, now);
  }
  assert.equal(duds(events).length, 1, 'chocó con el muñeco sin armar: fallida');
  assert.equal(a.hp, 100);
  assert.equal(d.hp, 100);
  assert.equal(blasts(events).filter(([, e]) => Math.hypot(e.x - 0.3, e.z - 0.3) < 3).length, 0, 'nada estalla junto al artillero');
});

test('el Javelin sigue siendo coherente: se arma después del lanzamiento suave', () => {
  assert.ok(ARMING_CONFIG.javelin.armM > 13 * 0.32 * 0.9, 'no se arma antes de encender el motor');
  assert.ok(WEAPONS.javelin.minRange > ARMING_CONFIG.javelin.armM, 'el alcance mínimo de fijado deja que se arme');
});

test('parábola del artillero: los primeros metros (hasta armarse) despejados, o "sin espacio"', () => {
  const from = { x: 0.3, y: 0.75, z: 0.3 };
  const v = solveLobVelocity(from, { x: 0, y: 0, z: 40 }, 70);
  const map = (roofY) => ({ physics: { world: {}, raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    if (roofY === null || dy <= 0 || oy >= roofY) return null;
    const t = (roofY - oy) / dy;
    return t <= maxDist ? { t, collider: null } : null;
  } } });
  assert.equal(lobArmClear(map(null), from, v, ARMING_CONFIG.mortar.armM), true, 'a cielo abierto');
  assert.equal(lobArmClear(map(2.2), from, v, ARMING_CONFIG.mortar.armM), false, 'techo a 1,5 m de la boca');
  assert.equal(lobArmClear(map(from.y + 0.0005), from, v, ARMING_CONFIG.mortar.armM), false, 'boca metida en algo');
  assert.equal(lobArmClear(map(30), from, v, ARMING_CONFIG.mortar.armM), true, 'una copa alta, más allá del armado: no cuenta');
});
