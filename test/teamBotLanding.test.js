// Modo Equipos: los bots que saltan del avión aterrizan en la base de su bando, dentro de la zona
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/gameRoom.js';
import { DEFAULT_TEAM_CONFIG, ZONE_SIZES } from '../shared/teamMode.js';

test('los bots de un bando apuntan a su base, no a cualquier sitio del valle', () => {
  const room = new GameRoom({ emit() {}, to: () => ({ emit() {} }) });
  clearInterval(room.tickInterval);
  room.addHumanPlayer({ id: 'h', emit() {} }, 'h');
  room.setTeamConfig({ ...DEFAULT_TEAM_CONFIG, fillBots: true, planeDrop: true, zone: 'small' });
  room.startGame({ teams: true });
  const { bases, center } = { bases: room.teamMatch.bases, center: room.storm };
  const bots = [...room.players.values()].filter((p) => p.isBot);
  assert.ok(bots.length > 0);
  for (const bot of bots) {
    for (let i = 0; i < 20; i++) {
      const pt = room.pickBotLandingPoint(bot);
      const base = bases[bot.team];
      assert.ok(Math.hypot(pt.x - base.x, pt.z - base.z) <= 17, 'cerca de su base');
      assert.ok(Math.hypot(pt.x - center.centerX, pt.z - center.centerZ) <= ZONE_SIZES.small.radius, 'dentro de la zona');
    }
  }
});
