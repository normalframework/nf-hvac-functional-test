'use strict';
/**
 * Airside supervisory reset: Guideline 36 duct static pressure and supply air temperature trim and respond on each
 * air handler, written as supervisory setpoints through one NF command per air handler.
 *
 * Safety (core/supervisory.js and docs/AIRSIDE-RESETS.md, docs/SAFETY_CLASSES.md):
 * - Off by default: an air handler is only touched when the per-site scope enables it for optimization
 *   (core/scope.js, parent gating) and the site config allow-lists the output under optimization.airside.outputs.
 *   Role direction comes from the functional-test vocabulary, where these setpoints are read-only, so the allow-list
 *   is the only write authorization; `writable` on the binding is neither needed nor read.
 * - Dry run unless both the site config and optimization.airside say dry_run false: compute, record, write nothing.
 * - Functional tests pre-empt: while a run is active (state.json phase) every air handler is released and nothing is
 *   written.
 * - Stale or missing inputs release the air handler (watchdog); every value is clamped to the allow-list range and the
 *   role's limits.
 * - Priority: NF's command service writes every command at its BACNET_PRIORITY. Writes need that priority to equal the
 *   configured optimization priority (default 13), and that priority to be numerically above the functional-test
 *   priority. When the functional test shares the command service priority (one NF, one slot), optimization writes
 *   need optimization.airside.shared_priority true and then rely on the pre-emption above.
 * - Each command has a short lease (3 hook periods by default), renewed on every run, so a stopped hook lets NF
 *   release the setpoints by itself.
 */

const path = require('node:path');
const Scope = require('../../core/scope');
const { readJson, writeJsonAtomic, readState } = require('../../core/persist');
const { clampOutput, optimizationPriority, watchdog } = require('../../core/supervisory');
const { formatDuration } = require('../../core/duration');
const TR = require('./reference/trim_respond');
const Engines = require('./engines');

const STATE_FILE = 'airside-state.json';
const STATUS_FILE = 'airside-status.json';
// Seven days at one-minute sampling. Until the generated blocks expose qualified checkpoints,
// release at this budget rather than silently replaying a different initial condition.
const MAX_REPLAY_SAMPLES = 10080;
const OUTPUT_ROLES = Object.freeze({ dspSp: 'discharge_air_static_pressure_setpoint', satSp: 'discharge_air_temperature_setpoint' });
const ROLE_LIMITS = Object.freeze({
  discharge_air_static_pressure_setpoint: { min: 0, max: 1500 },
  discharge_air_temperature_setpoint: { min: 8, max: 25 },
});
const FAN_ROLES = ['supply_fan_operating_status', 'supply_fan_command'];
const OAT_ROLES = ['outdoor_air_intake_temperature', 'weather_service_air_temperature'];
const ZONE_ROLES = Object.freeze({
  damper: ['damper_position_command', 'damper_position'],
  flow: ['discharge_air_volume_flow_rate'],
  flowSp: ['discharge_air_volume_flow_rate_setpoint'],
  zoneTemp: ['zone_air_temperature'],
  zoneCoolingSp: ['zone_cooling_air_temperature_setpoint', 'zone_air_temperature_setpoint'],
  zoneDemand: ['zone_cooling_loop_output'],
});
const FT_ACTIVE = new Set(['PRECHECK', 'BASELINE', 'STEP', 'RECOVERY', 'RELEASING', 'NEEDS_ATTENTION']);
const ZONE_HISTORY = 6;

/** @param {any} item @param {string[]} roles */
function pickRole(item, roles) {
  for (const r of roles) {
    const b = item && item.points && item.points[r];
    if (b && typeof b.uuid === 'string') return { role: r, uuid: b.uuid, layer: b.layer || 'hpl:bacnet:1' };
  }
  return null;
}

/** @param {unknown} raw */
function scalar(raw) {
  if (raw === true || raw === 'true' || raw === 'active') return true;
  if (raw === false || raw === 'false' || raw === 'inactive') return false;
  if (raw === '' || raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Whether a functional-test run holds or may hold overrides (state.json in the same state directory).
 * @param {string} root
 */
function functionalTestActive(root) {
  const saved = readState(root);
  if (saved && saved.pending_start) return true;
  const phase = saved && saved.state && saved.state.phase;
  return typeof phase === 'string' && FT_ACTIVE.has(phase);
}

/** @param {any} config */
function policyOf(config) {
  const a = (config && config.optimization && config.optimization.airside) || {};
  /** @type {Map<string, { min: number, max: number }>} */
  const outputs = new Map();
  for (const o of Array.isArray(a.outputs) ? a.outputs : []) {
    if (o && typeof o.equipment === 'string' && typeof o.role === 'string' && Number.isFinite(o.min) && Number.isFinite(o.max) && o.min <= o.max) {
      outputs.set(`${o.equipment}|${o.role}`, { min: o.min, max: o.max });
    }
  }
  const ftPriority = config && config.write && Number.isInteger(config.write.bacnet_priority) ? config.write.bacnet_priority : 8;
  return {
    outputs,
    priority: a.priority,
    ftPriority,
    sharedPriority: a.shared_priority === true,
    maxAgeS: Number.isFinite(a.max_input_age_s) ? a.max_input_age_s : 300,
    leaseS: Number.isFinite(a.command_lease_s) ? a.command_lease_s : 180,
    // Live only when both the site (dry_run) and the airside block (optimization.airside.dry_run) say false, so a
    // site config made live for functional tests does not make optimization live too.
    dryRun: !(config && config.dry_run === false) || a.dry_run !== false,
  };
}

/**
 * Write priority check. Returns the priority to write at, or the reason there must be no write.
 * @param {ReturnType<typeof policyOf>} policy @param {number | null} service NF command service priority
 */
function priorityGate(policy, service) {
  const requested = policy.priority === undefined ? (service === null ? undefined : service) : policy.priority;
  const own = optimizationPriority(requested, policy.sharedPriority ? Math.min(policy.ftPriority, (requested || 13) - 1) : policy.ftPriority);
  if (!own.ok) return { ok: false, reason: own.code };
  if (service !== null && service !== own.priority) return { ok: false, reason: `priority_mismatch:${service}` };
  if (!policy.sharedPriority && service !== null && service <= policy.ftPriority) return { ok: false, reason: `priority_shared_with_functional_test:${service}` };
  return { ok: true, priority: own.priority };
}

/**
 * One hook run over every air handler in the site config.
 * @param {{
 *   client: any, root: string, config: any, scope: any, engine: 'js'|'cdl', nowMs: number,
 *   tuning?: Record<string, number>, ftActive?: boolean, servicePriority?: number | null, periodS?: number,
 * }} o
 */
async function runAirside(o) {
  const statePath = path.join(o.root, STATE_FILE);
  const state = readJson(statePath) || { ahus: {} };
  if (!state.ahus) state.ahus = {};
  const config = o.config;
  const policy = policyOf(config);
  const ftActive = o.ftActive === undefined ? functionalTestActive(o.root) : o.ftActive;
  const periodS = o.periodS || 60;
  const scoped = config ? Scope.applyToConfig(config, o.scope, 'optimization') : { config: null, kept: [] };
  const kept = new Set(scoped.kept || []);
  const all = (config && Array.isArray(config.equipment)) ? config.equipment : [];
  const byId = new Map(all.map((/** @type {any} */ e) => [e.id, e]));
  const ahus = all.filter((/** @type {any} */ e) => e.type === 'ahu');
  const gate = priorityGate(policy, o.servicePriority === undefined ? null : o.servicePriority);
  /** @type {any[]} */
  const report = [];
  for (const ahu of ahus) {
    const prev = state.ahus[ahu.id] || {};
    /** @type {any} */
    const row = { id: ahu.id, engine: o.engine, in_scope: kept.has(ahu.id), action: 'none', reason: '', inputs: {}, requests: { pressure: 0, cooling: 0, zones: 0 }, setpoints: {}, writes: [] };
    const release = async (/** @type {string} */ reason) => {
      row.action = 'release';
      row.reason = reason;
      if (prev.command) {
        const r = await releaseCommand(o.client, prev.command);
        row.writes.push({ kind: 'release', command: prev.command.name, ...r });
        if (r.ok) delete prev.command;
      }
    };
    if (!row.in_scope) { await release('out_of_scope'); finish(); continue; }
    if (ftActive) { await release('functional_test_active'); finish(); continue; }

    // Inputs: fan and outdoor air on the air handler, damper and flow on the in-scope boxes it serves.
    const fan = pickRole(ahu, FAN_ROLES);
    const oat = pickRole(ahu, OAT_ROLES);
    const zones = (ahu.serves || []).filter((/** @type {string} */ z) => kept.has(z)).map((/** @type {string} */ z) => {
      const item = byId.get(z);
      /** @type {Record<string, any>} */
      const io = {};
      for (const [k, roles] of Object.entries(ZONE_ROLES)) io[k] = pickRole(item, roles);
      return { id: z, io };
    });
    const refs = [fan, oat, ...zones.flatMap((z) => Object.values(z.io))].filter(Boolean);
    let readings;
    try {
      readings = await readAll(o.client, refs, o.nowMs);
    } catch (e) {
      await release(`read_failed:${e instanceof Error ? e.message : e}`);
      finish();
      continue;
    }
    const at = (/** @type {any} */ ref) => (ref ? readings.get(ref.uuid) : undefined);
    const input = (/** @type {string} */ name, /** @type {any} */ ref) => {
      const r = at(ref);
      return { name, value: r ? r.value : null, ts: r ? r.ts : null };
    };
    const dog = watchdog({ inputs: [input('fan', fan), input('oat', oat)], maxAgeMs: policy.maxAgeS * 1000, nowMs: o.nowMs });
    row.inputs = { fan: at(fan) ? at(fan).value : null, oat: at(oat) ? at(oat).value : null };
    if (!dog.fresh) { await release(`watchdog:${dog.stale.join(',')}`); finish(); continue; }
    const fanOn = at(fan).value === true || Number(at(fan).value) >= 0.5;
    if (prev.replayCapacityReached) {
      if (fanOn) { await release('history_capacity'); finish(); continue; }
      prev.history = [];
      prev.zones = {};
      prev.replayCapacityReached = false;
    }

    // Zone requests: replay each box's recent samples through the reference request generator.
    const zoneHist = prev.zones || {};
    let reqP = 0;
    let reqC = 0;
    for (const z of zones) {
      /** @type {Record<string, any>} */
      const sample = {};
      for (const [k, ref] of Object.entries(z.io)) {
        const r = at(ref);
        sample[k] = r && r.value !== null && r.ts !== null && o.nowMs - r.ts <= policy.maxAgeS * 1000 ? r.value : null;
      }
      const hist = [...(zoneHist[z.id] || []), sample].slice(-ZONE_HISTORY);
      zoneHist[z.id] = hist;
      const gen = TR.createZoneRequestGenerator({ periodSec: periodS });
      let out = { pressureRequests: 0, coolingRequests: 0 };
      for (const s of hist) {
        /** @type {Record<string, any>} */
        const pts = {};
        for (const [k, v] of Object.entries(s)) pts[k] = v === null || v === undefined ? null : TR.pt(v);
        out = gen.step(pts);
      }
      reqP += out.pressureRequests;
      reqC += out.coolingRequests;
    }
    prev.zones = zoneHist;
    row.requests = { pressure: reqP, cooling: reqC, zones: zones.length };

    // Engine replay over the stored history (one sample per run since the fan started).
    const nowS = Math.round(o.nowMs / 1000);
    const history = Engines.trimHistory([...(prev.history || []).filter((/** @type {any} */ h) => h.t < nowS), { t: nowS, fan: fanOn, oat: Number(at(oat).value), reqP, reqC }]);
    if (history.length > MAX_REPLAY_SAMPLES) {
      prev.replayCapacityReached = true;
      prev.history = history.slice(0, MAX_REPLAY_SAMPLES);
      await release('history_capacity'); finish(); continue;
    }
    if (prev.engine && prev.engine !== o.engine) history.splice(0, history.length - 1);
    prev.engine = o.engine;
    prev.history = history;
    const sp = Engines.replay(o.engine, history, o.tuning);
    row.setpoints = { dspSp: sp.dspSp, satSp: sp.satSp, tMax: sp.tMax };

    // Writes: allow-listed outputs only, clamped, through one command per air handler.
    /** @type {{ role: string, uuid: string, layer: string, value: number }[]} */
    const writes = [];
    for (const [key, role] of Object.entries(OUTPUT_ROLES)) {
      const allowed = policy.outputs.get(`${ahu.id}|${role}`);
      const ref = pickRole(ahu, [role]);
      const v = /** @type {any} */ (sp)[key];
      if (!allowed || !ref || v === null) continue;
      const lim = ROLE_LIMITS[/** @type {keyof typeof ROLE_LIMITS} */ (role)];
      const c = clampOutput(Number(v), { min: Math.max(allowed.min, lim.min), max: Math.min(allowed.max, lim.max) });
      if (c.value === null) continue;
      writes.push({ role, uuid: ref.uuid, layer: ref.layer, value: Math.round(c.value * 100) / 100 });
    }
    if (!writes.length) { await release('no_allowed_outputs'); finish(); continue; }
    if (!fanOn) { await release('fan_off'); finish(); continue; }
    if (policy.dryRun) { await release('dry_run'); row.writes.push(...writes.map((w) => ({ kind: 'would_write', ...w }))); row.action = 'dry_run'; finish(); continue; }
    if (!gate.ok) { await release(String(gate.reason)); finish(); continue; }
    try {
      const held = await holdCommand(o.client, prev.command, `g36-${ahu.id}`, policy.leaseS, o.nowMs);
      const cmd = { id: held.id, name: held.name };
      prev.command = cmd;
      // NF refuses a second cancel_on_conflict write to a point the same command already holds ("Exclusivity
      // violation"). A point's first write sets cancel_on_conflict (it stays on that active write); later updates
      // of the value inside the command send it false.
      const fresh = writes.filter((w) => !held.active.has(w.uuid));
      const update = writes.filter((w) => held.active.has(w.uuid));
      /** @type {any[]} */
      const errors = [];
      for (const [batch, coc] of /** @type {[any[], boolean][]} */ ([[fresh, true], [update, false]])) {
        if (!batch.length) continue;
        const reply = await o.client.writeInCommand({
          command_id: cmd.id,
          cancel_on_conflict: coc,
          writes: batch.map((w) => ({ point: { uuid: w.uuid, layer: w.layer }, priority: gate.priority, value: { real: w.value } })),
        });
        errors.push(...((reply && reply.errors) || []));
      }
      row.action = errors.length ? 'write_failed' : 'write';
      row.reason = errors.length ? JSON.stringify(errors[0]).slice(0, 200) : '';
      row.writes.push(...writes.map((w) => ({ kind: 'write', priority: gate.priority, command: cmd.name, ...w })));
    } catch (e) {
      row.action = 'write_failed';
      row.reason = e instanceof Error ? e.message : String(e);
    }
    finish();

    function finish() {
      state.ahus[ahu.id] = prev;
      report.push(row);
    }
  }
  state.updated_ms = o.nowMs;
  writeJsonAtomic(statePath, state);
  const status = { ts: new Date(o.nowMs).toISOString(), engine: o.engine, dry_run: policy.dryRun, ft_active: ftActive, priority: gate, ahus: report };
  writeJsonAtomic(path.join(o.root, STATUS_FILE), status);
  return status;
}

/**
 * Read the given points once; each reading carries its age and whether it is fresh enough to use.
 * NF's POST /api/v2/command/read is a live read of the device and its rows carry no timestamp, so a row with a value
 * and no error is as old as the read (readAtMs). A row with its own ts keeps it.
 * @param {any} client @param {{ uuid: string, layer: string }[]} refs @param {number} [readAtMs]
 */
async function readAll(client, refs, readAtMs) {
  /** @type {Map<string, { value: any, ts: number | null }>} */
  const out = new Map();
  if (!refs.length) return out;
  const seen = new Map(refs.map((r) => [r.uuid, r]));
  const reply = await client.readPoints([...seen.values()].map((r) => ({ uuid: r.uuid, layer: r.layer })));
  for (const row of (reply && reply.results) || []) {
    if (!row || !row.point) continue;
    const value = row.error ? null : scalar(row.scalar);
    const own = Date.parse(row.ts);
    const ts = Number.isFinite(own) ? own : value !== null && Number.isFinite(readAtMs) ? /** @type {number} */ (readAtMs) : null;
    out.set(row.point.uuid, { value, ts });
  }
  return out;
}

/**
 * Reuse this air handler's command when NF still lists it, renewing its lease; otherwise start a new one.
 * The returned set lists the points the command already holds (NF's activeWrites).
 * @param {any} client @param {{ id: string, name: string } | undefined} held @param {string} name @param {number} leaseS @param {number} nowMs
 * @returns {Promise<{ id: string, name: string, active: Set<string> }>}
 */
async function holdCommand(client, held, name, leaseS, nowMs) {
  const listed = await client.listCommands();
  const found = ((listed && listed.commands) || []).find((/** @type {any} */ c) => c.name === name && (!held || String(c.id) === String(held.id)))
    || ((listed && listed.commands) || []).find((/** @type {any} */ c) => c.name === name);
  if (found) {
    await client.extendCommand(found.id, new Date(nowMs + leaseS * 1000).toISOString());
    const active = new Set(((found.activeWrites || [])).map((/** @type {any} */ w) => w && w.point && w.point.uuid).filter(Boolean));
    return { id: String(found.id), name, active };
  }
  const started = await client.startCommand({ name, duration: formatDuration(leaseS) });
  return { id: String(started.id), name, active: new Set() };
}

/**
 * Cancel this air handler's command; NF relinquishes every point written through it.
 * @param {any} client @param {{ id: string, name: string }} held
 */
async function releaseCommand(client, held) {
  try {
    const listed = await client.listCommands();
    const live = ((listed && listed.commands) || []).filter((/** @type {any} */ c) => c.name === held.name);
    for (const c of live) await client.cancelCommand(c.id);
    return { ok: true, cancelled: live.length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Cancel every airside command (scope cleared, hook disabled or engine switched by hand).
 * @param {any} client
 */
async function releaseAll(client) {
  const listed = await client.listCommands();
  const ours = ((listed && listed.commands) || []).filter((/** @type {any} */ c) => /^g36-/.test(String(c.name)));
  for (const c of ours) await client.cancelCommand(c.id);
  return { cancelled: ours.map((/** @type {any} */ c) => c.name) };
}

module.exports = { runAirside, releaseAll, policyOf, priorityGate, functionalTestActive, readAll, holdCommand, releaseCommand, STATE_FILE, STATUS_FILE, OUTPUT_ROLES, MAX_REPLAY_SAMPLES };
