// desktop/preload.cjs
// Puente mínimo entre la app de escritorio y el juego (contextIsolation + sandbox): el juego solo ve
// window.cocoraDesktop, nunca Node ni Electron. En el navegador no existe y las opciones de escritorio no se muestran.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cocoraDesktop', {
  /** Ajustes de la app de escritorio ({ fps: 'vsync' | 'unlimited' }). */
  getSettings: () => ipcRenderer.sendSync('desktop:get-settings'),
  /** Cambia el modo de fotogramas: se guarda y la app se reinicia (las opciones de Chromium se fijan al arrancar). */
  setFpsMode: (mode) => ipcRenderer.invoke('desktop:set-fps', mode)
});
