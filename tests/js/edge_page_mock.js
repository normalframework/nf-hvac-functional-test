// A made Normal Framework that serves the packaged page and answers its calls, so that the real package runs in a real browser.
//
//   node tests/js/edge_page_mock.js <port> <package folder> [scene]
//
// Points, BACnet reads, commands and stored keys come from nf_edge_double.js. The packaged eplus-twin hook runs in this process. Every
// answer carries X-Test-Double. GET /made/log lists all calls that were not a GET; POST /made/scene {"name"} changes the scene.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createDouble } = require('./nf_edge_double.js');
const { enable } = require('./edge_device.js');
const twin = path.join(__dirname, '..', '..', 'energyplus-twin', 'edge');
const service = require(path.join(twin, 'service.js'));
const ports = require(path.join(twin, 'nf_ports.js'));
const { createOutputs } = require(path.join(twin, 'nf_outputs.js'));
const { createFakeOutputs } = require(path.join(twin, 'fake_outputs.js'));
const { createHealth } = require(path.join(twin, 'health.js'));
const DEVICE = { '/proc/meminfo': 'MemTotal: 945364 kB\nMemAvailable: 317440 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n', '/proc/loadavg': '0.52 0.44 0.40 1/210 4242', '/sys/class/thermal/thermal_zone0/temp': '53692' };

const pin = (uuid, object) => ({ uuid, object, device: { id: '11', mac: '0b0b011' } });
const BINDINGS = [
  { id: 'zone_temp', real_point: 'MADE ZONE TEMP' }, { id: 'outdoor_temp', real_point: 'MADE OUTDOOR' },
  { id: 'heat_call', real_point: 'MADE HEAT', pin: pin('u-heat', 'bo.401') }, { id: 'cool_call', real_point: 'MADE COOL', pin: pin('u-cool', 'bo.402') },
];

function createPage(folder, { config = {} } = {}) {
  let offset = 0; // the clock of the double can jump, to make an old state
  const clock = { now: () => Date.now() + offset };
  const nf = createDouble({ clock });
  const root = path.resolve(folder, 'static') + path.sep;
  const page = { nf, clock, config: { ...JSON.parse(fs.readFileSync(path.join(root, 'twin_config.json'), 'utf8')), bindings: BINDINGS, ...config }, requests: [] };
  const seen = () => { nf.see('u-zone', 68.2); nf.see('u-oat', 30); };
  seen();
  const points = ports.createPoints(nf.http, clock);
  const edge = (allowed) => service.create({ clock, store: ports.createStore(nf.http), fakeOutputs: null, health: createHealth({ clock, cores: 4, read: (p) => DEVICE[p] }), inputs: ports.createInputs(nf.http, points), outputs: (c) => createOutputs(nf.http, points, c, { allowed, pause: async () => undefined }) });
  const named = Object.fromEntries([['zone', 'zone_temp'], ['heat', 'heat_call'], ['cool', 'cool_call']].map(([k, id]) => { const b = BINDINGS.find((x) => x.id === id); return [k, { name: b.real_point, pin: b.pin || pin('u-zone', 'ai.301') }]; }));

  /** What a person could find on the device. Each begins from a clean one. */
  page.scenes = {
    clean: async () => { nf.commands.clear(); nf.arrays.clear(); nf.keys.clear(); nf.stuck.clear(); nf.faults = {}; offset = 0; seen(); page.config.bindings = BINDINGS; },
    shadow: async () => { await page.scenes.clean(); const s = edge(false); await s.operate({ action: 'configure', by: 'made', config: { mode: 'shadow', ...named } }); await s.tick(); },
    cold: async () => { await page.scenes.clean(); nf.see('u-zone', 60); const s = edge(false); await s.operate({ action: 'configure', by: 'made', config: { mode: 'shadow', ...named } }); await s.tick(); },
    /** The service holds the heating output, as a later version could. Its other name is on purpose: nobody can do this with the packaged hook. */
    heating: async () => {
      await page.scenes.clean();
      const s = edge(true);
      nf.see('u-zone', 60);
      await s.operate({ action: 'configure', by: 'made', config: { mode: 'field', tz: 'UTC', schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }], ...named, limits: { min_off_s: 0, changeover_s: 0 }, approval: { by: 'made', valid_until: new Date(clock.now() + 86400000).toISOString() } } });
      await enable(s, 'made');
      await s.tick();
    },
    /** Bench mode: a made house and made relays. */
    bench: async () => {
      await page.scenes.clean();
      const bench = { read: async () => ({ run: { id: 'made', step: 1, at: clock.now() }, zone_c: 18, at: clock.now() }), write: async () => {} };
      const s = service.create({ clock, store: ports.createStore(nf.http), fakeOutputs: createFakeOutputs({ clock }), bench, inputs: ports.createInputs(nf.http, points), outputs: () => null, health: createHealth({ clock, cores: 4, read: (p) => DEVICE[p] }) });
      await s.operate({ action: 'configure', by: 'made', config: { mode: 'bench', limits: { min_off_s: 0, changeover_s: 0 } } });
      await enable(s, 'made');
      await s.tick();
    },
    both: async () => { await page.scenes.clean(); nf.array('u-heat')[11] = 1; nf.array('u-cool')[11] = 1; },
    higher: async () => { await page.scenes.heating(); nf.array('u-heat')[4] = 0; },
    occupied: async () => { await page.scenes.clean(); nf.array('u-cool')[7] = 1; },
    silent: async () => { await page.scenes.shadow(); const raw = JSON.parse(Buffer.from(nf.keys.get('energyplus-twin/edge/status'), 'base64').toString()); raw.tick_at -= 3600000; nf.keys.set('energyplus-twin/edge/status', Buffer.from(JSON.stringify(raw)).toString('base64')); },
    twice: async () => { await page.scenes.clean(); page.config.bindings = BINDINGS.map((b) => (b.id === 'heat_call' ? { ...b, real_point: 'TWICE' } : b)); },
    moved: async () => { await page.scenes.clean(); page.config.bindings = BINDINGS.map((b) => (b.id === 'heat_call' ? { ...b, pin: { ...b.pin, device: { id: '12' } } } : b)); },
    unreviewed: async () => { await page.scenes.clean(); page.config.bindings = BINDINGS.map(({ pin: _p, ...b }) => b); },
    offline: async () => { await page.scenes.clean(); nf.faults.readproperty = 503; },
    noarray: async () => { await page.scenes.clean(); nf.arrays.set('u-heat', []); },
  };

  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'app.json'), 'utf8'));
  const hooks = new Map(manifest.hooks.filter((h) => h.mode === 'MODE_ON_REQUEST').map((h) => [h.id, { run: require(path.join(path.resolve(folder), h.entryPoint)), runs: [], points: h.points.globalVariables || [] }]));
  const base = '/api/v1/apps/energyplus-twin/hooks/';
  const files = '/api/v1/apps/static/energyplus-twin/';
  let pid = 0;
  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'X-Test-Double': 'edge_page_mock' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };

  page.server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://nf');
      const p = url.pathname;
      const body = raw ? JSON.parse(raw) : undefined;
      if (p === '/made/log') return send(res, 200, page.requests);
      if (p === '/made/scene') { await page.scenes[body.name](); page.requests.length = 0; nf.log.length = 0; return send(res, 200, {}); }
      if (p === '/made/config') { Object.assign(page.config, body); return send(res, 200, {}); }
      if (req.method !== 'GET') page.requests.push({ method: req.method, path: p, body });
      const [id, tail] = p.startsWith(base) ? p.slice(base.length).split('/') : [];
      const hook = hooks.get(id);
      if (hook && !tail && req.method === 'POST') {
        const run = { pid: String(++pid), state: 'STATE_RUNNING', args: body, events: [] };
        hook.runs.unshift(run);
        const gv = { byLabel: (label) => (hook.points.some((g) => g.label === label) ? { uuid: 'uuid-' + label, write: async () => undefined } : undefined) };
        hook.run({ sdk: { logEvent: (message) => run.events.push({ message: String(message) }), http: nf.http }, globalVariables: gv, args: body || {} }).then(() => { run.state = 'STATE_SUCCESS'; }, (e) => { run.state = 'STATE_ERROR'; run.events.push({ message: String(e.message || e) }); });
        return send(res, 200, { pid: run.pid });
      }
      if (hook && tail === 'runs') {
        const at = Number(url.searchParams.get('page_offset') || 0);
        return send(res, 200, { runs: hook.runs.slice(at, at + Number(url.searchParams.get('page_size') || 5)).map((r) => ({ pid: r.pid, state: r.state, args: r.args, results: { '': { state: r.state, returnValue: '', events: r.events } } })) });
      }
      if (p === files + 'twin_config.json') return send(res, 200, page.config);
      if (p.startsWith(files)) {
        const file = path.join(root, path.normalize(p.slice(files.length) || 'index.html'));
        if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'not in the package' });
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
        res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
        return res.end(fs.readFileSync(file));
      }
      return nf.handle(req.method, req.url, body).then((x) => send(res, 200, x), (e) => send(res, (e.response && e.response.status) || 500, { message: e.message }));
    });
  });
  page.listen = (port = 0) => new Promise((done) => page.server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${page.server.address().port}${files}index.html`)));
  page.close = () => { page.server.closeAllConnections(); page.server.close(); };
  return page;
}

module.exports = { createPage, BINDINGS };
if (require.main === module) {
  const page = createPage(process.argv[3]);
  page.scenes[process.argv[4] || 'shadow']().then(() => page.listen(Number(process.argv[2]))).then((url) => console.log(url));
}
