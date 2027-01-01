// The unit of a temperature: one conversion for the decision and for the readings that are sent on, and no guess when two names do not agree.
// Made points, no equipment. The packager asks the same questions in Python; the last test holds both rules together.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python.js');
const { createDouble } = require('./nf_edge_double.js');
const { START, pin } = require('./edge_device.js');
const ports = require('../../energyplus-twin/edge/nf_ports.js');
const Units = require('../../energyplus-twin/edge/units.js');

const LESSON = path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const clock = { now: () => START };
const SETPOINTS = { heat_c: 20, cool_c: 22 };

/** What one minute decides with and what it sends. `device` is the unit that the device shows now. */
async function minute({ value = 68, outdoor = 50, device = 'DEG_F', zone = {}, weather = {} } = {}) {
  const nf = createDouble({ clock });
  for (const uuid of ['u-zone', 'u-oat']) nf.points.find((p) => p.uuid === uuid).units = device;
  nf.see('u-zone', value, START);
  nf.see('u-oat', outdoor, START);
  const config = {
    zone: { name: 'MADE ZONE TEMP', pin: { ...pin('u-zone', 'ai.301'), unit: device }, ...zone },
    weather: [{ id: 'outdoor_temp', name: 'MADE OUTDOOR', pin: { ...pin('u-oat', 'ai.1'), unit: device }, ...weather }],
  };
  const inputs = ports.createInputs(nf.http, ports.createPoints(nf.http, clock));
  const seen = await inputs.zone(config).catch((e) => ({ error: e.message, code: e.code }));
  const rows = await inputs.telemetry(config, { mode: 'shadow', now: START, zone: seen, relays: null, setpoints: SETPOINTS });
  return { zone: seen, sent: Object.fromEntries(rows.map((r) => [r.point, r.value])), left: Object.fromEntries((rows.left_out || []).map((r) => [r.point, r.why])) };
}

test('68 °F is 20 °C for the decision and in what is sent, however the unit is written', async () => {
  for (const [device, more] of [['DEG_F', {}], ['DEG_F', { real_unit: 'F' }], ['DEGREES_FAHRENHEIT', { real_unit: 'degrees-fahrenheit' }]]) {
    const got = await minute({ device, zone: more, weather: more });
    assert.equal(got.zone.value_c, 20);
    assert.deepEqual(got.sent, { zone_temp: 20, outdoor_temp: 10 });
    assert.deepEqual(got.left, {});
  }
  assert.deepEqual((await minute({ value: 21, outdoor: 5, device: 'DEG_C' })).sent, { zone_temp: 21, outdoor_temp: 5 });
});

test('a configuration that names another unit than the device stops the reading, for the zone and outdoors', async () => {
  const zone = await minute({ zone: { real_unit: 'C' } });
  assert.equal(zone.zone.code, 'unit_unknown');
  assert.match(zone.zone.error, /the device says DEG_F.*the configuration says C/);
  assert.deepEqual(zone.sent, { outdoor_temp: 10 });
  assert.match(zone.left.zone_temp, /not clear/);
  const outdoor = await minute({ weather: { real_unit: 'C' } });
  assert.deepEqual(outdoor.sent, { zone_temp: 20 });
  assert.match(outdoor.left.outdoor_temp, /not clear/);
});

test('a unit that nobody names or that is not known is no °C', async () => {
  for (const device of ['', 'UNITS_UNKNOWN', 'NO_UNITS', 'DEGREES_KELVIN', 'DELTA_DEGREES_FAHRENHEIT', 'PERCENT']) {
    const got = await minute({ device });
    assert.equal(got.zone.code, 'unit_unknown', device);
    assert.deepEqual(got.sent, {}, device);
    assert.deepEqual(Object.keys(got.left).sort(), ['outdoor_temp', 'zone_temp']);
  }
  // A device without a unit, seen at the review, whose unit a person wrote down.
  for (const device of ['', 'UNITS_UNKNOWN', 'NO_UNITS']) assert.deepEqual((await minute({ device, zone: { real_unit: 'F' }, weather: { real_unit: 'F' } })).sent, { zone_temp: 20, outdoor_temp: 10 });
});

test('a value that can be no reading is not sent', async () => {
  const got = await minute({ value: 68, outdoor: 200, device: 'DEG_C' }); // 68 °C in a room: the device itself names the wrong unit
  assert.equal(got.zone.code, 'sensor_range');
  assert.equal(got.zone.value_c, undefined);
  assert.deepEqual(got.sent, {});
  assert.match(got.left.zone_temp, /outside -30 to 60/);
  assert.match(got.left.outdoor_temp, /outside -60 to 60/);
});

test('a review without the whole device is none', async () => {
  for (const device of [undefined, {}, { id: '11' }, { mac: '0b0b011' }, '11']) {
    const got = await minute({ zone: { pin: { uuid: 'u-zone', object: 'ai.301', device, unit: 'DEG_F' } } });
    assert.equal(got.zone.code, 'wrong_device', JSON.stringify(device));
    assert.ok(!('zone_temp' in got.sent));
  }
});

test('other weather is sent only in the unit that the twin server counts with', async () => {
  const nf = createDouble({ clock });
  const p = nf.points.find((x) => x.uuid === 'u-oat');
  nf.see('u-oat', 7, START);
  const sent = async (id, units) => {
    p.units = units;
    const rows = await ports.createInputs(nf.http, ports.createPoints(nf.http, clock)).telemetry({ weather: [{ id, name: 'MADE OUTDOOR' }] }, { mode: 'shadow', now: START, zone: { error: 'none' }, relays: null, setpoints: SETPOINTS });
    return rows.map((r) => r.value);
  };
  assert.deepEqual(await sent('wind_speed', 'METERS_PER_SECOND'), [7]);
  assert.deepEqual(await sent('wind_speed', 'MILES_PER_HOUR'), []);
  assert.deepEqual(await sent('outdoor_humidity', 'PERCENT_RELATIVE_HUMIDITY'), [7]);
  for (const id of ['sun_direct', 'sun_diffuse']) assert.deepEqual([await sent(id, 'WATTS_PER_SQUARE_METER'), await sent(id, ''), await sent(id, 'BTU_PER_HOUR_PER_SQUARE_FOOT')], [[7], [], []]);
  assert.deepEqual([await sent('wind_direction', 'DEGREES_ANGULAR'), await sent('wind_direction', 'DEGREES_CELSIUS'), await sent('solar', 'WATTS_PER_SQUARE_METER')], [[7], [], []]);
});

test('the packager knows the weather that the device and the web know', () => {
  const python = findPython();
  const done = spawnSync(python, pythonArgs(python, ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import deploy_nf; print(json.dumps(sorted(deploy_nf.WEATHER_IDS)))', LESSON]), { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  const ids = JSON.parse(done.stdout);
  assert.deepEqual(['outdoor_temp', ...Object.keys(ports.WEATHER)].sort(), ids);
  assert.deepEqual(Object.keys(require('../../energyplus-twin/edge/web_weather.js').FIELDS).sort(), ids);
});

test('the packager and the device use the same names of units', () => {
  const texts = ['DEG_F', 'deg-f', 'degF', '°F', 'F', 'FAHR', 'degrees-fahrenheit', 'DEGREES_FAHRENHEIT', 'DEG_C', '°C', 'c', 'Celsius', 'degrees_celsius', '', ' ', 'K', 'KELVIN', 'DELTA_DEG_F', 'PERCENT', 'CFM'];
  const python = findPython();
  const done = spawnSync(python, pythonArgs(python, ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import deploy_nf; print(json.dumps([deploy_nf.unit_of(t) for t in json.loads(sys.argv[2])]))', LESSON, JSON.stringify(texts)]), { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout), texts.map(Units.unitOf));
});
