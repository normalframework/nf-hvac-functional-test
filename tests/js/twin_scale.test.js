// Lesson 10 case profiles, one owner per session, and point binding by UUID.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Plant, Points, started, freshHook, namesOf } = require('./twin_harness');
const TwinPoints = require('../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/twin_points.js');
const bench = require('../../demystifying-modelica-boptest-cdl/labs/tutorial10/profiles/bestest_hydronic_heat_pump.v1.json');
const other = require('../fixtures/mock_two_name_house.v1.json');

const copy = (x) => JSON.parse(JSON.stringify(x));
const start = (plant, args = {}) => { plant.install(); return freshHook()({ args: { action: 'start', boptest_url: 'http://plant', ...args } }); };

test('the profile file and the copy inside the hook are equal', () => {
  assert.deepEqual(freshHook().DEFAULT_PROFILE, bench);
});

test('the bench profile runs unchanged', async () => {
  const plant = new Plant();
  const r = await start(plant);
  assert.deepEqual([plant.cases[0], plant.scenario.time_period, r.step_s, r.points.bop_heat_setpoint_c, r.points.bop_step_s],
    ['bestest_hydronic_heat_pump', 'peak_heat_day', 900, 21, 900]);
  assert.deepEqual(plant.advances, [{}], 'one uncommanded advance');
  assert.equal(r.profile, 'bestest_hydronic_heat_pump.v1');
});

test('a second profile with other point names and 600 s steps', async () => {
  const { plant, run } = await started({ profile: JSON.stringify(other) }, { names: namesOf(other) });
  const r = await run({ action: 'step', steps: 2 });
  assert.equal(plant.cases[0], 'mock_two_name_house');
  assert.deepEqual(r.intervals.map((i) => i.end_time_s - i.start_time_s), [600, 600]);
  assert.deepEqual(plant.advances.at(-1), { con_TSetOve_u: 294.15, con_TSetOve_activate: 1 });
  assert.equal(r.points.bop_zone_temp_c, 20);
  assert.equal(r.points.bop_step_s, 600);
});

test('invalid settings are refused before BOPTEST is asked for a test', async () => {
  const bad = {
    'unknown mode': [{ mode: 'cool' }, null],
    'setback <= heat < cool': [{ heat_sp_c: 25 }, null],
    'step_s': [{}, (p) => { p.step_s = 0; }],
    'matching _u and _activate': [{}, (p) => { p.overwrite.activate = 'oveOther_activate'; }],
    'needs a point in K': [{}, (p) => { p.signals.zone_temp.unit = 'degC'; }],
    'cooling must be unsupported': [{}, (p) => { p.cooling = 'supported'; }],
    'is not allowed': [{ mode: 'setback' }, (p) => { p.modes = ['baseline', 'cdl']; }],
  };
  for (const [text, [args, change]] of Object.entries(bad)) {
    const plant = new Plant();
    const profile = copy(bench);
    if (change) change(profile);
    await assert.rejects(start(plant, { ...args, profile: JSON.stringify(profile) }), new RegExp(text.replace(/[<=]/g, '.')), text);
    assert.equal(plant.selects, 0, text);
  }
});

test('a missing capability fails before any advance and releases the worker', async () => {
  const changes = {
    'no measurement reaQFloHea_y': (p) => { delete p.measurements.reaQFloHea_y; },
    'can not overwrite oveTSet_u': (p) => { delete p.inputs.oveTSet_activate; },
    'reaTZon_y is in degC': (p) => { p.measurements.reaTZon_y.Unit = 'degC'; },
    'outside the limits': (p) => { p.inputs.oveTSet_u.Minimum = 290; },
  };
  for (const [text, change] of Object.entries(changes)) {
    const plant = new Plant();
    change(plant);
    await assert.rejects(start(plant), new RegExp(text));
    assert.deepEqual([plant.advances.length, plant.stops], [0, ['T1']], text);
  }
});

test('a step that BOPTEST changed is refused', async () => {
  const plant = new Plant();
  plant.on.step = async ({ init }) => (init.method === 'GET' ? { code: 200, body: '{"status":200,"payload":1800}' } : null);
  await assert.rejects(start(plant), /step is 1800, expected 900/);
  assert.equal(plant.advances.length, 0);
});

test('setpoint changes keep to the profile and the input limits', async () => {
  const { run } = await started();
  await assert.rejects(run({ action: 'setpoint', heat_sp_c: 30 }), /setback <= heat < cool/);
  await assert.rejects(run({ action: 'setpoint', mode: 'turbo' }), /unknown mode/);
  assert.equal((await run({ action: 'setpoint', heat_sp_c: 22 })).points.bop_heat_setpoint_c, 22);
});

test('the cooling setpoint moves the CDL cooling call and never reaches the plant', async () => {
  const { plant, run } = await started();
  await assert.rejects(run({ action: 'setpoint', cool_sp_c: 20 }), /setback <= heat < cool/);
  const zone = (await run({ action: 'status' })).points.bop_zone_temp_c;
  const r = await run({ action: 'setpoint', heat_sp_c: Math.max(16, zone - 3), cool_sp_c: zone - 1 });
  assert.deepEqual([r.cool_sp_c, r.points.bop_next_heating, r.points.bop_next_cooling], [zone - 1, 0, 1]);
  const n = plant.advances.length;
  await run({ action: 'step' });
  assert.deepEqual(Object.keys(plant.advances[n]).sort(), ['oveTSet_activate', 'oveTSet_u'], 'heating setpoint only');
});

test('a second owner is refused until it takes over', async () => {
  const { plant, run } = await started({ owner: 'a' });
  const n = plant.advances.length;
  for (const args of [{ action: 'step', owner: 'b' }, { action: 'release' }, { action: 'start', owner: 'b', boptest_url: 'http://plant' }]) {
    await assert.rejects(run(args), /another owner \(a\); one BOPTEST worker/);
  }
  assert.deepEqual([plant.advances.length, plant.selects], [n, 1]);
  assert.equal((await run({ action: 'status', owner: 'b' })).owner, 'a');
  const r = await run({ action: 'start', owner: 'b', boptest_url: 'http://plant', takeover: 'true' });
  assert.deepEqual([r.owner, plant.stops, r.steps], ['b', ['T1'], 0]);
});

test('three clocks stay apart', async () => {
  const { run } = await started();
  const { clocks, ts } = (await run({ action: 'step' })).publication;
  assert.equal(clocks.sim_time_s, 1000 + 2 * 900);
  assert.equal(clocks.field_observed_utc, null);
  assert.equal(clocks.ingested_utc, ts);
});

// --- a site with 250 points, duplicate names and two zones ---
const labels = [...TwinPoints.SAMPLE, ...TwinPoints.CONTROL, 'bop_seq'];
const bindingFor = (site, equipment) => ({ site, equipment, points: Object.fromEntries(labels.map((l) => [l, [site, equipment, l].join('/')])) });

function campus() {
  const store = new Map();
  for (let i = 0; i < 250 - 2 * labels.length; i++) store.set('other-' + i, { uuid: 'other-' + i, name: 'point_' + i, latestValue: { real: i, ts: '2026-01-01T00:00:00Z' } });
  for (const b of [bindingFor('north', 'hp-1'), bindingFor('south', 'hp-1')]) {
    for (const [name, uuid] of Object.entries(b.points)) store.set(uuid, { uuid, name });
  }
  const sdk = { http: { post: async (p, { uuid, values }) => {
    if (!store.has(uuid)) return { data: { success: false } };
    store.get(uuid).latestValue = values[0];
    return { data: { success: true } };
  } } };
  const getJson = async (url) => {
    const q = new URL(url, 'http://x').searchParams;
    const from = Number(q.get('page_offset'));
    return { points: [...store.values()].slice(from, from + Number(q.get('page_size'))) };
  };
  return { store, sdk, getJson };
}

test('two zones on a 250-point site do not mix, also after a restart', async () => {
  const site = campus();
  assert.equal(site.store.size, 250);
  const plants = { north: new Plant({ zoneC: 19 }), south: new Plant({ zoneC: 22 }) };
  global.fetch = (url, init) => plants[new URL(url).hostname].handle(url, init);
  const boot = (name) => {
    const hook = freshHook();
    return (args) => hook({ sdk: site.sdk, args: { owner: name, ...args } });
  };
  const run = { north: boot('north'), south: boot('south') };
  const begin = (name) => run[name]({ action: 'start', boptest_url: 'http://' + name, binding: JSON.stringify(bindingFor(name, 'hp-1')) });
  const read = async (name, binding = bindingFor(name, 'hp-1')) => TwinPoints.view(TwinPoints.select(await TwinPoints.readAll(site.getJson), binding), Date.now());

  await begin('north');
  await begin('south');
  for (let i = 0; i < 3; i++) { await run.north({ action: 'step' }); await run.south({ action: 'step' }); }
  assert.deepEqual([(await read('north')).signals.bop_zone_temp_c.value, (await read('south')).signals.bop_zone_temp_c.value], [19, 22]);
  assert.deepEqual([(await read('north')).signals.bop_cdl_heating.value, (await read('south')).signals.bop_cdl_heating.value], [1, 0]);

  run.north = boot('north'); // the worker restarts: no state, no guess
  await assert.rejects(run.north({ action: 'step' }), /no BOPTEST session in hook instance/);
  plants.north.zoneC = 18;
  await run.north({ action: 'stop', testid: 'T1', boptest_url: 'http://north' });
  await begin('north');
  assert.deepEqual([(await read('north')).signals.bop_zone_temp_c.value, (await read('south')).signals.bop_zone_temp_c.value], [18, 22]);
  assert.deepEqual([...site.store.values()].filter((p) => p.name.startsWith('point_')).map((p) => p.latestValue.real).slice(0, 3), [0, 1, 2]);

  const byName = await read('north', null);
  assert.equal(byName.status, 'unavailable', 'duplicate names are not guessed');
});

test('a binding with a missing or repeated UUID is refused or incomplete', async () => {
  const plant = new Plant();
  const b = bindingFor('north', 'hp-1');
  await assert.rejects(start(plant, { binding: JSON.stringify({ ...b, points: { ...b.points, bop_seq: b.points.bop_mode } }) }), /one UUID for two signals/);
  assert.equal(plant.selects, 0);
  const points = new Points();
  delete b.points.bop_hp_power_w;
  await assert.rejects(freshHook()({ ...points.io, args: { action: 'start', boptest_url: 'http://plant', binding: b } }), /missing 1/);
});
