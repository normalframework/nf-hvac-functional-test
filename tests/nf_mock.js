// Local test double of the Normal Framework app/hook/point API used by Lesson 10 (not Normal Framework itself).
// Runs the real hooks (boptest-twin and eplus-twin) in this Node process and stores its virtual point writes in memory.
// Every answer carries X-Test-Double, so that reports can not present this as a live Normal Framework.
//
//   node nf_mock.js <port> [token]     with a token, requests need "Authorization: Bearer <token>"
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const L10 = path.join(__dirname, '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const manifest = require(path.join(L10, 'nf_app', 'app.legacy-boptest.json'));
const port = Number(process.argv[2] || 18090);
const token = process.argv[3] || '';
const packaged = path.join(process.env.NF_MOCK_PACKAGE || path.join(L10, 'results', 'nf_app'), 'static') + path.sep;
const NF_APP = 'boptest-twin';
const HOOKS = `/api/v1/apps/${NF_APP}/hooks/`;
const STATIC_APPS = [`/api/v1/apps/static/${NF_APP}/`, '/api/v1/apps/static/energyplus-twin/'];
const hooks = new Map(manifest.hooks.map((h) => {
  const labels = new Set(h.points.globalVariables.map((g) => g.label));
  const gv = { byLabel: (label) => (labels.has(label)
    ? { uuid: 'uuid-' + label, write: async ({ real }) => store(label, real, new Date().toISOString()) } : undefined) };
  return [h.id, { run: require(path.join(L10, 'nf_app', h.entryPoint)), gv, runs: [] }];
}));
const points = new Map();
// A made-up field sensor for ?zoneTemp=ZN-T: one value a minute.
const SENSOR = { name: 'ZN-T', uuid: 'uuid-ZN-T', protocolId: 'ai.1', units: 'DEGREES_FAHRENHEIT' };
const sensorAt = (t) => ({ ts: new Date(t).toISOString(), double: 69 + 1.5 * Math.sin(t / 2.4e6) });
let pid = 0;
const files = new Map();

// Like the real runs API: args are echoed, returnValue stays empty, and results and events only come on request.
const asRun = (run, results, logs) => ({ ...run, results: results ? { '': { state: run.state, returnValue: '', events: logs ? run.events : [],
  ...(run.failure ? { error: { message: run.failure } } : {}) } } : {}, events: undefined, failure: undefined });

const store = (label, real, ts) => points.set(label, { real, ts });
const sdkFor = (run) => ({ logEvent: (message) => { run.events.push({ message: String(message) }); }, http: { post: async (p, body) => {
  if (p !== '/api/v1/point/data') throw new Error('unexpected ' + p);
  store(body.uuid.replace('uuid-', ''), body.values[0].real, body.values[0].ts);
  return { data: { success: true } };
} } });

function send(res, code, body, type = 'application/json') {
  const raw = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'X-Test-Double': 'nf_mock' });
  res.end(raw);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', async () => {
    const p = url.pathname;
    const offset = Number(url.searchParams.get('page_offset') || 0);
    const size = Number(url.searchParams.get('page_size') || 100);
    if (token && req.headers.authorization !== 'Bearer ' + token) return send(res, 401, { error: 'unauthorized' });
    if (p === '/api/v1/apps' && req.method === 'GET') return send(res, 200, { applications: [{ id: NF_APP, status: 'STATUS_INSTALLED' }] });
    if (p.startsWith(`/api/v1/apps/${NF_APP}/files/`) && req.method === 'POST') {
      files.set(p, data.length);
      return send(res, 200, {});
    }
    const [hookId, tail] = p.startsWith(HOOKS) ? p.slice(HOOKS.length).split('/') : [];
    const hook = hooks.get(hookId);
    if (hook && !tail && req.method === 'POST') {
      const args = data ? JSON.parse(data) : {};
      const run = { pid: String(++pid), state: 'STATE_RUNNING', args, events: [] };
      hook.runs.unshift(run);
      hook.run({ sdk: sdkFor(run), globalVariables: hook.gv, args }).then(
        () => Object.assign(run, { state: 'STATE_SUCCESS' }),
        (e) => Object.assign(run, { state: 'STATE_ERROR', failure: String(e.message || e) }));
      return send(res, 200, { pid: run.pid });
    }
    if (hook && tail === 'runs') {
      const on = (k) => url.searchParams.get(k) === 'true';
      return send(res, 200, { runs: hook.runs.slice(offset, offset + size).map((r) => asRun(r, on('include_results'), on('include_logs'))) });
    }
    if (p === '/api/v1/point/points') {
      const layer = url.searchParams.get('layer');
      if (layer && layer !== 'automation' && layer !== 'default') return send(res, 200, { points: [] });
      if (layer === 'default') return send(res, 200, { points: offset ? [] : [{ ...SENSOR, latestValue: sensorAt(Date.now()) }] });
      const all = [...points.entries()].map(([name, v]) => ({ name, uuid: 'uuid-' + name, latestValue: v }));
      return send(res, 200, { points: all.slice(offset, offset + size) });
    }
    if (p === '/api/v1/point/data' && req.method === 'GET') {
      const uuid = url.searchParams.get('uuids') || '';
      const key = uuid.replace('uuid-', '');
      if (uuid === SENSOR.uuid) {
        const now = Date.now();
        const values = [];
        for (let t = Math.ceil(Math.max(now - 6 * 3600000, Date.parse(url.searchParams.get('from'))) / 60000) * 60000; t <= now; t += 60000) values.push(sensorAt(t));
        return send(res, 200, { data: [{ uuid, values }] });
      }
      const pt = points.get(key);
      if (!pt) return send(res, 200, { data: [] });
      return send(res, 200, { data: [{ uuid, values: [{ real: pt.real, ts: pt.ts }] }] });
    }
    const staticPrefix = STATIC_APPS.find((prefix) => p.startsWith(prefix));
    if (staticPrefix) {
      // The packaged viewer, when deploy_nf.py --package-only has built it: open this URL in a browser.
      const file = path.join(packaged, path.normalize(p.slice(staticPrefix.length)));
      if (!file.startsWith(packaged) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not packaged', 'text/plain');
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
      return send(res, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
    }
    return send(res, 404, { error: 'not found ' + p });
  });
}).listen(port, '127.0.0.1', () => console.log('nf mock on ' + port));