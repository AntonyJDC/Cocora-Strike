"""tools/build_terrain_pbr.py

Terreno PBR (por defecto en el juego; ?toon vuelve al toon): por cada capa del suelo, tres JPEG a partir de los sets CC0 de ambientCG (1K-JPG):
  <capa>_albedo.jpg  color (sRGB), 1024 px
  <capa>_normal.jpg  normal en convención OpenGL (verde hacia arriba), 1024 px
  <capa>_orm.jpg     R = oclusión ambiental, G = rugosidad, B = 0, 512 px
Son las mismas fuentes que tools/build_terrain_textures.py (mismo aspecto de base), ahora con relieve y rugosidad.

Descarga de cada set: https://ambientcg.com/get?file=<Id>_1K-JPG.zip (CC0, sin atribución obligatoria).
Uso: python -P tools/build_terrain_pbr.py <carpeta con una subcarpeta por Id descomprimida>
"""
import os
import sys

from PIL import Image

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'client', 'assets', 'textures', 'terrain_pbr')
# Mismo orden que TERRAIN_PBR_LAYERS en client/js/world/terrainPbr.js (índice de la capa en las texturas en arreglo)
MAP = {
    'cobble': 'PavingStones150',
    'trail': 'Ground068',
    'sand': 'Ground080',
    'riverbed': 'Gravel041',
    'rock': 'Rock058',
    'soil': 'Ground048',
    'grass': 'Grass004',
}
SIZE = 1024
ORM_SIZE = 512


def load(asset_id, kind, mode):
    im = Image.open(os.path.join(SRC, asset_id, f'{asset_id}_1K-JPG_{kind}.jpg')).convert(mode)
    if im.height * 2 == im.width:
        # Textura 2:1 (adoquín): se apila dos veces para una tesela cuadrada sin deformar las piedras
        stacked = Image.new(mode, (im.width, im.width))
        stacked.paste(im, (0, 0))
        stacked.paste(im, (0, im.height))
        im = stacked
    return im


def save(im, name, size, quality):
    im = im.resize((size, size), Image.LANCZOS)
    path = os.path.join(OUT, name)
    im.save(path, 'JPEG', quality=quality, optimize=True)
    return os.path.getsize(path) // 1024


os.makedirs(OUT, exist_ok=True)
for name, asset_id in MAP.items():
    a = save(load(asset_id, 'Color', 'RGB'), f'{name}_albedo.jpg', SIZE, 85)
    n = save(load(asset_id, 'NormalGL', 'RGB'), f'{name}_normal.jpg', SIZE, 90)
    ao = load(asset_id, 'AmbientOcclusion', 'L')
    rough = load(asset_id, 'Roughness', 'L')
    zero = Image.new('L', ao.size, 0)
    o = save(Image.merge('RGB', (ao, rough.resize(ao.size), zero)), f'{name}_orm.jpg', ORM_SIZE, 90)
    print(f'{name:8s} <- {asset_id:16s} albedo {a} KB, normal {n} KB, orm {o} KB')
