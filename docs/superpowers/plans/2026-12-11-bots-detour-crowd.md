# Bots con Detour Crowd — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que los bots se muevan con Detour Crowd sobre la malla de navegación en vez de los bigotes, sin zigzag.

**Architecture:** `server/nav/botCrowd.js` (clase `BotCrowd` por malla) da a cada bot una dirección y velocidad; `bots.js` la usa cuando hay malla y no está en el agua; `gameRoom.tick` llama `updateBotCrowd(dt)` tras mover a los jugadores.

**Tech Stack:** `@recast-navigation/core` 0.44 (Crowd), node:test.

**Spec:** `docs/superpowers/specs/2026-12-11-bots-detour-crowd-design.md`

## Global Constraints
- Cebo: posición del agente + velocidad × `CROWD_LEAD_S` (0,3 s).
- Deriva para teletransportar: `CROWD_DRIFT_M` 1 m horizontal, `CROWD_DRIFT_Y` 1,5 m vertical.
- Nuevo objetivo si se movió > `CROWD_RETARGET_M` (1,5 m) o pasó `CROWD_RETARGET_MS` (1600 ms).
- Agente: radio = PLAYER_RADIUS, alto 1,8, maxAcceleration 30, separationWeight 2, collisionQueryRange 3.

## Review Focus
1. Bot empujado lejos de su agente (atropello, explosión): se reubica sin quedarse quieto.
2. Bot que muere, sube a un vehículo o se mete al agua: su agente se quita.
3. Cambio de partida (otra semilla): la multitud vieja se destruye y se crea otra para la malla nueva.
4. Objetivo fuera de la malla (en un tejado o en el agua): el agente va al punto más cercano.
5. Sin malla todavía: los bots se mueven como antes.

---

### Task 1: BotCrowd
**Files:** Create `server/nav/botCrowd.js`; Test `test/botCrowd.test.js`
**Interfaces:** Produces `class BotCrowd { constructor(nav, { maxAgents? }); steer(bot, goal: {x,y,z}, maxSpeed: number, now: number): { yaw: number, speed: number } ; update(dt: number, now: number): void; remove(id: string): void; destroy(): void; size: number }`.
- [ ] Tests primero (malla de prueba de botNav.test.js: suelo 40×40 con una pared en z = 0): rodea la pared y llega a < 1 m del objetivo en < 12 s sin cruzarla y con ≤ 2 zigzags; dos bots de frente no se acercan a menos de 0,6 m; bot desplazado 3 m se reubica y sigue llegando; agente no usado en el tick se quita en `update`.
- [ ] Run → FAIL. Implementar. Run → PASS.

### Task 2: Integración en los bots
**Files:** Modify `server/room/bots.js`, `server/gameRoom.js`; Test `test/botNav.test.js` o el nuevo
- [ ] Test primero: con malla, `updateBot` usa la multitud (el bot tiene agente tras un tick) y en el agua no.
- [ ] Implementar `botCrowdFor(nav)` (una por semilla, destruye la anterior) y `updateBotCrowd(dt, now)`; en `updateBot` usar `steer` cuando hay malla y no está en el agua; salto con la sonda de enfrente.
- [ ] Medir con la simulación de 8 bots × 60 s: zigzag por bot y minuto antes (≈74) y después.
- [ ] Suite completa en tandas, lint, typecheck.
