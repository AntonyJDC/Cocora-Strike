// Archivos por HTTP (server/staticFiles.js): direcciones con versión que no se vuelven a preguntar, página que nunca se
// guarda sin preguntar, compresión y nada fuera de las carpetas servidas
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createStaticFiles } from '../server/staticFiles.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Un import escrito a trozos: test/importGraph.test.js revisa los de verdad, también en las pruebas. */
const imp = (names, from) => `import ${names}'${from}';\n`;

async function withSite(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocora-est-'));
  const put = (rel, text) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(f, old, old);
  };
  put('client/index.html', '<link rel="stylesheet" href="./style.css" /><script type="importmap">{"imports":{"lib":"/vendor/lib/lib.js"}}</script><script type="module" src="./js/main.js"></script>');
  put('client/style.css', 'body{}');
  put('client/js/main.js', `${imp('', './a.js')}${imp('{ x } from ', '/shared/b.js')}${imp('', 'lib')}${'// relleno\n'.repeat(400)}`);
  put('client/js/a.js', imp('{ y } from ', './deep/c.js').replace('import', 'export') + imp('', '../../shared/b.js'));
  put('client/js/deep/c.js', 'export const y = 1;\n');
  put('client/.env', 'secreto');
  put('client/assets/m.glb', Buffer.alloc(9000));
  put('shared/b.js', 'export const x = 1;\n');
  put('lib/package.json', '{"version":"1.0.0"}');
  put('lib/dist/lib.js', 'export {};\n');
  put('fuera.txt', 'secreto');
  const s = createStaticFiles({
    indexFile: path.join(dir, 'client/index.html'),
    cacheDir: path.join(dir, 'cache'),
    mounts: [{ url: '/', dir: path.join(dir, 'client') }, { url: '/shared', dir: path.join(dir, 'shared') }, { url: '/vendor/lib', dir: path.join(dir, 'lib/dist'), vendor: true }]
  });
  // remote: la compresión solo va a otras máquinas; aquí se finge que el cliente es otra
  let remote = '192.168.1.50';
  const server = http.createServer((req, res) => {
    const fake = Object.create(req, { socket: { value: { remoteAddress: remote } } });
    s.middleware(fake, res, () => res.writeHead(404).end('no'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    http.get({ port: server.address().port, host: '127.0.0.1', path: p, headers }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, h: res.headers, body: Buffer.concat(parts) }));
    }).on('error', reject);
  });
  try {
    await run({ get, put, s, dir, setRemote: (v) => { remote = v; } });
  } finally {
    s.dispose();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('la página lleva todo a direcciones con versión, precarga los módulos y nunca se guarda sin preguntar', async () => {
  await withSite(async ({ get, s }) => {
    const r = await get('/');
    const html = r.body.toString();
    const v = await s.currentVersion();
    assert.equal(r.h['cache-control'], 'no-cache');
    assert.ok(html.includes(`href="/v/${v}/client/style.css"`) && html.includes(`src="/v/${v}/client/js/main.js"`));
    assert.ok(html.includes(`window.__assetBase="/v/${v}"`));
    const map = JSON.parse(/importmap">([\s\S]*?)<\/script>/.exec(html)[1]).imports;
    assert.equal(map.lib, `/v/${v}/vendor/lib/lib.js`);
    assert.equal(map['/shared/'], `/v/${v}/shared/`, 'un solo módulo por archivo, se importe como se importe');
    const pre = [...html.matchAll(/modulepreload" href="([^"]+)"/g)].map((m) => m[1].replace(`/v/${v}`, '')).sort();
    assert.deepEqual(pre, ['/client/js/a.js', '/client/js/deep/c.js', '/client/js/main.js', '/shared/b.js', '/vendor/lib/lib.js']);
    for (const u of pre) assert.equal((await get(`/v/${v}${u}`)).status, 200, u);
    assert.equal((await get('/', { 'if-none-match': r.h.etag })).status, 304);
  });
});

test('con la versión de ahora vale un año; con otra se sirve lo de ahora, pero sin guardarlo', async () => {
  await withSite(async ({ get, put, s }) => {
    const v = await s.currentVersion();
    const ok = await get(`/v/${v}/js/a.js`);
    assert.equal(ok.h['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal((await get('/v/aaaaaaaaaaaa/js/a.js')).h['cache-control'], 'no-cache');
    const plain = await get('/js/a.js');
    assert.equal(plain.h['cache-control'], 'no-cache');
    assert.equal((await get('/js/a.js', { 'if-none-match': plain.h.etag })).status, 304);
    // Se edita con el servidor abierto: la página siguiente trae otra versión
    put('client/js/a.js', 'export const y = 2222;\n');
    let v2 = v;
    for (let i = 0; i < 100 && v2 === v; i++) {
      await new Promise((r) => setTimeout(r, 30));
      v2 = await s.currentVersion();
    }
    assert.notEqual(v2, v);
    assert.ok((await get('/')).body.toString().includes(`/v/${v2}/client/js/a.js`));
  });
});

test('texto y GLB comprimidos para otras máquinas, sin comprimir en la propia, y el contenido es el mismo', async () => {
  await withSite(async ({ get, setRemote }) => {
    const raw = await get('/js/main.js');
    assert.equal(raw.h['content-encoding'], undefined, 'sin Accept-Encoding');
    const br = await get('/js/main.js', { 'accept-encoding': 'gzip, br' });
    assert.equal(br.h['content-encoding'], 'br');
    assert.ok(br.body.length < raw.body.length / 2);
    assert.deepEqual(zlib.brotliDecompressSync(br.body), raw.body);
    const gz = await get('/assets/m.glb', { 'accept-encoding': 'gzip' });
    assert.equal(gz.h['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(gz.body).length, 9000);
    assert.equal((await get('/js/deep/c.js', { 'accept-encoding': 'br' })).h['content-encoding'], undefined, 'tan pequeño no gana nada');
    setRemote('127.0.0.1');
    assert.equal((await get('/js/main.js', { 'accept-encoding': 'br' })).h['content-encoding'], undefined);
  });
});

test('si algo borra los comprimidos del disco, se sirve el archivo y se vuelven a hacer', async () => {
  await withSite(async ({ get, dir }) => {
    const raw = await get('/js/main.js');
    const br = await get('/js/main.js', { 'accept-encoding': 'br' });
    assert.equal(br.h['content-encoding'], 'br');
    fs.rmSync(path.join(dir, 'cache'), { recursive: true });
    const r = await get('/js/main.js', { 'accept-encoding': 'br', 'if-none-match': 'otra' });
    assert.equal(r.status, 200);
    assert.equal(r.h['content-encoding'], undefined);
    assert.deepEqual(r.body, raw.body);
    assert.equal(r.h.etag, raw.h.etag, 'con la etiqueta de lo que se manda');
    const again = await get('/js/main.js', { 'accept-encoding': 'br' });
    assert.equal(again.h['content-encoding'], 'br');
    assert.deepEqual(zlib.brotliDecompressSync(again.body), raw.body);
  });
});

test('una petición de un trozo (Range) recibe el archivo entero, no un 404', async () => {
  await withSite(async ({ get, s }) => {
    const v = await s.currentVersion();
    for (const p of ['/', '/js/main.js', '/assets/m.glb', `/v/${v}/client/assets/m.glb`]) {
      const whole = await get(p);
      const r = await get(p, { range: 'bytes=0-99' });
      assert.equal(r.status, 200, p);
      assert.deepEqual(r.body, whole.body, p);
      assert.equal(r.h['accept-ranges'], 'none', p);
      assert.equal(r.h['content-range'], undefined);
    }
  });
});

test('nada fuera de las carpetas servidas ni archivos ocultos', async () => {
  await withSite(async ({ get, s }) => {
    const v = await s.currentVersion();
    for (const p of ['/../fuera.txt', '/%2e%2e/fuera.txt', '/..%2ffuera.txt', '/..%5cfuera.txt', '/shared/%2e%2e%2f%2e%2e/fuera.txt', `/v/${v}/..%2f..%2ffuera.txt`, '/.env', '/%00', '/%zz', '/no-existe.js', '/shared']) {
      const r = await get(p);
      assert.equal(r.status, 404, p);
      assert.ok(!r.body.includes('secreto'), p);
    }
  });
});

test('la página de verdad: cada import del juego está en la precarga una sola vez y existe', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  assert.match(src, /app\.use\(statics\.middleware\);/);
  const nm = (u, ...d) => ({ url: `/vendor/${u}`, dir: path.join(ROOT, 'node_modules', ...d), vendor: true });
  const s = createStaticFiles({
    indexFile: path.join(ROOT, 'client/index.html'),
    mounts: [
      { url: '/', dir: path.join(ROOT, 'client') }, { url: '/shared', dir: path.join(ROOT, 'shared') }, { url: '/Modelos 3D', dir: path.join(ROOT, 'Modelos 3D') },
      nm('three', 'three', 'build'), nm('three-addons', 'three', 'examples', 'jsm'), nm('three-mesh-bvh', 'three-mesh-bvh', 'build'), nm('three.quarks', 'three.quarks', 'dist'),
      nm('quarks.core', 'quarks.core', 'dist'), nm('postprocessing', 'postprocessing', 'build'), nm('animouse', 'animouse', 'dist'), nm('ferrsign', 'ferrsign', 'dist'),
      nm('delaunator', 'delaunator'), nm('robust-predicates', 'robust-predicates'), nm('rapier', '@dimforge', 'rapier3d-deterministic-compat', 'dist')
    ]
  });
  let body = '';
  await new Promise((resolve, reject) => s.middleware(
    { method: 'GET', url: '/', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    { setHeader() {}, writeHead() { return this; }, end(b) { body = String(b); resolve(undefined); } },
    reject
  ));
  const pre = [...body.matchAll(/modulepreload" href="\/v\/[\w-]{12}([^"]+)"/g)].map((m) => m[1]);
  s.dispose();
  assert.ok(pre.length > 200, `${pre.length} módulos`);
  assert.equal(new Set(pre).size, pre.length);
  for (const u of pre) assert.ok(fs.existsSync(/** @type {string} */ (s.resolve(u))), u);
  assert.deepEqual(s.missingImports(), [], 'todos los imports llevan a un archivo también bajo la versión');
  for (const u of ['/client/js/main.js', '/vendor/three/three.core.js', '/shared/mapData.js', '/vendor/postprocessing/index.js']) assert.ok(pre.includes(u), u);
});
