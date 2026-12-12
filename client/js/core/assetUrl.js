// client/js/core/assetUrl.js
// Direcciones con versión de los recursos (server/staticFiles.js): la página trae window.__assetBase ('/v/<versión>') y el
// navegador guarda un año lo que se pide bajo ella, sin volver a preguntar. Sin ella (pruebas, otro servidor) quedan igual.

/**
 * @param {string} url ruta absoluta de un recurso del juego ('/assets/…', '/Modelos%203D/…')
 * @returns {string}
 */
export function assetUrl(url) {
  return (globalThis.__assetBase || '') + url;
}
