import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const simConfig = require('../hooks/lib/sim/sim_site_config.js');
const E = require('../hooks/lib/core/evidence.js');
const { validateSiteConfig } = require('../hooks/lib/core/config');
const { modelFromBindings } = require('../hooks/lib/apps/functional-test/runtime.js');
const { buildPlan } = require('../hooks/lib/apps/functional-test/airside/plan_airside.js');
const { runnableSteps } = require('../hooks/lib/core/sequence/runner.js');
const { evaluateInterlocks } = require('../hooks/lib/core/sequence/interlocks.js');
const { adminAction, createSession } = require('../hooks/lib/apps/functional-test/admin');
const { waterGaps } = require('../hooks/lib/core/model/water_roles.js');

const cat = sim.catalog(undefined, { layout: 'office' });
const fakeListing = () => ({ objects: cat.points.map((p, i) => ({ uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, props: [{ property: 'PROP_OBJECT_NAME', value: { characterString: p.name } }] })) });
const config = () => {
  const v = validateSiteConfig(simConfig.build(cat, fakeListing()).config);
  assert.ok(v.ok, JSON.stringify(v.errors));
  return v.config;
};
const water = (c, id) => ({ ...c, plan: { ...c.plan, steps: [{ step_id: id, enabled: true, hold_minutes: 10, settle_minutes: 5 }, { step_id: 'recovery', enabled: true, hold_minutes: 1, settle_minutes: 0 }] } });

test('waterside test points and the six appended boxes come after the original points, so device instances do not move', () => {
  const names = cat.points.map((p) => p.sourceId);
  const first = names.indexOf('hw-plant-1.pump-cmd');
  assert.equal(first, 302);
  assert.equal(names.length, 402);
  assert.ok(names.slice(first, first + 8).every((n) => n.startsWith('hw-plant-1.')));
  assert.deepEqual(names.slice(-38, -36), ['rtu-1.sim-engine', 'rtu-1.sim-clock'], 'engine points come before the zone cooling loop outputs');
  assert.ok(names.slice(-36).every((n) => n.endsWith('.clg-loop')), 'zone cooling loop outputs come last');
  const appended = names.slice(first + 8, -38);
  assert.deepEqual([...new Set(appended.map((n) => n.split('.')[0]))], ['vav-1-18', 'vav-2-14', 'vav-2-15', 'vav-2-16', 'vav-2-17', 'vav-2-18']);
});

test('the plant binds its waterside roles; one controller family binds reheat by fallback tags', () => {
  const c = config();
  const plant = c.equipment.find((e) => e.type === 'plant');
  for (const role of ['supply_hot_water_temperature', 'return_hot_water_temperature', 'hot_water_differential_pressure', 'hot_water_differential_pressure_setpoint', 'hot_water_pump_command', 'pump_operating_status', 'hot_water_pump_speed', 'hot_water_flow', 'boiler_enable_command', 'boiler_operating_status', 'boiler_firing_rate']) {
    assert.ok(plant.points[role], role);
  }
  assert.equal(plant.serves.length, 36);
  const boxes = c.equipment.filter((e) => e.type === 'vav');
  const fallback = boxes.filter((b) => b.points.terminal_unit_heating_valve_position_command && b.points.terminal_unit_heating_valve_position_command.bound_by === 'fallback_tags');
  assert.equal(fallback.length, 28);
  assert.ok(waterGaps().some((g) => g.role === 'hot_water_differential_pressure'));
});

test('waterside plan: pump, reheat stroke and boiler enable steps with per-box bindings', () => {
  const c = config();
  const pump = buildPlan(modelFromBindings(c), water(c, 'hw.pump_dp'));
  assert.equal(pump.kind, 'waterside');
  assert.ok(pump.ready);
  assert.deepEqual(pump.steps[0].writes.map((w) => w.role), ['hot_water_pump_command']);
  const rh = buildPlan(modelFromBindings(c), water(c, 'hw.reheat_max'));
  const step = runnableSteps(rh, water(c, 'hw.reheat_max')).find((s) => s.step_id === 'hw.reheat_max');
  assert.equal(step.writes.filter((w) => w.role === 'terminal_unit_heating_valve_position_command' && w.value === 100).length, 36);
  const by = {};
  for (const b of rh.capability.water.per_box) by[b.strategy] = (by[b.strategy] || 0) + 1;
  assert.deepEqual(by, { reheat_valve_fallback_tags: 28, reheat_valve: 8 });
  const blr = buildPlan(modelFromBindings(c), water(c, 'hw.boiler_enable'));
  assert.ok(blr.steps[0].writes.some((w) => w.role === 'boiler_enable_command' && w.value === 1));
  assert.ok(blr.interlocks.includes('hw_supply_high'));
  // The airside plan is unchanged by the plant.
  assert.equal(buildPlan(modelFromBindings(c), c).kind, 'airside');
});

test('hot-water loop physics: valves open, the pump holds DP at design flow, boxes heat; boiler follows enable', () => {
  let v = sim.initialValues(cat);
  for (let i = 0; i < 6; i += 1) v = sim.stepPhysics(v, cat);
  const base = v['hw-plant-1.pump-speed-fb'];
  for (const k of Object.keys(v)) if (k.endsWith('.rh-cmd')) v[k] = 100;
  for (let i = 0; i < 8; i += 1) v = sim.stepPhysics(v, cat);
  assert.ok(Math.abs(v['hw-plant-1.dp'] - 40) < 4, `dp ${v['hw-plant-1.dp']}`);
  assert.ok(v['hw-plant-1.pump-speed-fb'] > base + 15 && v['hw-plant-1.pump-speed-fb'] < 95);
  assert.ok(Math.abs(v['hw-plant-1.hw-flow'] / sim.OFFICE_PUMP.designFlowLs - 1) < 0.1, `flow ${v['hw-plant-1.hw-flow']}`);
  assert.ok(v['vav-1-01.dat'] - v['rtu-1.dat'] > 5);
  v['hw-plant-1.blr-en-cmd'] = 0;
  for (let i = 0; i < 8; i += 1) v = sim.stepPhysics(v, cat);
  assert.equal(v['hw-plant-1.blr-status'], 0);
  assert.ok(v['hw-plant-1.hws-t'] < 45);
  v['hw-plant-1.pump-cmd'] = 0;
  v = sim.stepPhysics(v, cat);
  assert.equal(v['hw-plant-1.hw-flow'], 0);
  assert.equal(v['hw-plant-1.pump-status'], 0);
});

test('waterside evidence checks pass on a healthy loop and catch a weak pump', () => {
  const rows = [0, 1, 2].map((i) => ({ t: i, v: {
    'p:pump_operating_status': 1, 'p:hot_water_differential_pressure': 40, 'p:hot_water_differential_pressure_setpoint': 40,
    'p:hot_water_pump_speed': 76, 'p:hot_water_flow': 0.88, 'p:supply_hot_water_temperature': 59, 'p:return_hot_water_temperature': 48,
    'a:discharge_air_temperature': 13.5, 'b1:discharge_air_temperature': 33, 'b2:discharge_air_temperature': 14,
  } }));
  const ctx = { plant: 'p', ahu: 'a', boxes: [{ id: 'b1', strategy: 'reheat_valve' }, { id: 'b2', strategy: null, reason: 'role_unbound' }], curve: sim.OFFICE_PUMP };
  const ok = E.waterChecks('hw.reheat_max', rows, ctx);
  assert.equal(E.verdict(ok.checks), 'pass', JSON.stringify(ok.checks));
  assert.ok(ok.operating_point.head_kpa > 0);
  const weak = E.waterChecks('hw.reheat_max', rows.map((r) => ({ ...r, v: { ...r.v, 'p:hot_water_differential_pressure': 25, 'p:hot_water_pump_speed': 100 } })), ctx);
  assert.equal(E.verdict(weak.checks), 'fail');
  assert.deepEqual(weak.checks.filter((c) => c.status === 'fail').map((c) => c.id).sort(), ['hw.dp', 'hw.headroom']);
});

test('hot-water interlocks trip on high supply temperature and differential pressure', () => {
  const cfg = { interlocks: { hot_water_supply_temperature_max_c: 90, hot_water_differential_pressure_max_pa: 250000 }, limits: { max_sample_age_s: 120 }, _interlockCodes: ['hw_supply_high', 'hw_dp_high'] };
  const mem = { outOfBandSince: null, staleStrikes: 0 };
  assert.equal(evaluateInterlocks(cfg, { supply_hot_water_temperature: { value: 95, age_s: 0 } }, mem, 0).trip, 'hw_supply_high');
  assert.equal(evaluateInterlocks(cfg, { hot_water_differential_pressure: { value: 300000, age_s: 0 } }, mem, 0).trip, 'hw_dp_high');
  assert.equal(evaluateInterlocks(cfg, { supply_hot_water_temperature: { value: 60, age_s: 0 } }, mem, 0).trip, null);
});

test('a waterside start waits for a completed airside run (test and balance order)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-order-'));
  const session = createSession();
  session.root = root;
  const refused = await adminAction(session, 'start', { test_id: 'hw.pump_dp', confirm_live: true });
  assert.equal(refused.code, 'airside_first');
  fs.mkdirSync(path.join(root, 'local', 'runs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'local', 'runs', 'r1.json'), JSON.stringify({ run_id: 'r1', reason: 'complete', ended_at: new Date().toISOString(), steps: [{ step_id: 'ahu.recirc', skipped: false }] }));
  const ok = await adminAction(session, 'start', { test_id: 'hw.pump_dp', confirm_live: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const air = await adminAction(createSession(), 'start', { test_id: 'ahu.recirc', confirm_live: true });
  assert.notEqual(air.code, 'airside_first');
});

test('abort from the admin hook reaches a run held by the tick hook through the shared state file', async () => {
  const fs2 = await import('node:fs');
  const os = await import('node:os');
  const path2 = await import('node:path');
  const { createSession: mk, adminAction: act, tick: tk } = require('../hooks/lib/apps/functional-test/admin');
  const root = fs2.mkdtempSync(path2.join(os.tmpdir(), 'nfft-abort-'));
  const runner = () => ({
    state: { phase: 'IDLE', stepIndex: -1, runId: '', needsAttention: false },
    manifest: { overrides: [], dry_run: false },
    attention: 0,
    vavReport: [],
    aborted: 0,
    async start(id) { this.state.phase = 'STEP'; this.state.runId = id; this.state.stepIndex = 0; },
    async abort() { this.aborted += 1; this.state.phase = 'ABORTED'; },
    async tick() {},
  });
  const tickSession = mk(); tickSession.root = root; tickSession.factory = async () => { tickSession.made = runner(); return tickSession.made; };
  const adminSession = mk(); adminSession.root = root;
  // A start still pending is cancelled before it writes anything.
  const cfg = JSON.parse(fs2.readFileSync('examples/site-config.example.json', 'utf8'));
  adminSession.options = { siteConfig: JSON.stringify(cfg) };
  assert.equal((await act(adminSession, 'start', { confirm_live: true, live: true, run_id: 'r0' })).code, 'scope_empty');
  const changes = cfg.equipment.map((/** @type {any} */ e) => ({ id: e.id, cls: 'functional_test', on: true }));
  assert.equal((await act(adminSession, 'scope', { op: 'set', changes })).ok, true);
  const started = await act(adminSession, 'start', { confirm_live: true, live: true, run_id: 'r1' });
  assert.equal(started.pending, true);
  const asked = await act(adminSession, 'abort');
  assert.equal(asked.abort_requested, true);
  await tk({ options: { enabled: true } }, tickSession);
  assert.equal(tickSession.made, undefined, 'the cancelled start never created a runner');
  assert.equal((await act(adminSession, 'status')).pending_start, false);
  // A run in progress is aborted by the tick that finds the request.
  await act(adminSession, 'start', { confirm_live: true, live: true, run_id: 'r2' });
  await tk({ options: { enabled: true } }, tickSession);
  assert.equal(tickSession.made.state.phase, 'STEP');
  await act(adminSession, 'abort');
  await tk({ options: { enabled: true } }, tickSession);
  assert.equal(tickSession.made.aborted, 1);
  assert.equal((await act(adminSession, 'status')).state, 'ABORTED');
  assert.equal((await act(adminSession, 'status')).abort_requested, false);
});
