# App de escritorio (Electron)

Cocora Strike como ejecutable de Windows: **anfitrión y jugador** en uno. Al abrirse arranca el servidor de la sala
(`server/index.js`, en su propio proceso) y muestra el juego. Los demás en la red se unen con el mismo ejecutable o con
el navegador en la dirección LAN que muestra la sala.

| Comando | Qué hace |
| --- | --- |
| `npm run desktop` | Abre la app desde el código (sin empaquetar) |
| `npm run dist:win` | Genera el instalador en `dist/CocoraStrike-Setup-<versión>.exe` |

## Archivos

- `main.js`: proceso principal (servidor, ventana, GPU dedicada, confirmación al cerrar en partida, una sola instancia).
- `preload.cjs`: expone `window.cocoraDesktop` al juego (ajustes de escritorio), sin Node ni Electron.
- `desktopSettings.js`: ajustes guardados en `%APPDATA%/Cocora Strike/desktop-settings.json`.
- `icon.svg` / `icon.png`: icono. Regenerar el PNG con
  `node -e "import('sharp').then(({default:s})=>s('desktop/icon.svg').resize(512,512).png().toFile('desktop/icon.png'))"`.

## Fotogramas

Ajustes → Gráficos → **Sincronización con la pantalla (vsync)** (solo en la app): activada, los FPS llegan hasta los Hz
del monitor; desactivada, la gráfica dibuja todo lo que puede (menos retraso, puede haber tearing). Cambiarla reinicia la
app. La GPU dedicada se pide siempre (`force_high_performance_gpu`).

El registro del servidor queda en `%APPDATA%/Cocora Strike/server.log`.
