/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/movil_shots.mjs
// Capturas de la versión móvil (y de la de escritorio, para comparar) con Chrome por Playwright: emulación de móvil
// (isMobile + hasTouch, apaisado) en varios tamaños, en la sala, el editor de controles táctiles y la partida de
// práctica (a pie en 3ª y 1ª persona, apuntando, conduciendo y de espectador). Una sola carga del juego por modo: los
// tamaños se cambian con setViewportSize. Al final arma una hoja por escena con sharp.
// Uso: PORT=3210 node tools/movil_shots.mjs <carpeta> [mobile|desktop] [etiqueta]
//   Con poca RAM: un solo Chrome a la vez (candado en %TEMP%/cocora-chrome.lock, se espera si es reciente).
//   En cada captura del móvil revisa el DOM (auditoría): texto de menos de 12 px, cosas fuera de la pantalla, objetivos
//   táctiles pequeños y piezas del HUD que se tapan; queda en <carpeta>/<etiqueta>_auditoria.json.
//   MOVIL_WATCH=1: al acabar espera <carpeta>/otra.txt (lista de escenas) y las repite con mobile.css recargado.
//   MOVIL_SIZES=667x375,844x390: otros tamaños. MOVIL_SCENES=lobby,editor,tp,fp,ads,vehicle,spectator: otras escenas.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const out = process.argv[2] || 'movil_shots';
const mode = process.argv[3] || 'mobile';
const tag = process.argv[4] || mode;
const PORT = Number(process.env.PORT || 3210);
const SIZES = (process.env.MOVIL_SIZES || (mode === 'desktop' ? '1366x768' : '568x320,667x375,844x390,915x412,1024x768,1280x800'))
  .split(',')
  .map((s) => s.split('x').map(Number));
const SCENES = new Set((process.env.MOVIL_SCENES || 'lobby,editor,settings,menus,touchtest,tp,fp,ads,vehicle,partida,equipos,muerte,spectator').split(','));
fs.mkdirSync(out, { recursive: true });

// ---- Candado: un solo Chrome a la vez en la máquina ----
const LOCK_NAME = process.env.CHROME_LOCK_NAME || 'movil-shots';
const LOCK = path.join(process.env.TEMP || os.tmpdir(), 'cocora-chrome.lock');
for (;;) {
  let age = Infinity;
  try {
    age = Date.now() - fs.statSync(LOCK).mtimeMs;
  } catch {
    break;
  }
  if (age > 15 * 60 * 1000) break;
  console.log(`candado ocupado (${Math.round(age / 1000)} s): esperando…`);
  await new Promise((r) => setTimeout(r, 2000));
}
fs.writeFileSync(LOCK, `${LOCK_NAME} ${new Date().toISOString()}`);
const unlock = () => {
  try {
    if (fs.readFileSync(LOCK, 'utf8').startsWith(LOCK_NAME)) fs.unlinkSync(LOCK);
  } catch {
    /* ya no está */
  }
};
process.on('exit', unlock);

const health = async () => {
  try {
    return (await fetch(`http://localhost:${PORT}/health`)).ok;
  } catch {
    return false;
  }
};
let server = null;
if (!(await health())) {
  const env = { ...process.env, PORT: String(PORT) };
  delete env.NO_COLOR;
  server = spawn(process.execPath, ['server/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 160 && !(await health()); i++) await new Promise((r) => setTimeout(r, 250));
}

const shots = []; // { scene, size, file }
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !process.env.MOVIL_HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
});
const [w0, h0] = SIZES[0];
const mobile = mode !== 'desktop';
const ctx = await browser.newContext({
  viewport: { width: w0, height: h0 },
  deviceScaleFactor: 1,
  isMobile: mobile,
  hasTouch: mobile,
  userAgent: mobile
    ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
    : undefined
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
let navigations = 0;
page.on('framenavigated', (fr) => {
  if (fr !== page.mainFrame()) return;
  navigations++;
  console.log('NAVEGA', fr.url(), new Date().toISOString());
});
page.on('websocket', (ws) => ws.on('close', () => console.log('WEBSOCKET cerrado', new Date().toISOString())));
page.on('console', (m) => {
  if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) console.log('CONSOLE', m.text().slice(0, 300));
});

/** Escritorio: cada pieza visible con su sitio y su estilo, para comparar dos versiones (<etiqueta>_dom.json). */
const dom = {};
function dumpDom() {
  const out = {};
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('script, style') || !el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const path = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      path.unshift(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}:${[...(e.parentElement?.children || [])].indexOf(e)}`);
      if (e.id) break;
    }
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    out[path.join('>')] = [[r.left, r.top, r.width, r.height].map(Math.round).join(','), st.color, st.backgroundColor, st.backgroundImage, st.font, st.clipPath, st.border, st.boxShadow, st.opacity, st.letterSpacing].join(' | ');
  }
  return out;
}
/** Escena → avisos de la auditoría. */
const audit = {};
/** Corre en la página: lo que no se lee, lo que se sale, lo que cuesta tocar y lo que se tapa. */
function auditPage() {
  const out = new Set();
  const W = innerWidth;
  const H = innerHeight;
  const name = (el) => (el.id ? `#${el.id}` : el.dataset?.btn ? `[${el.dataset.btn}]` : `.${[...el.classList].join('.') || el.tagName.toLowerCase()}`) + ' ' + JSON.stringify((el.textContent || '').trim().slice(0, 24));
  const onTop = (el, r) => {
    const x = Math.min(W - 1, Math.max(0, r.left + r.width / 2));
    const y = Math.min(H - 1, Math.max(0, r.top + r.height / 2));
    return document.elementsFromPoint(x, y).some((e) => e === el || el.contains(e)) || getComputedStyle(el).pointerEvents === 'none';
  };
  const shown = (el) => el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? el.offsetParent !== null;
  const scroller = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflow + getComputedStyle(p).overflowX + getComputedStyle(p).overflowY)) return p;
    return null;
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg, canvas, script, style') || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const tap = el.matches('button, select, input, .tc-btn, .w-slot, a');
    if (!own && !tap) continue;
    const sc = scroller(el);
    if (sc) {
      const b = sc.getBoundingClientRect();
      if (r.bottom <= b.top || r.top >= b.bottom) continue; // se llega desplazando
    } else if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) out.add(`fuera de la pantalla: ${name(el)} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (!onTop(el, r)) continue;
    const st = getComputedStyle(el);
    const ratio = el.offsetWidth ? r.width / el.offsetWidth : 1;
    const scale = Math.abs(1 - ratio) < 0.12 ? 1 : ratio; // offsetWidth va redondeado
    if (own && parseFloat(st.fontSize) * Math.min(1, scale) < 11.8 && parseFloat(st.fontSize) > 0) out.add(`texto pequeño (${(parseFloat(st.fontSize) * scale).toFixed(1)} px): ${name(el)}`);
    if (own && st.overflow === 'hidden' && el.scrollWidth > el.clientWidth + 2 && st.textOverflow !== 'ellipsis') out.add(`texto cortado: ${name(el)}`);
    if (tap && el.type !== 'range' && Math.min(r.width, r.height) < 40 && !el.closest('label')) out.add(`objetivo pequeño (${Math.round(r.width)}x${Math.round(r.height)}): ${name(el)}`);
  }
  const hud = [...document.querySelectorAll('.tc-btn, .hud-top-left, .hud-top-right, .killfeed, .ammo-box, .w-slot, .hp-panel, .action-banner, .status-toast, .storm-warning, .storm-box, .vehicle-hud, .tm-score, .reload-wrap, .heal-wrap, .tc-qchat, .dh-top, .dh-weapons, .di-toggle, .kc-plate, .kc-tag, .dx-next, .dx-stats, .lb-profile, .lb-chip-btn, .top-actions, .lb-left, .lb-chat, .lb-play-stack, .lb-btn-loadout')].filter((el) => shown(el) && !el.closest('.tc-editor')).map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ el, r }) => r.width > 2 && r.height > 2 && onTop(el, r));
  for (let i = 0; i < hud.length; i++) {
    for (let j = i + 1; j < hud.length; j++) {
      const a = hud[i];
      const b = hud[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (ox > 3 && oy > 3) out.add(`se tapan (${Math.round(ox)}x${Math.round(oy)}): ${name(a.el)} / ${name(b.el)}`);
    }
  }
  return [...out];
}

async function shot(scene, settleMs = 700) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(settleMs);
    const file = path.join(out, `${tag}_${scene}_${w}x${h}.png`);
    await page.screenshot({ path: file });
    for (let i = shots.length - 1; i >= 0; i--) if (shots[i].file === file) shots.splice(i, 1);
    shots.push({ scene, size: `${w}x${h}`, file });
    if (!mobile) dom[`${scene} ${w}x${h}`] = await page.evaluate(dumpDom);
    if (mobile) {
      const found = await page.evaluate(auditPage);
      audit[`${scene} ${w}x${h}`] = found;
      if (found.length) console.log(`  auditoría ${scene} ${w}x${h}:\n    ` + found.join('\n    '));
    }
    console.log('captura', path.basename(file));
  }
}

/** MOVIL_WATCH: espera otra.txt y repite esas escenas con la hoja de estilos del disco. «fin» sigue adelante. */
async function watch(run) {
  if (!process.env.MOVIL_WATCH) return;
  await sheets();
  console.log('LISTO primera pasada');
  const f = path.join(out, 'otra.txt');
  for (let until = Date.now() + Number(process.env.MOVIL_WATCH) * 60000; Date.now() < until; ) {
    if (fs.existsSync(f)) {
      const list = fs.readFileSync(f, 'utf8').trim();
      fs.unlinkSync(f);
      if (list === 'fin') return;
      await page.evaluate(() => { for (const l of document.querySelectorAll('link[href*="mobile.css"]')) l.href = `${l.href.split('?')[0]}?t=${Date.now()}`; });
      await page.waitForTimeout(700);
      const before = [...SCENES];
      SCENES.clear();
      for (const x of list.split(/[\s,]+/)) SCENES.add(x);
      await run();
      SCENES.clear();
      for (const x of before) SCENES.add(x);
      await sheets();
      console.log('LISTO', list);
    }
    await new Promise((r) => setTimeout(r, 500));
    fs.utimesSync(LOCK, new Date(), new Date());
  }
}

try {
  const q = mobile ? 'movil=1' : 'movil=0';
  await page.goto(`http://${process.env.MOVIL_HOST || 'localhost'}:${PORT}/?debug&calidad=minima&${q}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.fill('#nickname-input', 'Movil').catch(() => {});
  if (await page.locator('#btn-join-lobby').isVisible().catch(() => false)) await page.click('#btn-join-lobby', { timeout: 180000 });
  await page.waitForFunction(
    () => {
      const b = document.getElementById('btn-start-practice');
      return b && !b.disabled && window.__boot?.marks?.cargaLista;
    },
    null,
    { timeout: 240000 }
  );
  await page.waitForTimeout(2500);
  const panel = async (name, open, close, settle = 900) => {
    await page.evaluate(open);
    await shot(name, settle);
    await page.evaluate(close);
    await page.waitForTimeout(300);
  };
  const lobbyScenes = async () => {
    if (SCENES.has('lobby')) await shot('lobby', 900);
    if (SCENES.has('settings')) {
      await panel('ajustes', () => document.getElementById('btn-settings')?.click(), () => {});
      await panel('ajustes_graficos', () => document.querySelector('#settings-menu [data-tab="graficos"]')?.click(), () => {});
      await panel('ajustes_tactil', () => document.querySelector('#settings-menu [data-tab="tactil"]')?.click(), () => {});
      // Giroscopio sin HTTPS: el aviso junto a la opción
      await panel('ajustes_giroscopio', () => {
        const sel = document.querySelector('.tc-gyro-on');
        if (!sel) return;
        sel.checked = true;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.scrollIntoView({ block: 'start' });
      }, () => {
        const sel = document.querySelector('.tc-gyro-on');
        if (sel) {
          sel.checked = false;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.querySelector('#settings-menu [data-act="close"]')?.click();
      }, 1300);
    }
    if (SCENES.has('editor') && mobile) await panel('editor', () => window.__touch?.openEditor(), () => window.__touch?.closeEditor());
    if (SCENES.has('menus')) {
      const closeDrawer = () => document.querySelector('.lb-drawer:not(.hidden) .lb-drawer-close')?.click();
      await panel('sala_modos', () => document.getElementById('lb-mode-card')?.click(), closeDrawer);
      await panel('sala_equipos', () => document.querySelector('.lb-mode[data-mode="teams"]')?.click(), closeDrawer);
      await shot('lobby_equipos');
      await page.evaluate(() => document.querySelector('.lb-mode[data-mode="br"]')?.click());
      await page.evaluate(closeDrawer);
      await panel('sala_equipamiento', () => document.getElementById('lb-card-loadout')?.click(), closeDrawer, 1500);
      await panel('sala_arsenal', () => document.getElementById('btn-armory')?.click(), () => document.querySelector('.armory-close')?.click(), 1500);
      await panel('sala_sala', () => document.getElementById('lb-room-chip')?.click(), closeDrawer);
      await panel('sala_bailes', () => document.getElementById('lb-open-emotes')?.click(), () => document.getElementById('emoteWheel')?.click());
      // Fin de partida (con datos de ejemplo): solo la maqueta de la pantalla
      await panel(
        'fin_de_partida',
        () => {
          const t = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
          t('gameover-title', '¡VICTORIA MAGISTRAL!');
          t('gameover-winner', 'Campeón: SargentoPalma');
          t('go-place', '#1');
          t('go-place-of', 'de 14');
          t('go-kills', '7');
          t('go-xp', '+420');
          t('go-xp-detail', '7 bajas · victoria');
          document.getElementById('gameover-ranking').innerHTML = Array.from({ length: 10 }, (_, i) => `<tr class="${i ? '' : 'go-self'}"><td>${i + 1}</td><td>Combatiente ${i + 1}</td><td>${Math.max(0, 7 - i)}</td></tr>`).join('');
          document.getElementById('lobby-screen').classList.add('hidden');
          document.getElementById('gameover-screen').classList.remove('hidden');
        },
        () => {
          document.getElementById('gameover-screen').classList.add('hidden');
          document.getElementById('lobby-screen').classList.remove('hidden');
        }
      );
    }
  };
  await lobbyScenes();
  fs.writeFileSync(path.join(out, `${tag}_auditoria.json`), JSON.stringify(audit, null, 2));
  if (['lobby', 'editor', 'settings', 'menus'].some((x) => SCENES.has(x))) await watch(lobbyScenes);
  const wantsMatch = ['touchtest', 'disparo', 'mirada', 'ranuras', 'giro', 'tp', 'fp', 'ads', 'vehicle', 'partida', 'equipos', 'muerte', 'spectator', 'campo'].some((s) => SCENES.has(s));
  if (wantsMatch) {
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => document.getElementById('btn-start-practice')?.click());
      const ok = await page
        .waitForFunction(() => {
          const s = window.__cocoro?.localPlayer?.state;
          return s && s !== 'lobby';
        }, null, { timeout: 3000 })
        .then(() => true, () => false);
      if (ok) break;
    }
    for (let i = 0; i < 300; i++) {
      const st = await page.evaluate(() => window.__cocoro.localPlayer.state);
      if (st === 'ground') break;
      if (i % 4 === 1) await page.keyboard.press('KeyF').catch(() => {});
      if (i % 4 === 3) await page.keyboard.press('Space').catch(() => {});
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(4000);
    const set = (fn, arg) => page.evaluate(fn, arg);
    await set(() => {
      const lp = window.__cocoro.localPlayer;
      lp.trySwitchWeapon('assault_rifle');
      lp.pitch = -0.05;
    });
    await page.waitForTimeout(1500);
    // Multitáctil de verdad (CDP Input.dispatchTouchEvent): joystick + disparo + mirar a la vez, por identificador
    // ---- Toques de verdad (CDP): la velocidad de la cámara, los controles deslizantes, las ranuras, el panel del arma y «Usar»
    if ((SCENES.has('disparo') || SCENES.has('mirada') || SCENES.has('ranuras')) && mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(600);
      const cdp = await ctx.newCDPSession(page);
      const P = (id, x, y) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 });
      const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      const wait = (ms) => page.waitForTimeout(ms);
      const center = (sel) => page.evaluate((q) => {
        const r = document.querySelector(q)?.getBoundingClientRect();
        return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } : null;
      }, sel);
      const tap = async (sel, others = [], ms = 60) => {
        const c = typeof sel === 'string' ? await center(sel) : sel;
        if (!c) return false;
        await touch('touchStart', [...others, P(fingerId, c.x, c.y)]);
        await wait(ms);
        const ups = await page.evaluate(() => window.__ups);
        await touch(others.length ? 'touchMove' : 'touchEnd', others); // los demás dedos siguen
        await wait(60);
        // CDP no siempre levanta un dedo suelto mientras hay otros: entonces se levanta aquí su puntero
        if (others.length && (await page.evaluate(() => window.__ups)) === ups) {
          await page.evaluate(([x, y]) => {
            const p = window.__lastDown;
            const el = p.captured || document.elementFromPoint(x, y);
            el?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: p.id, pointerType: 'touch', clientX: x, clientY: y }));
            window.__liftedByHand = (window.__liftedByHand || 0) + 1;
          }, [c.x, c.y]);
          fingerId += 1;
        }
        await wait(100);
        return true;
      };
      await page.evaluate(() => {
        window.__ups = 0;
        window.__lastDown = { id: -1, captured: null };
        addEventListener('pointerup', () => { window.__ups++; }, true);
        addEventListener('pointerdown', (e) => { window.__lastDown = { id: e.pointerId, captured: null }; }, true);
        addEventListener('gotpointercapture', (e) => { if (e.pointerId === window.__lastDown.id) window.__lastDown.captured = e.target; }, true);
      });
      let fingerId = 9;
      const results = {};
      const check = (name, ok, info = '') => {
        results[name] = { ok: Boolean(ok), info };
        console.log(ok ? 'TOQUE OK   ' : 'TOQUE FALLO', name, typeof info === 'string' ? info : JSON.stringify(info));
      };
      const lp = (fn, arg) => page.evaluate(`(${fn})(window.__cocoro.localPlayer, ${JSON.stringify(arg ?? null)})`);

      if (SCENES.has('disparo')) {
        // Botón rojo: solo disparar, o apuntar y disparar a la vez (Ajustes → Táctil)
        const setFire = (v) => page.evaluate((m) => window.__touch.setLayout({ ...window.__touch.getLayout(), fireMode: m }, false), v);
        const st = () => lp((p) => ({ ammo: p.weapons[p.equipped].mag, aim: p.aimingZoom, down: p.mouseDownLeft }));
        const fire = await center('[data-btn="fire"]');
        const gun = async (id) => {
          await lp((p, w) => { p.cameraMode = 'first'; p.aimingZoom = false; p.trySwitchWeapon(w); }, id);
          await wait(1800);
        };
        const hold = async (ms) => {
          const a = await st();
          await touch('touchStart', [P(3, fire.x, fire.y)]);
          await wait(ms);
          const b = await st();
          await touch('touchEnd', []);
          await wait(60);
          const c = await st();
          await wait(700);
          return { a, b, c, d: await st() };
        };
        await gun('assault_rifle');
        await setFire('fire');
        let r = await hold(700);
        check('solo dispara: el rifle dispara sin apuntar', r.b.ammo < r.a.ammo && !r.b.aim && !r.c.down, r);
        await setFire('aimFire');
        r = await hold(700);
        check('apunta y dispara: el rifle apunta, dispara y al soltar deja los dos', r.b.aim && r.b.ammo < r.a.ammo && !r.c.down && !r.d.aim, r);
        r = await hold(30);
        check('apunta y dispara: un toque corto también dispara', r.d.ammo < r.a.ammo && !r.d.aim, r);
        await tap('[data-btn="ads"]');
        r = await hold(500);
        check('ya apuntando con su botón, al soltar el rojo se sigue apuntando', r.b.ammo < r.a.ammo && r.d.aim, r);
        await tap('[data-btn="ads"]');
        await gun('sniper');
        if ((await lp((p) => p.equipped)) === 'sniper') {
          r = await hold(900);
          check('francotirador: mantener apunta y soltar dispara', r.b.aim && r.b.ammo === r.a.ammo && r.d.ammo === r.a.ammo - 1 && !r.d.aim, r);
        } else console.log('sin francotirador a mano');
        // Marcar y el chat rápido con sus botones
        await gun('assault_rifle');
        await lp((p) => { p.pitch = -0.35; });
        await wait(300);
        await tap('[data-btn="ping"]');
        await wait(700);
        check('marcar pone la marca', (await page.evaluate(() => document.querySelectorAll('#ping-layer > *, .ping-marker').length)) > 0);
        await tap('[data-btn="chat"]');
        await wait(200);
        await tap('.tc-qchat [data-q="3"]');
        await wait(500);
        await page.screenshot({ path: path.join(out, 'marca_y_chat.jpg'), type: 'jpeg', quality: 88 });
        check('el chat rápido sale en pantalla', (await page.evaluate(() => document.body.innerText)).toLowerCase().includes('cúbreme'));
        await setFire('fire');
        await page.evaluate(() => { document.getElementById('btn-settings').click(); document.querySelector('[data-tab="tactil"]').click(); });
        await page.evaluate(() => { const s = document.querySelector('[data-t="fireMode"]'); s.value = 'aimFire'; s.dispatchEvent(new Event('input', { bubbles: true })); s.scrollIntoView({ block: 'center' }); });
        await wait(300);
        await page.screenshot({ path: path.join(out, 'ajuste_disparo.jpg'), type: 'jpeg', quality: 88 });
        check('la opción se guarda', (await page.evaluate(() => window.__touch.getLayout().fireMode)) === 'aimFire');
        await setFire('fire');
        await page.evaluate(() => document.querySelector('#settings-menu [data-act="close"]').click());
        await gun('assault_rifle');
      }
      if (SCENES.has('mirada')) {
        // Gesto de 100 px en unos 250 ms en la mitad derecha: cuánto gira
        const swipe = async (n = 10) => {
          const y0 = await lp((p) => p.yaw);
          await touch('touchStart', [P(1, 470, 150)]);
          for (let i = 1; i <= n; i++) {
            await touch('touchMove', [P(1, 470 + (100 * i) / n, 150)]);
            await wait(250 / n);
          }
          await touch('touchEnd', []);
          return Math.abs((await lp((p) => p.yaw)) - y0);
        };
        const setSens = (o) => page.evaluate((v) => window.__touch.setLayout({ ...window.__touch.getLayout(), lookAccel: 0, ...v }, false), o);
        const modes = {
          '1.ª persona': () => lp((p) => { p.cameraMode = 'first'; p.aimingZoom = false; }),
          '3.ª persona': () => lp((p) => { p.cameraMode = 'third'; }),
          'apuntando (4x)': () => lp((p) => { p.cameraMode = 'first'; p.sightChoice.assault_rifle = 'x4'; p.ensureSightState?.(); p.aimingZoom = true; }),
          'torreta (forzada)': async () => { await lp((p) => { p.aimingZoom = false; }); await page.evaluate(() => window.__touch.forceMode('gunner')); }
        };
        for (const [name, enter] of Object.entries(modes)) {
          await enter();
          await wait(900);
          const got = {};
          for (const sens of [0.3, 1, 5]) {
            await setSens({ lookSens: sens });
            got[sens] = +(await swipe()).toFixed(4);
          }
          const r1 = got[0.3] / got[1];
          const r5 = got[5] / got[1];
          check(`velocidad de la cámara, ${name}`, Math.abs(r1 - 0.3) < 0.02 && Math.abs(r5 - 5) < 0.15, got);
        }
        await page.evaluate(() => window.__touch.forceMode(null));
        await wait(300);
        // Con la CPU frenada (pocos FPS) el mismo gesto gira lo mismo
        await modes['1.ª persona']();
        await wait(600);
        await setSens({ lookSens: 1 });
        const fast = await swipe();
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
        await wait(1500);
        const slow = await swipe();
        const fps = await page.evaluate(() => document.getElementById('fps-count')?.textContent);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await wait(800);
        check('mismo giro con la CPU 6 veces más lenta', Math.abs(slow / fast - 1) < 0.03, { normal: fast, lenta: slow, fps });
        // Y la cámara llega en el fotograma siguiente, sin retraso (3.ª persona)
        await modes['3.ª persona']();
        await wait(900);
        await touch('touchStart', [P(1, 470, 150)]);
        await touch('touchMove', [P(1, 620, 150)]);
        const lag = await page.evaluate(() => new Promise((res) => {
          const c = window.__cocoro;
          // Tres fotogramas sin que cambie el giro: lo que falte entonces es retraso de la cámara
          let y0 = NaN;
          let same = 0;
          const settled = (fn) => requestAnimationFrame(() => {
            same = c.localPlayer.yaw === y0 ? same + 1 : 0;
            y0 = c.localPlayer.yaw;
            if (same >= 2) fn();
            else settled(fn);
          });
          settled(() => {
            const d = c.camera.getWorldDirection(new c.THREE.Vector3());
            const want = c.localPlayer.yaw + (c.localPlayer.recoilState?.yaw || 0);
            let diff = Math.atan2(d.x, d.z) - want;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            res(+Math.abs(diff).toFixed(4));
          });
        }));
        await touch('touchEnd', []);
        check('la cámara de 3.ª persona no va con retraso', lag < 0.02, { radianes: lag });

        // Los controles de Ajustes se arrastran con el dedo y mandan al momento, en General y en Táctil
        await page.evaluate(() => window.__touch.setLayout({ ...window.__touch.getLayout(), lookSens: 1 }));
        await page.evaluate(() => document.getElementById('btn-settings').click());
        await wait(400);
        const sl = await center('#settings-menu [data-pane="general"] [data-sens="lookSens"] [data-sens-slider]');
        await touch('touchStart', [P(1, sl.x, sl.y)]);
        for (let i = 1; i <= 8; i++) await touch('touchMove', [P(1, sl.x + (sl.w * 0.5 * i) / 8, sl.y + 2)]);
        await touch('touchEnd', []);
        await wait(200);
        const dragged = await page.evaluate(() => ({ lookSens: window.__touch.getLayout().lookSens, texto: document.querySelector('[data-pane="general"] [data-sens="lookSens"] output').textContent, tactil: document.querySelector('[data-pane="tactil"] [data-sens="lookSens"] output').textContent }));
        check('arrastrar el control de General hasta el final', dragged.lookSens >= 7.5 && dragged.texto === dragged.tactil, dragged);
        await tap('#settings-menu [data-pane="general"] [data-sens="lookSens"] [data-level="0.6"]');
        const lvl = await page.evaluate(() => window.__touch.getLayout().lookSens);
        check('tocar el nivel «Lenta»', Math.abs(lvl - 0.6) < 1e-6, { lookSens: lvl });
        await page.evaluate(() => document.querySelector('#settings-menu [data-act="close"]').click());
        // Deslizar a la derecha por toda la ventana de Ajustes: el navegador no debe volver atrás
        await page.evaluate(() => document.getElementById('btn-settings').click());
        await wait(200);
        const backs = [];
        for (const y of [40, 100, 160, 240, 300, 350]) {
          for (const x of [90, 300]) {
            await touch('touchStart', [P(1, x, y)]);
            for (let i = 1; i <= 8; i++) {
              await touch('touchMove', [P(1, x + 55 * i, y)]);
              await wait(16);
            }
            const n0 = navigations;
            await touch('touchEnd', []);
            await wait(350);
            if (navigations !== n0) backs.push(`${x},${y}`);
          }
        }
        const still = await page.evaluate(() => ({ ajustes: !document.getElementById('settings-menu').classList.contains('hidden'), menu: !document.getElementById('game-menu').classList.contains('hidden') }));
        check('deslizar a la derecha en Ajustes no hace nada', still.ajustes && !still.menu && page.url().includes(String(PORT)), { atrasDelNavegadorEn: backs, ...still });
        await page.evaluate(() => document.querySelector('#settings-menu:not(.hidden) [data-act="close"]')?.click());
        // «Atrás»: abre el menú de la partida, y otra vez lo cierra
        const gm = () => page.evaluate(() => !document.getElementById('game-menu').classList.contains('hidden'));
        await wait(1000); // justo después de deslizar, un «atrás» se ignora (mobile.js)
        await page.evaluate(() => history.back());
        await wait(400);
        const opened = await gm();
        await page.evaluate(() => history.back());
        await wait(400);
        check('«atrás» abre y cierra el menú, sin salir', opened && !(await gm()) && page.url().includes(String(PORT)), { opened, url: page.url() });
        const navs2 = navigations;
        for (let k = 0; k < 8; k++) {
          await page.evaluate(() => document.getElementById('btn-settings').click());
          await wait(150);
          const s2 = await center(`#settings-menu [data-pane="general"] [data-sens="${k % 2 ? 'adsSens' : 'lookSens'}"] [data-sens-slider]`);
          const dir = k % 4 < 2 ? 1 : -1;
          await touch('touchStart', [P(1, s2.x, s2.y)]);
          for (let i = 1; i <= 6; i++) await touch('touchMove', [P(1, s2.x + dir * 70 * i, s2.y + (k % 3) * 6 * i)]);
          await touch('touchEnd', []);
          await tap('#settings-menu [data-act="close"]');
        }
        check('arrastrar los controles no recarga la página', navigations === navs2, { navegaciones: navigations - navs2 });
        await page.evaluate(() => window.__touch.setLayout({ ...window.__touch.getLayout(), lookSens: 1, lookAccel: 0.5 }));
        await lp((p) => { p.cameraMode = 'first'; });
        await wait(500);
      }

      if (SCENES.has('ranuras')) {
        const eq = () => lp((p) => p.equipped);
        const joy = P(1, 120, 250);
        const slotOf = { 'slot-fists': ['fists'], 'slot-one-hand': ['pistol', 'revolver'], 'slot-throwable': ['throwable'], 'slot-two-hand': ['shotgun', 'smg', 'assault_rifle', 'rifle', 'sniper', 'lmg_m60', 'hmg_m2', 'rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco'] };
        const each = async (label, others) => {
          for (const [id, ids] of Object.entries(slotOf)) {
            await tap(`#${id}`, others);
            const now = await eq();
            check(`ranura ${id} ${label}`, ids.includes(now), now);
          }
        };
        await each('con un dedo', []);
        await touch('touchStart', [joy]);
        await touch('touchMove', [P(1, 120, 215)]);
        const held = P(1, 120, 215);
        await each('andando con el joystick', [held]);
        check('el joystick siguió pulsado', await lp((p) => p.touchAxes.active && Boolean(p.keys.KeyW)));
        const fire = await center('[data-btn="fire"]');
        await tap('#slot-one-hand', [held]);
        await touch('touchStart', [held, P(2, fire.x, fire.y)]);
        await tap('#slot-two-hand', [held, P(2, fire.x, fire.y)]);
        check('cambiar de arma mientras se dispara', slotOf['slot-two-hand'].includes(await eq()) && (await lp((p) => p.mouseDownLeft)), await eq());
        await touch('touchEnd', []);
        await wait(300);
        // Deslizar sobre las ranuras pasa a la siguiente o a la anterior
        const box = await center('.weapon-slots');
        const drag = async (dir) => {
          const before = await eq();
          await touch('touchStart', [P(3, box.x - dir * 50, box.y)]);
          for (let i = 1; i <= 5; i++) await touch('touchMove', [P(3, box.x - dir * 50 + dir * 20 * i, box.y)]);
          await touch('touchEnd', []);
          await wait(150);
          return [before, await eq()];
        };
        const right = await drag(1);
        const left = await drag(-1);
        check('deslizar sobre las ranuras', right[0] !== right[1] && left[1] === right[0], { right, left });

        // Panel del arma: mantener en la ranura en mano
        await page.evaluate(() => window.__cocoro.localPlayer.trySwitchWeapon('assault_rifle'));
        await wait(300);
        check('marca de que hay algo que cambiar', await page.evaluate(() => document.documentElement.classList.contains('tc-more')));
        await tap('#slot-two-hand', [], 480);
        const open = () => page.evaluate(() => !document.querySelector('.tc-wpanel').classList.contains('hidden'));
        check('mantener la ranura abre el panel (y no cambia de arma)', (await open()) && (await eq()) === 'assault_rifle', await eq());
        await touch('touchStart', [joy]);
        await touch('touchMove', [P(1, 120, 215)]);
        await touch('touchMove', [P(1, 120, 215)]);
        check('moverse no cierra el panel', await open());
        await tap('.tc-wpanel [data-act="sight"]:nth-of-type(2)', [P(1, 120, 215)]);
        check('elegir una mira, andando', !(await open()) && (await lp((p) => p.getActiveSightId())) === 'red_dot', await lp((p) => p.getActiveSightId()));
        await touch('touchEnd', []);
        await tap('.ammo-box');
        check('tocar el nombre del arma abre el panel', await open());
        await tap('.tc-wpanel [data-act="sight"]');
        check('quitar la mira', (await lp((p) => p.getActiveSightId())) === 'iron', await lp((p) => p.getActiveSightId()));
        const sup = await lp((p) => p.suppressorOn);
        await tap('.ammo-box');
        await tap('.tc-wpanel [data-act="suppressor"]');
        check('silenciador', (await lp((p) => p.suppressorOn)) === !sup);
        await tap('.ammo-box');
        await tap({ x: 560, y: 120 });
        check('tocar fuera lo cierra', !(await open()));

        // Chat rápido
        await page.evaluate(() => { const c = window.__cocoro; c.net.sendLobbyChat = (t) => { window.__chat = t; }; });
        await tap('[data-btn="chat"]');
        await tap('.tc-qchat [data-q="1"]');
        check('chat rápido: tocar una frase la manda', Boolean(await page.evaluate(() => window.__chat)), await page.evaluate(() => window.__chat || ''));

        // Vacía, soltar y «Usar»: con el inventario de verdad del servidor
        await page.evaluate(() => window.__touch.setLayout({ ...window.__touch.getLayout(), autoPickup: false }, false));
        await lp((p) => { p.trySwitchWeapon('rifle'); });
        await wait(700);
        await tap('.ammo-box');
        await tap('.tc-wpanel [data-act="drop"]');
        const dropped = await page.waitForFunction(() => !window.__cocoro.localPlayer.weapons.rifle.unlocked, null, { timeout: 5000 }).then(() => true, () => false);
        check('soltar el arma', dropped, await eq());
        // Queda a un paso: mirar al suelo delante y tocar «Usar»
        await lp((p) => { p.pitch = -0.9; });
        const shown = await page.waitForFunction(() => {
          const b = document.querySelector('[data-btn="interact"]');
          return !b.classList.contains('tc-off') && /RECOGER|CAMBIAR/i.test(b.textContent);
        }, null, { timeout: 5000 }).then(() => true, () => false);
        const usar = await center('[data-btn="interact"]');
        const texto = await page.evaluate(() => document.querySelector('[data-btn="interact"] .tc-lbl').textContent);
        check('«Usar» sale junto al arma y dice cuál', shown, { texto, tam: usar && [Math.round(usar.w), Math.round(usar.h)] });
        if (process.env.MOVIL_TOUCH_SHOT !== '0') await page.screenshot({ path: path.join(out, `${tag}_usar_844x390.png`) });
        await tap('[data-btn="interact"]', [], 40);
        const back = await page.waitForFunction(() => window.__cocoro.localPlayer.weapons.rifle.unlocked, null, { timeout: 5000 }).then(() => true, () => false);
        check('un toque corto en «Usar» la recoge', back);
        // Botiquín, venda y bombas
        for (const [btn, key, arm] of [['bandage', 'bandages', (p) => { p.hp = 50; }], ['medkit', 'medkits', (p) => { p.hp = 50; }]]) {
          // Con la vida llena el juego no cura: se mira que el toque lo pida (y con qué)
          await lp((p) => { if (!p.__cura) { p.__cura = []; const f = p.tryRequestHeal; p.tryRequestHeal = function (k) { p.__cura.push(k); return f.call(this, k); }; } });
          void arm;
          await tap(`[data-btn="${btn}"]`);
          const asked = await lp((p) => p.__cura.at(-1));
          check(`${btn}: un toque lo pide`, asked === btn, { pedido: asked, [key]: await lp((p, k) => p[k], key) });
        }
        await tap('#slot-throwable');
        const t1 = await lp((p) => p.weaponSkins?.throwable);
        await tap('#slot-throwable');
        const t2 = await lp((p) => p.weaponSkins?.throwable);
        check('tocar otra vez las bombas pasa al siguiente tipo', t1 !== t2, { t1, t2 });
        // Ranura vacía
        for (const w of ['pistol', 'revolver']) {
          await lp((p, id) => p.trySwitchWeapon(id), w);
          await wait(700);
          await tap('.ammo-box');
          await tap('.tc-wpanel [data-act="drop"]');
          await page.waitForFunction((id) => !window.__cocoro.localPlayer.weapons[id].unlocked, w, { timeout: 5000 }).catch(() => {});
        }
        await wait(400);
        await tap('#slot-one-hand');
        const empty = await page.evaluate(() => ({ sacude: document.getElementById('slot-one-hand').classList.contains('tc-shake'), aviso: document.getElementById('status-toast').textContent }));
        check('ranura vacía: se sacude y lo dice', empty.sacude && /No llevas/.test(empty.aviso), empty);
        // «Recoger armas si la casilla está vacía»: las pistolas están a un paso
        await lp((p) => { p.pitch = -0.9; });
        await page.evaluate(() => {
          // lo propio recién soltado espera 15 s: como si fuera de otro
          for (const it of window.__cocoro.world.lootItemsData.values()) if (it.droppedBy) it.droppedBy = 'otro';
          window.__touch.setLayout({ ...window.__touch.getLayout(), autoPickup: true }, false);
        });
        const auto = await page.waitForFunction(() => ['pistol', 'revolver'].some((w) => window.__cocoro.localPlayer.weapons[w].unlocked), null, { timeout: 6000 }).then(() => true, () => false);
        check('recoge sola un arma con la casilla vacía', auto);

        // «Usar» con cada cosa: se coloca el buscador junto a una de verdad y se mira qué aviso manda el toque
        const uses = await page.evaluate(() => {
          const c = window.__cocoro;
          const w = c.world;
          const spots = {};
          for (const it of w.lootItemsData.values()) {
            const k = it.type === 'crate' ? 'caja' : it.type === 'gift' && !it.opened ? 'regalo' : it.type.startsWith('sight_') ? 'mira' : it.type === 'suppressor' ? 'silenciador' : null;
            if (k && !spots[k]) spots[k] = { x: it.x, y: it.y, z: it.z };
          }
          const door = [...w.doorVisuals.values()].map((d) => d.data).find((d) => !d.destroyed && !d.isOpen);
          if (door) spots.puerta = { x: door.x, y: door.y, z: door.z };
          const veh = c.vehicleView.nearest(c.localPlayer.x, c.localPlayer.z, 4000);
          const root = veh?.root;
          if (root) spots['vehículo'] = { x: root.position.x, y: root.position.y, z: root.position.z };
          window.__find = w.findBestInteractable.bind(w);
          window.__sent = [];
          new MutationObserver(() => { if (!document.getElementById('crate-panel').classList.contains('hidden')) window.__sent.push(['caja abierta']); }).observe(document.getElementById('crate-panel'), { attributes: true, attributeFilter: ['class'] });
          for (const m of ['requestPickup', 'requestInteractDoor', 'vehicleEnter', 'vehicleFlip']) c.net[m] = (...a) => window.__sent.push([m, ...a.slice(0, 1)]);
          window.__touch.setLayout({ ...window.__touch.getLayout(), autoPickup: false }, false);
          return spots;
        });
        for (const [what, s] of Object.entries(uses)) {
          await page.evaluate((p) => {
            window.__sent.length = 0;
            window.__cocoro.world.findBestInteractable = () => window.__find(p.x - 1, p.y, p.z, p.y + 1.6, 0.53, -0.85, 0);
          }, s);
          await wait(500);
          const lbl = await page.evaluate(() => {
            const b = document.querySelector('[data-btn="interact"]');
            const t = b.querySelector('.tc-lbl');
            return { visto: !b.classList.contains('tc-off'), texto: t.textContent, cabe: t.scrollHeight <= t.clientHeight + 2, alto: Math.round(b.getBoundingClientRect().height) };
          });
          await tap('[data-btn="interact"]', [], 40);
          const sent = await page.evaluate(() => {
            const open = !document.getElementById('crate-panel').classList.contains('hidden');
            if (open) document.querySelector('#crate-panel .cp-close').click();
            return { avisos: window.__sent.slice(), caja: open };
          });
          check(`«Usar» junto a: ${what}`, lbl.visto && lbl.cabe && lbl.alto >= 44 && sent.avisos.length === 1, { ...lbl, ...sent });
        }
        console.log('dedos levantados a mano:', await page.evaluate(() => window.__liftedByHand || 0));
      }
      fs.writeFileSync(path.join(out, `${tag}_toques.json`), JSON.stringify(results, null, 2));
      const bad = Object.entries(results).filter(([, r]) => !r.ok).map(([n]) => n);
      console.log('TOQUES', bad.length ? `FALLAN ${bad.length}: ${bad.join(' · ')}` : `todo bien (${Object.keys(results).length})`);
    }
    if (SCENES.has('giro') && mobile) {
      const cdp = await ctx.newCDPSession(page);
      const read = () => page.evaluate(() => ({ yaw: window.__cocoro.localPlayer.yaw, pitch: window.__cocoro.localPlayer.pitch }));
      // Primero los sensores y después el oyente: si no los hay al suscribirse, Chrome ya no manda nada
      for (const type of ['gyroscope', 'accelerometer', 'linear-acceleration']) {
        await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type, metadata: { available: true } });
        await cdp.send('Emulation.setSensorOverrideReadings', { type, reading: { xyz: { x: 0, y: 0, z: type === 'accelerometer' ? 9.8 : 0 } } });
      }
      await page.evaluate(() => { window.__giro = []; addEventListener('devicemotion', (e) => window.__giro.push([e.rotationRate?.alpha, e.rotationRate?.beta, e.rotationRate?.gamma])); });
      await page.evaluate(() => window.__touch.setLayout({ ...window.__touch.getLayout(), gyro: 'always' }, false));
      const spin = (x, y, z) => cdp.send('Emulation.setSensorOverrideReadings', { type: 'gyroscope', reading: { xyz: { x, y, z } } });
      const res = {};
      for (const [name, v] of Object.entries({ x: [0.3, 0, 0], y: [0, 0.3, 0], z: [0, 0, 0.3] })) {
        await spin(...v);
        await page.waitForTimeout(400);
        const a = await read();
        await page.waitForTimeout(500);
        const b = await read();
        res[name] = { dYaw: +(b.yaw - a.yaw).toFixed(3), dPitch: +(b.pitch - a.pitch).toFixed(3), evento: await page.evaluate(() => window.__giro.at(-1)) };
      }
      await spin(0, 0, 0);
      console.log('giroscopio', JSON.stringify({ angulo: await page.evaluate(() => screen.orientation.angle), seguro: await page.evaluate(() => isSecureContext), ...res }));
      await page.evaluate(() => window.__touch.setLayout({ ...window.__touch.getLayout(), gyro: 'off' }, false));
    }
    if (SCENES.has('touchtest') && mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(800);
      const cdp = await ctx.newCDPSession(page);
      const fire = await page.evaluate(() => {
        const r = document.querySelector('[data-btn="fire"]').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      const tp = (id, x, y) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 });
      const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      const read = () => page.evaluate(() => {
        const lp = window.__cocoro.localPlayer;
        return { axes: { ...lp.touchAxes }, W: Boolean(lp.keys.KeyW), shift: Boolean(lp.keys.ShiftLeft), fire: lp.mouseDownLeft, yaw: +lp.yaw.toFixed(4), mode: window.__touch.getMode() };
      });
      const r0 = await read();
      await touch('touchStart', [tp(1, 120, 300)]);
      await touch('touchMove', [tp(1, 120, 262)]);
      const r1 = await read();
      await touch('touchStart', [tp(1, 120, 262), tp(2, fire.x, fire.y)]);
      const r2 = await read();
      await touch('touchStart', [tp(1, 120, 262), tp(2, fire.x, fire.y), tp(3, 520, 150)]);
      await touch('touchMove', [tp(1, 120, 230), tp(2, fire.x, fire.y), tp(3, 600, 150)]);
      const r3 = await read();
      // Arrastrar el dedo del disparo también mira
      await touch('touchMove', [tp(1, 120, 230), tp(2, fire.x - 60, fire.y - 20), tp(3, 600, 150)]);
      const r3b = await read();
      await touch('touchEnd', []);
      await page.waitForTimeout(100);
      const r4 = await read();
      // Candado de carrera: arrastrar muy arriba y soltar sobre el candado corre solo; tocar el joystick lo quita
      await touch('touchStart', [tp(5, 120, 300)]);
      await touch('touchMove', [tp(5, 120, 240)]);
      await touch('touchMove', [tp(5, 120, 300 - 56 * 2.1)]);
      const lockShown = await page.evaluate(() => document.querySelector('.tc-joy').classList.contains('tc-lock-over'));
      await touch('touchEnd', []);
      await page.waitForTimeout(150);
      const r5 = { ...(await read()), locked: await page.evaluate(() => document.querySelector('.tc-joy').classList.contains('tc-locked')), lockShown };
      await touch('touchStart', [tp(6, 110, 310)]);
      await touch('touchEnd', []);
      await page.waitForTimeout(150);
      const r6 = { ...(await read()), locked: await page.evaluate(() => document.querySelector('.tc-joy').classList.contains('tc-locked')) };
      const lockOk = r5.lockShown && r5.locked && r5.W && r5.shift && r5.axes.active && !r6.locked && !r6.W && !r6.shift;
      const ok = lockOk && r1.axes.active && r1.axes.y > 0.3 && r1.W && r2.fire && r2.axes.active && r3.yaw !== r2.yaw && r3.shift && r3b.yaw !== r3.yaw && r3b.fire && !r4.fire && !r4.axes.active && !r4.W && !r4.shift;
      const res = { ok, lockOk, r0, r1, r2, r3, r3b, r4, r5, r6 };
      fs.writeFileSync(path.join(out, `${tag}_touchtest.json`), JSON.stringify(res, null, 2));
      console.log('touchtest', ok ? 'OK' : 'FALLO', JSON.stringify(res));
    }
    const revive = () => set(() => {
      const lp = window.__cocoro.localPlayer;
      lp.alive = true;
      lp.state = 'ground';
      lp.resetSpectator?.();
      document.getElementById('death-info')?.classList.remove('on');
    });
    const matchScenes = async () => {
      // Con lo que más ocupa: bajas recientes, blindaje, botiquines, aviso y la zona
      const busy = () => {
        const c = window.__cocoro;
        const lp = c.localPlayer;
        c.net.callbacks.onPlayerEliminated({ playerId: 'x1', victimName: 'CapitánBambuco', killerId: 'x2', killerName: 'SargentoPalma', reason: 'rifle' });
        c.net.callbacks.onPlayerEliminated({ playerId: 'x3', victimName: 'Frailejón', killerId: 'x2', killerName: 'Guaquero', reason: 'explosion' });
        lp.armor = 60;
        lp.medkits = 2;
        lp.bandages = 3;
      };
      if (SCENES.has('tp')) {
        await set(() => { window.__cocoro.localPlayer.cameraMode = 'third'; });
        await set(busy);
        await shot('tp', 300);
      }
      if (SCENES.has('fp')) {
        await set(() => { window.__cocoro.localPlayer.cameraMode = 'first'; });
        await shot('fp');
      }
      if (SCENES.has('ads')) {
        await set(() => {
          const lp = window.__cocoro.localPlayer;
          lp.sightChoice.assault_rifle = 'x4';
          lp.ensureSightState?.();
          lp.aimingZoom = true;
        });
        await shot('ads', 1200);
        await set(() => { window.__cocoro.localPlayer.aimingZoom = false; });
      }
      // Los modos que no se alcanzan en la práctica sin caminar hasta un vehículo: forzados, con su tarjeta de muestra
      for (const m of ['drive', 'heli', 'gunner', 'passengerArmed', 'droneHalcon', 'plane', 'air']) {
        if (!SCENES.has('vehicle')) break;
        await set((mm) => {
          window.__touch?.forceMode(mm);
          document.getElementById('muestra-vehiculo')?.remove();
          if (['drive', 'heli', 'gunner', 'passengerArmed'].includes(mm)) {
            document.getElementById('hud-screen').insertAdjacentHTML('beforeend', '<div id="muestra-vehiculo" class="vehicle-hud"><div class="vh-title">Humvee</div><div class="vh-speed"><b>86</b> <span>km/h</span></div><div class="vh-hp"><div class="vh-hp-fill" style="width:70%;height:100%"></div></div><div class="vh-seats"><i class="vh-seat self"></i><i class="vh-seat"></i><i class="vh-seat taken"></i></div></div>');
          }
        }, m);
        await shot(`modo_${m}`, 600);
      }
      await set(() => { document.getElementById('muestra-vehiculo')?.remove(); window.__touch?.forceMode(null); });
      const tapBtn = (id) => page.evaluate((b) => {
        const el = document.querySelector(`[data-btn="${b}"]`);
        for (const t of ['pointerdown', 'pointerup']) el?.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 77 }));
      }, id);
      if (SCENES.has('partida')) {
        await page.waitForTimeout(300);
        if (mobile) {
          await set(() => {
            const lp = window.__cocoro.localPlayer;
            lp.trySwitchWeapon('assault_rifle');
            document.querySelector('.ammo-box').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 78 }));
          });
          await shot('partida_panel_arma', 500);
          await tapBtn('chat');
          await shot('partida_chat_rapido', 500);
          await set(() => document.querySelector('.tc-qchat')?.classList.add('hidden'));
          await panel('partida_editor', () => window.__touch?.openEditor(), () => window.__touch?.closeEditor(), 600);
          await tapBtn('pause');
          await shot('partida_menu', 600);
          await panel('partida_arsenal', () => document.querySelector('#game-menu [data-act="arsenal"]')?.click(), () => document.querySelector('#practice-arsenal [data-act="close"]')?.click(), 600);
          await set(() => document.querySelector('#game-menu [data-act="resume"]')?.click());
          await page.waitForTimeout(400);
          await tapBtn('emote');
          await shot('partida_bailes', 500);
          await set(() => document.getElementById('emoteWheel')?.click());
        }
        // La tabla, tocando los contadores (en el escritorio, Tab)
        await set((mob) => {
          if (mob) document.querySelector('.hud-top-right').click();
          else document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', bubbles: true }));
        }, mobile);
        await shot('partida_tabla', 500);
        await set((mob) => {
          if (mob) document.getElementById('scoreboard').click();
          else document.body.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab', bubbles: true }));
        }, mobile);
        console.log('tabla cerrada:', await set(() => document.getElementById('scoreboard').classList.contains('hidden')));
      }
      // Campo de visión: de fábrica y en los dos topes, en primera y tercera persona y apuntando con una 4x
      if (SCENES.has('campo')) {
        const st = (fov) => page.evaluate(async (v) => (await import('/js/core/settings.js')).updateSettings({ fov: v }), fov);
        for (const fov of (process.env.MOVIL_FOV || '-18,0,20,32').split(',').map(Number)) {
          await st(fov);
          for (const cam of ['first', 'third']) {
            await set((c) => { window.__cocoro.localPlayer.cameraMode = c; }, cam);
            await page.waitForTimeout(900);
            console.log('campo', fov, cam, await set(() => window.__cocoro.camera.fov.toFixed(2)));
            await shot(`campo_${78 + fov}_${cam === 'first' ? '1p' : '3p'}`, 500);
          }
          await set(() => {
            const lp = window.__cocoro.localPlayer;
            lp.cameraMode = 'first';
            lp.sightChoice.assault_rifle = 'x4';
            lp.ensureSightState?.();
            lp.aimingZoom = true;
          });
          await page.waitForTimeout(1200);
          console.log('campo', fov, 'con la 4x', await set(() => window.__cocoro.camera.fov.toFixed(2)));
          await set(() => { window.__cocoro.localPlayer.aimingZoom = false; });
        }
        await st(0);
      }
      if (SCENES.has('equipos')) {
        await panel(
          'equipos_marcador',
          () => {
            const r = document.querySelector('.tm-hud');
            r.classList.remove('hidden');
            r.querySelectorAll('.tm-side-pips').forEach((p) => { p.innerHTML = '<i class="on"></i><i class="on"></i><i></i><i></i><b>2</b>'; });
            const ck = r.querySelector('.tm-clock');
            ck.classList.remove('hidden');
            ck.textContent = 'Ronda 2 · 1:34';
            document.getElementById('storm-warning').classList.remove('hidden');
          },
          () => {
            document.querySelector('.tm-hud').classList.add('hidden');
            document.getElementById('storm-warning').classList.add('hidden');
          },
          120
        );
      }
      if (SCENES.has('muerte')) {
        // Muerte de mentira a manos de un muñeco de tiro, que sí está grabado para la repetición
        const die = () => {
          const c = window.__cocoro;
          const [id] = [...c.net.remotePlayers.keys()];
          const lp = c.localPlayer;
          lp.alive = false;
          lp.state = 'spectating';
          c.net.callbacks.onPlayerEliminated({ victimId: c.net.selfId, playerId: c.net.selfId, victimName: 'Movil', killerId: id, killerName: 'SargentoPalma', reason: 'rifle', placement: 4, total: 14 });
        };
        for (const [w, h] of [...SIZES]) {
          // Vivo otra vez unos segundos: la repetición necesita tener grabado al jugador
          await revive();
          await page.waitForTimeout(11000);
          await page.setViewportSize({ width: w, height: h });
          const all = SIZES.splice(0, SIZES.length, [w, h]);
          await set(die);
          await shot('muerte', 900);
          if (mobile) await tapBtn('skip');
          else await page.keyboard.press('Space');
          const cam = await page.waitForFunction(() => window.__cocoro.killcam.active, null, { timeout: 9000 }).then(() => true, () => false);
          console.log('repetición en marcha tras Saltar:', cam);
          if (cam) {
            await shot('repeticion', 900);
            await panel('repeticion_info', () => document.querySelector('.di-toggle')?.click(), () => document.querySelector('.di-toggle')?.click(), 300);
            if (mobile) await tapBtn('skip');
            else await page.keyboard.press('Space');
            await page.waitForTimeout(200);
            console.log('repetición saltada:', await set(() => !window.__cocoro.killcam.active));
          }
          SIZES.splice(0, SIZES.length, ...all);
        }
      }
      if (SCENES.has('spectator') || SCENES.has('muerte')) {
        await set(() => {
          const lp = window.__cocoro.localPlayer;
          lp.alive = false;
          lp.state = 'spectating';
        });
        if (SCENES.has('spectator')) await shot('spectator', 900);
        await revive();
      }
    };
    await matchScenes();
    await watch(matchScenes);
  }
} catch (err) {
  console.log('ERROR', err.message);
  await page.screenshot({ path: path.join(out, `${tag}_error.png`) }).catch(() => {});
} finally {
  fs.writeFileSync(path.join(out, `${tag}_auditoria.json`), JSON.stringify(audit, null, 2));
  if (!mobile) fs.writeFileSync(path.join(out, `${tag}_dom.json`), JSON.stringify(dom, null, 1));
  await browser.close().catch(() => {});
  server?.kill();
}

await sheets();
unlock();

/** Hojas: una por escena, con los tamaños en filas y su rótulo. */
async function sheets() {
  const byScene = new Map();
  for (const x of shots) byScene.set(x.scene, [...(byScene.get(x.scene) || []), x]);
  for (const [scene, list] of byScene) {
    const pad = 16;
    const labelH = 28;
    let x = pad;
    let y = pad;
    let rowH = 0;
    let W = 0;
    const comps = [];
    for (const it of list) {
      const m = await sharp(it.file).metadata();
      if (x > pad && x + m.width > 2200) {
        x = pad;
        y += rowH + labelH + pad;
        rowH = 0;
      }
      const label = Buffer.from(
        `<svg width="${m.width}" height="${labelH}"><text x="0" y="20" font-family="Segoe UI, sans-serif" font-size="18" fill="#fde047">${scene} · ${it.size}</text></svg>`
      );
      comps.push({ input: label, left: x, top: y }, { input: it.file, left: x, top: y + labelH });
      x += m.width + pad;
      rowH = Math.max(rowH, m.height);
      W = Math.max(W, x);
    }
    const sheet = path.join(out, `hoja_${tag}_${scene}.jpg`);
    await sharp({ create: { width: W, height: y + rowH + labelH + pad, channels: 3, background: '#111827' } }).composite(comps).jpeg({ quality: 88 }).toFile(sheet);
  }
  console.log('hojas:', byScene.size);
}
