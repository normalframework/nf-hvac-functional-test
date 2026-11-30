'use strict';
/**
 * Waterside plan: the hot-water functional test, run on a plant after the airside test (test and balance order).
 *   hw.pump_dp        start the pump, prove status, differential pressure on setpoint with speed headroom
 *   hw.reheat_max     stroke every served box's reheat valve to its maximum, prove the loop holds differential
 *                     pressure at design flow and each box picks up heat
 *   hw.boiler_enable  enable the boiler, prove status, firing and supply temperature on setpoint
 * Pure: internal model plus site policy, same plan shape as plan.js, so the same runner drives it. No per-site
 * branches. Roles come from model/water_roles.js; a box bound by a fallback tag set is reported as such.
 */
const { applyDefaults, WATER_STEP_IDS } = require('../../../core/config/defaults');
const { evaluateWrite } = require('../../../core/model/writable');

const REQUIRED_PLANT_READS = ['supply_hot_water_temperature', 'return_hot_water_temperature', 'hot_water_differential_pressure'];
const REHEAT = 'terminal_unit_heating_valve_position_command';

/** @param {any} item @param {string} role */
const pointOf = (item, role) => (item && item.points ? item.points[role] || null : null);
/** @param {any} config @param {string} id @param {string} role */
function bindingOf(config, id, role) {
  const match = (config.equipment || []).find((/** @type {any} */ e) => e.id === id);
  return match && match.points ? match.points[role] : undefined;
}
/** @param {any} config @param {any} item @param {string} role */
const gate = (config, item, role) => evaluateWrite(pointOf(item, role), bindingOf(config, item.id, role));

/** @param {string} id */
const isWaterStep = (id) => WATER_STEP_IDS.includes(id);

/** @param {any} model @param {any} config */
function selectPlant(model, config) {
  const plants = model.equipment.filter((/** @type {any} */ e) => e.type === 'plant');
  if (config && config._system_id) return plants.find((/** @type {any} */ e) => e.id === config._system_id) || null;
  return plants.length === 1 ? plants[0] : null;
}

/**
 * Boxes the plant serves: its serves list, or, on a site with one plant and no relation tagged, every box with a
 * reheat valve role (the relation gap is reported).
 * @param {any} model @param {any} plant
 */
function servedBoxes(model, plant) {
  const boxes = model.equipment.filter((/** @type {any} */ e) => e.type === 'vav');
  const ids = new Set(plant.serves || []);
  if (ids.size) return { boxes: boxes.filter((/** @type {any} */ b) => ids.has(b.id)).sort(byId), inferred: false };
  const plants = model.equipment.filter((/** @type {any} */ e) => e.type === 'plant');
  if (plants.length !== 1) return { boxes: [], inferred: false };
  return { boxes: boxes.filter((/** @type {any} */ b) => pointOf(b, REHEAT)).sort(byId), inferred: true };
}
/** @param {any} a @param {any} b */
function byId(a, b) {
  return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
}

/** @param {any} plant @param {any} config */
function pumpWrites(plant, config) {
  const g = gate(config, plant, 'hot_water_pump_command');
  return g.ok ? [{ role: 'hot_water_pump_command', value: 1, equipment_id: plant.id }] : [];
}

/** @param {any[]} boxes @param {any} config */
function reheatBoxes(boxes, config) {
  let kept = 0;
  return boxes.map((b) => {
    const g = /** @type {any} */ (gate(config, b, REHEAT));
    if (!g.ok) return { equipment_id: b.id, strategy: null, reason: `${g.reason}:${REHEAT}` };
    if (kept >= config.limits.max_boxes_overridden) return { equipment_id: b.id, strategy: null, reason: 'over_box_limit' };
    kept += 1;
    const p = pointOf(b, REHEAT);
    return { equipment_id: b.id, strategy: p && p.fallback ? 'reheat_valve_fallback_tags' : 'reheat_valve', reason: null };
  });
}

/**
 * @param {any} model internal model
 * @param {any} configInput site config
 * @returns {any} plan, same shape as buildPlan
 */
function buildWaterPlan(model, configInput) {
  const config = applyDefaults(configInput || { version: 1 });
  const plant = selectPlant(model, config);
  if (!plant) return { ready: false, reason: 'plant_not_selected', equipment_id: null, kind: 'waterside', steps: [], capability: null, interlocks: [], sample_points: [] };
  const served = servedBoxes(model, plant);
  const boxes = served.boxes;
  const missing = REQUIRED_PLANT_READS.filter((r) => !pointOf(plant, r));
  /** @type {any[]} */
  const steps = [];
  let any = false;
  /** @type {any[]} */
  let perBox = [];
  for (const step of config.plan.steps) {
    const id = step.step_id;
    if (step.enabled === false) { steps.push({ step_id: id, status: 'skipped', skip_reason: 'disabled', writes: [] }); continue; }
    if (id === 'recovery') { steps.push({ step_id: id, status: 'included', skip_reason: null, writes: [] }); continue; }
    if (!isWaterStep(id)) { steps.push({ step_id: id, status: 'skipped', skip_reason: 'not_a_waterside_step', writes: [] }); continue; }
    if (missing.length) { steps.push({ step_id: id, status: 'skipped', skip_reason: `role_unbound:${missing[0]}`, writes: [] }); continue; }
    const pump = pumpWrites(plant, config);
    if (id === 'hw.pump_dp') {
      if (!pump.length) {
        const g = /** @type {any} */ (gate(config, plant, 'hot_water_pump_command'));
        steps.push({ step_id: id, status: 'skipped', skip_reason: `${g.reason}:hot_water_pump_command`, writes: [] });
        continue;
      }
      steps.push({ step_id: id, status: 'included', skip_reason: null, writes: pump });
      any = true;
      continue;
    }
    if (id === 'hw.reheat_max') {
      perBox = reheatBoxes(boxes, config);
      const capable = perBox.filter((b) => b.strategy);
      if (capable.length < config.water_test.min_capable_boxes) {
        steps.push({ step_id: id, status: 'skipped', skip_reason: boxes.length ? 'insufficient_capability' : 'no_served_boxes', writes: [], boxes: perBox });
        continue;
      }
      const value = config.water_test.reheat_valve_pct;
      steps.push({
        step_id: id, status: 'included', skip_reason: null, boxes: perBox,
        writes: [...pump, ...capable.map((b) => ({ role: REHEAT, value, equipment_id: b.equipment_id }))],
      });
      any = true;
      continue;
    }
    if (id === 'hw.boiler_enable') {
      const g = /** @type {any} */ (gate(config, plant, 'boiler_enable_command'));
      if (!g.ok) { steps.push({ step_id: id, status: 'skipped', skip_reason: `${g.reason}:boiler_enable_command`, writes: [] }); continue; }
      steps.push({ step_id: id, status: 'included', skip_reason: null, writes: [...pump, { role: 'boiler_enable_command', value: 1, equipment_id: plant.id }] });
      any = true;
    }
  }
  if (!any) for (const s of steps) if (s.step_id === 'recovery' && s.status === 'included') { s.status = 'skipped'; s.skip_reason = 'nothing_to_run'; }
  /** @type {string[]} */
  const codes = [];
  if (pointOf(plant, 'supply_hot_water_temperature')) codes.push('hw_supply_high');
  if (pointOf(plant, 'hot_water_differential_pressure')) codes.push('hw_dp_high');
  if (boxes.some((b) => pointOf(b, 'zone_air_temperature'))) codes.push('zone_out_of_band');
  if (codes.length) codes.push('stale_data');
  codes.push('override_conflict');
  /** @type {any[]} */
  const sample = [];
  for (const item of [plant, ...boxes]) {
    for (const p of Object.values(item.points || {})) {
      const t = /** @type {any} */ (p);
      sample.push({ equipment_id: item.id, role: t.role, uuid: t.uuid, layer: t.layer });
    }
  }
  return {
    ready: missing.length === 0 && any,
    reason: missing.length ? `role_unbound:${missing[0]}` : any ? null : 'nothing_to_run',
    kind: 'waterside',
    equipment_id: plant.id,
    steps,
    capability: {
      water: {
        boxes_total: boxes.length,
        boxes_capable: perBox.filter((b) => b.strategy).length,
        boxes_inferred: served.inferred,
        per_box: perBox,
        pump_command: pumpWrites(plant, config).length > 0,
        boiler_enable: gate(config, plant, 'boiler_enable_command').ok,
      },
    },
    interlocks: codes,
    sample_points: sample,
  };
}

module.exports = { buildWaterPlan, isWaterStep, REQUIRED_PLANT_READS, REHEAT };
