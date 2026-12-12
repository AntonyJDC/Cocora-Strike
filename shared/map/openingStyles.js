// @ts-check
// shared/map/openingStyles.js
// Catálogo determinista de variantes GLB para ventanas, puertas y paracaídas ("Elementos 3D/"),
// compartido entre servidor y cliente para garantizar sincronización exacta en partidas LAN.

export const WINDOW_GLB_STYLES = Object.freeze([
  'win_arched_stone',
  'win_arched_mirror',
  'win_blue_shutter',
  'win_double_casement',
  'win_open_shutter',
  'win_timber_shutter',
  'win_white_frame',
  'win_colonial_grid',
  'win_curtains',
  'win_warehouse',
  'win_classic'
]);

export const DOOR_GLB_STYLES = Object.freeze([
  'door_arched_brick',
  'door_wrought_iron',
  'door_floral_balcony',
  'door_wood_panel',
  'door_ornate_colonial',
  'door_rustic_iron'
]);

export const PARACHUTE_GLB_STYLES = Object.freeze([
  'parachute_military',
  'parachute_tactical',
  'parachute_airdrop'
]);
