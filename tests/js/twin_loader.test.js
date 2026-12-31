// Lesson 10 against a Normal Framework-like static server: .gz files arrive as application/x-gzip with no
// Content-Encoding. The framework is loaded by a <script> tag, which never goes through window.fetch, so the
// packaged framework must be plain JavaScript. The wasm and data files are fetched, so the bridge unpacks them.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const http = require('node:http');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python');

const ROOT = path.resolve(__dirname, '../..');
const L10 = path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
// A private folder: results/nf_app may hold the package that somebody is about to install.
const PACKAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-loader-'));
const OUT = path.join(PACKAGE, 'static');
const BRIDGE = path.join(L10, 'nf_app', 'static', 'unity_bridge.js');
const PREFIX = '/api/v1/apps/static/energyplus-twin/';
const UNITY = 'unity/';

function python() {
  return findPython();
}

function runPython(scriptArgs) {
  const exe = python();
  execFileSync(exe, pythonArgs(exe, scriptArgs), { stdio: 'inherit' });
}

// Serve like NF: .gz is application/x-gzip and nothing carries Content-Encoding.
function nfLikeServer() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.gz': 'application/x-gzip' };
  return http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const file = path.join(OUT, path.normalize(p.slice(PREFIX.length)));
    if (!p.startsWith(PREFIX) || !file.startsWith(OUT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
}

let server, base;
test.before(async () => {
  runPython([path.join(L10, 'deploy_nf.py'), '--package-only', '--engine', 'legacy-boptest', '--out', PACKAGE]);
  server = nfLikeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port + PREFIX;
});
test.after(() => { server.close(); fs.rmSync(PACKAGE, { recursive: true, force: true }); });

/** A page-like window whose fetch is the real network fetch, with the bridge installed. */
function pageWindow() {
  delete require.cache[require.resolve(BRIDGE)];
  const bridge = require(BRIDGE);
  const unityBase = base + UNITY;
  const win = { location: { href: unityBase }, fetch: (input, init) => fetch(typeof input === 'string' ? new URL(input, unityBase) : input, init) };
  const getJson = async (url) => (await win.fetch(url)).json();
  bridge.installFetch(win, getJson);
  return win;
}

test('the main index is the R3F twin; legacy Unity lives under unity/', () => {
  const main = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  assert.match(main, /name="twin-backend" content="nf"/);
  assert.doesNotMatch(main, /webgl\.loader\.js/);
  const html = fs.readFileSync(path.join(OUT, UNITY, 'index.html'), 'utf8');
  assert.match(html, /frameworkUrl: buildUrl \+ "\/webgl\.framework\.js"/);
  assert.doesNotMatch(html, /webgl\.framework\.js\.gz/);
  assert.match(html, /streamingAssetsUrl: TwinUnityUrl\(/);
  const framework = fs.readFileSync(path.join(OUT, UNITY, 'Build', 'webgl.framework.js'), 'utf8');
  assert.equal(framework.split('TwinUnityUrl(document.URL)').length - 1, 2);
  assert.ok(html.indexOf('unity_bridge.js') < html.indexOf('</head>'));
  assert.ok(html.indexOf('unity_bridge.js') < html.indexOf('webgl.loader.js"'));
});

test('the loader loads frameworkUrl with a <script> tag, so fetch interception cannot help it', () => {
  const loader = fs.readFileSync(path.join(OUT, UNITY, 'Build', 'webgl.loader.js'), 'utf8');
  assert.match(loader, /document\.createElement\("script"\);\w+\.src=\w+\.frameworkUrl/);
});

test('frameworkUrl is plain JavaScript that parses, even though NF sends no Content-Encoding', async () => {
  assert.ok(!fs.existsSync(path.join(OUT, UNITY, 'Build', 'webgl.framework.js.gz')));
  const r = await fetch(base + UNITY + 'Build/webgl.framework.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  assert.equal(r.headers.get('content-encoding'), null);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.notDeepEqual([bytes[0], bytes[1]], [0x1f, 0x8b]);
  const source = bytes.toString('utf8');
  new vm.Script(source); // throws SyntaxError on gzip bytes, like the browser alert
  assert.match(source, /unityFramework/);
});

test('gzip bytes served to a <script> tag are exactly what fails to parse', async () => {
  const gz = fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial05', 'webgl', 'Build', 'webgl.framework.js.gz'));
  assert.throws(() => new vm.Script(gz.toString('utf8')), SyntaxError);
});

test('codeUrl and dataUrl: fetched .gz without Content-Encoding comes back decompressed through the bridge', async () => {
  const win = pageWindow();
  for (const [name, type] of [['webgl.wasm.gz', 'application/wasm'], ['webgl.data.gz', 'application/octet-stream']]) {
    const raw = await fetch(base + UNITY + 'Build/' + name);
    assert.equal(raw.headers.get('content-type'), 'application/x-gzip');
    assert.equal(raw.headers.get('content-encoding'), null);
    const served = Buffer.from(await raw.arrayBuffer());
    assert.deepEqual([served[0], served[1]], [0x1f, 0x8b], name + ' is gzip on the wire');
    const r = await win.fetch('Build/' + name);
    assert.equal(r.headers.get('Content-Type'), type);
    const plain = Buffer.from(await r.arrayBuffer());
    assert.deepEqual(plain, zlib.gunzipSync(served), name);
    if (name.endsWith('.wasm.gz')) await WebAssembly.compile(plain);
  }
});

test('api/live next to the iframe page is answered by the bridge', async () => {
  const win = pageWindow();
  const r = await win.fetch('api/live');
  assert.equal(r.headers.get('Content-Type'), 'application/json');
  const body = await r.json();
  assert.equal(body.source, 'boptest');
  assert.ok('msg' in body);
});
