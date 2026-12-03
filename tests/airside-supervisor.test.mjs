import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Engines = require('../hooks/lib/apps/airside-g36/engines.js');
const { runAirside, priorityGate, policyOf, functionalTestActive, STATE_FILE, MAX_REPLAY_SAMPLES } = require('../hooks/lib/apps/airside-g36/supervisor.js');
const Scope = require('../hooks/lib/core/scope.js');
const { writeState } = require('../hooks/lib/core/persist.js');

const L = 'hpl:bacnet:1';
const P = (uuid) => ({ uuid, layer: L });
const T0 = Date.parse('2026-07-01T12:00:00Z');

function siteConfig(extra = {}) {
  return {
    version: 1,
    dry_run: false,
    write: { backend: 'nf_command', bacnet_priority: 8 },
    optimization: {
      airside: {
        outputs: [
          { equipment: 'ahu-1', role: 'discharge_air_static_pressure_setpoint', min: 25, max: 300 },
          { equipment: 'ahu-1', role: 'discharge_air_temperature_setpoint', min: 12, max: 18 },
        ],
        priority: 13,
        dry_run: false,
      },
    },
    equipment: [
      {
        id: 'ahu-1', type: 'ahu', serves: ['vav-1', 'vav-2'],
        points: {
          supply_fan_operating_status: P('fan'), outdoor_air_intake_temperature: P('oat'),
          discharge_air_static_pressure_setpoint: P('dsp-sp'), discharge_air_temperature_setpoint: P('dat-sp'),
        },
      },
      { id: 'vav-1', type: 'vav', points: { damper_position: P('d1'), discharge_air_volume_flow_rate: P('f1'), discharge_air_volume_flow_rate_setpoint: P('s1') } },
      { id: 'vav-2', type: 'vav', points: { damper_position: P('d2'), discharge_air_volume_flow_rate: P('f2'), discharge_air_volume_flow_rate_setpoint: P('s2') } },
    ],
    ...extra,
  };
}

function scopeOn(config, ids = ['ahu-1', 'vav-1', 'vav-2']) {
  return Scope.setFlags(Scope.emptyScope(), ids.map((id) => ({ id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date(T0).toISOString());
}

/** NF stand-in: present values, commands and the writes they carry. */
function fakeNf(values) {
  const nf = { values: { ...values }, ts: {}, commands: [], nextId: 1, writes: [], cancelled: [], extended: [], reads: 0, now: T0 };
  nf.client = {
    async readPoints(refs) {
      nf.reads += 1;
      // nf.realShape: the rows NF's POST /api/v2/command/read returns (live read, no ts; captured on a local NF).
      if (nf.realShape) return { results: refs.map((r) => (nf.failed && nf.failed.has(r.uuid) ? { point: r, error: 'timeout' } : { point: r, value: {}, scalar: nf.values[r.uuid] === undefined ? '' : String(nf.values[r.uuid]), hplValue: {} })) };
      return { results: refs.map((r) => ({ point: r, scalar: nf.values[r.uuid] === undefined ? '' : String(nf.values[r.uuid]), ts: new Date(nf.ts[r.uuid] ?? nf.now).toISOString() })) };
    },
    async listCommands() { return { commands: nf.commands.map((c) => ({ id: String(c.id), name: c.name, activeWrites: [...(c.active || [])].map((uuid) => ({ point: { uuid } })) })) }; },
    async startCommand({ name }) { const c = { id: nf.nextId++, name }; nf.commands.push(c); return { id: String(c.id) }; },
    async extendCommand(id, exp) { nf.extended.push({ id, exp }); return {}; },
    async cancelCommand(id) { nf.cancelled.push(String(id)); nf.commands = nf.commands.filter((c) => String(c.id) !== String(id)); return {}; },
    async writeInCommand(spec) {
      // Like NF: a cancel_on_conflict write to a point this command already holds is an exclusivity violation.
      const c = nf.commands.find((x) => String(x.id) === String(spec.command_id));
      c.active = c.active || new Set();
      const errors = [];
      for (const w of spec.writes) {
        if (spec.cancel_on_conflict && c.active.has(w.point.uuid)) errors.push({ point: w.point, error: { message: 'Exclusivity violation' } });
        else c.active.add(w.point.uuid);
      }
      nf.writes.push(spec);
      return { errors };
    },
  };
  return nf;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'airside-'));
const busy = { fan: 1, oat: 24, d1: 100, f1: 100, s1: 300, d2: 100, f2: 120, s2: 300 };

test('airside engines: js and cdl both start at the initial set point, respond to requests and trim without them', () => {
  for (const engine of Engines.ENGINES) {
    const quiet = [];
    const busyH = [];
    for (let t = 0; t <= 3600; t += 60) {
      quiet.push({ t, fan: true, oat: 18, reqP: 0, reqC: 0 });
      busyH.push({ t, fan: true, oat: 18, reqP: 6, reqC: 6 });
    }
    const first = Engines.replay(engine, quiet.slice(0, 1));
    assert.equal(Math.round(first.dspSp), 120, `${engine} initial static`);
    const q = Engines.replay(engine, quiet);
    const b = Engines.replay(engine, busyH);
    assert.ok(q.dspSp < 120 && q.dspSp >= 25, `${engine} trims static (${q.dspSp})`);
    assert.ok(b.dspSp > 120 && b.dspSp <= 400, `${engine} raises static (${b.dspSp})`);
    assert.ok(b.satSp < q.satSp, `${engine} cooling requests lower SAT (${b.satSp} < ${q.satSp})`);
    // OAT 18 °C sits 2/5 of the way between 16 and 21: with T-max at 18 the reset gives 18 - 0.4 * 6 = 15.6.
    assert.ok(Math.abs(q.satSp - 15.6) < 0.05, `${engine} SAT from the outdoor air reset (${q.satSp})`);
  }
});

test('airside engines: js and cdl hold the initial set point for the delay plus one period, then trim on the same samples', () => {
  // One sample a minute, fan on from the first sample, no requests, defaults delTim 600 s and samplePeriod 120 s.
  const hist = Array.from({ length: 21 }, (_, i) => ({ t: 1000 + i * 60, fan: true, oat: 25, reqP: 0, reqC: 0 }));
  const seq = (/** @type {'js'|'cdl'} */ engine) => hist.map((_, n) => Engines.replay(engine, hist.slice(0, n + 1)).dspSp);
  const js = seq('js');
  const cdl = seq('cdl');
  assert.deepEqual(js, cdl);
  assert.equal(js.findIndex((v) => v !== 120), 12);
  assert.equal(js[12], 108);
});

test('airside engines: between trim samples the js SAT keeps following the outdoor air reset, as the CDL does', () => {
  // OAT ramps 16 -> 21 C over 40 min inside the reset band: the setpoint must move every minute, not only on samples.
  const hist = Array.from({ length: 41 }, (_, i) => ({ t: 1000 + i * 60, fan: true, oat: 16 + i * 0.125, reqP: 0, reqC: 0 }));
  const seq = (/** @type {'js'|'cdl'} */ engine) => hist.map((_, n) => Engines.replay(engine, hist.slice(0, n + 1)).satSp);
  const js = seq('js');
  const cdl = seq('cdl');
  for (let n = 0; n < js.length; n += 1) assert.ok(Math.abs(/** @type {number} */ (js[n]) - /** @type {number} */ (cdl[n])) < 0.01, `minute ${n}: js ${js[n]} cdl ${cdl[n]}`);
  for (let n = 14; n < js.length; n += 1) assert.notEqual(js[n], js[n - 1], `minute ${n}: SAT held between samples`);
});

test('airside engines: the replayed history starts at the last fan start and is capped', () => {
  const h = [{ t: 0, fan: true }, { t: 60, fan: false }, { t: 120, fan: true }, { t: 180, fan: true }];
  assert.deepEqual(Engines.trimHistory(/** @type {any} */ (h)).map((x) => x.t), [120, 180]);
  assert.equal(Engines.trimHistory(/** @type {any} */ (Array.from({ length: 50 }, (_, i) => ({ t: i, fan: true }))), 10).length, 10);
  assert.equal(Engines.engineOf({ string: 'cdl' }), 'cdl');
  assert.equal(Engines.engineOf(''), 'js');
  assert.equal(Engines.engineOf('fast'), null);
});

test('airside: scope off by default reads and writes nothing', async () => {
  const nf = fakeNf(busy);
  const st = await runAirside({ client: nf.client, root: tmp(), config: siteConfig(), scope: Scope.emptyScope(), engine: 'cdl', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].action, 'release');
  assert.equal(st.ahus[0].reason, 'out_of_scope');
  assert.equal(nf.reads, 0);
  assert.equal(nf.writes.length, 0);
});

test('continuous replay crosses the old one-day boundary without reseeding either engine', () => {
  const history = Array.from({ length: 1441 }, (_, i) => ({
    t: i * 60, fan: true, oat: 18, reqP: Math.floor(i / 2) % 5 < 1 ? 0 : 3, reqC: 0,
  }));
  const retained = Engines.trimHistory(history);
  assert.equal(retained.length, history.length);
  for (const engine of ['js', 'cdl']) {
    assert.equal(Engines.replay(engine, retained).dspSp, Engines.replay(engine, history).dspSp);
  }
  assert.notEqual(Engines.replay('cdl', history.slice(-1440)).dspSp, Engines.replay('cdl', history).dspSp);
});

test('replay capacity releases and latches until a fan-off reset instead of silently truncating', async () => {
  const nf = fakeNf(busy);
  const root = tmp();
  const config = siteConfig();
  const scope = scopeOn(config);
  nf.commands.push({ id: 1, name: 'g36-ahu-1', active: new Set(['dsp-sp']) });
  fs.writeFileSync(path.join(root, STATE_FILE), JSON.stringify({ ahus: { 'ahu-1': {
    engine: 'cdl', command: { id: '1', name: 'g36-ahu-1' },
    history: Array.from({ length: MAX_REPLAY_SAMPLES }, (_, i) => ({
      t: T0 / 1000 - (MAX_REPLAY_SAMPLES - i) * 60, fan: true, oat: 18, reqP: 0, reqC: 0,
    })),
  } } }));
  const tick = () => runAirside({ client: nf.client, root, config, scope, engine: 'cdl', nowMs: nf.now, ftActive: false, servicePriority: 13 });
  assert.equal((await tick()).ahus[0].reason, 'history_capacity');
  assert.equal(nf.writes.length, 0);
  assert.equal(nf.commands.length, 0);
  nf.now += 60000;
  assert.equal((await tick()).ahus[0].reason, 'history_capacity');
  nf.values.fan = 0;
  nf.now += 60000;
  assert.equal((await tick()).ahus[0].reason, 'fan_off');
  nf.values.fan = 1;
  nf.now += 60000;
  assert.equal((await tick()).ahus[0].action, 'write');
});

test('airside: dry run computes and records but starts no command', async () => {
  const nf = fakeNf(busy);
  const config = siteConfig({ dry_run: true });
  const st = await runAirside({ client: nf.client, root: tmp(), config, scope: scopeOn(config), engine: 'js', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].action, 'dry_run');
  assert.equal(nf.commands.length, 0);
  assert.equal(nf.writes.length, 0);
  assert.deepEqual(st.ahus[0].writes.map((w) => w.kind), ['would_write', 'would_write']);
});

for (const engine of Engines.ENGINES) {
  test(`airside (${engine}): live writes go through one renewed command, clamped to the allow-list`, async () => {
    const nf = fakeNf(busy);
    const root = tmp();
    const config = siteConfig();
    const scope = scopeOn(config);
    let st;
    for (let i = 0; i <= 40; i += 1) {
      nf.now = T0 + i * 60000;
      st = await runAirside({ client: nf.client, root, config, scope, engine, nowMs: nf.now, ftActive: false, servicePriority: 13, periodS: 60 });
    }
    assert.equal(st.ahus[0].action, 'write');
    assert.equal(nf.commands.length, 1, 'one command per air handler');
    assert.equal(nf.commands[0].name, 'g36-ahu-1');
    assert.ok(nf.extended.length >= 40, 'lease renewed every run');
    const last = nf.writes.at(-1).writes;
    assert.ok(last.every((w) => w.priority === 13));
    const dsp = last.find((w) => w.point.uuid === 'dsp-sp').value.real;
    const sat = last.find((w) => w.point.uuid === 'dat-sp').value.real;
    assert.ok(st.ahus[0].requests.pressure >= 3, `pressure requests counted (${st.ahus[0].requests.pressure})`);
    assert.equal(dsp, 300, 'static rose to the allow-list maximum, not the engine maximum 400');
    assert.ok(sat >= 12 && sat <= 18);
  });
}

test('airside: a functional test run releases the air handler and writes nothing', async () => {
  const nf = fakeNf(busy);
  const root = tmp();
  const config = siteConfig();
  const scope = scopeOn(config);
  await runAirside({ client: nf.client, root, config, scope, engine: 'cdl', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(nf.commands.length, 1);
  writeState(root, { pending_start: null, state: { phase: 'STEP', runId: 'r1' } });
  assert.equal(functionalTestActive(root), true);
  const writes = nf.writes.length;
  const st = await runAirside({ client: nf.client, root, config, scope, engine: 'cdl', nowMs: T0 + 60000, servicePriority: 13 });
  assert.equal(st.ahus[0].reason, 'functional_test_active');
  assert.equal(nf.commands.length, 0, 'command cancelled');
  assert.equal(nf.writes.length, writes);
});

test('airside: a stale fan or outdoor air reading releases the air handler (watchdog)', async () => {
  const nf = fakeNf(busy);
  const root = tmp();
  const config = siteConfig();
  const scope = scopeOn(config);
  await runAirside({ client: nf.client, root, config, scope, engine: 'js', nowMs: T0, ftActive: false, servicePriority: 13 });
  nf.ts.oat = T0 - 3600 * 1000;
  const st = await runAirside({ client: nf.client, root, config, scope, engine: 'js', nowMs: T0 + 60000, ftActive: false, servicePriority: 13 });
  assert.match(st.ahus[0].reason, /^watchdog:oat/);
  assert.equal(nf.commands.length, 0);
});

test('airside: scope switched off releases what the hook held', async () => {
  const nf = fakeNf(busy);
  const root = tmp();
  const config = siteConfig();
  await runAirside({ client: nf.client, root, config, scope: scopeOn(config), engine: 'js', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(nf.commands.length, 1);
  const st = await runAirside({ client: nf.client, root, config, scope: Scope.emptyScope(), engine: 'js', nowMs: T0 + 60000, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].reason, 'out_of_scope');
  assert.equal(nf.commands.length, 0);
});

test('airside: no write when NF writes at another priority or shares the functional-test priority', async () => {
  const policy = policyOf(siteConfig());
  assert.deepEqual(priorityGate(policy, 13), { ok: true, priority: 13 });
  assert.equal(priorityGate(policy, 12).reason, 'priority_mismatch:12');
  const shared = policyOf(siteConfig({ write: { backend: 'nf_command', bacnet_priority: 12 }, optimization: { airside: { outputs: [], priority: 12 } } }));
  assert.equal(priorityGate(shared, 12).ok, false);
  const optIn = policyOf(siteConfig({ write: { backend: 'nf_command', bacnet_priority: 12 }, optimization: { airside: { outputs: [], priority: 12, shared_priority: true } } }));
  assert.deepEqual(priorityGate(optIn, 12), { ok: true, priority: 12 });
  const nf = fakeNf(busy);
  const config = siteConfig();
  const st = await runAirside({ client: nf.client, root: tmp(), config, scope: scopeOn(config), engine: 'js', nowMs: T0, ftActive: false, servicePriority: 12 });
  assert.equal(st.ahus[0].reason, 'priority_mismatch:12');
  assert.equal(nf.writes.length, 0);
});

test('airside: outputs missing from the allow-list are computed but never written', async () => {
  const nf = fakeNf(busy);
  const config = siteConfig({ optimization: { airside: { outputs: [], priority: 13 } } });
  const st = await runAirside({ client: nf.client, root: tmp(), config, scope: scopeOn(config), engine: 'cdl', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].reason, 'no_allowed_outputs');
  assert.ok(Number.isFinite(st.ahus[0].setpoints.dspSp));
  assert.equal(nf.commands.length, 0);
});

test('airside: only in-scope boxes send requests', async () => {
  const nf = fakeNf(busy);
  const config = siteConfig({ dry_run: true });
  const st = await runAirside({ client: nf.client, root: tmp(), config, scope: scopeOn(config, ['ahu-1', 'vav-2']), engine: 'js', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].requests.zones, 1);
});

test('admin airside action: status reads the last run, release cancels every g36 command and nothing else', async () => {
  const { adminAction } = require('../hooks/lib/apps/functional-test/admin.js');
  const nf = fakeNf(busy);
  const root = tmp();
  const config = siteConfig();
  await runAirside({ client: nf.client, root, config, scope: scopeOn(config), engine: 'cdl', nowMs: T0, ftActive: false, servicePriority: 13 });
  nf.commands.push({ id: 99, name: 'ftest-run-ahu-1' });
  const session = { root, client: nf.client, options: {} };
  const st = await adminAction(session, 'airside', { op: 'status' });
  assert.equal(st.status.engine, 'cdl');
  assert.equal(st.status.ahus[0].action, 'write');
  const rel = await adminAction(session, 'airside', { op: 'release' });
  assert.deepEqual(rel.cancelled, ['g36-ahu-1']);
  assert.deepEqual(nf.commands.map((c) => c.name), ['ftest-run-ahu-1']);
});

test('airside stays dry run when only the site dry_run is false', async () => {
  const config = siteConfig();
  delete config.optimization.airside.dry_run;
  assert.equal(policyOf(config).dryRun, true);
  config.optimization.airside.dry_run = false;
  assert.equal(policyOf(config).dryRun, false);
  config.dry_run = true;
  assert.equal(policyOf(config).dryRun, true);
});

test('airside: NF live reads without a timestamp count as fresh; a failed read still trips the watchdog', async () => {
  const nf = fakeNf({ ...busy, fan: 'true', oat: '25.639999' });
  nf.realShape = true;
  const root = tmp();
  const config = siteConfig();
  const scope = scopeOn(config);
  let st = await runAirside({ client: nf.client, root, config, scope, engine: 'js', nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].action, 'write', JSON.stringify(st.ahus[0]));
  assert.equal(nf.commands.length, 1);
  nf.failed = new Set(['oat']);
  st = await runAirside({ client: nf.client, root, config, scope, engine: 'js', nowMs: T0 + 60000, ftActive: false, servicePriority: 13 });
  assert.match(st.ahus[0].reason, /^watchdog:oat/);
  assert.equal(nf.commands.length, 0);
});

test('cdl engine returns setpoints rounded to 1e-4 (no K conversion noise)', async () => {
  const hist = Array.from({ length: 30 }, (_, i) => ({ t: i * 60, fan: true, oat: 30, reqP: 0, reqC: 0 }));
  const r = Engines.replay('cdl', hist);
  assert.equal(r.satSp, 12);
  assert.equal(Math.round(r.dspSp * 1e4) / 1e4, r.dspSp);
});
