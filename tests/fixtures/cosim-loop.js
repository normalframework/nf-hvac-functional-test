'use strict';
// Closed loop for co-sim tests: the plugin's own Runner (the functional-test hook logic) writes NF commands to a fake
// NF whose objects are the office simulator catalog; once per simulated minute the commanded points (active priority
// slots) go through the contract adapter to a co-sim service, the service steps one timestep, and its outputs become
// the sensor values the Runner reads next. The service is sim-device/fake-cosim.js in CI (NOT EnergyPlus) or a live
// EnergyPlus service named by NFFT_EPLUS_COSIM_URL.
//
// Evidence rules this loop enforces:
// - a sensor the plant did not report this step keeps no value: its fake NF sample timestamp is not refreshed (the
//   Runner sees it age) and the trend has no value for it;
// - only `ok` and `derived` points are scoring evidence; synthetic, held and command points are not;
// - the Runner waits for the plant's acknowledgement (target.applied) before settle and hold start, with a declared
//   timeout; the scoring window is [applied + settle, end of hold];
// - every minute is logged: requested commands -> accepted bindings -> applied step -> fresh observation, then the
//   verdict per step, the reset acknowledgement and the recovered condition.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFake } = require('./fake/server');
const { DeviceObject } = require('./fake/device');
const { VirtualClock } = require('./fake/clock');
const { NfClient } = require('../../hooks/lib/core/client');
const { Ledger } = require('../../hooks/lib/core/ledger');
const { buildPlan } = require('../../hooks/lib/apps/functional-test/airside/plan_airside');
const { Runner } = require('../../hooks/lib/core/sequence/runner');
const { validateSiteConfig } = require('../../hooks/lib/core/config');
const { modelFromBindings } = require('../../hooks/lib/apps/functional-test/runtime.js');
const E = require('../../hooks/lib/core/evidence.js');
const sim = require('../../hooks/lib/sim/sim.js');
const eplus = require('../../hooks/lib/sim/sim_eplus.js');
const office = require('../../hooks/lib/sim/sim_office.js');
const simConfig = require('../../hooks/lib/sim/sim_site_config.js');
const { CosimClient, stepCosimDetailed } = require('../../sim-device/cosim-client.js');

const LAYER = 'hpl:bacnet:1';
const TERMINAL = new Set(['COMPLETE', 'FAILED', 'ABORTED', 'NEEDS_ATTENTION']);

/**
 * @param {{ cosimUrl: string, steps: { step_id: string, hold_minutes: number, settle_minutes?: number }[], maxMinutes?: number,
 *   binding?: any, bindingFile?: string, applyTimeoutMinutes?: number, client?: any }} o
 */
async function runLoop(o) {
  const cat0 = sim.catalog(undefined, { layout: 'office' });
  const client = new CosimClient({ baseUrl: o.cosimUrl, binding: o.binding, bindingFile: o.bindingFile, pollMs: 0, ...(o.client || {}) });
  const adapter = client.adapter;
  // Points the plant serves under this binding; a sensor with no source on this plant is not bound in NF.
  const declared = new Set(adapter.binding.outputs.map((x) => `${x.equipment}|${x.role}`));
  const served = eplus.servedPoints(cat0, declared);
  const cat = { ...cat0, points: cat0.points.filter((p) => served.has(p.sourceId) || !eplus.bind(p.sourceId)) };
  const uuidOf = (/** @type {number} */ i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const listing = { objects: cat.points.map((p, i) => ({ uuid: uuidOf(i), props: [{ property: 'PROP_OBJECT_NAME', value: { characterString: p.name } }] })) };
  const built = simConfig.build(cat, listing, { priority: 8 }); // the fake NF's command priority
  const v = validateSiteConfig(built.config);
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  const config = { ...v.config, plan: { ...v.config.plan, steps: [...o.steps.map((s) => ({ ...s, enabled: true })), { step_id: 'recovery', enabled: true, hold_minutes: 1, settle_minutes: 0 }] } };
  const model = modelFromBindings(config);

  /** @type {Map<string, string>} uuid -> sourceId */
  const sourceOf = new Map(cat.points.map((p, i) => [uuidOf(i), p.sourceId]));
  /** @type {Map<string, string>} "configEquip|role" -> sourceId */
  const sidOf = new Map();
  /** @type {Map<string, string>} uuid -> "configEquip:role" */
  const keyOf = new Map();
  for (const e of config.equipment) {
    for (const [role, b] of Object.entries(e.points)) {
      const uuid = /** @type {any} */ (b).uuid;
      keyOf.set(uuid, `${e.id}:${role}`);
      const sid = sourceOf.get(uuid);
      if (sid) sidOf.set(`${e.id}|${role}`, sid);
    }
  }
  /** The plant's view of one NF command: the co-sim equipment and role behind the bound point. */
  const plantKey = (/** @type {string} */ equipmentId, /** @type {string} */ role) => {
    const sid = sidOf.get(`${equipmentId}|${role}`);
    const b = sid ? eplus.bind(sid) : null;
    return b ? { sid, equipment_id: b.equipment_id, role_id: b.role_id } : null;
  };
  /** @type {import('../../hooks/lib/apps/functional-test/airside/plan_airside').Downstream} */
  const downstream = {
    source: `${adapter.binding.binding_id} (${adapter.binding.contract})`,
    supports(equipmentId, role, value) {
      const k = plantKey(equipmentId, role);
      if (!k) return { ok: false, reason: `no_plant_point:${role}` };
      return adapter.supports(k.equipment_id, k.role_id, value);
    },
  };

  const info = await client.start();
  const capability = adapter.capabilityReport();
  const plan = buildPlan(model, config, { downstream });

  const clock = new VirtualClock(Date.parse('2026-07-21T18:00:00Z'));
  const fake = await createFake({ clock });
  // Sensor values start from the plant's first output; a point it did not report has no value, not a teaching value.
  // Held setpoints, design values and commands start at the catalog's values (labelled held/design/command).
  const init = sim.initialValues(cat);
  /** @type {Record<string, number>} */
  const start = {};
  for (const p of cat.points) {
    const b = eplus.bind(p.sourceId);
    if (!b || b.src === 'setpoint' || b.src === 'design' || b.src === 'command') if (init[p.sourceId] !== undefined) start[p.sourceId] = init[p.sourceId];
  }
  const first = await stepCosimDetailed(client, cat, start, []);
  let values = first.values;
  let quality = first.quality;
  const baseline = { ...values };
  /** @type {Map<string, { p: any, obj: any }>} */
  const objs = new Map();
  cat.points.forEach((p, i) => {
    const writable = /(^|,)writable(,|$)/.test(p.markers);
    const binary = p.objectType === 'OBJECT_BINARY_VALUE';
    const init = values[p.sourceId] ?? p.initial ?? 0;
    const obj = new DeviceObject({ uuid: uuidOf(i), layer: LAYER, type: writable ? (binary ? 'bo' : 'ao') : (binary ? 'bi' : 'ai'), relinquish: binary ? Boolean(init) : Number(init), unit: binary ? 'bool' : '' });
    // Never reported by the plant: the sample is as old as it gets.
    if (!writable && values[p.sourceId] === undefined) obj.sampleTs = new Date(0).toISOString();
    fake.points.set(obj.uuid, obj);
    objs.set(p.sourceId, { p, obj });
  });
  const writeSensors = () => {
    const ts = new Date(clock.now()).toISOString();
    for (const [sid, { p, obj }] of objs) {
      if (obj.commandable || values[sid] === undefined) continue;
      obj.presentOverride = p.objectType === 'OBJECT_BINARY_VALUE' ? Boolean(values[sid]) : Number(values[sid]);
      obj.sampleTs = ts;
    }
  };
  writeSensors();

  /** @type {any[]} one row per plant step */
  const journal = [{ minute: -1, phase: 'PRE', ...first.record }];
  /** @type {Map<string, number>} "<co-sim equipment>|<plugin role>" -> journal index of the first acknowledged command */
  let ackSince = new Map();
  let stepSeen = -1;
  /** @type {any[]} target decisions */
  const gate = [];
  const target = {
    /** @param {any} step @param {{ phase: string }} ctx */
    async applied(step, ctx) {
      const idx = runner.state.stepIndex;
      if (idx !== stepSeen) { stepSeen = idx; ackSince = new Map(); }
      if (ctx.phase === 'RECOVERY') {
        // Released when the client owns no override any more and, on cosim-http/1.0, every release was acknowledged
        // as reset_actuator by a step reply (the client raises release_unverified otherwise).
        const resets = journal.reduce((t, j) => t + ((j.step && j.step.resets_acknowledged) || []).length, 0);
        const released = journal.reduce((t, j) => t + (j.released || 0), 0);
        const verified = client.contract === 'cosim-http/1.0' ? resets >= released : null;
        const ok = adapter.owned.size === 0 && verified !== false && !journal.some((j) => j.error && (j.error.code === 'release_refused' || j.error.code === 'release_unverified'));
        gate.push({ step_id: step.step_id, phase: ctx.phase, owned: adapter.owned.size, released, resets_acknowledged: resets, applied: ok });
        return { applied: ok, owned: adapter.owned.size, released, resets_acknowledged: resets, source: client.contract === 'cosim-http/1.0' ? 'step_reset_acknowledgement' : 'client_owned_table' };
      }
      /** @type {{ equipment_id: string, role_id: string }[]} */
      const need = [];
      for (const w of step.writes || []) { const k = plantKey(w.equipment_id, w.role); if (k) need.push(k); }
      for (const b of step.step_id === 'vav.max_cool' ? step.boxes || [] : []) {
        if (!b.strategy) continue;
        const role = b.strategy === 'flush_point' ? 'purge_operating_mode_command' : 'discharge_air_volume_flow_rate_setpoint';
        const k = plantKey(b.equipment_id, role);
        if (k) need.push(k);
      }
      const rec = journal[journal.length - 1];
      for (const u of rec.unsupported || []) {
        if (need.some((n) => n.equipment_id === u.equipment_id && n.role_id === u.role_id)) {
          gate.push({ step_id: step.step_id, rejected: true, reason: u.reason });
          return { rejected: true, reason: `${u.equipment_id}/${u.role_id}: ${u.reason}` };
        }
      }
      for (const r of rec.rejected || []) gate.push({ step_id: step.step_id, rejected_row: r });
      for (const a of rec.accepted || []) if (a.value !== null && !ackSince.has(`${a.equipment_id}|${a.plugin_role}`)) ackSince.set(`${a.equipment_id}|${a.plugin_role}`, journal.length - 1);
      const missing = need.filter((n) => !ackSince.has(`${n.equipment_id}|${n.role_id}`));
      const ok = need.length > 0 && missing.length === 0;
      const at = ok ? Math.max(...need.map((n) => /** @type {number} */ (ackSince.get(`${n.equipment_id}|${n.role_id}`)))) : null;
      gate.push({ step_id: step.step_id, need: need.length, missing: missing.length, applied: ok, journal_index: at });
      return ok ? { applied: true, journal_index: at, applied_step: journal[/** @type {number} */ (at)].step.applied_step, command_id: journal[/** @type {number} */ (at)].command_id, source: journal[/** @type {number} */ (at)].step.verified } : { applied: false, missing: missing.length };
    },
  };

  const nf = new NfClient({ baseUrl: fake.baseUrl, sleep: async () => {} });
  const ledger = new Ledger(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hvac-ft-cosim-')));
  const runner = new Runner({ client: nf, ledger, config, plan, model, clock, fanOnMs: 0, confirmLive: true, sampleAgeS: 0, sleep: async () => {}, target, applyTimeoutMs: (o.applyTimeoutMinutes || 5) * 60000 });
  /** @type {{ t: number, minute: number, phase: string, step: number, commanded: string[], v: Record<string, number>, raw: Record<string, number>, q: Record<string, string> }[]} */
  const samples = [];
  await runner.start('run_cosim');
  const max = o.maxMinutes || 60;
  for (let minute = 0; minute < max && !TERMINAL.has(runner.state.phase); minute += 1) {
    await runner.tick();
    // Present values and commanded points as the device would see them after the hook's writes.
    /** @type {Record<string, number>} */
    const pv = { ...values };
    const commanded = [];
    for (const [sid, { obj }] of objs) {
      if (!obj.commandable) continue;
      const val = obj.presentValue();
      pv[sid] = typeof val === 'boolean' ? (val ? 1 : 0) : Number(val);
      if (obj.slots.some((/** @type {any} */ s) => s !== null && s !== undefined)) commanded.push(sid);
    }
    const r = await stepCosimDetailed(client, cat, pv, commanded);
    values = r.values;
    quality = r.quality;
    journal.push({ minute, phase: runner.state.phase, step_index: runner.state.stepIndex, ...r.record });
    clock.advance(60000);
    writeSensors();
    /** @type {Record<string, number>} eligible evidence only */
    const vk = {};
    /** @type {Record<string, string>} */
    const qk = {};
    for (const [uuid, k] of keyOf) {
      const sid = sourceOf.get(uuid);
      if (!sid) continue;
      qk[k] = quality[sid] ? quality[sid].status : 'unknown';
      if (values[sid] !== undefined && quality[sid] && eplus.ELIGIBLE.has(quality[sid].status)) vk[k] = values[sid];
    }
    samples.push({ t: clock.now(), minute, phase: runner.state.phase, step: runner.state.stepIndex, commanded, v: vk, raw: { ...values }, q: qk });
  }
  const leftoverNf = [...objs.values()].filter(({ obj }) => obj.commandable && obj.slots.some((/** @type {any} */ s) => s !== null && s !== undefined)).length;
  const resetsAcknowledged = journal.reduce((t, j) => t + ((j.step && j.step.resets_acknowledged) || []).length, 0);
  const result = { info, config, plan, runner, samples, journal, gate, leftover: leftoverNf, leftoverPlant: adapter.owned.size, resetsAcknowledged, cat, baseline, capability, quality: first.quality, client };
  const evaluation = evaluate(result);
  await client.end().catch(() => {});
  await fake.close();
  return { ...result, evaluation };
}

/**
 * Samples a step may be scored on: after the plant acknowledged its commands plus the settle time, up to the end of
 * the hold. Empty when the step was never acknowledged.
 * @param {any} r runLoop result @param {string} stepId
 */
function scoringWindow(r, stepId) {
  const out = (r.runner.state.outcomes || []).find((x) => x.step_id === stepId);
  if (!out || out.applied_at === null || out.applied_at === undefined) return { outcome: out || null, rows: [] };
  const from = out.applied_at + (out.settle_ms || 0);
  const to = out.ended_at || Infinity;
  return { outcome: out, rows: r.samples.filter((/** @type {any} */ s) => s.t > from && s.t <= to) };
}

/**
 * Verdicts per step, per-box coverage, reset and recovery, from the loop record. Pure.
 * @param {any} r
 */
function evaluate(r) {
  const ahu = r.config.equipment.find((/** @type {any} */ e) => e.type === 'ahu').id;
  /** @type {Record<string, any>} */
  const steps = {};
  for (const ps of r.plan.steps) {
    if (ps.step_id === 'recovery') continue;
    if (ps.status !== 'included') {
      steps[ps.step_id] = { ...E.stepVerdict([], { unsupported: ps.skip_reason || 'not included' }), plan_status: ps.status, skip_reason: ps.skip_reason };
      continue;
    }
    const w = scoringWindow(r, ps.step_id);
    if (ps.step_id === 'ahu.recirc') {
      const checks = E.recircChecks(w.rows, ahu);
      steps[ps.step_id] = { ...E.stepVerdict(checks, { applied: Boolean(w.outcome && w.outcome.applied_at !== null), required: ['recirc.oa_damper', 'recirc.rat_mat', 'recirc.fan_heat'] }), checks, window: w.rows.length, outcome: w.outcome };
    } else if (ps.step_id === 'vav.max_cool') {
      const served = (ps.boxes || []).map((/** @type {any} */ b) => b.equipment_id);
      const acked = new Set();
      for (const j of r.journal) for (const a of j.accepted || []) if (a.value !== null && (a.plugin_role === 'discharge_air_volume_flow_rate_setpoint' || a.plugin_role === 'purge_operating_mode_command')) acked.add(a.equipment_id);
      const toConfig = new Map(office.LAYOUT.zones.filter((/** @type {any} */ z) => z.eplus_vav).map((/** @type {any} */ z) => [z.eplus_vav, z]));
      /** @type {string[]} */
      const commandedBoxes = [];
      /** @type {Record<string, boolean | null>} */
      const reached = {};
      for (const id of served) {
        const z = office.LAYOUT.zones.find((/** @type {any} */ x) => String(x.vav).replace(/-/g, '_') === id || x.vav === id);
        if (!z || !z.eplus_vav || !toConfig.has(z.eplus_vav)) continue;
        if (acked.has(z.eplus_vav)) commandedBoxes.push(id);
        const flows = w.rows.map((/** @type {any} */ s) => s.v[`${id}:discharge_air_volume_flow_rate`]).filter((/** @type {any} */ x) => x !== undefined);
        reached[id] = flows.length ? flows.every((/** @type {number} */ f) => f >= 0.9 * Number(z.max_flow_ls)) : null;
      }
      const coverage = E.boxCoverage(served, ps.boxes || [], commandedBoxes, reached);
      const applied = Boolean(w.outcome && w.outcome.applied_at !== null);
      const c = coverage.counts;
      const verdict = !applied ? E.stepVerdict([], { applied: false })
        : (c.failed || 0) > 0 ? { verdict: 'failed', reason: `${c.failed} commanded box(es) below 90 % of design maximum in the scoring window` }
          : (c.inconclusive || 0) > 0 || (c.not_commanded || 0) > 0 ? { verdict: 'inconclusive', reason: `${c.inconclusive || 0} box(es) without eligible data, ${c.not_commanded || 0} planned box(es) never acknowledged` }
            : (c.passed || 0) === 0 ? { verdict: 'inconclusive', reason: 'no box tested' }
              : { verdict: 'passed', reason: `${c.passed} of ${coverage.served} served boxes reached at least 90 % of design maximum; ${c.untestable || 0} untestable` };
      const statics = E.maxCoolChecks(w.rows, { ahu, boxes: [] }).checks || [];
      steps[ps.step_id] = { ...verdict, coverage, window: w.rows.length, outcome: w.outcome, unsupported_checks: statics.filter((/** @type {any} */ x) => x.pass === null).map((/** @type {any} */ x) => ({ id: x.id, reason: 'no eligible data (synthetic or not modelled)' })) };
    } else {
      steps[ps.step_id] = { verdict: 'inconclusive', reason: 'no scoring rule in this loop', outcome: w.outcome };
    }
  }
  const releaseRows = r.journal.filter((/** @type {any} */ j) => j.released > 0);
  const oaKey = `${ahu}:outdoor_air_intake_damper_position`;
  const rec = r.samples.filter((/** @type {any} */ s) => s.phase === 'RECOVERY' || s.phase === 'COMPLETE');
  const after = rec.length ? rec[rec.length - 1].v[oaKey] : undefined;
  const reset = { released_rows: releaseRows.reduce((t, /** @type {any} */ j) => t + j.released, 0), resets_acknowledged: r.client.contract === 'cosim-http/1.0' ? r.resetsAcknowledged : null, owned_after: r.leftoverPlant, nf_slots_after: r.leftover };
  const recovered = { oa_fraction_baseline: r.baseline[`${office.LAYOUT.ahus[0].id}.oa-dmp`], oa_fraction_after: after === undefined ? null : after };
  return { steps, reset, recovered, sequence_phase: r.runner.state.phase, sequence_reason: r.runner.state.reason };
}

module.exports = { runLoop, evaluate, scoringWindow };
