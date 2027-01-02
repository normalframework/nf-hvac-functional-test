// The unattended controller through the events of a real week: no browser, a simulation host that goes away and comes back empty, a platform
// that is cut off, a sensor that stops, and a person who switches off. The real service and the real platform adapter; the platform, the
// building and the twin server are made. No equipment.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { taken, device, enable, MIN, START } = require('./edge_device.js');
const { createTwin } = require(path.resolve(__dirname, '..', '..', 'energyplus-twin', 'edge', 'nf_ports.js'));

/** A twin server that keeps readings once each, can be gone, and can forget everything as after a new installation. */
function twinServer() {
  const s = { up: true, kept: new Map(), twice: 0, calls: 0, asked: [] };
  s.fetch = async (url, init) => {
    s.calls++;
    s.asked.push([init.method, new URL(url).pathname]);
    if (!s.up) throw new Error('fetch failed');
    for (const r of JSON.parse(init.body).readings) { const key = r.point + ' ' + r.event; if (s.kept.has(key)) s.twice++; else s.kept.set(key, r.value); }
    return { ok: true, status: 202, json: async () => taken(init.body) };
  };
  s.of = (name) => [...s.kept.keys()].filter((k) => k.startsWith(name + ' ')).map((k) => Date.parse(k.slice(name.length + 1))).sort((a, b) => a - b);
  return s;
}

/** A room that the heating warms: control has something to do. */
async function house() {
  const d = device();
  const server = twinServer();
  d.twin = createTwin(server.fetch, 'http://made', '');
  d.edge = d.instance();
  await d.ready();
  d.zone = 20;
  d.starts = 0;
  let was = false;
  d.live = async (n, { sensor = true, may = () => true } = {}) => {
    const seen = [];
    for (let i = 0; i < n; i++) {
      d.zone += d.on().heat ? 0.12 : -0.04;
      const s = await d.minute(1, { sensor }).catch((e) => ({ failed: e.message }));
      assert.ok(!(d.on().heat && d.on().cool), 'both outputs');
      if (d.on().heat && !was) { d.starts++; assert.ok(may(), 'an output went on in a time when it may not'); }
      was = d.on().heat;
      seen.push({ s, zone: d.zone, on: was });
    }
    return seen;
  };
  return { d, server };
}
const inBand = (rows) => rows.every((r) => r.zone > 18.7 && r.zone < 21.3);

test('eight hours without a browser: it heats, stops and starts again, and no minute is missed', async () => {
  const { d } = await house();
  const rows = await d.live(480);
  assert.ok(inBand(rows), `${Math.min(...rows.map((r) => r.zone))} to ${Math.max(...rows.map((r) => r.zone))}`);
  assert.ok(d.starts >= 3, String(d.starts));
  assert.equal(rows.at(-1).s.counts.missed - rows[0].s.counts.missed, 0);
});

test('the simulation host is gone for 40 minutes: control goes on, and every reading arrives later with its own time, once', async () => {
  const { d, server } = await house();
  await d.live(60);
  const before = server.of('zone_temp').length;
  server.up = false;
  const from = d.clock.t;
  const gone = await d.live(40);
  assert.ok(inBand(gone));
  assert.ok(gone.every((r) => r.s.twin.ok === false && r.s.steps.heat[0].state === 'ok'));
  assert.equal(server.of('zone_temp').length, before);
  server.up = true;
  const back = await d.live(5);
  assert.equal(back.at(-1).s.twin.ok, true);
  const times = server.of('zone_temp').filter((t) => t > from);
  assert.equal(times.length, 45);
  assert.ok(times.every((t, i) => i === 0 || t - times[i - 1] === MIN), 'a minute is missing or was moved');
  assert.equal(server.twice, 0);
});

test('the simulator restarts and knows nothing: the control does not notice, and readings go on', async () => {
  const { d, server } = await house();
  await d.live(60);
  const memory = JSON.stringify(d.nf.stored('energyplus-twin/edge/state').on_at);
  server.up = false;
  await d.live(2);
  server.kept.clear();
  server.up = true;
  const rows = await d.live(30);
  assert.ok(inBand(rows));
  assert.ok(memory.length > 2);
  assert.equal(server.of('zone_temp').length, 32);
});

test('nothing that the simulator says can reach the outputs: it is written to, and asked only for the page', async () => {
  const { d, server } = await house();
  await d.live(60);
  assert.deepEqual([...new Set(server.asked.map((a) => a.join(' ')))], ['POST /api/live/readings', 'GET /api/live/latest']);
});

test('the platform network is cut for 20 minutes: the lease ends by itself, and afterwards it goes on without help', async () => {
  const { d, server } = await house();
  while (!d.on().heat) await d.live(1);
  d.nf.faults['/api/'] = 503;
  const from = d.clock.t;
  for (let i = 0; i < 20; i++) {
    d.clock.t += MIN;
    await d.edge.tick().catch(() => undefined);
    if (d.clock.t - from > 3 * MIN) { d.nf.lapse(); assert.equal(d.on().heat, false, `still on ${i + 1} minutes after the cut`); }
  }
  d.nf.faults = {};
  const since = d.clock.t;
  const rows = await d.live(40);
  assert.equal(rows[0].s.counts.missed > 0, true); // said, not made up for
  assert.ok(rows.some((r) => r.on), 'it did not start again');
  assert.ok(d.clock.t - since > 0 && inBand(rows.slice(30)));
  assert.ok(server.of('zone_temp').length > 0);
});

test('the sensor stops: off within its allowed age, no start while it is silent, and on again with fresh readings', async () => {
  const { d } = await house();
  while (!d.on().heat) await d.live(1);
  let silent = false;
  const may = () => !silent;
  const first = await d.live(15, { sensor: false, may });
  const off = first.findIndex((r) => !r.on);
  assert.ok(off >= 0 && off <= 11, `off after ${off + 1} minutes`);
  assert.equal(first.at(-1).s.steps.heat.find((s) => s.id === 'sensor').code, 'sensor_stale');
  silent = true;
  const still = await d.live(30, { sensor: false, may });
  assert.ok(still.every((r) => !r.on && !r.s.call.heat));
  silent = false;
  d.zone = 18.9;
  const again = await d.live(20, { may });
  assert.ok(again.some((r) => r.on), 'it did not start again');
});

test('switched off by a person: confirmed by a read of both outputs, and nothing comes back by itself', async () => {
  const { d } = await house();
  while (!d.on().heat) await d.live(1);
  const answer = await d.edge.operate({ action: 'disable', by: 'a person' });
  assert.equal(answer.release.state, 'confirmed');
  assert.deepEqual([d.on(), d.nf.commands.size], [{ heat: false, cool: false }, 0]);
  d.zone = 17;
  const rows = await d.live(60, { may: () => false });
  assert.ok(rows.every((r) => !r.on));
  await enable(d.edge, 'a person');
  d.zone = 19;
  assert.ok((await d.live(20)).some((r) => r.on));
});

test('the service itself restarts in the middle: another instance goes on with the same waiting times', async () => {
  const { d } = await house();
  while (!d.on().heat) await d.live(1);
  d.edge = d.instance(); // the process before is gone
  const rows = await d.live(60);
  assert.ok(rows.some((r) => r.on));
  assert.equal(rows.at(-1).s.instance, d.edge.instance);
  assert.ok(inBand(rows.slice(20)));
});

test('a twin server whose live predictions are off is no silent simulator, and gets the readings when they are switched on', async () => {
  let on = false;
  const taken = [];
  const twin = createTwin(async (url, init) => { if (on) taken.push(...JSON.parse(init.body).readings); return { ok: on, status: on ? 202 : 409, json: async () => (on ? {} : { detail: 'off' }) }; }, 'http://made', '');
  const got = await twin.push([{ point: 'zone_temp', value: 20 }]);
  assert.deepEqual([got.sent, got.waiting], [0, 1]);
  assert.match(got.note, /predictions are off/);
  on = true;
  assert.equal((await twin.push([{ point: 'zone_temp', value: 21 }])).sent, 2);
  assert.equal(taken.length, 2);
  for (const status of [401, 422, 500, 507]) await assert.rejects(createTwin(async () => ({ ok: false, status, json: async () => ({}) }), 'http://made', '').push([{}]), /twin server/, String(status));
});

test('an address that leads elsewhere is never asked', async () => {
  const asked = [];
  for (const url of ['http://nf:1/api/v2/command/write?x=', 'http://nf:1/api', 'http://a:b@nf:1', 'nonsense']) await assert.rejects(createTwin(async (u) => { asked.push(u); }, url, '').push([{}]), /twin_url/);
  assert.deepEqual(asked, []);
});

test('an old answer of EnergyPlus keeps its age, and the answer of another building is not shown', async () => {
  let said = {};
  const twin = (link) => createTwin(async () => ({ ok: true, status: 200, json: async () => said }), 'http://made', '', undefined, () => START, '', link);
  const points = [{ point: 'zone_temp', simulated: 21.5 }], mine = { points: [], building: 'house_a-1' };
  said = { session: 's', building: 'house_a-1', simulated_age_s: -20, points };
  assert.deepEqual(await twin(mine).answers(), { at: START + 20000, values: { zone_temp: 21.5 } });
  said.simulated_age_s = 1800; // the server answers, and its simulation stood still
  assert.equal((await twin(mine).answers()).at, START - 1800000);
  for (const wrong of [{ simulated_age_s: null }, { simulated_age_s: undefined }, { building: 'house_b-2' }, { building: '' }, { building: undefined }, { session: null }]) assert.equal(await (async (keep) => { said = { ...said, ...wrong }; const got = await twin(mine).answers(); said = keep; return got; })(said), null);
  said.building = null; // a link that was started without a name
  assert.ok(await twin({ points: [] }).answers());
  assert.equal(await twin(mine).answers(), null);
});
