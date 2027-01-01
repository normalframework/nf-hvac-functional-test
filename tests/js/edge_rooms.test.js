// Many rooms of one building: read from the platform, checked like the zone sensor, and sent to the twin server. Made points, no equipment.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createDouble } = require('./nf_edge_double.js');
const { START, pin, device } = require('./edge_device.js');
const ports = require('../../energyplus-twin/edge/nf_ports.js');

const clock = { now: () => START };
const ROOMS = 120;
const fs = require('node:fs');

function building(ROOMS = 120) {
  const nf = createDouble({ clock });
  const like = nf.points.find((p) => p.uuid === 'u-zone');
  for (let i = 0; i < ROOMS; i++) {
    nf.points.push({ ...like, uuid: 'u-room-' + i, name: 'MADE ROOM ' + i, protocolId: 'ai.' + (1000 + i), units: 'DEG_F' });
    nf.see('u-room-' + i, 68 + (i % 5) * 1.8, START);
  }
  const rooms = Array.from({ length: ROOMS }, (_, i) => ({ id: 'room_' + i, room: true, name: 'MADE ROOM ' + i, pin: { ...pin('u-room-' + i, 'ai.' + (1000 + i)), unit: 'DEG_F' } }));
  return { nf, rooms, read: (config) => ports.createInputs(nf.http, ports.createPoints(nf.http, clock)).telemetry(config, { mode: 'shadow', now: START, zone: { error: 'none' }, relays: null, setpoints: { heat_c: 20, cool_c: 24 } }) };
}

test('every room is read in °C, and one that is not sure is left out with the reason', async () => {
  const { nf, rooms, read } = building();
  nf.points.find((p) => p.uuid === 'u-room-3').units = 'DEG_C'; // changed after the review
  nf.see('u-room-4', 900, START);
  const rows = await read({ sensors: rooms });
  assert.equal(rows.length, ROOMS - 2);
  assert.deepEqual(rows.slice(0, 3).map((r) => [r.point, Math.round(r.value * 10) / 10]), [['room_0', 20], ['room_1', 21], ['room_2', 22]]);
  assert.deepEqual(rows.left_out.map((r) => r.point), ['zone_temp', 'room_3', 'room_4']);
});

test('a lost twin server is caught up with, and no room is dropped', async () => {
  const { rooms, read } = building();
  const got = [];
  let there = false;
  const twin = ports.createTwin(async (url, { body }) => {
    if (!there) throw new Error('gone');
    got.push(...JSON.parse(body).readings);
    return { ok: true, json: async () => ({ live: {} }) };
  }, 'http://127.0.0.1:5010', '');
  for (let i = 0; i < 20; i++) await assert.rejects(twin.push(await read({ sensors: rooms })));
  there = true;
  let last;
  for (let i = 0; i < 12; i++) last = await twin.push(await read({ sensors: rooms }));
  assert.equal(last.waiting, 0);
  assert.equal(got.length, 32 * ROOMS);
});

/** A twin server as strict as the real one: more than its limit in one request is refused whole. */
function strict(limit = ports.MOST_IN_ONE) {
  const server = { up: true, got: [], sizes: [], status: 0 };
  server.fetch = async (url, { body }) => {
    if (!server.up) throw new Error('gone');
    const rows = JSON.parse(body).readings;
    server.sizes.push(rows.length);
    const status = server.status || (rows.length > limit ? 422 : 202);
    if (status === 202) server.got.push(...rows);
    return { ok: status === 202, status, json: async () => ({ live: {}, detail: 'no' }) };
  };
  return server;
}

test('500 rooms after an outage: every request fits, the oldest come first, and it is caught up in one minute', async () => {
  const inbox = fs.readFileSync(path.resolve(__dirname, '../../energyplus-twin/twin_server/inbox.py'), 'utf8');
  assert.match(inbox, new RegExp('MAX_POLL_ROWS[^=]*= [0-9_]+, ' + ports.MOST_IN_ONE + ','), 'the limit is that of the twin server');
  const { rooms, read } = building(500);
  const server = strict();
  const twin = ports.createTwin(server.fetch, 'http://made', '');
  server.up = false;
  for (let i = 0; i < 9; i++) await assert.rejects(twin.push((await read({ sensors: rooms })).map((r) => ({ ...r, minute: i }))));
  server.up = true;
  const last = await twin.push((await read({ sensors: rooms })).map((r) => ({ ...r, minute: 9 })));
  assert.deepEqual([last.sent, last.waiting, last.rejected, last.discarded], [5000, 0, undefined, undefined]);
  assert.ok(Math.max(...server.sizes) <= ports.MOST_IN_ONE);
  assert.deepEqual([...new Set(server.got.map((r) => r.minute))], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('sending ends within its part of the minute, and what is lost is counted', async () => {
  let at = 0;
  const server = strict();
  const slow = ports.createTwin((...of) => { at += 9000; return server.fetch(...of); }, 'http://made', '', 5000, () => at);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ point: 'p' + i, value: 1 }));
  assert.deepEqual(await slow.push(many(5000)).then(({ sent, waiting }) => [sent, waiting]), [3000, 2000]);
  const twin = ports.createTwin(server.fetch, 'http://made', '');
  server.up = false;
  for (let i = 0; i < 61; i++) await twin.push(many(20)).catch((e) => { if (i === 60) assert.deepEqual(e.counts, { sent: 0, accepted: 0, duplicates: 0, refused: 0, marked: 0, unknown: 0, waiting: 1200, discarded: 20 }); });
  server.up = true;
  server.status = 422; // refused as it is: sending it again would stop everything behind it for good
  await assert.rejects(twin.push(many(20)), (e) => e.counts.rejected === 1000 && e.counts.waiting === 200);
  server.status = 0;
  assert.equal((await twin.push(many(20))).waiting, 0);
});

test('500 reviewed rooms are asked for in few requests, and each is still checked on its own', async () => {
  for (const [n, most] of [[50, 2], [500, 20]]) {
    const { nf, rooms, read } = building(n);
    nf.points.find((p) => p.uuid === 'u-room-3').hpldata = { deviceAddress: { deviceId: 99, mac: '0b0b099' } }; // the same UUID, now on another device
    nf.log.length = 0;
    const rows = await read({ sensors: rooms });
    assert.equal(rows.length, n - 1);
    assert.match(rows.left_out.find((r) => r.point === 'room_3').why, /device 99/);
    assert.ok(nf.log.length <= most, n + ' rooms took ' + nf.log.length + ' requests');
  }
});

test('a platform that does not answer is not asked once for each room', async () => {
  const { nf, rooms, read } = building(500);
  nf.faults['points-id'] = 503;
  nf.log.length = 0;
  const rows = await read({ sensors: rooms });
  assert.deepEqual([rows.length, rows.left_out.length], [0, 501]);
  assert.ok(nf.log.length < 5);
});

test('coils, valves and running states of a bigger system, each with its own rule', async () => {
  const { nf, read } = building();
  const like = nf.points.find((p) => p.uuid === 'u-zone');
  const sensors = [['coil.outlet_temp_c', 'DEG_F', 176], ['valve:coil', 'PERCENT', 62], ['valve:other', '', 40], ['box.damper_fraction', 'PERCENT', 30], ['status:pump', '', 1], ['status:fan', '', 7]].map(([id, units, value], i) => {
    nf.points.push({ ...like, uuid: 'u-more-' + i, name: 'MADE ' + id, protocolId: 'ai.' + (2000 + i), units });
    nf.see('u-more-' + i, value, START);
    return { id, name: 'MADE ' + id, pin: { ...pin('u-more-' + i, 'ai.' + (2000 + i)), unit: units } };
  });
  const rows = await read({ sensors });
  assert.deepEqual(rows.map((r) => [r.point, r.value]), [['coil.outlet_temp_c', 80], ['valve:coil', 62], ['box.damper_fraction', 0.3], ['status:pump', 1]]);
  assert.deepEqual(rows.left_out.map((r) => r.point), ['zone_temp', 'valve:other', 'status:fan']);
});

test('the whole loop on a simulated device: sensor, thermostat, relay write, read-back, twin server', async () => {
  const d = device();
  const sent = [];
  d.twin = { push: async (rows) => { sent.push(Object.fromEntries(rows.map((r) => [r.point, r.value]))); return { sent: rows.length, live: null }; } };
  d.edge = d.instance();
  await d.ready();
  d.zone = 18;
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: true, cool: false }); // written at the priority of the service
  let last = sent.at(-1);
  assert.deepEqual([Math.round(last.zone_temp * 10) / 10, last.heat_relay, last.cool_relay, last.unit_enable], [18, 1, 0, 1]);
  assert.ok(last.heating_setpoint_c > 20 && last.cooling_setpoint_c > 24, 'the actuators of the model ask for heat');

  d.zone = 21.5;
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: false, cool: false });
  last = sent.at(-1);
  assert.deepEqual([last.heat_relay, last.cool_relay, last.unit_enable], [0, 0, 0]);
  assert.ok(last.heating_setpoint_c < 20);
});

test('the arrows of the page change the relays through the thermostat, and never at once', async () => {
  const d = device();
  await d.ready();
  d.zone = 21.5; // 68 to 75 °F or so: nothing to do
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: false, cool: false });
  await d.edge.operate({ action: 'hold', by: 'site page', heat_c: '24', cool_c: '27', hours: '2' }); // as text, like the platform hands it on
  assert.deepEqual(d.on(), { heat: false, cool: false }); // the arrows write nothing: the next minute of the thermostat does
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: true, cool: false });
  await d.edge.operate({ action: 'resume', by: 'site page' });
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: false, cool: false });
  await assert.rejects(d.edge.operate({ action: 'hold', by: 'site page', heat_c: '24', cool_c: '24' }), /below cooling/);
});

test('the twin server gets what the relay does, also when somebody else holds it, and nothing for a relay that can not be read', () => {
  const inputs = ports.createInputs(null, null);
  const relay = (present) => ({ present, array: Array(16).fill(null), at: START });
  const seen = (heat, cool) => inputs.telemetry({}, { mode: 'shadow', now: START, zone: { error: 'none' }, relays: { heat, cool }, setpoints: { heat_c: 20, cool_c: 24 } });
  return Promise.all([seen(relay(1), relay(0)), seen(relay(0), { problem: 'no answer' })]).then(([both, one]) => {
    assert.deepEqual(both.slice(0, 2).map((r) => [r.point, r.value]), [['heat_relay', 1], ['cool_relay', 0]]);
    assert.deepEqual(one.map((r) => [r.point, r.value]), [['heat_relay', 0]]);
  });
});

test('the page sets one temperature, and the deadband around it is the work of the edge service', async () => {
  const hook = require(path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'nf_app', 'hooks', 'edge_twin.js'));
  const d = device();
  await d.ready();
  const said = [];
  const ask = (args) => hook({ sdk: { http: d.nf.http, logEvent: (m) => said.push(JSON.parse(m)) }, args: { request_id: 'r1', by: 'page', ...args } });
  const kept = () => JSON.parse(Buffer.from(d.nf.keys.get('energyplus-twin/edge/hold'), 'base64').toString());
  const f = (x) => (x - 32) / 1.8;
  await ask({ action: 'hold', setpoint_c: String(f(75)) });
  assert.ok(Math.abs(kept().heat_c - f(74)) < 1e-9 && Math.abs(kept().cool_c - f(76)) < 1e-9);
  assert.equal(kept().until ?? null, null); // like a thermostat on a wall: until somebody changes it
  assert.ok(said.some((m) => m.twin_answer === 'r1'), 'the page gets an answer');
  for (const bad of ['', 'x', '2', '60']) await assert.rejects(ask({ action: 'hold', setpoint_c: bad }), /setpoint/);
  await assert.rejects(ask({ action: 'hold', setpoint_c: '20', by: '' }), /who asks/);
  d.zone = f(71);
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: true, cool: false });
  await ask({ action: 'hold', setpoint_c: String(f(68)) });
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: false, cool: true });
  await d.minute(60 * 30);
  const { setpoints } = (await d.edge.operate({ action: 'status' })).status;
  assert.ok(Math.abs(setpoints.heat_c - f(67)) < 1e-9, 'it still holds on the next day');
});

test('with steps of ten minutes EnergyPlus gets the setpoints, and not a relay call that it would hold for so long', async () => {
  const { nf } = building();
  const points = ['heating_setpoint_c', 'cooling_setpoint_c', 'unit_enable', 'heat_relay', 'cool_relay'].map((point) => ({ point }));
  const relay = (on) => ({ present: on ? 1 : 0, array: Array(16).fill(null) });
  const told = async (step_minutes, call, heat) => {
    const rows = await ports.createInputs(nf.http, ports.createPoints(nf.http, clock)).telemetry({ link: { step_minutes, points } },
      { mode: 'field', now: START, zone: { error: 'none' }, relays: { heat: relay(heat), cool: relay(false) }, call, setpoints: { heat_c: 20, cool_c: 24 } });
    return points.map(({ point }) => rows.find((r) => r.point === point).value);
  };
  const heats = { heat: true, cool: false }, rests = { heat: false, cool: false };
  assert.deepEqual(await told(10, heats, true), [20, 24, 1, 1, 0]);
  assert.deepEqual(await told(10, rests, false), [20, 24, 1, 0, 0]); // off for now: the mean of the step is what EnergyPlus works out
  assert.deepEqual(await told(10, heats, false), [20, 24, 0, 0, 0]); // the relay does not follow, so nothing is delivered
  assert.equal((await told(1, rests, false))[2], 0); // with one minute it is the call itself
  assert.ok((await told(1, heats, true))[0] > 20);
});
