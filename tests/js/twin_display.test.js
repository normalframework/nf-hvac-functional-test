// Lesson 10 display: missing or old telemetry is never shown as a plausible number.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const SW = path.resolve(__dirname, '../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/unity_bridge.js');

const T0 = Date.parse('2026-12-22T20:00:00.000Z');
const SAMPLE = { bop_zone_temp_c: 20.5, bop_outdoor_temp_c: 1.6, bop_supply_water_c: 30, bop_hp_power_w: 2000, bop_floor_heat_w: 6000,
  bop_setpoint_c: 21, bop_override_active: 1, bop_baseline_setpoint_c: 21, bop_cdl_heating: 1, bop_cdl_cooling: 0, bop_next_heating: 1,
  bop_next_cooling: 0, bop_sim_time_h: 385, bop_step_s: 900, bop_running: 1, bop_mode: 1, bop_heat_setpoint_c: 21 };

const TP = require(path.resolve(path.dirname(SW), 'twin_points.js'));

function source() {
  delete require.cache[require.resolve(SW)];
  const sw = require(SW);
  const points = new Map();
  const src = {
    sw, points, down: false,
    write(values, at, seq) {
      const ts = new Date(at).toISOString();
      for (const [name, real] of Object.entries({ ...values, ...(seq ? { bop_seq: seq } : {}) })) {
        if (real !== null) points.set(name, { uuid: 'u-' + name, name, latestValue: { real, ts } });
      }
    },
    poll: (now) => sw.livePoll(async () => { if (src.down) throw new Error('NF points HTTP 502'); return { points: [...points.values()] }; }, now),
  };
  return src;
}

test('a complete sample reaches the viewer with its own step length', async () => {
  const s = source();
  s.write({ ...SAMPLE, bop_step_s: 600 }, T0, 1);
  const r = await s.poll(T0 + 1000);
  assert.deepEqual([r.status, r.seq, r.msg.temps, r.msg.outdoor, r.msg.heatW, r.msg.stepsPerHour], ['running', 1, [20.5], 1.6, [6000], 6]);
  assert.equal(r.telemetry.signals.bop_zone_temp_c.status, 'simulated');
  assert.deepEqual([r.msg.month, r.msg.day, r.msg.hour], [1, 17, 1]);
});

test('nothing in Normal Framework means no message at all', async () => {
  const r = await source().poll(T0);
  assert.deepEqual([r.status, r.msg, r.seq, r.telemetry.last_good_age_s], ['unavailable', null, 0, null]);
});

test('missing zone or outdoor temperature gives no message instead of 20 or 0 C', async () => {
  for (const missing of ['bop_zone_temp_c', 'bop_outdoor_temp_c', 'bop_sim_time_h']) {
    const s = source();
    s.write({ ...SAMPLE, [missing]: null }, T0, 1);
    const r = await s.poll(T0 + 1000);
    assert.equal(r.msg, null, missing);
    assert.deepEqual([r.telemetry.signals[missing].value, r.telemetry.signals[missing].status], [null, 'unavailable']);
  }
});

test('missing heat is unknown, negative heat keeps its sign, zero stays zero', async () => {
  for (const [heat, names, shown, status] of [[null, [], [], 'unavailable'], [-350, ['ZONE ONE'], [-350], 'simulated'], [0, ['ZONE ONE'], [0], 'simulated']]) {
    const s = source();
    s.write({ ...SAMPLE, bop_floor_heat_w: heat }, T0, 1);
    const r = await s.poll(T0 + 1000);
    assert.deepEqual([r.msg.hvacNames, r.msg.heatW], [names, shown]);
    assert.deepEqual([r.telemetry.signals.bop_floor_heat_w.value, r.telemetry.signals.bop_floor_heat_w.status], [heat, status]);
  }
});

test('cooling is unsupported, not a measured zero', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  const { cooling } = (await s.poll(T0)).telemetry;
  assert.deepEqual([cooling.value, cooling.status], [null, 'unsupported']);
});

test('losing the source mid-run keeps the last good values, marked stale with their age', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  const good = await s.poll(T0 + 1000);
  s.down = true;
  const lost = await s.poll(T0 + 61000);
  assert.deepEqual([lost.status, lost.msg, lost.seq], ['failed', null, good.seq]);
  assert.equal(lost.telemetry.status, 'stale');
  assert.equal(lost.telemetry.last_good_age_s, 61);
  assert.deepEqual([lost.telemetry.signals.bop_zone_temp_c.value, lost.telemetry.signals.bop_zone_temp_c.status], [20.5, 'stale']);
  s.down = false;
  s.write({ ...SAMPLE, bop_zone_temp_c: 20.7 }, T0 + 62000, 2);
  const back = await s.poll(T0 + 63000);
  assert.deepEqual([back.status, back.seq, back.msg.temps], ['running', good.seq + 1, [20.7]]);
});

test('a value left over from an earlier sample is stale and is not drawn', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  s.write({ ...SAMPLE, bop_zone_temp_c: null }, T0 + 5000, 2);
  const r = await s.poll(T0 + 6000);
  assert.equal(r.msg, null);
  assert.deepEqual([r.telemetry.signals.bop_zone_temp_c.status, r.telemetry.signals.bop_zone_temp_c.age_s], ['stale', 6]);
});

test('a half-written sample is not shown', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  const before = await s.poll(T0 + 1000);
  s.write({ bop_zone_temp_c: 25, bop_outdoor_temp_c: 9 }, T0 + 5000); // sample id not written yet
  const during = await s.poll(T0 + 5100);
  assert.deepEqual([during.seq, during.msg.temps, during.msg.outdoor], [before.seq, [20.5], 1.6]);
});

test('an old sample is stale while a step is outstanding and paused when nobody asked for one', async (t) => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  const paused = await s.poll(T0 + 300000);
  assert.deepEqual([paused.status, paused.telemetry.status, paused.msg.temps, paused.telemetry.last_good_age_s], ['running', 'paused', [20.5], 300]);
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  TP.stepRequested();
  assert.equal((await s.poll(T0 + 300000)).telemetry.status, 'paused', 'the step has just been asked for');
  t.mock.timers.tick(121000);
  const r = await s.poll(T0 + 421000);
  TP.stepDone();
  assert.deepEqual([r.status, r.msg, r.telemetry.last_good_age_s], ['stale', null, 421]);
});

test('after Stop the last sample is shown as stopped with its age and Unity gets no message', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  await s.poll(T0 + 1000);
  s.write({ bop_running: 0 }, T0 + 5000);
  const r = await s.poll(T0 + 97000);
  assert.deepEqual([r.status, r.msg, r.telemetry.status, r.telemetry.last_good_age_s], ['idle', null, 'stopped', 97]);
  assert.deepEqual([r.telemetry.signals.bop_zone_temp_c.value, r.telemetry.signals.bop_zone_temp_c.status], [20.5, 'stopped']);
  s.write({ ...SAMPLE, bop_running: 1 }, T0 + 100000, 2); // the next session
  assert.deepEqual((await s.poll(T0 + 101000)).telemetry.status, 'simulated');
});

test('ages use the clock of the Normal Framework host, not the browser clock', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const answer = (date) => ({ headers: new Headers(date ? { Date: new Date(date).toUTCString() } : {}) });
  for (const skewS of [121, -600]) { // the browser is ahead of, or behind, the host
    t.mock.timers.setTime(T0 + skewS * 1000);
    TP.noteDate(answer(T0 + 10000));
    assert.equal(TP.now(), T0 + 10000);
    TP.noteDate(answer(null)); // an answer without the header changes nothing
    const s = source();
    s.write(SAMPLE, T0, 1);
    assert.equal((await s.poll()).telemetry.last_good_age_s, 10);
  }
  TP.noteDate(answer(Date.now()));
});

test('values without a timestamp or with a duplicate name are unavailable', async () => {
  const s = source();
  s.write(SAMPLE, T0, 1);
  delete s.points.get('bop_zone_temp_c').latestValue.ts;
  s.points.set('copy', { uuid: 'x', name: 'bop_outdoor_temp_c', latestValue: { real: 35, ts: new Date(T0).toISOString() } });
  const { signals } = (await s.poll(T0)).telemetry;
  assert.deepEqual([signals.bop_zone_temp_c.status, signals.bop_outdoor_temp_c.status], ['unavailable', 'unavailable']);
  s.sw.bridge.binding = { points: Object.fromEntries(Object.keys({ ...SAMPLE, bop_seq: 1 }).map((k) => [k, 'u-' + k])) };
  assert.equal((await s.poll(T0)).telemetry.signals.bop_outdoor_temp_c.value, 1.6);
});
