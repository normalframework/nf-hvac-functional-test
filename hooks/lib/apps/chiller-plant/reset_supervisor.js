'use strict';
/**
 * Supervisory chilled water plant reset (Guideline 36 5.20.5): the chilled water supply temperature setpoint, and the
 * differential pressure setpoint where one is allow-listed, from the LBNL CDL plant reset chain (reset_engine.js),
 * held through one NF command per plant.
 *
 * Same safety model as the airside resets and optimal start (docs/SAFETY_CLASSES.md):
 * - Served air handlers come from optimization.chiller_plant_reset.air_handlers.<plant>, not from `serves` (that would
 *   make the plant the scope parent of the air handler and change the airside gating).
 * - Off by default: a plant is only touched when the per-site scope enables it for optimization and
 *   optimization.chiller_plant_reset.outputs allow-lists the output with a min and max. Only plants that bind
 *   supply_chilled_water_temperature_setpoint count as chilled water plants; a hot water plant is left alone.
 * - Dry run unless both the site config and optimization.chiller_plant_reset say dry_run false.
 * - Functional tests pre-empt: while a run is active every plant is released.
 * - Watchdog: a missing or stale pump status releases the plant. An air handler without fresh supply air temperature
 *   and setpoint sends no requests that minute.
 * - Clamps: every value is clamped to the allow-list range and the role limits (3..20 degC, 0..500 kPa).
 * - With every chilled water pump off the plant is released (the CDL reset is 0 then and the plant's own setpoint
 *   applies).
 * - Priority: the same gate as the airside hook. Each command has a lease, renewed every run.
 */

const path = require('node:path');
const Scope = require('../../core/scope');
const { readJson, writeJsonAtomic } = require('../../core/persist');
const { clampOutput } = require('../../core/supervisory');
const Airside = require('../airside-g36/supervisor');
const Engine = require('./reset_engine');

const STATE_FILE = 'chwreset-state.json';
const STATUS_FILE = 'chwreset-status.json';
const COMMAND_PREFIX = 'chwreset-';
const OUTPUT_ROLES = Object.freeze({ chwsSpC: 'supply_chilled_water_temperature_setpoint', dpSpPa: 'chilled_water_pressure_delta_setpoint' });
const ROLE_LIMITS = Object.freeze({
  supply_chilled_water_temperature_setpoint: { min: 3, max: 20 },
  chilled_water_pressure_delta_setpoint: { min: 0, max: 500000 },
});
const PUMP_ROLES = ['chilled_water_pump_operating_status', 'pump_operating_status'];
const REQUEST_ROLES = ['chilled_water_reset_request_count'];
const AHU_ROLES = Object.freeze({
  tSup: ['air_handling_unit_discharge_air_temperature', 'discharge_air_temperature'],
  tSupSet: ['discharge_air_temperature_setpoint'],
  uCoo: ['cooling_valve_position_command', 'cooling_valve_position'],
});
/** Parameter key in the site config -> engine key. */
const PARAM_KEYS = Object.freeze({
  del_tim_s: 'delTim', hol_tim_s: 'holTim', sample_period_s: 'samplePeriod', tri_amo: 'triAmo', res_amo: 'resAmo', max_res: 'maxRes',
  num_ign_req: 'numIgnReq', chws_min_c: 'chwsMinC', chws_max_c: 'chwsMaxC', dp_min_pa: 'dpMinPa', dp_max_pa: 'dpMaxPa',
});

/** @param {any} item @param {readonly string[]} roles */
function pickRole(item, roles) {
  for (const r of roles) {
    const b = item && item.points && item.points[r];
    if (b && typeof b.uuid === 'string') return { role: r, uuid: b.uuid, layer: b.layer || 'hpl:bacnet:1' };
  }
  return null;
}

/** @param {any} config */
function policyOf(config) {
  const a = (config && config.optimization && config.optimization.chiller_plant_reset) || {};
  /** @type {Map<string, { min: number, max: number }>} */
  const outputs = new Map();
  for (const o of Array.isArray(a.outputs) ? a.outputs : []) {
    if (o && typeof o.equipment === 'string' && Object.values(OUTPUT_ROLES).includes(o.role) && Number.isFinite(o.min) && Number.isFinite(o.max) && o.min <= o.max) {
      outputs.set(`${o.equipment}|${o.role}`, { min: o.min, max: o.max });
    }
  }
  /** @type {Record<string, number>} */
  const params = { ...Engine.DEFAULTS };
  for (const [k, e] of Object.entries(PARAM_KEYS)) {
    const v = a[k];
    const b = /** @type {any} */ (Engine.BOUNDS)[e];
    if (typeof v === 'number' && Number.isFinite(v) && v >= b[0] && v <= b[1]) params[e] = v;
  }
  if (params.chwsMinC >= params.chwsMaxC) { params.chwsMinC = Engine.DEFAULTS.chwsMinC; params.chwsMaxC = Engine.DEFAULTS.chwsMaxC; }
  if (params.dpMinPa > params.dpMaxPa) { params.dpMinPa = Engine.DEFAULTS.dpMinPa; params.dpMaxPa = Engine.DEFAULTS.dpMaxPa; }
  /** @type {Map<string, string[]>} Air handlers each plant serves. Listed here, not in the plant's `serves`, so a
   *  plant never becomes the scope parent of an air handler. */
  const airHandlers = new Map();
  for (const [k, v] of Object.entries(a.air_handlers && typeof a.air_handlers === 'object' ? a.air_handlers : {})) {
    if (Array.isArray(v)) airHandlers.set(k, v.filter((x) => typeof x === 'string'));
  }
  return {
    outputs,
    airHandlers,
    params,
    priority: a.priority,
    ftPriority: config && config.write && Number.isInteger(config.write.bacnet_priority) ? config.write.bacnet_priority : 8,
    sharedPriority: a.shared_priority === true,
    maxAgeS: Number.isFinite(a.max_input_age_s) ? a.max_input_age_s : 300,
    leaseS: Number.isFinite(a.command_lease_s) ? a.command_lease_s : 180,
    dryRun: !(config && config.dry_run === false) || a.dry_run !== false,
  };
}

/**
 * One hook run over every chilled water plant in the site config.
 * @param {{ client: any, root: string, config: any, scope: any, nowMs: number, servicePriority?: number | null, ftActive?: boolean }} o
 */
async function runChillerPlantReset(o) {
  const statePath = path.join(o.root, STATE_FILE);
  const state = readJson(statePath) || { plants: {} };
  if (!state.plants) state.plants = {};
  const config = o.config;
  const policy = policyOf(config);
  const ftActive = o.ftActive === undefined ? Airside.functionalTestActive(o.root) : o.ftActive;
  const scoped = config ? Scope.applyToConfig(config, o.scope, 'optimization') : { config: null, kept: [] };
  const kept = new Set(scoped.kept || []);
  const all = (config && Array.isArray(config.equipment)) ? config.equipment : [];
  const byId = new Map(all.map((/** @type {any} */ e) => [e.id, e]));
  const plants = all.filter((/** @type {any} */ e) => e.type === 'plant' && pickRole(e, [OUTPUT_ROLES.chwsSpC]));
  const gate = Airside.priorityGate(/** @type {any} */ (policy), o.servicePriority === undefined ? null : o.servicePriority);
  const nowS = Math.round(o.nowMs / 1000);
  /** @type {any[]} */
  const report = [];
  for (const plant of plants) {
    const prev = state.plants[plant.id] || {};
    /** @type {any} */
    const row = { id: plant.id, in_scope: kept.has(plant.id), action: 'none', reason: '', pumps: [], requests: null, request_source: null, ahus: [], setpoints: {}, writes: [] };
    const finish = () => { state.plants[plant.id] = prev; report.push(row); };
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

    const pumpRefs = PUMP_ROLES.map((r) => pickRole(plant, [r])).filter(Boolean);
    const reqRef = pickRole(plant, REQUEST_ROLES);
    // Air handlers this plant serves (optimization.chiller_plant_reset.air_handlers), in that order: each keeps its own
    // request block, so the order must stay fixed.
    const ahuIds = (policy.airHandlers.get(plant.id) || []).filter((/** @type {string} */ id) => byId.has(id) && byId.get(id).type === 'ahu');
    const ahus = ahuIds.map((/** @type {string} */ id) => {
      const item = byId.get(id);
      return { id, in_scope: kept.has(id), tSup: pickRole(item, AHU_ROLES.tSup), tSupSet: pickRole(item, AHU_ROLES.tSupSet), uCoo: pickRole(item, AHU_ROLES.uCoo) };
    });
    const refs = [...pumpRefs, reqRef, ...ahus.flatMap((a) => [a.tSup, a.tSupSet, a.uCoo])].filter(Boolean);
    let readings;
    try {
      readings = await Airside.readAll(o.client, /** @type {any} */ (refs), o.nowMs);
    } catch (e) {
      await release(`read_failed:${e instanceof Error ? e.message : e}`);
      finish();
      continue;
    }
    const fresh = (/** @type {any} */ ref) => {
      const r = ref ? readings.get(ref.uuid) : undefined;
      if (!r || r.value === null || r.ts === null || o.nowMs - r.ts > policy.maxAgeS * 1000) return null;
      return r.value === true ? 1 : r.value === false ? 0 : Number(r.value);
    };
    const pumps = pumpRefs.map((ref) => fresh(ref));
    row.pumps = pumps;
    if (!pumpRefs.length) { await release('no_pump_status'); finish(); continue; }
    if (pumps.some((v) => v === null || !Number.isFinite(v))) { await release('watchdog:pump_status'); finish(); continue; }
    const pumpsOn = pumps.map((v) => Number(v) >= 0.5);

    const req = fresh(reqRef);
    /** @type {(import('./reset_engine').AhuSample | null)[]} */
    const ahuSamples = ahus.map((a) => {
      const tSup = fresh(a.tSup);
      const tSupSet = fresh(a.tSupSet);
      const valve = fresh(a.uCoo);
      row.ahus.push({ id: a.id, in_scope: a.in_scope, tSup, tSupSet, valve_pct: valve, valve_bound: Boolean(a.uCoo) });
      // Only in-scope air handlers send requests; a missing cooling valve counts as 0 (requests then come from the
      // supply air temperature alone).
      if (!a.in_scope || tSup === null || tSupSet === null) return null;
      return { tSup, tSupSet, uCoo: valve === null ? 0 : Math.max(0, Math.min(1, valve / 100)) };
    });
    /** @type {import('./reset_engine').Sample} */
    const sample = { t: nowS, pumps: pumpsOn, ahus: ahuSamples, req: reqRef ? req : null };
    const history = Engine.trimHistory([...(prev.history || []).filter((/** @type {any} */ h) => h.t < nowS), sample]);
    prev.history = history;
    const out = Engine.replay(history, policy.params);
    row.requests = out.requests;
    row.request_source = reqRef ? 'chilled_water_reset_request_count' : 'air_handler_plant_requests';
    row.setpoints = { reset: out.reset, chwsSpC: out.chwsSpC, dpSpPa: out.dpSpPa };
    if (!pumpsOn.some(Boolean)) { await release('pumps_off'); finish(); continue; }

    /** @type {{ role: string, uuid: string, layer: string, value: number }[]} */
    const writes = [];
    for (const [key, role] of Object.entries(OUTPUT_ROLES)) {
      const allowed = policy.outputs.get(`${plant.id}|${role}`);
      const ref = pickRole(plant, [role]);
      const v = /** @type {any} */ (out)[key];
      if (!allowed || !ref || v === null || !Number.isFinite(v)) continue;
      const lim = ROLE_LIMITS[/** @type {keyof typeof ROLE_LIMITS} */ (role)];
      const c = clampOutput(Number(v), { min: Math.max(allowed.min, lim.min), max: Math.min(allowed.max, lim.max) });
      if (c.value === null) continue;
      writes.push({ role, uuid: ref.uuid, layer: ref.layer, value: Math.round(c.value * 100) / 100 });
    }
    if (!writes.length) { await release('no_allowed_outputs'); finish(); continue; }
    if (policy.dryRun) { await release('dry_run'); row.action = 'dry_run'; row.writes.push(...writes.map((w) => ({ kind: 'would_write', ...w }))); finish(); continue; }
    if (!gate.ok) { await release(String(gate.reason)); finish(); continue; }
    try {
      const held = await Airside.holdCommand(o.client, prev.command, `${COMMAND_PREFIX}${plant.id}`, policy.leaseS, o.nowMs);
      prev.command = { id: held.id, name: held.name };
      // NF refuses a second cancel_on_conflict write to a point the command already holds: later value updates go
      // with cancel_on_conflict false (same as the airside hook).
      const freshW = writes.filter((w) => !held.active.has(w.uuid));
      const update = writes.filter((w) => held.active.has(w.uuid));
      /** @type {any[]} */
      const errors = [];
      for (const [batch, coc] of /** @type {[any[], boolean][]} */ ([[freshW, true], [update, false]])) {
        if (!batch.length) continue;
        const reply = await o.client.writeInCommand({
          command_id: held.id,
          cancel_on_conflict: coc,
          writes: batch.map((w) => ({ point: { uuid: w.uuid, layer: w.layer }, priority: gate.priority, value: { real: w.value } })),
        });
        errors.push(...((reply && reply.errors) || []));
      }
      row.action = errors.length ? 'write_failed' : 'write';
      row.reason = errors.length ? JSON.stringify(errors[0]).slice(0, 200) : '';
      row.writes.push(...writes.map((w) => ({ kind: 'write', priority: gate.priority, command: held.name, ...w })));
    } catch (e) {
      row.action = 'write_failed';
      row.reason = e instanceof Error ? e.message : String(e);
    }
    finish();
  }
  state.updated_ms = o.nowMs;
  writeJsonAtomic(statePath, state);
  const status = { ts: new Date(o.nowMs).toISOString(), dry_run: policy.dryRun, ft_active: ftActive, priority: gate, params: policy.params, plants: report };
  writeJsonAtomic(path.join(o.root, STATUS_FILE), status);
  return status;
}

/**
 * Cancel every chilled water reset command (scope cleared or hook disabled by hand).
 * @param {any} client
 */
async function releaseAll(client) {
  const listed = await client.listCommands();
  const ours = ((listed && listed.commands) || []).filter((/** @type {any} */ c) => String(c.name).startsWith(COMMAND_PREFIX));
  for (const c of ours) await client.cancelCommand(c.id);
  return { cancelled: ours.map((/** @type {any} */ c) => c.name) };
}

module.exports = { runChillerPlantReset, releaseAll, policyOf, STATE_FILE, STATUS_FILE, OUTPUT_ROLES, COMMAND_PREFIX, PARAM_KEYS };