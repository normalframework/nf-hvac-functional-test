// The Normal Framework hook of the EnergyPlus twin against a tiny stand-in of the Lesson 14 server.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const hook = require(path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'nf_app', 'hooks', 'eplus_twin.js'));
const manifest = require('../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/app.json');

/** One room: warms at full heat, cools at full cooling, drifts down when off. */
function server() {
  const s = { zone: 18, step: 0, running: false, starts: 0, log: [], inputs: {} };
  const points = () => {
    const on = s.inputs.unit_enable !== 0;
    const heat = on && s.inputs.heating_setpoint_c > s.zone;
    const cool = on && !heat && s.inputs.cooling_setpoint_c < s.zone;
    return { zone_temp_c: s.zone, outdoor_temp_c: -5, supply_air_temp_c: heat ? 35 : cool ? 12 : s.zone, fan_power_w: heat || cool ? 40 : 0, heating_power_w: heat ? 3000 : 0,
      cooling_power_w: cool ? 900 : 0, compressor_heating_w: 0, backup_heating_w: heat ? 3000 : 0, building_power_w: 500 };
  };
  const step = () => {
    const p = points();
    s.zone += p.heating_power_w ? 0.2 : p.cooling_power_w ? -0.2 : -0.05;
    s.step += 1;
  };
  const run = () => ({ run_id: 'r1', status: s.running ? 'running' : 'stopped', step_seconds: 60, step_index: s.step, sim_time_s: s.step * 60, model_time: '2026-01-15T00:01:00', progress_pct: s.step / 14.4, finished: s.step >= 1440, error_text: null });
  const app = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      s.log.push([req.method, req.url.split('?')[0], body, req.headers['idempotency-key']]);
      const send = (code, x) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(x)); };
      if (req.method === 'POST' && req.url === '/api/runs') {
        Object.assign(s, { running: true, step: 0, zone: 18, inputs: { ...body.inputs }, starts: s.starts + 1, clock: body.clock_mode });
        return send(202, { ...run(), status: 'ready' });
      }
      if (!s.running && /advance|inputs/.test(req.url)) return send(409, { error: 'conflict', detail: 'the run has ended' });
      if (req.url.startsWith('/api/runs/r1/advance')) {
        Object.assign(s.inputs, body.inputs);
        for (let i = 0; i < (body.steps || 1); i += 1) step();
        return send(200, { state: 'done', result: { time_s: s.step * 60, step_index: s.step, points: points() } });
      }
      if (req.url.startsWith('/api/runs/r1/inputs')) { Object.assign(s.inputs, body.inputs); step(); return send(200, { run_id: 'r1', version: 2 }); }
      if (req.url.startsWith('/api/runs/r1/values')) return send(200, Object.entries(points()).map(([point_name, value]) => ({ point_name, value, step_index: s.step })));
      if (req.url.startsWith('/api/runs/r1/stop')) { s.running = false; return send(202, { state: 'done' }); }
      if (req.url.startsWith('/api/runs/r1')) return send(200, run());
      return send(404, { error: 'not found' });
    });
  });
  return new Promise((ok) => app.listen(0, '127.0.0.1', () => ok({ s, url: 'http://127.0.0.1:' + app.address().port, close: () => new Promise((r) => { app.closeAllConnections(); app.close(r); }) })));
}

const labels = manifest.hooks.find((h) => h.id === 'eplus-twin').points.globalVariables.map((g) => g.label);

async function act(args) {
  const stored = {};
  const post = async (p, body) => { stored[body.uuid] = body.values[0].real; return { data: { success: true } }; };
  const byLabel = (label) => (labels.includes(label) ? { uuid: label, write: async ({ real }) => { stored[label] = real; } } : undefined);
  const answer = await hook({ sdk: { http: { post } }, globalVariables: { byLabel }, args });
  return { answer, stored };
}

test('bad settings and a missing server are refused with a reason', async () => {
  await assert.rejects(act({ action: 'start' }), /twin_url/);
  await assert.rejects(act({ action: 'start', twin_url: 'http://127.0.0.1:1', heat_sp_c: 22, cool_sp_c: 22 }), /setpoints/);
  await assert.rejects(act({ action: 'start', twin_url: 'http://127.0.0.1:1', clock: 'live', heat_sp_c: 20, cool_sp_c: 22 }), /./);
});

test('the CDL thermostat holds its call inside the band and never calls both', () => {
  let m = { heating: false, cooling: false };
  const seen = [19.4, 19.8, 20.4, 20.6, 20.0, 22.4, 22.6, 21.8, 21.4].map((zone) => {
    m = hook.thermostat(m, 20, 22, zone);
    assert.ok(!(m.heating && m.cooling));
    return m.heating ? 'H' : m.cooling ? 'C' : '-';
  });
  assert.deepEqual(seen, ['H', 'H', 'H', '-', '-', '-', 'C', 'C', '-']);
});

test('a fast day follows the setpoint, the unit follows the call and the points are stored', async () => {
  const { s, url, close } = await server();
  try {
    const first = await act({ action: 'start', twin_url: url, clock: 'fast', start_at: '01-15', heat_sp_c: 20, cool_sp_c: 22, owner: 'a' });
    assert.equal(first.answer.run_id, 'r1');
    assert.equal(s.clock, 'external');
    assert.equal(s.log.find((l) => l[1] === '/api/runs')[2].step_seconds, 60);
    let last;
    for (let i = 0; i < 6; i += 1) last = await act({ action: 'run', steps: 60, owner: 'a' });
    assert.ok(Math.abs(last.answer.sample.zone_temp_c - 20) < 0.9, String(last.answer.sample.zone_temp_c));
    assert.equal(last.answer.check.failed, 0);
    assert.ok(last.answer.check.passed > 10);
    assert.equal(last.answer.publication.complete, true);
    assert.equal(Object.keys(last.stored).length, labels.length);
    for (let i = 0; i < 3; i += 1) last = await act({ action: 'run', steps: 60, heat_sp_c: 23, cool_sp_c: 25, owner: 'a' });
    assert.ok(Math.abs(last.answer.sample.zone_temp_c - 23) < 0.9, 'a new setpoint works during the run');
    await act({ action: 'stop', owner: 'a' });
    assert.equal(s.running, false);
  } finally { await close(); }
});

test('live clock: control writes the call with a key, another owner is refused, takeover works', async () => {
  const { s, url, close } = await server();
  try {
    await act({ action: 'start', twin_url: url, clock: 'live', heat_sp_c: 20, cool_sp_c: 22, owner: 'a' });
    assert.equal(s.clock, 'realtime');
    const got = await act({ action: 'control', heat_sp_c: 21, cool_sp_c: 23, owner: 'a' });
    assert.equal(got.answer.call.heating, true);
    const write = s.log.filter((l) => l[1].endsWith('/inputs')).pop();
    assert.ok(write[3], 'Idempotency-Key');
    assert.ok(write[2].inputs.heating_setpoint_c > 21);
    await assert.rejects(act({ action: 'start', twin_url: url, clock: 'live', owner: 'b' }), /another owner/);
    assert.equal(s.starts, 1);
    await act({ action: 'start', twin_url: url, clock: 'live', owner: 'b', takeover: true });
    assert.equal(s.starts, 2);
    await act({ action: 'stop', owner: 'b' });
  } finally { await close(); }
});

test('a server that has gone does not block a start on another one', async () => {
  const [one, two] = [await server(), await server()];
  await act({ action: 'start', twin_url: one.url, clock: 'live', owner: 'a' });
  await one.close();
  try {
    assert.equal((await act({ action: 'start', twin_url: two.url, clock: 'live', owner: 'a' })).answer.run_id, 'r1');
    await act({ action: 'stop', owner: 'a' });
  } finally { await two.close(); }
});

test('only the plain address of a twin server and the plain name of a run are taken, before anything is sent', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => { asked.push(String(url)); throw new Error('no answer'); });
  for (const twin_url of ['ftp://made:1', 'made:5010', 'http://made:1?x=', 'http://made:1/#', 'http://a:b@made:1', 'http://made:1/api/v2/command/write', 'http://made:1/api/v2/command?x=', 'http://made:1/API/v2', 'http://made:1/x/..%2fapi', 'http://made:1\\api', 'http://made:1/x/../api/v2/command']) {
    await assert.rejects(act({ action: 'start', twin_url, clock: 'live', takeover: true }), /twin_url/, twin_url);
    await assert.rejects(act({ action: 'control', twin_url, run_id: 'r1', clock: 'live', takeover: true }), /twin_url|no run/, twin_url);
  }
  for (const run_id of ['../../v2/command/1', 'r1/../..', 'r1?x=', '%2e%2e']) await assert.rejects(act({ action: 'control', twin_url: 'http://made:1', run_id, clock: 'live', takeover: true }), /run_id/, run_id);
  assert.deepEqual(asked, []);
  await assert.rejects(act({ action: 'start', twin_url: 'http://made:1/twin/', clock: 'live', takeover: true }), /no answer/); // behind a path of its own is fine
  assert.equal(asked[0], 'http://made:1/twin/api/runs');
});

test('a twin server that sends the hook elsewhere is not followed', async () => {
  const got = [];
  const platform = http.createServer((q, r) => { got.push(q.method + ' ' + q.url); r.end('{}'); });
  await new Promise((ok) => platform.listen(0, '127.0.0.1', ok));
  const twin = http.createServer((q, r) => { r.writeHead(307, { Location: `http://127.0.0.1:${platform.address().port}/api/v2/command` }); r.end(); });
  await new Promise((ok) => twin.listen(0, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + twin.address().port;
  try {
    await assert.rejects(act({ action: 'start', twin_url: url, clock: 'live', takeover: true }), /twin server/);
    const ports = require(path.resolve(__dirname, '..', '..', 'energyplus-twin', 'edge', 'nf_ports.js'));
    await assert.rejects(ports.createTwin(fetch, url, '').push([{ point: 'zone_temp', value: 20 }]));
    assert.deepEqual(got, []);
  } finally { for (const s of [platform, twin]) { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); } }
});
