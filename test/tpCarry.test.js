// Postura del arma en tercera persona (client/js/player/tpCarry.js): clase por arma, postura por estado, mezcla, peso,
// sacar el arma y balanceo del paso
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARRY_CLASS,
  CARRY_FIELDS,
  CARRY_POSES,
  CARRY_PROFILES,
  CARRY_BLEND_TAU,
  CARRY_DRAW_S,
  carryClassOf,
  carryPoseOf,
  selectCarryPose,
  createCarryState,
  blendCarry,
  carryBlendTau,
  carryWeight,
  carryAdsTime,
  carryLagTau,
  carrySwayScale,
  carryDrawLift,
  carrySway
} from '../client/js/player/tpCarry.js';
import { carryBesideShield } from '../client/js/player/tpCarry.js';
import { WEAPONS, MOVE_MODE, PLAYER_STATE } from '../shared/config.js';

const sel = (o) => selectCarryPose({ cls: 'rifle', state: PLAYER_STATE.GROUND, moveMode: MOVE_MODE.IDLE, speed: 0, ...o });

test('tpCarry: cada arma del juego tiene su clase de postura', () => {
  for (const id of Object.keys(WEAPONS)) assert.ok(CARRY_CLASS[id], `sin clase: ${id}`);
  assert.equal(carryClassOf('pistol'), 'handgun');
  assert.equal(carryClassOf('revolver'), 'handgun');
  assert.equal(carryClassOf('assault_rifle'), 'rifle');
  assert.equal(carryClassOf('rifle'), 'rifle');
  assert.equal(carryClassOf('lmg_m60'), 'lmg');
  assert.equal(carryClassOf('sniper'), 'sniper');
  assert.equal(carryClassOf('rocket_launcher'), 'launcher');
  assert.equal(carryClassOf('javelin'), 'launcher');
  assert.equal(carryClassOf('hmg_m2'), 'hmg');
  assert.equal(carryClassOf('fists'), 'melee');
  assert.equal(carryClassOf('throwable'), 'throwable');
  assert.equal(carryClassOf('desconocida'), 'rifle', 'respaldo: la de fusil');
});

test('tpCarry: postura según el estado (de pie, agachado, esprint, salto, cuerpo a tierra)', () => {
  assert.equal(sel({}), 'ready', 'quieto: guardia baja');
  assert.equal(sel({ moveMode: MOVE_MODE.WALK, speed: 5.5 }), 'ready', 'andando: guardia baja');
  assert.equal(sel({ moveMode: MOVE_MODE.CROUCH_WALK, speed: 3 }), 'crouch');
  assert.equal(sel({ moveMode: MOVE_MODE.CROUCH_IDLE }), 'crouch');
  assert.equal(sel({ crouching: true }), 'crouch', 'el nodo agachado del grafo también');
  assert.equal(sel({ moveMode: MOVE_MODE.SPRINT, speed: 8.2 }), 'sprint');
  assert.equal(sel({ moveMode: MOVE_MODE.SPRINT, speed: 1 }), 'ready', 'esprint sin velocidad (frenando): guardia');
  assert.equal(sel({ moveMode: MOVE_MODE.SPRINT, speed: 8, ads: true }), 'aim', 'apuntar corta el esprint');
  assert.equal(sel({ moveMode: MOVE_MODE.JUMP, speed: 5 }), 'jump');
  assert.equal(sel({ moveMode: MOVE_MODE.FALL }), 'jump');
  assert.equal(sel({ moveMode: MOVE_MODE.VAULT }), 'jump');
  assert.equal(sel({ moveMode: MOVE_MODE.SLIDE, sliding: true }), 'slide');
  assert.equal(sel({ moveMode: MOVE_MODE.PRONE_IDLE }), 'prone');
  assert.equal(sel({ moveMode: MOVE_MODE.PRONE_CRAWL, speed: 1.1 }), 'crawl');
  assert.equal(sel({ moveMode: MOVE_MODE.PRONE_CRAWL, speed: 0 }), 'prone', 'cuerpo a tierra sin avanzar');
  assert.equal(sel({ moveMode: MOVE_MODE.DIVE }), 'prone', 'la plancha cae ya con el arma al frente');
});

test('tpCarry: apuntar, disparar y recargar', () => {
  assert.equal(sel({ ads: true }), 'aim');
  assert.equal(sel({ firing: true }), 'aim', 'tras disparar el arma sube desde la guardia baja');
  assert.equal(sel({ moveMode: MOVE_MODE.WALK, speed: 3, firing: true }), 'aim');
  assert.equal(sel({ reloading: true }), 'reload');
  assert.equal(sel({ reloading: true, ads: true }), 'reload', 'recargando no se apunta');
  assert.equal(sel({ moveMode: MOVE_MODE.PRONE_IDLE, ads: true }), 'prone', 'tumbado, al hombro igual');
});

test('tpCarry: arma guardada o en manos del clip', () => {
  assert.equal(sel({ swimming: true }), 'stowed');
  assert.equal(sel({ airborne: true }), 'stowed', 'caída libre y paracaídas');
  assert.equal(sel({ driving: true }), 'stowed', 'conduciendo, manos en los mandos');
  assert.equal(sel({ seated: true }), 'ready', 'pasajero: con el arma en guardia');
  assert.equal(sel({ seated: true, firing: true }), 'aim');
  assert.equal(sel({ dead: true }), 'clip');
  assert.equal(sel({ deployed: true }), 'clip', 'mortero emplazado: lo hacen sus manos');
  assert.equal(sel({ busy: true }), 'clip', 'curándose, reanimando o con el dron');
  assert.equal(sel({ oneShot: true }), 'clip', 'golpe o lanzamiento en curso');
});

test('tpCarry: la M2 llevada va en brazos en todo el suelo (menos tumbado)', () => {
  for (const m of [MOVE_MODE.IDLE, MOVE_MODE.WALK, MOVE_MODE.SPRINT, MOVE_MODE.CROUCH_WALK, MOVE_MODE.JUMP]) {
    assert.equal(sel({ cls: 'hmg', moveMode: m, speed: 6 }), 'ready', m);
  }
  assert.equal(sel({ cls: 'hmg', moveMode: MOVE_MODE.PRONE_IDLE }), 'clip');
  assert.equal(sel({ cls: 'hmg', swimming: true }), 'stowed');
});

test('tpCarry: cada clase y postura da todos los campos numéricos', () => {
  for (const cls of Object.keys(CARRY_PROFILES)) {
    for (const key of CARRY_POSES) {
      const p = carryPoseOf(cls, key);
      for (const f of CARRY_FIELDS) assert.ok(Number.isFinite(p[f]), `${cls}.${key}.${f}`);
      assert.ok(p.arms >= 0 && p.arms <= 1 && p.left >= 0 && p.left <= 1 && p.sh >= 0 && p.sh <= 1, `${cls}.${key} pesos 0..1`);
    }
  }
  assert.equal(carryPoseOf('rifle', 'stowed').arms, 0);
  assert.equal(carryPoseOf('rifle', 'clip').arms, 0);
});

test('tpCarry: posturas por clase (al hombro, cruzada al esprintar, pistola a una mano, pesadas más bajas)', () => {
  for (const cls of ['rifle', 'smg', 'shotgun', 'sniper']) {
    assert.equal(carryPoseOf(cls, 'aim').sh, 1, `${cls}: culata al hombro al apuntar`);
    assert.equal(carryPoseOf(cls, 'aim').follow, 1, `${cls}: apunta donde mira`);
    assert.ok(carryPoseOf(cls, 'ready').down > 0.3, `${cls}: guardia baja`);
    const sp = carryPoseOf(cls, 'sprint');
    assert.ok(sp.yaw > 0.6 && sp.down < 0 && sp.left === 1, `${cls}: cruzada delante del pecho, boca arriba, dos manos`);
  }
  const hs = carryPoseOf('handgun', 'sprint');
  assert.ok(hs.down < -0.8 && hs.left === 0, 'pistola al esprintar: a una mano junto al pecho, boca arriba');
  assert.equal(carryPoseOf('handgun', 'ready').left, 1, 'pistola en guardia: a dos manos');
  assert.ok(carryPoseOf('sniper', 'ready').down > carryPoseOf('rifle', 'ready').down, 'el francotirador va más bajo');
  assert.ok(carryPoseOf('lmg', 'ready').sh < 0.5 && carryPoseOf('lmg', 'ready').gy < -0.35, 'la M249 a la cadera, baja');
  assert.ok(carryPoseOf('launcher', 'ready').gy > 0, 'lanzacohetes al hombro (a la altura del cuello)');
  assert.ok(carryPoseOf('rifle', 'crouch').down < carryPoseOf('rifle', 'ready').down, 'agachado, la boca más alta');
  // Machete y granadas: brazos del clip al esprintar y tumbado; la izquierda siempre libre
  for (const cls of ['melee', 'throwable']) {
    assert.equal(carryPoseOf(cls, 'sprint').arms, 0, `${cls} esprint`);
    assert.equal(carryPoseOf(cls, 'prone').arms, 0, `${cls} tumbado`);
    assert.equal(carryPoseOf(cls, 'ready').left, 0, `${cls} sin mano de apoyo`);
    assert.ok(carryPoseOf(cls, 'ready').arms > 0.5, `${cls} en guardia con la derecha`);
  }
  // Las demás caen en su postura de reposo
  assert.equal(carryPoseOf('hmg', 'jump'), carryPoseOf('hmg', 'ready'));
  assert.equal(carryPoseOf('throwable', 'reload'), carryPoseOf('throwable', 'ready'));
});

test('tpCarry: el peso sale del multiplicador de velocidad (más pesada: más lenta, más retraso, menos balanceo)', () => {
  const w = (id) => carryWeight(WEAPONS[id].moveSpeedMult);
  const order = ['smg', 'pistol', 'assault_rifle', 'sniper', 'lmg_m60', 'hmg_m2'];
  for (let i = 1; i < order.length; i++) assert.ok(w(order[i]) > w(order[i - 1]), `${order[i]} > ${order[i - 1]}`);
  assert.equal(carryWeight(undefined), carryWeight(1));
  assert.ok(w('hmg_m2') <= 1 && w('smg') >= 0);
  assert.ok(carryAdsTime(w('lmg_m60')) > carryAdsTime(w('smg')), 'sube a apuntar más despacio');
  assert.ok(carryAdsTime(w('smg')) >= 0.12 && carryAdsTime(w('hmg_m2')) <= 0.45);
  assert.ok(carryLagTau(w('sniper')) > carryLagTau(w('pistol')), 'más retraso');
  assert.ok(carrySwayScale(w('lmg_m60')) < carrySwayScale(w('smg')), 'menos balanceo');
  assert.ok(carryBlendTau('aim', w('lmg_m60')) > carryBlendTau('aim', w('smg')));
  assert.ok(carryBlendTau('ready', 0) === CARRY_BLEND_TAU);
});

test('tpCarry: la mezcla entre posturas tarda ~0.2 s y no asigna memoria', () => {
  const cur = createCarryState();
  const ready = carryPoseOf('rifle', 'ready');
  const sprint = carryPoseOf('rifle', 'sprint');
  for (let i = 0; i < 120; i++) blendCarry(cur, ready, 1 / 60);
  for (const f of CARRY_FIELDS) assert.ok(Math.abs(cur[f] - ready[f]) < 1e-3, `asentada en ${f}`);
  const out = blendCarry(cur, sprint, 0);
  assert.equal(out, cur, 'devuelve el mismo objeto');
  assert.ok(Math.abs(cur.yaw - ready.yaw) < 1e-9, 'dt = 0: sin cambio');
  const frac = () => (cur.yaw - ready.yaw) / (sprint.yaw - ready.yaw);
  let t = 0;
  let prev = 0;
  while (t < 0.1 - 1e-9) {
    blendCarry(cur, sprint, 1 / 60);
    t += 1 / 60;
    assert.ok(frac() > prev, 'avanza siempre hacia la nueva');
    prev = frac();
  }
  assert.ok(frac() > 0.6 && frac() < 0.9, `a los 0.1 s va a medias (${frac().toFixed(2)})`);
  while (t < 0.25 - 1e-9) {
    blendCarry(cur, sprint, 1 / 60);
    t += 1 / 60;
  }
  assert.ok(frac() > 0.95 && frac() <= 1, `a los 0.25 s casi llegó (${frac().toFixed(3)})`);
  // Mismo resultado con pasos grandes (animación a saltos de lejos): la mezcla depende del tiempo, no de los pasos
  const a = createCarryState();
  const b = createCarryState();
  for (let i = 0; i < 8; i++) blendCarry(a, sprint, 1 / 60);
  blendCarry(b, sprint, 8 / 60);
  assert.ok(Math.abs(a.yaw - b.yaw) < 1e-9);
});

test('tpCarry: sacar el arma sube desde abajo en CARRY_DRAW_S', () => {
  assert.equal(carryDrawLift(-1), 1, 'sin cambio en curso');
  assert.equal(carryDrawLift(0), 0);
  assert.equal(carryDrawLift(CARRY_DRAW_S), 1);
  assert.ok(CARRY_DRAW_S >= 0.2 && CARRY_DRAW_S <= 0.4);
  let prev = -1;
  for (let t = 0; t <= CARRY_DRAW_S; t += 0.02) {
    const v = carryDrawLift(t);
    assert.ok(v > prev && v >= 0 && v <= 1);
    prev = v;
  }
});

test('tpCarry: balanceo del paso acotado y nulo sin amplitud', () => {
  const o = { x: 1, y: 1, pitch: 1, yaw: 1 };
  carrySway(1.3, 0, o);
  assert.deepEqual([o.x, o.y, o.pitch, o.yaw].map(Math.abs), [0, 0, 0, 0]);
  for (let ph = 0; ph < Math.PI * 2; ph += 0.3) {
    carrySway(ph, 1, o);
    assert.ok(Math.abs(o.x) <= 0.01 && Math.abs(o.y) <= 0.015 && Math.abs(o.pitch) <= 0.04 && Math.abs(o.yaw) <= 0.035);
    assert.ok(o.y <= 0, 'el arma baja con cada pisada, nunca sube del sitio');
  }
});

test('tpCarry: con el escudo levantado el arma de una mano va por fuera de su borde, sin la izquierda', () => {
  for (const [cls, key] of [['handgun', 'ready'], ['handgun', 'aim'], ['handgun', 'sprint'], ['handgun', 'slide'], ['melee', 'ready'], ['melee', 'sprint']]) {
    const p = carryBesideShield(cls, key);
    assert.equal(p.left, 0, `${cls} ${key}`);
    assert.ok(p.gx <= -0.15, `${cls} ${key}: ${p.gx}`);
    assert.ok(p.arms >= 1, `${cls} ${key}: el brazo derecho no es del clip (cruzaría el panel)`);
    assert.equal(carryBesideShield(cls, key), p, 'sin asignar');
  }
  assert.equal(carryBesideShield('handgun', 'clip').arms, 0);
});
