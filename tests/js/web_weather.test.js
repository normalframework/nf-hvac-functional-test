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
const { START, MIN, pin, taken } = require('./edge_device.js');

const LESSON = path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const ZONE = { id: 'zone_temp', real_point: 'MADE ZONE TEMP', pin: { ...pin('u-zone', 'ai.301'), unit: 'DEG_F' } };
const OUTDOOR = { id: 'outdoor_temp', real_point: 'MADE OUTDOOR', pin: { ...pin('u-oat', 'ai.1'), unit: 'DEG_F' } };
const MODEL = { model: { latitude: 41.98, longitude: -87.92 } };
const KEY = 'energyplus-twin/edge/';
const { createWebWeather } = require('../../energyplus-twin/edge/web_weather.js');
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
  const d = { knows: undefined, asked: [], sent: [], web: null, sites: null, posts: [] };
  const http = {
    get: async (p, o) => {
      if (p !== '/api/v1/sites') return nf.http.get(p, o);
      if (!Array.isArray(d.sites)) throw Object.assign(new Error('made'), { response: { status: d.sites || 404 } });
      return { data: { sites: d.sites } };
    },
    post: async (p, b) => { d.posts.push(p); return nf.http.post(p, b); },
  };
  d.http = d.plain = http;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (new URL(url).hostname !== 'api.open-meteo.com') { d.sent.push(...JSON.parse(o.body || '{}').readings || []); d.sender = JSON.parse(o.body).sender; return new Response(JSON.stringify(d.answer || taken(o.body, d.knows)), { status: 200 }); }
    d.asked.push({ at: now, q: Object.fromEntries(new URL(url).searchParams), redirect: o.redirect });
    const answer = { current_units: { temperature_2m: '°C', relative_humidity_2m: '%', wind_speed_10m: 'm/s', wind_direction_10m: '°', direct_normal_irradiance: 'W/m²', diffuse_radiation: 'W/m²' },
      current: { time: Math.floor(now / 900000) * 900, interval: 900, temperature_2m: -3.5, relative_humidity_2m: 64, wind_speed_10m: 3.2, wind_direction_10m: 179, direct_normal_irradiance: 610.5, diffuse_radiation: 88 } };
    if (d.web) return d.web(answer);
    return new Response(JSON.stringify(answer), { status: 200 });
  });
  d.start = () => { delete require.cache[require.resolve(file)]; d.hook = require(file); d.hook.timing.watch_until_s = 0; };
  d.minute = async (n = 1) => { let r; for (let i = 0; i < n; i++) { now += MIN; nf.see('u-zone', 60, now); r = await d.hook({ sdk: { http: d.http, logEvent: () => {} } }); } return r.status; };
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
  assert.deepEqual(d.asked[0].q, { latitude: '41.98', longitude: '-87.92', current: 'temperature_2m,relative_humidity_2m,direct_normal_irradiance,diffuse_radiation,wind_speed_10m,wind_direction_10m', temperature_unit: 'celsius', wind_speed_unit: 'ms', timeformat: 'unixtime', timezone: 'UTC' });
  assert.equal(d.asked[0].redirect, 'error');
  assert.deepEqual(d.outdoor(), [{ point: 'outdoor_temp', value: -3.5, event: '2026-01-12T12:00:00.000Z', source: 'web' }]);
  assert.deepEqual(d.sent.filter((r) => r.source === 'web').map((r) => [r.point, r.value]), [['outdoor_temp', -3.5], ['outdoor_humidity', 64], ['sun_direct', 610.5], ['sun_diffuse', 88], ['wind_speed', 3.2], ['wind_direction', 179]]);
  assert.ok(d.sent.filter((r) => r.point === 'zone_temp').every((r) => r.source === undefined));
  assert.deepEqual([s.twin.web_weather.place, s.twin.left_out, s.call.heat], ['the building model', undefined, true]);
  assert.deepEqual(d.nf.stored(KEY + 'status').comparison.missing, []);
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

test('a linked outdoor sensor is the only source of its part, also when it fails, and "off" asks nobody', async (t) => {
  for (const [name, more, bindings, asked, sun] of [['sensor', { web_weather: MODEL }, [ZONE, OUTDOOR], 1, 3], ['off', { web_weather: false }, [ZONE], 0, 0]]) {
    const d = device(t, build(name, more, bindings));
    d.sites = [{ id: 'one', latitude: 40, longitude: -90 }];
    await d.minute(3);
    assert.deepEqual([d.asked.length, d.outdoor().length, d.sent.filter((r) => r.point === 'sun_direct').length], [asked, 0, sun], name);
    t.mock.restoreAll();
  }
});

test('a linked sun or wind sensor goes before the web, also when it fails', async (t) => {
  const SUN = { id: 'sun_direct', real_point: 'MADE OUTDOOR', pin: { ...OUTDOOR.pin, unit: 'WATTS_PER_SQUARE_METER' } };
  const d = device(t, build('sun', { web_weather: MODEL }, [ZONE, SUN]));
  const s = await d.minute(); // the device says °F, which is no unit of the sun: the value is not used, and the web does not stand in for it
  const web = d.sent.filter((r) => r.source === 'web').map((r) => r.point);
  assert.deepEqual([web.includes('sun_direct'), web.includes('sun_diffuse'), d.sent.some((r) => r.point === 'sun_direct')], [false, true, false]);
  assert.match(s.twin.left_out.find((x) => x.point === 'sun_direct').why, /unit/);
});

test('a part of the weather that is missing or strange is left out, and the rest goes on', async (t) => {
  const d = device(t, fromModel);
  d.web = (a) => { a.current.wind_speed_10m = 900; a.current.relative_humidity_2m = null; a.current_units.diffuse_radiation = 'kW/m²'; return new Response(JSON.stringify(a), { status: 200 }); };
  await d.minute();
  assert.deepEqual(d.sent.filter((r) => r.source === 'web').map((r) => r.point), ['outdoor_temp', 'sun_direct', 'wind_direction']);
});

test('a platform or a service that never answers delays nothing for long, and never the next decision', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const never = new Promise(() => {});
  for (const where of ['sites', 'service', 'store']) {
    const d = device(t, fromModel);
    let hang = false;
    let asked = 0;
    d.http = { ...d.http, get: (p, o) => { const mine = where === 'sites' ? p === '/api/v1/sites' : where === 'store' && o && o.params && o.params.keys === KEY + 'web-weather'; if (hang && mine) { asked++; return never; } return d.plain.get(p, o); } };
    if (where === 'service') d.web = (a) => { if (hang) { asked++; return never; } return new Response(JSON.stringify(a), { status: 200 }); };
    await d.minute();
    hang = true;
    const ticks = [];
    for (let i = 0; i < 14; i++) {
      let done = null;
      d.minute().then((s) => { done = s; }, (e) => { done = e; });
      let waited = 0;
      while (!done && waited < 30000) { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); t.mock.timers.tick(100); waited += 100; }
      assert.ok(done && done.counts, where + ': the minute ended');
      ticks.push(waited);
    }
    assert.ok(Math.max(...ticks) <= 13000, where + ' took ' + Math.max(...ticks));
    const s = d.nf.stored(KEY + 'status');
    assert.equal(s.counts.ticks, 15, where + ': every minute had its decision');
    assert.equal(s.counts.missed, 0);
    assert.equal(asked, 1, where + ': a request that hangs is not made again and again');
    assert.match(s.twin.web_weather.problem, /longer than 12 s|still hangs/);
    assert.equal(d.outdoor().length, 15); // the value from before still counts
    t.mock.restoreAll();
  }
});

test('what comes too late changes nothing', async () => {
  let now = START;
  let answer = null;
  const kept = [];
  const fetcher = () => new Promise((r) => { answer = r; });
  const web = createWebWeather({ http: { get: async () => ({ data: { sites: [] } }) }, store: { get: async () => kept.at(-1) || null, set: async (_, v) => { kept.push(v); } }, clock: { now: () => now }, fetcher, memory: {}, allMs: 20 });
  assert.match((await web.read(MODEL)).why, /longer than/);
  answer(new Response(JSON.stringify({ current_units: { temperature_2m: '°C' }, current: { time: START / 1000 - 60, temperature_2m: 5 } }), { status: 200 }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(kept, []);
  now += MIN;
  const next = web.read(MODEL);
  await new Promise((r) => setTimeout(r, 5));
  answer(new Response(JSON.stringify({ current_units: { temperature_2m: '°C' }, current: { time: START / 1000, temperature_2m: 6 } }), { status: 200 }));
  assert.equal((await next).values.outdoor_temp, 6);
  assert.equal(kept.length, 1);
});

test('weather of a place before is never that of a new place', async () => {
  let now = START;
  let sites = [];
  let up = true;
  let kept = null;
  const fetcher = async (url) => { if (!up) throw new Error('no internet'); return new Response(JSON.stringify({ current_units: { temperature_2m: '°C' }, current: { time: now / 1000, temperature_2m: Number(new URL(url).searchParams.get('latitude')) } }), { status: 200 }); };
  const web = createWebWeather({ http: { get: async () => ({ data: { sites } }) }, store: { get: async () => kept, set: async (_, v) => { kept = JSON.parse(JSON.stringify(v)); } }, clock: { now: () => now }, fetcher, memory: {} });
  const read = async (given, minutes) => { now += minutes * MIN; const w = await web.read(given); return w.why || w.values.outdoor_temp; };
  const own = (latitude) => ({ latitude, longitude: 8 });
  assert.equal(await read(own(50), 0), 50);
  up = false;
  assert.equal(await read(own(50), 1), 50);
  assert.match(await read(own(20), 1), /no internet/); // other settings, at once and not after ten minutes
  assert.match(await read({ model: own(30) }, 1), /no internet/); // another model
  up = true;
  assert.equal(await read({ model: own(30) }, 3), 30);
  sites = [own(10)];
  up = false;
  assert.match(await read({ model: own(30) }, 11), /no internet/); // the site has a place now, and the value of the model place is gone
  up = true;
  assert.equal(await read({ model: own(30) }, 3), 10);
  sites = [own(10), own(11)];
  assert.match(await read({ model: own(30) }, 11), /several sites/); // nobody knows which one: no value instead of the last one
});

test('what was refused before is no success when it comes again', async (t) => {
  const d = device(t, fromModel);
  d.answer = { new: 0, duplicates: 7, refused: 0, marked: 0, usable: 0, unknown: 0, unknown_points: [], taken_points: [], session: 's' };
  const s = await d.minute();
  assert.deepEqual([s.twin.ok, s.twin.rooms], [false, 0]);
  assert.match(s.twin.sender, /^nf-edge-[0-9a-f]{16}$/); // from the reviewed points, so it is the same after a restart
  assert.equal(d.sender, s.twin.sender);
});

test('delivered is not taken: the status says what the live link did with the readings', async (t) => {
  const d = device(t, fromModel);
  d.knows = () => false;
  let s = await d.minute();
  assert.deepEqual([s.twin.ok, s.twin.sent, s.twin.accepted, s.twin.unknown, s.twin.rooms], [false, 10, 0, 10, 0]);
  assert.match(s.twin.error, /took none of 10 readings.*outdoor_temp/);
  d.knows = (p) => p === 'outdoor_temp'; // partly: weather arrived, and no room
  s = await d.minute();
  assert.deepEqual([s.twin.ok, s.twin.accepted, s.twin.unknown, s.twin.rooms, s.twin.session], [true, 1, 9, 0, 'made link']);
  d.knows = undefined;
  s = await d.minute();
  assert.deepEqual([s.twin.ok, s.twin.accepted, s.twin.rooms, s.twin.unknown_points], [true, 10, 1, undefined]);
});

test('stored settings can not move the place of a package that only watches', async (t) => {
  const d = device(t, fromModel);
  d.nf.keys.set(KEY + 'config', Buffer.from(JSON.stringify({ mode: 'shadow', web_weather: { latitude: 1, longitude: 1 } })).toString('base64'));
  await d.minute();
  assert.equal(d.asked[0].q.latitude, '41.98');
});
