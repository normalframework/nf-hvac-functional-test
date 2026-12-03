'use strict';

/**
 * EnergyPlus co-simulation binding for the office simulator layout. Pure: no I/O.
 *
 * The plant is whatever EnergyPlus model the layout's `eplus` block names (model id, version, design points per
 * air handler and plant, `eplus_vav` per zone); the first instance is the ACME office model from
 * normalframework/alfalfa-energyplus-worker PR #16. It is stepped one timestep at a time behind the co-sim HTTP contract
 * of PR #17 (nf_bridge/docs/cosim-http-contract.md, plus `equipment_id` on every row). Each plugin point keeps its NF name (nfft-sim.<equip>.<point>) and maps here to an EnergyPlus
 * equipment id and the role the functional-test hooks bind, with where its value comes from:
 *
 * - energyplus: an EnergyPlus output read after the step;
 * - derived: computed from EnergyPlus outputs (fan status from supply airflow, damper feedback from the outdoor air
 *   fraction, pump speed from loop flow);
 * - synthetic: not modelled by EnergyPlus (duct static pressure, HW differential pressure) and computed here from
 *   EnergyPlus flows and the design curves below;
 * - design: an EnergyPlus design value (box maximum airflow);
 * - setpoint: a sim parameter held at its present value (static and DP setpoints the BAS would own);
 * - command: a commandable point; `actuated` says whether EnergyPlus uses it.
 */

const office = require('./sim_office.js');

const E = office.LAYOUT.eplus || null;
const MODEL_ID = E ? String(E.model_id) : '';

/** Engine codes written to nfft-sim.<ahu>.sim-engine so the page can tell the plant apart. A co-sim service counts as
 * EnergyPlus only when its session says engine "energyplus" and mode "live" (never a replay). BOPTEST is a separate
 * controls-benchmark plant (modelled duct static and terminal dampers), never labelled as EnergyPlus. */
const ENGINE = Object.freeze({ js: 0, energyplus: 1, external: 2, fake: 3, boptest: 4 });

/**
 * Label for an engine code, naming the model and EnergyPlus version from the layout's data model.
 * @param {number} code
 * @param {{ model_id?: string, energyplus_version?: string, timestep_minutes?: number, step_seconds?: number, testcase?: string, physics_stack?: { hvac?: string, envelope?: string, energyplus_version?: string|null } } | null} [model] defaults to the layout's `eplus` block
 */
function engineLabel(code, model) {
  const m = model || E || {};
  const step = `${m.timestep_minutes || 1}-min`;
  if (code === ENGINE.energyplus) return `EnergyPlus ${m.energyplus_version || ''} live ${step} co-sim, model ${m.model_id || 'unknown'}`.replace(/\s+/g, ' ');
  if (code === ENGINE.external) return `External co-sim service, model ${m.model_id || 'unknown'} (the service did not report a live EnergyPlus engine)`;
  if (code === ENGINE.fake) return 'Fake co-sim (contract test double, not EnergyPlus)';
  if (code === ENGINE.boptest) {
    const bop = /** @type {{ testcase?: string, step_seconds?: number, physics_stack?: { hvac?: string, envelope?: string, energyplus_version?: string|null } }} */ (m);
    const caseId = bop.testcase || m.model_id || 'testcase';
    const cadence = Number(bop.step_seconds) > 0 ? `${bop.step_seconds}-s` : step;
    const stack = bop.physics_stack || {};
    const declared = [stack.hvac, stack.envelope, stack.energyplus_version ? `EnergyPlus ${stack.energyplus_version}` : null].filter(Boolean).join('; ');
    return `BOPTEST ${cadence} controls benchmark · ${caseId} (declared stack: ${declared || 'unspecified'})`;
  }
  return 'JS teaching plant (not EnergyPlus)';
}

/**
 * Fan and duct curve for the synthetic duct static of one air handler, from its EnergyPlus fan's design point
 * (layout `eplus.ahus.<id>`: rated rise and design flow). Fan total pressure p = s^2 p0 - a Q^2 (the rated rise at
 * design flow and full speed, p0 = 4/3 of it), duct static at the sensor = p - b Q^2 (250 Pa at the design point).
 * @param {string} [ahuId] defaults to the first air handler in the layout
 */
function fanCurve(ahuId) {
  const all = (E && E.ahus) || {};
  const d = all[ahuId || Object.keys(all)[0]];
  if (!d) return null;
  const q = Number(d.design_supply_m3s);
  const dp = Number(d.fan_design_pressure_pa);
  const p0 = Math.round(dp * 4 / 3);
  return Object.freeze({ p0, a: Math.round(((p0 - dp) / (q * q)) * 1000) / 1000, b: Math.round(((dp - 250) / (q * q)) * 1000) / 1000, eta: 0.7, minSpeed: 0.25, designFlowM3s: q, designPressurePa: dp });
}

/**
 * Pump and loop curve for the synthetic HW differential pressure of one plant, from its EnergyPlus pump (layout
 * `eplus.hw_plants.<id>`: rated head and flow). Shutoff head h0 = 1.4 x rated; dp at the sensor = s^2 h0 - k Q^2,
 * sized so the loop holds 40 kPa at design flow at 90 % speed.
 * @param {string} [plantId] defaults to the first plant in the layout
 */
function pumpCurve(plantId) {
  const all = (E && E.hw_plants) || {};
  const d = all[plantId || Object.keys(all)[0]];
  if (!d) return null;
  const q = Number(d.pump_design_flow_ls);
  const head = Number(d.pump_design_head_kpa);
  const h0 = Math.round(head * 1.4);
  return Object.freeze({ h0, k: Math.round(((0.81 * h0 - 40) / (q * q)) * 10) / 10, minSpeed: 0.3, designFlowLs: q, designHeadKpa: head, branchDpKpa: 40 });
}

const FAN = fanCurve();
const PUMP = pumpCurve();

/** @type {Record<string, { role: string, dir: 'actuator'|'sensor', src: string, actuated?: boolean }>} */
const RTU = {
  oat: { role: 'outdoor_air_intake_temperature', dir: 'sensor', src: 'energyplus' },
  rat: { role: 'return_air_temperature', dir: 'sensor', src: 'energyplus' },
  'ra-rh': { role: 'return_air_humidity', dir: 'sensor', src: 'energyplus' },
  mat: { role: 'mixed_air_temperature', dir: 'sensor', src: 'energyplus' },
  dat: { role: 'discharge_air_temperature', dir: 'sensor', src: 'energyplus' },
  // Commandable: a held value goes to the model's supply air temperature setpoint actuator (passthrough in the
  // binding); released, the model's own setpoint manager runs and the present value stays where it was written.
  'dat-sp': { role: 'discharge_air_temperature_setpoint', dir: 'actuator', src: 'command', actuated: true },
  dsp: { role: 'discharge_air_static_pressure', dir: 'sensor', src: 'synthetic' },
  // Commandable but not in EnergyPlus: the synthetic static loop below holds whatever is written here.
  'dsp-sp': { role: 'discharge_air_static_pressure_setpoint', dir: 'sensor', src: 'setpoint' },
  'sf-speed': { role: 'supply_fan_speed_command', dir: 'actuator', src: 'command', actuated: false },
  'sf-cmd': { role: 'supply_fan_command', dir: 'actuator', src: 'command', actuated: true },
  'oa-dmp-cmd': { role: 'outdoor_air_intake_damper_position_command', dir: 'actuator', src: 'command', actuated: true },
  'htg-stg1-cmd': { role: 'heating_stage_1_command', dir: 'actuator', src: 'command', actuated: true },
  'clg-cap': { role: 'cooling_valve_position', dir: 'sensor', src: 'energyplus' },
  'sf-status': { role: 'supply_fan_operating_status', dir: 'sensor', src: 'derived' },
  'sf-speed-fb': { role: 'supply_fan_speed_feedback', dir: 'sensor', src: 'synthetic' },
  'oa-dmp': { role: 'outdoor_air_flow_fraction', dir: 'sensor', src: 'derived' },
  'ra-dmp-cmd': { role: 'return_damper_position_command', dir: 'actuator', src: 'command', actuated: true },
  'ra-dmp': { role: 'return_damper_position', dir: 'sensor', src: 'synthetic' },
  'clg-vlv-cmd': { role: 'cooling_valve_position_command', dir: 'actuator', src: 'command', actuated: true },
  'clg-vlv': { role: 'cooling_valve_position', dir: 'sensor', src: 'energyplus' },
  'htg-vlv-cmd': { role: 'heating_valve_position_command', dir: 'actuator', src: 'command', actuated: true },
  'htg-vlv': { role: 'heating_valve_position', dir: 'sensor', src: 'energyplus' },
  'sim-engine': { role: 'sim_engine', dir: 'sensor', src: 'engine' },
  'sim-clock': { role: 'sim_clock', dir: 'sensor', src: 'engine' },
};

/** @type {typeof RTU} */
const PLANT = {
  'hws-t': { role: 'supply_hot_water_temperature', dir: 'sensor', src: 'energyplus' },
  'hwr-t': { role: 'return_hot_water_temperature', dir: 'sensor', src: 'energyplus' },
  dp: { role: 'hot_water_differential_pressure', dir: 'sensor', src: 'synthetic' },
  'pump-speed': { role: 'hot_water_pump_speed_command', dir: 'actuator', src: 'command', actuated: true },
  'blr-fire': { role: 'boiler_firing_rate', dir: 'sensor', src: 'energyplus' },
  'pump-cmd': { role: 'hot_water_pump_command', dir: 'actuator', src: 'command', actuated: true },
  'pump-status': { role: 'pump_operating_status', dir: 'sensor', src: 'derived' },
  'pump-speed-fb': { role: 'hot_water_pump_speed', dir: 'sensor', src: 'synthetic' },
  'dp-sp': { role: 'hot_water_differential_pressure_setpoint', dir: 'sensor', src: 'setpoint' },
  'hw-flow': { role: 'hot_water_flow', dir: 'sensor', src: 'energyplus' },
  'hws-sp': { role: 'supply_hot_water_temperature_setpoint', dir: 'sensor', src: 'energyplus' },
  'blr-en-cmd': { role: 'boiler_enable_command', dir: 'actuator', src: 'command', actuated: true },
  'blr-status': { role: 'boiler_operating_status', dir: 'sensor', src: 'derived' },
};

/** @type {typeof RTU} */
const VAV = {
  zat: { role: 'zone_air_temperature', dir: 'sensor', src: 'energyplus' },
  'zat-sp': { role: 'zone_air_temperature_setpoint', dir: 'sensor', src: 'energyplus' },
  flow: { role: 'discharge_air_volume_flow_rate', dir: 'sensor', src: 'energyplus' },
  'flow-sp': { role: 'discharge_air_volume_flow_rate_setpoint', dir: 'actuator', src: 'command', actuated: true },
  dat: { role: 'discharge_air_temperature', dir: 'sensor', src: 'energyplus' },
  'dmp-cmd': { role: 'damper_position_command', dir: 'actuator', src: 'command', actuated: false },
  'rh-cmd': { role: 'terminal_unit_heating_valve_position_command', dir: 'actuator', src: 'command', actuated: true },
  'flow-max': { role: 'discharge_air_volume_flow_rate_maximum', dir: 'sensor', src: 'design' },
  dmp: { role: 'damper_position', dir: 'sensor', src: 'energyplus' },
  'clg-loop': { role: 'zone_cooling_loop_output', dir: 'sensor', src: 'energyplus' },
  'purge-cmd': { role: 'purge_operating_mode_command', dir: 'actuator', src: 'command', actuated: true },
};

/** Plugin VAV id -> co-sim equipment id (layout zone `eplus_vav`), and back. */
const VAV_TO_EPLUS = Object.freeze(Object.fromEntries(office.LAYOUT.zones.filter((/** @type {any} */ z) => z.eplus_vav).map((/** @type {any} */ z) => [z.vav, z.eplus_vav])));
/** @type {Map<string, 'ahu'|'plant'|'vav'>} */
const KIND = new Map();
for (const a of office.LAYOUT.ahus) KIND.set(a.id, 'ahu');
for (const p of office.LAYOUT.hw_plants || []) KIND.set(p.id, 'plant');
for (const z of office.LAYOUT.zones) KIND.set(z.vav, 'vav');
const EPLUS_TO_VAV = Object.freeze(Object.fromEntries(Object.entries(VAV_TO_EPLUS).map(([k, v]) => [v, k])));

/**
 * Binding of one catalog point (sourceId like "vav-1-01.flow-sp").
 * @param {string} sourceId
 * @param {boolean} [writable] a vendor-b box's airflow setpoint is read only: then it is a derived sensor
 * @returns {{ sourceId: string, equipment_id: string, role_id: string, dir: 'actuator'|'sensor', src: string, actuated: boolean } | null}
 */
function bind(sourceId, writable) {
  const dot = sourceId.indexOf('.');
  const equip = sourceId.slice(0, dot);
  const suffix = sourceId.slice(dot + 1);
  // Equipment kind from the layout (its air handlers, plants and zone boxes), not from the id's spelling.
  const kind = KIND.get(equip);
  const table = kind === 'ahu' ? RTU : kind === 'plant' ? PLANT : kind === 'vav' ? VAV : null;
  const row = table && table[suffix];
  if (!row) return null;
  const eq = kind === 'vav' ? VAV_TO_EPLUS[equip] : equip;
  if (!eq) return null;
  if (suffix === 'flow-sp' && writable === false) {
    return { sourceId, equipment_id: eq, role_id: row.role, dir: 'sensor', src: 'derived', actuated: false };
  }
  return { sourceId, equipment_id: eq, role_id: row.role, dir: row.dir, src: row.src, actuated: Boolean(row.actuated) };
}

/**
 * Bindings for a whole catalog.
 * @param {{ points: any[] }} cat
 */
function bindings(cat) {
  return cat.points.map((p) => bind(p.sourceId, /(^|,)writable(,|$)/.test(p.markers))).filter((b) => b !== null);
}

const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Math.max(lo, Math.min(hi, v));
const r1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;
const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
const num = (/** @type {any} */ v, /** @type {number} */ d) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

/**
 * Actuator rows for the co-sim from the present values and which of them hold a command (an active priority slot).
 * A point with no command sends null, which releases the actuator and hands control back to the model's sequence.
 * The heating stage command folds into the heating command (stage 1 = 30 %), as the teaching plant does.
 * @param {any[]} binds bindings(cat)
 * @param {Record<string, number>} values sourceId -> present value
 * @param {Set<string> | string[]} commanded sourceIds with an active priority slot
 */
function actuatorRows(binds, values, commanded) {
  const held = commanded instanceof Set ? commanded : new Set(commanded || []);
  /** @type {{ equipment_id: string, role_id: string, value: number | null, unit: string }[]} */
  const rows = [];
  /** @type {Map<string, any>} */
  const byId = new Map(binds.map((b) => [b.sourceId, b]));
  for (const b of binds) {
    if (b.dir !== 'actuator' || !b.actuated || b.role_id === 'heating_stage_1_command') continue;
    let value = held.has(b.sourceId) ? num(values[b.sourceId], 0) : null;
    if (b.role_id === 'heating_valve_position_command') {
      const stage = `${b.sourceId.split('.')[0]}.htg-stg1-cmd`;
      if (byId.has(stage) && held.has(stage)) value = Math.max(value ?? 0, num(values[stage], 0) >= 0.5 ? 30 : 0);
    }
    const unit = b.role_id === 'discharge_air_volume_flow_rate_setpoint' ? 'L/s' : b.role_id.endsWith('temperature_setpoint') ? 'C' : '%';
    rows.push({ equipment_id: b.equipment_id, role_id: b.role_id, value, unit });
  }
  return rows;
}

/** SI value in the plugin's unit from a co-sim row. @param {{ value: number, unit?: string }} row @param {string} want */
function toPluginUnit(row, want) {
  const u = String(row.unit || '').replace('³', '3');
  const v = Number(row.value);
  if (want === 'L/s' && u === 'm3/s') return v * 1000;
  if (want === 'm³/s' && u === 'L/s') return v / 1000;
  if (want === 'kPa' && u === 'Pa') return v / 1000;
  if (want === '°C' && (u === 'K')) return v - 273.15;
  return v;
}

/**
 * Quality of one plugin point after a co-sim step. Only `ok` and `derived` values are eligible as test evidence:
 * - ok: an EnergyPlus output read after this step (unit conversions recorded in `transform`);
 * - derived: computed only from valid outputs of this step (the rule is in `transform`);
 * - invalid: the service sent nothing usable for this step; the point has no value (never the previous or a
 *   teaching-plant value);
 * - synthetic: not modelled by EnergyPlus, computed here from design curves; illustration, not evidence;
 * - held: a setpoint the BAS would own, kept at its present value; command: a commandable point; engine: labels.
 * @typedef {{ status: 'ok'|'derived'|'invalid'|'synthetic'|'held'|'command'|'engine', source: string, unit?: string, transform?: string, from?: string[], reason?: string }} PointQuality
 */

/** Statuses a functional-test check may score. */
const ELIGIBLE = Object.freeze(new Set(['ok', 'derived']));

/**
 * Next sensor values from one co-sim step, with a quality record per point. EnergyPlus-sourced points take this
 * step's output or have no value; derived points are computed only from valid outputs; synthetic and held points are
 * labelled as such. Commanded points keep their present values.
 * @param {{ points: any[] }} cat
 * @param {Record<string, number>} values present values (sourceId -> number) before the step
 * @param {{ equipment_id: string, role_id: string, value: number | null, unit?: string, quality?: string, transform?: string, source?: string }[]} outputs
 *   co-sim outputs after the step in plugin roles (a row without `quality` is good when its value is finite)
 * @param {{ engine?: number, clockMin?: number }} [meta]
 * @returns {{ values: Record<string, number>, quality: Record<string, PointQuality> }}
 */
function observe(cat, values, outputs, meta) {
  /** @type {Record<string, number>} */
  const next = { ...values };
  /** @type {Record<string, PointQuality>} */
  const quality = {};
  const binds = bindings(cat);
  /** @type {Map<string, any>} */
  const out = new Map();
  for (const o of outputs) {
    const finite = o.value !== null && o.value !== undefined && Number.isFinite(Number(o.value));
    const good = o.quality === undefined ? finite : o.quality === 'ok' && finite;
    if (good) out.set(`${o.equipment_id}|${o.role_id}`, o);
  }
  const unitOf = new Map(cat.points.map((p) => [p.sourceId, p.unit || '']));
  const get = (/** @type {string} */ eq, /** @type {string} */ role) => out.get(`${eq}|${role}`);
  const invalid = (/** @type {string} */ sid, /** @type {string} */ reason) => {
    delete next[sid];
    quality[sid] = { status: 'invalid', source: 'none', reason };
  };
  for (const b of binds) {
    if (b.src === 'command') quality[b.sourceId] = { status: 'command', source: 'command' };
    else if (b.src === 'setpoint') quality[b.sourceId] = { status: 'held', source: 'present value (not EnergyPlus)' };
    else if (b.src === 'design') quality[b.sourceId] = { status: 'held', source: 'design value' };
    if (b.src !== 'energyplus') continue;
    const role = b.role_id === 'discharge_air_temperature_setpoint_effective' ? 'discharge_air_temperature_setpoint' : b.role_id;
    const row = get(b.equipment_id, role);
    if (!row) { invalid(b.sourceId, `no valid ${b.equipment_id}/${role} this step`); continue; }
    const want = unitOf.get(b.sourceId) || '';
    next[b.sourceId] = r2(toPluginUnit(row, want));
    const conv = String(row.unit || '') && String(row.unit || '').replace('³', '3') !== want.replace('³', '3') ? `${row.unit} to ${want}` : '';
    quality[b.sourceId] = { status: 'ok', source: String(row.source || 'energyplus'), unit: want, transform: [row.transform && row.transform !== 'identity' ? row.transform : '', conv].filter(Boolean).join(', ') || undefined };
  }
  for (const ahu of office.LAYOUT.ahus) {
    const a = ahu.id;
    const qRow = get(a, 'supply_air_volume_flow_rate');
    const q = qRow ? toPluginUnit(qRow, 'm³/s') : null;
    const on = q !== null && q > 0.05;
    if (q === null) {
      invalid(`${a}.sf-status`, 'no valid supply airflow this step');
      invalid(`${a}.sf-speed-fb`, 'no valid supply airflow this step');
      invalid(`${a}.dsp`, 'no valid supply airflow this step');
    } else {
      next[`${a}.sf-status`] = on ? 1 : 0;
      quality[`${a}.sf-status`] = { status: 'derived', source: 'energyplus', from: ['supply_air_volume_flow_rate'], transform: 'on when supply airflow > 0.05 m3/s' };
      const sp = num(values[`${a}.dsp-sp`], 175);
      const fan = fanCurve(a) || FAN;
      if (fan) {
        const k = fan.a + fan.b;
        // Synthetic static loop (the BAS's): the speed that holds the static setpoint at EnergyPlus's airflow.
        const s = on ? clamp(Math.sqrt((sp + k * q * q) / fan.p0), fan.minSpeed, 1) : 0;
        next[`${a}.sf-speed-fb`] = r1(100 * s);
        next[`${a}.dsp`] = r1(on ? Math.max(0, s * s * fan.p0 - k * q * q) : 0);
        const why = 'design fan and duct curve solved for the static setpoint at the EnergyPlus airflow; computed to meet its own setpoint, so it cannot certify static or fan headroom';
        quality[`${a}.sf-speed-fb`] = { status: 'synthetic', source: 'design curve', from: ['supply_air_volume_flow_rate'], transform: why };
        quality[`${a}.dsp`] = { status: 'synthetic', source: 'design curve', from: ['supply_air_volume_flow_rate'], transform: why };
      }
    }
    const oa = get(a, 'outdoor_air_flow_fraction');
    if (oa) {
      next[`${a}.oa-dmp`] = r1(clamp(Number(oa.value), 0, 100));
      quality[`${a}.oa-dmp`] = { status: 'derived', source: String(oa.source || 'energyplus'), from: ['outdoor_air_flow_fraction'], transform: `${oa.transform && oa.transform !== 'identity' ? `${oa.transform}, ` : ''}modeled outdoor-air fraction in %, not damper blade position` };
      next[`${a}.ra-dmp`] = r1(on ? 100 - clamp(Number(oa.value), 0, 100) : 0);
      quality[`${a}.ra-dmp`] = { status: 'synthetic', source: 'complement of the outdoor-air fraction', from: ['outdoor_air_flow_fraction'], transform: '100 - OA fraction; the model has no return damper output' };
    } else {
      invalid(`${a}.oa-dmp`, 'no valid outdoor-air fraction this step');
      invalid(`${a}.ra-dmp`, 'no valid outdoor-air fraction this step');
    }
    next[`${a}.sim-engine`] = meta && meta.engine !== undefined ? meta.engine : ENGINE.energyplus;
    next[`${a}.sim-clock`] = meta && meta.clockMin !== undefined ? meta.clockMin : num(values[`${a}.sim-clock`], 0) + 1;
    quality[`${a}.sim-engine`] = { status: 'engine', source: 'session' };
    quality[`${a}.sim-clock`] = { status: 'engine', source: 'session' };
  }
  for (const b of binds) {
    if (b.src === 'derived' && b.role_id === 'discharge_air_volume_flow_rate_setpoint') {
      const vav = b.sourceId.split('.')[0];
      if (quality[`${vav}.flow`] && quality[`${vav}.flow`].status === 'ok') {
        next[b.sourceId] = num(next[`${vav}.flow`], 0);
        quality[b.sourceId] = { status: 'synthetic', source: 'measured flow', from: ['discharge_air_volume_flow_rate'], transform: 'read-only airflow setpoint shown as the measured flow; not a model output' };
      } else invalid(b.sourceId, 'no valid box flow this step');
    }
  }
  for (const plant of office.LAYOUT.hw_plants) {
    const p = plant.id;
    const okFlow = quality[`${p}.hw-flow`] && quality[`${p}.hw-flow`].status === 'ok';
    if (!okFlow) {
      for (const s of ['pump-status', 'pump-speed-fb', 'dp']) invalid(`${p}.${s}`, 'no valid hot-water flow this step');
    } else {
      const q = num(next[`${p}.hw-flow`], 0);
      const pumpOn = q > 0.02;
      next[`${p}.pump-status`] = pumpOn ? 1 : 0;
      quality[`${p}.pump-status`] = { status: 'derived', source: 'energyplus', from: ['hot_water_flow'], transform: 'on when loop flow > 0.02 L/s' };
      const dpSp = num(values[`${p}.dp-sp`], 40);
      const limit = clamp(num(values[`${p}.pump-speed`], 100), 0, 100) / 100;
      const pc = pumpCurve(p) || PUMP;
      if (pc) {
        const s = pumpOn ? clamp(Math.sqrt((dpSp + pc.k * q * q) / pc.h0), pc.minSpeed, Math.max(limit, pc.minSpeed)) : 0;
        next[`${p}.pump-speed-fb`] = r1(100 * s);
        next[`${p}.dp`] = r1(pumpOn ? Math.max(0, s * s * pc.h0 - pc.k * q * q) : 0);
        const why = 'design pump and loop curve solved for the DP setpoint at the EnergyPlus flow; not a pump-curve measurement';
        quality[`${p}.pump-speed-fb`] = { status: 'synthetic', source: 'design curve', from: ['hot_water_flow'], transform: why };
        quality[`${p}.dp`] = { status: 'synthetic', source: 'design curve', from: ['hot_water_flow'], transform: why };
      }
    }
    if (quality[`${p}.blr-fire`] && quality[`${p}.blr-fire`].status === 'ok') {
      next[`${p}.blr-status`] = num(next[`${p}.blr-fire`], 0) > 1 ? 1 : 0;
      quality[`${p}.blr-status`] = { status: 'derived', source: 'energyplus', from: ['boiler_firing_rate'], transform: 'on when firing rate > 1 %' };
    } else invalid(`${p}.blr-status`, 'no valid boiler firing rate this step');
  }
  return { values: next, quality };
}

/** Derived and synthetic points and the output role each one is computed from. */
const DERIVED_FROM = Object.freeze({
  ahu: { 'sf-status': 'supply_air_volume_flow_rate', 'sf-speed-fb': 'supply_air_volume_flow_rate', dsp: 'supply_air_volume_flow_rate', 'oa-dmp': 'outdoor_air_flow_fraction', 'ra-dmp': 'outdoor_air_flow_fraction' },
  plant: { 'pump-status': 'hot_water_flow', 'pump-speed-fb': 'hot_water_flow', dp: 'hot_water_flow', 'blr-status': 'boiler_firing_rate' },
  vav: { 'flow-sp': 'discharge_air_volume_flow_rate' },
});

/**
 * Catalog points a plant can serve, given the output roles it declares per equipment kind ("ahu|<role>"): an
 * EnergyPlus point needs its output, a derived or synthetic point needs the output it is computed from; commands,
 * held setpoints, design values and engine labels are always present. A point outside this set has no source on
 * that plant and should not be bound as a sensor.
 * @param {{ points: any[] }} cat
 * @param {Set<string>} declared "<kind>|<role>" output roles the plant declares
 */
function servedPoints(cat, declared) {
  const served = new Set();
  for (const b of bindings(cat)) {
    const equip = b.sourceId.slice(0, b.sourceId.indexOf('.'));
    const suffix = b.sourceId.slice(b.sourceId.indexOf('.') + 1);
    const kind = KIND.get(equip);
    if (!kind) continue;
    if (b.src === 'energyplus') {
      const role = b.role_id === 'discharge_air_temperature_setpoint_effective' ? 'discharge_air_temperature_setpoint' : b.role_id;
      if (declared.has(`${kind}|${role}`)) served.add(b.sourceId);
      continue;
    }
    if (b.src === 'derived' || b.src === 'synthetic') {
      const from = /** @type {Record<string, string>} */ (DERIVED_FROM[kind])[suffix];
      if (from && declared.has(`${kind}|${from}`)) served.add(b.sourceId);
      continue;
    }
    served.add(b.sourceId);
  }
  return served;
}

/**
 * Next sensor values from one co-sim step (observe() without the quality record). A point EnergyPlus did not
 * report this step has no value in the result; it does not keep its previous or initial value.
 * @param {{ points: any[] }} cat
 * @param {Record<string, number>} values
 * @param {{ equipment_id: string, role_id: string, value: number | null, unit?: string, quality?: string }[]} outputs
 * @param {{ engine?: number, clockMin?: number }} [meta]
 */
function applyOutputs(cat, values, outputs, meta) {
  return observe(cat, values, outputs, meta).values;
}

module.exports = { MODEL_ID, ENGINE, ELIGIBLE, engineLabel, fanCurve, pumpCurve, FAN, PUMP, VAV_TO_EPLUS, EPLUS_TO_VAV, bind, bindings, actuatorRows, observe, applyOutputs, servedPoints, toPluginUnit };
