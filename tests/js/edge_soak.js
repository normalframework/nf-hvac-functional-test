// Two made edge devices, a made building and a twin server in real time. No equipment: Normal Framework is the double, the building is a
// second twin server, and everything listens on unused loopback ports.
//
//   node tests/js/edge_soak.js --minutes 120 --out DIR [--python PATH]
//
// Device A: the service with a complete review, writing to the double. Device B: the packaged hook as it is, in bench mode.
// Made faults, at a share of a run of an hour or more: silent sensor, twin server gone, another program in a higher slot, both processes restarted, a double
// that answers 503. ticks.jsonl has every minute, report.json the result. DIR must be new or empty.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync, execFile } = require('node:child_process');
const { createDouble } = require('./nf_edge_double.js');
const { enable } = require('./edge_device.js');
const { findPython } = require('./find_python.js');

const root = path.resolve(__dirname, '..', '..');
const twinRoot = path.join(root, 'energyplus-twin');
const arg = (name, other) => { const i = process.argv.indexOf('--' + name); return i < 0 ? other : process.argv[i + 1]; };
const MINUTES = Number(arg('minutes', 120));
const OUT = path.resolve(arg('out', ''));
const PY = arg('python', '') || findPython();
const service = require(path.join(twinRoot, 'edge', 'service.js'));
const ports = require(path.join(twinRoot, 'edge', 'nf_ports.js'));
const { createOutputs } = require(path.join(twinRoot, 'edge', 'nf_outputs.js'));
const clock = { now: () => Date.now() };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toF = (c) => (c * 9) / 5 + 32;
const pin = (uuid, object) => ({ uuid, object, device: { id: '11', mac: '0b0b011' } });
const line = (doc) => fs.appendFileSync(path.join(OUT, 'ticks.jsonl'), JSON.stringify(doc) + '\n');
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const share = (x) => Math.round(x * MINUTES);
const quantile = (v, q) => (v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))] : null);

function startServer(name, port) {
  const home = path.join(OUT, name);
  fs.mkdirSync(home, { recursive: true });
  const log = fs.openSync(path.join(OUT, name + '.log'), 'a');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TWIN_')));
  return spawn(PY, ['-m', 'uvicorn', 'twin_server.api:app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log', '--timeout-graceful-shutdown', '3'],
    { cwd: twinRoot, stdio: ['ignore', log, log], windowsHide: true, env: { ...clean, TWIN_DB: path.join(home, 'twin.db'), TWIN_MODEL_DB: path.join(home, 'models.db'), PYTHONUTF8: '1' } });
}
async function ask(url, method = 'GET', body, headers = {}) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': Math.random().toString(36), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const doc = await r.json();
  if (!r.ok) throw new Error(method + ' ' + url + ': ' + JSON.stringify(doc).slice(0, 300));
  return doc;
}
async function healthy(url) { for (let i = 0; i < 120; i++) { try { if ((await ask(url + '/health')).ok) return; } catch { /* not yet */ } await sleep(500); } throw new Error(url + ' did not start'); }
const memory = (pid) => new Promise((done) => execFile(PY, ['-c', 'import sys,json; sys.path.insert(0, sys.argv[1]); import soak; print(json.dumps(soak.used(int(sys.argv[2]))))', path.join(twinRoot, 'examples', 'scale'), String(pid)], { windowsHide: true, timeout: 30000 }, (e, out) => done(e ? null : JSON.parse(out))));

/** The house of device A: a run of its own server. Its relays are those of the double, its sensor has noise and an own clock. */
class Building {
  constructor(url, nf) { Object.assign(this, { url, nf, step: -1, silent: false, zone: null }); }
  async start() { this.run = (await ask(this.url + '/api/runs', 'POST', { clock_mode: 'realtime', duration_s: (MINUTES + 60) * 60, control_owner: 'building', config: { start_at: 'now' } })).run_id; }
  async look() {
    const rows = await ask(this.url + '/api/runs/' + this.run + '/values?source=engine');
    const zone = rows.find((r) => r.point_name === 'zone_temp_c');
    if (!zone || zone.step_index === this.step) return;
    this.step = zone.step_index;
    this.zone = zone.value;
    if (!this.silent) this.nf.see('u-zone', toF(zone.value + (Math.random() - 0.5) * 0.1));
    this.nf.see('u-oat', toF(rows.find((r) => r.point_name === 'outdoor_temp_c').value));
  }
  async obey() { // the wiring: a relay is on when the winning slot says so
    this.nf.lapse();
    const on = (uuid) => (this.nf.array(uuid).find((v) => v !== null) || 0) === 1;
    const [heat, cool] = [on('u-heat'), on('u-cool')];
    if (heat && cool) this.both = (this.both || 0) + 1;
    await ask(this.url + '/api/runs/' + this.run + '/inputs', 'POST', { inputs: { heating_setpoint_c: heat ? 30 : 10, cooling_setpoint_c: cool ? 14 : 40, unit_enable: heat || cool ? 1 : 0 } }, { 'X-Control-Owner': 'building' });
  }
}

async function main() {
  if (!OUT || (fs.existsSync(OUT) && fs.readdirSync(OUT).length)) throw new Error('--out must be a new or empty folder');
  fs.mkdirSync(OUT, { recursive: true });
  const [twinPort, housePort] = [await freePort(), await freePort()];
  const twinUrl = 'http://127.0.0.1:' + twinPort;
  const houseUrl = 'http://127.0.0.1:' + housePort;
  let twin = startServer('twin', twinPort);
  const house = startServer('building', housePort);
  const started = Date.now();
  const report = { evidence: 'real time, doubles only: Normal Framework double, EnergyPlus as building, no equipment', minutes: MINUTES, started_at: new Date(started).toISOString(), node: process.version, platform: os.platform(), events: [], memory: [] };
  const note = (what) => { report.events.push({ at: new Date().toISOString(), what }); console.log(new Date().toISOString(), what); };
  try {
    await Promise.all([healthy(twinUrl), healthy(houseUrl)]);
    await ask(twinUrl + '/api/live/start', 'POST', { by: 'soak' });

    // Device A
    const a = { nf: createDouble(), ticks: [], n: 0 };
    const points = ports.createPoints(a.nf.http, clock);
    const makeA = () => service.create({ clock, store: ports.createStore(a.nf.http), fakeOutputs: null, inputs: ports.createInputs(a.nf.http, points), twin: ports.createTwin(fetch, twinUrl, ''), outputs: (c) => createOutputs(a.nf.http, points, c, { allowed: true }) });
    a.edge = makeA();
    const building = new Building(houseUrl, a.nf);
    await building.start();
    await a.edge.operate({ action: 'configure', by: 'soak', config: {
      mode: 'field', tz: 'America/Chicago', schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }], weather: [{ id: 'outdoor_temp', name: 'MADE OUTDOOR' }],
      zone: { name: 'MADE ZONE TEMP', pin: pin('u-zone', 'ai.301') }, heat: { name: 'MADE HEAT', pin: pin('u-heat', 'bo.401') }, cool: { name: 'MADE COOL', pin: pin('u-cool', 'bo.402') },
      approval: { by: 'soak', valid_until: new Date(started + 86400000).toISOString() } } });
    await enable(a.edge, 'soak');

    // Device B: what deploy_nf.py packages
    const b = { nf: createDouble(), ticks: [], file: path.join(OUT, 'edge_twin.js') };
    const L10 = path.join(root, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
    fs.copyFileSync(path.join(L10, 'nf_app', 'hooks', 'edge_twin.js'), b.file);
    const made = spawnSync(PY, ['-c', 'import sys, pathlib; sys.path.insert(0, sys.argv[1]); import deploy_nf; deploy_nf.bundle_edge(pathlib.Path(sys.argv[2]), {})', L10, b.file], { encoding: 'utf8' });
    if (made.status) throw new Error(made.stderr);
    const loadB = () => { delete require.cache[require.resolve(b.file)]; b.hook = require(b.file); };
    loadB();
    const callB = (args) => b.hook({ sdk: { http: b.nf.http, logEvent: () => {} }, args });
    await callB({ action: 'configure', by: 'soak', config: { mode: 'bench', twin_url: twinUrl } });
    await callB({ action: 'enable', by: 'soak', stop: (await callB({ action: 'status' })).stop.id });

    const tick = async (device, name, run) => {
      const began = Date.now();
      let got;
      try { got = await run(); } catch (e) { got = { failed: String(e.message || e).slice(0, 200) }; }
      const s = got.status;
      const row = { device: name, at: new Date(began).toISOString(), ms: Date.now() - began, skipped: got.skipped, failed: got.failed, ...(s ? { control_ms: s.done_at - s.tick_at, zone_c: s.zone.value_c, call: s.call, on: s.on, block: [s.block.heat && s.block.heat.code, s.block.cool && s.block.cool.code], missed: s.counts.missed, lockout: s.lockout, twin: s.twin && s.twin.ok } : {}) };
      device.ticks.push(row);
      line(row);
    };

    // A run that is too short for them has none.
    const at = MINUTES < 60 ? {} : { silent: share(0.2), heard: share(0.2) + 8, gone: share(0.4), back: share(0.4) + 6, take: share(0.55), give: share(0.55) + 5, restart: share(0.7), refuse: share(0.82), accept: share(0.82) + 3 };
    note('running until ' + new Date(started + MINUTES * 60000).toISOString());
    let live = null;
    for (let m = 0; m < MINUTES; m++) {
      const minute = Math.floor(Date.now() / 60000) + 1;
      while (Date.now() < minute * 60000) { await building.look().catch(() => {}); await sleep(Math.min(2000, Math.max(50, minute * 60000 - Date.now()))); }
      if (m === at.silent) { building.silent = true; note('A: the sensor is silent'); }
      if (m === at.heard) { building.silent = false; note('A: the sensor is back'); }
      if (m === at.gone) { twin.kill(); note('the twin server is gone'); }
      if (m === at.back) { twin = startServer('twin', twinPort); note('the twin server starts again'); }
      if (m === at.take) { a.nf.array('u-heat')[7] = 0; note('A: another program takes slot 8 of the heating output'); }
      if (m === at.give) { a.nf.array('u-heat')[7] = null; note('A: slot 8 is free again'); }
      if (m === at.restart) { a.edge = makeA(); loadB(); note('both edge processes are new'); }
      if (m === at.refuse) { a.nf.faults['/api/'] = 503; note('A: the platform answers 503'); }
      if (m === at.accept) { a.nf.faults = {}; note('A: the platform answers again'); }
      await building.look().catch(() => {});
      await sleep(1000 + Math.random() * 3000); // the platform says nothing about how exact its schedule is
      await Promise.all([tick(a, 'A', () => a.edge.tick()), tick(b, 'B', () => callB())]);
      await building.obey().catch((e) => note('building: ' + e.message.slice(0, 120)));
      live = await ask(twinUrl + '/api/live').catch(() => live);
      if (live) line({ device: 'twin', at: new Date().toISOString(), state: live.state, clocks: live.clocks });
      if (m % 5 === 0) {
        const keys = (d) => [...d.nf.keys.values()].reduce((n, v) => n + v.length, 0);
        report.memory.push({ minute: m, twin: await memory(twin.pid), edge_heap_mb: Math.round(process.memoryUsage().heapUsed / 1e5) / 10, edge_rss_mb: Math.round(process.memoryUsage().rss / 1e5) / 10, stored_bytes: { A: keys(a), B: keys(b) }, live_bytes: live && live.stored_bytes });
      }
      fs.writeFileSync(path.join(OUT, 'status.json'), JSON.stringify({ minute: m + 1, of: MINUTES, live: live && live.text }));
    }
    const settle = await a.edge.operate({ action: 'disable', by: 'soak' }).then(() => a.nf.commands.size);
    const sum = (d) => {
      const good = d.ticks.filter((t) => t.zone_c !== undefined);
      const ms = good.map((t) => t.control_ms);
      return { ticks: d.ticks.length, worked: good.length, standby: d.ticks.filter((t) => t.skipped).length, failed: d.ticks.filter((t) => t.failed).length, missed: good.length ? good[good.length - 1].missed : null,
        control_ms: { p50: quantile(ms, 0.5), p95: quantile(ms, 0.95), max: Math.max(...ms) }, whole_ms: { p50: quantile(d.ticks.map((t) => t.ms), 0.5), p95: quantile(d.ticks.map((t) => t.ms), 0.95), max: Math.max(...d.ticks.map((t) => t.ms)) },
        heating_minutes: good.filter((t) => t.on.heat).length, cooling_minutes: good.filter((t) => t.on.cool).length, both: good.filter((t) => t.on.heat && t.on.cool).length,
        zone_c: [Math.min(...good.filter((t) => t.zone_c !== null).map((t) => t.zone_c)), Math.max(...good.filter((t) => t.zone_c !== null).map((t) => t.zone_c))], blocks: good.reduce((n, t) => { const k = t.block[0] || 'heating'; n[k] = (n[k] || 0) + 1; return n; }, {}) };
    };
    Object.assign(report, { ended_at: new Date().toISOString(), A: sum(a), B: sum(b), real_writes_by_B: b.nf.writes().length, commands_left_on_A: settle, both_relays_in_the_building: building.both || 0, live: await ask(twinUrl + '/api/live'), trend: (await ask(twinUrl + '/api/live/trend?minutes=' + Math.min(4320, MINUTES + 10))).rows });
    const mem = report.memory.map((x) => x.twin && x.twin.mb).filter(Boolean);
    report.checks = { 'never both outputs': !report.A.both && !report.B.both && !building.both, 'the packaged hook wrote nothing to the platform': !report.real_writes_by_B, 'nothing is held at the end': settle === 0,
      'control went on without the twin server': a.ticks.slice(at.gone + 1 || 0, at.back).every((t) => t.zone_c !== undefined && t.zone_c !== null), 'the live service came back by itself': report.live.score.issued > 0 && ['warming', 'running'].includes(report.live.state) };
    const errors = report.trend.filter((r) => r.error !== null).map((r) => r.error); // two hours are too short for warm predictions, so these are named apart
    report.measured_minus_predicted_while_warming = { n: errors.length, bias: errors.reduce((x, y) => x + y, 0) / errors.length, rmse: Math.sqrt(errors.reduce((x, y) => x + y * y, 0) / errors.length), sensor_noise: 'uniform, at most 0.05 K' };
    report.twin_memory_mb = { first: mem[0], last: mem[mem.length - 1], max: Math.max(...mem) };
    report.ok = Object.values(report.checks).every(Boolean);
  } catch (e) {
    report.error = e.stack;
    report.ok = false;
  } finally {
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
    twin.kill();
    house.kill();
  }
  const { trend, memory: _m, ...short } = report;
  console.log(JSON.stringify(short, null, 1));
  process.exit(report.ok ? 0 : 1);
}
main();
