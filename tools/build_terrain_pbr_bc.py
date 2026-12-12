"""tools/build_terrain_pbr_bc.py

Comprime las texturas PBR del terreno (los JPEG de tools/build_terrain_pbr.py) a los formatos que la GPU lee tal cual,
en arreglo (una capa por suelo) y con todos sus mipmaps:
  terrain_albedo.bc.gz  BC1/DXT1 sRGB, 1024 px   (0,5 bytes por píxel en la GPU)
  terrain_normal.bc.gz  BC5/RGTC2 (X, Y), 512 px  (Z se reconstruye en el shader)
  terrain_orm.bc.gz     BC5/RGTC2 (oclusión, rugosidad), 512 px
En memoria de video el terreno pasa de ~84 MB (RGBA sin comprimir) a ~9 MB. Sin S3TC/RGTC (móviles) el juego usa
los JPEG (client/js/world/terrainPbr.js).

El codificador es el de Pillow (DDS DXT1/BC5); de cada DDS se toman solo los bloques. Comprimido con gzip porque el
servidor no comprime: el navegador lo abre con DecompressionStream.

Formato (little endian): 'CSBC', versión 1, formato (1 = BC1, 5 = BC5), ancho, alto, capas, niveles, 0; luego por
nivel (del mayor al menor) los bloques de cada capa seguidos. Filas de abajo hacia arriba (como flipY en three).

Uso: python -P tools/build_terrain_pbr_bc.py
"""
import gzip
import io
import os
import struct

from PIL import Image

DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'client', 'assets', 'textures', 'terrain_pbr')
# Mismo orden que TERRAIN_PBR_LAYERS en client/js/world/terrainPbr.js
LAYERS = ['cobble', 'trail', 'sand', 'riverbed', 'rock', 'soil', 'grass']
FORMATS = {'DXT1': (1, 8), 'BC5': (5, 16)}  # código en el archivo, bytes por bloque de 4x4


def blocks(im, fmt):
    """Bloques comprimidos de una imagen (lado >= 4). Los niveles de 2 y 1 px se repiten hasta 4x4: un solo bloque."""
    w, h = im.size
    if w < 4 or h < 4:
        pad = Image.new(im.mode, (4, 4))
        for y in range(0, 4, h):
            for x in range(0, 4, w):
                pad.paste(im, (x, y))
        im = pad
    buf = io.BytesIO()
    im.save(buf, format='DDS', pixel_format=fmt)
    data = buf.getvalue()
    n = max(1, w // 4) * max(1, h // 4) * FORMATS[fmt][1]
    return data[-n:]  # tras la cabecera DDS (y la DX10 en BC5)


def build(kind, fmt, size):
    images = []
    for name in LAYERS:
        im = Image.open(os.path.join(DIR, f'{name}_{kind}.jpg')).convert('RGB')
        if im.size != (size, size):
            im = im.resize((size, size), Image.LANCZOS)
        images.append(im.transpose(Image.FLIP_TOP_BOTTOM))
    levels = size.bit_length()  # 1024 -> 11 niveles (1024 ... 1)
    out = bytearray(struct.pack('<4s7I', b'CSBC', 1, FORMATS[fmt][0], size, size, len(LAYERS), levels, 0))
    for lv in range(levels):
        s = max(1, size >> lv)
        for im in images:
            mip = im if s == size else im.resize((s, s), Image.BOX)
            out += blocks(mip, fmt)
    path = os.path.join(DIR, f'terrain_{kind}.bc.gz')
    with open(path, 'wb') as f:
        f.write(gzip.compress(bytes(out), 9, mtime=0))
    print(f'terrain_{kind}.bc.gz  {fmt} {size} px x {len(LAYERS)} capas, {levels} niveles: '
          f'GPU {len(out) // 1024} KB, archivo {os.path.getsize(path) // 1024} KB')


build('albedo', 'DXT1', 1024)
build('normal', 'BC5', 512)
build('orm', 'BC5', 512)
