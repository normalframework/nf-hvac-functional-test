#!/usr/bin/env node
// Closed-loop run of the airside hook against a BOPTEST test case, fast-forward, no NF: the same supervisor code the
// hook runs (hooks/lib/apps/airside-g36/supervisor.js) reads the model's points through a stand-in for NF, its writes
// become held BOPTEST inputs, and each minute advances the model 60 s with those inputs. The building comes from a
// model configuration (sim-device/boptest/models/*.json); the hook source is the same for every model.
//
//   node scripts/boptest-closed-loop.mjs --url http://127.0.0.1:18080 \
//     --model sim-device/boptest/models/boptest_multizone_office_complex_air.json --engine cdl --minutes 480 --out run.json
// Add --release-probe 1 to run one bounded probe advance before the separate deactivation/release advance.
//
// Every recorded number says where it came from: model_state (a BOPTEST measurement), model_input_echo (the input
// value the model reports it used), derived (declared in the model configuration) or supervisor (computed by the hook).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Scope = require('../hooks/lib/core/scope.js');
const { runAirside, STATE_FILE } = require('../hooks/lib/apps/airside-g36/supervisor.js');
const { BoptestBackend, uuidOf } = require('../sim-device/boptest/boptest_backend.js');
import { planReleaseProbe } from './lib/boptest-release-probe.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), /** @type {[string, string][]} */ ([])));
const url = args.url || 'http://127.0.0.1:18080';
const engine = /** @type {'js'|'cdl'} */ (args.engine || 'cdl');
const minutes = Number(args.minutes || 120);
const model = JSON.parse(fs.readFileSync(args.model, 'utf8'));
// Optional start-time override (seconds of the model year), for example to begin before occupancy.
if (args['start-time']) model.start_time_s = Number(args['start-time']);
const out = args.out || `boptest-${model.model_id}-${engine}.json`;
const realtime = args.realtime === '1' || args.realtime === 'true';
const YEAR0 = Date.UTC(2026, 0, 1);

// Site config from the model configuration: the same shape the sim site config builder produces for NF points.
const equipment = model.equipment.map((/** @type {any} */ e) => ({
  id: e.id, ref: e.id, type: e.type, ...(e.serves ? { serves: e.serves } : {}),
  points: Object.fromEntries(Object.entries(e.points).map(([role, p]) => [role, { uuid: uuidOf(e.id, role), layer: 'boptest', ...(/** @type {any} */ (p).write ? { writable: true } : {}) }])),
}));
const ahus = equipment.filter((/** @type {any} */ e) => e.type === 'ahu');
const config = {
  version: 1, dry_run: false, equipment,
  limits: { max_total_minutes: 150, max_tick_gap_s: 90, max_comm_failures: 3, max_boxes_overridden: 36, max_sample_age_s: 180 },
  optimization: {
    airside: {
      outputs: ahus.flatMap((/** @type {any} */ a) => [
        { equipment: a.id, role: 'discharge_air_static_pressure_setpoint', min: 25, max: 400 },
        { equipment: a.id, role: 'discharge_air_temperature_setpoint', min: 12, max: 18 },
      ]),
      priority: 13, dry_run: false,
    },
  },
};
const ids = equipment.map((/** @type {any} */ e) => e.id);
const scope = Scope.setFlags(Scope.emptyScope(), ids.map((/** @type {string} */ id) => ({ id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date().toISOString());
for (const e of equipment) if (e.ref && scope.items[e.id]) scope.items[e.ref] = scope.items[e.id];

const timeoutMs = Number(args['timeout-ms'] || 60000);
const rangePolicy = args['range-policy'] || process.env.NFFT_BOPTEST_RANGE_POLICY || 'strict';
if (!['strict', 'intersect_declared_limits'].includes(rangePolicy)) throw new Error('--range-policy must be strict or intersect_declared_limits');
for (const key of ['model-hash', 'controller-hash']) {
  if (args[key] && !/^[0-9a-f]{64}$/.test(args[key])) throw new Error(`--${key} must be a lowercase SHA-256 digest from the external artifact manifest`);
}
const backend = new BoptestBackend({
  baseUrl: url, model, timeoutMs,
  initTimeoutMs: Number(args['initialize-timeout-ms'] || 900000),
  rangePolicy,
});
const simMs = () => YEAR0 + Number(backend.simTime) * 1000;
const commands = /** @type {{ id: string, name: string }[]} */ ([]);
let nextId = 1;
const nf = {
  async readPoints(/** @type {any[]} */ refs) {
    const vals = backend.last ? backend.last.values : new Map();
    return { results: refs.map((r) => { const v = vals.get(r.uuid); return { point: r, scalar: v && v.value !== null ? String(v.value) : '', ts: new Date(simMs()).toISOString() }; }) };
  },
  async listCommands() { return { commands: commands.map((c) => ({ ...c })) }; },
  async startCommand(/** @type {any} */ s) { const c = { id: String(nextId++), name: s.name }; commands.push(c); return { id: c.id }; },
  async extendCommand() { return {}; },
  async cancelCommand(/** @type {string} */ id) {
    const i = commands.findIndex((c) => c.id === String(id));
    if (i >= 0) commands.splice(i, 1);
    backend.releaseAll();
    return {};
  },
  async writeInCommand(/** @type {any} */ spec) {
    for (const w of spec.writes) backend.hold(w.point.uuid, Number(w.value.real));
    return { errors: [] };
  },
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), `boptest-${engine}-`));
const t0 = Date.now();
const tStart = performance.now();
const session = await backend.start();
const startMs = performance.now() - tStart;
// Output limits are the site limits narrowed to the range the model declares for that input. BOPTEST clamps an
// out-of-range override silently; narrowing here makes the command the hook sends the one the plant applies.
/** @type {Record<string, { site: [number, number], model: [number|null, number|null], used: [number, number] }>} */
const outputLimits = {};
let failure = null;
try {
for (const o of config.optimization.airside.outputs) {
  const a = model.equipment.find((/** @type {any} */ e) => e.id === o.equipment);
  const p = a.points[o.role];
  const meta = backend.inputs && backend.inputs[p.write];
  const conv = (/** @type {any} */ x) => (x === null || x === undefined ? null : p.convert === 'K>degC' ? Number(x) - 273.15 : Number(x));
  const effective = backend.effectiveInputRanges.get(p.write);
  const mMin = effective ? conv(effective.effective.min) : meta ? conv(meta.Minimum) : null;
  const mMax = effective ? conv(effective.effective.max) : meta ? conv(meta.Maximum) : null;
  const site = /** @type {[number, number]} */ ([o.min, o.max]);
  if (rangePolicy === 'intersect_declared_limits') {
    if (mMin !== null && Number.isFinite(mMin)) o.min = Math.max(o.min, Math.round(mMin * 1000) / 1000);
    if (mMax !== null && Number.isFinite(mMax)) o.max = Math.min(o.max, Math.round(mMax * 1000) / 1000);
  } else if ((mMin !== null && o.min < mMin) || (mMax !== null && o.max > mMax)) {
    throw new Error(`site output range ${site.join('..')} exceeds strict declared/backend range ${[mMin, mMax].join('..')} for ${o.equipment}.${o.role}`);
  }
  if (o.min > o.max) throw new Error(`site and backend ranges do not overlap for ${o.equipment}.${o.role}`);
  outputLimits[`${o.equipment}.${o.role}`] = { site, effective: [mMin, mMax], used: [o.min, o.max], policy: rangePolicy };
}
} catch (e) {
  try { await backend.stop(); } catch (cleanup) { console.error('Cleanup failed:', cleanup); }
  throw e;
}
const val = (/** @type {string} */ eq, /** @type {string} */ role) => { const v = backend.last.values.get(uuidOf(eq, role)); return v ? v.value : null; };
const rows = [];
const commandReceipts = [];
try {
  for (let i = 0; i < minutes; i += 1) {
    const tHook = performance.now();
    const status = await runAirside({ client: nf, root, config, scope, engine, nowMs: simMs(), ftActive: false, servicePriority: 13, periodS: 60 });
    const hookMs = performance.now() - tHook;
    const st = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8'));
    const heldNow = Object.fromEntries([...backend.held.entries()]);
    const tPlant = performance.now();
    const step = await backend.advance();
    commandReceipts.push({ seq: step.seq, receipt: step.command_receipt });
    const plantMs = performance.now() - tPlant;
    // Optional 1x wall pacing: sleep out the remainder of the 60 s control interval (never claim accelerated == 1x).
    if (realtime) {
      const remain = 60000 - (hookMs + plantMs);
      if (remain > 0) await new Promise((r) => setTimeout(r, remain));
    }
    for (const a of status.ahus) {
      const hist = st.ahus && st.ahus[a.id] && st.ahus[a.id].history;
      rows.push({
        t: step.sim_time, seq: step.seq, ahu: a.id, action: a.action, reason: a.reason,
        req_pressure: a.requests.pressure, req_cooling: a.requests.cooling,
        sat_sp_supervisor: a.setpoints.satSp, dsp_sp_supervisor: a.setpoints.dspSp,
        dsp_sp_command: heldNow[uuidOf(a.id, 'discharge_air_static_pressure_setpoint')] ?? null,
        sat_sp_command: heldNow[uuidOf(a.id, 'discharge_air_temperature_setpoint')] ?? null,
        dsp_sp_model_echo: val(a.id, 'discharge_air_static_pressure_setpoint'),
        sat_sp_model_echo: val(a.id, 'discharge_air_temperature_setpoint'),
        dsp_model_pa: val(a.id, 'discharge_air_static_pressure'),
        dat_model_c: val(a.id, 'discharge_air_temperature'),
        oat_model_c: val(a.id, 'outdoor_air_intake_temperature'),
        fan_derived: val(a.id, 'supply_fan_operating_status'),
        sample: hist && hist.length ? hist[hist.length - 1] : null,
        hook_ms: Math.round(hookMs * 10) / 10, plant_ms: Math.round(plantMs * 10) / 10, step_ms: Math.round((hookMs + plantMs) * 10) / 10,
      });
    }
  }
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
}
// Optional release probe: move each active setpoint to a distinct interior value, then test relinquishment separately.
let releaseProbe = args['release-probe'] === '1'
  ? (failure ? { status: 'not_run', reason: 'main loop already failed' } : { status: 'pending' })
  : { status: 'not_requested' };
if (args['release-probe'] === '1' && !failure) {
  const { plan, skipped } = planReleaseProbe(Object.fromEntries(backend.held.entries()), backend.byUuid, outputLimits);
  if (!plan.length) releaseProbe = { status: 'not_run', reason: 'no active setpoint has a distinct effective interior target', skipped };
  else {
    try {
      for (const item of plan) backend.hold(item.uuid, item.target);
      const probe = await backend.advance();
      releaseProbe = {
        status: 'completed', requested: plan, skipped,
        seq: probe.seq, sim_time: probe.sim_time, sent: probe.sent, acknowledgement: probe.acknowledgement || null,
        command_receipt: probe.command_receipt || null,
        observations: Object.fromEntries(plan.map((item) => {
          const value = probe.observation.values.get(item.uuid);
          return [item.uuid, value ? { value: value.value, source: value.source || 'missing', quality: value.quality || 'unknown' } : null];
        })),
      };
    } catch (e) {
      releaseProbe = { status: 'failed', requested: plan, skipped, error: e instanceof Error ? e.message : String(e) };
      failure = [failure, `release probe failed: ${releaseProbe.error}`].filter(Boolean).join('; ');
    }
  }
}

// Release: send explicit deactivation and record its receipt and follow-up echo. An equal echo can coincide with native control.
const beforeRelease = Object.fromEntries([...backend.held.entries()]);
backend.releaseAll();
let release = null;
let releaseStep = null;
try {
  if (backend.state === 'running') {
    const r = await backend.advance();
    release = Object.fromEntries(Object.keys(beforeRelease).map((u) => [u, { held: beforeRelease[u], echo_after_release: r.observation.values.get(u) ? r.observation.values.get(u).value : null }]));
    releaseStep = { seq: r.seq, sim_time: r.sim_time, sent: r.sent || null,
      acknowledgement: r.acknowledgement || null, command_receipt: r.command_receipt || null };
  } else releaseStep = { status: 'not_attempted', backend_state: backend.state };
} catch (e) {
  failure = `release failed: ${e instanceof Error ? e.message : String(e)}`;
} finally {
  try { await backend.stop(); } catch (e) {
    failure = [failure, `stop failed: ${e instanceof Error ? e.message : String(e)}`].filter(Boolean).join('; ');
  }
}

const num = (/** @type {any[]} */ xs) => xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
const mean = (/** @type {any[]} */ xs) => { const n = num(xs); return n.length ? n.reduce((s, x) => s + x, 0) / n.length : null; };
const pct = (/** @type {any[]} */ xs, /** @type {number} */ p) => { const s = num(xs).sort((a, b) => a - b); return s.length ? s[Math.max(0, Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1))] : null; };
const perStep = [...new Map(rows.map((r) => [r.seq, r])).values()];
const lat = (/** @type {string} */ k) => { const xs = perStep.map((r) => r[k]); return { p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: pct(xs, 100), mean: mean(xs) }; };
// Command applied: the model's echo of a held set point equals the held value on the step it was sent.
const applied = rows.filter((r) => r.dsp_sp_command !== null);
const appliedOk = applied.filter((r) => r.dsp_sp_model_echo !== null && Math.abs(r.dsp_sp_model_echo - r.dsp_sp_command) < 1e-6).length;
const satApplied = rows.filter((r) => r.sat_sp_command !== null);
const satOk = satApplied.filter((r) => r.sat_sp_model_echo !== null && Math.abs(r.sat_sp_model_echo - r.sat_sp_command) < 1e-6).length;
const fanOnSteps = rows.filter((r) => r.fan_derived === 1).length;
const summary = {
  backend: 'boptest-direct', model_id: model.model_id, testcase: model.testcase, server_version: backend.serverVersion,
  range_policy: rangePolicy,
  artifact_identity: {
    model_hash: args['model-hash'] || null,
    controller_id: args['controller-id'] || null,
    controller_hash: args['controller-hash'] || null,
    identity_status: args['model-hash'] || args['controller-id'] || args['controller-hash'] ? 'configured_unverified' : 'not_provided',
  },
  engine, url_scope: 'localhost', minutes, steps_completed: perStep.length, failure,
  session: { ...session, start_ms: Math.round(startMs) }, wall_s: Math.round((Date.now() - t0) / 1000),
  air_handlers: ahus.length, terminals: equipment.length - ahus.length,
  writes: rows.filter((r) => r.action === 'write').length,
  actions: Object.fromEntries([...new Set(rows.map((r) => `${r.action}:${r.reason}`))].map((k) => [k, rows.filter((r) => `${r.action}:${r.reason}` === k).length])),
  start_time_s: model.start_time_s, output_limits: outputLimits, ahu_steps_fan_on: fanOnSteps,
  dsp_command_applied: { steps_with_hold: applied.length, echo_equals_hold: appliedOk },
  sat_command_applied: { steps_with_hold: satApplied.length, echo_equals_hold: satOk },
  command_receipts: commandReceipts,
  release_probe: releaseProbe, release, release_step: releaseStep,
  latency_ms: { hook: lat('hook_ms'), plant_step: lat('plant_ms'), closed_loop_step: lat('step_ms') },
  host: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, cpu_model: os.cpus()[0] && os.cpus()[0].model, node: process.version },
};
fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 1));
console.log(JSON.stringify(summary, null, 1));
process.exitCode = failure ? 1 : 0;
