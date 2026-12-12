// test/rockCollision.test.js
// Las rocas se dibujan inclinadas y con escala distinta en cada eje: su colisión debe seguir esa forma, o se
// atraviesan por el lado hacia el que se inclinan. Aquí se camina contra ellas desde 8 direcciones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAP_SEED,
  SIM_DT,
  PLAYER_RADIUS,
  PLAYER_STATE,
  PLAYER_INPUT_BUTTONS,
  generateCocoraMap,
  createPlayerKinematicState,
  stepPlayer
} from '../shared/mapData.js';
import { fitRockCollider, rockHullWorld, BOULDER_HULL, COBBLE_HULL } from '../shared/map/rockShape.js';

const map = generateCocoraMap(DEFAULT_MAP_SEED);
/** Contorno del modelo que dibuja cada roca: peñasco (boulder.glb) o canto rodado del cauce. */
const hullOf = (rock) => (map.props.boulders.includes(rock) ? BOULDER_HULL : COBBLE_HULL);
const colliderOf = (r) => fitRockCollider(r.x, r.y, r.z, r.sx, r.sy, r.sz, r.rotX, r.rotY, r.rotZ, undefined, hullOf(r));

/** Camina (o corre y salta a ~2 m) hacia el centro real de la roca desde 7 m en la dirección `ang`. */
function walkInto(rock, c, ang, jump = false) {
  const sx = c.x + Math.sin(ang) * 7;
  const sz = c.z + Math.cos(ang) * 7;
  const st = createPlayerKinematicState({ x: sx, y: map.getFloorBelowY(sx, rock.y + 4, sz), z: sz, onGround: true, state: PLAYER_STATE.GROUND });
  let closest = Infinity;
  let jumpedAt = -1;
  for (let i = 0; i < 220; i++) {
    // moveX / moveZ: dirección en el mundo
    const dx = c.x - st.x;
    const dz = c.z - st.z;
    const len = Math.hypot(dx, dz) || 1;
    let buttons = jump ? PLAYER_INPUT_BUTTONS.SPRINT : 0;
    if (jump && jumpedAt < 0 && len - c.r - PLAYER_RADIUS < 2.2) jumpedAt = i;
    if (jumpedAt >= 0 && i - jumpedAt < 3) buttons |= PLAYER_INPUT_BUTTONS.JUMP;
    stepPlayer(st, { moveX: dx / len, moveZ: dz / len, yaw: Math.atan2(dx, dz), pitch: 0, buttons }, SIM_DT, map);
    // Lo que cuenta es el cuerpo dentro de la roca (subirse y quedarse encima de una roca baja está bien)
    const onTop = st.onGround && st.y >= c.top - 0.15;
    if (!onTop && st.y < c.top - 0.3) closest = Math.min(closest, Math.hypot(st.x - c.x, st.z - c.z));
  }
  return closest;
}

test('rocas: no se atraviesan por ningún lado (también por el que se inclinan)', () => {
  const rocks = map.props.boulders.filter((b) => b.scale > 1.6 && map.getSlopeAt(b.x, b.z) < 0.35).slice(0, 25);
  assert.ok(rocks.length >= 10, 'hay rocas grandes para probar');
  const inside = [];
  for (const rock of rocks) {
    const c = colliderOf(rock);
    for (let k = 0; k < 8; k++) {
      const closest = walkInto(rock, c, (k / 8) * Math.PI * 2);
      // Cuerpo del jugador (centro + radio) dentro de la forma real de la roca: más de 10 cm = se mete
      if (closest - PLAYER_RADIUS - c.r < -0.1) inside.push(`(${rock.x.toFixed(1)}, ${rock.z.toFixed(1)}) dir ${k}`);
    }
  }
  assert.deepEqual(inside, [], `se mete en: ${inside.join(', ')}`);
});

test('rocas: saltar contra ellas no mete al jugador dentro', () => {
  const rocks = [...map.props.boulders, ...map.props.riverCobbles].filter((b) => b.scale > 1.2 && map.getSlopeAt(b.x, b.z) < 0.35).slice(0, 30);
  const inside = [];
  for (const rock of rocks) {
    const c = colliderOf(rock);
    for (let k = 0; k < 8; k++) {
      if (walkInto(rock, c, (k / 8) * Math.PI * 2, true) - PLAYER_RADIUS - c.r < -0.1) inside.push(`(${rock.x.toFixed(1)}, ${rock.z.toFixed(1)}) dir ${k}`);
    }
  }
  assert.deepEqual(inside, [], `al saltar se mete en: ${inside.join(', ')}`);
});

test('rocas: la colisión sigue el centro real de la roca inclinada', () => {
  // Una roca alta muy inclinada: el centro de lo que se ve a la altura del cuerpo se corre respecto de la base
  const c = fitRockCollider(0, 0, 0, 3, 4, 3, 0.31, 0, 0);
  assert.ok(Math.abs(c.z) > 0.2, `centro corrido ${c.z.toFixed(2)} m`);
  const flat = fitRockCollider(0, 0, 0, 3, 4, 3, 0, 0, 0);
  assert.ok(Math.abs(flat.x) < 0.1 && Math.abs(flat.z) < 0.1);
  assert.ok(flat.r > 1.6 && flat.r < 1.9, `radio ${flat.r.toFixed(2)}`);
});

test('rocas: la colisión envuelve también lo alto de las rocas inclinadas (al saltar)', () => {
  // Todos los puntos de cada roca, a cualquier altura, quedan a menos de 18 cm fuera del cilindro: menos que el
  // radio del cuerpo, así que ni la cabeza (al saltar o en pendiente) entra en la roca
  let worst = 0;
  for (const b of [...map.props.boulders, ...map.props.riverCobbles]) {
    const c = colliderOf(b);
    const w = rockHullWorld(b.x, b.y, b.z, b.sx, b.sy, b.sz, b.rotX, b.rotY, b.rotZ, undefined, hullOf(b));
    for (let i = 0; i < w.length; i += 3) {
      worst = Math.max(worst, Math.hypot(w[i] - c.x, w[i + 2] - c.z) - c.r);
      assert.ok(w[i + 1] <= c.top + 1e-6, 'la cima queda dentro');
    }
  }
  assert.ok(worst < PLAYER_RADIUS * 0.6, `sobresale ${worst.toFixed(2)} m`);
});

test('rocas: el contorno de cada modelo tiene su alto (peñasco 1.33 m, canto rodado 0.68 m con escala 1)', () => {
  // Los peñascos usaban el contorno del canto rodado (la mitad de alto): inclinados, lo de arriba se atravesaba
  const top = (h) => Math.max(...h.map((p) => p[1]));
  assert.ok(Math.abs(top(BOULDER_HULL) - 1.33) < 0.05, `peñasco ${top(BOULDER_HULL)}`);
  assert.ok(Math.abs(top(COBBLE_HULL) - 0.68) < 0.05, `canto ${top(COBBLE_HULL)}`);
  // El colisionador de cada peñasco del mapa es el de su contorno de peñasco
  for (const b of map.props.boulders.slice(0, 20)) {
    const c = colliderOf(b);
    const hit = map.colliders.querySegmentXZ(c.x - 0.1, c.z, c.x + 0.1, c.z).some((o) => o.tag === 'boulder' && Math.abs(o.r - c.r) < 1e-6 && Math.hypot(o.x - c.x, o.z - c.z) < 1e-6);
    assert.ok(hit, `peñasco en (${b.x.toFixed(1)}, ${b.z.toFixed(1)})`);
  }
});

test('rocas: también las pequeñas tienen colisión', () => {
  const small = map.props.boulders.filter((b) => b.scale < 1.1);
  assert.ok(small.length > 0);
  for (const rock of small.slice(0, 10)) {
    const c = colliderOf(rock);
    const near = map.colliders.querySegmentXZ(c.x - 0.1, c.z, c.x + 0.1, c.z);
    assert.ok(near.some((o) => o.tag === 'boulder' && Math.hypot(o.x - c.x, o.z - c.z) < 0.01), 'roca chica sin colisión');
  }
});
