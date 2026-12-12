# Ejecutables de escritorio y servidor web

Cocora Strike se reparte en dos programas que se ejecutan por separado:

| Programa | Qué es | Desde el código | Instalador |
| --- | --- | --- | --- |
| **Cocora Strike Servidor** | Servidor dedicado con un panel: encender, apagar, puerto, acceso, dirección pública, proxy, jugadores conectados y registro | `npm run servidor` | `npm run dist:servidor` → `dist/servidor/CocoraStrike-Servidor-Setup-<versión>.exe` |
| **Cocora Strike** (cliente) | Solo el juego. Al abrir busca un servidor en este equipo (`localhost:3000`); si no hay, pide la IP, el nombre o la URL y el puerto (red local, Internet, proxy o túnel) | `npm run cliente` | `npm run dist:cliente` → `dist/cliente/CocoraStrike-Setup-<versión>.exe` |

`npm run dist:win` genera los dos. El cliente carga el juego desde el servidor al que se conecta, así que siempre van
en la misma versión. También se puede jugar desde un navegador en `http://IP:puerto`.

## Servidor web (VPS / nube)

El servidor es Node (`server/index.js`): en un VPS basta con `npm ci --omit=dev` y `npm start`. Se configura con
variables de entorno o un archivo `.env` en la raíz (ver [.env.example](../.env.example)): `PORT`, `HOST`,
`PUBLIC_URL`, `TRUST_PROXY`, `LOG_CONNECTIONS`.

**Administración web**: con `ADMIN_PASSWORD` definida, el mismo panel del ejecutable queda en `/admin/` (usuario
`ADMIN_USER`, por defecto `admin`). Se puede limitar por IP o red con `ADMIN_ALLOWED_IPS` (por ejemplo
`203.0.113.7,192.168.1.0/24`). En la web el panel muestra estado, jugadores, direcciones y registro; la configuración
se lee del entorno y se aplica al reiniciar el proceso. Lo único que cambia en caliente es el registro de entradas y salidas.

Detrás de nginx/Caddy/Cloudflare Tunnel: `TRUST_PROXY=1`, `HOST=127.0.0.1` si el proxy corre en la misma máquina,
`PUBLIC_URL=https://tu-dominio` y que el proxy deje pasar WebSocket (`Upgrade`/`Connection`).

## Archivos

- `server/admin/`: panel (HTML, CSS y JS) compartido por la app de escritorio y la web. `web.js` lo conecta a la API
  de `server/adminWeb.js`; en la app de escritorio lo conecta el preload por IPC.
- `desktop/server/`: proceso principal del servidor de escritorio (lanza `server/index.js` con `utilityProcess`).
- `desktop/client/`: proceso principal del cliente, pantalla de conexión y preload (`window.cocoraDesktop`).
- `desktop/common/`: ajustes del cliente y del servidor, dirección del servidor e identidad de cada app.
- `electron-builder.servidor.json` / `electron-builder.cliente.json`: empaquetado de cada uno.

Datos de cada app: `%APPDATA%/Cocora Strike/` (ajustes del cliente) y `%APPDATA%/Cocora Strike Servidor/`
(`server-settings.json`, `server.log`).

## Fotogramas (cliente)

Ajustes → Gráficos → **Sincronización con la pantalla (vsync)**: activada, los FPS llegan hasta los Hz del monitor;
desactivada, la gráfica dibuja todo lo que puede (menos retraso, puede haber tearing). Cambiarla reinicia el cliente.
La GPU dedicada se pide siempre (`force_high_performance_gpu`).

## Iconos

`icon.svg` (cliente) e `icon-servidor.svg` (servidor). Regenerar los PNG de 512 px:
`node -e "import('sharp').then(({default:s})=>s('desktop/icon.svg').resize(512,512).png().toFile('desktop/icon.png'))"`
(igual con `icon-servidor`).
