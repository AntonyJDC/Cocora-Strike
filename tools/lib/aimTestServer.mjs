// tools/lib/aimTestServer.mjs
// El servidor del juego con una puerta para tools/aim_check.mjs (lo lanza con fork): { dist } pone un muñeco de práctica a esa
// distancia del primer humano, en un rumbo despejado, y contesta dónde está y hacia dónde mira.
import { GameRoom } from '../../server/gameRoom.js';
import { hasLineOfSight } from '../../shared/mapData.js';
import { bodyPoint } from '../../shared/hitbox.js';

let room = null;
const start = GameRoom.prototype.startGame;
GameRoom.prototype.startGame = function startGame(...a) {
  room = this;
  return start.apply(this, a);
};
let pinned = null;
process.on('message', (m) => {
  const all = room ? [...room.players.values()] : [];
  const p = all.find((x) => !x.isBot && !x.isDummy);
  const t = all.find((x) => x.isDummy) || all.find((x) => x.isBot);
  if (!p || !t) return process.send({ ok: false });
  for (const o of all) if (o !== p && o !== t) Object.assign(o, { alive: false });
  // Desde donde está y, si hay árboles en medio, desde otros puntos del mapa (se lo lleva allí)
  for (let n = 0; n < 72 * 400; n++) {
    const ang = ((n % 72) * Math.PI) / 36;
    if (n && n % 72 === 0) {
      const x = (Math.random() - 0.5) * 380;
      const z = (Math.random() - 0.5) * 380;
      const y = room.map.getTerrainHeightAt(x, z);
      if (y < 1.5 || room.map.getTopSolidY(x, z) - y > 0.3) {
        n += 71;
        continue;
      }
      Object.assign(p, { x, y, z, vx: 0, vy: 0, vz: 0 });
    }
    const eye = { x: p.x, y: p.y + 1.64, z: p.z };
    const x = p.x + Math.sin(ang) * m.dist;
    const z = p.z + Math.cos(ang) * m.dist;
    const y = room.map.getTerrainHeightAt(x, z);
    if (Math.abs(y - p.y) > 2 + m.dist * 0.12 || room.map.getTopSolidY(x, z) - y > 0.3) continue;
    const at = { x, y, z };
    if (![0.3, 1, 1.7].every((h) => hasLineOfSight(room.map, eye, { x, y: y + h, z }, 0.2))) continue;
    pinned = { t, at: { ...at, yaw: ang + Math.PI * 0.8, vx: 0, vz: 0, vy: 0, alive: true, hp: 100, state: 'ground', isCrouching: Boolean(m.crouch), isProne: false, moveMode: m.crouch ? 'crouch_idle' : 'idle' } };
    Object.assign(t, pinned.at);
    if (m.weapon) p.weapons[m.weapon] = { ...(p.weapons[m.weapon] || {}), unlocked: true, mag: 30 };
    const pt = (zone) => bodyPoint(t, zone, { x: 0, y: 0, z: 0 });
    return process.send({ ok: true, id: t.id, ...at, head: pt('head'), chest: pt('chest'), ang });
  }
  return process.send({ ok: false, why: 'sin sitio despejado' });
});
// Nadie hiere a quien dispara y los demás bots no vuelven: en una pasada lo mataban y los tiros «fallaban»
const damage = GameRoom.prototype.damagePlayer;
GameRoom.prototype.damagePlayer = function damageTarget(victim, ...a) {
  if (pinned && this === room && victim !== pinned.t) return undefined;
  return damage.call(this, victim, ...a);
};
function hold() {
  if (!pinned) return;
  Object.assign(pinned.t, pinned.at);
  for (const o of room.players.values()) if (o.isBot && o !== pinned.t) o.alive = false;
}
const tick = GameRoom.prototype.tick;
GameRoom.prototype.tick = function tickPinned(...a) {
  if (this === room) hold();
  const r = tick.apply(this, a);
  if (this === room) hold();
  return r;
};
process.on('disconnect', () => process.exit(0));
await import('../../server/index.js');
