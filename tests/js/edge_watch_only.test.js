// The edge service of a package that only watches (deploy_nf.py --shadow-only), in a made platform that counts every try to change something.
// The hook is built here from the sources, so it is the text that a device gets. No equipment, no browser, no Normal Framework.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python.js');
const { createDouble } = require('./nf_edge_double.js');
const { START, MIN, pin, REVIEWED, taken } = require('./edge_device.js');

const LESSON = path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const ZONE = { id: 'zone_temp', real_point: 'MADE ZONE TEMP', pin: { ...pin('u-zone', 'ai.301'), unit: 'DEG_F' } };
const OUTDOOR = { id: 'outdoor_temp', real_point: 'MADE OUTDOOR', pin: { ...pin('u-oat', 'ai.1'), unit: 'DEG_F' } };
const KEY = 'energyplus-twin/edge/';
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-only-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

/** The hook as it is packaged, by the packager itself. */
function build(name, bindings, more = {}) {
  const file = path.join(folder, name + '.js');
  const code = 'import json, shutil, sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import deploy_nf; s = json.loads(sys.argv[3]); no = deploy_nf.shadow_problems(s); assert not no, no; h = Path(sys.argv[2]); shutil.copyfile(deploy_nf.APP_DIR / "hooks" / "edge_twin.js", h); deploy_nf.bundle_edge(h, s, True)';
  const python = findPython();
  const done = spawnSync(python, pythonArgs(python, ['-c', code, LESSON, file, JSON.stringify({ bindings, twin: 'http://made:1', ...more })]), { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  return file;
}
const zoneOnly = build('zone', [ZONE]);
const withWeather = build('weather', [ZONE, OUTDOOR]);

/** A platform whose clock the test moves, and the hook in a new process each time start() is called. */
function device(t, file, { twinUp = true } = {}) {
  let now = START;
  const nf = createDouble({ clock: { now: () => now } });
  const d = { nf, tried: [], sent: [], twinUp, commands: () => nf.log.filter((l) => l[0] !== 'GET' && !l[1].endsWith('/configkeys')) };
  const count = (method) => (p, ...rest) => { d.tried.push(method + ' ' + p); return nf.http[method.toLowerCase()] ? nf.http[method.toLowerCase()](p, ...rest) : Promise.reject(new Error('not in the double')); };
  const http = { get: nf.http.get, post: async (p, b) => { if (p !== '/api/v1/point/configkeys') d.tried.push('POST ' + p); return nf.http.post(p, b); }, delete: count('DELETE'), put: count('PUT'), patch: count('PATCH'), request: count('REQUEST') };
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (!d.twinUp) throw new Error('connect ECONNREFUSED');
    d.sent.push(...JSON.parse(o.body || '{}').readings || []);
    return new Response(JSON.stringify(taken(o.body)), { status: 200 });
  });
  d.start = () => { delete require.cache[require.resolve(file)]; d.hook = require(file); d.hook.timing.watch_until_s = 0; };
  d.ask = (args) => d.hook({ sdk: { http, logEvent: () => {} }, args });
  d.minute = async (f = 68) => { now += MIN; if (f !== null) nf.see('u-zone', f, now); return d.ask(); };
  d.store = (key, value) => nf.keys.set(KEY + key, Buffer.from(JSON.stringify(value)).toString('base64'));
  d.status = () => nf.stored(KEY + 'status');
  d.move = (ms) => { now += ms; };
  d.now = () => now;
  d.start();
  return d;
}
const quiet = (d) => { assert.deepEqual(d.commands(), [], 'a command reached the platform'); assert.deepEqual(d.tried, [], 'a command was tried'); };

test('the packaged hook has no code that commands an output', () => {
  const text = fs.readFileSync(zoneOnly, 'utf8');
  for (const word of ['/api/v2/command/', 'new_expiration', 'cancel_on_conflict', 'command_id', '.delete(', 'nf_outputs.js": function', 'fake_outputs.js": function']) assert.ok(!text.includes(word), word);
  assert.match(text, /^const SHADOW_ONLY = true;/m);
  assert.match(text, /^const FIELD_OUTPUTS = false;/m);
  assert.ok(!/"(heat|cool)": \{"name"/.test(text));
});

test('two hours without a browser: one decision a minute, and nothing is commanded in cold, heat or in between', async (t) => {
  const d = device(t, zoneOnly);
  const ticks = [];
  const calls = new Set();
  for (let i = 0; i < 120; i++) {
    const r = await d.minute([60, 72, 90][Math.floor(i / 40)]);
    ticks.push(r.status.tick);
    calls.add(r.status.call.heat ? 'heat' : r.status.call.cool ? 'cool' : 'none');
    assert.deepEqual(r.status.on, { heat: false, cool: false });
  }
  assert.equal(new Set(ticks).size, 120);
  assert.equal(ticks.at(-1) - ticks[0], 119);
  assert.deepEqual([...calls].sort(), ['cool', 'heat', 'none']); // it does decide
  assert.deepEqual([d.status().counts.ticks, d.status().counts.missed, d.status().mode, d.status().watch_only, d.status().refused], [120, 0, 'shadow', true, 0]);
  quiet(d);
});

test('started again and again, twice in one minute and by two processes: still one decision a minute', async (t) => {
  const d = device(t, zoneOnly);
  await d.minute();
  const first = d.status().tick;
  assert.equal((await d.ask()).skipped, 'duplicate');
  const both = await Promise.all([d.minute(), d.ask()]);
  assert.equal(both.filter((r) => r.status).length, 1);
  for (let i = 0; i < 5; i++) { d.start(); d.move(3 * MIN); await d.minute(); } // each is another instance, after the time of a takeover
  assert.equal(d.status().counts.ticks, 7);
  assert.ok(d.status().tick > first);
  quiet(d);
});

test('older settings on the device do not count: modes, outputs, another sensor, an approval', async (t) => {
  const d = device(t, zoneOnly);
  for (const mode of ['field', 'bench', 'shadow']) {
    d.store('config', { ...REVIEWED, mode, zone: { name: 'LATE POINT' }, weather: [{ id: 'outdoor_temp', name: 'LATE POINT' }], setpoints: { heat_c: 21, cool_c: 25 }, schedule: [], revision: mode });
    d.store('stop', { id: 's', by: 'x', at: 1 });
    d.store('enable', { by: 'x', at: 2, over: 's', revision: mode });
    const { status } = await d.minute(60);
    assert.deepEqual([status.mode, status.zone.name, status.relays, status.call.heat, status.on.heat, status.setpoints.heat_c], ['shadow', 'MADE ZONE TEMP', null, true, false, 21], mode);
  }
  assert.ok(!d.sent.some((r) => r.point === 'outdoor_temp'));
  quiet(d);
});

test('an operator can not switch it on or give it another point', async (t) => {
  const d = device(t, zoneOnly);
  await d.minute();
  await assert.rejects(d.ask({ action: 'enable', by: 'me', stop: 's' }), /only watches/);
  for (const config of [{ mode: 'bench' }, { mode: 'field' }, { heat: REVIEWED.heat }, { cool: REVIEWED.cool }, { zone: REVIEWED.zone }, { weather: [] }, { approval: REVIEWED.approval }, { twin_url: 'http://other:1' }]) await assert.rejects(d.ask({ action: 'configure', by: 'me', config: JSON.stringify(config) }), /only watches/);
  assert.equal(d.nf.keys.has(KEY + 'config'), false);
  assert.equal((await d.ask({ action: 'configure', by: 'me', config: { setpoints: { heat_c: 18, cool_c: 26 } } })).configured, true);
  for (const action of ['disable', 'reset', 'resume']) await d.ask({ action, by: 'me' });
  await d.ask({ action: 'hold', by: 'me', heat_c: 19, cool_c: 24 });
  assert.equal((await d.minute(60)).status.setpoints.heat_c, 19);
  quiet(d);
});

test('what another version left behind is looked at and never touched, also not to give it back', async (t) => {
  for (const mode of ['field', 'bench']) {
    const d = device(t, zoneOnly);
    const left = { id: '1', until: d.now() + 10 * MIN, instance: 'before', mode, heat: REVIEWED.heat, cool: REVIEWED.cool, wrote: 'heat' };
    if (mode === 'field') { d.nf.commands.set('1', { id: '1', name: 'eplus-twin-output', until: left.until, points: new Set(['u-heat']) }); d.nf.array('u-heat')[11] = 1; }
    d.store('claim', left);
    d.store('state', { instance: 'before', tick: 1, claimed_at: d.now() - 60 * MIN, on: { heat: true, cool: false }, on_at: { heat: 1, cool: null }, off_at: { heat: null, cool: 1 }, command: { id: '1', until: left.until }, command_mode: mode, configured: null, failures: 0, lockout: '', counts: { ticks: 5, missed: 0 } });
    const { status } = await d.minute();
    assert.equal(status.on.heat, false);
    assert.equal(d.nf.commands.size, mode === 'field' ? 1 : 0);
    await d.ask({ action: 'disable', by: 'me' });
    quiet(d);
    d.move(11 * MIN);
    await d.minute(); // its lease is over
    assert.equal(d.nf.array('u-heat')[11], null);
    quiet(d);
    t.mock.restoreAll();
  }
});

test('a missing, old, marked or exchanged sensor gives no decision and no reading', async (t) => {
  const d = device(t, withWeather);
  const zone = d.nf.points.find((p) => p.uuid === 'u-zone');
  const first = async (f) => { d.sent.length = 0; const s = (await d.minute(f)).status; const step = s.steps.heat.find((x) => x.state === 'block' && x.id !== 'enable'); return [s.call.heat || s.call.cool, step && step.code, d.sent.some((r) => r.point === 'zone_temp')]; };
  let got = await first(60);
  assert.deepEqual([got[0], got[2]], [true, true]);
  d.nf.values.delete('u-zone');
  got = await first(null);
  assert.deepEqual([got[0], got[2]], [false, false], 'missing');
  d.nf.see('u-zone', 60, d.now());
  d.move(10 * MIN);
  got = await first(null);
  assert.equal(got[0], false, 'old');
  const again = async (change, back, code) => {
    change(); d.start(); d.move(3 * MIN); // a new process reads the points again
    got = await first(60);
    assert.deepEqual([got[0], got[2]], [false, false], code);
    assert.ok(d.status().steps.heat.some((s) => s.code === code), code + ' not in ' + d.status().steps.heat.map((s) => s.code));
    back();
  };
  await again(() => { zone.quality_flags = ['QUALITY_FLAG_SENTINEL_VALUE']; }, () => { delete zone.quality_flags; }, 'sensor_quality');
  await again(() => { zone.units = 'DEG_C'; }, () => { zone.units = 'DEG_F'; }, 'wrong_device');
  await again(() => { zone.protocolId = 'ai.302'; }, () => { zone.protocolId = 'ai.301'; }, 'wrong_device');
  await again(() => { zone.uuid = 'u-other'; }, () => { zone.uuid = 'u-zone'; }, 'point_missing');
  d.start(); d.move(3 * MIN);
  assert.equal((await first(60))[0], true);
  quiet(d);
});

test('a sensor that is marked or exchanged between two minutes counts at once, also when the platform gives only whole lists', async (t) => {
  for (const noSingle of [false, true]) {
    const d = device(t, zoneOnly);
    d.nf.noSingle = noSingle;
    const zone = d.nf.points.find((p) => p.uuid === 'u-zone');
    const heats = async () => (await d.minute(60)).status.call.heat;
    assert.equal(await heats(), true);
    zone.quality_flags = ['QUALITY_FLAG_SENTINEL_VALUE'];
    assert.equal(await heats(), false, 'marked');
    delete zone.quality_flags;
    assert.equal(await heats(), true, 'and well again');
    zone.attrs.device_id = '12';
    zone.hpldata.deviceAddress = { ...zone.hpldata.deviceAddress, mac: '0b0b012', ...(zone.hpldata.deviceAddress.deviceId ? { deviceId: '12' } : {}) };
    assert.equal(await heats(), false, 'another device');
    assert.deepEqual(d.status().comparison.missing.slice(0, 1), ['the zone temperature']);
    quiet(d);
    t.mock.restoreAll();
  }
});

test('when the values can not be read, no earlier reading counts as measured', async (t) => {
  const d = device(t, withWeather);
  d.nf.see('u-oat', 30, d.now() + MIN);
  await d.minute(60);
  d.nf.faults['/point/data'] = 503;
  await d.minute(60);
  assert.deepEqual(d.status().comparison.missing, ['the zone temperature', 'the outdoor temperature', 'what the equipment does']);
});

test('no weather: the comparison is blocked and says what is missing', async (t) => {
  const d = device(t, zoneOnly);
  await d.minute(60);
  assert.deepEqual(d.status().comparison.missing, ['the outdoor temperature']);
  assert.equal(d.status().comparison.state, 'blocked');
  assert.deepEqual([...new Set(d.sent.map((r) => r.point))], ['zone_temp', 'heating_setpoint_c', 'cooling_setpoint_c', 'unit_enable']); // EnergyPlus gets the order, and no relay is claimed to have followed
  t.mock.restoreAll();
  const w = device(t, withWeather);
  w.nf.see('u-oat', 30, w.now() + MIN);
  await w.minute(60);
  assert.equal(w.status().comparison.state, 'ready');
  assert.match(w.status().comparison.text, /No relay is linked/);
  quiet(w);
});

test('a twin server that is away changes nothing, and is said', async (t) => {
  const d = device(t, zoneOnly, { twinUp: false });
  for (let i = 0; i < 10; i++) assert.equal((await d.minute(60)).status.call.heat, true);
  assert.equal(d.status().twin.ok, false);
  assert.equal(d.status().counts.missed, 0);
  d.twinUp = true;
  await d.minute(60);
  assert.equal(d.status().twin.ok, true);
  quiet(d);
});
