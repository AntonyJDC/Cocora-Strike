// shared/text.js
// Texto que escriben los jugadores (nombre, chat, etiqueta de un ping): sin caracteres que no se ven pero que
// cambian cómo se pinta el resto (control C0/C1, ancho cero, control bidireccional e aislados). Se define por códigos
// numéricos para que el archivo no lleve esos caracteres literales.

const INVISIBLE_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
const INVISIBLE = new RegExp(`[${INVISIBLE_RANGES.map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join('')}]`, 'g');

/**
 * @param {string} s
 * @returns {string} el texto sin caracteres invisibles
 */
export function stripInvisible(s) {
  return s.replace(INVISIBLE, '');
}
