'use strict';
/**
 * Airside roles the Guideline 36 sequences need that the pinned Open-FDD role file does not have. Same shape and
 * rules as water_roles.js: an nfft Haystack-tag extension, with `gap` saying what the Open-FDD catalog lacks.
 */

/** @type {import('./water_roles').WaterRole[]} */
const AIR_ROLES = [
  {
    role: 'zone_cooling_loop_output', tags: ['zone', 'cool', 'loop', 'sensor'], equipment: 'vav', direction: 'read', unit: 'PERCENT',
    catalog: false, gap: 'Open-FDD catalog has no zone cooling loop output role yet (Guideline 36 zone cooling requests need it)',
  },
];

const CLAMP = { PERCENT: { min: 0, max: 100 } };

/** RoleDefs in the shape roles.js uses. */
function airRoleDefs() {
  return AIR_ROLES.map((r) => ({
    id: r.role, equipment: r.equipment, direction: r.direction, unit: r.unit, requirement: 'no', ftest: false,
    clamp: /** @type {any} */ (CLAMP)[r.unit] || null, aliases: [],
  }));
}

/** Haystack map entries. */
function airMapEntries() {
  return AIR_ROLES.map((r) => ({ role: r.role, tags: r.tags.slice(), forbid: (r.forbid || []).slice() }));
}

module.exports = { AIR_ROLES, airRoleDefs, airMapEntries };