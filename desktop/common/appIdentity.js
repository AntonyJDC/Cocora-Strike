// desktop/common/appIdentity.js
// Nombre y carpeta de datos de cada app (cliente y servidor). Se fija antes de pedir la instancia única: así el
// cliente y el servidor pueden estar abiertos a la vez en el mismo equipo, también al ejecutarlos desde el código.

import path from 'node:path';

/**
 * @param {import('electron').App} app
 * @param {string} name 'Cocora Strike' o 'Cocora Strike Servidor'
 */
export function setAppIdentity(app, name) {
  app.setName(name);
  app.setPath('userData', path.join(app.getPath('appData'), name));
}

export const ICON_PATH = path.resolve(import.meta.dirname, '..', 'icon.png');
export const SERVER_ICON_PATH = path.resolve(import.meta.dirname, '..', 'icon-servidor.png');
