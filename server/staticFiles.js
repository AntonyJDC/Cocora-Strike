// server/staticFiles.js
// Archivos del juego por HTTP, pensado para el Wi-Fi de un teléfono:
//
// - Dirección con versión: la página pide todo bajo /v/<versión>/… y esa respuesta vale un año sin volver a preguntar
//   (immutable). La versión resume el código y los recursos (ruta, tamaño y fecha): al cambiar cualquiera, la página —que
//   nunca se guarda sin preguntar— trae direcciones nuevas. Nadie juega con JS viejo y la segunda visita no pide nada
//   (antes, ~500 preguntas «¿cambió?», una ida y vuelta cada una). Una versión que ya no es la de ahora se sirve igual, pero
//   sin guardar.
// - Sin versión (/js/…, /assets/…): como siempre, con ETag y preguntando cada vez (no-cache).
// - Texto y GLB comprimidos con brotli (o gzip), una vez por archivo y fuera del hilo del juego; en disco, no en memoria. En
//   la misma máquina (localhost) no se comprime: no hay red que ahorrar.
// - La página lleva además la lista de módulos (modulepreload): sin ella el navegador los va descubriendo import por
//   import, una ida y vuelta por nivel.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const TYPES = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.gz': 'application/gzip'
};
/** Lo que se comprime: texto, y los GLB (geometría sin comprimir: se quedan en la mitad). */
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.glb', '.gltf', '.bin']);
const MIN_COMPRESS_BYTES = 1400; // menos que un paquete: no gana nada
const MAX_COMPRESS_BYTES = 24 * 1024 * 1024;
/**
 * Los cambios de archivos los avisa el sistema (fs.watch): abrir la página no recorre nada. Aun así se vuelve a mirar cada
 * tanto, por si se perdió un aviso; sin avisos (sistema de archivos que no los da), cada poco.
 */
const RECHECK_MS = 30_000;
const RECHECK_UNWATCHED_MS = 1500;

/** @param {string} dir @param {(file: string) => void} visit */
async function walk(dir, visit) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  // A la vez, no una tras otra: con el servidor ocupado (armando un mapa) cada espera suelta costaba hasta 12 ms
  await Promise.all(entries.map((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return null;
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, visit) : visit(p);
  }));
}

/** ¿La petición viene de la misma máquina? */
const isLoopback = (ip = '') => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

/**
 * @param {{ mounts: { url: string, dir: string, vendor?: boolean }[], indexFile: string, cacheDir?: string }} opts
 *   mounts: prefijo de la dirección → carpeta (el más largo manda). vendor: paquete de node_modules (su versión es la de su
 *   package.json: no se recorre entero).
 */
export function createStaticFiles({ mounts, indexFile, cacheDir = path.join(os.tmpdir(), 'cocora-comprimidos') }) {
  // Bajo la versión, el código del cliente va en /client/, como en el repo: hay módulos que importan '../../../shared/…'. En la
  // raíz del sitio funcionaba porque el navegador ignora los '..' de más
  const root = mounts.find((m) => m.url === '/');
  const sorted = [...mounts, ...(root ? [{ ...root, url: '/client', alias: true }] : [])].sort((a, b) => b.url.length - a.url.length);
  /** Imports de módulos que no llevan a ningún archivo (solo para avisar: la página no arrancaría). */
  let missing = [];
  let version = '';
  let versionAt = -Infinity;
  /** Hora (ms) en que se empezó a mirar la versión de ahora: lo cambiado después no es de ella. */
  let versionWall = 0;
  let dirty = true;
  let watching = true;
  const watchers = [];
  for (const m of sorted) {
    if (m.vendor || m.alias) continue;
    try {
      const w = fs.watch(m.dir, { recursive: true }, () => { dirty = true; });
      w.on('error', () => { watching = false; });
      w.unref();
      watchers.push(w);
    } catch {
      watching = false;
    }
  }
  /** @type {Promise<string> | null} */
  let checking = null;
  /** @type {{ key: string, html: Buffer, etag: string, encoded: Map<string, Promise<Buffer>> } | null} */
  let page = null;
  /** @type {Map<string, Promise<string | null>>} compresiones en curso o hechas: clave → archivo comprimido */
  const compressed = new Map();

  /** Archivo del disco de una dirección (sin versión), o null si se sale de las carpetas. */
  function resolve(urlPath) {
    let p;
    try {
      p = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (p.includes('\0') || p.includes('\\')) return null;
    for (const m of sorted) {
      if (m.url !== '/' && p !== m.url && !p.startsWith(`${m.url}/`)) continue;
      const rel = path.posix.normalize(`/${m.url === '/' ? p : p.slice(m.url.length)}`);
      const file = path.join(m.dir, rel);
      const inside = path.relative(m.dir, file);
      return inside.startsWith('..') || path.isAbsolute(inside) || /(^|[\\/])\./.test(inside) ? null : file;
    }
    return null;
  }

  async function computeVersion() {
    const lines = [];
    const note = (file, st) => lines.push(`${file}|${st.size}|${Math.round(st.mtimeMs)}`);
    for (const m of sorted) {
      if (m.alias) continue;
      if (m.vendor) {
        // La carpeta servida es la de dentro del paquete (dist, build): su package.json está más arriba
        let dir = m.dir;
        while (!fs.existsSync(path.join(dir, 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const pkg = path.join(dir, 'package.json');
        const st = await fsp.stat(pkg).catch(() => null);
        if (st) note(m.url, st);
        continue;
      }
      await walk(m.dir, async (f) => {
        const st = await fsp.stat(f).catch(() => null);
        if (st) note(path.relative(m.dir, f), st);
      });
    }
    return crypto.createHash('sha256').update(lines.sort().join('\n')).digest('base64url').slice(0, 12);
  }

  /** Versión de ahora: se vuelve a calcular si algo cambió. */
  function currentVersion() {
    if (version && !dirty && performance.now() - versionAt < (watching ? RECHECK_MS : RECHECK_UNWATCHED_MS)) return Promise.resolve(version);
    if (checking) return checking;
    dirty = false;
    const started = Date.now();
    checking = computeVersion().then((v) => {
      version = v;
      versionWall = started;
      versionAt = performance.now();
      checking = null;
      return v;
    });
    return checking;
  }

  /** Módulos que alcanza js/main.js con imports estáticos (los del juego y los de terceros del importmap). */
  async function moduleList(html) {
    const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)?.[1] || '{"imports":{}}').imports;
    const seen = new Set();
    missing = [];
    const visit = async (/** @type {string} */ url) => {
      if (seen.has(url)) return;
      seen.add(url);
      const file = resolve(url);
      const src = file && await fsp.readFile(file, 'utf8').catch(() => null);
      if (src === null || src === undefined || src === false) {
        seen.delete(url);
        missing.push(url);
        return;
      }
      const queue = [];
      for (const m of src.matchAll(/^\s*(?:import|export)\b(?:[^'"`;()]*?\bfrom)?\s*['"]([^'"]+)['"]/gm)) {
        const spec = m[1];
        if (/^(\.|\/)/.test(spec)) queue.push(new URL(spec, `http://x${url}`).pathname);
        else if (map[spec]) queue.push(map[spec]);
        else {
          const prefix = Object.keys(map).find((k) => k.endsWith('/') && spec.startsWith(k));
          if (prefix) queue.push(map[prefix] + spec.slice(prefix.length));
        }
      }
      await Promise.all(queue.map(visit));
    };
    await visit('/client/js/main.js');
    if (missing.length) console.warn('[estáticos] imports sin archivo:', missing.join(', '));
    return [...seen].sort();
  }

  /** La página con todas sus direcciones bajo /v/<versión>/. */
  async function buildPage(v) {
    const src = await fsp.readFile(indexFile, 'utf8');
    const modules = await moduleList(src);
    const base = `/v/${v}`;
    const html = src
      .replace(/<script type="importmap">([\s\S]*?)<\/script>/, (_, json) => {
        const map = JSON.parse(json);
        for (const k of Object.keys(map.imports)) if (map.imports[k].startsWith('/')) map.imports[k] = base + map.imports[k];
        // Los import con ruta absoluta ('/shared/…') también van a la versión: un solo módulo por archivo
        for (const m of sorted) if (m.url !== '/' && !m.alias) map.imports[`${encodeURI(m.url)}/`] = `${base}${encodeURI(m.url)}/`;
        map.imports['/js/'] = `${base}/client/js/`;
        return `<script>window.__assetBase=${JSON.stringify(base)}</script>\n  <script type="importmap">${JSON.stringify(map)}</script>\n  ${modules.map((u) => `<link rel="modulepreload" href="${base}${u}">`).join('')}`;
      })
      .replace(/(<link rel="stylesheet" href=")\.\//g, `$1${base}/client/`)
      .replace(/(<script type="module" src=")\.\//g, `$1${base}/client/`);
    return Buffer.from(html);
  }

  /**
   * Archivo comprimido en el disco (lo crea la primera vez) y su tamaño, o null si no se pudo o no gana nada. También si lo
   * borraron (un limpiador de temporales): esta vez va sin comprimir y la siguiente se vuelve a hacer.
   */
  async function compressedFile(file, st, encoding) {
    const key = crypto.createHash('sha256').update(`${file}|${st.size}|${st.mtimeMs}|${encoding}|1`).digest('hex').slice(0, 32);
    let job = compressed.get(key);
    if (!job) {
      const target = path.join(cacheDir, `${key}.${encoding}`);
      job = (async () => {
        if (await fsp.stat(target).catch(() => null)) return target;
        const raw = await fsp.readFile(file);
        const out = encoding === 'br'
          ? await brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
          : await gzip(raw, { level: 6 });
        if (out.length > raw.length * 0.92) return null;
        await fsp.mkdir(cacheDir, { recursive: true });
        const tmp = `${target}.${process.pid}`;
        await fsp.writeFile(tmp, out);
        await fsp.rename(tmp, target);
        return target;
      })().catch((err) => {
        console.warn('[estáticos] sin comprimir:', path.basename(file), err?.message || err);
        return null;
      });
      compressed.set(key, job);
    }
    const target = await job;
    if (!target) return null;
    const done = await fsp.stat(target).catch(() => null);
    if (done) return { path: target, size: done.size };
    if (compressed.get(key) === job) compressed.delete(key);
    return null;
  }

  function encodingFor(req, ext, size) {
    if (!COMPRESSIBLE.has(ext) || size < MIN_COMPRESS_BYTES || size > MAX_COMPRESS_BYTES || isLoopback(req.socket.remoteAddress)) return null;
    const accept = String(req.headers['accept-encoding'] || '');
    return /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
  }

  /** Página de la versión de ahora (se arma una vez por versión; warm() la deja lista al arrancar). */
  async function currentPage() {
    const v = await currentVersion();
    if (page?.key !== v) {
      const html = await buildPage(v);
      page = { key: v, html, encoded: new Map(), etag: `"p-${crypto.createHash('sha256').update(html).digest('base64url').slice(0, 16)}"` };
    }
    return page;
  }

  async function sendPage(req, res) {
    const { html, etag, encoded } = await currentPage();
    res.setHeader('Accept-Ranges', 'none');
    res.setHeader('Content-Type', TYPES['.html']);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
    const enc = encodingFor(req, '.html', html.length);
    if (enc && !encoded.has(enc)) encoded.set(enc, /** @type {Promise<Buffer>} */ (enc === 'br' ? brotli(html) : gzip(html)));
    const body = enc ? /** @type {Buffer} */ (await encoded.get(enc)) : html;
    if (enc) res.setHeader('Content-Encoding', enc);
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function sendFile(req, res, file, immutable) {
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    const enc = encodingFor(req, ext, st.size);
    const alt = enc ? await compressedFile(file, st, enc) : null;
    const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}${alt ? `-${enc}` : ''}"`;
    res.setHeader('Content-Type', TYPES[ext] || 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'none'); // a una petición de un trozo (Range) se responde con el archivo entero
    // Cambió después de calcular la versión (alguien edita con el servidor abierto): que no se quede guardado un año
    const fresh = immutable && st.mtimeMs < versionWall;
    res.setHeader('Cache-Control', fresh ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', st.mtime.toUTCString());
    if (COMPRESSIBLE.has(ext)) res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return true;
    }
    if (alt) res.setHeader('Content-Encoding', enc);
    res.setHeader('Content-Length', alt ? alt.size : st.size);
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    const stream = fs.createReadStream(alt ? alt.path : file);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy()); // el navegador se fue a mitad
    stream.pipe(res);
    return true;
  }

  /** Middleware de Express (o de http): atiende lo suyo y deja pasar lo demás. */
  async function middleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let pathname = String(req.url).split('?')[0];
    if (pathname === '/' || pathname === '/index.html') return sendPage(req, res).catch(next);
    let immutable = false;
    const m = /^\/v\/([\w-]{12})(\/.*)$/.exec(pathname);
    if (m) {
      immutable = m[1] === version;
      pathname = m[2];
      req.url = pathname; // si no es un archivo suyo, lo de detrás ve la dirección sin versión
    }
    const file = resolve(pathname);
    if (!file) return next();
    try {
      if (!(await sendFile(req, res, file, immutable))) next();
    } catch (err) {
      next(err);
    }
  }

  return {
    middleware,
    currentVersion,
    resolve,
    missingImports: () => missing,
    /** Deja la versión y la página listas (al arrancar: la primera visita no espera). */
    warm: () => currentPage().then(() => undefined),
    dispose() {
      for (const w of watchers) w.close();
    }
  };
}
