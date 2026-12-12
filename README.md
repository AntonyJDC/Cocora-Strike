# Batalla en el Cocora — Battle Royale 3D Low-Poly (Colombia · LAN)

Battle Royale multijugador en 3D con estética **Low-Poly Estilizada y Orgánica**, proporciones métricas realistas (**personaje de `1.80 m`**) y ambientación colombiana en el **Valle del Cocora y Salento (Quindío)**. Funciona al **100% en el navegador a 60 FPS** con cero assets externos (geometrías procedurales Three.js, shaders de viento en GPU y sintetizador Web Audio API).

---

## Características Principales

- **Optimización Extrema Three.js (60+ FPS Estables y Cero Fugas WebGL):** Importación limpia por `importmap` local, **14 lotes `THREE.InstancedMesh`** (vegetación, rocas, 6 tipos de coberturas tácticas y las 44 nubes), **Object Pooling** de partículas/trazadores con cero asignaciones `new THREE.*` en `animate()`, sombras locales `1024×1024` centradas en el jugador, limpieza profunda `dispose()` al reiniciar ronda y servidor autoritativo a **`20 Hz`** desacoplado con interpolación `Vector3.lerp` + `Quaternion.slerp`.
- **Estética Low-Poly Orgánica, Nivelación Exacta y Cobertura Táctica:** Terreno continuo de **`640 × 640 metros`** con terrazas niveladas y cimientos macizos de piedra bajo **25 edificios de 1, 2 y 3 pisos + azoteas transitables**, **4 puentes elevados** con rampas continuas sobre el Río Quindío, **6 casas en ruinas**, **3 cuevas rocosas iluminadas** y **6 categorías de cobertura táctica sólida** (muros bajos de piedra/adobe, sacos de café, barriles, carretas cafeteras, cercas y troncos caídos).
- **Naturaleza Exuberante y Tormenta Opresiva:** Más de **1,900 instancias** en distribución aleatoria orgánica (cero cuadrículas), **Palmas de Cera frondosas de 16 hojas**, **44 nubes dispersas al azar**, arbustos altos de sigilo (`C`) y **neblina dinámica de tormenta (`THREE.FogExp2`)** con partículas flotantes y viñeta progresiva.
- **Caída Libre de 10 Segundos (~200 m) y Daño por Caída:** Despliegue aéreo a **`198 m`** sobre el valle con **~10 segundos completos de caída libre** (`~16–17.5 m/s`) antes de abrir el paracaídas automáticamente a **`25 m`** del suelo (el paracaídas anula el daño; caídas libres en tierra `>4.5 m` aplican daño progresivo `10–65 HP` y `>14 m` son letales).
- **Arsenal Completo de 5 Armas + Curación Canalizada (2.0 s):**
  1. **Pistola Táctica 9mm** (`1`) — Semiautomática precisa y recarga rápida.
  2. **Escopeta de Corredera** (`2`) — Cono de 8 perdigones devastador a corta distancia.
  3. **Subfusil SMG** (`3`) — Alta cadencia de fuego y máxima movilidad.
  4. **Fusil de Asalto AK/M4** (`4`) — Equilibrado para media y larga distancia.
  5. **Rifle de Francotirador** (`5`) — Daño crítico letal y **Mira Telescópica 8X** (`Clic Derecho`).
  - **Botiquín** (`+50 HP`, `H`) y **Vendas Rápidas** (`+20 HP`, `G`/`Q`): canalización de **`2.0 segundos`** con animación 3D de vendaje a dos manos, barra de progreso en HUD, partículas verdes y cancelación si esprintas o disparas.
- **Bots Configurables y Fauna Silvestre Letal:** Selector en el Lobby de dificultad (**Fácil por defecto**, Normal, Difícil) y cantidad de bots (**`0` a `8`**), además de **Osos de Anteojos reforzados (`185 HP`, `42 dmg`, triple botín de alto valor)**, Jaguares, Chigüiros y Cóndores.

---

## Requisitos

- **Node.js 18.14 o superior** (recomendado 22 o 24 LTS) y npm.
- Para generar los ejecutables: **Windows 10/11 x64** e Internet la primera vez (electron-builder descarga Electron y NSIS).

## Instalación

```bash
npm ci            # dependencias exactas de package-lock.json (desarrollo completo)
```

Para un servidor de producción (VPS) basta con lo necesario para correr el servidor, sin Electron ni herramientas:

```bash
npm ci --omit=dev
```

---

## Ejecutar el servidor

El juego es **servidor autoritativo + cliente web**: el servidor (Node, `server/index.js`) simula la partida y además
entrega el juego al navegador o al cliente de escritorio. Se puede correr de dos formas.

### Modo 1 — Servidor local (tu PC, red local)

**Con Node:**

```bash
npm start                 # http://localhost:3000
npm run dev               # igual, pero se reinicia solo al cambiar archivos del servidor
```

**Con los ejecutables de escritorio** (ver [Compilar los ejecutables](#compilar-los-ejecutables-de-windows)):

- **Cocora Strike Servidor**: abre un panel para iniciar/detener el servidor, cambiar puerto y acceso (red local e
  Internet, o solo este equipo), poner la dirección pública o del proxy, ver jugadores conectados y el registro. Muestra
  las direcciones (IP y puerto) que hay que dar a los demás.
- **Cocora Strike** (cliente): si hay un servidor en este equipo entra directo; si no, pide IP, nombre o URL y puerto.

Desde el código, sin empaquetar: `npm run servidor` y `npm run cliente`.

Los demás jugadores de la red entran con el cliente o con el navegador en `http://IP-del-anfitrión:3000` (ver
[Cómo jugar en red local](#cómo-jugar-en-red-local-wi-fi--lan-con-amigos)). Para que entren desde Internet sin VPS,
abre el puerto TCP en el router hacia el PC anfitrión, o usa un túnel (Cloudflare Tunnel, Tailscale, ngrok…).

### Modo 2 — Servidor en un VPS o en la nube

1. Copia el proyecto (por ejemplo con `git clone`) e instala: `npm ci --omit=dev`.
2. Crea la configuración a partir del ejemplo y edítala:
   ```bash
   cp .env.example .env
   ```
3. Arranca: `npm start`. Para que siga vivo y se reinicie solo, usa un gestor de procesos:
   ```bash
   # pm2
   npm install -g pm2
   pm2 start server/index.js --name cocora
   pm2 save && pm2 startup
   ```
   o un servicio de systemd (`/etc/systemd/system/cocora.service`):
   ```ini
   [Unit]
   Description=Cocora Strike
   After=network.target

   [Service]
   WorkingDirectory=/opt/cocora
   ExecStart=/usr/bin/node server/index.js
   Restart=always
   User=cocora
   Environment=NODE_ENV=production

   [Install]
   WantedBy=multi-user.target
   ```
4. Abre el puerto en el firewall del VPS (o solo el 80/443 si usas proxy, paso siguiente).

**Detrás de un proxy inverso con HTTPS (recomendado en Internet)**: deja el juego en `127.0.0.1` y que nginx o Caddy
pongan el certificado. El proxy tiene que dejar pasar WebSocket:

```nginx
server {
  server_name cocora.tu-dominio.com;
  # listen 443 ssl; + certificados (p. ej. certbot --nginx)
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
  }
}
```

con `HOST=127.0.0.1`, `TRUST_PROXY=1` y `PUBLIC_URL=https://cocora.tu-dominio.com`. Los jugadores escriben esa URL en
el cliente (el puerto queda vacío) o la abren en el navegador.

#### Variables de entorno

Se leen al arrancar, del sistema o de un archivo `.env` en la raíz (las del sistema mandan). Todas son opcionales salvo
`ADMIN_PASSWORD` para tener panel web. Referencia completa: [.env.example](.env.example).

| Variable | Por defecto | Qué hace |
| --- | --- | --- |
| `PORT` | `3000` | Puerto TCP del juego (HTTP + WebSocket) |
| `HOST` | `0.0.0.0` | `0.0.0.0` = todas las interfaces (red local e Internet); `127.0.0.1` = solo este equipo (detrás de un proxy local) |
| `PUBLIC_URL` | vacío | Dirección para compartir (IP pública, DDNS o URL del proxy). Informativa: se muestra en el panel y la sala |
| `TRUST_PROXY` | `0` | `1` si hay un proxy inverso o túnel delante: IP real y HTTPS por `X-Forwarded-*` |
| `LOG_CONNECTIONS` | `1` | Anota en el registro cada jugador que entra o sale |
| `ADMIN_PASSWORD` | vacío | Activa la administración web en `/admin/` (sin ella no existe) |
| `ADMIN_USER` | `admin` | Usuario del panel web |
| `ADMIN_ALLOWED_IPS` | vacío | IPs o redes que pueden abrir `/admin` (`203.0.113.7,192.168.1.0/24`); vacío = cualquiera con la contraseña |
| `ADMIN_SESSION_HOURS` | `12` | Duración de la sesión del panel |
| `PHYSICS` | — | `legacy` desactiva las colisiones Rapier (solo para diagnóstico) |
| `NAV` | — | `0` desactiva la malla de navegación de los bots (solo para diagnóstico) |

#### Administración web (`/admin/`)

Con `ADMIN_PASSWORD` definida, `https://tu-servidor/admin/` muestra el mismo panel que el ejecutable del servidor:
estado (fase, jugadores, bots, memoria, retraso), direcciones para conectarse, jugadores conectados con IP y estado,
variables de entorno en uso y registro en vivo (con pausa, limpiar y activar/desactivar entradas y salidas). La
configuración de red se cambia en el entorno y se aplica al reiniciar el proceso.

Seguridad: usa una contraseña larga, sirve el juego por **HTTPS** si el panel se abre desde Internet y, si puedes,
limita `ADMIN_ALLOWED_IPS`. La sesión va en una cookie `HttpOnly` + `SameSite=Strict`, hay límite de intentos por IP y
los cambios solo se aceptan en JSON.

#### Salud y diagnóstico

- `GET /health` → estado, fase, jugadores y versión (útil para monitoreo o el *health check* del proveedor).
- `GET /health?perf` → además duración del tick del servidor y retraso del bucle de eventos.

---

## Compilar los ejecutables de Windows

No hay paso de compilación para el juego en sí (el cliente y el servidor son JavaScript que se sirve tal cual). Lo que
se "compila" son los **instaladores de escritorio** con electron-builder:

```bash
npm run check           # antes: lint + tipos + pruebas
npm run dist:win        # los dos instaladores
npm run dist:servidor   # solo el servidor
npm run dist:cliente    # solo el cliente
```

| Salida | Contenido |
| --- | --- |
| `dist/servidor/CocoraStrike-Servidor-Setup-<versión>.exe` | Instalador del servidor (~265 MB: juego, modelos y servidor) |
| `dist/cliente/CocoraStrike-Setup-<versión>.exe` | Instalador del cliente (~120 MB, casi todo el motor de Electron; el juego lo descarga del servidor) |
| `dist/*/win-unpacked/` | El programa sin instalar, para probarlo directamente |

La versión sale de `"version"` en `package.json`. Los instaladores **no están firmados**: Windows SmartScreen muestra un
aviso la primera vez ("Más información → Ejecutar de todas formas"); quitarlo requiere un certificado de firma de código.
Detalles de la parte de escritorio: [desktop/README.md](desktop/README.md).

El cliente de escritorio siempre usa la **GPU dedicada** y, en Ajustes → Gráficos, permite desactivar la sincronización
con la pantalla (vsync) para pasar de los Hz del monitor. En el navegador los FPS siempre quedan topados en los Hz del
monitor.

---

## Verificar el proyecto

```bash
npm run lint        # ESLint
npm run typecheck   # tipos de shared/ (TypeScript con JSDoc)
npm test            # pruebas (node:test)
npm run check       # las tres
npm run test:e2e    # pruebas de navegador (Playwright; arranca su propio servidor)
```

## Red y rendimiento del servidor

- Tiempo real con **Socket.IO 4** sobre WebSocket (con respaldo por sondeo HTTP si la red no deja pasar WebSocket),
  sin compresión por mensaje (las instantáneas ya van en binario) y recuperación del estado tras cortes breves (15 s).
- **`bufferutil`** (dependencia opcional): extensión nativa que `ws` usa para desenmascarar los mensajes que llegan de
  los clientes. En este equipo: ~4 GB/s frente a ~0.56 GB/s en JavaScript con mensajes de 256 B, y ~38 GB/s frente a
  ~0.95 GB/s con 4 KB. Los mensajes de menos de 32 B siguen por JavaScript (así lo decide `ws`), así que la ganancia
  se nota sobre todo con muchos jugadores y mensajes medianos o grandes. Si su binario no se puede instalar, el servidor
  funciona igual sin ella.
- `utf-8-validate` **no** se instala: con Node 18.14 o superior `ws` valida UTF-8 con `buffer.isUtf8`, integrado en Node.
- Para muchos más jugadores por servidor, el siguiente paso sería Socket.IO sobre uWebSockets.js (`io.attachApp`) y
  servir modelos y texturas desde nginx o un CDN.

## Scripts útiles

| Script | Qué hace |
| --- | --- |
| `npm start` / `npm run dev` | Servidor (dev: se reinicia al cambiar el código del servidor) |
| `npm run servidor` / `npm run cliente` | Apps de escritorio desde el código |
| `npm run dist:win` | Instaladores de Windows del servidor y del cliente |
| `npm run check` | Lint + tipos + pruebas |
| `npm run perf:drawcalls` | Medición de llamadas de dibujo |
| `npm run casas` · `puentes` · `eventos` · `regalos` · `drones` | Hornear modelos al mapa (ver más abajo) |

---

## Agregar casas nuevas al mapa

Hay un script que carga en el mapa todas las casas de `Modelos 3D/Elementos 3D/Casas 3D`:

1. Copia la casa nueva en su propia carpeta dentro de `Modelos 3D/Elementos 3D/Casas 3D` (un proyecto con código
   Three.js como los que ya están, o un archivo `.glb`).
2. Ejecuta:
   ```bash
   npm run casas
   ```
3. Reinicia el servidor. La casa aparece en el mapa, destructible, con puertas y botín.

Para ver qué casas detecta sin cambiar nada: `npm run casas:ver`. Requisitos del modelo y opciones (tamaño, puertas,
cómo dejar una carpeta fuera): [docs/CASAS_3D.md](docs/CASAS_3D.md).

Los puentes funcionan igual, con la carpeta `Modelos 3D/Elementos 3D/Puentes` y el script:
```bash
npm run puentes
```
Se colocan en los cruces del río (`shared/map/bridges.js`) con el tablero a ras de la tierra por donde se sube.

El decorado de eventos (el árbol de Navidad gigante de la plaza de Salento) sale de `Modelos 3D/Elementos 3D/Evento Navidad`:
```bash
npm run eventos
```
El árbol mide 100 m, se sube por sus dos escaleras en espiral hasta la copa y, al acercarse, suenan villancicos
(sintetizados en el juego, sin archivos de audio).

Drones (evento de Navidad): el **Atlas X1** (J) se vuela a distancia, marca enemigos en el minimapa y explota si se
estrella rápido contra una casa o un personaje; el **Halcón MQ-X** (K) da vueltas sobre la zona y lanza con láser sus
4 misiles, 2 bombas GBU-12 y 2 termobáricas BT-500. Salen de 3 regalos del árbol de Navidad (dos en la copa y uno a
media escalera) y, en modo TEST, cada baja da el Halcón. Sus modelos (`Evento Navidad/Dron UV`) se hornean con
`npm run drones`.

Todo el botín del mapa va dentro de regalos que se abren con E (los objetos caen alrededor). Sus modelos salen de
`Modelos 3D/Elementos 3D/Evento Navidad/Regalos` con `npm run regalos`. Detalles en [docs/CASAS_3D.md](docs/CASAS_3D.md).

---

## Cómo Jugar en Red Local (Wi-Fi / LAN) con Amigos

El servidor escucha en **`0.0.0.0`** (todas las interfaces de red) y detecta tu dirección IPv4 local al arrancar (las
de adaptadores virtuales como VirtualBox o Hyper-V se muestran al final, marcadas como «virtual»):

1. **Conecta todas las computadoras a la misma red Wi-Fi o cableada (LAN).**
2. En la computadora anfitriona, abre **Cocora Strike Servidor** (la sección «Cómo conectarse» muestra la IP y el
   puerto) o ejecuta `npm start`, que imprime en la terminal:
   ```text
   -> En esta computadora:    http://localhost:3000
   -> En tu Red Wi-Fi / LAN:  http://192.168.1.45:3000  (Wi-Fi)
   ```
   *(La misma dirección aparece arriba en la pantalla de la sala).*
3. **Permiso en el Firewall de Windows (si otros equipos no conectan):**
   - La primera vez, acepta la ventana de **Firewall de Windows Defender** marcando **Redes privadas** (y públicas si
     tu Wi-Fi está configurado así).
   - O abre el puerto TCP `3000` en PowerShell como Administrador:
     ```powershell
     New-NetFirewallRule -DisplayName "Cocora Strike" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
     ```
4. **En las demás computadoras**, abre el cliente **Cocora Strike** y escribe la IP y el puerto (por ejemplo
   `192.168.1.45` y `3000`), o entra con Chrome, Edge o Firefox a `http://192.168.1.45:3000`.
5. Ingresen sus apodos: todos aparecerán en la misma **Sala de Espera**. Pueden elegir **0 Bots (Solo Humanos LAN)** o
   combinar jugadores reales con **Bots IA** en dificultad Fácil/Normal/Difícil.

---

## Controles del Juego

| Acción | Tecla / Ratón |
| :--- | :--- |
| **Moverse** | `W` `A` `S` `D` o Flechas |
| **Parkour (*Vaulting*) / Saltar** | `W` + `Espacio` frente a cercas, rocas, troncos o ventanas |
| **Recoger Objeto / Abrir-Cerrar Puertas** | `E` (además de recolección automática de munición/consumibles) |
| **Sprint (Correr)** | `Shift` |
| **Agacharse / Sigilo en Arbustos** | `C` |
| **Derrape Táctico (*Slide*)** | `Shift + W` + `C` o `Ctrl` |
| **Saltar del Avión / Paracaídas Manual / Saltar** | `Espacio` o `F` |
| **Disparar / Atacar con Machete** | `Clic Izquierdo` |
| **Apuntar (ADS) / Mira Telescópica Sniper** | `Clic Derecho` (mantener) |
| **Seleccionar Armas de Fuego** | `1` Pistola · `2` Escopeta · `3` SMG · `4` Fusil · `5` Sniper *(o Rueda del ratón)* |
| **Equipar Machete Corto** | `0` o `` ` `` |
| **Recargar Arma** | `R` |
| **Usar Botiquín (+50 HP)** | `H` |
| **Usar Venda Rápida (+20 HP)** | `G` o `Q` |
| **Alternar Cámara (3ra Persona / 1ra Persona)** | `V` |
| **Nadar** | Entra al río y muévete con `W` `A` `S` `D`; `Shift` nada más rápido pero gasta el doble de aliento |
| **Silenciar / Activar Audio** | `M` o botón superior derecho |

### Nado y ahogamiento
- Con el agua por la cintura se **vadea** (más lento); en agua profunda se **nada** a flote, con el arma guardada (no se puede disparar, curar, agacharse ni saltar).
- Nadar gasta **aliento** (barra azul sobre la salud): ~25 s nadando normal, ~14 s nadando rápido. Fuera del agua se recupera en ~4 s.
- Con el aliento agotado te **ahogas**: pierdes 10 HP por segundo hasta salir del río.
