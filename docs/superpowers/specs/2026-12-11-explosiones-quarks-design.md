# Explosiones con three.quarks — diseño corto

Aprobado por Dairo el 2026-12-11 («si» a empezar con three.quarks en las explosiones).

## Intención
Que las explosiones (granadas, C4, Claymore, cohetes, morteros, molotov) se vean mucho mejor: bola de fuego con
textura y movimiento, humo que sube y se abre, chispas con estela y tierra levantada, en lugar de esferas lisas.

## Cómo
- Librería **three.quarks 0.18** (MIT; `quarks.core` incluido), servida como el resto en `/vendor/` con su entrada en
  el import map. Un `BatchedRenderer` en la escena dibuja todos los sistemas en pocas llamadas.
- **Solo con el renderizador WebGL** (el de por defecto). En el modo WebGPU experimental siguen los efectos actuales
  (three.quarks trae una versión WebGPU aparte; se deja para después).
- Módulo puro `client/js/world/explosionPlan.js`: qué capas lleva cada explosión y cuántas partículas según el tipo,
  el radio y la calidad gráfica (se prueba en Node). Módulo `client/js/world/quarksExplosions.js`: crea los sistemas
  (bola de fuego, humo, chispas, tierra) una vez, en un pool por capa, y en cada explosión toma uno libre, lo coloca
  y lo reinicia (sin crear objetos nuevos por explosión).
- Texturas generadas por código al arrancar (hoja de 4 dibujos: dos bocanadas de humo, llama y brillo): sin
  archivos nuevos ni licencias.
- Se conserva lo que ya funciona: destello de luz, núcleo blanco, onda de polvo, quemado en el suelo y paredes, humo de
  la granada de humo, aturdidora, granada fallida, áreas (humo que tapa la vista y fuego del molotov) y los rebufos
  de las armas pesadas. Lo nuevo reemplaza la bola de fuego naranja, las 6 bocanadas de humo y las 14 esquirlas.
- Calidad baja: menos partículas (la mitad).

## Verificación
Tests del plan en Node; capturas de una explosión de granada, cohete y molotov en momentos fijos con un arnés de
vista previa (`tools/fx_preview.html`), antes y después.

## No objetivos
Rebufos de lanzamiento, humo de áreas, trazadoras, impactos de bala, modo WebGPU (después, si gusta el resultado).

## Ampliación (2026-12-11, «si»): estelas y áreas
- **Estelas** del cohete y del Javelin (y del fantasma propio en primera persona): humo por metro recorrido
  (`trailPlan`: 8/m el cohete, 6/m el Javelin; la mitad en calidad baja) que se queda atrás, crece y se aclara. Antes,
  una bocanada de malla nueva cada 30 ms. Al reutilizar una estela se olvida la posición anterior del emisor (si no,
  dibujaba una raya de humo desde donde estaba).
- **Fuego del molotov**: lenguas estiradas hacia arriba repartidas por el área y humo oscuro que sube, en lugar de los
  conos y las bocanadas. Se conservan el quemado y la luz que titila.
- **Nube de humo** (granada de humo y humo de color del paquete aéreo): se conservan sus bolas, que son las que tapan la
  vista (también desde dentro), y se suman volutas con textura del mismo color.
- Las áreas se apagan un poco antes de terminar (1,2 s el fuego, 3,5 s el humo) para que las partículas mueran a la vez.
- Ruling: el emisor de las áreas es un punto que salta cada fotograma a un sitio al azar del círculo — girar un
  CircleEmitter para tumbarlo encogía y apagaba las partículas al dibujarlas. Ruling: los sistemas de three.quarks se
  dibujan con renderOrder 2 (después de quemados y ondas de polvo transparentes, que los tapaban).
