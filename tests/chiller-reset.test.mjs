// Chilled water plant reset: the obc-generated LBNL CDL chain (PlantRequests -> ChilledWaterPlantReset ->
// ChilledWaterSupply) through the replay engine, and the hook's safety model (scope, plant type, functional-test
// pre-emption, pump watchdog, clamps, dry run, priority, command updates).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Engine = require('../hooks/lib/apps/chiller-plant/reset_engine.js');
const { runChillerPlantReset, policyOf, releaseAll, PARAM_KEYS } = require('../hooks/lib/apps/chiller-plant/reset_supervisor.js');
const Scope = require('../hooks/lib/core/scope.js');
const { writeState } = require('../hooks/lib/core/persist.js');
const SCHEMA = JSON.parse(fs.readFileSync(new URL('../schema/site-config.schema.json', import.meta.url), 'utf8'));

const cool = (tSup = 12.8, tSupSet = 12.8, uCoo = 0.5) => ({ tSup, tSupSet, uCoo });
const series = (n, f) => Array.from({ length: n }, (_, i) => ({ t: i * 60, pumps: [true], ...f(i) }));
const run = (h) => h.map((_, i) => Engine.replay(h.slice(0, i + 1)));

test('chiller reset: holds the initial reset for delTim plus one period, then trims 0.02 per period', () => {
  const out = run(series(45, () => ({ ahus: [cool()] })));
  const firstChange = out.findIndex((o) => o.reset !== 1);
  assert.equal(firstChange, (Engine.DEFAULTS.delTim + Engine.DEFAULTS.samplePeriod) / 60, 'first trim at delTim + samplePeriod');
  assert.equal(out[firstChange - 1].chwsSpC, 5.56);
  const steps = new Set();
  for (let i = 1; i < out.length; i += 1) {
    const d = Math.round((out[i].reset - out[i - 1].reset) * 1000) / 1000;
    if (d !== 0) steps.add(d);
  }
  assert.deepEqual([...steps], [-0.02]);
  for (const o of out) assert.equal(o.requests, 0);
});

test('chiller reset: supply temperature follows the reset (1 -> min, 0.5 -> max), dp stays at max above 0.5', () => {
  const d = Engine.DEFAULTS;
  for (const o of run(series(80, () => ({ ahus: [cool()] })))) {
    if (o.reset >= 0.5) {
      const expect = d.chwsMinC + (1 - o.reset) / 0.5 * (d.chwsMaxC - d.chwsMinC);
      assert.ok(Math.abs(o.chwsSpC - expect) < 1e-3, `${o.reset} -> ${o.chwsSpC} vs ${expect}`);
      assert.ok(Math.abs(o.dpSpPa - d.dpMaxPa) < 1);
    }
  }
});

test('chiller reset: warm supply air temperatures send requests and the reset climbs back; a full valve sends one', () => {
  const warm = (i) => i >= 60 && i < 130;
  const h = series(130, (i) => ({ ahus: [warm(i) ? cool(17, 12.8, 0.9) : cool(), warm(i) ? cool(17, 12.8, 1) : cool()] }));
  const out = run(h);
  assert.equal(out[59].requests, 0);
  assert.ok(out[70].requests >= 6, `two air handlers 4.2 K over set point: ${out[70].requests} requests`);
  const one = Engine.replay(series(5, () => ({ ahus: [cool(12.8, 12.8, 1)] })));
  assert.equal(one.requests, 1, 'valve at 100 % with the supply air at set point');
  assert.ok(out[129].reset > out[59].reset, `reset climbs back (${out[59].reset} -> ${out[129].reset})`);
  assert.ok(out[129].chwsSpC < out[59].chwsSpC);
});

test('chiller reset: with every pump off the reset is 0 and a pump start restarts the hold', () => {
  const h = series(60, (i) => ({ pumps: [i < 30 || i >= 50], ahus: [cool()] }));
  const hist = Engine.trimHistory(h);
  assert.equal(hist[0].t, 50 * 60, 'history starts at the last pump start');
  const off = Engine.replay(Engine.trimHistory(h.slice(0, 33)));
  assert.equal(off.reset, 0);
  const restarted = Engine.replay(hist);
  assert.equal(restarted.reset, 1, 'held at iniSet again for delTim + samplePeriod after the restart');
});

test('chiller reset: schema parameter bounds match the engine bounds', () => {
  const find = (o) => { if (!o || typeof o !== 'object') return null; if (o.chiller_plant_reset) return o.chiller_plant_reset; for (const v of Object.values(o)) { const r = find(v); if (r) return r; } return null; };
  const cpr = find(SCHEMA);
  for (const [k, e] of Object.entries(PARAM_KEYS)) {
    assert.ok(cpr.properties[k], k);
    assert.deepEqual([cpr.properties[k].minimum, cpr.properties[k].maximum], Engine.BOUNDS[e], k);
  }
});

// Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.Validation.PlantRequests, driven with the ramps of the
// LBNL validation model and compared with the Dymola reference results (tests/fixtures/plant-requests-lbnl-reference.txt,
// lbl-srg/modelica-buildings bdc6ba43168f05e0c0f1c524a303791ddc0515bc, BSD-3-Clause).
test('chiller reset: the generated PlantRequests block matches the LBNL reference', () => {
  const GEN = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'generated', 'obc');
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  const TM = require(path.join(GEN, 'TimeManager.js'));
  TM.reset(0);
  const make = require(path.join(GEN, 'Buildings/Controls/OBC/ASHRAE/G36/AHUs/MultiZone/VAV/SetPoints/PlantRequests.js'));
  const plaReq = make({});
  const plaReq1 = make({});
  const ramp = (height, offset, duration, start = 0) => (t) => offset + (t < start ? 0 : t >= start + duration ? height : height * (t - start) / duration);
  const supTem = ramp(8, 288.15, 3600), supTemSet = ramp(6, 287.65, 3600), cooCoi = ramp(-0.3, 0.96, 3600, 1000);
  const heaCoi = ramp(-0.3, 0.96, 3600, 1000), supTem1 = ramp(8, 285.15, 3600), supTemSet1 = ramp(15, 293.15, 3600);
  const ref = {};
  for (const l of fs.readFileSync(new URL('./fixtures/plant-requests-lbnl-reference.txt', import.meta.url), 'utf8').split('\n')) {
    const m = l.match(/^([A-Za-z][\w.[\]]*)=\[(.*)\]$/);
    if (m) ref[m[1]] = m[2].split(',').map(Number);
  }
  const keys = [['plaReq1.yChiWatResReq', 1, 'yChiWatResReq'], ['plaReq1.yChiPlaReq', 1, 'yChiPlaReq'], ['plaReq.yHotWatResReq', 0, 'yHotWatResReq'], ['plaReq.yHotWatPlaReq', 0, 'yHotWatPlaReq']];
  const N = ref['plaReq1.yChiWatResReq'].length;
  const grid = Array.from({ length: N }, (_, i) => (3600 * i) / (N - 1));
  const rows = [];
  let gi = 0;
  let prev = null;
  for (let t = 0; t <= 3600; t += 1) {
    const h = plaReq({ TAirSup: supTem1(t), TAirSupSet: supTemSet1(t), uCooCoiSet: 0, uHeaCoiSet: heaCoi(t) });
    const c = plaReq1({ TAirSup: supTem(t), TAirSupSet: supTemSet(t), uCooCoiSet: cooCoi(t), uHeaCoiSet: 0 });
    const now = [h, c];
    while (gi < N && grid[gi] <= t) { rows.push({ now, prev }); gi += 1; }
    prev = now;
    TM.advance(1);
  }
  // At an event instant (threshold crossing or delay on the 1 s grid) Dymola reports the value just before or after it.
  for (const [k, inst, out] of keys) {
    const ok = rows.filter((r, i) => r.now[inst][out] === ref[k][i] || (r.prev && r.prev[inst][out] === ref[k][i])).length;
    assert.equal(ok, N, `${k} ${ok}/${N}`);
  }
  assert.ok(new Set(ref['plaReq1.yChiWatResReq']).size > 1, 'the reference exercises more than one request level');
});

const L = 'hpl:bacnet:1';
const P = (uuid) => ({ uuid, layer: L });
const T0 = Date.UTC(2026, 6, 1, 12, 0, 0);

function siteConfig(cpr = {}) {
  return {
    version: 1,
    dry_run: false,
    write: { backend: 'nf_command', bacnet_priority: 8 },
    optimization: {
      chiller_plant_reset: {
        outputs: [{ equipment: 'chw', role: 'supply_chilled_water_temperature_setpoint', min: 6, max: 12 }],
        air_handlers: { chw: ['ahu-1', 'ahu-2'] },
        priority: 13,
        dry_run: false,
        ...cpr,
      },
    },
    equipment: [
      { id: 'chw', type: 'plant', points: { supply_chilled_water_temperature_setpoint: P('chws-sp'), chilled_water_pressure_delta_setpoint: P('dp-sp'), chilled_water_pump_operating_status: P('pump') } },
      { id: 'hw', type: 'plant', serves: ['vav-1'], points: { pump_operating_status: P('hw-pump') } },
      { id: 'ahu-1', type: 'ahu', serves: ['vav-1'], points: { discharge_air_temperature: P('dat1'), discharge_air_temperature_setpoint: P('sat1'), cooling_valve_position_command: P('vlv1') } },
      { id: 'ahu-2', type: 'ahu', points: { discharge_air_temperature: P('dat2'), discharge_air_temperature_setpoint: P('sat2') } },
      { id: 'vav-1', type: 'vav', points: {} },
    ],
  };
}

function scopeOn(config, ids = ['chw', 'ahu-1', 'ahu-2']) {
  return Scope.setFlags(Scope.emptyScope(), ids.map((id) => ({ id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date(T0).toISOString());
}

function fakeNf(values) {
  const nf = { values: { ...values }, ts: {}, commands: [], nextId: 1, writes: [], cancelled: [], reads: [], now: T0 };
  nf.client = {
    async readPoints(refs) {
      nf.reads.push(refs.map((r) => r.uuid));
      return { results: refs.map((r) => ({ point: r, scalar: nf.values[r.uuid] === undefined ? '' : String(nf.values[r.uuid]), ts: new Date(nf.ts[r.uuid] ?? nf.now).toISOString() })) };
    },
    async listCommands() { return { commands: nf.commands.map((c) => ({ id: String(c.id), name: c.name, activeWrites: [...(c.active || [])].map((uuid) => ({ point: { uuid } })) })) }; },
    async startCommand({ name }) { const c = { id: nf.nextId++, name }; nf.commands.push(c); return { id: String(c.id) }; },
    async extendCommand() { return {}; },
    async cancelCommand(id) { nf.cancelled.push(String(id)); nf.commands = nf.commands.filter((c) => String(c.id) !== String(id)); return {}; },
    async writeInCommand(spec) {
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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chwreset-'));
const normal = { pump: 1, dat1: 12.8, sat1: 12.8, vlv1: 50, dat2: 12.8, sat2: 12.8 };

async function drive(nf, root, config, scope, minutes, values = () => ({}), extra = {}) {
  const out = [];
  for (let m = 0; m < minutes; m += 1) {
    nf.now = T0 + m * 60000;
    Object.assign(nf.values, values(m));
    out.push(await runChillerPlantReset({ client: nf.client, root, config, scope, nowMs: nf.now, ftActive: false, servicePriority: 13, ...extra }));
  }
  return out;
}

test('chiller reset hook: scope off by default reads and writes nothing; a hot water plant is not a chilled water plant', async () => {
  const nf = fakeNf(normal);
  const st = await runChillerPlantReset({ client: nf.client, root: tmp(), config: siteConfig(), scope: Scope.emptyScope(), nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.deepEqual(st.plants.map((p) => p.id), ['chw'], 'only plants that bind a chilled water supply setpoint');
  assert.equal(st.plants[0].reason, 'out_of_scope');
  assert.equal(nf.reads.length, 0);
  assert.equal(nf.writes.length, 0);
});

test('chiller reset hook: holds 5.56 C, clamps to the allow-list (min 6), trims, writes once then updates in the same command', async () => {
  const config = siteConfig();
  const nf = fakeNf(normal);
  const runs = await drive(nf, tmp(), config, scopeOn(config), 40);
  const first = nf.writes[0].writes[0];
  assert.equal(first.point.uuid, 'chws-sp');
  assert.equal(first.value.real, 6, 'CDL 5.56 C clamped up to the allow-list min 6 C');
  assert.equal(first.priority, 13);
  assert.equal(nf.writes[0].cancel_on_conflict, true);
  assert.ok(nf.writes.slice(1).every((w) => w.cancel_on_conflict === false), 'later updates do not cancel on conflict');
  assert.equal(nf.commands.length, 1);
  assert.ok(nf.writes.every((w) => w.writes.every((x) => x.point.uuid !== 'dp-sp')), 'dp set point not allow-listed: never written');
  const last = runs[runs.length - 1].plants[0];
  assert.ok(last.setpoints.chwsSpC > 6, `trimmed up: ${last.setpoints.chwsSpC}`);
  assert.equal(last.request_source, 'air_handler_plant_requests');
  assert.equal(last.ahus[1].valve_bound, false, 'ahu-2 has no valve point; it counts as 0');
  assert.ok(runs.every((r) => r.plants[0].action === 'write'));
});

test('chiller reset hook: dry run by default, functional test pre-empts, pumps off and a stale pump release', async () => {
  const config = siteConfig({ dry_run: undefined });
  delete config.optimization.chiller_plant_reset.dry_run;
  const nf = fakeNf(normal);
  const st = await runChillerPlantReset({ client: nf.client, root: tmp(), config, scope: scopeOn(config), nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.equal(st.plants[0].action, 'dry_run');
  assert.equal(st.plants[0].writes[0].kind, 'would_write');
  assert.equal(nf.writes.length, 0);

  const live = siteConfig();
  const root = tmp();
  const nf2 = fakeNf(normal);
  await drive(nf2, root, live, scopeOn(live), 2);
  assert.equal(nf2.commands.length, 1);
  writeState(root, { state: { phase: 'STEP' } });
  const ft = await runChillerPlantReset({ client: nf2.client, root, config: live, scope: scopeOn(live), nowMs: T0 + 3 * 60000, servicePriority: 13 });
  assert.equal(ft.plants[0].reason, 'functional_test_active');
  assert.equal(nf2.commands.length, 0);
  writeState(root, { state: { phase: 'COMPLETE' } });
  await drive(nf2, root, live, scopeOn(live), 1);
  assert.equal(nf2.commands.length, 1);
  nf2.values.pump = 0;
  const off = await runChillerPlantReset({ client: nf2.client, root, config: live, scope: scopeOn(live), nowMs: T0 + 5 * 60000, ftActive: false, servicePriority: 13 });
  assert.equal(off.plants[0].reason, 'pumps_off');
  assert.equal(nf2.commands.length, 0);
  nf2.values.pump = 1;
  nf2.ts.pump = T0;
  const stale = await runChillerPlantReset({ client: nf2.client, root, config: live, scope: scopeOn(live), nowMs: T0 + 20 * 60000, ftActive: false, servicePriority: 13 });
  assert.equal(stale.plants[0].reason, 'watchdog:pump_status');
});

test('chiller reset hook: priority gate, out-of-scope air handler sends no requests, releaseAll', async () => {
  const config = siteConfig({ priority: 8 });
  const nf = fakeNf({ ...normal, dat2: 20 });
  const st = await runChillerPlantReset({ client: nf.client, root: tmp(), config, scope: scopeOn(config, ['chw', 'ahu-1']), nowMs: T0, ftActive: false, servicePriority: 13 });
  assert.notEqual(st.plants[0].action, 'write', 'priority 8 equals the functional test priority');
  assert.equal(st.plants[0].ahus[1].in_scope, false);
  const p = policyOf(siteConfig({ chws_min_c: 99, del_tim_s: 600 }));
  assert.equal(p.params.chwsMinC, Engine.DEFAULTS.chwsMinC, 'out-of-bounds parameter ignored');
  assert.equal(p.params.delTim, 600);
  const nf2 = fakeNf(normal);
  await drive(nf2, tmp(), siteConfig(), scopeOn(siteConfig()), 1);
  assert.deepEqual((await releaseAll(nf2.client)).cancelled, ['chwreset-chw']);
});