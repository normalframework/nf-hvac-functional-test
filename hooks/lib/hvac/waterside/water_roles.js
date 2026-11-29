'use strict';
/**
 * Waterside roles for the hot-water functional test (pump / DP verification, reheat valve stroke, boiler enable).
 * The vendored Open-FDD role file is pinned and lists no nfft consumer for plant points, so nfft adds them here.
 * Where the Open-FDD catalog already has the role (223P grounded), nfft uses the same id and Haystack tags
 * (`catalog: true`). Where it has none, the role is an nfft Haystack-tag extension and `gap` says what is missing,
 * so the gap shows up in the UI and the evidence instead of a silently skipped test.
 */

/**
 * @typedef {object} WaterRole
 * @property {string} role
 * @property {string[]} tags Haystack markers that bind the role
 * @property {string[]} [forbid]
 * @property {'plant' | 'vav'} equipment
 * @property {'read' | 'write' | 'readwrite'} direction
 * @property {string} unit wire unit (DEG_C, PA, PERCENT, L-PER-SEC, bool)
 * @property {boolean} catalog true when the Open-FDD catalog has this role id
 * @property {string | null} gap
 * @property {string} [equip_type] only bind on equipment of this type
 */

/** @type {WaterRole[]} */
const WATER_ROLES = [
  { role: 'supply_hot_water_temperature', tags: ['hot', 'water', 'leaving', 'temp', 'sensor'], equipment: 'plant', direction: 'read', unit: 'DEG_C', catalog: true, gap: null },
  { role: 'return_hot_water_temperature', tags: ['hot', 'water', 'entering', 'temp', 'sensor'], equipment: 'plant', direction: 'read', unit: 'DEG_C', catalog: true, gap: null },
  { role: 'supply_hot_water_temperature_setpoint', tags: ['hot', 'water', 'leaving', 'temp', 'sp'], equipment: 'plant', direction: 'read', unit: 'DEG_C', catalog: false, gap: 'Open-FDD catalog has no hot-water supply setpoint role yet' },
  { role: 'hot_water_differential_pressure', tags: ['hot', 'water', 'delta', 'pressure', 'sensor'], equipment: 'plant', direction: 'read', unit: 'PA', catalog: false, gap: 'Open-FDD catalog has no hydronic differential pressure role yet' },
  { role: 'hot_water_differential_pressure_setpoint', tags: ['hot', 'water', 'delta', 'pressure', 'sp'], equipment: 'plant', direction: 'read', unit: 'PA', catalog: false, gap: 'Open-FDD catalog has no hydronic differential pressure setpoint role yet' },
  { role: 'hot_water_pump_command', tags: ['hot', 'water', 'pump', 'run', 'cmd'], equipment: 'plant', direction: 'write', unit: 'bool', catalog: false, gap: 'Open-FDD catalog has chilled and condenser water pump commands, not hot water' },
  { role: 'pump_operating_status', tags: ['pump', 'run', 'sensor'], equipment: 'plant', direction: 'read', unit: 'bool', catalog: true, gap: null },
  { role: 'hot_water_pump_speed_command', tags: ['hot', 'water', 'pump', 'speed', 'cmd'], equipment: 'plant', direction: 'write', unit: 'PERCENT', catalog: false, gap: 'Open-FDD catalog has no pump speed command role yet' },
  { role: 'hot_water_pump_speed', tags: ['hot', 'water', 'pump', 'speed', 'sensor'], equipment: 'plant', direction: 'read', unit: 'PERCENT', catalog: false, gap: 'Open-FDD catalog has no pump speed feedback role yet' },
  { role: 'hot_water_flow', tags: ['hot', 'water', 'flow', 'sensor'], equipment: 'plant', direction: 'read', unit: 'L-PER-SEC', catalog: false, gap: 'Open-FDD catalog has no hot-water flow role yet' },
  { role: 'boiler_enable_command', tags: ['boiler', 'enable', 'cmd'], equipment: 'plant', direction: 'write', unit: 'bool', catalog: false, gap: 'Open-FDD catalog has no boiler enable command role yet' },
  { role: 'boiler_operating_status', tags: ['boiler', 'run', 'sensor'], equipment: 'plant', direction: 'read', unit: 'bool', catalog: true, gap: null },
  { role: 'boiler_firing_rate', tags: ['boiler', 'sensor'], forbid: ['run'], equipment: 'plant', direction: 'read', unit: 'PERCENT', catalog: false, gap: 'Open-FDD catalog has no boiler firing rate role yet' },
  { role: 'terminal_unit_heating_valve_position_command', tags: ['reheat', 'cmd'], equipment: 'vav', direction: 'write', unit: 'PERCENT', catalog: true, gap: null },
];

/**
 * Fallback tag sets for a role whose points some controller families tag differently. Each binds only on the named
 * equipment type and is reported as a per-box fallback.
 * @type {{ role: string, tags: string[], equip_type: string, note: string }[]}
 */
const WATER_FALLBACKS = [
  { role: 'terminal_unit_heating_valve_position_command', tags: ['heat', 'cmd'], equip_type: 'vav', note: 'reheat output tagged heat,cmd without the reheat marker (one controller family); bound by fallback' },
];

const CLAMP = {
  DEG_C: { min: -50, max: 120 },
  PA: { min: -500, max: 1000000 },
  PERCENT: { min: 0, max: 100 },
  'L-PER-SEC': { min: 0, max: 100000 },
};

/** RoleDefs in the shape roles.js uses. */
function waterRoleDefs() {
  return WATER_ROLES.map((r) => ({
    id: r.role,
    equipment: r.equipment,
    direction: r.direction,
    unit: r.unit,
    requirement: 'no',
    ftest: true,
    clamp: /** @type {any} */ (CLAMP)[r.unit] || null,
    aliases: [],
    waterside: true,
  }));
}

/** Haystack map entries. */
function waterMapEntries() {
  return [
    ...WATER_ROLES.map((r) => ({ role: r.role, tags: r.tags.slice(), forbid: (r.forbid || []).slice() })),
    ...WATER_FALLBACKS.map((f) => ({ role: f.role, tags: f.tags.slice(), forbid: [], equip_type: f.equip_type, fallback: true })),
  ];
}

/** Gap list for the UI and the evidence. */
function waterGaps() {
  return WATER_ROLES.filter((r) => r.gap).map((r) => ({ role: r.role, gap: r.gap }))
    .concat(WATER_FALLBACKS.map((f) => ({ role: f.role, gap: f.note })));
}

module.exports = { WATER_ROLES, WATER_FALLBACKS, waterRoleDefs, waterMapEntries, waterGaps };
