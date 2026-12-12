// Controles táctiles del móvil: lógica pura (client/js/core/touchLogic.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  joystickVector,
  axesToKeyMask,
  KEY_BIT,
  JOYSTICK,
  touchLookRadPerPx,
  lookAccelGain,
  SENS_LEVELS,
  SENS_SCALE,
  sensFromSlider,
  sensLevelName,
  sliderFromSens,
  newLookSpeed,
  LOOK_RAD_PER_SCREEN,
  resolveTouchMode,
  modeHasJoystick,
  TOUCH_BUTTONS,
  BUTTON_BY_ID,
  NEED,
  buttonInMode,
  buttonAction,
  sanitizeLayout,
  presetLayout,
  loadLayout,
  saveLayout,
  LAYOUT_STORAGE_KEY,
  PRESETS,
  DEFAULT_PREFS,
  EDITOR_GROUPS,
  resolveButton,
  placeButton,
  anchorFromPoint,
  uiScaleFor,
  shouldAutoFire, createAimFire, AIM_FIRE_LEAVE_MS,
  gyroDelta,
  gyroProblem
} from '../client/js/core/touchLogic.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('joystick: zona muerta, vector acotado, pomo dentro del radio y correr al borde hacia delante', () => {
  const out = { x: 0, y: 0, mag: 0, knobX: 0, knobY: 0, sprint: false };
  joystickVector(0, 0, 50, out);
  assert.deepEqual([out.x, out.y, out.mag, out.sprint], [0, 0, 0, false]);
  joystickVector(3, 0, 50, out); // dentro de la zona muerta
  assert.equal(out.mag, 0);
  assert.equal(out.x, 0);
  joystickVector(0, -25, 50, out); // medio recorrido hacia arriba = adelante
  assert.ok(out.y > 0.3 && out.y < 0.5, `adelante a medias: ${out.y}`);
  assert.ok(near(out.x, 0));
  assert.equal(out.sprint, false);
  joystickVector(0, -200, 50, out); // más allá del borde
  assert.ok(near(out.mag, 1));
  assert.ok(near(out.y, 1));
  assert.ok(near(out.knobY, -50), 'el pomo no sale del radio');
  assert.equal(out.sprint, true, 'empujado al borde hacia delante corre');
  joystickVector(200, 0, 50, out); // al borde pero hacia la derecha
  assert.ok(near(out.x, 1));
  assert.equal(out.sprint, false, 'de lado no corre');
  joystickVector(0, 200, 50, out);
  assert.ok(near(out.y, -1));
  assert.equal(out.sprint, false, 'hacia atrás no corre');
  // Diagonal: el vector mide como mucho 1
  joystickVector(100, -100, 50, out);
  assert.ok(near(Math.hypot(out.x, out.y), 1));
  assert.ok(JOYSTICK.deadzone > 0 && JOYSTICK.deadzone < 0.3);
});

test('joystick → teclas W/A/S/D equivalentes', () => {
  assert.equal(axesToKeyMask(0, 0), 0);
  assert.equal(axesToKeyMask(0, 1), KEY_BIT.W);
  assert.equal(axesToKeyMask(0, -1), KEY_BIT.S);
  assert.equal(axesToKeyMask(-1, 0), KEY_BIT.A);
  assert.equal(axesToKeyMask(0.7, 0.7), KEY_BIT.W | KEY_BIT.D);
  assert.equal(axesToKeyMask(0.2, 0.2), 0, 'por debajo del umbral nada');
});

test('mirar: misma sensación en cualquier pantalla (el lado corto manda) y escala con la sensibilidad', () => {
  const phone = touchLookRadPerPx(375, 1);
  const tablet = touchLookRadPerPx(768, 1);
  assert.ok(near(phone * 375, tablet * 768), 'recorrer el alto gira lo mismo');
  assert.ok(near(touchLookRadPerPx(375, 2), phone * 2));
  assert.ok(touchLookRadPerPx(0, 1) > 0, 'sin tamaño no divide por cero');
});

test('modos: a pie, vehículo, torreta, dron, espectador, avión, caída y oculto', () => {
  const base = { active: true, alive: true, state: 'ground' };
  assert.equal(resolveTouchMode({ ...base, active: false }), 'hidden');
  assert.equal(resolveTouchMode({ ...base, blocked: true }), 'hidden', 'con un menú abierto no hay controles');
  assert.equal(resolveTouchMode({ ...base, state: 'lobby' }), 'hidden');
  assert.equal(resolveTouchMode(base), 'foot');
  assert.equal(resolveTouchMode({ ...base, state: 'swimming' }), 'foot');
  assert.equal(resolveTouchMode({ ...base, deployed: true }), 'deployed', 'M2 o mortero emplazados');
  assert.equal(resolveTouchMode({ ...base, state: 'plane' }), 'plane');
  assert.equal(resolveTouchMode({ ...base, state: 'plane', alive: false }), 'plane', 'en el avión aún sin vida asignada');
  assert.equal(resolveTouchMode({ ...base, state: 'skydiving' }), 'air');
  assert.equal(resolveTouchMode({ ...base, state: 'parachuting' }), 'air');
  assert.equal(resolveTouchMode({ ...base, state: 'vehicle', seat: 0 }), 'drive');
  assert.equal(resolveTouchMode({ ...base, state: 'vehicle', seat: 0, flight: true }), 'heli');
  assert.equal(resolveTouchMode({ ...base, state: 'vehicle', seat: 1, mountWeapons: 1 }), 'gunner');
  assert.equal(resolveTouchMode({ ...base, state: 'vehicle', seat: 2, seatArmed: true }), 'passengerArmed');
  assert.equal(resolveTouchMode({ ...base, state: 'vehicle', seat: 2 }), 'passenger');
  assert.equal(resolveTouchMode({ ...base, drone: 'atlas' }), 'droneAtlas');
  assert.equal(resolveTouchMode({ ...base, drone: 'halcon' }), 'droneHalcon');
  assert.equal(resolveTouchMode({ ...base, alive: false, state: 'spectating' }), 'spectator');
  assert.equal(resolveTouchMode({ ...base, alive: false, state: 'dead', spectatorFree: true }), 'spectatorFree');
  assert.equal(modeHasJoystick('foot'), true);
  assert.equal(modeHasJoystick('drive'), true);
  assert.equal(modeHasJoystick('gunner'), false);
  assert.equal(modeHasJoystick('spectator'), false);
  assert.equal(modeHasJoystick('droneAtlas'), true);
});

test('botones por modo: lo de cada situación y los contextuales solo cuando hay algo', () => {
  const ids = (mode, need = 0) => TOUCH_BUTTONS.filter((b) => buttonInMode(b, mode, need)).map((b) => b.id);
  const foot = ids('foot');
  for (const id of ['fire', 'ads', 'reload', 'jump', 'crouch', 'prone', 'pause', 'camera']) assert.ok(foot.includes(id), `a pie: ${id}`);
  assert.ok(!foot.includes('interact'), 'sin nada a mano no hay botón de usar');
  assert.ok(ids('foot', NEED.interact).includes('interact'));
  assert.ok(!foot.includes('medkit') && ids('foot', NEED.medkit).includes('medkit'));
  assert.ok(!foot.includes('grenade') && ids('foot', NEED.throwable).includes('grenade'));
  assert.ok(!foot.includes('atlas') && ids('foot', NEED.atlas).includes('atlas'));
  assert.ok(!foot.includes('sight') && ids('foot', NEED.aiming).includes('sight'), 'zoom de la mira solo apuntando');
  assert.ok(!foot.includes('vExit'));
  const drive = ids('drive', NEED.boost | NEED.seats);
  for (const id of ['vBrake', 'vBoost', 'vExit', 'vSeat', 'pause']) assert.ok(drive.includes(id), `conducir: ${id}`);
  assert.ok(!drive.includes('fire') && !drive.includes('jump'));
  assert.ok(!ids('drive').includes('vBoost'), 'sin turbo en ese vehículo');
  const heli = ids('heli', NEED.boost);
  assert.ok(heli.includes('hUp') && heli.includes('hDown') && !heli.includes('vBrake'));
  const gun2 = ids('gunner', NEED.mount2);
  assert.ok(gun2.includes('fire') && gun2.includes('fire2') && !gun2.includes('ads'), 'torreta con dos armas: clic y clic derecho');
  const gun1 = ids('gunner', NEED.mount1);
  assert.ok(gun1.includes('ads') && !gun1.includes('fire2'), 'torreta de un arma: apuntar por detrás del arma');
  const spec = ids('spectator');
  assert.deepEqual(spec.sort(), ['chat', 'pause', 'specNext', 'specPrev', 'specView'].sort());
  assert.ok(ids('spectatorFree').includes('specUp'));
  assert.ok(ids('foot').includes('chat') && ids('drive').includes('chat'), 'chat rápido a pie y en vehículo');
  assert.ok(ids('droneHalcon').includes('fire') && ids('droneHalcon').includes('dWeapon') && ids('droneHalcon').includes('dExit'));
  assert.ok(ids('droneAtlas').includes('dUp') && !ids('droneAtlas').includes('fire'));
  assert.deepEqual(ids('plane').sort(), ['camera', 'jumpPlane', 'pause'].sort());
  assert.ok(ids('air').includes('parachute'));
  assert.ok(ids('deployed').includes('fire') && !ids('deployed').includes('jump'));
  assert.ok(ids('passenger').includes('vExit') && !ids('passenger').includes('fire'));
  assert.ok(ids('passengerArmed').includes('fire') && ids('passengerArmed').includes('reload'));
});

test('botones → acción: la tecla asignada en Ajustes, clic izquierdo/derecho o acción de la interfaz', () => {
  const keys = { reload: 'KeyR', jump: 'Space', interact: 'KeyF', crouch: 'KeyC', seat: 'KeyB', grenade: 'KeyG', camera: 'KeyV', sprint: 'ShiftLeft' };
  const k = (a) => keys[a];
  assert.deepEqual(buttonAction('reload', k), { code: 'KeyR' });
  assert.deepEqual(buttonAction('interact', k), { code: 'KeyF' }, 'con E reasignada a F se simula F');
  assert.deepEqual(buttonAction('vExit', k), { code: 'KeyF' }, 'bajar del vehículo es la misma tecla');
  assert.deepEqual(buttonAction('vBrake', k), { code: 'Space' });
  assert.deepEqual(buttonAction('hDown', k), { code: 'KeyC' });
  assert.deepEqual(buttonAction('vBoost', k), { code: 'ShiftLeft' });
  assert.deepEqual(buttonAction('fire', k), { fire: 0 });
  assert.deepEqual(buttonAction('fire2', k), { fire: 1 });
  assert.deepEqual(buttonAction('ads', k), { ads: true });
  assert.deepEqual(buttonAction('melee', k), { code: 'Digit1' });
  assert.deepEqual(buttonAction('specNext', k), { code: 'ArrowRight' });
  assert.deepEqual(buttonAction('pause', k), { ui: 'pause' });
  assert.equal(buttonAction('nada', k), null);
  // Todos los botones tienen acción, modos y una posición válida
  for (const b of TOUCH_BUTTONS) {
    assert.ok(buttonAction(b.id, () => 'KeyX'), b.id);
    assert.ok(b.modes.length > 0, b.id);
    assert.ok(['l', 'r'].includes(b.pos[0]) && ['t', 'b'].includes(b.pos[1]) && b.pos[4] >= 40, `${b.id}: diámetro ≥ 40 px de diseño`);
  }
});

test('disposición: sanear lo guardado (desconocido fuera, rangos acotados, posición a medias descartada)', () => {
  const l = sanitizeLayout({
    preset: 'raro',
    scale: 9,
    opacity: -1,
    lookSens: 'x',
    adsMode: 'hold',
    autoFire: 1,
    fireMode: 'otro',
    gyro: 'ads',
    buttons: {
      fire: { h: 'l', v: 'b', x: 50, y: 60, s: 5, o: 0.5 },
      jump: { x: 10 }, // sin esquina: se descarta la posición
      inventado: { hidden: true },
      reload: { hidden: true }
    }
  });
  assert.equal(l.preset, 'clasico');
  assert.equal(l.scale, 1.6);
  assert.equal(l.opacity, 0.15);
  assert.equal(l.lookSens, DEFAULT_PREFS.lookSens);
  assert.equal(l.adsMode, 'hold');
  assert.equal(l.fireMode, 'fire', 'de fábrica el botón rojo solo dispara');
  assert.equal(sanitizeLayout({ fireMode: 'aimFire' }).fireMode, 'aimFire');
  assert.equal(l.autoFire, false, 'solo true activa el disparo automático');
  assert.equal(l.gyro, 'ads');
  assert.deepEqual(l.buttons.fire, { h: 'l', v: 'b', x: 50, y: 60, s: 2, o: 0.5 });
  assert.equal(l.buttons.jump, undefined);
  assert.equal(l.buttons.inventado, undefined);
  assert.deepEqual(l.buttons.reload, { hidden: true });
  assert.deepEqual(sanitizeLayout(null).buttons, {});
  assert.equal(sanitizeLayout(null).autoFire, false, 'disparo automático apagado de fábrica');
  assert.equal(sanitizeLayout(null).haptics, true, 'vibración encendida de fábrica');
});

test('disposición: guardar y cargar (y lo roto o ausente vuelve a la de fábrica)', () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  assert.equal(loadLayout(storage).preset, 'clasico');
  const l = presetLayout('dosPulgares');
  l.buttons.jump = { h: 'r', v: 'b', x: 70, y: 220 };
  l.lookSens = 1.7;
  assert.equal(saveLayout(storage, l), true);
  const back = loadLayout(storage);
  assert.equal(back.preset, 'dosPulgares');
  assert.equal(back.lookSens, 1.7);
  assert.deepEqual(back.buttons.jump, { h: 'r', v: 'b', x: 70, y: 220 });
  assert.equal(back.buttons.fireL.hidden, false, 'el preset de dos pulgares muestra el disparo izquierdo');
  mem.set(LAYOUT_STORAGE_KEY, '{roto');
  assert.equal(loadLayout(storage).preset, 'clasico');
  assert.equal(loadLayout(null).preset, 'clasico');
  const failing = { setItem() { throw new Error('lleno'); } };
  assert.equal(saveLayout(failing, l), false);
});

test('presets: hay al menos tres, el clásico oculta el disparo izquierdo y cambiar de preset conserva las sensibilidades', () => {
  assert.ok(Object.keys(PRESETS).length >= 3);
  const c = presetLayout('clasico');
  const r = resolveButton('fireL', c);
  assert.equal(r.hidden, true);
  const dos = presetLayout('dosPulgares', { ...c, lookSens: 2.2, buttons: { fire: { hidden: true } } });
  assert.equal(dos.lookSens, 2.2, 'las sensibilidades se quedan');
  assert.equal(dos.buttons.fire?.hidden, undefined, 'los botones vuelven a los del preset');
  assert.equal(resolveButton('fireL', dos).hidden, false);
  const comp = presetLayout('compacto');
  assert.ok(comp.scale < 1 && comp.opacity < DEFAULT_PREFS.opacity);
  assert.ok(EDITOR_GROUPS.length >= 3 && EDITOR_GROUPS.every((g) => g.modes.length > 0));
});

test('colocación: anclada a la esquina, escala con la pantalla, dentro de ella e inversa al arrastrar', () => {
  const b = resolveButton('fire', presetLayout('clasico'));
  const p = placeButton(b, 844, 390, 1);
  assert.ok(near(p.cx, 844 - 112) && near(p.cy, 390 - 118), 'a 390 de alto, las medidas de diseño tal cual');
  assert.ok(near(p.d, 84));
  const small = placeButton(b, 667, 375, 1);
  assert.ok(small.d < 84 && small.d >= 0.82 * 84 - 1e-9);
  const tablet = placeButton(b, 1024, 768, 1);
  assert.ok(tablet.d > 84 && tablet.d <= 1.4 * 84 + 1e-9, 'en la tableta crece pero con tope');
  assert.ok(near(uiScaleFor(844, 390), 1));
  // Fuera de pantalla: se acota
  const off = placeButton({ ...b, x: 5000 }, 667, 375, 1);
  assert.ok(off.cx >= off.d / 2);
  // Inversa: soltar en un punto y volver a colocarlo da el mismo punto
  for (const [x, y] of [[100, 80], [600, 300], [30, 350], [640, 20]]) {
    const a = anchorFromPoint(x, y, 667, 375);
    const q = placeButton({ ...a, d: 40, s: 1 }, 667, 375, 1);
    assert.ok(Math.abs(q.cx - x) <= 1 && Math.abs(q.cy - y) <= 1, `${x},${y} → ${q.cx},${q.cy}`);
  }
  assert.deepEqual(Object.keys(anchorFromPoint(10, 10, 667, 375)).sort(), ['h', 'v', 'x', 'y']);
  assert.equal(anchorFromPoint(10, 10, 667, 375).h, 'l');
  assert.equal(anchorFromPoint(600, 300, 667, 375).v, 'b');
});

test('los botones de un mismo modo no se tapan en la disposición de fábrica (móvil pequeño)', () => {
  const l = presetLayout('dosPulgares');
  const allNeed = Object.values(NEED).reduce((a, b) => a | b, 0);
  for (const mode of ['foot', 'drive', 'heli', 'gunner', 'droneAtlas', 'droneHalcon', 'spectator', 'spectatorFree', 'plane', 'air', 'deployed', 'passengerArmed', 'passenger']) {
    const need = mode === 'gunner' ? NEED.mount2 | NEED.mountAny : allNeed & ~NEED.mount1;
    const vis = TOUCH_BUTTONS.filter((b) => buttonInMode(b, mode, need) && !resolveButton(b.id, l).hidden);
    const placed = vis.map((b) => {
      const p = placeButton(resolveButton(b.id, l), 667, 375, l.scale);
      return { id: b.id, ...p, w: b.pill ? p.d * 2.5 : p.d, h: b.pill ? p.d * 0.82 : p.d };
    });
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const c = placed[j];
        const overlapX = Math.abs(a.cx - c.cx) < (a.w + c.w) / 2 - 2;
        const overlapY = Math.abs(a.cy - c.cy) < (a.h + c.h) / 2 - 2;
        assert.ok(!(overlapX && overlapY), `${mode}: ${a.id} tapa a ${c.id}`);
      }
    }
  }
});

/** Botón «apunta y dispara» con un registro de lo que hace. */
function aimFireRig() {
  const log = [];
  const s = createAimFire((d) => log.push(d ? 'dispara' : 'suelta'), (on) => log.push(on ? 'apunta' : 'baja'));
  const take = () => log.splice(0);
  return { s, take };
}

test('apunta y dispara: apunta, dispara con el arma en la mira y al soltar deja de apuntar', () => {
  const { s, take } = aimFireRig();
  s.down(1000, { aiming: false, settleMs: 120 });
  s.update(1050);
  assert.deepEqual(take(), ['apunta'], 'todavía sube el arma');
  s.update(1120);
  s.update(1500);
  assert.deepEqual(take(), ['dispara'], 'una sola pulsación: mantener sigue disparando');
  s.up(1600);
  s.update(1700);
  assert.deepEqual(take(), ['suelta'], 'sigue apuntando un momento');
  // Otro toque enseguida: dispara ya, sin bajar ni subir el arma
  s.down(1750, { aiming: true, settleMs: 120 });
  s.update(1751);
  assert.deepEqual(take(), ['dispara']);
  s.up(1800);
  s.update(1800 + AIM_FIRE_LEAVE_MS);
  assert.deepEqual(take(), ['suelta', 'baja']);
  assert.equal(s.phase, 'idle');
});

test('apunta y dispara: un toque corto dispara una vez; el francotirador, al soltar', () => {
  const { s, take } = aimFireRig();
  s.down(0, { aiming: false, settleMs: 220 });
  s.up(40);
  s.update(50);
  assert.deepEqual(take(), ['apunta']);
  s.update(220);
  assert.deepEqual(take(), ['dispara', 'suelta']);
  s.update(220 + AIM_FIRE_LEAVE_MS);
  assert.deepEqual(take(), ['baja']);
  s.down(1000, { aiming: false, settleMs: 220, onRelease: true });
  s.update(3000);
  assert.deepEqual(take(), ['apunta'], 'mantenido solo apunta');
  s.up(3001);
  s.update(3010);
  assert.deepEqual(take(), ['dispara', 'suelta']);
});

test('apunta y dispara: si ya se apuntaba (o se toca apuntar a la vez), al soltar se sigue apuntando; cancelar no dispara', () => {
  const { s, take } = aimFireRig();
  s.down(0, { aiming: true, settleMs: 220 });
  s.update(1);
  s.up(50);
  s.update(1000);
  assert.deepEqual(take(), ['dispara', 'suelta']);
  s.down(2000, { aiming: false, settleMs: 120 });
  s.update(2200);
  assert.equal(s.keepAim(), true);
  s.up(2300);
  s.update(4000);
  assert.deepEqual(take(), ['apunta', 'dispara', 'suelta']);
  assert.equal(s.keepAim(), false, 'en reposo, el botón de apuntar hace lo suyo');
  s.down(5000, { aiming: false, settleMs: 220, onRelease: true });
  s.up(5300);
  s.cancel();
  s.update(6000);
  assert.deepEqual(take(), ['apunta', 'baja']);
});

test('disparo automático: solo encendido, con un enemigo en la mira y a tiro', () => {
  const q = { enabled: true, onEnemy: true, distance: 40, range: 95, canFire: true };
  assert.equal(shouldAutoFire(q), true);
  assert.equal(shouldAutoFire({ ...q, enabled: false }), false);
  assert.equal(shouldAutoFire({ ...q, onEnemy: false }), false);
  assert.equal(shouldAutoFire({ ...q, distance: 120 }), false, 'fuera del alcance eficaz');
  assert.equal(shouldAutoFire({ ...q, canFire: false }), false);
  assert.equal(shouldAutoFire({ ...q, range: 0 }), false);
  assert.equal(shouldAutoFire(null), false);
});

test('giroscopio: girar, cabecear e inclinar el aparato en los dos apaisados y en vertical', () => {
  const rad = (d) => (d * Math.PI) / 180;
  const r = (alpha, beta, gamma) => ({ alpha, beta, gamma });
  // Apaisado a 90° (la parte de arriba del móvil a la izquierda): el eje x apunta arriba
  assert.ok(near(gyroDelta(r(90, 0, 0), 0.05, 90, 1).yaw, rad(4.5)), '90°/s durante 0,05 s = 4,5° a la izquierda');
  assert.ok(near(gyroDelta(r(0, -30, 0), 0.1, 90, 2).pitch, rad(6)), 'echarlo hacia atrás mira arriba, con su sensibilidad');
  // Al otro apaisado, el mismo movimiento de la mano llega con los ejes al revés
  assert.ok(near(gyroDelta(r(-90, 0, 0), 0.05, 270, 1).yaw, rad(4.5)));
  assert.ok(near(gyroDelta(r(0, 30, 0), 0.1, 270, 2).pitch, rad(6)));
  // Tableta cuya posición natural es apaisada
  assert.ok(near(gyroDelta(r(0, 90, 0), 0.05, 0, 1).yaw, rad(4.5)));
  assert.ok(near(gyroDelta(r(60, 0, 0), 0.1, 0, 1).pitch, rad(6)));
  // Inclinarlo como un volante a la derecha (giro negativo hacia quien mira) gira la vista a la derecha, en los dos
  for (const angle of [90, 270]) {
    const tilt = gyroDelta(r(0, 0, -50), 0.1, angle, 1, 0.5);
    assert.ok(near(tilt.yaw, rad(-2.5)));
    assert.ok(near(tilt.pitch, 0));
    assert.ok(near(gyroDelta(r(0, 0, -50), 0.1, angle, 1, 0).yaw, 0), 'a 0 no gira');
  }
  assert.ok(gyroDelta(r(100, 0, 0), 5, 90, 1).yaw <= rad(10) + 1e-9, 'un salto largo entre lecturas no gira de golpe');
  assert.ok(near(gyroDelta(r(null, null, null), 0.05, 90, 1, 1).yaw, 0), 'sin sensor, nada');
});

test('giroscopio: se dice por qué no funciona en vez de callar', () => {
  const ok = { on: true, secure: true, supported: true, waitedMs: 1000, events: 3 };
  assert.equal(gyroProblem(ok), '');
  assert.equal(gyroProblem({ ...ok, on: false, secure: false }), '', 'apagado no avisa');
  assert.equal(gyroProblem({ ...ok, secure: false, supported: false }), 'Necesita conexión segura (HTTPS)', 'por http://192.168.x.x');
  assert.match(gyroProblem({ ...ok, supported: false }), /no tiene giroscopio/);
  assert.match(gyroProblem({ ...ok, denied: true }), /permiso/);
  assert.equal(gyroProblem({ ...ok, waitedMs: 0, events: 0 }), '', 'todavía esperando');
  assert.match(gyroProblem({ ...ok, events: 0 }), /No llegan datos/);
});

test('cada botón del juego es alcanzable por id y los rótulos no están vacíos', () => {
  for (const b of TOUCH_BUTTONS) {
    assert.equal(BUTTON_BY_ID[b.id], b);
    assert.ok(b.label && b.icon, b.id);
  }
  assert.equal(new Set(TOUCH_BUTTONS.map((b) => b.id)).size, TOUCH_BUTTONS.length, 'ids únicos');
});

test('joystick: bandas de velocidad (quieto, andar, correr al borde) y zona muerta configurable', async () => {
  const { movementBand } = await import('../client/js/core/touchLogic.js');
  const out = { x: 0, y: 0, mag: 0, knobX: 0, knobY: 0, sprint: false };
  assert.equal(movementBand(joystickVector(2, -2, 50, out)), 'idle', 'un roce no camina');
  assert.equal(movementBand(joystickVector(0, -20, 50, out)), 'walk');
  assert.equal(movementBand(joystickVector(0, -50, 50, out)), 'sprint', 'al borde hacia delante corre');
  assert.equal(movementBand(joystickVector(50, 0, 50, out)), 'walk', 'al borde de lado anda');
  // Zona muerta del 25 %: 10 px de 50 no mueven; con la de fábrica (11 %) sí
  assert.equal(joystickVector(0, -10, 50, out, 0.25).mag, 0);
  assert.ok(joystickVector(0, -10, 50, out).mag > 0);
  assert.ok(JOYSTICK.deadzone >= 0.1 && JOYSTICK.deadzone <= 0.12, 'zona muerta de fábrica ~10–12 %');
  assert.equal(movementBand(null), 'idle');
});

test('candado de carrera: aparece muy por encima del joystick y se activa sobre el candado', async () => {
  const { sprintLockState } = await import('../client/js/core/touchLogic.js');
  const r = 50;
  assert.equal(sprintLockState(0, -40, r), 0, 'dentro del recorrido: nada');
  assert.equal(sprintLockState(0, -r * JOYSTICK.lockShowAt - 2, r), 1, 'por encima: el candado a la vista');
  assert.equal(sprintLockState(0, -r * JOYSTICK.lockOffset, r), 2, 'sobre el candado');
  assert.equal(sprintLockState(r * 2, -10, r), 0, 'hacia el lado no');
  assert.equal(sprintLockState(0, r * 3, r), 0, 'hacia atrás no');
  assert.equal(sprintLockState(r * 0.9, -r * 2.1, r), 1, 'arriba pero fuera del candado');
});

test('sensibilidad táctil: por mira, vertical, invertir, vehículo y restablecer; aparte del ratón', async () => {
  const { scopeBand, resetSensitivity } = await import('../client/js/core/touchLogic.js');
  assert.equal(scopeBand(1), 'red');
  assert.equal(scopeBand(1.25), 'red');
  assert.equal(scopeBand(2), 'x2');
  assert.equal(scopeBand(2.5), 'x2');
  assert.equal(scopeBand(3), 'x3');
  assert.equal(scopeBand(4), 'x4');
  assert.equal(scopeBand(3, true), 'sniper');
  assert.equal(scopeBand(8), 'sniper');
  const l = sanitizeLayout({ scopeMul: { x4: 9, nada: 1 }, ratioY: 0.1, invertY: true, vehSens: 2, deadzone: 0.9, sprintLock: false });
  assert.deepEqual(l.scopeMul, { red: 1, x2: 1, x3: 1, x4: 2, sniper: 1 });
  assert.equal(l.ratioY, 0.5);
  assert.equal(l.invertY, true);
  assert.equal(l.vehSens, 2);
  assert.equal(l.deadzone, 0.3);
  assert.equal(l.sprintLock, false);
  const d = sanitizeLayout(null);
  assert.equal(d.sprintLock, true, 'candado de carrera encendido de fábrica');
  assert.equal(d.invertY, false);
  const r = resetSensitivity({ ...l, lookSens: 2.5, adsSens: 0.3, preset: 'compacto', buttons: { fire: { s: 1.5 } } });
  assert.equal(r.lookSens, DEFAULT_PREFS.lookSens);
  assert.equal(r.adsSens, DEFAULT_PREFS.adsSens);
  assert.deepEqual(r.scopeMul, { red: 1, x2: 1, x3: 1, x4: 1, sniper: 1 });
  assert.equal(r.invertY, false);
  assert.equal(r.preset, 'compacto', 'restablecer la sensibilidad no toca la disposición');
  assert.deepEqual(r.buttons.fire, { s: 1.5 });
  assert.equal(r.sprintLock, false, 'ni el joystick');
});

test('vehículos con armas para el conductor o piloto: tanque, camión de misiles y Little Bird', () => {
  const ids = (mode, need = 0) => TOUCH_BUTTONS.filter((b) => buttonInMode(b, mode, need)).map((b) => b.id);
  // Tanque o camión: un arma (cañón o misiles) → disparar y apuntar por detrás del arma, además de conducir
  const tank = ids('drive', NEED.mountAny | NEED.mount1 | NEED.seats);
  for (const id of ['vFire', 'vAim', 'vBrake', 'vExit']) assert.ok(tank.includes(id), `tanque: ${id}`);
  assert.ok(!tank.includes('vFire2'));
  // Little Bird: ametralladora (clic) y cohetes (clic derecho) mientras se vuela
  const bird = ids('heli', NEED.mountAny | NEED.mount2 | NEED.boost | NEED.seats);
  for (const id of ['vFire', 'vFire2', 'hUp', 'hDown', 'vBoost']) assert.ok(bird.includes(id), `Little Bird: ${id}`);
  assert.ok(!bird.includes('vAim'));
  // Sin armas en el asiento (Humvee, helicóptero de transporte): nada de disparo
  assert.ok(!ids('drive').includes('vFire') && !ids('heli').includes('vFire'));
  // Buggy y Humvee con torreta: el artillero (otro asiento) usa el modo torreta
  assert.ok(ids('gunner', NEED.mount1 | NEED.mountAny).includes('fire'));
  const k = () => 'KeyX';
  assert.deepEqual(buttonAction('vFire', k), { fire: 0 });
  assert.deepEqual(buttonAction('vFire2', k), { fire: 1 });
  assert.deepEqual(buttonAction('vAim', k), { ads: true });
});

test('pantalla de eliminado y repetición: solo el botón de saltar, que pulsa Espacio', () => {
  const dead = { active: true, alive: false, state: 'spectating', replay: true };
  assert.equal(resolveTouchMode(dead), 'replay');
  assert.equal(resolveTouchMode({ ...dead, replay: false }), 'spectator', 'al terminar, el espectador con anterior y siguiente');
  assert.equal(resolveTouchMode({ ...dead, blocked: true }), 'hidden', 'con un menú encima no hay controles');
  const inReplay = TOUCH_BUTTONS.filter((b) => buttonInMode(b, 'replay', 0xffff)).map((b) => b.id);
  assert.deepEqual(inReplay, ['skip']);
  assert.deepEqual(buttonAction('skip', () => 'KeyX'), { code: 'Space' });
  assert.ok(EDITOR_GROUPS.some((g) => g.modes.includes('replay')), 'se puede mover en el editor');
  for (const id of ['specPrev', 'specNext']) assert.ok(buttonInMode(BUTTON_BY_ID[id], 'spectator', 0), id);
});

test('iconos: cada botón usa un icono de Lucide de ui/icons.js (sin emojis)', async () => {
  const { iconSvg } = await import('../client/js/ui/icons.js');
  for (const b of TOUCH_BUTTONS) {
    assert.match(b.icon, /^[a-z0-9-]+$/, `${b.id}: nombre de icono, no un emoji`);
    assert.ok(iconSvg(b.icon).startsWith('<svg'), `${b.id}: el icono «${b.icon}» existe`);
  }
  for (const name of ['lock', 'move', 'rotate-ccw', 'chevron-up', 'chevron-down', 'list-ordered', 'skip-forward', 'x']) {
    assert.ok(iconSvg(name), `icono de la interfaz táctil: ${name}`);
  }
});

test('mirar: base más rápida, de 0.2 a 5, y lo guardado de antes sigue valiendo', () => {
  assert.ok(LOOK_RAD_PER_SCREEN >= 2.9, 'un arrastre de todo el alto gira casi media vuelta');
  assert.ok(near(touchLookRadPerPx(375, 1) * 375, LOOK_RAD_PER_SCREEN));
  assert.equal(sanitizeLayout({ lookSens: 5 }).lookSens, 5);
  assert.equal(sanitizeLayout({ lookSens: 50 }).lookSens, SENS_SCALE.lookSens.max);
  assert.equal(sanitizeLayout({ lookSens: 2.3 }).lookSens, 2.3, 'guardado antes');
  assert.equal(sanitizeLayout({ lookSens: 2.3 }).lookAccel, DEFAULT_PREFS.lookAccel, 'sin aceleración guardada, la de fábrica');
  assert.equal(sanitizeLayout({ lookAccel: 0 }).lookAccel, 0, 'se puede quitar');
});

test('aceleración de la cámara: despacio precisa, rápido gira más, y no depende de los FPS', () => {
  // Un gesto de `dist` px en `ms`, repartido en `n` movimientos: lo que gira (px equivalentes)
  const swipe = (dist, ms, n, amount) => {
    const st = { ...newLookSpeed(), t: 1000 };
    let total = 0;
    for (let i = 1; i <= n; i++) total += (dist / n) * lookAccelGain(st, dist / n, 1000 + (ms * i) / n, 375, amount);
    return total;
  };
  assert.ok(near(swipe(100, 1000, 60, 0.5), 100), 'despacio: 1 a 1');
  assert.ok(near(swipe(300, 120, 8, 0), 300), 'apagada: 1 a 1 siempre');
  assert.ok(near(swipe(300, 120, 8, 0.5), 450), 'rápido: un 50 % más');
  const mid = swipe(200, 220, 12, 0.5);
  assert.ok(mid > 205 && mid < 295, `a media velocidad, a medias: ${mid}`);
  // El mismo gesto con 120, 60, 30 o 15 movimientos por segundo
  for (const [dist, ms] of [[300, 400], [200, 220], [150, 300]]) {
    const ref = swipe(dist, ms, Math.round((ms / 1000) * 120), 1);
    for (const hz of [60, 30, 15]) {
      const got = swipe(dist, ms, Math.max(1, Math.round((ms / 1000) * hz)), 1);
      assert.ok(Math.abs(got - ref) / ref < 0.03, `${dist} px en ${ms} ms a ${hz} Hz: ${got} frente a ${ref}`);
    }
  }
  // Tras parar el dedo, lo siguiente no arrastra la velocidad de antes
  const st = { ...newLookSpeed(), t: 0 };
  lookAccelGain(st, 200, 50, 375, 1);
  assert.equal(lookAccelGain(st, 2, 400, 375, 1), 1);
});

test('escala de la sensibilidad: de muy lenta a muy rápida, la de fábrica en el centro y precisa a su alrededor', () => {
  for (const [key, sc] of Object.entries(SENS_SCALE)) {
    assert.equal(sensFromSlider(0, sc), sc.min, key);
    assert.equal(sensFromSlider(50, sc), 1, key);
    assert.equal(sensFromSlider(100, sc), sc.max, key);
    assert.ok(near(DEFAULT_PREFS[key], sc.base), `${key}: de fábrica = 1.00×`);
    let prev = 0;
    for (let p = 0; p <= 100; p += 1) {
      const v = sensFromSlider(p, sc);
      assert.ok(v >= prev, 'siempre creciente');
      prev = v;
      assert.ok(Math.abs(sensFromSlider(sliderFromSens(v, sc), sc) - v) <= 0.011, `ida y vuelta en ${p}`);
    }
    assert.ok(sensFromSlider(52, sc) - 1 < 0.08 && 1 - sensFromSlider(48, sc) < 0.08, 'cerca del centro, pasos pequeños');
  }
  // Arriba del todo, deslizar el pulgar 60-80 px da la media vuelta; con «Muy rápida», también, deslizando deprisa
  const top = touchLookRadPerPx(390, SENS_SCALE.lookSens.max);
  assert.ok(Math.PI / top <= 60, `180° en ${Math.PI / top} px`);
  const fast = touchLookRadPerPx(390, SENS_LEVELS[4].value) * (1 + DEFAULT_PREFS.lookAccel);
  assert.ok(Math.PI / fast <= 80, `180° en ${Math.PI / fast} px`);
  // Cada nivel lleva su nombre y el central es el de fábrica
  for (const l of SENS_LEVELS) assert.equal(sensLevelName(l.value), l.name);
  assert.equal(SENS_LEVELS[2].value, 1);
  assert.equal(sensLevelName(1), 'Equilibrada');
});
