'use strict';

const { getRole } = require('./roles');

// Unit factors come from Open-FDD's units.js (vendor/open-fdd/units.js, byte-identical to Open-FDD v5.0.22), so the
// two apps convert with one table. This file only maps Open-FDD's SI units onto the unit ids the roles use.
const ofdd = require('../../../vendor/open-fdd/units.js');

/** Open-FDD canonical SI unit -> role unit id. Quantities with no role unit here (power, energy, ppm) fail closed. */
const SI_ID = { '°C': 'DEG_C', Pa: 'PA', 'L/s': 'L-PER-SEC', '%': 'PERCENT' };

/** Role unit ids accepted as already SI, plus humidity, which Open-FDD folds into percent but the roles keep apart. */
const NATIVE = { DEG_C: 'DEG_C', PA: 'PA', 'L-PER-SEC': 'L-PER-SEC', PERCENT: 'PERCENT', PERCENT_RH: 'PERCENT_RH', '%RH': 'PERCENT_RH' };

/**
 * Device unit -> { si, toSi, fromSi }, or null when unknown. Every Open-FDD conversion is affine (x * a + b), so the
 * inverse comes from two points of the forward map.
 * @param {string} unit
 * @returns {{ si: string, toSi: (value: number) => number, fromSi: (value: number) => number } | null}
 */
function spec(unit) {
  const native = /** @type {Record<string, string>} */ (NATIVE)[unit];
  if (native) return { si: native, toSi: (value) => value, fromSi: (value) => value };
  const zero = ofdd.toSI(0, unit);
  const one = ofdd.toSI(1, unit);
  const si = zero && /** @type {Record<string, string>} */ (SI_ID)[zero.unit];
  if (!si || !one) return null;
  const b = zero.value;
  const a = one.value - b;
  return { si, toSi: (value) => value * a + b, fromSi: (value) => (value - b) / a };
}

/**
 * Convert a numeric reading into the SI unit used by thresholds.
 * Unknown or mismatched units fail closed.
 * @param {unknown} value
 * @param {string} fromUnit
 * @param {string} targetUnit
 * @returns {{ ok: true, value: number, unit: string } | { ok: false, reason: string }}
 */
function convertToSi(value, fromUnit, targetUnit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, reason: 'not_a_number' };
  }
  const c = spec(fromUnit);
  if (!c) return { ok: false, reason: 'unknown_unit' };
  if (c.si !== targetUnit) return { ok: false, reason: 'unit_mismatch' };
  return { ok: true, value: c.toSi(value), unit: c.si };
}

/**
 * Convert an SI command into the device's native unit.
 * @param {unknown} value
 * @param {string} toUnit
 * @param {string} sourceUnit
 * @returns {{ ok: true, value: number, unit: string } | { ok: false, reason: string }}
 */
function convertFromSi(value, toUnit, sourceUnit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, reason: 'not_a_number' };
  }
  const c = spec(toUnit);
  if (!c) return { ok: false, reason: 'unknown_unit' };
  if (c.si !== sourceUnit) return { ok: false, reason: 'unit_mismatch' };
  return { ok: true, value: c.fromSi(value), unit: toUnit };
}

/**
 * SI unit a numeric role is judged in. Boolean and enum roles are not converted.
 * @param {string} roleId
 */
function siUnitFor(roleId) {
  const role = getRole(roleId);
  if (!role) return null;
  if (role.unit === 'bool_or_percent') return 'PERCENT';
  if (role.unit === 'bool' || role.unit === 'enum' || role.unit === 'bool_or_enum') return null;
  return role.unit;
}

/**
 * @param {any} point
 * @param {number | boolean | null} value
 * @returns {{ ok: true, value: number | boolean | null } | { ok: false, reason: string }}
 */
function deviceNumber(point, value) {
  if (!point || !point.unit || typeof value !== 'number') return { ok: true, value };
  const source = siUnitFor(point.role);
  if (!source) return { ok: true, value };
  const converted = convertFromSi(value, point.unit, source);
  if (!converted.ok) return converted;
  return { ok: true, value: converted.value };
}

module.exports = { convertToSi, convertFromSi, deviceNumber, siUnitFor, spec };
