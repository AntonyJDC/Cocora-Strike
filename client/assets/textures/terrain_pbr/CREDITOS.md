# Texturas PBR del terreno

Sets CC0 de [ambientCG](https://ambientcg.com) (descarga `https://ambientcg.com/get?file=<Id>_1K-JPG.zip`),
procesados con `python -P tools/build_terrain_pbr.py <carpeta>`. Licencia CC0: uso libre, también comercial, sin
atribución obligatoria.

Por capa: `<capa>_albedo.jpg` (color, 1024 px), `<capa>_normal.jpg` (normal OpenGL, 1024 px) y `<capa>_orm.jpg`
(R = oclusión, G = rugosidad, 512 px). Las usa `client/js/world/terrainPbr.js` (por defecto; `?toon` en la URL vuelve al terreno toon).

En el juego se cargan comprimidas para la GPU: `terrain_albedo.bc.gz` (BC1), `terrain_normal.bc.gz` y
`terrain_orm.bc.gz` (BC5), generadas desde estos JPEG con `python -P tools/build_terrain_pbr_bc.py`. Los JPEG quedan
como fuente y como respaldo para GPUs sin S3TC/RGTC.

| Capa | Set de ambientCG | Uso |
|---|---|---|
| cobble | PavingStones150 | calles empedradas del pueblo |
| trail | Ground068 | senderos |
| sand | Ground080 | arena de la ribera |
| riverbed | Gravel041 | lecho del río |
| rock | Rock058 | acantilados, ruinas y cuevas |
| soil | Ground048 | terrazas cafeteras y aserradero |
| grass | Grass004 | detalle del pasto |
