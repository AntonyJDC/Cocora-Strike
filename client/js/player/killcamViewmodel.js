// client/js/player/killcamViewmodel.js
// Las manos y el arma de quien te eliminó, para la repetición (killcam.js). Usa el mismo modelo de primera persona del
// jugador local (que está eliminado y no lo necesita), vestido como el otro; al terminar vuelve a lo suyo.

import { MOVE_MODE, PLAYER_STATE } from '/shared/mapData.js';
import { AVATAR_COLORS } from './avatar.js';
import { setArmsOutfit } from './fpArmsOutfit.js';
import { soldierCharacterId } from './soldierAvatar.js';

/** @param {any} localPlayer LocalPlayerController */
export function createKillcamViewmodel(localPlayer) {
  let active = false;
  let visible = false;

  function dress({ colorIdx = 0, character, weaponSkins }) {
    const rig = localPlayer.fpRig;
    rig.setShirtColor(AVATAR_COLORS[colorIdx % AVATAR_COLORS.length]);
    setArmsOutfit(soldierCharacterId(colorIdx, character), colorIdx);
    rig.setWeaponSkins({ ...localPlayer.weaponSkins, ...(weaponSkins || {}) });
  }

  return {
    /**
     * @param {{ colorIdx?: number, character?: string, weaponSkins?: object }} info el que te eliminó
     * @param {Iterable<string>} [weapons] las que usa en la repetición
     */
    start(info, weapons = []) {
      active = true;
      visible = false;
      localPlayer.fpRig.scopeOverlay = false; // si moriste mirando por una óptica, el arma no se dibujaría
      dress(info || {});
      for (const w of weapons) localPlayer.fpRig.ensurePack(w);
    },
    /**
     * Un fotograma con lo grabado del otro.
     * @param {number} dt s de la repetición
     * @param {any} f fotograma grabado (replayRecorder.js)
     * @param {boolean} show false: sin manos (en un vehículo, nadando, en el aire o mirando desde su dron)
     */
    frame(dt, f, show) {
      if (!active) return;
      visible = show && f.state === PLAYER_STATE.GROUND && !f.veh;
      const rig = localPlayer.fpRig;
      rig.setWeapon(f.equipped);
      rig.update(dt, {
        visible,
        state: f.state,
        alive: true,
        moving: f.speed > 0.5,
        sprinting: f.mode === MOVE_MODE.SPRINT,
        isSliding: f.sliding,
        crouching: f.crouch,
        onGround: true,
        aimingZoom: false,
        reloading: false,
        reloadProgress: 0,
        reloadPlan: null,
        isHealing: false,
        healProgress: 0,
        magAmmo: 1
      });
    },
    fire(weapon, suppressed) {
      if (active && visible) localPlayer.fpRig.triggerFire(weapon, suppressed);
    },
    render(renderer) {
      if (active && visible) localPlayer.fpRig.render(renderer);
    },
    stop() {
      if (!active) return;
      active = false;
      dress({ ...localPlayer.avatarInfo, weaponSkins: localPlayer.weaponSkins });
      localPlayer.setEquippedWeaponVisual(localPlayer.equipped, true);
    }
  };
}
