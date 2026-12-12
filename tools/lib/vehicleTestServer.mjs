// tools/lib/vehicleTestServer.mjs
// El servidor del juego con una puerta para las pruebas de vehículos (tools/vehicle_match.mjs lo lanza con fork):
// { board: tipo } sube al primer humano al vehículo de ese tipo donde está (con x, z: llevado allí); { exit: true } lo baja.
import { GameRoom } from '../../server/gameRoom.js';
import { VEHICLE_TYPES, seatWorldPos } from '../../shared/vehicles.js';

let room = null;
const reset = GameRoom.prototype.resetVehicles;
GameRoom.prototype.resetVehicles = function resetVehicles() {
  room = this;
  return reset.call(this);
};
process.on('message', (m) => {
  const p = room && [...room.players.values()].find((x) => !x.isBot);
  if (!p) return process.send?.({ ok: false });
  if (p.vehicleId) room.handleVehicleExit(p.id);
  if (m.exit) return process.send?.({ ok: !p.vehicleId });
  const veh = [...room.vehicles.values()].find((v) => v.type === m.board && !v.destroyedAt);
  if (!veh) return process.send?.({ ok: false });
  if (m.x !== undefined) {
    const at = room.findVehicleSpot(veh.type, m.x, m.z, 0);
    Object.assign(veh, { x: at.x, z: at.z, y: room.spawnGroundY(at.x, at.z) + 0.05, heading: m.heading ?? 0 });
  }
  const s = seatWorldPos(veh, VEHICLE_TYPES[veh.type], 0, { x: 0, y: 0, z: 0 });
  Object.assign(p, { x: s.x + 2, z: s.z, y: room.map.getGroundHeightAt(s.x + 2, s.z, veh.y + 2), state: 'ground' });
  return process.send?.({ ok: Boolean(room.handleVehicleEnter(p.id, veh.id)), id: veh.id });
});
await import('../../server/index.js');
