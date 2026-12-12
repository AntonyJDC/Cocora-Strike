// desktop/client/preload.cjs
// Puente mínimo entre el cliente de escritorio y sus páginas (contextIsolation + sandbox): la pantalla de conexión y
// el juego solo ven window.cocoraDesktop, nunca Node ni Electron. En el navegador no existe y las opciones de
// escritorio del juego no se muestran.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cocoraDesktop', {
  /** Ajustes de la app de escritorio ({ fps: 'vsync' | 'unlimited' }). */
  getSettings: () => ipcRenderer.sendSync('desktop:get-settings'),
  /** Cambia el modo de fotogramas: se guarda y la app se reinicia (las opciones de Chromium se fijan al arrancar). */
  setFpsMode: (mode) => ipcRenderer.invoke('desktop:set-fps', mode),
  /** Vuelve a la pantalla de conexión para elegir otro servidor. */
  changeServer: () => ipcRenderer.invoke('desktop:change-server'),
  // Pantalla de conexión
  connectView: () => ipcRenderer.invoke('desktop:connect-view'),
  tryLocal: () => ipcRenderer.invoke('desktop:try-local'),
  connect: (address, port) => ipcRenderer.invoke('desktop:connect', address, port)
});
