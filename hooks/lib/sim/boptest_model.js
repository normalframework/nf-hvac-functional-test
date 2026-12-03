'use strict';

const { Ajv2020 } = require('ajv/dist/2020');
const schema = require('./boptest_model.schema.json');
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

/** Validate the backend model schema and cross-references used by the device adapter. */
/** @param {unknown} input @returns {{ ok: true, model: any } | { ok: false, errors: string[] }} */
function validateModel(input) {
  if (!validate(input)) return { ok: false, errors: (validate.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`) };
  const m = /** @type {any} */ (input);
  const errors = [];
  const ids = new Set(m.equipment.map((e) => e.id));
  if (ids.size !== m.equipment.length) errors.push('equipment ids must be unique');
  const writes = new Set();
  for (const e of m.equipment) {
    for (const s of e.serves || []) if (!ids.has(s)) errors.push(`${e.id} serves unknown ${s}`);
    for (const [role, p] of Object.entries(e.points)) {
      if (p.write && !p.write.endsWith('_u')) errors.push(`${e.id}.${role}: write ${p.write} is not a BOPTEST input`);
      if (p.write && writes.has(p.write)) errors.push(`${e.id}.${role}: duplicate write port ${p.write}`);
      if (p.write) writes.add(p.write);
      if (!p.model_unit) errors.push(`${e.id}.${role}: model_unit is required`);
      if (p.write && (!Array.isArray(p.range) || p.range.length !== 2
        || !p.range.every((v) => typeof v === 'number' && Number.isFinite(v)) || p.range[0] > p.range[1])) {
        errors.push(`${e.id}.${role}: writable point requires finite ordered declared bounds`);
      }
      if (p.derive && p.derive.kind !== 'threshold') errors.push(`${e.id}.${role}: unknown derive kind`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, model: m };
}

module.exports = { validateModel };
