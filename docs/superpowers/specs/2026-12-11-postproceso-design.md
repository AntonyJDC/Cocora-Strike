# Postproceso con pmndrs/postprocessing (brillo, color y viñeta)

**Fecha:** 2026-12-11 · **Estado:** implementado en `dev-dairo` (sin comitear)

## Por qué
El fuego, las explosiones de three.quarks, los fogonazos y las luces se veían planos. Un brillo (bloom) suave en lo
que de verdad brilla les da presencia sin tocar el resto de la escena.

## Qué se hizo
- Dependencia `postprocessing` ^6.39.6 (compatible con three 0.187; peer `<0.188`). Servida en
  `/vendor/postprocessing` (server/index.js) y en el import map de `client/index.html`.
- `client/js/core/postFx.js`:
  - `postFxConfig(presetId, settings)`: `{ bloom, grade }` solo en calidad **media** y **alta**; `null` si no hay
    nada encendido.
  - `createPostFx(renderer, { bloom, grade })`: `EffectComposer` (búferes HalfFloat, sin profundidad) con
    `SourcePass` (copia la textura de la escena del reescalado) + `EffectPass(RcasEffect, BloomEffect,
    HueSaturationEffect, BrightnessContrastEffect, VignetteEffect)` a pantalla, con solo los efectos encendidos.
  - RCAS va primero: lee los vecinos del búfer de entrada y el píxel central tiene que ser el mismo color.
  - Bloom: `mipmapBlur`, umbral de luminancia lineal 0,6 con transición de 0,25, intensidad 1,1, radio 0,7.
  - Color: saturación +0,1 y contraste +0,06. Viñeta: offset 0,4, oscuridad 0,4.
  - `RcasEffect`: la misma nitidez RCAS (FSR 1) que hacía el reescalado, como efecto de pmndrs (CONVOLUTION).
- `SceneUpscaler.setPostFx(postFx|null)` (core/upscaler.js): con postproceso la escena siempre va a la textura
  (también a escala 1) y el compositor reemplaza el pase de reescalado.
- Ajustes `bloom` y `colorGrade` (por defecto encendidos) en core/settings.js, casillas «Brillo en fuego,
  explosiones y luces» y «Color cinematográfico y viñeta» en Ajustes › Gráficos. main.js crea un compositor nuevo
  cuando cambia la combinación (al cambiar ajustes o calidad).
- El arma en primera persona y el HUD se dibujan después: no llevan brillo.

## Fuera de alcance
- WebGPU (el postproceso solo existe con WebGLRenderer).
- Calidades mínima y baja (coste en GPUs débiles).
- LUT de color propia o look por hora del día.

## Verificación
- `test/postFx.test.js` (presets, combinaciones y ajustes guardados).
- Capturas: en el menú de día no cambia ningún píxel de cielo, nubes ni pasto; en un arnés, un punto blanco y una
  esfera amarilla brillante reciben halo y un cubo gris no.
- Nota: la textura de la escena es UnsignedByte (sRGB), así que los valores HDR > 1 se recortan antes del brillo.
