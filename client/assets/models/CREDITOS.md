# Modelos 3D de época (piloto)

Origen: repositorio **daycoder-dc/CocoraStrike** (proyecto Unity), carpeta `Assets/Resources/Models`.
Autor del repositorio: **daycoder-dc** (commits firmados por Dairo Carrasquilla).
Los modelos fueron generados con **Meshy**.

**Estado de la licencia (revisado el 30/11/2026):** la API de GitHub informa `license: null` (el repositorio es
público pero no declara licencia, y no trae archivo LICENSE). Sin licencia, por defecto el autor conserva todos los
derechos. Además, los derechos de un modelo de Meshy dependen del plan de quien lo generó (en el plan gratuito
los modelos quedan bajo CC BY 4.0, con atribución obligatoria).

**Pendiente:** pedir al autor permiso por escrito (o que añada una licencia al repositorio) antes de publicar el juego
fuera de la LAN. Mientras tanto, uso interno y de pruebas.

Generados con `bash tools/build_cocora_models.sh "<CocoraStrike>/Assets/Resources/Models"`
(`tools/optimize_glb.py`: solo textura de color, reducida a 512–1024 px; materiales convertidos a toon en el cliente).

| Carpeta | Modelos |
|---|---|
| `characters/` | `soldier.glb` (esqueleto de 24 huesos, 7 clips), `soldier_moves.anim.glb` y `soldier_combat.anim.glb` (solo clips) |
| `loot/` | `ammo_box`, `medkit`, `bandage` |
| `weapons/` | solo `m2_50cal`, `mortar_60mm` y `tatuco` siguen siendo de este origen (el resto del arsenal, abajo) |

El machete del repo (`machete.glb`) no se usa: es un hacha con el mango perpendicular a la hoja. El juego mantiene
su machete cafetero procedural.

## Arsenal de armas (`weapons/`)

El arsenal actual no viene del repositorio CocoraStrike: son packs CC0 reimportados con
`tools/import_cc0_weapon.mjs`. Cambios comunes a todos: textura de color (JPEG a 1024 px, 512 px en las
piezas pequeñas; las armas de fuego conservan además relieve y metal/rugosidad, ver abajo), compresión meshopt, piezas con nombre (cargador, cerrojo, corredera…) conservadas como nodos
separados, y los nodos sobrantes (miras o vidrios propios del modelo) descartados o partidos del cuerpo con
`--drop` / `--split`. La escala, el giro y el agarre se fijan en el catálogo del cliente. Las 9 armas de fuego
conservan además el relieve y el metal/rugosidad del pack (`--pbr`, 256-1024 px) para el arma en primera persona.

| Archivo | Fuente | Autor | Licencia | Cambios |
|---|---|---|---|---|
| `ak47`, `m4a1`, `makarov`, `shotgun_870` | [Free CC0 Guns & Explosives Pack](https://3dmodelscc0.itch.io/free-cc0-guns-explosives-pack) | 3dmodelscc0 | CC0 | Reimportados; según el arma, mira de hierro separada con `--split` |
| `grenade_frag`, `flashbang`, `smoke_m18`, `molotov`, `pipe_bomb`, `c4`, `claymore` | [Free CC0 Guns & Explosives Pack](https://3dmodelscc0.itch.io/free-cc0-guns-explosives-pack) | 3dmodelscc0 | CC0 | Reimportados |
| `mp5` | "MP5 submachine gun" ([Sketchfab](https://sketchfab.com/3d-models/mp5-submachine-gun-a73b61932a0e4eecb5db5c63c158aa24)), vía [zees-games/fc-weapons](https://github.com/zees-games/fc-weapons) | **Rotuma** | **CC BY 4.0** | fc-weapons lo separó en cuerpo, cerrojo y cargador; reimportado |
| `revolver_357`, `awm` (francotirador), `m249` (ametralladora ligera) | [3D Low Poly Guns Pack](https://polyyai.itch.io/3d-low-poly-guns-pack) y [Pack 2](https://polyyai.itch.io/3d-low-poly-guns-pack-2) de Polyy, vía [zees-games/fc-weapons](https://github.com/zees-games/fc-weapons) | Polyy | CC0 | Polyy indica que los generó con su herramienta; reimportados. La AWM no trae telescópica: la de cazador se monta en el cliente |
| `rpg7` (lanzacohetes alternativo) | [Guns Asset Pack](https://styloo.itch.io/guns-asset-pack), vía [zees-games/fc-weapons](https://github.com/zees-games/fc-weapons) | Styloo | CC0 | Reimportado |
| `javelin` | Generado con Meshy para este proyecto | — | según plan de Meshy | Ver el estado de la licencia de Meshy arriba |
| `knife_tactical` (Cuchillo táctico), `knife_combat` (Cuchillo de combate) | "knife Animated" ([Sketchfab](https://sketchfab.com/3d-models/knife-animated-f3140db917cc43389c14b5b2536c1dc8)) y "knife animated" ([Sketchfab](https://sketchfab.com/3d-models/knife-animated-e5db6b73878f4123baa48cea6d9af84c)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Solo el cuchillo de cada pack de primera persona (`tools/import_fp_pack.mjs`, `melee.export`): hoja hacia +Z con el filo abajo, en metros, texturas a 512 px; para tercera persona, botín y armería (en la mano se usa su pack, ver "Primera persona") |
| `m2_50cal`, `mortar_60mm`, `tatuco` | CocoraStrike (daycoder-dc), generados con Meshy | daycoder-dc | sin licencia declarada | Ver el estado de la licencia arriba. `m2_50cal`: las dos patas del bípode van en nodos aparte (`tools/split_m2_legs.mjs`, mismos vértices y textura) para plegarlas al llevarla |
| `vehicles/camion_misiles`, `vehicles/tanque`, `vehicles/buggy_militar` | Los mismos modelos de Meshy del proyecto (importados con `tools/import_meshy_vehicle.mjs`) | — | según plan de Meshy | Solo se les quitan triángulos: los misiles, los pistones y las ventanas opacas del camión (`tools/split_truck_missiles.mjs`) y las orugas fundidas del tanque, con su cañón enderezado (`tools/split_tank_tracks.mjs`), y el fardo y los travesaños donde va el artillero del buggy (`tools/open_buggy_hatch.mjs`). Lo que se pone en su lugar (misiles, rieles, elevadores, orugas, cabinas) está hecho por código en `client/js/world/vehicle*.js`. La torreta del Humvee lleva `m2_50cal` |

## Miras y silenciador (`attachments/`)

| Archivo | Fuente | Autor | Licencia | Cambios |
|---|---|---|---|---|
| `red_dot`, `holo`, `prism_3x`, `scope_6x`, `suppressor` | `assets/attachments/` de [zees-games/fc-weapons](https://github.com/zees-games/fc-weapons) (modelados en Blender con `tools/build_small_parts.py` de ese repositorio) | TMC (trabajo propio de fc-weapons) | CC0 1.0 | Reimportados con `tools/import_cc0_weapon.mjs --tex 512 --drop reticle,reticle_ring --grey-tex 200,0.35`: solo la textura de color, pasada a gris neutro con poco contraste (el cliente la tiñe de aluminio negro anodizado), sin la retícula propia del modelo (el juego dibuja la suya), compresión meshopt. El cliente funde las piezas por material. Punto rojo → `red_dot`; holográfica → `holo`; 2.5x y 3x → `prism_3x`; 4x → `scope_6x` (con el micro punto rojo del juego encima) |

## Primera persona: brazos + arma animados (`fp/`)

Packs de Sketchfab con brazos y arma animados por su autor, convertidos con `tools/import_fp_pack.mjs` (configuración
en `tools/fp_packs.json`; cámara, boca, línea de mira y riel medidos en `fp/packs.json`). Cambios comunes: clips cortados
a su tramo y renombrados (`draw`, `idle`, `fire`, `reload`…), pose quieta (`idle`) sacada de un fotograma del pack, rig
en metros con la cámara del animador (o la elegida, si el pack no la trae) en el
origen y el arma a tamaño real (por la distancia entre alza y punto de
mira), texturas en JPEG a 1024 px (color) y 512 px (relieve, metal/rugosidad), compresión meshopt y nodos que no se ven
en primera persona descartados.

Ropa del personaje en esos brazos (`fp/outfit/`, `tools/build_fp_outfits.mjs`): una máscara por material de brazos de
cada pack (PNG de 256 px sacado de su atlas y de su malla: distancia a la muñeca, guante o piel y la luz media del
color; obra derivada de las texturas de cada pack, misma licencia y autor) y una muestra de tela de 128 px por
personaje recortada de su propio modelo (`characters/`, mismos créditos que el personaje).

Fuentes (no se suben al repo; dónde dejarlas: `tools/fp_packs.json`, campo `download` de cada pack, relativas a
`~/Downloads` o a `--src`/`FP_PACKS_SRC`): botón "Download 3D Model" de cada página de Sketchfab. Las descargas en
glTF y en formato original (FBX + texturas) son la misma obra con la misma licencia CC BY 4.0.

| Archivo | Fuente | Autor | Licencia | Cambios |
|---|---|---|---|---|
| `assault_rifle.glb` (M4A1) | "M4 - FPS Weapon Animations Pack (v.1)" ([Sketchfab](https://sketchfab.com/3d-models/m4-fps-weapon-animations-pack-v1-662fc74dda2646cfb48fc610705768ef)) | [BarcodeGames](https://sketchfab.com/barcodegames) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF): materiales especular/brillo pasados a metal/rugosidad (con metal y rugosidad del arma corregidos: el pack trae especular 0), 5 clips cortados de una sola línea de tiempo (Draw, Fire, Reload, Reload_Empty, Holster), `idle` = primer fotograma de Fire |
| `rifle.glb` (AK-47) | "AKM reload animation" ([Sketchfab](https://sketchfab.com/3d-models/akm-reload-animation-5e5b027e946c45658eea4342876645f8)) | [Vlasov Daniil](https://sketchfab.com/dan741vlasov) | **CC BY 4.0** | Del FBX original del pack con sus texturas (descarga "formato original" de Sketchfab, `akm-reload-animation.zip`: misma obra CC BY 4.0; en el GLB de Sketchfab la piel de los brazos sale rota en three.js); solo trae la recarga: `idle` = su primer fotograma; sacar y disparo los completa el cliente |
| `pistol.glb` (Beretta) | "animated pistol" ([Sketchfab](https://sketchfab.com/3d-models/animated-pistol-bd896167e7ca44f19597d3afe6a8d83f)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con el movimiento de las piezas y los brazos (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas; escalada a tamaño real; la recarga táctica es la del tope con la corredera quieta (el pack solo trae recargas en vacío) |
| `revolver.glb` | "revolver animated" ([Sketchfab](https://sketchfab.com/3d-models/revolver-animated-a34b6d0ddc774744bc3567d6afc0878f)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con el movimiento de las piezas y los brazos (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas; recarga por fases (abrir, una bala, cerrar) |
| `shotgun.glb` (de corredera) | "shotgun animated" ([Sketchfab](https://sketchfab.com/3d-models/shotgun-animated-c3d3cf425869463a84d650c15e3af0d2)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con el movimiento de las piezas y los brazos (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas; recarga cartucho a cartucho (preparar, un cartucho, final, bombeo). De las dos escopetas del autor se usa esta (la otra, [shotgun-animated-eb711e05…](https://sketchfab.com/3d-models/shotgun-animated-eb711e053b47404b9feb5370c0afba85), no se sube) |
| `smg.glb` | "fps animated smg" ([Sketchfab](https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con el movimiento de las piezas y los brazos (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas |
| `arms.glb` (brazos sin arma) | "fps animated smg" ([Sketchfab](https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Solo los brazos del mismo pack del subfusil (sin el arma ni animaciones; la pose de reposo es su quieto) para las armas sin pack propio (`tools/import_fp_pack.mjs arms`); las poses de dedos de `client/js/player/fpGripPoses.js` están copiadas de los clips del subfusil y del revólver (`tools/measure_fp_grips.mjs`) |
| `fists.glb` (machete cafetero y Cuchillo táctico) | "knife Animated" ([Sketchfab](https://sketchfab.com/3d-models/knife-animated-f3140db917cc43389c14b5b2536c1dc8)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con la punta del cuchillo y las muñecas (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas; con el machete cafetero el cuchillo del pack se oculta y el machete se cuelga de su mano (`client/js/player/fpMelee.js`) |
| `fists_combate.glb` (Cuchillo de combate) | "knife animated" ([Sketchfab](https://sketchfab.com/3d-models/knife-animated-e5db6b73878f4123baa48cea6d9af84c)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con la punta del cuchillo y las muñecas (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas |
| `sniper.glb` (cerrojo con telescópica) | "sniper animated" ([Sketchfab](https://sketchfab.com/3d-models/sniper-animated-04f3b1160fb84c159030bec4e21b3780)) | [DJMaesen](https://sketchfab.com/bumstrum) | **CC BY 4.0** | Del GLB de Sketchfab (descarga glTF); todo en una sola línea de tiempo: clips cortados por tramos medidos con el movimiento de las piezas y los brazos (ver `tramos` en `tools/fp_packs.json`); el pack no trae cámara (brazos para Unity): encuadre en cadera elegido con capturas; la recarga en vacío junta el cambio de cargador con el cerrojo del disparo |

## Animaciones del soldado: Universal Animation Library (`characters/soldier_ual.anim.glb`)

| Archivo | Fuente | Autor | Licencia | Cambios |
|---|---|---|---|---|
| `soldier_ual.anim.glb` (brazada de crol, reacción a impacto en el pecho y en la cabeza) | Universal Animation Library [Standard] ([quaternius.com](https://quaternius.com/packs/universalanimationlibrary.html), [OpenGameArt](https://opengameart.org/content/universal-animation-library)) | [Quaternius](https://quaternius.com) | **CC0 1.0** | Clips `Swim_Fwd_Loop`, `Hit_Chest` y `Hit_Head` del GLB de Godot pasados del rig de Rigify al esqueleto de 24 huesos de Meshy (`tools/build_ual_anims.mjs`); la brazada con la cadera subida hasta la superficie del agua |

## Atribución obligatoria (CC BY 4.0)

"MP5 submachine gun" por **Rotuma**, publicado en Sketchfab
(https://sketchfab.com/3d-models/mp5-submachine-gun-a73b61932a0e4eecb5db5c63c158aa24), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Obtenido a través de
[zees-games/fc-weapons](https://github.com/zees-games/fc-weapons), que lo separó en cuerpo, cerrojo y cargador.
Cambios: reimportado con `tools/import_cc0_weapon.mjs` (textura de color a 1024 px en JPEG más normales y metal/rugosidad a 256 px, compresión meshopt,
piezas separadas conservadas, nodos sobrantes descartados).
"M4 - FPS Weapon Animations Pack (v.1)" por **BarcodeGames** (https://sketchfab.com/barcodegames), publicado en
Sketchfab (https://sketchfab.com/3d-models/m4-fps-weapon-animations-pack-v1-662fc74dda2646cfb48fc610705768ef), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/assault_rifle.glb`.

"AKM reload animation" por **Vlasov Daniil** (https://sketchfab.com/dan741vlasov), publicado en Sketchfab
(https://sketchfab.com/3d-models/akm-reload-animation-5e5b027e946c45658eea4342876645f8), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido desde su FBX (descarga
"formato original" de la misma página, misma licencia) con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/rifle.glb`.

"animated pistol" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/animated-pistol-bd896167e7ca44f19597d3afe6a8d83f), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/pistol.glb`.

"revolver animated" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/revolver-animated-a34b6d0ddc774744bc3567d6afc0878f), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/revolver.glb`.

"shotgun animated" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/shotgun-animated-c3d3cf425869463a84d650c15e3af0d2), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/shotgun.glb`.

"fps animated smg" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/smg.glb`; sus brazos sin el arma → `fp/arms.glb`.

"sniper animated" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/sniper-animated-04f3b1160fb84c159030bec4e21b3780), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/sniper.glb`.

"knife Animated" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/knife-animated-f3140db917cc43389c14b5b2536c1dc8), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/fists.glb` (en el juego, el Cuchillo táctico y el
machete cafetero con sus brazos y sus golpes); su cuchillo suelto → `weapons/knife_tactical.glb`.

"knife animated" por **DJMaesen** (https://sketchfab.com/bumstrum), publicado en Sketchfab
(https://sketchfab.com/3d-models/knife-animated-e5db6b73878f4123baa48cea6d9af84c), con licencia
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Cambios: convertido con
`tools/import_fp_pack.mjs` (ver "Primera persona" arriba) → `fp/fists_combate.glb` (el Cuchillo de combate); su
cuchillo suelto → `weapons/knife_combat.glb`.
