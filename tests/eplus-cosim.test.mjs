// The functional-test hook logic (Runner) closed around a co-sim plant stepped one minute at a time, through the
// contract adapter and a binding configuration. CI uses fakes only (sim-device/fake-cosim.js: startFakeCosim for
// plugin-cosim/1, startFakeWorker for cosim-http/1.0); they are NOT EnergyPlus and every assertion on them says so.
// The live tests run only when NFFT_EPLUS_COSIM_URL names a running EnergyPlus service; NFFT_COSIM_BINDING picks the
// binding file (default: the plugin's own server, plugin-cosim/1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const office = require('../hooks/lib/sim/sim_office.js');
const eplus = require('../hooks/lib/sim/sim_eplus.js');
const E = require('../hooks/lib/core/evidence.js');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startFakeCosim, startFakeWorker } = require('../sim-device/fake-cosim.js');
const { CosimClient, engineCode, clockMinutes, BINDINGS } = require('../sim-device/cosim-client.js');
const { CosimAdapter, validateBinding } = require('../hooks/lib/sim/cosim_adapter.js');
const { createState, next } = require('../hooks/lib/core/sequence/machine.js');
const { runLoop } = require('./fixtures/cosim-loop.js');
const V1 = path.join(BINDINGS, `${L_MODEL()}.plugin-cosim-v1.json`);
const W1 = path.join(BINDINGS, `${L_MODEL()}.worker-cosim-http-1.0.json`);
function L_MODEL() { return require('../hooks/lib/sim/sim_office.js').LAYOUT.eplus.model_id; }

const cat = sim.catalog(undefined, { layout: 'office' });
const L = office.LAYOUT;
const STEPS = [{ step_id: 'ahu.recirc', hold_minutes: 3, settle_minutes: 1 }, { step_id: 'vav.max_cool', hold_minutes: 3, settle_minutes: 1 }];

test('the co-sim binding comes from the layout data model: every box, air handler and plant, no built-in list', () => {
  const zones = L.zones.filter((z) => z.eplus_vav);
  assert.equal(Object.keys(eplus.VAV_TO_EPLUS).length, zones.length);
  for (const z of zones) assert.equal(eplus.VAV_TO_EPLUS[z.vav], z.eplus_vav);
  const binds = eplus.bindings(cat);
  assert.equal(binds.length, cat.points.length, 'every catalog point has a source');
  const eq = new Set(binds.map((b) => b.equipment_id));
  for (const a of L.ahus) assert.ok(eq.has(a.id));
  for (const p of L.hw_plants) assert.ok(eq.has(p.id));
  assert.equal(eplus.MODEL_ID, L.eplus.model_id);
  const label = eplus.engineLabel(eplus.ENGINE.energyplus);
  assert.ok(label.includes(L.eplus.model_id) && label.includes(String(L.eplus.energyplus_version)), label);
  assert.equal(eplus.engineLabel(eplus.ENGINE.energyplus, { model_id: 'other_model', energyplus_version: '25.1', timestep_minutes: 1 }), 'EnergyPlus 25.1 live 1-min co-sim, model other_model');
  assert.match(eplus.engineLabel(eplus.ENGINE.js), /not EnergyPlus/);
  assert.match(eplus.engineLabel(eplus.ENGINE.fake), /not EnergyPlus/);
  const fan = eplus.fanCurve(L.ahus[0].id);
  assert.equal(fan.designFlowM3s, L.eplus.ahus[L.ahus[0].id].design_supply_m3s);
  // Every point is labelled by where its value comes from; synthetic ones are few and named.
  const synthetic = cat.points.filter((p) => p.simSource === 'synthetic').map((p) => p.sourceId).sort();
  assert.deepEqual(synthetic, ['hw-plant-1.dp', 'hw-plant-1.pump-speed-fb', 'rtu-1.dsp', 'rtu-1.ra-dmp', 'rtu-1.sf-speed-fb']);
});

test('uncommanded points release their actuator; commanded ones go out in SI with the co-sim equipment id', () => {
  const binds = eplus.bindings(cat);
  const box = L.zones[0];
  const v = { ...sim.initialValues(cat), [`${box.vav}.flow-sp`]: box.max_flow_ls, 'rtu-1.oa-dmp-cmd': 0 };
  const rows = eplus.actuatorRows(binds, v, [`${box.vav}.flow-sp`, 'rtu-1.oa-dmp-cmd']);
  const get = (eq, role) => rows.find((r) => r.equipment_id === eq && r.role_id === role);
  assert.deepEqual(get(box.eplus_vav, 'discharge_air_volume_flow_rate_setpoint'), { equipment_id: box.eplus_vav, role_id: 'discharge_air_volume_flow_rate_setpoint', value: box.max_flow_ls, unit: 'L/s' });
  assert.equal(get('rtu-1', 'outdoor_air_intake_damper_position_command').value, 0);
  assert.equal(get('rtu-1', 'cooling_valve_position_command').value, null);
  assert.equal(get(L.zones[1].eplus_vav, 'discharge_air_volume_flow_rate_setpoint').value, null);
  assert.ok(!rows.some((r) => r.role_id === 'supply_fan_speed_command'), 'fan speed is not actuated (the model runs its own fan)');
});

test('engine codes: only a live EnergyPlus session counts as EnergyPlus; the clock is the simulated minute', () => {
  assert.equal(engineCode({ engine: 'energyplus', mode: 'live' }), eplus.ENGINE.energyplus);
  assert.equal(engineCode({ engine: 'energyplus', mode: 'live_pyenergyplus' }), eplus.ENGINE.energyplus);
  assert.equal(engineCode({ engine: 'energyplus', mode: 'replay' }), eplus.ENGINE.external);
  assert.equal(engineCode({ engine: 'fake', mode: 'fake' }), eplus.ENGINE.fake);
  assert.equal(clockMinutes('07-21T13:01'), (181 + 20) * 1440 + 13 * 60 + 1);
});

test('the fake co-sim rejects a model it does not have', async () => {
  const f = await startFakeCosim();
  try {
    const res = await fetch(`${f.url}/v1/sessions`, { method: 'POST', body: JSON.stringify({ model_id: 'no_such_model' }) });
    assert.equal(res.status, 400);
  } finally {
    await f.close();
  }
});

test('a point EnergyPlus did not report this step has no value: never the previous or a teaching value', () => {
  const v = sim.initialValues(cat);
  const rows = [{ equipment_id: 'rtu-1', role_id: 'mixed_air_temperature', value: 22.5, unit: 'C' }, { equipment_id: 'rtu-1', role_id: 'return_air_temperature', value: null, unit: 'C' }, { equipment_id: 'rtu-1', role_id: 'outdoor_air_flow_fraction', value: 12, unit: '%', quality: 'ok', transform: 'fraction_to_percent' }];
  const o = eplus.observe(cat, v, rows);
  assert.equal(o.values['rtu-1.mat'], 22.5);
  assert.equal(o.quality['rtu-1.mat'].status, 'ok');
  assert.equal(o.values['rtu-1.rat'], undefined, 'null row: no value');
  assert.equal(o.quality['rtu-1.rat'].status, 'invalid');
  assert.equal(o.values['rtu-1.clg-vlv'], undefined, 'absent row: no value (the teaching plant started it at 50 %)');
  assert.equal(o.values['rtu-1.ra-rh'], undefined);
  assert.equal(o.quality['rtu-1.oa-dmp'].status, 'derived');
  assert.match(o.quality['rtu-1.oa-dmp'].transform, /fraction_to_percent.*not damper blade position/);
  assert.equal(o.quality['rtu-1.ra-dmp'].status, 'synthetic');
  assert.equal(o.quality['rtu-1.sf-status'].status, 'invalid', 'no supply airflow this step: fan status is not invented');
  assert.equal(eplus.applyOutputs(cat, v, rows)['rtu-1.rat'], undefined);
  for (const [sid, q] of Object.entries(o.quality)) if (q.status === 'synthetic' || q.status === 'held') assert.ok(!eplus.ELIGIBLE.has(q.status), sid);
});

test('bindings are validated configuration; the adapter declares every translation and refuses what it cannot carry', () => {
  assert.equal(validateBinding({ schema: 'nf-hvac-ft-cosim-binding/1' }).ok, false);
  const bad = JSON.parse(fs.readFileSync(W1, 'utf8'));
  bad.controls.push({ ...bad.controls[0] });
  assert.match(validateBinding(bad).errors.join(), /declared twice/);
  const w = new CosimAdapter(JSON.parse(fs.readFileSync(W1, 'utf8')), L);
  const box = L.zones[0];
  // Without discovery an intended control is not supported, so recirculation with the coils off cannot be planned.
  assert.equal(w.supports('rtu-1', 'cooling_valve_position_command', 0).ok, false);
  w.setDiscovered({ controls: [{ equipment_id: 'rtu-1', role_id: 'rtu-1.oa_damper_command' }, { equipment_id: 'rtu-1', role_id: 'rtu-1.cooling_availability_command' }, { equipment_id: box.eplus_vav, role_id: `${box.eplus_vav}.min_flow_fraction` }] });
  assert.equal(w.supports('rtu-1', 'cooling_valve_position_command', 0).ok, true);
  assert.match(w.supports('rtu-1', 'cooling_valve_position_command', 40).reason, /only 0/);
  assert.match(w.supports('rtu-1', 'heating_valve_position_command', 0).reason, /not_offered_by_service/);
  assert.match(w.supports('rtu-1', 'outdoor_air_intake_damper_position_command', 50).reason, /only 0/);
  assert.match(w.supports(box.eplus_vav, 'discharge_air_volume_flow_rate_setpoint', box.max_flow_ls / 2).reason, /cannot track/);
  assert.match(w.supports('rtu-1', 'no_such_role', 1).reason, /no_binding/);
  const t = w.translate([
    { equipment_id: 'rtu-1', role_id: 'outdoor_air_intake_damper_position_command', value: 0 },
    { equipment_id: 'rtu-1', role_id: 'return_damper_position_command', value: 100 },
    { equipment_id: 'rtu-1', role_id: 'cooling_valve_position_command', value: 0 },
    { equipment_id: 'rtu-1', role_id: 'heating_valve_position_command', value: 0 },
    { equipment_id: box.eplus_vav, role_id: 'discharge_air_volume_flow_rate_setpoint', value: box.max_flow_ls },
    { equipment_id: L.zones[1].eplus_vav, role_id: 'discharge_air_volume_flow_rate_setpoint', value: null },
  ]);
  assert.deepEqual(t.send.map((r) => [r.role_id, r.value]), [['rtu-1.oa_damper_command', 0], ['rtu-1.cooling_availability_command', 0], [`${box.eplus_vav}.min_flow_fraction`, 1]]);
  assert.deepEqual(t.unsupported.map((u) => u.role_id), ['heating_valve_position_command']);
  assert.equal(t.accepted.find((a) => a.plugin_role === 'return_damper_position_command').kind, 'implied');
  // A release goes out only for an override this adapter sent and the service acknowledged.
  w.commit(t, new Set(['rtu-1|rtu-1.oa_damper_command']));
  const rel = w.translate([{ equipment_id: 'rtu-1', role_id: 'outdoor_air_intake_damper_position_command', value: null }, { equipment_id: 'rtu-1', role_id: 'cooling_valve_position_command', value: null }]);
  assert.deepEqual(rel.send, [{ equipment_id: 'rtu-1', role_id: 'rtu-1.oa_damper_command', value: null, unit: 'kg/s' }]);
  // Outputs: a missing or null row is invalid with no value; conversions are recorded.
  const seen = w.observe([{ equipment_id: 'rtu-1', role_id: 'rtu-1.oa_damper_position', value: 0.19, unit: 'fraction', source: 'energyplus_report', quality: 'valid' }, { equipment_id: 'rtu-1', role_id: 'rtu-1.mat', value: null, unit: '°C', source: 'missing', quality: 'missing' }]);
  const oa = seen.rows.find((r) => r.role_id === 'outdoor_air_flow_fraction');
  assert.deepEqual([oa.value, oa.unit, oa.quality, oa.transform], [19, '%', 'ok', 'fraction_to_percent']);
  assert.equal(seen.rows.find((r) => r.role_id === 'mixed_air_temperature').value, null);
  assert.ok(seen.invalid.includes('rtu-1|mixed_air_temperature') && seen.missing.includes('rtu-1|return_air_temperature'));
});

test('cosim-http/1.0 client: a new session is stepped through EnergyPlus warmup to the operational start, nothing held', async () => {
  const f = await startFakeWorker({ warmupSteps: 5, operationalStart: '07-21T13:10' });
  try {
    const c = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    assert.equal(c.last.simulation_time, '07-21T13:10');
    assert.equal(c.last.steps, 10);
    assert.ok(c.timings.some((t) => t.phase === 'fast_forward'));
    const raw = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0, fastForward: false });
    await raw.start();
    assert.equal(raw.last.steps, null, 'fastForward false steps nothing');
  } finally { await f.close(); }
  const stuck = await startFakeWorker({ warmupSteps: 1000 });
  try {
    await assert.rejects(new CosimClient({ baseUrl: stuck.url, bindingFile: W1, pollMs: 0, maxFastForwardSteps: 20 }).start(), (e) => e.code === 'warmup_not_done');
  } finally { await stuck.close(); }
});

test('cosim-http/1.0 client: a session whose run ended (409) is forgotten and the next start opens a new one', async () => {
  const f = await startFakeWorker({});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosim-state-'));
  const stateFile = path.join(dir, 'session.json');
  try {
    const c = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0, stateFile, fastForward: false });
    await c.start();
    const first = c.sessionId;
    await c.command([{ equipment_id: 'rtu-1', role_id: 'outdoor_air_intake_damper_position_command', value: 0 }]);
    await c.step(1);
    f.sessions.get(first).status = 'failed'; // what the worker reports after a fatal EnergyPlus error
    await assert.rejects(c.step(1), (e) => e.code === 'session_ended' && e.detail.status === 409);
    assert.equal(c.sessionId, null);
    assert.equal(c.adapter.owned.size, 0, 'nothing held in the dead session carries over');
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).session_id, null, 'state file forgets it too');
    // The sim device runs step.js as a new process each step: it resumes from the state file and gets a new session.
    const next = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0, stateFile, fastForward: false });
    await next.start();
    assert.ok(next.sessionId && next.sessionId !== first);
    const st = await next.step(1);
    assert.ok(Number(st.step_index) >= 1);
    // A saved session the service already reports as failed is replaced at start, not resumed.
    f.sessions.get(next.sessionId).status = 'failed';
    const again = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0, stateFile, fastForward: false });
    await again.start();
    assert.notEqual(again.sessionId, next.sessionId);
    assert.equal(again.replaced.session_id, next.sessionId);
  } finally { await f.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cosim-http/1.0 client: 422 for an unknown role, refused release, stale step and warmup are errors, not passes', async () => {
  const f = await startFakeWorker({ warmupPolls: 3 });
  try {
    const c = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0 });
    const info = await c.start();
    assert.equal(info.status, 'running', 'waited through warmup');
    assert.equal(info.engine, 'fake');
    const raw = await fetch(`${f.url}/v1/sessions/${c.sessionId}/actuators`, { method: 'POST', body: JSON.stringify({ values: [{ role_id: 'rtu-1.no_such_role', value: 1 }] }) });
    assert.equal(raw.status, 422);
    assert.equal((await raw.json()).detail.rejected[0].reason, 'unknown_role_id');
    await assert.rejects(c.command([{ equipment_id: 'rtu-1', role_id: 'heating_stage_1_command', value: 1 }]), (e) => e.code === 'command_rejected' && /no_binding/.test(JSON.stringify(e.detail.unsupported)));
  } finally { await f.close(); }
  const slow = await startFakeWorker({ warmupPolls: 1000 });
  try {
    await assert.rejects(new CosimClient({ baseUrl: slow.url, bindingFile: W1, pollMs: 0, warmupTimeoutMs: 1 }).start(), (e) => e.code === 'warmup_timeout');
  } finally { await slow.close(); }
  const lag = await startFakeWorker({ applyLag: true });
  try {
    const c = new CosimClient({ baseUrl: lag.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    await c.command([{ equipment_id: 'rtu-1', role_id: 'outdoor_air_intake_damper_position_command', value: 0 }]);
    await assert.rejects(c.step(1), (e) => e.code === 'step_not_advanced' || e.code === 'step_uncorrelated');
  } finally { await lag.close(); }
  const norel = await startFakeWorker({ nullRelease: false });
  try {
    const c = new CosimClient({ baseUrl: norel.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    await c.command([{ equipment_id: 'rtu-1', role_id: 'outdoor_air_intake_damper_position_command', value: 0 }]);
    await c.step(1);
    await assert.rejects(c.releaseAll(), (e) => e.code === 'release_refused');
    assert.equal(c.adapter.owned.size, 1, 'a refused release stays owned; nothing pretends it was released');
  } finally { await norel.close(); }
  const old = await startFakeCosim();
  try {
    await assert.rejects(new CosimClient({ baseUrl: old.url, bindingFile: W1 }).start(), (e) => e.code === 'contract_mismatch');
  } finally { await old.close(); }
});

test('plugin-cosim/1 client: an observation older than the step is refused', async () => {
  const f = await startFakeCosim({ staleOutputs: true });
  try {
    const c = new CosimClient({ baseUrl: f.url, bindingFile: V1 });
    await c.start();
    await c.step(1);
    await assert.rejects(c.outputs(), (e) => e.code === 'stale_observation');
  } finally { await f.close(); }
});

test('the machine waits for the plant acknowledgement; hold counts from it; no acknowledgement fails the run', () => {
  const step = { step_id: 'ahu.recirc', writes: [{ role: 'x', value: 0, equipment_id: 'a' }], hold_ms: 120000, settle_ms: 60000, preconditions: [] };
  let st = createState({ requireApplied: true, applyTimeoutMs: 180000, maxTickGapMs: 3600000 });
  st = next(st, { type: 'START', now: 0, runId: 'r', steps: [step] }).state;
  st = next(st, { type: 'PRECHECK_OK', now: 0 }).state;
  st = next(st, { type: 'STEP_WRITTEN' }).state;
  let r = next(st, { type: 'TICK', now: 60000 });
  assert.ok(r.effects.some((e) => e.type === 'await_applied'));
  const applied = next(r.state, { type: 'STEP_APPLIED', now: 120000, detail: { applied: true } }).state;
  assert.equal(next(applied, { type: 'TICK', now: 280000 }).state.phase, 'STEP', 'settle 60 s + hold 120 s from the acknowledgement');
  const done = next(applied, { type: 'TICK', now: 300000 });
  assert.equal(done.state.phase, 'RELEASING');
  assert.equal(done.state.outcomes[0].applied_at, 120000);
  r = next(r.state, { type: 'TICK', now: 180000 });
  assert.equal(r.state.phase, 'RELEASING');
  assert.equal(r.state.reason, 'apply_timeout');
  assert.equal(r.state.outcomes[0].result, 'apply_timeout');
});

test('verdicts are passed, failed, unsupported or inconclusive; every served box is accounted for', () => {
  const ok = [{ id: 'a', pass: true }, { id: 'b', pass: true }];
  assert.equal(E.stepVerdict(ok).verdict, 'passed');
  assert.equal(E.stepVerdict([{ id: 'a', pass: false }, { id: 'b', pass: null }]).verdict, 'failed');
  assert.equal(E.stepVerdict([{ id: 'a', pass: true }, { id: 'b', pass: null }]).verdict, 'inconclusive');
  assert.equal(E.stepVerdict(ok, { applied: false }).verdict, 'inconclusive');
  assert.equal(E.stepVerdict(ok, { unsupported: 'no coil control' }).verdict, 'unsupported');
  const cov = E.boxCoverage(['b1', 'b2', 'b3', 'b4'], [{ equipment_id: 'b1', strategy: 's', reason: null }, { equipment_id: 'b2', strategy: 's', reason: null }, { equipment_id: 'b3', strategy: null, reason: 'role_unbound:x' }, { equipment_id: 'b4', strategy: 's', reason: null }], ['b1', 'b2'], { b1: true, b2: null });
  assert.deepEqual(cov.counts, { passed: 1, inconclusive: 1, untestable: 1, not_commanded: 1 });
});

/** Checks shared by the fakes and the live EnergyPlus run. @param {Awaited<ReturnType<typeof runLoop>>} r */
function assertHookDrivesPlant(r) {
  const ev = r.evaluation;
  // COMPLETE only says the sequence ran to its end and released; the verdicts below are the physics.
  assert.equal(r.runner.state.phase, 'COMPLETE', r.runner.state.reason);
  assert.equal(ev.steps['ahu.recirc'].verdict, 'passed', JSON.stringify(ev.steps['ahu.recirc']));
  const recirc = ev.steps['ahu.recirc'];
  assert.ok(recirc.window >= 2, 'scored on samples after the acknowledged application plus settle');
  assert.ok(r.baseline['rtu-1.oa-dmp'] > 5, `baseline OA ${r.baseline['rtu-1.oa-dmp']}`);
  const vav = ev.steps['vav.max_cool'];
  assert.equal(vav.verdict, 'passed', JSON.stringify({ reason: vav.reason, counts: vav.coverage && vav.coverage.counts }));
  assert.equal(vav.coverage.served, L.zones.filter((z) => z.eplus_vav).length);
  assert.equal((vav.coverage.counts.passed || 0) + (vav.coverage.counts.untestable || 0), vav.coverage.served, 'every served box is tested or explicitly untestable');
  for (const b of vav.coverage.boxes.filter((x) => x.status === 'untestable')) assert.ok(b.reason, b.equipment_id);
  assert.ok(vav.unsupported_checks.some((c) => c.id.includes('static')), 'duct static from a synthetic curve is not certified');
  // Release: NF slots and the plant's own overrides.
  assert.equal(r.leftover, 0, 'NF slots released');
  assert.equal(r.leftoverPlant, 0, 'no plant override left owned');
  assert.ok(ev.reset.released_rows > 0);
  // The log chain: requested -> accepted binding -> applied step -> fresh observation.
  const applied = r.journal.filter((j) => j.accepted && j.accepted.some((a) => a.plugin_role === 'outdoor_air_intake_damper_position_command' && a.value !== null));
  assert.ok(applied.length, 'OA command accepted');
  assert.ok(applied[0].step.applied_step !== null && applied[0].observation.step >= applied[0].step.applied_step);
  assert.ok(r.journal.every((j) => !j.error), JSON.stringify(r.journal.filter((j) => j.error).map((j) => j.error)));
  return ev;
}

test('hook loop on the fake plugin co-sim (plugin-cosim/1, NOT EnergyPlus)', async () => {
  const f = await startFakeCosim();
  try {
    const r = await runLoop({ cosimUrl: f.url, steps: STEPS, bindingFile: V1 });
    assert.equal(r.info.engine, 'fake');
    assertHookDrivesPlant(r);
    assert.equal(r.journal[1].step.verified, 'step_count', 'plugin-cosim/1 can only verify the step count');
    assert.ok(r.samples.every((s) => s.raw['rtu-1.sim-engine'] === eplus.ENGINE.fake));
    const clocks = r.samples.map((s) => s.raw['rtu-1.sim-clock']);
    assert.ok(clocks.every((c, i) => i === 0 || c === clocks[i - 1] + 1), 'one simulated minute per step');
  } finally {
    await f.close();
  }
});

test('hook loop on the fake worker (cosim-http/1.0, NOT EnergyPlus): same Runner, other binding file, no source edit', async () => {
  const f = await startFakeWorker();
  try {
    const r = await runLoop({ cosimUrl: f.url, steps: STEPS, bindingFile: W1 });
    assert.equal(r.info.engine, 'fake');
    const ev = assertHookDrivesPlant(r);
    assert.equal(ev.reset.resets_acknowledged, ev.reset.released_rows, 'every release acknowledged as reset_actuator');
    assert.ok(r.journal.slice(1).every((j) => j.step.verified === 'commands_applied'));
    // Points the worker does not serve are not bound; points it declares but sends empty are invalid, never stale.
    assert.ok(!r.cat.points.some((p) => p.sourceId === 'rtu-1.ra-rh'));
    assert.ok(r.journal[1].observation.invalid.some((k) => k.endsWith('|damper_position')));
    assert.ok(r.samples.every((s) => s.q['vav_1_01:damper_position'] === undefined || s.q['vav_1_01:damper_position'] === 'invalid'));
  } finally {
    await f.close();
  }
});

test('without coil-off controls the recirculation test is unsupported, not passed', async () => {
  const f = await startFakeWorker({ coilAvailability: false });
  try {
    const r = await runLoop({ cosimUrl: f.url, steps: STEPS, bindingFile: W1 });
    const rc = r.plan.steps.find((s) => s.step_id === 'ahu.recirc');
    assert.equal(rc.status, 'skipped');
    assert.match(rc.skip_reason, /^downstream_unsupported:cooling_valve_position_command/);
    assert.equal(r.evaluation.steps['ahu.recirc'].verdict, 'unsupported');
    assert.equal(r.evaluation.steps['vav.max_cool'].verdict, 'passed');
    assert.ok(r.journal.every((j) => !j.requested.some((q) => q.role_id === 'outdoor_air_intake_damper_position_command')), 'nothing of the unsupported step was sent');
  } finally {
    await f.close();
  }
});

test('a plant that refuses release leaves the run needing attention, not COMPLETE', async () => {
  const f = await startFakeWorker({ nullRelease: false });
  try {
    const r = await runLoop({ cosimUrl: f.url, steps: STEPS, bindingFile: W1, applyTimeoutMinutes: 2 });
    assert.notEqual(r.runner.state.phase, 'COMPLETE');
    assert.ok(r.journal.some((j) => j.error && j.error.code === 'release_refused'));
    assert.ok(r.leftoverPlant > 0, 'overrides still latched in the plant are reported');
  } finally {
    await f.close();
  }
});

const LIVE = process.env.NFFT_EPLUS_COSIM_URL;
const LIVE_BINDING = process.env.NFFT_COSIM_BINDING || V1;
test('hook loop on live EnergyPlus (NFFT_EPLUS_COSIM_URL, NFFT_COSIM_BINDING)', { skip: !LIVE && 'set NFFT_EPLUS_COSIM_URL to a running EnergyPlus co-sim service' }, async () => {
  const r = await runLoop({ cosimUrl: String(LIVE), steps: STEPS, bindingFile: LIVE_BINDING, maxMinutes: 90 });
  if (process.env.NFFT_EPLUS_RUN_DIR) {
    fs.mkdirSync(process.env.NFFT_EPLUS_RUN_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.NFFT_EPLUS_RUN_DIR, 'live-run.json'), JSON.stringify({ info: r.info, capability: r.capability, plan: r.plan, outcomes: r.runner.state.outcomes, evaluation: r.evaluation, journal: r.journal, gate: r.gate, samples: r.samples, phase: r.runner.state.phase, reason: r.runner.state.reason }, null, 1));
  }
  assert.equal(r.info.engine, 'energyplus');
  assert.equal(engineCode(r.info), eplus.ENGINE.energyplus, `mode ${r.info.mode}`);
  assert.equal(r.info.model_id, L.eplus.model_id);
  assertHookDrivesPlant(r);
  assert.ok(r.samples.every((s) => s.raw['rtu-1.sim-engine'] === eplus.ENGINE.energyplus));
  console.log(`live EnergyPlus ${r.info.energyplus_version}, model ${r.info.model_id}, binding ${r.capability.binding_id}, ${r.samples.length} steps; verdicts ${JSON.stringify(Object.fromEntries(Object.entries(r.evaluation.steps).map(([k, x]) => [k, x.verdict])))}`);
});

/** hw.reheat_max: within two steps of the hook opening every reheat valve the plant carries hot water and boxes heat. */
function assertReheatDrivesPlant(r) {
  assert.equal(r.runner.state.phase, 'COMPLETE', r.runner.state.reason);
  assert.equal(r.leftover, 0);
  assert.equal(r.leftoverPlant, 0);
  const plant = L.hw_plants[0].id;
  const design = L.eplus.hw_plants[plant].pump_design_flow_ls;
  assert.ok(r.baseline[`${plant}.hw-flow`] < 0.1 * design, 'no reheat before the test (summer afternoon)');
  const step = r.samples.filter((s) => s.step === 0);
  const first = step.findIndex((s) => s.commanded.filter((c) => c.endsWith('.rh-cmd')).length >= 30);
  assert.ok(first >= 0, 'the hook commanded the reheat valves');
  const after = step[Math.min(first + 1, step.length - 1)];
  assert.ok(after.raw[`${plant}.hw-flow`] > 0.8 * design, `HW flow ${after.raw[`${plant}.hw-flow`]} of ${design} L/s`);
  assert.ok(after.raw[`${plant}.blr-fire`] > 50, 'boiler fires');
  const box = L.zones[0].vav;
  assert.ok(after.raw[`${box}.dat`] - after.raw['rtu-1.dat'] >= 5, `reheat rise ${after.raw[`${box}.dat`] - after.raw['rtu-1.dat']} K`);
}

const WATER = [{ step_id: 'hw.reheat_max', hold_minutes: 4, settle_minutes: 1 }];
test('hook loop on the fake co-sim: reheat valve commands bring hot-water flow and box heat', async () => {
  const f = await startFakeCosim();
  try {
    assertReheatDrivesPlant(await runLoop({ cosimUrl: f.url, steps: WATER, bindingFile: V1 }));
  } finally {
    await f.close();
  }
});

test('hook loop on live EnergyPlus: reheat (NFFT_EPLUS_COSIM_URL, plugin-cosim/1 binding only)', { skip: (!LIVE && 'set NFFT_EPLUS_COSIM_URL') || (LIVE_BINDING !== V1 && 'the worker binding declares no reheat, pump or boiler control') }, async () => {
  const r = await runLoop({ cosimUrl: String(LIVE), steps: WATER, bindingFile: V1 });
  assert.equal(r.info.engine, 'energyplus');
  assertReheatDrivesPlant(r);
});
