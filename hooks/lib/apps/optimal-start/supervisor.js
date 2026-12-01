'use strict';
/**
 * Supervisory optimal start: starts an air handler before occupancy, as late as the LBNL CDL OptimalStart block says
 * its zones still reach the occupied setpoints in time (engine.js), by holding its allow-listed start output (supply
 * fan command or operating mode command) through one NF command until the occupied period begins. At occupancy the
 * command is cancelled and the building's own schedule carries on.
 *
 * Same safety model as the airside resets (hooks/lib/apps/airside-g36/supervisor.js, docs/SAFETY_CLASSES.md):
 * - Off by default: an air handler is only touched when the per-site scope enables it for optimization (parent
 *   gating, core/scope.js) and optimization.optimal_start.outputs allow-lists the output. Only zones that are in
 *   scope under it are read.
 * - Dry run unless both the site config and optimization.optimal_start say dry_run false.
 * - Functional tests pre-empt: while a run is active every air handler is released.
 * - Watchdog: zone temperatures older than max_input_age_s are ignored, and an air handler with no fresh zone is
 *   released. A schedule that cannot be read releases everything.
 * - Clamps: a start is never held earlier than tOptMax before the next occupancy, and the written value is limited
 *   to 0..1 (both output roles are on/off commands).
 * - Priority: the same gate as the airside hook (optimization priority, numerically above the functional test).
 * - Each command has a lease (command_lease_s), renewed every run, so a stopped hook lets NF release the start.
 *
 * Site spec (Ben):
 * - Zone sample: the critical zones come from a random zone_sample_fraction (default 30 %) of the in-scope zones,
 *   drawn again each local day (seeded by air handler and date, so every run of a day reads the same zones).
 * - Recirculation only while unoccupied: when `outdoor_air_intake_damper_position_command` is allow-listed, the hook
 *   holds it at 0 % for the whole unoccupied period, the pre-occupancy start included, and releases it at occupancy.
 */

const path = require('node:path');
const Scope = require('../../core/scope');
const { readJson, writeJsonAtomic } = require('../../core/persist');
const { clampOutput } = require('../../core/supervisory');
const Timetable = require('../../../../static/timetable.js');
const Airside = require('../airside-g36/supervisor');
const Engine = require('./engine');
const { occupancy } = require('./occupancy');

const STATE_FILE = 'optstart-state.json';
const STATUS_FILE = 'optstart-status.json';
const OUTPUT_ROLES = Object.freeze(['supply_fan_command', 'operating_mode_command']);
/** Held at 0 % while unoccupied (recirculation only), when allow-listed. */
const OA_ROLE = 'outdoor_air_intake_damper_position_command';
const DEFAULT_ZONE_SAMPLE = 0.3;
const ZONE_ROLES = Object.freeze({
  temp: ['zone_air_temperature'],
  heaSp: ['zone_heating_air_temperature_setpoint'],
  cooSp: ['zone_cooling_air_temperature_setpoint'],
});
const COMMAND_PREFIX = 'optstart-';

/** @param {any} item @param {readonly string[]} roles */
function pickRole(item, roles) {
  for (const r of roles) {
    const b = item && item.points && item.points[r];
    if (b && typeof b.uuid === 'string') return { role: r, uuid: b.uuid, layer: b.layer || 'hpl:bacnet:1' };
  }
  return null;
}

/** @param {unknown} v @param {[number, number]} range @param {number} fallback */
function within(v, range, fallback) {
  return typeof v === 'number' && Number.isFinite(v) && v >= range[0] && v <= range[1] ? v : fallback;
}

/** @param {any} config */
function policyOf(config) {
  const a = (config && config.optimization && config.optimization.optimal_start) || {};
  /** @type {Map<string, { on: number }>} */
  const outputs = new Map();
  for (const o of Array.isArray(a.outputs) ? a.outputs : []) {
    if (o && typeof o.equipment === 'string' && OUTPUT_ROLES.includes(o.role)) outputs.set(`${o.equipment}|${o.role}`, { on: Number.isFinite(o.on) ? o.on : 1 });
    if (o && typeof o.equipment === 'string' && o.role === OA_ROLE) outputs.set(`${o.equipment}|${o.role}`, { on: 0 });
  }
  const B = Engine.BOUNDS;
  const D = Engine.DEFAULTS;
  return {
    outputs,
    scheduleUuid: typeof a.schedule_uuid === 'string' && a.schedule_uuid ? a.schedule_uuid : null,
    timezone: typeof a.timezone === 'string' && a.timezone ? a.timezone : 'UTC',
    zoneSample: typeof a.zone_sample_fraction === 'number' && a.zone_sample_fraction > 0 && a.zone_sample_fraction <= 1 ? a.zone_sample_fraction : DEFAULT_ZONE_SAMPLE,
    heatingSp: Number.isFinite(a.occupied_heating_setpoint_c) ? a.occupied_heating_setpoint_c : null,
    coolingSp: Number.isFinite(a.occupied_cooling_setpoint_c) ? a.occupied_cooling_setpoint_c : null,
    params: {
      tOptMax: within(a.t_opt_max_s, /** @type {[number, number]} */ (B.tOptMax), D.tOptMax),
      nDay: Math.round(within(a.n_day, /** @type {[number, number]} */ (B.nDay), D.nDay)),
      thrOptOn: within(a.thr_opt_on_s, /** @type {[number, number]} */ (B.thrOptOn), D.thrOptOn),
      uLow: within(a.u_low_k, /** @type {[number, number]} */ (B.uLow), D.uLow),
      uHigh: within(a.u_high_k, /** @type {[number, number]} */ (B.uHigh), D.uHigh),
    },
    priority: a.priority,
    ftPriority: config && config.write && Number.isInteger(config.write.bacnet_priority) ? config.write.bacnet_priority : 8,
    sharedPriority: a.shared_priority === true,
    maxAgeS: Number.isFinite(a.max_input_age_s) ? a.max_input_age_s : 300,
    leaseS: Number.isFinite(a.command_lease_s) ? a.command_lease_s : 180,
    dryRun: !(config && config.dry_run === false) || a.dry_run !== false,
  };
}

/** 32-bit FNV-1a. @param {string} str */
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/**
 * A random fraction of the zones (at least one), the same for every call with the same seed: a seeded
 * Fisher-Yates shuffle (mulberry32) of the ids in sorted order, then the first ceil(fraction x n).
 * @param {string[]} ids @param {number} fraction @param {string} seed
 */
function sampleZones(ids, fraction, seed) {
  const pool = [...ids].sort();
  let a = hash32(seed);
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = pool.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const n = Math.min(pool.length, Math.max(1, Math.ceil(fraction * pool.length - 1e-9)));
  return pool.slice(0, n).sort();
}

/** Local calendar date (YYYY-MM-DD) in an IANA timezone. @param {number} ms @param {string} tz */
function localDate(ms, tz) {
  try {
    return new Date(ms).toLocaleDateString('en-CA', { timeZone: tz });
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/**
 * Critical zones of one zone group from fresh readings.
 * @param {{ id: string, temp: number, heaSp: number, cooSp: number, sp: string }[]} zones
 */
function criticalZones(zones) {
  let h = zones[0];
  let c = zones[0];
  for (const z of zones) {
    if (z.heaSp - z.temp > h.heaSp - h.temp) h = z;
    if (z.temp - z.cooSp > c.temp - c.cooSp) c = z;
  }
  return { heating: h, cooling: c };
}

/**
 * One hook run over every air handler in the site config.
 * @param {{
 *   client: any, root: string, config: any, scope: any, nowMs: number, servicePriority?: number | null,
 *   ftActive?: boolean, schedule?: any,
 * }} o `schedule` (normalized) replaces the NF schedule read, for tests and the co-simulation harness.
 */
async function runOptimalStart(o) {
  const statePath = path.join(o.root, STATE_FILE);
  const state = readJson(statePath) || { ahus: {} };
  if (!state.ahus) state.ahus = {};
  const config = o.config;
  const policy = policyOf(config);
  const ftActive = o.ftActive === undefined ? Airside.functionalTestActive(o.root) : o.ftActive;
  const scoped = config ? Scope.applyToConfig(config, o.scope, 'optimization') : { config: null, kept: [] };
  const kept = new Set(scoped.kept || []);
  const all = (config && Array.isArray(config.equipment)) ? config.equipment : [];
  const byId = new Map(all.map((/** @type {any} */ e) => [e.id, e]));
  const ahus = all.filter((/** @type {any} */ e) => e.type === 'ahu');
  const gate = Airside.priorityGate(/** @type {any} */ (policy), o.servicePriority === undefined ? null : o.servicePriority);

  /** @type {any} */
  let schedule = o.schedule || null;
  let scheduleError = '';
  if (!schedule && policy.scheduleUuid) {
    try {
      schedule = Timetable.normalizeSchedule(await o.client.getSchedule(policy.scheduleUuid));
      if (!schedule) scheduleError = 'schedule_unreadable';
    } catch (e) {
      scheduleError = `schedule_unavailable:${e instanceof Error ? e.message : e}`;
    }
  }
  if (!schedule && !scheduleError) scheduleError = 'no_schedule';
  const occ = schedule ? occupancy(schedule, o.nowMs, policy.timezone) : null;
  const nowS = Math.round(o.nowMs / 1000);

  /** @type {any[]} */
  const report = [];
  for (const ahu of ahus) {
    const prev = state.ahus[ahu.id] || {};
    /** @type {any} */
    const row = {
      id: ahu.id, in_scope: kept.has(ahu.id), action: 'none', reason: '', occupied: occ ? occ.occupied : null,
      tNexOcc: occ ? occ.tNexOcc : null, optOn: false, tOpt: null, zones: { in_scope: 0, fresh: 0 }, critical: null, writes: [],
    };
    const finish = () => { state.ahus[ahu.id] = prev; report.push(row); };
    const release = async (/** @type {string} */ reason) => {
      row.action = 'release';
      row.reason = reason;
      if (prev.command) {
        const r = await Airside.releaseCommand(o.client, prev.command);
        row.writes.push({ kind: 'release', command: prev.command.name, ...r });
        if (r.ok) delete prev.command;
      }
    };
    if (!row.in_scope) { await release('out_of_scope'); finish(); continue; }
    if (ftActive) { await release('functional_test_active'); finish(); continue; }
    if (!occ) { await release(scheduleError); finish(); continue; }

    // Zone temperatures and occupied setpoints of the in-scope zones this air handler serves.
    const allZones = (ahu.serves || []).filter((/** @type {string} */ z) => kept.has(z)).map((/** @type {string} */ z) => {
      const item = byId.get(z);
      return { id: z, temp: pickRole(item, ZONE_ROLES.temp), heaSp: pickRole(item, ZONE_ROLES.heaSp), cooSp: pickRole(item, ZONE_ROLES.cooSp) };
    }).filter((/** @type {any} */ z) => z.temp);
    row.zones.in_scope = allZones.length;
    // A random zone_sample_fraction of them, drawn again each local day.
    const day = localDate(o.nowMs, policy.timezone);
    const picked = new Set(sampleZones(allZones.map((/** @type {any} */ z) => z.id), policy.zoneSample, `${ahu.id}|${day}`));
    const zones = allZones.filter((/** @type {any} */ z) => picked.has(z.id));
    row.zones.sampled = zones.map((/** @type {any} */ z) => z.id);
    row.zones.sample_fraction = policy.zoneSample;
    row.zones.sample_day = day;
    const refs = zones.flatMap((/** @type {any} */ z) => [z.temp, z.heaSp, z.cooSp]).filter(Boolean);
    let readings;
    try {
      readings = await Airside.readAll(o.client, refs, o.nowMs);
    } catch (e) {
      await release(`read_failed:${e instanceof Error ? e.message : e}`);
      finish();
      continue;
    }
    const fresh = (/** @type {any} */ ref) => {
      const r = ref ? readings.get(ref.uuid) : undefined;
      return r && typeof r.value === 'number' && Number.isFinite(r.value) && r.ts !== null && o.nowMs - r.ts <= policy.maxAgeS * 1000 ? r.value : null;
    };
    /** @type {{ id: string, temp: number, heaSp: number, cooSp: number, sp: string }[]} */
    const good = [];
    for (const z of zones) {
      const temp = fresh(z.temp);
      const heaPt = fresh(z.heaSp);
      const cooPt = fresh(z.cooSp);
      const heaSp = heaPt !== null ? heaPt : policy.heatingSp;
      const cooSp = cooPt !== null ? cooPt : policy.coolingSp;
      if (temp === null || heaSp === null || cooSp === null || heaSp >= cooSp) continue;
      good.push({ id: z.id, temp, heaSp, cooSp, sp: heaPt !== null && cooPt !== null ? 'point' : 'site_config' });
    }
    row.zones.fresh = good.length;
    if (!good.length) { await release(zones.length ? 'watchdog:zone_air_temperature' : 'no_zones'); finish(); continue; }

    const crit = criticalZones(good);
    row.critical = {
      heating: { zone: crit.heating.id, temp: crit.heating.temp, setpoint: crit.heating.heaSp, setpoint_source: crit.heating.sp },
      cooling: { zone: crit.cooling.id, temp: crit.cooling.temp, setpoint: crit.cooling.cooSp, setpoint_source: crit.cooling.sp },
    };
    /** @type {import('./engine').Sample} */
    const sample = { t: nowS, tNexOcc: occ.tNexOcc, hT: crit.heating.temp, hSp: crit.heating.heaSp, cT: crit.cooling.temp, cSp: crit.cooling.cooSp };
    const history = Engine.trimHistory([...(prev.history || []).filter((/** @type {any} */ h) => h.t < nowS), sample], nowS, policy.params.nDay);
    prev.history = history;
    const out = Engine.replay(history, policy.params);
    row.optOn = out.optOn;
    row.tOpt = out.tOpt;
    row.heating = out.heating;
    row.cooling = out.cooling;

    if (occ.occupied) { await release('occupied'); finish(); continue; }
    const starting = out.optOn && occ.tNexOcc <= policy.params.tOptMax;

    /** @type {{ role: string, uuid: string, layer: string, value: number }[]} */
    const writes = [];
    // Recirculation only while unoccupied (start included): outdoor air damper 0 %.
    const oaAllowed = policy.outputs.get(`${ahu.id}|${OA_ROLE}`);
    const oaRef = pickRole(ahu, [OA_ROLE]);
    if (oaAllowed && oaRef) writes.push({ role: OA_ROLE, uuid: oaRef.uuid, layer: oaRef.layer, value: 0 });
    if (!starting && !writes.length) { await release(out.optOn ? 'beyond_t_opt_max' : 'not_yet'); finish(); continue; }
    row.mode = starting ? 'start' : 'unoccupied_recirculation';
    for (const role of starting ? OUTPUT_ROLES : []) {
      const allowed = policy.outputs.get(`${ahu.id}|${role}`);
      const ref = pickRole(ahu, [role]);
      if (!allowed || !ref) continue;
      const c = clampOutput(allowed.on, { min: 0, max: 1 });
      if (c.value === null) continue;
      writes.push({ role, uuid: ref.uuid, layer: ref.layer, value: c.value });
    }
    if (!writes.length) { await release('no_allowed_outputs'); finish(); continue; }
    if (policy.dryRun) {
      await release('dry_run');
      row.action = 'dry_run';
      row.writes.push(...writes.map((w) => ({ kind: 'would_write', ...w })));
      finish();
      continue;
    }
    if (!gate.ok) { await release(String(gate.reason)); finish(); continue; }
    try {
      const held = await Airside.holdCommand(o.client, prev.command, `${COMMAND_PREFIX}${ahu.id}`, policy.leaseS, o.nowMs);
      prev.command = { id: held.id, name: held.name };
      const freshWrites = writes.filter((w) => !held.active.has(w.uuid));
      /** @type {any[]} */
      const errors = [];
      if (freshWrites.length) {
        // The start value never changes while the command is held, so only points the command does not hold yet
        // are written (NF refuses a second cancel_on_conflict write to a point the command already holds).
        const reply = await o.client.writeInCommand({
          command_id: held.id,
          cancel_on_conflict: true,
          writes: freshWrites.map((w) => ({ point: { uuid: w.uuid, layer: w.layer }, priority: gate.priority, value: { real: w.value } })),
        });
        errors.push(...((reply && reply.errors) || []));
      }
      row.action = errors.length ? 'write_failed' : 'write';
      row.reason = errors.length ? JSON.stringify(errors[0]).slice(0, 200) : '';
      row.writes.push(...writes.map((w) => ({ kind: freshWrites.includes(w) ? 'write' : 'held', priority: gate.priority, command: held.name, ...w })));
    } catch (e) {
      row.action = 'write_failed';
      row.reason = e instanceof Error ? e.message : String(e);
    }
    finish();
  }
  state.updated_ms = o.nowMs;
  writeJsonAtomic(statePath, state);
  const status = {
    ts: new Date(o.nowMs).toISOString(), dry_run: policy.dryRun, ft_active: ftActive, priority: gate,
    schedule: { uuid: policy.scheduleUuid, timezone: policy.timezone, error: scheduleError || null, next_start: occ && occ.nextStartMs ? new Date(occ.nextStartMs).toISOString() : null },
    params: policy.params, ahus: report,
  };
  writeJsonAtomic(path.join(o.root, STATUS_FILE), status);
  return status;
}

/**
 * Cancel every optimal start command (scope cleared or hook disabled by hand).
 * @param {any} client
 */
async function releaseAll(client) {
  const listed = await client.listCommands();
  const ours = ((listed && listed.commands) || []).filter((/** @type {any} */ c) => String(c.name).startsWith(COMMAND_PREFIX));
  for (const c of ours) await client.cancelCommand(c.id);
  return { cancelled: ours.map((/** @type {any} */ c) => c.name) };
}

module.exports = { runOptimalStart, releaseAll, policyOf, criticalZones, sampleZones, OA_ROLE, STATE_FILE, STATUS_FILE, OUTPUT_ROLES, COMMAND_PREFIX };
