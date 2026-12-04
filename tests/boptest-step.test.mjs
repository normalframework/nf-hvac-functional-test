import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { loadMap, loadModel, stepBoptest, readState, acquireStateLock, releaseStateLock } = require('../sim-device/boptest/step_boptest.js');

test('office map simple_air loads and names rtu-1', () => {
  const { map } = loadMap();
  assert.equal(map.equipment.ahu_1, 'rtu-1');
  assert.equal(map.role_suffix.discharge_air_static_pressure_setpoint, 'dsp-sp');
  const { model } = loadModel(map);
  assert.equal(model.testcase, 'multizone_office_simple_air');
  assert.ok(model.equipment.some((e) => e.id === 'ahu_1'));
});

test('state lock prevents concurrent session owners', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-lock-'));
  const stateFile = path.join(dir, 'session.json');
  const lock = acquireStateLock(stateFile);
  try {
    assert.throws(() => acquireStateLock(stateFile), /existing lock.*reconcile and remove.*explicitly/);
  } finally {
    releaseStateLock(lock);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stale or unreadable state locks are retained for explicit reconciliation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-stale-lock-'));
  const stateFile = path.join(dir, 'session.json');
  const lockFile = `${stateFile}.lock`;
  try {
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483647, acquired_ms: 1 }));
    assert.throws(() => acquireStateLock(stateFile), /verify any in-flight advance/);
    assert.equal(fs.existsSync(lockFile), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('existing JSON null or false state fails closed instead of allowing a new selection', async () => {
  const { model } = loadModel(loadMap().map);
  for (const serialized of ['null', 'false']) {
    const fake = makeFetch(model);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-invalid-state-'));
    const stateFile = path.join(dir, 'session.json');
    try {
      fs.writeFileSync(stateFile, serialized);
      assert.throws(() => readState(stateFile), /not a session object/);
      await assert.rejects(stepBoptest({ cat: {}, values: {}, commanded: [], stateFile, baseUrl: 'http://boptest.test', fetchImpl: fake.fetchImpl }), /not a session object/);
      assert.equal(fake.selects, 0, `${serialized} must not be treated as a missing state file`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeFetch(model, scenario = {}) {
  const allPoints = model.equipment.flatMap((e) => Object.values(e.points));
  const inputs = {};
  const measurements = {};
  for (const p of allPoints) {
    if (p.write) {
      const convert = p.convert === 'K>degC' ? (v) => v + 273.15
        : p.convert === '1>%' ? (v) => v / 100
          : p.convert === 'm3/s>L/s' ? (v) => v * 1000 : (v) => v;
      inputs[p.write] = { Unit: p.model_unit, Minimum: p.range && convert(p.range[0]), Maximum: p.range && convert(p.range[1]) };
    }
    if (p.write) inputs[`${p.write.slice(0, -2)}_activate`] = { Unit: '1' };
    if (p.read && !p.write) measurements[p.read] = { Unit: p.model_unit };
    if (p.derive) measurements[p.derive.from] = { Unit: p.model_unit };
  }
  let simTime = model.start_time_s;
  let advances = 0;
  let selects = 0;
  let stops = 0;
  const bodies = [];
  const fetchImpl = async (url, requestOptions = {}) => {
    const [pathname] = new URL(url).pathname.split('?');
    const method = requestOptions.method || 'GET';
    const json = requestOptions.body ? JSON.parse(requestOptions.body) : null;
    let payload;
    if (pathname.endsWith('/version')) return response({ payload: { version: model.backend_version } });
    if (pathname.endsWith('/select-async')) {
      selects += 1;
      if (scenario.onSelect) scenario.onSelect();
      if (scenario.failSelect) throw new Error('selection request timed out');
      return response(scenario.missingTestId ? {} : { testid: 'test-1' });
    }
    if (pathname.endsWith('/status/test-1')) {
      if (scenario.statusFailures > 0) { scenario.statusFailures -= 1; throw new Error('status request failed'); }
      const status = scenario.statuses && scenario.statuses.length ? scenario.statuses.shift() : 'Running';
      return response(status);
    }
    if (pathname.endsWith('/initialize/test-1')) payload = { time: simTime };
    else if (pathname.endsWith('/step/test-1') && method === 'GET') payload = 60;
    else if (pathname.endsWith('/step/test-1')) payload = 60;
    else if (pathname.endsWith('/inputs/test-1')) payload = inputs;
    else if (pathname.endsWith('/measurements/test-1')) payload = measurements;
    else if (pathname.endsWith('/advance/test-1')) {
      bodies.push(json);
      advances += 1;
      simTime += 60;
      payload = { time: simTime };
      for (const e of model.equipment) for (const p of Object.values(e.points)) {
        if (p.read && !p.write) payload[p.read] = p.convert === 'K>degC' ? 291.15 : p.convert === '1>%' ? 0.5 : p.convert === 'm3/s>L/s' ? 0.1 : 100;
        if (p.derive) payload[p.derive.from] = 20;
        if (p.write && p.read) {
          const sent = json[p.write];
          payload[p.read] = sent === undefined ? (p.convert === 'K>degC' ? 289.15 : 120) : sent;
        }
      }
      // The fake backend can omit a new sensor observation; this must not retain the caller's old value.
      delete payload['hvac_reaZonCor_TZon_y'];
    } else if (pathname.endsWith('/stop/test-1')) {
      stops += 1;
      if (scenario.stopFailures > 0) { scenario.stopFailures -= 1; throw new Error('stop request failed'); }
      return { status: 200, text: async () => 'OK' };
    }
    else throw new Error(`unexpected fake BOPTEST route: ${method} ${pathname}`);
    return response({ payload });
  };
  return { fetchImpl, bodies, get advances() { return advances; }, get selects() { return selects; }, get stops() { return stops; } };
}

function response(body, status = 200) {
  return { status, text: async () => JSON.stringify(body) };
}

test('ambiguous advance is checkpointed and cannot be silently retried by another step process', async () => {
  const { model } = loadModel(loadMap().map);
  const fake = makeFetch(model);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-ambiguous-'));
  const stateFile = path.join(dir, 'session.json');
  let attempted = 0;
  const fetchImpl = async (url, options) => {
    if (String(url).includes('/advance/')) {
      attempted += 1;
      throw new Error('connection lost after request sent');
    }
    return fake.fetchImpl(url, options);
  };
  const config = { cat: {}, values: {}, commanded: [], stateFile, baseUrl: 'http://boptest.test', fetchImpl };
  try {
    await assert.rejects(stepBoptest(config), /connection lost/);
    assert.equal(readState(stateFile).phase, 'advance_unknown');
    await assert.rejects(stepBoptest(config), /outcome is unknown/);
    assert.equal(attempted, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ambiguous select intent is durable and blocks a later per-tick select', async () => {
  const { model } = loadModel(loadMap().map);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-select-unknown-'));
  const stateFile = path.join(dir, 'session.json');
  let intentAtDispatch = null;
  const fake = makeFetch(model, { failSelect: true, onSelect: () => { intentAtDispatch = readState(stateFile); } });
  const config = { cat: {}, values: {}, commanded: [], stateFile, baseUrl: 'http://boptest.test', fetchImpl: fake.fetchImpl };
  try {
    await assert.rejects(stepBoptest(config), /select_unknown.*outcome is unknown/);
    assert.equal(intentAtDispatch.phase, 'select_in_flight', 'the durable intent must exist before POST is dispatched');
    assert.equal(intentAtDispatch.testid, undefined);
    assert.equal(readState(stateFile).phase, 'selection_unknown');
    await assert.rejects(stepBoptest(config), /selection outcome is unknown.*refusing another select/);
    assert.equal(fake.selects, 1, 'fresh per-tick backend must not retry an ambiguous selection');
    assert.equal(fake.stops, 0, 'there is no known ID to stop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('known async allocation with failed stop is recovered before another select', async () => {
  const { model } = loadModel(loadMap().map);
  const fake = makeFetch(model, { statusFailures: 1, stopFailures: 1 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-select-cleanup-'));
  const stateFile = path.join(dir, 'session.json');
  const config = { cat: {}, values: {}, commanded: [], stateFile, baseUrl: 'http://boptest.test', fetchImpl: fake.fetchImpl };
  try {
    await assert.rejects(stepBoptest(config), /status request failed/);
    const required = readState(stateFile);
    assert.equal(required.phase, 'cleanup_required');
    assert.equal(required.testid, 'test-1');
    assert.equal(fake.selects, 1);
    assert.equal(fake.stops, 1);

    await assert.rejects(stepBoptest(config), /Stopped the previously allocated.*no new selection/);
    assert.equal(readState(stateFile).phase, 'allocation_cleaned');
    assert.equal(fake.selects, 1, 'cleanup recovery must not select on the same tick');
    assert.equal(fake.stops, 2);

    await stepBoptest(config);
    assert.equal(fake.selects, 2, 'a new explicit tick may select after known-ID cleanup succeeded');
    assert.equal(fake.advances, 1);
    assert.equal(readState(stateFile).phase, 'ready');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('adapter clears stale and unsupported values and releases a prior hold on range rejection', async () => {
  const { model } = loadModel(loadMap().map);
  const fake = makeFetch(model);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-step-'));
  const stateFile = path.join(dir, 'session.json');
  const values = {
    'rtu-1.dsp-sp': 120,
    'rtu-1.dat-sp': 14,
    'vav-1-01.zat': 99,
    'vav-1-06.zat': 88,
    'rtu-1.sim-clock': 1,
  };
  try {
    const first = await stepBoptest({ cat: {}, values, commanded: ['rtu-1.dsp-sp'], stateFile, baseUrl: 'http://boptest.test', fetchImpl: fake.fetchImpl });
    assert.equal(first['vav-1-01.zat'], null);
    assert.equal(first['vav-1-06.zat'], null);
    assert.equal(first['rtu-1.dsp-sp'], 120);
    assert.ok(first['rtu-1.sim-clock'] > 1);
    const saved = readState(stateFile);
    assert.equal(saved.last_observation.sim_time, saved.sim_time);
    assert.ok(saved.last_observation.acquired_ms > 0);
    assert.equal(saved.held['bop:ahu_1.discharge_air_static_pressure_setpoint'], 120);
    assert.ok(!('last_payload' in saved));

    await assert.rejects(stepBoptest({
      cat: {}, values: { ...values, 'rtu-1.dsp-sp': 9999 }, commanded: ['rtu-1.dsp-sp'],
      stateFile, baseUrl: 'http://boptest.test', fetchImpl: fake.fetchImpl,
    }), /command rejected.*all holds released/i);
    assert.equal(fake.advances, 2);
    assert.equal(fake.bodies[1]['hvac_oveAhu_dpSet_activate'], 0);
    assert.deepEqual(readState(stateFile).held, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
