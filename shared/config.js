// shared/config.js
// Constantes del juego: mundo, jugador, armas, botín, bots, tormenta, caída y paracaídas.
// @ts-check
import { sightLootTypes } from './sights.js';
import { SUPPRESSOR_LOOT } from './suppressor.js';

// ==================== ESTADOS (constantes congeladas) ====================
// Valores en cable idénticos a los strings históricos: cliente, servidor y snapshots siguen siendo compatibles.
// Usar siempre estas constantes en lugar de strings sueltos ('ground', 'skydiving', ...).

/** Estado de alto nivel de un jugador (humano o bot). */
export const PLAYER_STATE = Object.freeze({
  LOBBY: 'lobby',
  PLANE: 'plane',
  SKYDIVING: 'skydiving',
  PARACHUTING: 'parachuting',
  GROUND: 'ground',
  VEHICLE: 'vehicle', // sentado en un vehículo (shared/vehicles.js): conduce o va de pasajero
  SWIMMING: 'swimming',
  DEAD: 'dead',
  SPECTATING: 'spectating'
});

/** Modo de movimiento (anima el avatar y ajusta ruido/velocidad). */
export const MOVE_MODE = Object.freeze({
  IDLE: 'idle',
  STAND: 'stand',
  WALK: 'walk',
  CROUCH_IDLE: 'crouch_idle',
  CROUCH_WALK: 'crouch_walk',
  SPRINT: 'sprint',
  SLIDE: 'slide',
  VAULT: 'vault',
  JUMP: 'jump',
  FALL: 'fall',
  SWIM: 'swim',
  SWIM_FAST: 'swim_fast',
  SWIM_IDLE: 'swim_idle',
  SWIMMING: 'swimming', // legado: lo compara la animación del avatar; la simulación no lo asigna
  SEATED: 'seated',
  WALK_CABIN: 'walk_cabin',
  RAMP_JUMP: 'ramp_jump',
  DEPLOYED: 'deployed', // arrodillado junto a un arma emplazada en el suelo (mortero, tatuco)
  REVIVING: 'reviving', // modo Equipos: arrodillado junto al cuerpo de un aliado, reviviéndolo (solo animación)
  PRONE_IDLE: 'prone_idle', // cuerpo a tierra, quieto
  PRONE_CRAWL: 'prone_crawl', // cuerpo a tierra, arrastrándose
  VEHICLE: 'vehicle', // sentado en un vehículo (conductor o pasajero)
  DIVE: 'dive' // plancha hacia delante desde la carrera (cae cuerpo a tierra)
});

/** ¿Cuerpo a tierra (quieto o arrastrándose)? */
export const isProneMoveMode = (m) => m === MOVE_MODE.PRONE_IDLE || m === MOVE_MODE.PRONE_CRAWL;

/**
 * Armas que se emplazan en el suelo (WEAPONS[id].deploy): con el arma en mano, mantener el clic derecho arrodilla al
 * jugador y planta el arma (setupSec, quieto) y solo entonces puede disparar. 'mortar': apunta a un punto del terreno
 * y dropSec es lo que tarda la granada desde que la suelta en la boca hasta que sale. 'tripod': ametralladora sobre
 * su trípode, tiro directo hacia donde mira.
 */
export const DEPLOY_CONFIG = Object.freeze({
  setupSec: 1.1,
  dropSec: 0.4,
  /** El servidor acepta el disparo con este margen del montaje (los pasos de red pueden ir algo por detrás). */
  serverSetupFraction: 0.6
});

/**
 * Espoleta con seguro de las armas pesadas (tarea 18): la granada, la pipeta, el cohete o el misil no se arma hasta haber
 * recorrido armM metros desde la boca (en línea recta). Si choca antes (un techo, una palma, un muñeco pegado a la boca)
 * es fallida: se quita sin estallar ni dañar (como el PG-7, que se arma a 2,5-5 m). El Javelin se arma después de su
 * lanzamiento suave (~4 m) y antes de su alcance mínimo de fijado.
 */
export const ARMING_CONFIG = Object.freeze({
  mortar: Object.freeze({ armM: 4.5 }),
  tatuco: Object.freeze({ armM: 4 }),
  rocket: Object.freeze({ armM: 5 }),
  javelin: Object.freeze({ armM: 8 })
});

/** Fase de la sala de juego en el servidor. */
export const GAME_PHASE = Object.freeze({
  LOBBY: 'lobby',
  PLAYING: 'playing',
  ENDED: 'ended'
});

/** Estado del cierre de la tormenta. */
export const STORM_STATE = Object.freeze({
  WAITING: 'waiting',
  SHRINKING: 'shrinking',
  CLOSED: 'closed'
});

/** Estado de IA de la fauna. */
export const WILDLIFE_STATE = Object.freeze({
  PEACEFUL: 'peaceful',
  HOSTILE: 'hostile',
  FLEEING: 'fleeing'
});

export const CELL_SIZE = 2.0;
export const GRID_SIZE = 320; // 320 x 2m = 640 x 640 metros reales (-320m a +320m)
export const WORLD_SIZE = GRID_SIZE * CELL_SIZE;
export const WORLD_HALF = WORLD_SIZE / 2; // 320m
// Superficie elevada del Río Quindío y su Desembocadura Andina, integrada a nivel natural del valle
// (apenas ~1.0m - 1.6m por debajo de las praderas ribereñas, eliminando el efecto de cañón profundo).
export const WATER_LEVEL = 12.4;
export const RIVER_CENTER_DEPTH = 2.55; // profundidad en el centro del cauce
export const RIVER_FORD_DEPTH = 0.72; // vados: se cruzan caminando

// Laguna / Desembocadura Andina Nadable en el tramo sur del valle (lejos de casas y puentes)
export const LAGOON_CONFIG = {
  mouthStartZ: 194.0, // ensanchamiento progresivo al sur del último puente de piedra (bSouth en z = 186)
  centerZ: 252.0,     // centro de la cuenca abierta del sur
  endZ: 296.0,        // ribera sur natural antes del anfiteatro montañoso
  radiusX: 43.0,      // semieje transversal (~86m de espejo de agua)
  radiusZ: 39.0,      // semieje longitudinal (~78m)
  maxDepth: 3.45      // profundidad máxima continua en el corazón de la laguna (> 1.25m)
};

// Nado y ahogamiento
export const SWIM_CONFIG = {
  swimDepth: 1.25, // umbral exacto de pecho (waterLevel - groundHeight > 1.25m activa swimming)
  wadeSpeedMult: 0.68, // velocidad al vadear en orillas someras
  floatDepth: 1.24, // al nadar, los pies quedan a esta profundidad (cabeza y cuello fuera, hombros a ras)
  swimSpeed: 3.4,
  swimSprintSpeed: 4.8,
  maxBreath: 100,
  // El aliento se gasta solo con la cabeza bajo el agua (isHeadUnderwater: los ojos bajo la superficie)
  drainPerSec: 4.0, // ~25 s sumergido
  sprintDrainPerSec: 7.0, // ~14 s sumergido nadando rápido (Shift)
  regenPerSec: 25, // con la cabeza fuera se recupera en ~4 s
  // Bucear: manteniendo agacharse (C o Ctrl) nadando, se baja hasta el lecho o hasta maxDiveDepth bajo la flotación;
  // al soltar se vuelve a la superficie
  maxDiveDepth: 2.0,
  diveSpeed: 1.5, // m/s hacia abajo
  surfaceSpeed: 1.8, // m/s hacia arriba al soltar
  drownDps: 10 // daño por segundo con el aliento agotado
};
export const DEFAULT_MAP_SEED = 202699;

// Proporciones humanas reales (Personaje = 1.80 metros)
export const PLAYER_RADIUS = 0.38;
export const PLAYER_HEIGHT = 1.80;
export const PLAYER_CROUCH_HEIGHT = 1.15;
export const PLAYER_SLIDE_HEIGHT = 0.95;
export const PLAYER_EYE_HEIGHT = 1.64;
export const PLAYER_CROUCH_EYE_HEIGHT = 1.02;
export const PLAYER_SLIDE_EYE_HEIGHT = 0.85;
// Cuerpo a tierra: cápsula baja (pasa bajo obstáculos de 0.6 m) y ojos a ras de la hierba
export const PLAYER_PRONE_HEIGHT = 0.6;
export const PLAYER_PRONE_EYE_HEIGHT = 0.42;

export const SURFACE = {
  GRASS_VALLEY: 0,
  GRASS_MOUNTAIN: 1,
  COFFEE_TERRACE: 2,
  DIRT_TRAIL: 3,
  ROCK_CLIFF: 4,
  RIVER_SAND: 5,
  RIVER_BED: 6,
   TOWN_COBBLESTONE: 7,
  LUMBER_EARTH: 8,
  RUINS_STONE: 9,
  CAVE_ROCK: 10,
  SCORCHED_EARTH: 11
};

export const BLOCK = {
  AIR: 0,
  GRASS_VALLEY: 1,
  WATER: 5
};

// Arsenal táctico: 7 armas de fuego, 6 armas pesadas, la ranura de explosivos lanzables y el machete de respaldo inicial.
// El personaje lleva una de cada grupo (shared/weaponGroups.js): tecla 1 machete, 2 una mano, 3 dos manos / pesada, 4 bombas.
// El `slot` de cada arma es esa tecla (la barra del HUD; los bots cambian a la de ranura mayor al recoger).
export const FIREARM_SLOTS = ['pistol', 'revolver', 'shotgun', 'smg', 'assault_rifle', 'rifle', 'sniper'];
export const HEAVY_WEAPON_IDS = ['lmg_m60', 'hmg_m2', 'rocket_launcher', 'javelin', 'mortar_60mm', 'tatuco'];
export const THROWABLE_WEAPON_ID = 'throwable';
export const WEAPON_SLOTS = [...FIREARM_SLOTS, ...HEAVY_WEAPON_IDS, THROWABLE_WEAPON_ID];

export const WEAPONS = {
  fists: {
    id: 'fists',
    slot: 1,
    name: 'Machete Cafetero',
    magSize: 0,
    fireRateMs: 420,
    damage: 28,
    headshotMult: 1.3,
    reloadMs: 0,
    range: 2.7,
    spread: 0.02,
    pellets: 1,
    recoil: 0.015,
    adsFov: 68,
    moveSpeedMult: 1.04,
    auto: false
  },
  pistol: {
    id: 'pistol',
    slot: 2,
    name: 'Pistola Makarov PM',
    magSize: 15,
    startAmmo: 30,
    fireRateMs: 210,
    damage: 28,
    headshotMult: 1.6,
    reloadMs: 1050,
    range: 115,
    spread: 0.010,
    pellets: 1,
    recoil: 0.015,
    adsFov: 58,
    moveSpeedMult: 1.02,
    auto: false
  },
  revolver: {
    id: 'revolver',
    slot: 2,
    name: 'Revólver .357 Magnum',
    magSize: 6,
    startAmmo: 18,
    fireRateMs: 430,
    damage: 36,
    headshotMult: 1.85,
    reloadMs: 1680,
    range: 145,
    spread: 0.006,
    pellets: 1,
    recoil: 0.038,
    adsFov: 54,
    moveSpeedMult: 1.01,
    auto: false
  },
  shotgun: {
    id: 'shotgun',
    slot: 3,
    name: 'Escopeta de Corredera 870',
    magSize: 6,
    startAmmo: 18,
    fireRateMs: 780,
    damage: 13, // 8 perdigones x 13 = hasta 104 de daño a corta distancia
    headshotMult: 1.35,
    reloadMs: 1950,
    range: 42,
    spread: 0.076,
    pellets: 8,
    recoil: 0.046,
    adsFov: 60,
    moveSpeedMult: 0.98,
    auto: false
  },
  smg: {
    id: 'smg',
    slot: 3,
    name: 'Subfusil HK MP5',
    magSize: 32,
    startAmmo: 64,
    fireRateMs: 75,
    damage: 15,
    headshotMult: 1.45,
    reloadMs: 1320,
    range: 95,
    spread: 0.026,
    pellets: 1,
    recoil: 0.010,
    adsFov: 58,
    moveSpeedMult: 1.06,
    auto: true
  },
  assault_rifle: {
    id: 'assault_rifle',
    slot: 3,
    name: 'Carabina M4A1',
    magSize: 30,
    startAmmo: 60,
    fireRateMs: 100,
    damage: 17,
    headshotMult: 1.6,
    reloadMs: 1560,
    range: 265,
    spread: 0.0095,
    pellets: 1,
    recoil: 0.014,
    adsFov: 46,
    moveSpeedMult: 0.98,
    auto: true
  },
  rifle: {
    id: 'rifle',
    slot: 3,
    name: 'Fusil AK-47',
    magSize: 30,
    startAmmo: 60,
    fireRateMs: 135,
    damage: 22,
    headshotMult: 1.55,
    reloadMs: 1720,
    range: 250,
    spread: 0.013,
    pellets: 1,
    recoil: 0.018,
    adsFov: 48,
    moveSpeedMult: 0.97,
    auto: true
  },
  sniper: {
    id: 'sniper',
    slot: 3,
    name: 'Francotirador AWM .338',
    magSize: 5,
    startAmmo: 15,
    fireRateMs: 1150,
    damage: 76,
    headshotMult: 2.0, // 152 daño crítico en la cabeza
    reloadMs: 2250,
    range: 540,
    spread: 0.0015,
    pellets: 1,
    recoil: 0.065,
    adsFov: 22, // Zoom óptico exclusivo de mira telescópica
    moveSpeedMult: 0.93,
    auto: false
  },

  // ---- Armas pesadas (tecla 3, con las de dos manos). Las ametralladoras disparan como las demás; las de `projectile` lanzan un
  // proyectil que explota (ver EXPLOSIVES). `ownReserve`: su munición no sale de la reserva común sino de la propia.
  lmg_m60: {
    id: 'lmg_m60',
    slot: 3,
    name: 'Ametralladora M249',
    magSize: 100,
    startAmmo: 100,
    fireRateMs: 92,
    damage: 15,
    headshotMult: 1.5,
    reloadMs: 4200,
    range: 260,
    spread: 0.022,
    pellets: 1,
    recoil: 0.012,
    adsFov: 50,
    moveSpeedMult: 0.84,
    auto: true
  },
  hmg_m2: {
    id: 'hmg_m2',
    slot: 3,
    name: 'Ametralladora M2 .50',
    deploy: 'tripod', // solo se dispara emplazada sobre su trípode
    magSize: 50,
    startAmmo: 50,
    fireRateMs: 150,
    damage: 25,
    headshotMult: 1.5,
    reloadMs: 5200,
    range: 340,
    spread: 0.028,
    pellets: 1,
    recoil: 0.03,
    adsFov: 50,
    moveSpeedMult: 0.72,
    auto: true
  },
  rocket_launcher: {
    id: 'rocket_launcher',
    slot: 3,
    name: 'Lanzacohetes RPG-7',
    magSize: 1,
    startAmmo: 3,
    ownReserve: true,
    projectile: 'rocket',
    fireRateMs: 1200,
    damage: 0,
    headshotMult: 1,
    reloadMs: 2600,
    range: 220,
    spread: 0.004,
    pellets: 1,
    recoil: 0.09,
    adsFov: 50,
    moveSpeedMult: 0.86,
    auto: false
  },
  // Lanzamisiles guiado (como el Javelin / JOKR de CoD): no se dispara sin fijar antes el blanco apuntando
  // (lockOn, client/js/player/javelinLock.js); el misil sube y cae desde arriba sobre el punto o el jugador fijado
  javelin: {
    id: 'javelin',
    slot: 3,
    name: 'Lanzamisiles Javelin',
    magSize: 1,
    startAmmo: 2,
    ownReserve: true,
    projectile: 'javelin',
    lockOn: true,
    minRange: 18,
    fireRateMs: 2000,
    damage: 0,
    headshotMult: 1,
    reloadMs: 3400,
    range: 320,
    spread: 0,
    pellets: 1,
    recoil: 0.06,
    adsFov: 30,
    moveSpeedMult: 0.8,
    auto: false
  },
  mortar_60mm: {
    id: 'mortar_60mm',
    slot: 3,
    name: 'Mortero 60 mm',
    magSize: 1,
    startAmmo: 4,
    ownReserve: true,
    projectile: 'mortar',
    deploy: 'mortar', // tiro parabólico a un punto del terreno
    minRange: 15,
    fireRateMs: 1500,
    damage: 0,
    headshotMult: 1,
    reloadMs: 2400,
    range: 170,
    spread: 0,
    pellets: 1,
    recoil: 0.07,
    adsFov: 56,
    moveSpeedMult: 0.8,
    auto: false
  },
  tatuco: {
    id: 'tatuco',
    slot: 3,
    name: 'Tatuco (mortero artesanal)',
    magSize: 1,
    startAmmo: 3,
    ownReserve: true,
    projectile: 'tatuco',
    deploy: 'mortar',
    minRange: 10,
    fireRateMs: 1600,
    damage: 0,
    headshotMult: 1,
    reloadMs: 2800,
    range: 130,
    spread: 0,
    pellets: 1,
    recoil: 0.07,
    adsFov: 58,
    moveSpeedMult: 0.85,
    auto: false
  },

  // ---- Explosivos lanzables (tecla 4). Una sola ranura: el tipo en mano es la "apariencia" elegida de la ranura
  // (weaponSkins.throwable) y la cantidad de cada tipo vive en el inventario `throwables` del jugador.
  throwable: {
    id: 'throwable',
    slot: 4,
    name: 'Explosivo lanzable',
    magSize: 0,
    throwable: true,
    fireRateMs: 900,
    damage: 0,
    headshotMult: 1,
    reloadMs: 0,
    range: 40,
    spread: 0,
    pellets: 1,
    recoil: 0.02,
    adsFov: 70,
    moveSpeedMult: 1.0,
    auto: false
  }
};

// ==================== BALANCE POR CLASE: DAÑO, BALÍSTICA, CAÍDA DE DAÑO Y RETROCESO ====================
// TTK en el cuerpo a corta distancia (100 PV, sin casco): (balas necesarias - 1) x cadencia.
// («cuerpo» es el pecho; estómago x1.1, brazos x0.9 y piernas x0.75: shared/hitbox.js)
//
//   arma             daño  cadencia  balas  TTK cuerpo   cabeza (balas)
//   pistola 9mm       28    210 ms     4     630 ms      1.6x = 44  (3)
//   revólver .357     36    430 ms     3     860 ms      1.85x = 66 (2)
//   subfusil MP5      15     75 ms     7     450 ms      1.45x = 21 (5)
//   M4A1 (asalto)     17    100 ms     6     500 ms      1.6x = 27  (4)
//   AK-47 (fusil)     22    135 ms     5     540 ms      1.55x = 34 (3)  pega más fuerte y es más lento
//   M249 (LMG)        15     92 ms     7     552 ms      1.5x = 22  (5)
//   M2 .50 (HMG)      25    150 ms     4     450 ms      1.5x = 37  (3)  solo emplazada
//   francotirador     76   1150 ms     2    1150 ms      2.0x = 152 (1)  cabeza = baja de un tiro
//   escopeta 12G   8 x 13    780 ms   1-2    0-780 ms     (104 a quemarropa; cae muy rápido con la distancia)
//
// muzzleVelocity (m/s) y bulletGravity (m/s²): la bala sigue una parábola (shared/ballistics.js). zeroRange es la
// distancia a la que la mira "cruza" la trayectoria: más cerca la bala va casi recta, más lejos cae.
// falloffStart/falloffEnd/minDamageMult: el daño baja linealmente de 1x a minDamageMult entre ambas distancias.
export const BALLISTICS_CONFIG = {
  gravityScale: 2.0, // la gravedad real (9.81) se duplica para que la caída se note a las distancias de este mapa
  minSegments: 3,
  maxSegments: 12,
  segmentLengthM: 40 // un tramo del rayo cada ~40 m de alcance
};

// Retroceso por arma. Ángulos en radianes por disparo (la cámara sube `vertical`):
//   vertical        patada vertical de cada bala
//   horizontalBias  deriva lateral media (+ derecha, - izquierda) como fracción de `vertical`
//   horizontalRandom  dispersión lateral aleatoria (fracción de `vertical`)
//   firstShotMult   multiplicador del primer disparo de una ráfaga
//   climb           ganancia por bala consecutiva (la ráfaga "trepa"); tope en climbCap balas
//   recovery        multiplicador de la velocidad de retorno al centro (1 = WEAPON_FEEL_CONFIG.recoilReturnOmega)
//   maxPitch        tope acumulado de la patada vertical
//   adsMult / crouchMult  reducción al apuntar / agachado
export const RECOIL_PATTERNS = {
  pistol: { vertical: 0.0205, horizontalBias: 0.05, horizontalRandom: 0.3, firstShotMult: 1.0, climb: 0.02, climbCap: 5, recovery: 1.35, maxPitch: 0.14, adsMult: 0.7, crouchMult: 0.82 },
  revolver: { vertical: 0.046, horizontalBias: 0.12, horizontalRandom: 0.25, firstShotMult: 1.0, climb: 0, climbCap: 1, recovery: 0.95, maxPitch: 0.16, adsMult: 0.72, crouchMult: 0.85 },
  shotgun: { vertical: 0.052, horizontalBias: 0, horizontalRandom: 0.2, firstShotMult: 1.0, climb: 0, climbCap: 1, recovery: 0.85, maxPitch: 0.16, adsMult: 0.75, crouchMult: 0.85 },
  smg: { vertical: 0.0074, horizontalBias: 0, horizontalRandom: 1.1, firstShotMult: 1.0, climb: 0.025, climbCap: 10, recovery: 1.2, maxPitch: 0.1, adsMult: 0.62, crouchMult: 0.78 },
  assault_rifle: { vertical: 0.0112, horizontalBias: 0.12, horizontalRandom: 0.4, firstShotMult: 1.2, climb: 0.05, climbCap: 10, recovery: 1.0, maxPitch: 0.16, adsMult: 0.6, crouchMult: 0.8 },
  rifle: { vertical: 0.0175, horizontalBias: 0.5, horizontalRandom: 0.35, firstShotMult: 1.3, climb: 0.07, climbCap: 10, recovery: 0.9, maxPitch: 0.2, adsMult: 0.65, crouchMult: 0.82 },
  sniper: { vertical: 0.075, horizontalBias: 0.05, horizontalRandom: 0.1, firstShotMult: 1.0, climb: 0, climbCap: 1, recovery: 0.7, maxPitch: 0.2, adsMult: 0.55, crouchMult: 0.8 },
  lmg_m60: { vertical: 0.0135, horizontalBias: 0.25, horizontalRandom: 0.5, firstShotMult: 1.1, climb: 0.1, climbCap: 14, recovery: 0.6, maxPitch: 0.24, adsMult: 0.7, crouchMult: 0.85 },
  hmg_m2: { vertical: 0.024, horizontalBias: 0.15, horizontalRandom: 0.4, firstShotMult: 1.0, climb: 0.12, climbCap: 12, recovery: 0.55, maxPitch: 0.26, adsMult: 0.8, crouchMult: 1.0 }
};

const WEAPON_BALLISTICS = {
  pistol: { muzzleVelocity: 360, bulletGravity: 9.81, zeroRange: 25, falloffStart: 25, falloffEnd: 70, minDamageMult: 0.65 },
  revolver: { muzzleVelocity: 430, bulletGravity: 9.81, zeroRange: 35, falloffStart: 30, falloffEnd: 90, minDamageMult: 0.7 },
  shotgun: { muzzleVelocity: 400, bulletGravity: 9.81, zeroRange: 20, falloffStart: 8, falloffEnd: 30, minDamageMult: 0.25 },
  smg: { muzzleVelocity: 400, bulletGravity: 9.81, zeroRange: 30, falloffStart: 20, falloffEnd: 60, minDamageMult: 0.6 },
  assault_rifle: { muzzleVelocity: 880, bulletGravity: 9.81, zeroRange: 100, falloffStart: 60, falloffEnd: 200, minDamageMult: 0.78 },
  rifle: { muzzleVelocity: 715, bulletGravity: 9.81, zeroRange: 100, falloffStart: 55, falloffEnd: 190, minDamageMult: 0.75 },
  sniper: { muzzleVelocity: 900, bulletGravity: 9.81, zeroRange: 200, falloffStart: 0, falloffEnd: 540, minDamageMult: 1 },
  lmg_m60: { muzzleVelocity: 850, bulletGravity: 9.81, zeroRange: 120, falloffStart: 50, falloffEnd: 180, minDamageMult: 0.7 },
  hmg_m2: { muzzleVelocity: 890, bulletGravity: 9.81, zeroRange: 150, falloffStart: 80, falloffEnd: 280, minDamageMult: 0.8 }
};
for (const [id, extra] of Object.entries(WEAPON_BALLISTICS)) Object.assign(WEAPONS[id], extra, { recoilPattern: RECOIL_PATTERNS[id] });

// Comportamiento de cada explosivo. Las claves de los lanzables son los ids de variante de la ranura `throwable`
// (shared/weaponVariants.js); `rocket`, `mortar` y `tatuco` son los proyectiles de las armas pesadas.
// kind: frag (explota y daña), stun (aturde), smoke (nube que tapa la visión), fire (fuego en el suelo),
//       mine (se planta y explota al pasar alguien).
export const EXPLOSIVE_GRAVITY = 16;

/**
 * Daño de los explosivos y del fuego al entorno y a los jugadores:
 * - Las puertas son de madera: una explosión a menos de radio x doorRadiusMult las daña con el daño de la
 *   explosión x doorDamageMult (una granada a ~5 m ya tumba una puerta de 90 de vida).
 * - Quien pisa el fuego queda ardiendo burnMs al salir (burnDps por segundo); el fuego quema las puertas que toca.
 */
export const BLAST_ENV_CONFIG = {
  doorRadiusMult: 1.25,
  doorDamageMult: 2.2,
  burnMs: 2500,
  burnDps: 6,
  fireDoorDps: 22
}; // m/s²: algo menos que el salto (22) para que el arco se lea bien
// vehicleDamage: lo que le hace a un vehículo un impacto directo (baja con la distancia, como `damage`); sin él, `damage` por el
// explosiveMult del vehículo. Con las vidas de shared/vehicles.js: el Javelin destruye de uno cualquiera menos el tanque (dos);
// el RPG, moto y buggy de uno, Hummer y helicópteros de dos, camión de tres y tanque de cinco.
export const EXPLOSIVES = {
  'v2:granada-fragmentacion': { kind: 'frag', fuseMs: 3000, radius: 6.5, damage: 110, throwSpeed: 19, maxCarry: 4, bounce: true },
  'v2:granada-aturdidora': { kind: 'stun', fuseMs: 1800, radius: 10, damage: 0, stunMs: 3200, throwSpeed: 19, maxCarry: 3, bounce: true },
  'v2:granada-humo': { kind: 'smoke', fuseMs: 1500, radius: 7.5, damage: 0, durationMs: 16000, throwSpeed: 18, maxCarry: 3, bounce: true },
  'v2:bomba-tubo': { kind: 'frag', fuseMs: 5000, radius: 7.5, damage: 125, throwSpeed: 15, maxCarry: 2, bounce: true },
  // C4 (tarea 17): se pega donde se pone (a placeReach m del ojo) o donde cae al lanzarlo suave, y no tiene mecha: lo
  // detona su dueño con el detonador (server/room/placedExplosives.js). maxPlanted: cuántos pegados a la vez; botFuseMs:
  // los bots no llevan detonador y el suyo estalla solo ese tiempo después de lanzarlo
  'v2:bomba-mochila': { kind: 'frag', place: 'c4', remote: true, radius: 9, damage: 165, vehicleDamage: 1600, throwSpeed: 8, placeReach: 2.3, maxCarry: 2, maxPlanted: 3, bounce: false, botFuseMs: 2500 },
  'v2:molotov': { kind: 'fire', fuseMs: 6000, radius: 4, damage: 0, dps: 14, durationMs: 7000, throwSpeed: 17, maxCarry: 3, impact: true },
  // Claymore M18A1 (tarea 17): se planta (no se lanza) en el suelo delante del jugador mirando hacia donde mira; armada
  // (armMs) tiende un sensor de sensorLen m desde su emisor (sensorHeight m sobre el suelo) y estalla cuando un
  // enemigo lo cruza. Daño dirigido: cono de coneDeg hacia delante hasta radius y un rebufo de backDamage a backRadius
  'glb:landmine': { kind: 'mine', place: 'claymore', fuseMs: 0, radius: 6, damage: 135, vehicleDamage: 450, coneDeg: 60, backRadius: 1.5, backDamage: 40, armMs: 1500, sensorLen: 3.5, sensorHeight: 0.17, maxCarry: 2, maxPlanted: 2 },
  rocket: { kind: 'frag', fuseMs: 6000, radius: 5.5, damage: 130, vehicleDamage: 1000, speed: 58, gravity: 1.5, impact: true },
  // Armas del Halcón MQ-X (shared/drones.js): guiadas por láser hasta el punto marcado (picada del Javelin)
  uav_missile: { kind: 'frag', fuseMs: 15000, radius: 6.5, damage: 150, vehicleDamage: 1500, speed: 85, impact: true, guided: true },
  uav_gbu12: { kind: 'frag', fuseMs: 15000, radius: 9.5, damage: 210, vehicleDamage: 2600, speed: 55, impact: true, guided: true },
  // BT-500 «Trueno» (termobárica): arrasa el área (radio 16 m) y rompe todo lo que alcanza la onda
  uav_bt500: { kind: 'frag', fuseMs: 15000, radius: 16, damage: 260, vehicleDamage: 5200, speed: 45, impact: true, guided: true },
  // Misil del Javelin: guiado en ataque desde arriba (sube apexHeight sobre el blanco y cae en picada)
  javelin: { kind: 'frag', fuseMs: 16000, radius: 8, damage: 160, vehicleDamage: 3000, speed: 44, impact: true, guided: true, apexHeight: 42 },
  mortar: { kind: 'frag', fuseMs: 12000, radius: 7, damage: 115, impact: true, lob: true, launchAngleDeg: 62 },
  tatuco: { kind: 'frag', fuseMs: 12000, radius: 6, damage: 95, impact: true, lob: true, launchAngleDeg: 55, inaccuracy: 0.06 },
  // Armas de los vehículos (shared/vehicleWeapons.js): obús del tanque, misil del camión y cohete del Little Bird
  tank_shell: { kind: 'frag', fuseMs: 6000, radius: 7, damage: 175, vehicleDamage: 1700, speed: 170, gravity: 4, impact: true },
  veh_missile: { kind: 'frag', fuseMs: 10000, radius: 9, damage: 200, vehicleDamage: 1700, speed: 75, gravity: 0.4, impact: true },
  heli_rocket: { kind: 'frag', fuseMs: 6000, radius: 5, damage: 105, vehicleDamage: 300, speed: 95, gravity: 1, impact: true }
};

export const LOOT_TYPES = {
  pistol: { id: 'pistol', label: 'Pistola Makarov PM', color: '#38bdf8', pickupRadius: 1.65, autoPickup: false },
  revolver: { id: 'revolver', label: 'Revólver .357 Magnum', color: '#e2e8f0', pickupRadius: 1.68, autoPickup: false },
  shotgun: { id: 'shotgun', label: 'Escopeta de Corredera 870', color: '#fb923c', pickupRadius: 1.75, autoPickup: false },
  smg: { id: 'smg', label: 'Subfusil HK MP5', color: '#a855f7', pickupRadius: 1.7, autoPickup: false },
  assault_rifle: { id: 'assault_rifle', label: 'Carabina M4A1', color: '#10b981', pickupRadius: 1.75, autoPickup: false },
  rifle: { id: 'rifle', label: 'Fusil AK-47', color: '#f59e0b', pickupRadius: 1.75, autoPickup: false },
  sniper: { id: 'sniper', label: 'Francotirador AWM .338', color: '#ef4444', pickupRadius: 1.8, autoPickup: false },
  lmg_m60: { id: 'lmg_m60', label: 'Ametralladora M249', color: '#94a3b8', pickupRadius: 1.9, autoPickup: false },
  hmg_m2: { id: 'hmg_m2', label: 'Ametralladora M2 .50', color: '#64748b', pickupRadius: 2.0, autoPickup: false },
  rocket_launcher: { id: 'rocket_launcher', label: 'Lanzacohetes RPG-7', color: '#dc2626', pickupRadius: 1.9, autoPickup: false },
  javelin: { id: 'javelin', label: 'Lanzamisiles Javelin', color: '#b91c1c', pickupRadius: 1.9, autoPickup: false },
  mortar_60mm: { id: 'mortar_60mm', label: 'Mortero 60 mm', color: '#78716c', pickupRadius: 1.9, autoPickup: false },
  tatuco: { id: 'tatuco', label: 'Tatuco (mortero artesanal)', color: '#a16207', pickupRadius: 1.9, autoPickup: false },
  // Explosivo lanzable y arma blanca: el modelo y el nombre concretos van en `variant` del objeto de botín
  throwable: { id: 'throwable', label: 'Explosivo', color: '#f97316', pickupRadius: 1.75, autoPickup: true },
  melee: { id: 'melee', label: 'Arma blanca', color: '#fde68a', pickupRadius: 1.65, autoPickup: false },
  ammo: { id: 'ammo', label: 'Caja de Munición (+36)', color: '#84cc16', amount: 36, pickupRadius: 1.75, autoPickup: true },
  medkit: { id: 'medkit', label: 'Botiquín (+50 HP)', color: '#f43f5e', heal: 50, pickupRadius: 1.75, autoPickup: true },
  bandage: { id: 'bandage', label: 'Vendas Rápidas (+20 HP)', color: '#2dd4bf', heal: 20, pickupRadius: 1.7, autoPickup: true },
  // Chaleco antibalas: deja el blindaje al 100 % (cubre balas al cuerpo, no a la cabeza; ver shared/armor.js)
  armor: { id: 'armor', label: 'Blindaje (100 %)', color: '#9ca3af', pickupRadius: 1.8, autoPickup: true },
  // Escudo antidisturbios (shared/shield.js): levantado con pistola o machete, a la espalda con las demás
  shield: { id: 'shield', label: 'Escudo antidisturbios', color: '#60a5fa', pickupRadius: 1.9, autoPickup: true },
  // Caja militar con inventario (shared/crate.js): se abre con E y se saquea desde un panel
  crate: { id: 'crate', label: 'Caja militar', color: '#a3e635', pickupRadius: 2.4, autoPickup: false },
  // Regalo (evento de Navidad): trae varios objetos del botín; se abre con E y caen dispersos alrededor (ver
  // server/room/loot.js openGift). Los bots lo abren al llegar.
  gift: { id: 'gift', label: 'Regalo', color: '#fbbf24', pickupRadius: 2.2, autoPickup: false },
  // Drones (shared/drones.js): salen de los regalos del árbol de Navidad; se activan con J (Atlas) y K (Halcón)
  drone_atlas: { id: 'drone_atlas', label: 'Dron Atlas X1', color: '#38bdf8', pickupRadius: 2.0, autoPickup: false },
  drone_halcon: { id: 'drone_halcon', label: 'Halcón MQ-X (mando)', color: '#f43f5e', pickupRadius: 2.0, autoPickup: false },
  // Miras (accesorios): sight_red_dot, sight_holo, sight_x2_5, sight_x3, sight_x4, sight_night (ver shared/sights.js)
  ...sightLootTypes(),
  // Silenciador (accesorio, ver shared/suppressor.js)
  suppressor: SUPPRESSOR_LOOT
};

export const BOT_DIFFICULTIES = {
  easy: {
    id: 'easy',
    label: 'Fácil',
    reactionMs: 1500,
    spreadMult: 3.4,
    damageMult: 0.55,
    fireChance: 0.09,
    burstPauseMs: 1150,
    visionRange: 72,
    grenadeCooldownMs: 0 // los bots fáciles no lanzan granadas
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    reactionMs: 720,
    spreadMult: 1.75,
    damageMult: 0.82,
    fireChance: 0.21,
    burstPauseMs: 520,
    visionRange: 105,
    grenadeCooldownMs: 16000
  },
  hard: {
    id: 'hard',
    label: 'Difícil',
    reactionMs: 260,
    spreadMult: 0.92,
    damageMult: 1.0,
    fireChance: 0.36,
    burstPauseMs: 180,
    visionRange: 145,
    grenadeCooldownMs: 9000
  }
};

export const STORM_PHASES = [
  { waitSec: 28, shrinkSec: 32, targetRadius: 245, dps: 1 },
  { waitSec: 18, shrinkSec: 26, targetRadius: 160, dps: 2 },
  { waitSec: 15, shrinkSec: 22, targetRadius: 92, dps: 5 },
  { waitSec: 12, shrinkSec: 18, targetRadius: 38, dps: 8 },
  { waitSec: 10, shrinkSec: 16, targetRadius: 0, dps: 10 }
];
export const STORM_CLOSED_DPS = 12;

export const FALL_DAMAGE_CONFIG = {
  safeFallHeight: 4.5,    // <= 4.5m sin daño: saltar de un segundo piso, un muro o un barranco bajo no quita vida
  severeFallHeight: 16.0, // Entre 4.5m y 16.0m daño progresivo de 5 a 50 HP; > 16.0m es 100 HP letal
  minFallDamage: 5,
  maxProgressiveDamage: 50,
  lethalDamage: 100
};

/**
 * Daño por caída según la distancia caída: 0 bajo la altura segura, progresivo hasta la severa y letal por encima.
 * @param {number} fallDistance metros caídos desde el punto más alto
 * @param {typeof FALL_DAMAGE_CONFIG} [cfg]
 * @returns {number} puntos de vida a restar (entero)
 */
export function computeFallDamage(fallDistance, cfg = FALL_DAMAGE_CONFIG) {
  if (!Number.isFinite(fallDistance) || fallDistance <= cfg.safeFallHeight) return 0;
  if (fallDistance > cfg.severeFallHeight) return cfg.lethalDamage;
  const span = Math.max(0.1, cfg.severeFallHeight - cfg.safeFallHeight);
  const t = Math.max(0, Math.min(1, (fallDistance - cfg.safeFallHeight) / span));
  const raw = cfg.minFallDamage + (cfg.maxProgressiveDamage - cfg.minFallDamage) * t;
  return Math.min(cfg.maxProgressiveDamage, Math.max(cfg.minFallDamage, Math.round(raw)));
}

export const HEAL_CONFIG = {
  durationMs: 2000,    // respaldo (objeto desconocido); cada objeto tiene la suya en durationByItem
  // Canalizado por objeto (ms): la venda da sus vueltas y el botiquín se abre, se pincha y se cierra sin prisa
  durationByItem: Object.freeze({ bandage: 3000, medkit: 4000 }),
  moveSpeedMult: 0.45  // Velocidad reducida durante el vendaje (toda la curación)
};

/**
 * Lo que dura curarse con `item` ('bandage' | 'medkit'; ms). El servidor la usa para healingUntil y la envía en
 * HEAL_STARTED; el cliente, para los avatares de los demás y como respaldo.
 * @param {string | null | undefined} item
 * @returns {number}
 */
export function healDurationMs(item) {
  const byItem = /** @type {Record<string, number>} */ (HEAL_CONFIG.durationByItem);
  return (item && byItem[item]) || HEAL_CONFIG.durationMs || 2000;
}

export const SLIDE_CONFIG = {
  durationSec: 0.9,
  cooldownSec: 1.5,
  initialSpeed: 12.6,
  minEndSpeed: 4.8,
  frictionDecay: 7.5,
  downhillBoostFactor: 12.0
};

// Paso fijo compartido (60 Hz) y bitmask de botones para simulación determinista cliente/servidor
export const SIM_TICK_RATE = 60;
export const SIM_DT = 1 / SIM_TICK_RATE;

export const PLAYER_INPUT_BUTTONS = {
  JUMP: 1 << 0,
  SPRINT: 1 << 1,
  CROUCH: 1 << 2,
  SLIDE: 1 << 3,
  ADS: 1 << 4,
  PARACHUTE: 1 << 5,
  PRONE: 1 << 6
};

// ==================== FASE 2: CINEMÁTICA Y SENSACIÓN DE MOVIMIENTO (GAME FEEL) ====================

export const MOVEMENT_CONFIG = {
  // Velocidades objetivo base en suelo (m/s) — idénticas al balance original
  walkSpeed: 5.5,
  sprintSpeed: 8.2,
  crouchSpeed: 3.4,
  proneSpeed: 1.15,           // arrastrándose cuerpo a tierra
  proneTransitionSec: 0.45,   // tirarse al suelo o levantarse: sin avanzar mientras dura
  jumpVelocity: 7.6,
  gravity: 22.0,

  // Aceleración y fricción progresivas (suelo y aire)
  groundAccel: 76.0,          // m/s²: respuesta ágil alcanzando tope exacto sin tirón instantáneo
  groundFriction: 8.5,        // 1/s: desaceleración limpia al soltar teclas o cambiar dirección
  stopSpeed: 1.4,             // m/s: umbral bajo el cual la fricción detiene por completo
  airAccel: 18.0,             // m/s²: control aéreo limitado conservando el impulso horizontal
  airFriction: 0.35,          // 1/s: arrastre horizontal mínimo en el aire
  maxAirWishSpeed: 6.2,       // m/s: tope de velocidad alcanzable solo por redirección aérea

  // Asistencias de salto deterministas
  coyoteTimeSec: 0.10,        // 100 ms de margen para saltar tras abandonar un borde
  jumpBufferTimeSec: 0.12,    // 120 ms de memoria de salto si se pulsa antes de aterrizar

  // Bunny hop: volver a saltar justo al aterrizar (jump buffer) conserva la velocidad sin fricción de suelo y
  // suma un pequeño impulso; el strafe aéreo (estilo Quake) también acelera. Ambos con tope.
  bhopPerfectBoost: 1.045,    // x velocidad horizontal por salto encadenado perfecto
  bhopMinSpeed: 4.5,          // m/s mínimos para que el salto encadenado dé impulso
  bhopMaxSpeed: 10.6,         // m/s tope de velocidad ganada saltando/strafeando (esprint = 8.2)

  // Plancha (dive): corriendo + cuerpo a tierra = lanzarse de frente y caer tumbado (estilo Warzone)
  diveMinSpeed: 6.0,          // m/s de carrera mínimos para lanzarse
  diveForwardSpeed: 9.4,      // m/s horizontales al despegar
  diveUpVelocity: 3.4,        // m/s verticales (salto bajo y largo)

  // Escalones y adhesión a pendientes / escaleras
  maxStepHeight: 0.45,        // m: altura máxima de escalón que se sube automáticamente
  stepMinHorizSpeed: 0.15,    // m/s: velocidad horizontal mínima para evaluar subida de escalón
  groundSnapDist: 0.50,       // m: distancia vertical máxima de adhesión al bajar pendientes/escaleras
  maxWalkableSlope: 1.75      // pendiente máxima caminable antes de bloquear subida
};

export const SLIDE_FEEL_CONFIG = {
  minEntrySpeed: 6.5,         // m/s mínimos en carrera para iniciar deslizamiento
  impulseBonus: 4.4,          // m/s de impulso adicional sobre la carrera (hasta initialSpeed)
  maxDownhillSpeed: 16.5,     // m/s máximos deslizándose cuesta abajo
  flatFriction: 7.5,          // m/s² de desaceleración en terreno plano
  uphillBrakeFactor: 13.0,    // frenado adicional proporcional a pendiente en subida
  downhillAccelFactor: 12.5,  // aceleración adicional proporcional a pendiente en bajada
  exitToCrouchSpeed: 4.2      // m/s: al caer bajo este umbral pasa suavemente a estado agachado
};

export const CAMERA_FEEL_CONFIG = {
  // Resorte críticamente amortiguado (frecuencia angular natural ω en rad/s)
  followSpringOmega: 20.0,    // seguimiento de posición de cámara en 3ra persona
  pivotSpringOmega: 18.0,     // transición de altura de ojos/pivote (de pie <-> agachado <-> slide)
  distPullInOmega: 32.0,      // acercamiento rápido ante oclusión de geometría
  distRecoverOmega: 12.0,     // retorno suave de distancia al despejarse el obstáculo
  fovSpringOmega: 14.0,       // suavizado de apertura/cierre de FOV

  // Sensación de impacto, sprint y head bob
  baseThirdFov: 70.0,
  baseFirstFov: 78.0,
  sprintFovBoostDeg: 4.5,     // apertura progresiva (+4.5°, rango +3°..+5°) al esprintar
  landingDipPerMps: 0.022,    // m de compresión de cámara por cada m/s de velocidad vertical de impacto
  landingMaxDip: 0.28,        // m máximos de compresión al aterrizar
  landingSpringOmega: 16.0,   // resorte de recuperación tras impacto contra el suelo

  headBobEnabled: true,       // flag configurable para activar/desactivar balanceo de cabeza
  headBobFirstAmpY: 0.024,
  headBobFirstAmpX: 0.012,
  headBobThirdAmpY: 0.014,
  headBobSprintMult: 1.45
};

export const WEAPON_FEEL_CONFIG = {
  recoilKickOmega: 34.0,      // rapidez del golpe inicial del retroceso visual
  recoilReturnOmega: 13.5,    // resorte de retorno suave hacia el centro tras disparar
  recoilVisualMult: 1.15,     // escala visual del recoil respecto a WEAPONS[id].recoil
  recoilHorizontalJitter: 0.28 // fracción lateral sutil respecto al retroceso vertical
};

export const ANIMATION_FEEL_CONFIG = {
  poseBlendRate: 12.0,        // velocidad de mezcla de pesos entre idle/walk/sprint/crouch/slide/air
  remoteAnimLeadSec: 0.045,   // 45 ms de adelanto de fase de animación en remotos según velocidad
  minMoveSpeedForWalk: 0.25,  // m/s para activar peso de caminata
  sprintWeightThreshold: 6.6  // m/s a partir de los cuales pondera hacia pose de sprint
};

// Aeronaves de desembarco ("Aviones v1") y duración de secuencia animada en bodega (sit -> stand -> walk_cabin -> ramp_jump)
export const TRANSPORT_AIRCRAFT_TYPES = ['auto', 'ac130', 'ch47'];
export const CABIN_DISEMBARK_MS = 1400;

// Física calibrada de Caída Libre de 10 Segundos:
// Avión a 198m sobre el valle -> 173m de caída libre a ~16.8 m/s (~10.0s en skydiving) -> apertura automática a 25m del suelo
export const PARACHUTE_CONFIG = {
  planeHeightAboveValley: 196.0, // ~195 metros sobre el valle central (~10s de caída libre)
  autoDeployHeight: 25.0,        // Apertura automática a 25 metros del suelo
  manualOpenOnly: false,
  minClearanceToOpen: 6.0,
  // El paracaídas se puede cerrar (volver a caída libre) y abrir de nuevo con la misma tecla. Para cerrarlo hay que
  // estar por encima de la apertura automática con margen, y entre un cambio y otro pasa un instante.
  minClearanceToClose: 40.0,
  // Saltar desde un sitio alto (techo, puente, barranco): el paracaídas se abre solo si quedan más de
  // groundAutoOpenClearance m de caída; a mano (Espacio / F) desde caídas de groundManualMinDrop m.
  groundAutoOpenClearance: 10.0,
  groundAutoOpenMinFallSpeed: 4.0,
  groundManualMinDrop: 6.0,
  groundManualMinClearance: 5.0,
  toggleCooldownSec: 0.7,
  minJumpHeightRef: 15,
  maxJumpHeightRef: 205,
  heightSpeedMode: 'faster_from_high',
  freefallInitialSpeed: 4.5,
  freefallMinSpeed: 15.0,
  freefallMaxSpeed: 17.5,        // ~16-17.5 m/s en caída libre => ~10 segundos completos antes de los 25m
  freefallDiveBonus: 3.4,
  freefallGlideReduction: 2.0,
  freefallHorizontalSpeed: 23.5,
  freefallAutoGlideRatio: 0.38,  // Planeo frontal natural hacia donde miras sin pulsar teclas
  freefallGravityAccel: 28.0,
  canopyMinSpeed: 7.6,
  canopyMaxSpeed: 8.6,
  canopyHorizontalSpeed: 18.5,
  canopyAutoGlideRatio: 0.25,    // Avance suave de la vela hacia el rumbo de la vista
  canopyOpenDecel: 38.0
};

// Fauna Silvestre Colombiana con Oso de Anteojos más letal (42 de daño, persecución veloz y triple loot de alto valor)
export const WILDLIFE_TYPES = {
  bear: {
    id: 'bear',
    name: 'Oso de Anteojos',
    behavior: 'predator',
    maxHp: 185,
    radius: 0.80,
    height: 1.48,
    walkSpeed: 2.8,
    runSpeed: 9.6,            // Más veloz al perseguir en estado hostil
    attackRange: 1.85,
    attackDamage: 42,         // 38 - 45 de daño letal por zarpazo
    attackCooldownMs: 1000,
    lootDrop: ['sniper', 'medkit', 'ammo']
  },
  jaguar: {
    id: 'jaguar',
    name: 'Jaguar Colombiano',
    behavior: 'predator',
    maxHp: 95,
    radius: 0.65,
    height: 1.05,
    walkSpeed: 3.4,
    runSpeed: 9.2,
    attackRange: 1.55,
    attackDamage: 19,
    attackCooldownMs: 880,
    lootDrop: ['rifle', 'bandage']
  },
  capybara: {
    id: 'capybara',
    name: 'Chigüiro',
    behavior: 'timid',
    maxHp: 50,
    radius: 0.48,
    height: 0.75,
    walkSpeed: 2.0,
    runSpeed: 7.8,
    attackRange: 0,
    attackDamage: 0,
    attackCooldownMs: 0,
    lootDrop: ['bandage']
  },
  condor: {
    id: 'condor',
    name: 'Cóndor de los Andes',
    behavior: 'aerial',
    maxHp: 70,
    radius: 0.95,
    height: 0.9,
    walkSpeed: 12.5,
    runSpeed: 15.0,
    attackRange: 0,
    attackDamage: 0,
    attackCooldownMs: 0,
    lootDrop: ['sniper', 'medkit']
  }
};

/**
 * Factor 0..1 de la altura de salto respecto al rango de referencia del paracaídas.
 * @param {number} [jumpAltitude] altura sobre el suelo al saltar (m)
 * @param {typeof PARACHUTE_CONFIG} [cfg]
 * @returns {number}
 */
export function getJumpHeightFactor(jumpAltitude = 198, cfg = PARACHUTE_CONFIG) {
  const span = Math.max(1, cfg.maxJumpHeightRef - cfg.minJumpHeightRef);
  const raw = Math.max(0, Math.min(1, (jumpAltitude - cfg.minJumpHeightRef) / span));
  return cfg.heightSpeedMode === 'slower_from_high' ? 1 - raw : raw;
}

/**
 * Velocidad de descenso objetivo (m/s, positiva hacia abajo) en caída libre o con el paracaídas abierto.
 * La inclinación hacia abajo (pitch negativo) acelera la caída; mirar al frente planea.
 * @param {number} jumpAltitude altura de salto (m)
 * @param {string} state PLAYER_STATE.SKYDIVING o PLAYER_STATE.PARACHUTING
 * @param {number} [pitch] inclinación de la vista (rad)
 * @param {typeof PARACHUTE_CONFIG} [cfg]
 * @returns {number}
 */
export function computeTargetDescentSpeed(jumpAltitude, state, pitch = 0, cfg = PARACHUTE_CONFIG) {
  const factor = getJumpHeightFactor(jumpAltitude, cfg);
  if (state === PLAYER_STATE.PARACHUTING) {
    const baseCanopy = cfg.canopyMinSpeed + (cfg.canopyMaxSpeed - cfg.canopyMinSpeed) * factor;
    const pitchMod = pitch < -0.25 ? Math.min(1.4, (-pitch - 0.25) * 1.8) : 0;
    return Math.max(5.5, baseCanopy + pitchMod);
  }
  const baseFreefall = cfg.freefallMinSpeed + (cfg.freefallMaxSpeed - cfg.freefallMinSpeed) * factor;
  let pitchAdjust = 0;
  if (pitch < -0.2) {
    pitchAdjust = Math.min(cfg.freefallDiveBonus, (-pitch - 0.2) * (cfg.freefallDiveBonus / 0.85));
  } else if (pitch > -0.05) {
    pitchAdjust = -cfg.freefallGlideReduction * Math.min(1, (pitch + 0.05) / 0.5);
  }
  return Math.max(13.5, baseFreefall + pitchAdjust);
}

// ==================== FASE 4: CPU, MEMORIA, SERVIDOR Y AUDIO ====================

export const SPATIAL_GRID_CONFIG = {
  coordOffset: 512,           // Desplazamiento entero para soportar celdas negativas [-512, +511] sin colisión
  coordShift: 10,             // Desplazamiento bit a bit (equivalente a * 1024 en entero Smi sin HeapNumber)
  coordStride: 1024,          // Multiplicador entero por fila (2^10)
  maxStamp: 0x7fffffff        // Tope entero Smi de 31 bits antes de reiniciar queryStamp en colisionadores
};

export const CLIENT_PERF_CONFIG = {
  hudSensorHz: 10,            // Frecuencia máxima (10 Hz) para findBestInteractable e isConcealedInBush
  hudSensorIntervalSec: 0.10, // Intervalo mínimo entre escaneos contextuales del HUD (1 / 10 Hz)
  damageFlashDurationMs: 190  // Duración en ms del destello de daño antes de atenuarse
};

export const BOT_AI_CONFIG = {
  visionHz: 8,                // Frecuencia de evaluación de visión/LOS de bots (8 Hz, dentro de 5–10 Hz)
  visionIntervalMs: 125,      // Intervalo en ms entre escaneos completos de objetivos por bot (1000 / 8)
  staggerStepMs: 16,          // Desfase inicial por bot (ms) para repartir raycasts entre distintos ticks
  doorSenseRadius: 2.1,       // Radio horizontal (m) para abrir puertas cercanas usando la grilla espacial
  doorSenseVertical: 1.6      // Diferencia máxima de cota (m) para interactuar con una puerta
};

export const AUDIO_CONFIG = {
  maxVoices: 24,              // Límite estricto de voces simultáneas (roba la más lejana/antigua)
  musicStepDurationSec: 0.26, // Duración exacta de cada paso musical ambiental (s)
  lookaheadIntervalMs: 40,    // Frecuencia del reloj supervisor JS del planificador lookahead (ms)
  scheduleAheadTimeSec: 0.12, // Ventana de pre-programación sobre AudioContext.currentTime (s)
  noiseBufferDurationSec: 1.6,// Duración del buffer compartido de ruido blanco (s)
  spatialNearRefDist: 1.8,    // Distancia de referencia cercana para suavizar el paneo lateral (m)
  maxPanAbs: 0.94             // Amplitud máxima de paneo estéreo [-0.94, +0.94]
};

