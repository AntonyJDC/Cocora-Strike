// Regalos: cada uno con su arma, como mucho un accesorio suelto, y en modo Equipos también dentro de la zona
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { isAttachmentLoot } from '../server/room/loot.js';
import { DEFAULT_TEAM_CONFIG } from '../shared/teamMode.js';
import { WEAPONS } from '../shared/config.js';

const gun = (e) => Boolean(WEAPONS[e.type]) && e.type !== 'throwable' && e.type !== 'fists';
function newRoom() {
  const room = new GameRoom({ emit() {}, to: () => ({ emit() {} }) });
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h', emit() {} }, 'h');
  return room;
}
const gifts = (room) => [...room.loot.values()].filter((i) => i.type === 'gift');

// El arma de la caja puede no ser la primera (puntos con tipo fijo)
test('hay muchos regalos, todos con arma y nunca solo con miras', () => {
  const room = newRoom();
  room.startGame({ botCount: 1 });
  const all = gifts(room);
  assert.ok(all.length >= 140, `${all.length}`);
  // Los del árbol de Navidad llevan drones: aparte
  const boxes = all.filter((g) => !g.contents.some((e) => e.type.startsWith('drone')));
  for (const g of boxes) {
    assert.ok(g.contents.some(gun), JSON.stringify(g.contents));
    assert.ok(g.contents.filter((e) => isAttachmentLoot(e.type)).length <= 1);
    assert.ok(g.contents.length >= 2 && g.contents.length <= 4);
  }
});

test('modo Equipos: hay regalos dentro de la zona de combate', () => {
  const room = newRoom();
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, zone: 'small', loot: true, weapons: 'loot' });
  room.startGame({ teams: true });
  const { centerX, centerZ, radius } = room.storm;
  const inside = gifts(room).filter((g) => Math.hypot(g.x - centerX, g.z - centerZ) <= radius);
  assert.ok(inside.length >= 10, `${inside.length}`);
});
