// The outdoor temperature from the web, in the packaged hook that only watches. The weather service, the twin server and the platform are made; no request leaves this computer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python.js');
const { createDouble } = require('./nf_edge_double.js');
const { START, MIN, pin } = require('./edge_device.js');

const LESSON = path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const ZONE = { id: 'zone_temp', real_point: 'MADE ZONE TEMP', pin: { ...pin('u-zone', 'ai.301'), unit: 'DEG_F' } };
const OUTDOOR = { id: 'outdoor_temp', real_point: 'MADE OUTDOOR', pin: { ...pin('u-oat', 'ai.1'), unit: 'DEG_F' } };
const MODEL = { model: { latitude: 41.98, longitude: -87.92 } };
const KEY = 'energyplus-twin/edge/';
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'web-weather-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

function build(name, more = {}, bindings = [ZONE]) {
  const file = path.join(folder, name + '.js');
  const code = 'import json, shutil, sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import deploy_nf; s = json.loads(sys.argv[3]); h = Path(sys.argv[2]); shutil.copyfile(deploy_nf.APP_DIR / "hooks" / "edge_twin.js", h); deploy_nf.bundle_edge(h, s, True)';
  const python = findPython();
  const done = spawnSync(python, pythonArgs(python, ['-c', code, LESSON, file, JSON.stringify({ bindings, twin: 'http://made:1', ...more })]), { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  return file;
}
const fromModel = build('model', { web_weather: MODEL });

/** The hook, a platform and a weather service with a new value every 15 minutes. `d.web` changes its answer, `d.sites` are those of the platform. */
function device(t, file) {
  let now = START;
  const nf = createDouble({ clock: { now: () => now } });
  const d = { asked: [], sent: [], web: null, sites: null, posts: [] };
  const http = {
    get: async (p, o) => {
      if (p !== '/api/v1/sites') return nf.http.get(p, o);
      if (!Array.isArray(d.sites)) throw Object.assign(new Error('made'), { response: { status: d.sites || 404 } });
      return { data: { sites: d.sites } };
    },
    post: async (p, b) => { d.posts.push(p); return nf.http.post(p, b); },
  };
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (new URL(url).hostname !== 'api.open-meteo.com') { d.sent.push(...JSON.parse(o.body || '{}').readings || []); return new Response('{"live":null}', { status: 200 }); }
    d.asked.push({ at: now, q: Object.fromEntries(new URL(url).searchParams), redirect: o.redirect });
    const answer = { current_units: { temperature_2m: '°C' }, current: { time: Math.floor(now / 900000) * 900, interval: 900, temperature_2m: -3.5 } };
    if (d.web) return d.web(answer);
    return new Response(JSON.stringify(answer), { status: 200 });
  });
  d.start = () => { delete require.cache[require.resolve(file)]; d.hook = require(file); };
  d.minute = async (n = 1) => { let r; for (let i = 0; i < n; i++) { now += MIN; nf.see('u-zone', 60, now); r = await d.hook({ sdk: { http, logEvent: () => {} } }); } return r.status; };
  d.outdoor = () => d.sent.filter((r) => r.point === 'outdoor_temp');
  d.left = (s) => ((s.twin.left_out || []).find((r) => r.point === 'outdoor_temp') || {}).why;
  d.now = () => now;
  d.nf = nf;
  d.start();
  return d;
}

test('the weather comes along every minute with the time of the service, and is asked for every ten minutes', async (t) => {
  const d = device(t, fromModel);
  const s = await d.minute();
  assert.deepEqual(d.asked[0].q, { latitude: '41.98', longitude: '-87.92', current: 'temperature_2m', temperature_unit: 'celsius', timeformat: 'unixtime', timezone: 'UTC' });
  assert.equal(d.asked[0].redirect, 'error');
  assert.deepEqual(d.outdoor(), [{ point: 'outdoor_temp', value: -3.5, event: '2026-01-12T12:00:00.000Z' }]);
  assert.deepEqual([s.twin.web_weather.place, s.twin.left_out, s.call.heat], ['the building model', undefined, true]);
  assert.deepEqual(d.nf.stored(KEY + 'status').comparison.missing, ['what the equipment does']);
  d.start(); // a new process goes on with what is stored
  await d.minute(29);
  assert.equal(d.outdoor().length, 28); // another process waits two minutes before it takes over
  assert.equal(d.asked.length, 3);
  assert.deepEqual([...new Set(d.posts)], ['/api/v1/point/configkeys']);
  assert.equal(d.nf.stored(KEY + 'status').refused, 0);
});

test('the settings come first, then the one site of the platform, then the model', async (t) => {
  const place = async (file, sites) => { const d = device(t, file); d.sites = sites; const s = await d.minute(); t.mock.restoreAll(); return d.asked.length ? [d.asked[0].q.latitude, s.twin.web_weather.place] : d.left(s); };
  const site = { id: 'one', latitude: 40.123456, longitude: -90 };
  assert.deepEqual(await place(fromModel, [site, { id: 'empty', latitude: 0, longitude: 0 }]), ['40.12', 'the site in Normal Framework']);
  assert.deepEqual(await place(build('own', { web_weather: { ...MODEL, latitude: 50, longitude: 8 } }), [site]), ['50', 'the settings']);
  assert.deepEqual(await place(fromModel, []), ['41.98', 'the building model']);
  assert.deepEqual(await place(fromModel, 403), ['41.98', 'the building model']);
  assert.match(await place(fromModel, [site, { ...site, id: 'two' }]), /several sites/);
  assert.match(await place(fromModel, 503), /could not be read/); // not sure, so not another place
  assert.match(await place(build('nowhere'), []), /no location is known/);
});

test('a platform that is silent for a while does not move the building to another place', async (t) => {
  const d = device(t, fromModel);
  d.sites = [{ id: 'one', latitude: 40, longitude: -90 }];
  await d.minute();
  d.sites = 503;
  await d.minute(12);
  assert.deepEqual(d.asked.map((a) => a.q.latitude), ['40', '40']);
});

test('without internet the last value counts for an hour, then none, and the thermostat goes on', async (t) => {
  const d = device(t, fromModel);
  await d.minute();
  d.web = () => { throw new Error('getaddrinfo ENOTFOUND'); };
  let s = await d.minute(50);
  assert.match(s.twin.web_weather.problem, /ENOTFOUND/);
  assert.equal(d.outdoor().length, 51);
  s = await d.minute(20);
  assert.match(d.left(s), /web weather: .*ENOTFOUND/);
  assert.equal(d.outdoor().length, 59); // the value is from 12:00:00, and the minutes are 12:01:05 to 12:59:05
  assert.deepEqual([s.call.heat, s.counts.ticks, d.nf.stored(KEY + 'status').comparison.state], [true, 71, 'blocked']);
  assert.ok(d.asked.length < 40, 'it is asked every second minute after a failure');
  d.web = null;
  s = await d.minute(3);
  assert.equal(s.twin.web_weather.problem, undefined);
  assert.equal(d.left(s), undefined);
});

test('an answer that is no weather is not sent', async (t) => {
  const json = (change) => (a) => { change(a); return new Response(JSON.stringify(a), { status: 200 }); };
  for (const [web, why] of [
    [() => new Response('busy', { status: 429 }), /HTTP 429/], [() => new Response('<html>', { status: 200 }), /web weather: /],
    [json((a) => { a.current_units.temperature_2m = '°F'; }), /no °C/], [json((a) => { a.current.temperature_2m = null; }), /no number/], [json((a) => { a.current.temperature_2m = 95; }), /outside -60 to 60/],
    [json((a) => { a.current.time += 3600; }), /future/], [json((a) => { a.current.time -= 7200; }), /older than an hour/], [json((a) => { delete a.current; }), /no number/],
  ]) {
    const d = device(t, fromModel);
    d.web = web;
    assert.match(d.left(await d.minute()), why);
    assert.deepEqual(d.outdoor(), []);
    t.mock.restoreAll();
  }
});

test('a linked outdoor sensor is the only source, also when it fails, and "off" asks nobody', async (t) => {
  for (const [name, more, bindings] of [['sensor', { web_weather: MODEL }, [ZONE, OUTDOOR]], ['off', { web_weather: false }, [ZONE]]]) {
    const d = device(t, build(name, more, bindings));
    d.sites = [{ id: 'one', latitude: 40, longitude: -90 }];
    await d.minute(3);
    assert.deepEqual([d.asked.length, d.outdoor().length], [0, 0], name);
    t.mock.restoreAll();
  }
});

test('stored settings can not move the place of a package that only watches', async (t) => {
  const d = device(t, fromModel);
  d.nf.keys.set(KEY + 'config', Buffer.from(JSON.stringify({ mode: 'shadow', web_weather: { latitude: 1, longitude: 1 } })).toString('base64'));
  await d.minute();
  assert.equal(d.asked[0].q.latitude, '41.98');
});
