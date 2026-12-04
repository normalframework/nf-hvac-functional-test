// Contract tests for the BOPTEST simulation backend: no network (fetch is a double), both model configurations.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { BoptestBackend, validateModel, uuidOf } = require('../sim-device/boptest/boptest_backend.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS = path.join(here, '..', 'sim-device', 'boptest', 'models');
const load = (f) => JSON.parse(fs.readFileSync(path.join(MODELS, f), 'utf8'));
const modelFiles = fs.readdirSync(MODELS).filter((f) => f.endsWith('.json'));

/** Fake BOPTEST that knows every port a model names and steps by `step` seconds. */
function fakeBoptest(model, o = {}) {
  const ports = new Set();
  for (const e of model.equipment) for (const p of Object.values(e.points)) {
    if (p.read) ports.add(p.read);
    if (p.write) { ports.add(p.write); ports.add(`${p.write.slice(0, -2)}_activate`); }
    if (p.derive) ports.add(p.derive.from);
  }
  const inputs = Object.fromEntries([...ports].filter((n) => n.endsWith('_u') || n.endsWith('_activate')).map((n) => [n, { Unit: null }]));
  const meas = Object.fromEntries([...ports].filter((n) => n.endsWith('_y')).map((n) => [n, { Unit: null }]));
  for (const e of model.equipment) for (const p of Object.values(e.points)) {
    for (const n of [p.read, p.write, p.derive && p.derive.from].filter(Boolean)) {
      const meta = inputs[n] || meas[n];
      if (meta) meta.Unit = o.badUnits ? 'wrong' : p.model_unit;
    }
    if (p.write && p.range) {
      const convert = p.convert === 'K>degC' ? (v) => v + 273.15
        : p.convert === '1>%' ? (v) => v / 100
          : p.convert === 'm3/s>L/s' ? (v) => v / 1000
            : p.convert === 'W>kW' ? (v) => v * 1000 : (v) => v;
      inputs[p.write].Minimum = convert(p.range[0]);
      inputs[p.write].Maximum = convert(p.range[1]);
    }
  }
  for (const [port, range] of Object.entries(o.runtimeRanges || {})) Object.assign(inputs[port], range);
  let t = model.start_time_s;
  let step = 0;
  const calls = [];
  const ok = (payload) => ({ status: 200, text: async () => JSON.stringify({ status: 200, message: '', payload }) });
  async function fetchImpl(url, init) {
    const u = String(url).replace(/^https?:\/\/[^/]+\//, '');
    const body = init && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, u, body, hasSignal: Boolean(init.signal) });
    if (u === 'version') return ok({ version: o.version || '0.9.0' });
    if (u.startsWith('testcases/')) {
      if (o.failSelect) throw new Error('The operation was aborted due to timeout');
      return { status: 200, text: async () => JSON.stringify({ testid: o.missingTestId ? undefined : 'x1' }) };
    }
    if (u.startsWith('status/')) {
      if (o.failStatus) throw new Error('status request failed');
      const status = o.statuses && o.statuses.length ? o.statuses.shift() : (o.status || 'Running');
      return { status: 200, text: async () => JSON.stringify(status) };
    }
    if (u.startsWith('initialize/')) return ok({ time: t });
    if (u.startsWith('step/') && init.method === 'PUT') { step = body.step; return ok(null); }
    if (u.startsWith('step/')) return ok(o.reportStep ?? step);
    if (u.startsWith('inputs/')) return ok(inputs);
    if (u.startsWith('measurements/')) return ok(meas);
    if (u.startsWith('stop/')) return { status: 200, text: async () => 'OK' };
    if (u.startsWith('advance/')) {
      if (o.failAdvance) throw new Error('The operation was aborted due to timeout');
      t += o.advanceBy ?? step;
      const payload = { time: t };
      for (const n of Object.keys(meas)) payload[n] = n.includes('_T') ? 295.15 : 0.5;
      for (const n of Object.keys(inputs)) payload[n] = body[n] ?? 0;
      if (o.echoMismatchPort) payload[o.echoMismatchPort] = (payload[o.echoMismatchPort] ?? 0) + 1;
      return ok(payload);
    }
    throw new Error(`unexpected ${u}`);
  }
  return { fetchImpl, calls };
}

for (const f of modelFiles) {
  test(`${f}: validates and declares only BOPTEST inputs as writes`, () => {
    const v = validateModel(load(f));
    assert.equal(v.ok, true, v.ok ? '' : v.errors.join('; '));
  });

  test(`${f}: start verifies the step, advance publishes the fresh payload, holds and releases`, async () => {
    const model = load(f);
    model.equipment.find((e) => e.type === 'ahu').points.discharge_air_static_pressure_setpoint.range = [0, 400];
    const fb = fakeBoptest(model);
    const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
    const s = await b.start();
    assert.equal(s.step_s, 60);
    assert.ok(fb.calls.every((c) => c.hasSignal), 'every request carries a timeout');
    const ahu = model.equipment.find((e) => e.type === 'ahu');
    const dsp = uuidOf(ahu.id, 'discharge_air_static_pressure_setpoint');
    b.hold(dsp, 0); // a zero override is still an override
    const r1 = await b.advance();
    assert.equal(r1.sim_time, model.start_time_s + 60);
    assert.equal(b.last.sim_time, r1.sim_time, 'published observation is the one just returned');
    const w = ahu.points.discharge_air_static_pressure_setpoint.write;
    assert.equal(r1.sent[w], 0);
    assert.equal(r1.sent[`${w.slice(0, -2)}_activate`], 1);
    b.releaseAll();
    const r2 = await b.advance();
    assert.equal(r2.sent[`${w.slice(0, -2)}_activate`], 0);
    assert.equal(w in r2.sent, false);
    await b.stop();
    assert.equal(b.state, 'stopped');
  });
}

test('derived fan status and unit conversions are labelled by source', async () => {
  const model = load('boptest_multizone_office_complex_air.json');
  const fb = fakeBoptest(model);
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  await b.advance();
  const fan = b.last.values.get(uuidOf('ahu_1', 'supply_fan_operating_status'));
  assert.equal(fan.source, 'derived');
  const zat = b.last.values.get(uuidOf('vav_1_cor', 'zone_air_temperature'));
  assert.equal(zat.source, 'model_state');
  assert.ok(Math.abs(zat.value - 22) < 1e-9);
  const dmp = b.last.values.get(uuidOf('vav_1_cor', 'damper_position'));
  assert.equal(dmp.value, 50);
});

test('complex wrapped.mo command ports convert NF percent to native 0..1 and expose real mapped temperatures', async () => {
  const model = load('boptest_multizone_office_complex_air.json');
  const fb = fakeBoptest(model);
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  b.hold(uuidOf('ahu_1', 'supply_fan_speed_command'), 45);
  b.hold(uuidOf('ahu_1', 'cooling_valve_position_command'), 35);
  b.hold(uuidOf('vav_1_cor', 'damper_position_command'), 60);
  b.hold(uuidOf('vav_1_cor', 'terminal_unit_heating_valve_position_command'), 25);
  const result = await b.advance();
  assert.equal(result.sent.floor1_duaFanAirHanUni_supFan_oveSpeSupFan_u, 0.45);
  assert.equal(result.sent.floor1_duaFanAirHanUni_cooCoi_yCoo_u, 0.35);
  assert.equal(result.sent.floor1_fivZonVAV_vAV1_oveZonLoc_yDam_u, 0.6);
  assert.equal(result.sent.floor1_fivZonVAV_vAV1_oveZonLoc_yReaHea_u, 0.25);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'supply_fan_speed_command')).value, 45);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'return_air_temperature')).value, 22);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'mixed_air_temperature')).value, 22);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'supply_fan_electric_power')).value, 0.0005);
});

test('simple wrapped.mo exposes recirculation valve/damper commands with percent-to-fraction conversion', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model);
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  b.hold(uuidOf('ahu_1', 'outdoor_air_intake_damper_position_command'), 0);
  b.hold(uuidOf('ahu_1', 'return_damper_position_command'), 100);
  b.hold(uuidOf('ahu_1', 'cooling_valve_position_command'), 0);
  b.hold(uuidOf('ahu_1', 'heating_valve_position_command'), 0);
  const result = await b.advance();
  assert.equal(result.sent.hvac_oveAhu_yOA_u, 0);
  assert.equal(result.sent.hvac_oveAhu_yRet_u, 1);
  assert.equal(result.sent.hvac_oveAhu_yCoo_u, 0);
  assert.equal(result.sent.hvac_oveAhu_yHea_u, 0);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'return_air_temperature')).value, 22);
  assert.equal(b.last.values.get(uuidOf('ahu_1', 'mixed_air_temperature')).value, 22);
});

test('a timed-out advance faults the session and is not retried', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { failAdvance: true });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  await assert.rejects(b.advance(), /boptest http/);
  assert.equal(b.state, 'fault');
  await assert.rejects(b.advance(), /session is fault/);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('advance/')).length, 1);
});

test('a wrong simulation-time delta faults instead of relabelling the packet', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { advanceBy: 30 });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  await assert.rejects(b.advance(), /boptest time/);
  assert.equal(b.state, 'fault');
  assert.equal(b.simTime, model.start_time_s);
});

test('a step the server does not honour fails start', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { reportStep: 30 });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(b.start(), /boptest step/);
});

test('GET version must match the model backend pin before selecting a testcase', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { version: '0.8.0' });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(b.start(), /boptest version.*requires 0.9.0/);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('testcases/')).length, 0);
});

test('select-async owns the returned test ID and waits for upstream Running status', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { statuses: ['Queued', 'Running'] });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl, queuePollMs: 1 });
  await b.start();
  assert.equal(b.testid, 'x1');
  assert.equal(b.state, 'running');
  assert.equal(fb.calls.filter((c) => c.u.endsWith('/select-async')).length, 1);
  assert.equal(fb.calls.filter((c) => c.u.endsWith('/select')).length, 0);
  assert.equal(fb.calls.filter((c) => c.u === 'status/x1').length, 2);
});

test('ambiguous select failure is not retried and does not invent an ID for cleanup', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { failSelect: true });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(b.start(), /select_unknown.*outcome is unknown.*must not be retried automatically/);
  assert.equal(b.state, 'fault');
  await assert.rejects(b.start(), /cannot start session in fault/);
  assert.equal(fb.calls.filter((c) => c.u.endsWith('/select-async')).length, 1);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('stop/')).length, 0);
});

test('queued allocation timeout stops its known test ID once and never initializes it', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { status: 'Queued' });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl, queueTimeoutMs: 15, queuePollMs: 2 });
  await assert.rejects(b.start(), /boptest queue_timeout/);
  assert.equal(fb.calls.filter((c) => c.u.endsWith('/select-async')).length, 1);
  assert.equal(fb.calls.filter((c) => c.u === 'status/x1').length >= 1, true);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('stop/')).length, 1);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('initialize/')).length, 0);
});

test('status failure cleans up the known asynchronous allocation once', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { failStatus: true });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(b.start(), /boptest http.*status\/x1/);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('stop/')).length, 1);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('initialize/')).length, 0);
});

test('runtime input bounds fail closed by default and intersect only under explicit policy', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const port = 'hvac_oveAhu_dpSet_u';
  const fb = fakeBoptest(model, { runtimeRanges: { [port]: { Minimum: 50, Maximum: 410 } } });
  const strict = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(strict.start(), /exceed runtime bounds.*select intersect_declared_limits explicitly/);

  const intersecting = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl, rangePolicy: 'intersect_declared_limits' });
  const start = await intersecting.start();
  assert.equal(start.range_policy, 'intersect_declared_limits');
  assert.deepEqual(intersecting.effectiveInputRanges.get(port).effective, { min: 50, max: 400 });
  assert.throws(() => intersecting.hold(uuidOf('ahu_1', 'discharge_air_static_pressure_setpoint'), 49), /outside effective/);
  intersecting.hold(uuidOf('ahu_1', 'discharge_air_static_pressure_setpoint'), 50);
});

test('writing a point the model cannot serve is unsupported, not sent', () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: async () => { throw new Error('no'); } });
  assert.throws(() => b.hold(uuidOf('vav_cor', 'zone_air_temperature'), 1), /unsupported/);
});

test('boolean and non-finite actuator commands are rejected before advance', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model);
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  const dsp = uuidOf('ahu_1', 'discharge_air_static_pressure_setpoint');
  assert.throws(() => b.hold(dsp, true), /requires a finite number/);
  assert.throws(() => b.hold(dsp, NaN), /requires a finite number/);
  assert.equal(fb.calls.filter((c) => c.u.startsWith('advance/')).length, 0);
});

test('a missing or mismatched returned input echo cannot be reported as applied', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const port = 'hvac_oveAhu_dpSet_u';
  const fb = fakeBoptest(model, { echoMismatchPort: port });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await b.start();
  const dsp = uuidOf('ahu_1', 'discharge_air_static_pressure_setpoint');
  b.hold(dsp, 120);
  await assert.rejects(b.advance(), /boptest echo/);
  assert.equal(b.lastCommandReceipt.applied, false);
  assert.equal(b.lastCommandReceipt.status, 'input_echo_mismatch');
  assert.equal(b.state, 'fault');
});

test('null, empty and non-finite outputs remain missing before unit conversion or derivation', () => {
  const model = load('boptest_multizone_office_complex_air.json');
  const b = new BoptestBackend({ baseUrl: 'http://bench', model });
  const ahu = model.equipment[0];
  for (const invalid of [null, undefined, '', NaN, Infinity]) {
    const observation = b.observe({ time: 60, [ahu.points.discharge_air_temperature.read]: invalid,
      [ahu.points.supply_fan_operating_status.derive.from]: invalid }, 1);
    for (const role of ['discharge_air_temperature', 'supply_fan_operating_status']) {
      assert.equal(observation.values.get(uuidOf(ahu.id, role)).value, null);
      assert.equal(observation.values.get(uuidOf(ahu.id, role)).quality, 'missing');
    }
  }
});

test('wrong runtime units fail startup and stop the already allocated session', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model, { badUnits: true });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: fb.fetchImpl });
  await assert.rejects(b.start(), /boptest unit/);
  assert.equal(b.state, 'fault');
  assert.equal(fb.calls.filter((c) => c.u.startsWith('stop/')).length, 1);
});

test('ambiguous equipment identities and actuator mappings are rejected', () => {
  const model = load('boptest_multizone_office_simple_air.json');
  model.equipment.push(structuredClone(model.equipment[0]));
  const result = validateModel(model);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('ids must be unique')));
  assert.ok(result.errors.some((e) => e.includes('duplicate write port')));
});

test('an overlapping advance is refused before sending a second state-changing request', async () => {
  const model = load('boptest_multizone_office_simple_air.json');
  const fb = fakeBoptest(model);
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const b = new BoptestBackend({ baseUrl: 'http://bench', model, fetchImpl: async (url, init) => {
    if (String(url).includes('/advance/')) await gate;
    return fb.fetchImpl(url, init);
  } });
  await b.start();
  const first = b.advance();
  await assert.rejects(b.advance(), /already in flight/);
  finish();
  await first;
  assert.equal(fb.calls.filter((c) => c.u.startsWith('advance/')).length, 1);
  assert.equal(b.inFlight, false);
});
