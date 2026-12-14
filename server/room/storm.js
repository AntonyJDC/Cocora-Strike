// server/room/storm.js
// Tormenta: creación, fases de cierre y daño.
// Métodos mezclados en GameRoom.prototype (usan `this` como la sala).

import {
  STORM_PHASES,
  STORM_CLOSED_DPS,
  PLAYER_STATE,
  STORM_STATE
} from '../../shared/mapData.js';

const AIRBORNE = new Set([PLAYER_STATE.PLANE, PLAYER_STATE.SKYDIVING, PLAYER_STATE.PARACHUTING]);

export const stormMethods = {
  createInitialStorm(rng = Math.random) {
    // El mismo generador (sembrado con la semilla de la partida) decide después el centro de cada fase
    this.stormRng = rng;
    const centerX = (rng() - 0.45) * 70;
    const centerZ = (rng() - 0.5) * 70;
    return {
      centerX,
      centerZ,
      startCenterX: centerX,
      startCenterZ: centerZ,
      targetCenterX: centerX,
      targetCenterZ: centerZ,
      radius: 365,
      startRadius: 365,
      targetRadius: STORM_PHASES[0].targetRadius,
      phaseIndex: 0,
      state: STORM_STATE.WAITING,
      timer: STORM_PHASES[0].waitSec,
      dps: STORM_PHASES[0].dps
    };
  },

  /**
   * Elige el centro del siguiente círculo seguro: aleatorio (determinista con la semilla de la partida) pero dentro
   * del círculo actual, de modo que el nuevo círculo (radio targetRadius) quede contenido en el de inicio de fase.
   */
  pickNextStormCenter() {
    const st = this.storm;
    const rng = this.stormRng || Math.random;
    const maxShift = Math.max(0, st.startRadius - st.targetRadius);
    const ang = rng() * Math.PI * 2;
    // sqrt: reparto uniforme en el disco; 0.8 deja margen para que el borde nunca roce el círculo anterior
    const dist = Math.sqrt(rng()) * maxShift * 0.8;
    st.startCenterX = st.centerX;
    st.startCenterZ = st.centerZ;
    st.targetCenterX = st.centerX + Math.cos(ang) * dist;
    st.targetCenterZ = st.centerZ + Math.sin(ang) * dist;
  },

  updateStorm(dt) {
    if (this.practice) return; // partida libre: la zona no se cierra ni daña
    // El reloj de la zona no corre hasta que todos han aterrizado (como en modo Equipos): entre el vuelo y la caída se
    // gastaba casi toda la primera espera. Una vez abajo, volver a abrir el paracaídas no la frena
    if (!this.storm.dropDone) {
      this.storm.dropDone = !Array.from(this.players.values()).some((p) => p.alive && !p.isDummy && AIRBORNE.has(p.state));
      if (!this.storm.dropDone) return;
    }
    const phaseCfg = STORM_PHASES[this.storm.phaseIndex];

    if (phaseCfg) {
      if (this.storm.state === STORM_STATE.WAITING) {
        this.storm.dps = phaseCfg.dps;
        this.storm.timer -= dt;
        if (this.storm.timer <= 0) {
          this.storm.state = STORM_STATE.SHRINKING;
          this.storm.startRadius = this.storm.radius;
          this.storm.targetRadius = phaseCfg.targetRadius;
          this.pickNextStormCenter();
          this.storm.timer = phaseCfg.shrinkSec;
        }
      } else if (this.storm.state === STORM_STATE.SHRINKING) {
        this.storm.dps = phaseCfg.dps;
        this.storm.timer -= dt;
        const progress = Math.min(1, Math.max(0, 1 - this.storm.timer / phaseCfg.shrinkSec));
        this.storm.radius =
          this.storm.startRadius + (this.storm.targetRadius - this.storm.startRadius) * progress;
        // El centro se desplaza a la vez que el radio: el círculo nunca sale del de inicio de la fase
        this.storm.centerX = this.storm.startCenterX + (this.storm.targetCenterX - this.storm.startCenterX) * progress;
        this.storm.centerZ = this.storm.startCenterZ + (this.storm.targetCenterZ - this.storm.startCenterZ) * progress;

        if (this.storm.timer <= 0) {
          this.storm.radius = this.storm.targetRadius;
          this.storm.centerX = this.storm.targetCenterX;
          this.storm.centerZ = this.storm.targetCenterZ;
          this.storm.phaseIndex += 1;
          const nextCfg = STORM_PHASES[this.storm.phaseIndex];
          if (nextCfg) {
            this.storm.state = STORM_STATE.WAITING;
            this.storm.timer = nextCfg.waitSec;
            this.storm.dps = nextCfg.dps;
            this.storm.targetRadius = nextCfg.targetRadius;
          } else {
            this.storm.state = STORM_STATE.CLOSED;
            this.storm.timer = 0;
            this.storm.dps = STORM_CLOSED_DPS;
          }
        }
      }
    } else {
      this.storm.state = STORM_STATE.CLOSED;
      this.storm.radius = 0;
      this.storm.dps = STORM_CLOSED_DPS;
    }

    this.stormDamageAccum += dt;
    while (this.stormDamageAccum >= 1.0) {
      this.stormDamageAccum -= 1.0;
      const dmgPerSec = Math.max(1, Math.round(this.storm.dps));

      for (const p of this.players.values()) {
        if (!p.alive || p.spectating || p.state === PLAYER_STATE.PLANE) continue;
        const distFromSafeCenter = Math.hypot(p.x - this.storm.centerX, p.z - this.storm.centerZ);
        if (distFromSafeCenter > this.storm.radius) {
          this.damagePlayer(p, dmgPerSec, null, 'storm', false);
        }
      }
    }
  }
};
