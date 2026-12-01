'use strict';
/**
 * Site config for the office simulator, built from objects this app created (names nfft-sim.*) and nothing
 * else. Roles come from nfft's own Haystack role map, the same path a real site's tags take. Written by the sim
 * hook to the app state folder and used only when no siteConfig option is set and the simulator is armed, so a
 * real site always needs its own reviewed config.
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadHaystackModel } = require('../core/model');
const { getRole, roleAllowsWrite } = require('../core/roles');

const FILE = 'sim-site-config.json';
/**
 * Operator additions the sim hook keeps across its rewrites of FILE. Only optimization.optimal_start is taken from it
 * (the occupancy schedule and outputs are a choice per test, not something the catalog can know).
 */
const OVERLAY_FILE = 'sim-site-overlay.json';
const LAYER = 'hpl:bacnet:1';

/** Site-config ids are snake case: nfft-sim-vav-1-01 -> vav_1_01. @param {string} id */
const configId = (id) => id.replace(/^nfft-sim-/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();

/** @param {any} o */
function nameOf(o) {
  const p = (o.props || []).find((/** @type {any} */ x) => x.property === 'PROP_OBJECT_NAME');
  return (p && p.value && p.value.characterString) || '';
}

/** @param {string} markers */
function kindOf(markers) {
  const m = markers.split(',');
  if (m.includes('ahu')) return 'ahu';
  if (m.includes('vav')) return 'vav';
  if (m.includes('plant') || m.includes('boiler')) return 'plant';
  return null;
}

/**
 * @param {{ equipment: any[], points: any[] }} cat office catalog (sim.catalog(undefined, { layout: 'office' }))
 * @param {any} listing GET /api/v1/bacnet/local
 * @param {{ priority?: number | null }} [opts] priority: NF's command priority (BACNET_PRIORITY), so the run's
 *   priority check passes on this NF; the check itself is unchanged
 * @returns {{ config: any, bound: number, missing: string[] } | null} null until every catalog object exists
 */
function build(cat, listing, opts) {
  /** @type {Map<string, string>} */
  const uuidOf = new Map();
  for (const o of (listing && listing.objects) || []) {
    const n = nameOf(o);
    if (n.startsWith('nfft-sim.') && typeof o.uuid === 'string') uuidOf.set(n, o.uuid);
  }
  const missing = cat.points.filter((p) => !uuidOf.has(p.name)).map((p) => p.name);
  if (missing.length) return null;
  const types = new Map(cat.equipment.map((e) => [e.id, kindOf(e.markers)]));
  const equipment = cat.equipment.filter((e) => types.get(e.id)).map((e) => ({
    id: e.id, type: types.get(e.id), tags: e.markers.split(','), ahuRef: e.airRef || undefined,
  }));
  const points = cat.points.filter((p) => types.get(p.equipRef)).map((p) => ({
    uuid: uuidOf.get(p.name), layer: LAYER, equipRef: p.equipRef, unit: p.unit || null, tags: p.markers.split(','),
    attrs: { equipRef: p.equipRef },
  }));
  const model = loadHaystackModel({ equipment, points });
  let bound = 0;
  const items = model.equipment.filter((e) => e.type === 'ahu' || e.type === 'vav' || e.type === 'plant').map((e) => {
    /** @type {Record<string, any>} */
    const pts = {};
    for (const [role, b] of Object.entries(e.points)) {
      const typed = /** @type {any} */ (b);
      const r = getRole(role);
      pts[role] = typed.writable && r && roleAllowsWrite(r) ? { uuid: typed.uuid, layer: LAYER, writable: true } : { uuid: typed.uuid, layer: LAYER };
      if (typed.fallback) pts[role].bound_by = 'fallback_tags';
      bound += 1;
    }
    /** @type {any} */
    const item = { id: configId(e.id), ref: e.id, type: e.type, points: pts };
    if (e.type === 'ahu') item.serves = model.equipment.filter((v) => v.type === 'vav' && v.ahuRef === e.id).map((v) => configId(v.id));
    // One plant on the sim: it serves every box with a reheat valve.
    if (e.type === 'plant') item.serves = model.equipment.filter((v) => v.type === 'vav' && v.points.terminal_unit_heating_valve_position_command).map((v) => configId(v.id));
    return item;
  });
  const rank = (/** @type {string} */ t) => (t === 'ahu' ? 0 : t === 'plant' ? 1 : 2);
  items.sort((a, b) => (a.type === b.type ? a.id.localeCompare(b.id, undefined, { numeric: true }) : rank(a.type) - rank(b.type)));
  const vavs = items.filter((i) => i.type === 'vav').length;
  const priority = opts && Number.isInteger(opts.priority) ? opts.priority : 12;
  // Airside resets on the simulator: allow-list each AHU's writable static pressure and supply air temperature
  // setpoints. Nothing is written until the scope enables the AHU for optimization (default off). One NF writes
  // every command at its own priority, so the functional test and the resets share it; the hook releases while a
  // test is active.
  /** @type {any[]} */
  const outputs = [];
  // The vendored roles mark setpoints read-only (the functional test never writes them), so the object's own
  // writable marker decides here.
  for (const e of model.equipment.filter((x) => x.type === 'ahu')) {
    const w = (/** @type {string} */ role) => { const b = /** @type {any} */ (e.points)[role]; return !!(b && b.writable); };
    if (w('discharge_air_static_pressure_setpoint')) outputs.push({ equipment: configId(e.id), role: 'discharge_air_static_pressure_setpoint', min: 25, max: 400 });
    if (w('discharge_air_temperature_setpoint')) outputs.push({ equipment: configId(e.id), role: 'discharge_air_temperature_setpoint', min: 12, max: 18 });
  }
  const config = {
    version: 1,
    dry_run: false,
    write: { backend: 'nf_command', bacnet_priority: priority, command_lease_s: 300, keepalive_s: 60, verify_s: 30, release_retries: 6, release_backoff_s: [5, 10, 20, 40, 60, 120] },
    limits: { max_total_minutes: 150, max_tick_gap_s: 90, max_comm_failures: 3, max_boxes_overridden: Math.max(1, vavs), max_sample_age_s: 180 },
    interlocks: {
      duct_static_pressure_max_pa: 1000, mixed_air_temperature_min_c: 7, discharge_air_temperature_min_c: 5,
      zone_air_temperature_min_c: 16, zone_air_temperature_max_c: 29, fan_status_loss_abort: true,
      freeze_protection_status_abort: true, smoke_alarm_status_abort: true,
    },
    logging: { mode: 'shadow', sample_interval_s: 20, boost_period_s: 30, max_boosted_points: 60, recovery_minutes: 2 },
    plan: {
      steps: [
        { step_id: 'ahu.baseline', hold_minutes: 2 },
        { step_id: 'ahu.recirc', hold_minutes: 3, settle_minutes: 1 },
        { step_id: 'ahu.economizer', hold_minutes: 3, settle_minutes: 1, conditional: 'econ_window' },
        { step_id: 'vav.max_cool', enabled: true, hold_minutes: 5, settle_minutes: 1 },
        { step_id: 'recovery', hold_minutes: 2 },
      ],
      econ_window: { low_c: 10, high_c: 18, min_delta_k: 3, max_rh_pct: 70 },
      ahu_strategy: 'per_point',
    },
    vav_test: { strategy: 'auto_per_box', per_box_strategy: ['airflow_setpoint', 'flush_point'], ahu_mode: 'auto', batch_size: 10, batch_delay_s: 5, min_capable_boxes: 1, airflow_setpoint_default_m3s: null },
    equipment: items,
  };
  if (outputs.length) /** @type {any} */ (config).optimization = { airside: { outputs, priority, shared_priority: true, dry_run: false } };
  return { config, bound, missing };
}

/** @param {string} root */
function filePath(root) {
  return path.join(root, FILE);
}

/**
 * optimization.optimal_start from OVERLAY_FILE in the state folder, or null.
 * @param {string} root
 */
function overlay(root) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(root, OVERLAY_FILE), 'utf8'));
    const a = o && o.optimization && o.optimization.optimal_start;
    return a && typeof a === 'object' && !Array.isArray(a) ? a : null;
  } catch {
    return null;
  }
}

/** @param {string} root @param {any} config */
function save(root, config) {
  fs.mkdirSync(root, { recursive: true });
  const extra = overlay(root);
  if (extra) config = { ...config, optimization: { ...(config.optimization || {}), optimal_start: extra } };
  const target = filePath(root);
  const text = `${JSON.stringify(config, null, 1)}\n`;
  if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === text) return false;
  fs.writeFileSync(`${target}.tmp`, text);
  fs.renameSync(`${target}.tmp`, target);
  return true;
}

/** @param {string} root */
function load(root) {
  try {
    return JSON.parse(fs.readFileSync(filePath(root), 'utf8'));
  } catch {
    return null;
  }
}

module.exports = { configId, build, save, load, filePath, overlay, FILE, OVERLAY_FILE, LAYER };
