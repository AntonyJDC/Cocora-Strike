/* eslint-disable no-undef -- el código de page.evaluate corre en el navegador */
// tools/aim_check.mjs
// ¿La bala va adonde marca la cruz? En una práctica de verdad, quieto, apunta a un muñeco (pecho, cabeza y medio metro al lado)
// a varias distancias, de cadera y con la mira, en primera y tercera persona, dispara y cuenta en qué zona le dio el servidor.
// Uso: PORT=3262 node tools/aim_check.mjs [arma]   AIM_SHOTS=6  AIM_DIST=6,20,50  AIM_VIEWS=first,third  AIM_VER=1 (por dónde pasó cada bala)  AIM_CROUCH=1 (el muñeco agachado)
import { chromium } from '@playwright/test';
import { fork } from 'node:child_process';
import { takeChromeLock, freeChromeLock } from './lib/chromeLock.mjs';

const weapon = process.argv[2] || 'assault_rifle';
const PORT = process.env.PORT || '3262';
const SHOTS = Number(process.env.AIM_SHOTS || 6);
const DISTS = (process.env.AIM_DIST || '6,20,50').split(',').map(Number);
const VIEWS = (process.env.AIM_VIEWS || 'first,third').split(',');
await takeChromeLock('punteria');
const server = fork('tools/lib/aimTestServer.mjs', { env: { ...process.env, PORT }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
const ask = (m) => new Promise((r) => { server.once('message', r); server.send(m); });
for (let i = 0; i < 160; i++) {
  try {
    if ((await fetch(`http://localhost:${PORT}/health`)).ok) break;
  } catch {
    /* arrancando */
  }
  await new Promise((r) => setTimeout(r, 250));
}
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio'] });
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  page.on('pageerror', (e) => console.log('ERROR DE PÁGINA', e.message));
  await page.goto(`http://localhost:${PORT}/?debug&calidad=minima&movil=0`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__boot?.marks?.cargaLista && !document.getElementById('loading-screen'), null, { timeout: 240000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.getElementById('btn-start-practice').click());
  await page.waitForFunction(() => window.__cocoro.localPlayer.state === 'ground' && window.__cocoro.localPlayer.onGround, null, { timeout: 90000 });
  await page.waitForTimeout(2500);
  await page.evaluate((w) => {
    const c = window.__cocoro;
    window.__hits = [];
    window.__shots = [];
    c.net.socket.on('player_damaged', (d) => window.__hits.push(d));
    c.net.socket.on('shot_fired', (d) => window.__shots.push(d));
    c.localPlayer.trySwitchWeapon(w);
    // Gira la vista hasta que el centro de la pantalla pase por `pt`
    window.__aim = (pt) => {
      const lp = c.localPlayer;
      const dir = new c.THREE.Vector3();
      const to = new c.THREE.Vector3(pt.x, pt.y, pt.z).sub(c.camera.getWorldPosition(new c.THREE.Vector3())).normalize();
      c.camera.getWorldDirection(dir);
      const dy = Math.atan2(to.x, to.z) - Math.atan2(dir.x, dir.z);
      lp.yaw += Math.atan2(Math.sin(dy), Math.cos(dy));
      lp.pitch += Math.asin(to.y) - Math.asin(dir.y);
      return dir.angleTo(to);
    };
  }, weapon);
  await page.waitForTimeout(1800);
  console.log('FPS', await page.evaluate(() => new Promise((r) => { let n = 0; const t = performance.now(); const f = () => (n++, performance.now() - t > 3000 ? r(Math.round(n / 3)) : requestAnimationFrame(f)); f(); })));
  for (const dist of DISTS) {
    const t = await ask({ dist, weapon, crouch: process.env.AIM_CROUCH === '1' });
    if (!t.ok) {
      console.log(dist, 'm:', t.why);
      continue;
    }
    await page.waitForTimeout(2200);
    for (const [view, ads] of VIEWS.flatMap((v) => [[v, false], [v, true]])) {
      for (const aimAt of (process.env.AIM_AT || 'chest,head,lado').split(',')) {
        await page.evaluate(([v, a]) => void Object.assign(window.__cocoro.localPlayer, { cameraMode: v, aimingZoom: a }), [view, ads]); // void: devolver el jugador copiaba todo su grafo (~90 s)
        const side = { x: Math.cos(t.ang) * 0.55, z: -Math.sin(t.ang) * 0.55 };
        const pt = aimAt === 'lado' ? { x: t.x + side.x, y: t.chest.y, z: t.z + side.z } : t[aimAt];
        const zones = {};
        let err = 0;
        for (let i = 0; i < SHOTS; i++) {
          // Todo dentro de la página: cada ida y vuelta cuesta con la máquina cargada
          err = await page.evaluate(async (q) => {
            let e = 1;
            for (let k = 0; k < 40 && (k < 8 || e > 0.0006); k++) {
              e = window.__aim(q);
              await new Promise((r) => requestAnimationFrame(r));
            }
            return e;
          }, pt);
          await page.evaluate(() => { window.__hits.length = 0; window.__shots.length = 0; const lp = window.__cocoro.localPlayer; lp.weapons[lp.equipped].mag = 30; lp.reloading = false; lp.pendingShotPress = true; });
          await page.waitForFunction(() => window.__shots.some((q) => q.shooterId === window.__cocoro.net.selfId), null, { timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(60);
          const z = await page.evaluate((id) => (window.__shots.some((q) => q.shooterId === window.__cocoro.net.selfId) ? window.__hits.find((h) => h.targetId === id)?.zone || 'nada' : 'sin disparo'), t.id);
          zones[z] = (zones[z] || 0) + 1;
          if (process.env.AIM_VER) {
            console.log('     ', z, JSON.stringify(await page.evaluate(([id, p]) => {
              const c = window.__cocoro;
              const V = c.THREE.Vector3;
              const cam = c.camera.getWorldPosition(new V());
              const dir = c.camera.getWorldDirection(new V());
              const root = c.net.remotePlayers.get(id)?.avatar.root.position;
              const s = window.__shots.find((q) => q.shooterId === c.net.selfId);
              const to = new V(p.x, p.y, p.z);
              const r = (v) => [v.x, v.y, v.z].map((n) => +n.toFixed(2));
              let miss = null;
              if (s) {
                const o = new V(s.origin.x, s.origin.y, s.origin.z);
                const d = new V(s.endPoint.x, s.endPoint.y, s.endPoint.z).sub(o).normalize();
                const t = to.clone().sub(o);
                miss = r(t.sub(d.clone().multiplyScalar(t.dot(d))));
              }
              return { hastaBlanco: +cam.distanceTo(to).toFixed(1), bajoLaCruz: +c.net.aimDistance(cam, dir, 400).toFixed(1), dibujado: root && r(root), blanco: r(to), origen: s && r(s.origin), fin: s && r(s.endPoint), pasaA: miss, yo: r(c.localPlayer) };
            }, [t.id, pt])));
          }
        }
        const ok = aimAt === 'lado' ? (zones.nada || 0) + (zones['sin disparo'] || 0) === SHOTS : aimAt === 'head' ? (zones.head || 0) >= SHOTS * 0.6 : (zones.nada || 0) + (zones['sin disparo'] || 0) <= SHOTS * 0.25;
        if (!ok) bad++;
        console.log(ok ? 'BIEN ' : 'REVISAR', `${String(dist).padStart(3)} m ${view === 'first' ? '1.ª' : '3.ª'} ${ads ? 'mira  ' : 'cadera'} a ${aimAt.padEnd(5)}`, JSON.stringify(zones), `(cruz a ${(err * 1000).toFixed(1)} mrad)`);
      }
    }
  }
} catch (e) {
  console.log('ERROR', e.message.slice(0, 400));
  bad++;
} finally {
  await browser.close();
  server.kill();
  freeChromeLock('punteria');
}
console.log(bad ? `${bad} por revisar` : 'todo va adonde se apunta');
process.exit(0);
