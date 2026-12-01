// Optimal start: the obc-generated LBNL CDL OptimalStart block against the LBNL Dymola reference results, the
// replay engine, and the hook's safety model (scope, functional-test pre-emption, watchdog, clamps, dry run, priority).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GEN = path.join(ROOT, 'generated', 'obc');
const Engine = require('../hooks/lib/apps/optimal-start/engine.js');
const { occupancy } = require('../hooks/lib/apps/optimal-start/occupancy.js');
const { runOptimalStart, policyOf, releaseAll, sampleZones, OA_ROLE } = require('../hooks/lib/apps/optimal-start/supervisor.js');
const Scope = require('../hooks/lib/core/scope.js');
const Timetable = require('../static/timetable.js');
const { writeState } = require('../hooks/lib/core/persist.js');
const REF = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'optimal-start-lbnl-reference.json'), 'utf8'));

function loadBlock() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  return { clock: require(path.join(GEN, 'TimeManager.js')), factory: require(path.join(GEN, Engine.BLOCK)) };
}

/**
 * Closed-loop replica of the LBNL validation models (Buildings.Controls.OBC.Utilities.Validation.OptimalStart*):
 * a one-node room (k, UA, Q), a CDL PI (k = 1, Ti, output 0..1, Ni 0.9 anti-windup) tracking the occupied setpoint, the
 * unoccupied setback, or the setpoint the block's optOn brings forward; occupancy 07:00 to 19:00 every day. The block
 * is stepped every `dt` seconds, the room 20 times per second. K and seconds.
 */
function closedLoop(name, mode, dt) {
  const c = REF.cases[name];
  const heat = mode === 'heat';
  const cfg = heat
    ? { kp: 1, Ti: 1.5, sign: 1, Q: 500, TRoo0: 294.15, k: 0.000005, UA: 10, TOut: (t) => 283.15 + 10 * Math.sin(2 * Math.PI * (t + 172800) / 86400 + Math.PI), setpoint: (occ, on) => (occ ? 294.15 : 288.15) + (on ? 6 : 0) }
    : { kp: 1, Ti: 1, sign: -1, Q: -2000, TRoo0: 297.15, k: 0.0000005, UA: 100, TOut: (t) => 301.15 + 5 * Math.sin(2 * Math.PI * (t - (name.includes('Negative') ? -691200 : 0)) / 86400), setpoint: (occ, on) => (occ ? 297.15 : 303.15) + (on ? -6 : 0) };
  const { clock, factory } = loadBlock();
  clock.reset(c.t0);
  const block = factory({ computeHeating: heat, computeCooling: !heat });
  const P = 86400;
  const occ = [7 * 3600, 19 * 3600];
  const N = c.tOpt.length;
  const grid = Array.from({ length: N }, (_, i) => c.t0 + (c.t1 - c.t0) * i / (N - 1));
  let TRoo = cfg.TRoo0;
  let I = 0;
  let gi = 0;
  const rows = [];
  const sub = dt * 20;
  for (let t = c.t0; t <= c.t1 + 1e-6; t += dt) {
    const s = ((t % P) + P) % P;
    const occupied = s >= occ[0] && s < occ[1];
    const tNexOcc = s < occ[0] ? occ[0] - s : occ[0] + P - s;
    const r = block({ tNexOcc, TZon: TRoo, TSetZonHea: 294.15, TSetZonCoo: 297.15 });
    const sp = cfg.setpoint(occupied, r.optOn);
    while (gi < N && grid[gi] <= t + 1e-6) { rows.push({ tOpt: r.tOpt, optOn: r.optOn ? 1 : 0 }); gi += 1; }
    const h = dt / sub;
    for (let j = 0; j < sub; j += 1) {
      const e = cfg.sign * (sp - TRoo);
      const yUn = cfg.kp * (e + I / cfg.Ti);
      const y = Math.max(0, Math.min(1, yUn));
      I += h * (e + (y - yUn) / (cfg.kp * 0.9));
      TRoo += cfg.k * h * (cfg.UA * (cfg.TOut(t) - TRoo) + cfg.Q * y);
    }
    clock.advance(dt);
  }
  let tOk = 0;
  let onOk = 0;
  let worst = 0;
  rows.forEach((r, i) => {
    const err = Math.abs(r.tOpt - c.tOpt[i]);
    if (err <= Math.max(dt, 0.02 * Math.abs(c.tOpt[i]))) tOk += 1;
    if (r.optOn === c.optOn[i]) onOk += 1;
    worst = Math.max(worst, err / Math.max(1, Math.abs(c.tOpt[i])));
  });
  return { N, tOk, onOk, worst, learned: [...new Set(rows.map((r) => Math.round(r.tOpt)))].filter((v) => v > 0 && v < 10800) };
}

for (const [name, mode] of [['OptimalStartHeating', 'heat'], ['OptimalStartCoolingPositiveStartTime', 'cool'], ['OptimalStartCoolingNegativeStartTime', 'cool']]) {
  test(`generated OptimalStart matches the LBNL reference: ${name}, 1 s and the hook's 60 s step`, () => {
    const fine = closedLoop(name, mode, 1);
    assert.equal(fine.tOk, fine.N, `1 s: tOpt within max(1 s, 2 %) at ${fine.tOk}/${fine.N}`);
    assert.equal(fine.onOk, fine.N, `1 s: optOn at ${fine.onOk}/${fine.N}`);
    assert.ok(fine.learned.length >= 2, `learns more than one start time (${fine.learned})`);
    const hook = closedLoop(name, mode, 60);
    assert.ok(hook.tOk >= hook.N - 1, `60 s: tOpt within max(60 s, 2 %) at ${hook.tOk}/${hook.N}`);
    assert.ok(hook.onOk >= hook.N - 1, `60 s: optOn at ${hook.onOk}/${hook.N}`);
    assert.ok(hook.worst < 0.02, `60 s: worst tOpt error ${(hook.worst * 100).toFixed(2)} %`);
  });
}

test('optimal start engine: replaying the stored samples gives the running block\'s outputs', () => {
  const history = [];
  for (let t = 0; t <= 3 * 86400; t += 60) {
    const s = t % 86400;
    const tNexOcc = s < 25200 ? 25200 - s : 25200 + 86400 - s;
    const occ = s >= 25200 && s < 68400;
    // Zone drifts to 16 degC overnight and recovers to 21 at 1 K per 10 min once the block starts the system.
    const prev = history.length ? history[history.length - 1].hT : 21;
    history.push({ t, tNexOcc, hT: occ ? 21 : Math.max(16, prev - 0.01), hSp: 21, cT: 22, cSp: 24 });
  }
  const { clock, factory } = loadBlock();
  clock.reset(0);
  const hea = factory({ computeHeating: true, computeCooling: false });
  let live = null;
  for (let i = 0; i < history.length; i += 1) {
    if (i) clock.advance(60);
    const s = history[i];
    live = hea({ tNexOcc: s.tNexOcc, TZon: s.hT + 273.15, TSetZonHea: s.hSp + 273.15, TSetZonCoo: s.cSp + 273.15 });
  }
  const r = Engine.replay(history);
  assert.equal(r.heating.optOn, live.optOn);
  assert.equal(r.heating.tOpt, Math.round(live.tOpt * 10) / 10);
  assert.equal(r.cooling.optOn, false, 'cooling: zone below its cooling setpoint never starts early');
  assert.equal(Engine.trimHistory(history, 3 * 86400, 1).length, 2 * 1440 + 1, 'keeps nDay + 1 days');
  assert.deepEqual(Engine.replay([]), { optOn: false, tOpt: null, heating: null, cooling: null });
});

const weekdays = (start, end) => Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].map((d) => [d, [{ time: start, value: true }, { time: end, value: false }]]));
const SCHEDULE = Timetable.normalizeSchedule({ uuid: 'sched-1', name: 'occupancy', defaultValue: false, weeklySchedule: weekdays('07:00', '19:00') });

test('occupancy: time to the next start keeps counting during the occupied period; weekend and horizon', () => {
  const mon = Date.parse('2026-07-06T05:30:00Z');
  assert.deepEqual(occupancy(SCHEDULE, mon, 'UTC').tNexOcc, 5400);
  const during = occupancy(SCHEDULE, Date.parse('2026-07-06T12:00:00Z'), 'UTC');
  assert.equal(during.occupied, true);
  assert.equal(during.tNexOcc, 19 * 3600, 'to Tuesday 07:00');
  assert.equal(occupancy(SCHEDULE, Date.parse('2026-07-10T20:00:00Z'), 'UTC').tNexOcc, 59 * 3600, 'Friday evening to Monday');
  assert.equal(occupancy(SCHEDULE, Date.parse('2026-07-06T05:30:00Z'), 'America/Chicago').tNexOcc, 6.5 * 3600, 'schedule read in its own timezone (00:30 CDT to 07:00)');
  const never = Timetable.normalizeSchedule({ defaultValue: false, weeklySchedule: {} });
  assert.equal(occupancy(never, mon, 'UTC').tNexOcc, 3 * 86400);
});

const L = 'hpl:bacnet:1';
const P = (uuid) => ({ uuid, layer: L });
const MON_0500 = Date.parse('2026-07-06T05:00:00Z');
const H = 3600000;

function siteConfig(os = {}, extra = {}) {
  return {
    version: 1,
    dry_run: false,
    write: { backend: 'nf_command', bacnet_priority: 8 },
    optimization: {
      optimal_start: {
        schedule_uuid: 'sched-1', timezone: 'UTC', occupied_heating_setpoint_c: 21, occupied_cooling_setpoint_c: 24,
        outputs: [{ equipment: 'ahu-1', role: 'supply_fan_command' }], priority: 13, dry_run: false, zone_sample_fraction: 1, ...os,
      },
    },
    equipment: [
      { id: 'ahu-1', type: 'ahu', serves: ['vav-1', 'vav-2'], points: { supply_fan_command: P('fan-cmd'), supply_fan_operating_status: P('fan') } },
      { id: 'vav-1', type: 'vav', points: { zone_air_temperature: P('z1') } },
      { id: 'vav-2', type: 'vav', points: { zone_air_temperature: P('z2'), zone_heating_air_temperature_setpoint: P('h2'), zone_cooling_air_temperature_setpoint: P('c2') } },
    ],
    ...extra,
  };
}

function scopeOn(config, ids = ['ahu-1', 'vav-1', 'vav-2']) {
  return Scope.setFlags(Scope.emptyScope(), ids.map((id) => ({ id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date(MON_0500).toISOString());
}

function fakeNf(values) {
  const nf = { values: { ...values }, ts: {}, commands: [], nextId: 1, writes: [], cancelled: [], reads: [], now: MON_0500, schedules: 0 };
  nf.client = {
    async readPoints(refs) {
      nf.reads.push(refs.map((r) => r.uuid));
      return { results: refs.map((r) => ({ point: r, scalar: nf.values[r.uuid] === undefined ? '' : String(nf.values[r.uuid]), ts: new Date(nf.ts[r.uuid] ?? nf.now).toISOString() })) };
    },
    async getSchedule(uuid) { nf.schedules += 1; if (nf.scheduleDown) throw new Error('down'); return { uuid, defaultValue: false, weeklySchedule: weekdays('07:00', '19:00') }; },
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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'optstart-'));
const cold = { z1: 16, z2: 17, h2: 21.5, c2: 24 };

/** Run the hook once a minute from `fromMs` to `toMs`, the zone temperatures given by `temps(ms)`. */
async function drive(nf, root, config, scope, fromMs, toMs, temps, extra = {}) {
  const out = [];
  for (let ms = fromMs; ms <= toMs; ms += 60000) {
    nf.now = ms;
    Object.assign(nf.values, temps(ms));
    out.push(await runOptimalStart({ client: nf.client, root, config, scope, nowMs: ms, ftActive: false, servicePriority: 13, ...extra }));
  }
  return out;
}

test('optimal start: scope off by default reads and writes nothing', async () => {
  const nf = fakeNf(cold);
  const st = await runOptimalStart({ client: nf.client, root: tmp(), config: siteConfig(), scope: Scope.emptyScope(), nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].action, 'release');
  assert.equal(st.ahus[0].reason, 'out_of_scope');
  assert.equal(nf.reads.length, 0);
  assert.equal(nf.writes.length, 0);
});

test('optimal start: only in-scope zones under an in-scope air handler are read (parent gating)', async () => {
  const config = siteConfig();
  const nf = fakeNf(cold);
  await runOptimalStart({ client: nf.client, root: tmp(), config, scope: scopeOn(config, ['ahu-1', 'vav-2']), nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.deepEqual(nf.reads[0].sort(), ['c2', 'h2', 'z2']);
  const nf2 = fakeNf(cold);
  const st = await runOptimalStart({ client: nf2.client, root: tmp(), config, scope: scopeOn(config, ['vav-1', 'vav-2']), nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].reason, 'out_of_scope', 'zones enabled under a disabled air handler stay out');
  assert.equal(nf2.reads.length, 0);
});

test('optimal start: starts the fan before occupancy, holds it, releases at occupancy; setpoint sources labelled', async () => {
  const config = siteConfig();
  const nf = fakeNf(cold);
  const root = tmp();
  const runs = await drive(nf, root, config, scopeOn(config), MON_0500 - 3 * H, MON_0500 + 2 * H + 60000, () => ({}));
  const firstOn = runs.findIndex((r) => r.ahus[0].action === 'write');
  assert.ok(firstOn > 0, 'starts at some point before occupancy');
  const at = runs[firstOn].ahus[0];
  assert.ok(at.tNexOcc <= 10800 && at.tNexOcc > 0, `start inside tOptMax (${at.tNexOcc} s before occupancy)`);
  assert.equal(at.optOn, true);
  assert.equal(at.critical.heating.zone, 'vav-1', 'largest heating deficit: 21 - 16 (config setpoint) over 21.5 - 17 (point)');
  assert.equal(at.critical.heating.setpoint_source, 'site_config');
  assert.equal(nf.writes[0].writes[0].point.uuid, 'fan-cmd');
  assert.equal(nf.writes[0].writes[0].value.real, 1);
  assert.equal(nf.writes[0].writes[0].priority, 13);
  assert.equal(nf.writes.length, 1, 'held, not rewritten, while the start lasts');
  const occ = runs[runs.length - 1].ahus[0];
  assert.equal(occ.occupied, true);
  assert.equal(occ.reason, 'occupied');
  assert.equal(nf.commands.length, 0, 'command cancelled at occupancy');
  assert.ok(nf.cancelled.length >= 1);
});

// The block takes its start time when the next occupancy comes within tOptMax, so each drive starts before that.
test('optimal start: a functional test pre-empts; stale zones trip the watchdog; a missing schedule releases', async () => {
  const config = siteConfig();
  const scope = scopeOn(config);
  const nf = fakeNf(cold);
  const root = tmp();
  await drive(nf, root, config, scope, MON_0500 - 3 * H, MON_0500 - 30 * 60000, () => ({}));
  assert.equal(nf.commands.length, 1, 'holding a start');
  writeState(root, { state: { phase: 'STEP' } });
  const ft = await runOptimalStart({ client: nf.client, root, config, scope, nowMs: MON_0500 - 29 * 60000, servicePriority: 13 });
  assert.equal(ft.ahus[0].reason, 'functional_test_active');
  assert.equal(nf.commands.length, 0);
  writeState(root, { state: { phase: 'COMPLETE' } });
  const old = MON_0500 - 3 * H;
  nf.ts = { z1: old, z2: old, h2: old, c2: old };
  const stale = await runOptimalStart({ client: nf.client, root, config, scope, nowMs: MON_0500 - 28 * 60000, ftActive: false, servicePriority: 13 });
  assert.equal(stale.ahus[0].reason, 'watchdog:zone_air_temperature');
  assert.equal(nf.writes.length, 1, 'nothing written on stale data');
  nf.scheduleDown = true;
  const down = await runOptimalStart({ client: nf.client, root: tmp(), config, scope, nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.match(down.ahus[0].reason, /^schedule_unavailable/);
  const none = await runOptimalStart({ client: fakeNf(cold).client, root: tmp(), config: siteConfig({ schedule_uuid: undefined }), scope, nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.equal(none.ahus[0].reason, 'no_schedule');
});

test('optimal start: dry run by default, allow-list, tOptMax clamp, priority gate, releaseAll', async () => {
  const scope = scopeOn(siteConfig());
  const dry = siteConfig({ dry_run: undefined });
  const nf = fakeNf(cold);
  const runs = await drive(nf, tmp(), dry, scope, MON_0500 - 3 * H, MON_0500 - 30 * 60000, () => ({}));
  assert.ok(runs.some((r) => r.ahus[0].action === 'dry_run' && r.ahus[0].writes[0].kind === 'would_write'));
  assert.equal(nf.writes.length, 0);
  assert.ok(policyOf(siteConfig()).dryRun === false && policyOf({ dry_run: true, optimization: { optimal_start: { dry_run: false } } }).dryRun === true);

  const nf2 = fakeNf(cold);
  const listed = await drive(nf2, tmp(), siteConfig({ outputs: [{ equipment: 'ahu-2', role: 'supply_fan_command' }] }), scope, MON_0500 - 3 * H, MON_0500 - 30 * 60000, () => ({}));
  assert.ok(listed.some((r) => r.ahus[0].reason === 'no_allowed_outputs'));
  assert.equal(nf2.writes.length, 0);

  // tOptMax 20 min: the block may want an earlier start, the hook never holds one earlier than that.
  const nf3 = fakeNf(cold);
  const clamp = await drive(nf3, tmp(), siteConfig({ t_opt_max_s: 1200 }), scope, MON_0500 - 3 * H, MON_0500 + 2 * H - 60000, () => ({}));
  const first = clamp.find((r) => r.ahus[0].action === 'write');
  assert.ok(first && first.ahus[0].tNexOcc <= 1200, `first write ${first && first.ahus[0].tNexOcc} s before occupancy`);
  assert.ok(clamp.every((r) => r.ahus[0].action !== 'write' || r.ahus[0].tNexOcc <= 1200));

  const nf4 = fakeNf(cold);
  const gate = await drive(nf4, tmp(), siteConfig({ priority: 8 }), scope, MON_0500 - 3 * H, MON_0500 - 30 * 60000, () => ({}));
  assert.ok(gate.some((r) => /priority/.test(r.ahus[0].reason)), gate.map((r) => r.ahus[0].reason).join(','));
  assert.equal(nf4.writes.length, 0);

  const nf5 = fakeNf(cold);
  nf5.commands.push({ id: 90, name: 'optstart-ahu-1' }, { id: 91, name: 'g36-ahu-1' });
  assert.deepEqual((await releaseAll(nf5.client)).cancelled, ['optstart-ahu-1']);
  assert.deepEqual(nf5.commands.map((c) => c.name), ['g36-ahu-1']);
});

test('optimal start: a warm building inside its setpoints is not started early', async () => {
  const config = siteConfig();
  const nf = fakeNf({ z1: 22, z2: 22, h2: 21, c2: 24 });
  const runs = await drive(nf, tmp(), config, scopeOn(config), MON_0500 - 3 * H, MON_0500 + 2 * H - 60000, () => ({}));
  assert.ok(runs.every((r) => r.ahus[0].action !== 'write'), runs.map((r) => r.ahus[0].reason).filter((x, i, a) => a.indexOf(x) === i).join(','));
  assert.equal(nf.writes.length, 0);
});

test('optimal start: critical zones from a random 30 % of the zones, the same all day, drawn again the next day', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => `vav-${i + 1}`);
  const a = sampleZones(ids, 0.3, 'ahu-1|2026-07-06');
  assert.equal(a.length, 3);
  assert.ok(a.every((z) => ids.includes(z)));
  assert.deepEqual(sampleZones([...ids].reverse(), 0.3, 'ahu-1|2026-07-06'), a, 'same seed, same zones whatever the order');
  const days = new Set(Array.from({ length: 10 }, (_, d) => sampleZones(ids, 0.3, `ahu-1|2026-07-${10 + d}`).join(',')));
  assert.ok(days.size > 1, 'a different draw on other days');
  assert.equal(sampleZones(['vav-1', 'vav-2'], 0.3, 'x').length, 1, 'at least one zone');
  assert.equal(sampleZones(ids, 1, 'x').length, 10);
  // In the hook: the default (no zone_sample_fraction) reads 1 of the 2 zones, and the status names it.
  const config = siteConfig({ zone_sample_fraction: undefined });
  assert.equal(policyOf(config).zoneSample, 0.3);
  const nf = fakeNf(cold);
  const st = await runOptimalStart({ client: nf.client, root: tmp(), config, scope: scopeOn(config), nowMs: MON_0500, ftActive: false, servicePriority: 13 });
  assert.equal(st.ahus[0].zones.in_scope, 2);
  assert.equal(st.ahus[0].zones.sampled.length, 1);
  assert.equal(st.ahus[0].zones.sample_day, '2026-07-06');
  const zoneOf = { 'vav-1': ['z1'], 'vav-2': ['c2', 'h2', 'z2'] };
  assert.deepEqual(nf.reads[0].sort(), zoneOf[st.ahus[0].zones.sampled[0]], 'only the sampled zone is read');
});

test('optimal start: outdoor air damper held at 0 % while unoccupied (start included), released at occupancy', async () => {
  const outputs = [{ equipment: 'ahu-1', role: 'supply_fan_command' }, { equipment: 'ahu-1', role: OA_ROLE, on: 0.7 }];
  const config = siteConfig({ outputs });
  config.equipment[0].points[OA_ROLE] = P('oa-cmd');
  const nf = fakeNf(cold);
  const runs = await drive(nf, tmp(), config, scopeOn(config), MON_0500 - 5 * H, MON_0500 + 2 * H + 60000, () => ({}));
  const first = runs[0].ahus[0];
  assert.equal(first.mode, 'unoccupied_recirculation', 'beyond tOptMax: recirculation only, no start');
  assert.deepEqual(nf.writes[0].writes.map((w) => [w.point.uuid, w.value.real]), [['oa-cmd', 0]], 'damper 0 %, the configured on value ignored');
  const startAt = runs.findIndex((r) => r.ahus[0].mode === 'start');
  assert.ok(startAt > 0, 'the start comes later');
  assert.equal(runs[startAt].ahus[0].optOn, true);
  assert.deepEqual(nf.writes[1].writes.map((w) => [w.point.uuid, w.value.real]), [['fan-cmd', 1]], 'the fan joins the same command; the damper is not rewritten');
  assert.equal(nf.writes[1].command_id, nf.writes[0].command_id);
  assert.equal(nf.writes.length, 2);
  assert.ok(runs.slice(0, startAt).every((r) => r.ahus[0].writes.every((w) => w.role === OA_ROLE)), 'no fan before the start');
  const occ = runs[runs.length - 1].ahus[0];
  assert.equal(occ.reason, 'occupied');
  assert.equal(nf.commands.length, 0, 'damper and fan released together at occupancy');
  // Not allow-listed: the damper is never touched.
  const nf2 = fakeNf(cold);
  const plain = siteConfig();
  plain.equipment[0].points[OA_ROLE] = P('oa-cmd');
  await drive(nf2, tmp(), plain, scopeOn(plain), MON_0500 - 5 * H, MON_0500 - 30 * 60000, () => ({}));
  assert.ok(nf2.writes.every((w) => w.writes.every((x) => x.point.uuid !== 'oa-cmd')));
});
