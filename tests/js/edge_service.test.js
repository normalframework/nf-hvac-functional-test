// The unattended edge service with a made clock, a made platform and no equipment. Field mode runs here only because the test allows it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..', '..');
const edge = path.join(root, 'energyplus-twin', 'edge');
const core = require(path.join(edge, 'sequence_core.js'));
const service = require(path.join(edge, 'service.js'));
const nfPorts = require(path.join(edge, 'nf_ports.js'));
const { createOutputs } = require(path.join(edge, 'nf_outputs.js'));
const { createFakeOutputs } = require(path.join(edge, 'fake_outputs.js'));
const { createDouble } = require('./nf_edge_double.js');

const { START, MIN, toF, pin, REVIEWED, device, enable } = require('./edge_device.js');
const block = (s, role = 'heat') => s.block[role] && s.block[role].code;

test('heats and cools without any browser, inside the band it does nothing', async () => {
  const d = await device().ready();
  assert.equal(block(await d.minute()), 'deadband');
  d.zone = 19.4;
  const s = await d.minute();
  assert.deepEqual([s.on.heat, s.on.cool, d.on()], [true, false, { heat: true, cool: false }]);
  assert.equal(block(s, 'heat'), null);
  assert.equal(s.relays.heat.slot, 12);
  d.zone = 20.6;
  await d.minute(3);
  assert.deepEqual(d.on(), { heat: false, cool: false });
  d.zone = 24.6;
  await d.minute(12);
  assert.deepEqual(d.on(), { heat: false, cool: true });
});

test('minimum times: a start waits, a normal stop waits, a changed mode of the house waits longest', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.zone = 21; // one minute later no call any more
  const s = await d.minute();
  assert.deepEqual([s.call.heat, d.on().heat, s.steps.heat.at(-1).code], [false, true, 'min_on']);
  await d.minute(2);
  assert.equal(d.on().heat, false);
  d.zone = 19;
  assert.equal(block(await d.minute()), 'min_off');
  await d.minute(3);
  assert.equal(d.on().heat, false);
  await d.minute();
  assert.equal(d.on().heat, true);
  d.zone = 25;
  await d.minute(3);
  assert.equal(d.on().heat, false);
  assert.equal(block(await d.minute(8), 'cool'), 'min_off');
  assert.equal(d.on().cool, false);
  await d.minute(3);
  assert.equal(d.on().cool, true);
});

test('never both outputs, over a day of wild temperatures and setpoints', async () => {
  const d = await device().ready();
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let starts = 0;
  let was = d.on();
  const last = { heat: -1e9, cool: -1e9 };
  for (let i = 0; i < 1440; i++) {
    d.zone = 15 + next() * 14;
    if (i % 97 === 0) await d.edge.operate({ action: 'hold', by: 'test', heat_c: 16 + next() * 6, cool_c: 23.5 + next() * 4, hours: 1 });
    await d.minute();
    const now = d.on();
    assert.ok(!(now.heat && now.cool), 'both at minute ' + i);
    for (const role of core.ROLES) {
      if (now[role] && !was[role]) { starts++; assert.ok(i - last[role] >= 5, role + ' restarted after ' + (i - last[role]) + ' min'); }
      if (!now[role] && was[role]) last[role] = i;
    }
    was = now;
  }
  assert.ok(starts > 20);
});

test('a changed setpoint acts at the next minute, ends by itself, and a bad one is refused', async () => {
  const d = await device().ready();
  await d.minute();
  await d.edge.operate({ action: 'hold', by: 'Ann', heat_c: 23, cool_c: 26, hours: 1 });
  const s = await d.minute();
  assert.deepEqual([d.on().heat, s.setpoints.source], [true, 'operator hold']);
  await assert.rejects(d.edge.operate({ action: 'hold', by: 'Ann', heat_c: 23, cool_c: 23.5 }), /setpoints must/);
  await assert.rejects(d.edge.operate({ action: 'hold', by: 'Ann', heat_c: 23, cool_c: 26, hours: 48 }), /at most 24/);
  await assert.rejects(d.edge.operate({ action: 'enable' }), /who asks/);
  assert.equal((await d.minute(61)).setpoints.source, 'schedule 00:00');
  assert.equal(d.on().heat, false);
});

test('the schedule follows the clock of the building through both clock changes', () => {
  const config = { tz: 'America/Chicago', schedule: [{ days: [1, 2, 3, 4, 5], at: '06:30', heat_c: 21, cool_c: 24 }, { days: [0, 1, 2, 3, 4, 5, 6], at: '22:00', heat_c: 17, cool_c: 27 }] };
  const at = (iso) => core.setpointsAt(Date.parse(iso), config).heat_c;
  assert.deepEqual([at('2026-01-12T12:29:00Z'), at('2026-01-12T12:30:00Z')], [17, 21]); // 06:30 CST
  assert.deepEqual([at('2026-03-09T11:29:00Z'), at('2026-03-09T11:30:00Z')], [17, 21]); // 06:30 CDT, a day after the change
  assert.deepEqual([at('2026-11-02T12:29:00Z'), at('2026-11-02T12:30:00Z')], [17, 21]); // 06:30 CST again
  assert.equal(at('2026-01-11T18:00:00Z'), 17); // Sunday noon: no morning row
  assert.match(core.problems({ tz: 'Mars/Base' })[0], /time zone/);
  assert.match(core.problems({ schedule: [{ days: [1], at: '6:30', heat_c: 21, cool_c: 24 }] })[0], /06:30/);
});

const SENSOR_FAULTS = {
  sensor_stale: (d) => d.minute(6, { sensor: false }),
  sensor_missing: (d) => { d.nf.values.delete('u-zone'); return d.minute(1, { sensor: false }); },
  sensor_range: (d) => { d.zone = 71; return d.minute(); },
  sensor_time: (d) => { d.clock.t += MIN; d.see(d.clock.t + 5 * MIN); return d.edge.tick().then((r) => r.status); },
  communication: (d) => { d.nf.faults['GET /api/v1/point/data'] = 503; return d.minute(); },
};
for (const [code, make] of Object.entries(SENSOR_FAULTS)) {
  test('a bad measurement turns a running output off at once, whatever the minimum time: ' + code, async () => {
    const d = await device().ready();
    d.zone = 19;
    await d.minute();
    assert.equal(d.on().heat, true);
    const s = await make(d);
    assert.deepEqual([block(s), s.steps.heat.find((r) => r.id === 'sensor').code, d.on()], [code, code, { heat: false, cool: false }]);
    assert.equal(s.zone.source, 'measured'); // never replaced by a simulated one
  });
}

test('a point that is not the reviewed one is not used', async () => {
  for (const [change, code] of [[(p) => { p.hpldata.deviceAddress.deviceId = 12; }, 'wrong_device'], [(p) => { p.hpldata.deviceAddress.mac = '0b0b012'; }, 'wrong_device'], [(p) => { p.protocolId = 'bo.9'; }, 'wrong_device'], [(p) => { p.uuid = 'other'; }, 'point_missing']]) {
    const d = await device().ready();
    change(d.nf.points.find((p) => p.uuid === 'u-heat'));
    d.clock.t += 3700000; // the list is read again every hour
    d.zone = 19;
    const s = await d.minute();
    assert.equal(block(s), code);
    assert.equal(d.nf.log.filter((l) => l[1] === '/api/v2/command/write').length, 0);
  }
  const none = await device({ config: { ...REVIEWED, heat: { name: 'MADE HEAT' } } }).ready();
  none.zone = 19;
  assert.equal(block(await none.minute()), 'not_approved');
});

test('a name on two devices is refused, and a point far down the list is found', async () => {
  const d = await device({ config: { mode: 'shadow', zone: { name: 'TWICE' } } }).ready();
  assert.equal(block(await d.minute()), 'point_ambiguous');
  await d.edge.operate({ action: 'configure', by: 'test', config: { mode: 'shadow', zone: { name: 'LATE POINT' } } });
  d.nf.see('u-late', 21.5, d.clock.t + MIN);
  const s = await d.minute();
  assert.equal(s.zone.value_c, 21.5);
});

test('a slot of another program is left alone, above ours or below', async () => {
  for (const [slot, code] of [[8, 'priority_higher'], [16, 'priority_occupied'], [12, 'priority_occupied']]) {
    const d = await device().ready();
    d.nf.array('u-heat')[slot - 1] = 1;
    d.zone = 19;
    const s = await d.minute(2);
    assert.equal(block(s), code);
    assert.equal(d.nf.array('u-heat')[slot - 1], 1);
  }
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.nf.array('u-heat')[7] = 0; // an operator takes over while it runs
  const s = await d.minute();
  assert.deepEqual([block(s), d.nf.array('u-heat')[7], d.nf.array('u-heat')[11]], ['priority_higher', 0, null]);
});

test('an output without a priority array is not used', async () => {
  const d = await device().ready();
  d.nf.arrays.set('u-heat', []);
  d.zone = 19;
  assert.equal(block(await d.minute()), 'priority_missing');
  assert.equal(d.nf.log.filter((l) => l[1] === '/api/v2/command/write').length, 0);
});

test('an output that does not answer is given up after three tries, also with waiting time between them', async () => {
  const d = await device().ready();
  d.nf.stuck.add('u-heat');
  d.zone = 19;
  const s = await d.minute(40);
  assert.match(s.lockout, /3 commands in a row/);
  assert.equal(block(s), 'lockout');
  assert.equal(d.nf.log.filter((l) => l[1] === '/api/v2/command/write').length, 3);
  assert.deepEqual([d.on().heat, d.nf.commands.size], [false, 0]);
  await assert.rejects(enable(d.edge, 'Ann'), /reset/);
  d.nf.stuck.clear();
  await d.edge.operate({ action: 'reset', by: 'Ann' });
  assert.equal(block(await d.minute()), 'disabled'); // a reset does not switch on
  await enable(d.edge, 'Ann');
  await d.minute(6);
  assert.equal(d.on().heat, true);
});

test('switched off acts at once, also while a minute is at work', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  await d.edge.operate({ action: 'disable', by: 'Ann' });
  assert.deepEqual([d.on().heat, d.nf.commands.size], [false, 0]);
  assert.equal(block(await d.minute()), 'disabled');
  await enable(d.edge, 'Ann');
  await d.minute(3);
  const other = d.instance(); // the request arrives in another process, just before the write
  let done = false;
  d.nf.faults['POST /api/v2/command'] = async () => { if (!done) { done = true; await other.operate({ action: 'disable', by: 'Ann' }); } };
  d.clock.t += 10 * MIN; // the command had to be started again
  await d.minute();
  assert.deepEqual([done, d.on().heat, d.nf.commands.size], [true, false, 0]);
  assert.equal((await d.edge.operate({ action: 'status' })).enable.on, false);
});

// A stop that says it worked is final. The writer is held at the last possible moment: every check of its own has passed.
/** An instance whose first `what` waits. `reached` ends when it is there, `go` lets it on. */
function stalled(d, what = 'write') {
  const gate = {};
  gate.reached = new Promise((r) => { gate.here = r; });
  gate.go = null;
  const held = new Promise((r) => { gate.go = r; });
  let first = true;
  const points = nfPorts.createPoints(d.nf.http, d.clock);
  gate.edge = d.instance({ outputs: (c) => {
    const real = createOutputs(d.nf.http, points, c, { allowed: true, pause: async () => {} });
    return { ...real, [what]: async (...args) => { if (first) { first = false; gate.here(); await held; } return real[what](...args); } };
  } });
  return gate;
}
const SWAPPED = { ...REVIEWED, heat: REVIEWED.cool, cool: REVIEWED.heat };
const STOPS = { disable: { action: 'disable', by: 'Ann' }, reset: { action: 'reset', by: 'Ann' }, configure: { action: 'configure', by: 'Ann', config: SWAPPED } };
for (const [name, order] of Object.entries(STOPS)) for (const same of [true, false]) for (const what of ['write', 'start']) {
  test('a writer that stalls before its ' + what + ' switches nothing on after ' + name + ', asked in ' + (same ? 'the same' : 'another') + ' instance', async () => {
    const d = await device().ready();
    await d.edge.operate({ action: 'disable', by: 'test' }); // nothing is held, so this minute has to start a command
    await enable(d.edge, 'test');
    d.clock.t += 700000; // the first instance is silent for long, the stalled one takes over
    const slow = stalled(d, what);
    d.zone = 19.4;
    d.see();
    const minute = slow.edge.tick();
    await slow.reached;
    const answer = await (same ? slow.edge : d.instance()).operate(order);
    assert.deepEqual([answer.ok, answer.enable.on, answer.release.state], [true, false, 'confirmed']);
    slow.go();
    await minute;
    const after = d.on();
    await d.minute(1, { by: slow.edge });
    assert.deepEqual([after, d.on()], [{ heat: false, cool: false }, { heat: false, cool: false }]);
    assert.equal(d.nf.log.filter((l) => l[1] === '/api/v2/command/write' && l[0] === 'POST').filter((l) => d.nf.commands.has(String(l[2].command_id))).length, 0);
    assert.equal(d.nf.commands.size, 0);
  });
}

test('a stop that could not be confirmed says so, apart from the wish to be off', async () => {
  const running = async () => { const d = await device().ready(); d.zone = 19; await d.minute(); assert.equal(d.on().heat, true); return d; };
  let d = await running();
  d.nf.faults['DELETE /api/v2/command'] = 503;
  let got = await d.edge.operate(STOPS.disable);
  assert.deepEqual([got.ok, got.enable.on, got.release.state, d.on().heat], [false, false, 'unknown', true]);
  assert.match(got.release.text, /by itself/); // the lease
  d.nf.faults = {};
  assert.deepEqual([(await d.minute()).release.state, d.on().heat], ['confirmed', false]);

  d = await running();
  d.nf.faults['bacnet/readproperty'] = 503; // it ended, and nobody can see the output
  got = await d.edge.operate(STOPS.disable);
  assert.deepEqual([got.ok, got.release.state, got.release.ended], [false, 'unknown', true]);

  d = await running();
  d.nf.faults['GET /api/v2/command'] = 503;
  got = await d.edge.operate(STOPS.disable);
  assert.deepEqual([got.ok, got.release.state], [false, 'unknown']);

  d = await running();
  d.nf.zombie = true; // the platform ended the command and the device did not take the release
  got = await d.edge.operate(STOPS.disable);
  assert.deepEqual([got.ok, got.release.state, d.on().heat], [false, 'pending', true]);
  assert.equal((await d.minute()).release.state, 'pending');
  d.nf.array('u-heat')[11] = null;
  assert.equal((await d.minute()).release.state, 'confirmed');
});

test('a new configuration waits until the old outputs are let go', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.nf.faults['DELETE /api/v2/command'] = 503;
  const got = await d.edge.operate(STOPS.configure);
  assert.deepEqual([got.ok, got.configured, got.enable.on], [false, false, false]);
  assert.equal(d.nf.stored(service.KEYS.config).heat.name, 'MADE HEAT');
  d.nf.faults = {};
  assert.equal(block(await d.minute()), 'disabled');
  assert.deepEqual([(await d.edge.operate(STOPS.configure)).configured, d.nf.stored(service.KEYS.config).heat.name], [true, 'MADE COOL']);
});

test('a stop leaves the command of another page alone and says that the output is still in use', async () => {
  const d = await device().ready();
  const { data } = await d.nf.http.post('/api/v2/command', { name: nfPorts.COMMAND_NAME, duration: '600s' });
  await d.nf.http.post('/api/v2/command/write', { command_id: data.id, writes: [{ point: { uuid: 'u-heat' }, value: { real: 1 } }] });
  const got = await d.edge.operate(STOPS.disable);
  assert.deepEqual([got.ok, got.release.state, got.enable.on, d.on().heat, d.nf.commands.size], [false, 'other_holder', false, true, 1]);
});

test('an instance that takes over ends the command of the silent one', async () => {
  const d = await device().ready();
  const slow = stalled(d);
  await d.edge.operate({ action: 'disable', by: 'test' });
  await enable(d.edge, 'test');
  d.clock.t += 700000;
  d.zone = 19;
  d.see();
  const minute = slow.edge.tick();
  await slow.reached;
  for (const c of d.nf.commands.values()) c.until += 600000; // even when the lease would last
  await d.minute(3, { by: d.instance() });
  d.zone = 21;
  slow.go();
  await minute;
  const late = String(d.nf.log.filter((l) => l[1] === '/api/v2/command/write').at(-1)[2].command_id);
  assert.deepEqual([d.nf.commands.has(late), d.on().heat], [false, false]); // the platform refused it
  assert.ok(d.nf.commands.size <= 1);
});

test('two schedulers: one works, the other waits, and never two owners', async () => {
  const d = await device().ready();
  const second = d.instance();
  d.zone = 19;
  await d.minute();
  assert.equal((await second.tick()).skipped, 'standby');
  assert.equal((await d.edge.tick()).skipped, 'duplicate'); // the same minute asked for twice
  for (let i = 0; i < 20; i++) {
    d.clock.t += MIN;
    d.see();
    const got = await Promise.all([d.edge.tick(), second.tick()]);
    assert.equal(got.filter((g) => g.status).length, 1);
    assert.ok(d.nf.commands.size <= 1);
  }
  assert.equal(d.on().heat, true);
});

test('two new instances in the same moment: the platform gives the outputs to one', async () => {
  const d = await device().ready();
  d.zone = 19;
  const both = [d.instance(), d.instance()];
  for (let i = 0; i < 12; i++) {
    d.clock.t += MIN;
    d.see();
    await Promise.all(both.map((b) => b.tick()));
    assert.ok(d.nf.commands.size <= 1);
    assert.ok(!d.on().cool);
  }
  assert.equal(d.on().heat, true);
});

test('a restart: the lease of the lost process ends by itself, then the new one goes on with the waiting times', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  const next = d.instance();
  const seen = [];
  for (let i = 0; i < 10; i++) { const s = await d.minute(1, { by: next }); d.nf.lapse(); seen.push([s.skipped || block(s), d.on().heat]); }
  assert.deepEqual(seen.slice(0, 2), [['standby', true], ['standby', true]]); // still leased, nobody else touches it
  assert.equal(seen[2][1], false); // the lease has ended
  assert.ok(seen.some((s) => s[0] === 'min_off'));
  assert.deepEqual(seen.at(-1), [null, true]);
  assert.ok(d.nf.stored(service.KEYS.audit).some((r) => r.what === 'took over'));
});

test('nothing runs any more: the platform releases the output within the lease', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.clock.t += service.LEASE_S * 1000 - 1000;
  d.nf.lapse();
  assert.equal(d.on().heat, true);
  d.clock.t += 2000;
  d.nf.lapse();
  assert.equal(d.on().heat, false);
});

test('late, missed and set-back minutes are counted and never made up for', async () => {
  const d = await device().ready();
  await d.minute();
  const before = (await d.edge.operate({ action: 'status' })).status.counts;
  d.clock.t += 9 * MIN;
  const s = await d.minute();
  assert.deepEqual([s.counts.ticks - before.ticks, s.counts.missed - before.missed], [1, 9]);
  d.zone = 19;
  await d.minute();
  assert.equal(d.on().heat, true);
  d.clock.t -= 30 * MIN;
  assert.equal(block(await d.minute()), 'clock_back');
  assert.equal(d.on().heat, false);
  await d.minute(12); // the times of before lie ahead of the clock now, so the longest wait counts
  assert.equal(d.on().heat, true);
});

test('a minute that took too long switches nothing on', async () => {
  const d = await device().ready();
  d.zone = 19;
  d.nf.faults['POST /api/v2/command'] = (body) => { if (body.name) d.clock.t += 45000; };
  await d.edge.operate({ action: 'disable', by: 'test' }); // so that a new command has to be asked for
  await enable(d.edge, 'test');
  const s = await d.minute();
  assert.deepEqual([block(s), d.on().heat], ['command_failed', false]);
  assert.match(s.steps.heat.find((r) => r.id === 'owner').text, /too long/);
});

test('a renewal that fails, and a program that holds the outputs', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.nf.faults['POST /api/v2/command/'] = 503;
  const s = await d.minute();
  assert.match(s.steps.heat.find((r) => r.id === 'owner').text, /not renewed/);
  assert.equal(d.on().heat, false);
  const e = await device().ready();
  await e.minute();
  await e.edge.operate({ action: 'disable', by: 'test' });
  await e.nf.http.post('/api/v2/command', { name: nfPorts.COMMAND_NAME, duration: '86000s' }); // the page
  await enable(e.edge, 'test');
  e.zone = 19;
  assert.equal(block(await e.minute()), 'other_owner');
  assert.equal(e.nf.commands.size, 1);
});

test('the review ends, or was never given', async () => {
  const d = await device({ config: { ...REVIEWED, approval: { by: 'x', valid_until: new Date(START + 1500000).toISOString() } } }).ready();
  d.zone = 19;
  await d.minute();
  assert.equal(d.on().heat, true);
  assert.equal(block(await d.minute(3)), 'approval_expired');
  assert.equal(d.on().heat, false);
  for (const [config, code] of [[{ ...REVIEWED, approval: undefined }, 'not_approved'], [{ ...REVIEWED, schedule: [] }, 'no_schedule']]) {
    const e = await device({ config }).ready();
    e.zone = 19;
    assert.equal(block(await e.minute()), code);
    assert.deepEqual(e.nf.writes(), []);
  }
});

test('the platform does not answer: no write, and it goes on afterwards', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  d.nf.faults['/api/'] = 503;
  d.clock.t += MIN;
  await assert.rejects(d.edge.tick());
  d.clock.t += 2 * MIN;
  d.nf.lapse();
  assert.equal(d.on().heat, false);
  d.nf.faults = {};
  await d.minute(8);
  assert.equal(d.on().heat, true);
});

test('an absent twin server, or one that answers late, changes nothing about the control', async () => {
  const d = device();
  let pushed = 0;
  d.twin = { push: async () => { pushed++; throw new Error('connect ECONNREFUSED'); } };
  d.edge = d.instance();
  await d.ready();
  d.zone = 19;
  const s = await d.minute();
  assert.equal(d.on().heat, true);
  assert.ok(pushed > 0);
  assert.match(s.twin.error, /ECONNREFUSED/);
});

test('shadow mode has nothing to write with, and real outputs are off unless the program allows them', async () => {
  const d = await device({ config: { ...REVIEWED, mode: 'shadow' } }).ready();
  await assert.rejects(enable(d.edge, 'Ann'), /no outputs/);
  d.zone = 19;
  const s = await d.minute(5);
  assert.deepEqual([s.call.heat, block(s), s.relays.heat.present], [true, 'shadow', 0]); // it reads them
  assert.deepEqual(d.nf.writes(), []);
  const e = await device({ allowed: false }).ready();
  e.zone = 19;
  assert.equal(block(await e.minute(5)), 'field_disabled');
  assert.deepEqual(e.nf.writes(), []);
});

test('a configuration that can not be used only watches', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  await assert.rejects(d.edge.operate({ action: 'configure', by: 'x', config: { mode: 'field', limits: { sensor_max_age_s: 9999 } } }), /900/);
  d.nf.keys.set(service.KEYS.config, Buffer.from(JSON.stringify({ ...REVIEWED, limits: { min_off_s: 'never' } })).toString('base64')); // written past the service
  const s = await d.minute();
  assert.deepEqual([s.mode, d.on().heat, s.config_problems.length], ['shadow', false, 1]);
});

test('a new configuration releases the old outputs and starts switched off', async () => {
  const d = await device().ready();
  d.zone = 19;
  await d.minute();
  await d.edge.operate({ action: 'configure', by: 'Ann', config: { ...REVIEWED, heat: REVIEWED.cool, cool: REVIEWED.heat } });
  assert.deepEqual([d.on(), d.nf.commands.size], [{ heat: false, cool: false }, 0]);
  assert.equal(block(await d.minute()), 'disabled');
  await enable(d.edge, 'Ann');
  assert.equal(block(await d.minute()), 'min_off'); // perhaps other equipment: it may have stopped just now
});

test('bench mode: a simulated house and simulated relays, no real point is read or written', async () => {
  const d = device({ config: { mode: 'bench' } });
  const house = { zone: 19.8, step: 0, inputs: null };
  d.bench = { read: async () => ({ run: { id: 'r', step: ++house.step, at: d.clock.t }, zone_c: house.zone, at: d.clock.t }), write: async (run, call) => { house.zone += call.heat ? 0.2 : -0.05; house.inputs = call; } };
  d.edge = d.instance();
  await d.ready();
  const s = await d.minute(120, { sensor: false });
  assert.equal(s.relays.kind, 'simulated relay');
  assert.ok(d.fake.writes.length >= 2);
  assert.ok(house.zone > 20.9 && house.zone < 23.1, String(house.zone));
  assert.deepEqual(d.nf.writes(), []);
  assert.equal(d.nf.log.filter((l) => l[1].startsWith('/api/v1/bacnet') || l[1] === '/api/v1/point/data').length, 0);
  d.bench.read = async () => { throw new Error('the simulated house is gone'); };
  assert.equal(block(await d.minute(1, { sensor: false })), 'simulation');
});

test('stored data stays small over two weeks', async () => {
  const d = await device({ config: { ...REVIEWED, limits: { min_on_s: 0, min_off_s: 0, changeover_s: 0 } } }).ready();
  let most = 0;
  for (let i = 0; i < 20160; i += 7) { d.zone = i % 2 ? 19 : 25; await d.minute(); if (i % 700 === 0) most = Math.max(most, [...d.nf.keys.values()].reduce((n, v) => n + v.length, 0)); }
  assert.ok(d.nf.stored(service.KEYS.audit).length <= service.AUDIT_ROWS);
  assert.ok(most < 100000, most + ' bytes');
});

test('the packaged hook as it is: every action and a full review in the store lead to no command', async () => {
  const { spawnSync } = require('node:child_process');
  const { findPython } = require('./find_python.js');
  const os = require('node:os');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-hook-'));
  try {
    const source = path.join(root, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'nf_app', 'hooks', 'edge_twin.js');
    fs.copyFileSync(source, path.join(out, 'edge_twin.js'));
    const code = "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import deploy_nf as d; d.bundle_edge(pathlib.Path(sys.argv[2]), {'bindings': [{'id': 'zone_temp', 'real_point': 'MADE ZONE TEMP'}, {'id': 'heat_call', 'real_point': 'MADE HEAT'}, {'id': 'cool_call', 'real_point': 'MADE COOL'}]})";
    const made = spawnSync(findPython(), ['-c', code, path.dirname(path.dirname(path.dirname(source))), path.join(out, 'edge_twin.js')], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const text = fs.readFileSync(path.join(out, 'edge_twin.js'), 'utf8');
    assert.match(text, /const FIELD_OUTPUTS = false;/);
    assert.doesNotMatch(text, /energyplus-twin\/' \+ name/);
    const hook = require(path.join(out, 'edge_twin.js'));
    const nf = createDouble();
    const events = [];
    const run = (args) => hook({ sdk: { http: nf.http, logEvent: (e) => events.push(e) }, args });
    nf.see('u-zone', toF(19));
    const s = (await run()).status;
    assert.deepEqual([s.mode, s.call.heat, block(s), s.relays.heat.name], ['shadow', true, 'shadow', 'MADE HEAT']);
    await run({ action: 'configure', by: 'x', config: { ...REVIEWED, approval: { by: 'x', valid_until: '2099-01-01T00:00:00Z' }, field_outputs: true, allowed: true } });
    await run({ action: 'enable', by: 'x', stop: (await run({ action: 'status' })).stop.id, allowed: true, FIELD_OUTPUTS: true });
    const real = Date.now;
    try {
      for (let i = 1; i < 30; i++) {
        Date.now = () => real() + i * MIN;
        nf.see('u-zone', toF(19), Date.now());
        const got = await run();
        assert.equal(block(got.status), 'field_disabled');
      }
    } finally { Date.now = real; }
    assert.equal((await run({ action: 'status', request_id: 'q1' })).enable.on, true);
    assert.deepEqual(nf.writes(), []);
    assert.ok(events.length < 60);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
