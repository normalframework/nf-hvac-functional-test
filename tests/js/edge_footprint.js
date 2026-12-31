// What one day of the packaged hook costs: memory and processor time of its own process, and nothing else.
//
//   node --expose-gc tests/js/edge_footprint.js PACKAGE/hooks/edge_twin.js [--minutes 1440] [--case shadow|twin_gone]
//
// The platform and the twin server are doubles in a second process. Time is made: a minute passes per call, so a day takes seconds.
// In a container with little memory and a slice of a core this shows whether the hook fits a small device. It is not that device.
'use strict';
const http = require('node:http');
const path = require('node:path');
const { fork } = require('node:child_process');

const arg = (name, other) => { const i = process.argv.indexOf('--' + name); return i < 0 ? other : process.argv[i + 1]; };
const MIN = 60000;
const START = Date.UTC(2026, 0, 12, 12, 0, 5);
const key = 'energyplus-twin/edge/config';

function doubles() {
  const { createDouble } = require('./nf_edge_double.js');
  let now = START;
  let up = true;
  let readings = 0;
  const nf = createDouble({ clock: { now: () => now } });
  nf.serve().then((platform) => {
    const twin = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (!up) return req.socket.destroy();
        const live = req.url.startsWith('/api/live');
        if (live) readings += (JSON.parse(raw || '{}').readings || []).length;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    }).listen(0, '127.0.0.1', () => process.send({ nf: platform.url, twin: 'http://127.0.0.1:' + twin.address().port }));
  });
  process.on('message', (m) => {
    if (m.stop) return process.exit(0);
    if (m.up !== undefined) up = m.up;
    if (m.config) nf.keys.set(key, Buffer.from(JSON.stringify(m.config)).toString('base64'));
    if (m.now) { now = m.now; nf.see('u-zone', 68 + Math.sin(now / 5e6), now); nf.see('u-oat', 30, now); }
    process.send({ done: true, readings, writes: nf.writes().length });
  });
}

async function main() {
  const minutes = Number(arg('minutes', 1440));
  const what = arg('case', 'shadow');
  const mb = (b) => Math.round((b / 1048576) * 10) / 10;
  const settle = () => { if (global.gc) { global.gc(); global.gc(); } return process.memoryUsage(); };
  const child = fork(__filename, ['--doubles'], { execArgv: [] });
  const next = () => new Promise((done) => child.once('message', done));
  const tell = async (m) => { const got = next(); child.send(m); return got; };
  const at = await next();
  const call = async (method, p, body, o) => {
    const r = await fetch(at.nf + p + (o && o.params ? '?' + new URLSearchParams(o.params) : ''), { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { response: { status: r.status, data } });
    return { data };
  };
  const sdk = { http: { get: (p, o) => call('GET', p, undefined, o), post: (p, b) => call('POST', p, b), delete: (p, o) => call('DELETE', p, undefined, o) }, logEvent: () => {} };
  await tell({ up: what !== 'twin_gone', now: START, config: { mode: 'shadow', tz: 'America/Chicago', twin_url: at.twin, zone: { name: 'MADE ZONE TEMP' }, weather: [{ id: 'outdoor_temp', name: 'MADE OUTDOOR' }] } });
  await call('GET', '/api/v1/point/configkeys?keys=' + encodeURIComponent(key)); // the HTTP client is loaded before the first measurement
  const empty = settle();
  const hook = require(path.resolve(process.argv[2]));
  let now = START;
  Date.now = () => now;
  const took = [];
  let last;
  let failed = 0;
  let peak = 0;
  let warm = null;
  const from = process.cpuUsage();
  for (let i = 1; i <= minutes; i++) {
    now = START + i * MIN;
    await tell({ now });
    const t = performance.now();
    try { last = await hook({ sdk, args: {} }); } catch { failed++; }
    took.push(performance.now() - t);
    peak = Math.max(peak, process.memoryUsage().rss);
    if (i === 60) warm = settle();
  }
  const cpu = process.cpuUsage(from);
  const full = settle();
  took.sort((a, b) => a - b);
  const end = await tell({});
  child.send({ stop: true });
  const status = last && (last.status || last);
  console.log(JSON.stringify({ case: what, minutes, failed, node: process.version, arch: process.arch,
    rss_mb: { without_hook: mb(empty.rss), after_1_hour: warm && mb(warm.rss), after: mb(full.rss), peak: mb(peak) },
    heap_mb: { without_hook: mb(empty.heapUsed), after_1_hour: warm && mb(warm.heapUsed), after: mb(full.heapUsed) },
    cpu_ms_per_minute: Math.round((cpu.user + cpu.system) / 10 / minutes) / 100, wall_ms: { median: Math.round(took[minutes >> 1]), p99: Math.round(took[Math.floor(minutes * 0.99)]), longest: Math.round(took[minutes - 1]) },
    readings_received: end.readings, commands: end.writes, twin_ok: status && status.twin && status.twin.ok, health: status && status.health && status.health.state }));
}
if (process.argv.includes('--doubles')) doubles(); else main().catch((e) => { console.error(e); process.exit(1); });
