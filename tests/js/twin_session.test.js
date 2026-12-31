// Lesson 10 session integrity: read-only status, one advance per step, traceable commands, honest point writes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Plant, Points, started, freshHook, deferred, tick } = require('./twin_harness');

test('status polls during a delayed advance and a delayed write change nothing', async () => {
  const { plant, points, run } = await started();
  const advance = deferred();
  const write = deferred();
  plant.on.advance = async () => { await advance.promise; };
  let slow = true;
  points.before = async () => { if (slow) { slow = false; await write.promise; } };
  const writesBefore = points.writes.length;
  const advancesBefore = plant.advances.length;

  const step = run({ action: 'step' });
  await tick();
  const poll1 = await run({ action: 'status' });       // while the plant is advancing
  await assert.rejects(run({ action: 'step' }), /still running/);
  advance.release();
  await tick();
  const poll2 = await run({ action: 'status' });       // while the points are being written
  await assert.rejects(run({ action: 'step' }), /still running/);
  assert.equal(points.writes.length, writesBefore, 'polls must not write points');
  assert.equal(poll1.busy, true);
  assert.equal(poll2.busy, true, 'the guard covers the publication');
  write.release();
  const done = await step;

  assert.equal(plant.advances.length, advancesBefore + 1);
  const mine = points.writes.slice(writesBefore);
  assert.equal(new Set(mine.map((w) => w.ts)).size, 1, 'one timestamp per sample');
  assert.equal(mine.at(-1).label, 'bop_seq', 'the sample id is written last');
  assert.equal(points.values.get('bop_seq').real, done.sample_id);
  assert.equal(points.values.get('bop_zone_temp_c').real, done.points.bop_zone_temp_c);
});

test('every run logs its answer in parts, because the runs API returns no return value', async () => {
  const { hook, points } = await started();
  const log = [];
  const sdk = { ...points.io.sdk, logEvent: (m) => { log.push(JSON.parse(m)); } };
  const joined = () => JSON.parse(log.map((p) => p.data).join(''));
  const answer = await hook({ ...points.io, sdk, args: { action: 'step', steps: 8, request_id: 'r1' } });
  assert.ok(log.length > 1 && log.every((p, i) => p.twin_answer === 'r1' && p.part === i + 1 && p.parts === log.length && p.data.length <= 6000));
  assert.deepEqual(joined(), JSON.parse(JSON.stringify(answer)));
  log.length = 0;
  await assert.rejects(hook({ ...points.io, sdk, args: { action: 'dance', request_id: 'r2' } }), /unknown action/);
  assert.deepEqual([joined().ok, joined().request_id, /unknown action/.test(joined().error)], [false, 'r2', true]);
});

test('status keeps an error visible and reports no writes', async () => {
  const { plant, points, run } = await started();
  plant.on.advance = async () => ({ code: 400, body: 'bad input' });
  await assert.rejects(run({ action: 'step' }), /bad input/);
  const n = points.writes.length;
  for (let i = 0; i < 2; i++) {
    const s = await run({ action: 'status' });
    assert.match(s.error, /bad input/);
    assert.equal(s.written, 0);
  }
  assert.equal(points.writes.length, n);
});

test('a returned result is not changed by later actions', async () => {
  const { run } = await started();
  const first = await run({ action: 'step' });
  const copy = JSON.stringify(first);
  await run({ action: 'step' });
  assert.equal(JSON.stringify(first), copy);
});

test('failed publication after an advance is retried without a second advance', async () => {
  const { plant, points, run } = await started();
  const n = plant.advances.length;
  points.before = async (label) => { if (label === 'bop_hp_power_w') return 'drop'; };
  await assert.rejects(run({ action: 'step' }), /publication of sample .* incomplete/);
  assert.equal(plant.advances.length, n + 1);
  const pending = await run({ action: 'status' });
  assert.equal(pending.publication_pending, true);
  assert.equal(pending.publication.failed[0].label, 'bop_hp_power_w');
  points.before = async () => {};
  const retry = await run({ action: 'step' });
  assert.equal(plant.advances.length, n + 1, 'the retry must not advance');
  assert.equal(retry.advanced, 0);
  assert.equal(retry.publication_retry, true);
  assert.equal(retry.publication.ts, pending.publication.ts, 'same sample, same timestamp');
  assert.equal((await run({ action: 'step' })).advanced, 1);
  assert.equal(plant.advances.length, n + 2);
});

test('applied command and next decision are separate at a threshold crossing', async () => {
  const { plant, run } = await started({}, { zoneC: 20 });
  plant.zones = [22];
  const r = await run({ action: 'step' });
  const [i] = r.intervals;
  assert.equal(i.input_temp_c, 20);
  assert.deepEqual(i.prior_memory, { heating: false, cooling: false });
  assert.deepEqual(i.applied_call, { heating: true, cooling: false, advisory: false, cooling_advisory: true });
  assert.deepEqual(i.actual_override_payload, { oveTSet_u: 294.15, oveTSet_activate: 1 });
  assert.deepEqual(plant.advances.at(-1), i.actual_override_payload);
  assert.equal(i.result.bop_zone_temp_c, 22);
  assert.deepEqual(i.next_call, { heating: false, cooling: false });
  assert.equal(i.end_time_s - i.start_time_s, 900);
  assert.equal(r.points.bop_cdl_heating, 1);
  assert.equal(r.points.bop_next_heating, 0);
});

test('a batch of three steps keeps three interval records', async () => {
  const { plant, run } = await started({}, { zoneC: 20 });
  plant.zones = [21.2, 21.6, 21.3];
  const { intervals, advanced } = await run({ action: 'step', steps: '3' });
  assert.equal(advanced, 3);
  assert.deepEqual(intervals.map((i) => i.applied_call.heating), [true, true, false]);
  assert.deepEqual(intervals.map((i) => i.next_call.heating), [true, false, false]);
  assert.deepEqual(intervals.map((i) => i.actual_override_payload.oveTSet_u), [294.15, 294.15, 289.15]);
  assert.deepEqual(intervals.slice(1).map((i) => i.start_time_s), intervals.slice(0, 2).map((i) => i.end_time_s));
});

test('baseline and setback calls are advisory', async () => {
  for (const [mode, payload] of [['baseline', { oveTSet_activate: 0 }], ['setback', { oveTSet_u: 289.15, oveTSet_activate: 1 }]]) {
    const { run } = await started({ mode }, { zoneC: 18 });
    const [i] = (await run({ action: 'step' })).intervals;
    assert.equal(i.applied_call.heating, true);
    assert.equal(i.applied_call.advisory, true);
    assert.equal(i.mode, mode);
    assert.deepEqual(i.actual_override_payload, payload);
  }
});

test('an unknown mode is refused before a test is selected', async () => {
  const plant = new Plant().install();
  await assert.rejects(freshHook()({ args: { action: 'start', boptest_url: 'http://plant', mode: 'turbo' } }), /unknown mode/);
  assert.equal(plant.selects, 0);
});

test('release is applied only by a successful advance that returns activate 0', async () => {
  const { plant, run } = await started({ mode: 'setback' });
  await run({ action: 'step' });
  const asked = await run({ action: 'release' });
  assert.deepEqual([asked.release.requested, asked.release.override_was_active, asked.release.applied], [true, true, false]);
  const { release } = await run({ action: 'step' });
  assert.deepEqual(plant.advances.at(-1), { oveTSet_activate: 0 });
  assert.equal(release.applied, true);
  assert.equal(release.physical_recovery, 'not_assessed');
});

test('release with a missing or stuck activation readback is not applied', async () => {
  for (const [edit, returned] of [[(s) => { delete s.oveTSet_activate; return s; }, null], [(s) => ({ ...s, oveTSet_activate: 1 }), 1]]) {
    const { plant, run } = await started({ mode: 'setback' });
    await run({ action: 'step' });
    await run({ action: 'release' });
    plant.sampleEdit = edit;
    const { release } = await run({ action: 'step' });
    assert.equal(release.applied, false);
    assert.equal(release.returned_activate, returned);
  }
});

test('setpoint fields come from two different BOPTEST signals', async () => {
  const { plant, run } = await started({ mode: 'baseline' });
  plant.sampleEdit = (s) => ({ ...s, oveTSet_u: 289.15 });
  const { points } = await run({ action: 'step' });
  assert.equal(points.bop_setpoint_c, 16);          // stale overwrite stays visible while activation is 0
  assert.equal(points.bop_baseline_setpoint_c, 21);
});

test('point variables without a write method count as unsupported', async () => {
  const { points, run } = await started();
  points.lookup = () => ({});
  await assert.rejects(run({ action: 'step' }), /unsupported/);
  const s = await run({ action: 'status' });
  assert.equal(s.publication.acknowledged.length, 0);
  assert.ok(s.publication.unsupported.length > 5);
  assert.equal(s.publication.sample_id_written, false);
});

test('an empty point set is not a complete publication', async () => {
  const { points, run } = await started();
  points.lookup = () => undefined;
  await assert.rejects(run({ action: 'step' }), /missing/);
  assert.equal((await run({ action: 'status' })).publication.complete, false);
});

test('no point service at all is reported as unconfigured, with zero writes', async () => {
  new Plant().install();
  const hook = freshHook();
  const r = await hook({ args: { action: 'start', boptest_url: 'http://plant' } });
  assert.equal(r.written, 0);
  assert.equal(r.publication.state, 'unconfigured');
  assert.equal(r.publication.complete, false);
});

test('a write failure half way leaves the sample id of the last complete sample', async () => {
  const { points, run } = await started();
  const good = points.values.get('bop_seq').real;
  let n = 0;
  points.before = async () => { if (++n > 5) throw new Error('network'); };
  await assert.rejects(run({ action: 'step' }), /incomplete/);
  assert.equal(points.values.get('bop_seq').real, good);
});

test('unavailable measurements are listed and never written', async () => {
  const { plant, points, run } = await started();
  plant.sampleEdit = (s) => { delete s.reaPHeaPum_y; return s; };
  const n = points.writes.length;
  const r = await run({ action: 'step' });
  assert.deepEqual(r.publication.unavailable, ['bop_hp_power_w']);
  assert.ok(!points.writes.slice(n).some((w) => w.label === 'bop_hp_power_w'));
});

test('testid is kept until stop is confirmed', async () => {
  const { plant, run } = await started();
  plant.on.stop = async () => { throw new Error('timeout'); };
  await assert.rejects(run({ action: 'stop' }), /not confirmed/);
  let s = await run({ action: 'status' });
  assert.deepEqual([s.testid, s.status], ['T1', 'stop_unconfirmed']);
  await assert.rejects(run({ action: 'start', boptest_url: 'http://plant' }), /not confirmed/);
  assert.equal(plant.selects, 1, 'no new test while the old one may still hold the worker');
  delete plant.on.stop;
  assert.equal((await run({ action: 'stop' })).stop, 'stopped');
  s = await run({ action: 'status' });
  assert.equal(s.testid, null);
});

test('a lost stop answer is reconciled when BOPTEST no longer knows the test', async () => {
  const { plant, run } = await started();
  plant.on.stop = async () => { plant.live.clear(); throw new Error('timeout'); };
  assert.equal((await run({ action: 'stop' })).stop, 'reconciled_gone');
});

test('a failed start stops the test it selected and keeps the first error', async () => {
  const plant = new Plant().install();
  plant.on.scenario = async () => ({ code: 500, body: 'scenario broke' });
  await assert.rejects(freshHook()({ args: { action: 'start', boptest_url: 'http://plant' } }), /scenario broke/);
  assert.deepEqual(plant.stops, ['T1']);
  plant.on.stop = async () => { throw new Error('stop timeout'); };
  await assert.rejects(freshHook()({ args: { action: 'start', boptest_url: 'http://plant' } }), /scenario broke.*cleanup.*stop timeout/);
});

test('an advance with an unknown outcome is never repeated', async () => {
  const { plant, run } = await started();
  plant.on.advance = async () => { throw new Error('socket closed'); };
  await assert.rejects(run({ action: 'step' }), /socket closed/);
  delete plant.on.advance;
  const n = plant.advances.length;
  await assert.rejects(run({ action: 'step' }), /advance_unknown/);
  await assert.rejects(run({ action: 'step' }), /advance_unknown/);
  assert.equal(plant.advances.length, n);
  assert.equal((await run({ action: 'stop' })).stop, 'stopped');
});

test('a batch that fails half way keeps the finished intervals', async () => {
  const { plant, points, run } = await started();
  const n = plant.advances.length;
  plant.on.advance = async () => (plant.advances.length >= n + 2 ? { code: 500, body: 'solver' } : null);
  await assert.rejects(run({ action: 'step', steps: 4 }), /solver/);
  const s = await run({ action: 'status' });
  assert.equal(s.last_result.intervals.length, 2);
  assert.equal(points.values.get('bop_seq').real, s.last_result.sample_id);
});

test('stop is scoped to the owner, and works after a worker restart', async () => {
  const { plant, points, run, hook } = await started({ owner: 'a' });
  await assert.rejects(run({ action: 'stop', owner: 'b' }), /another owner/);
  assert.deepEqual(plant.stops, []);
  const again = freshHook();
  assert.notEqual(again.INSTANCE_ID, hook.INSTANCE_ID);
  const lost = await again({ ...points.io, args: { action: 'status' } });
  assert.equal(lost.testid, null);
  await assert.rejects(again({ ...points.io, args: { action: 'step' } }), /no BOPTEST session/);
  const r = await again({ ...points.io, args: { action: 'stop', testid: 'T1', boptest_url: 'http://plant', owner: 'a' } });
  assert.equal(r.stop, 'stopped');
  assert.deepEqual(plant.stops, ['T1']);
});

test('failed runs carry the request id', async () => {
  const { run } = await started();
  await assert.rejects(run({ action: 'dance', request_id: 'abc' }), /unknown action dance.*request_id=abc/);
  assert.equal((await run({ action: 'status', request_id: 'xyz' })).request_id, 'xyz');
});
