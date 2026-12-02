'use strict';
/**
 * Map a BOPTEST backend observation onto NF-facing point values and source tags for the simulator dashboard.
 * Equipment and roles come from the BOPTEST model configuration (schema/sim-backend-model.schema.json); this module
 * does not hard-code testcase names. Engine code 4 = BOPTEST (see sim_eplus.ENGINE.boptest).
 */
const { uuidOf } = require('../../../sim-device/boptest/boptest_backend.js');
const { ENGINE, engineLabel } = require('./sim_eplus.js');

/**
 * @param {any} model validated BOPTEST model config
 * @param {Map<string, { value: number|null, source?: string }> | null} values observation map keyed by bop: uuid
 * @param {number | null} [sourceTimeMs] local acquisition time for this backend snapshot
 * @returns {{ values: Record<string, number|null>, quality: Record<string, { status: string, source: string }>, engine: number, label: string }}
 */
function observationToSim(model, values, sourceTimeMs = null) {
  /** @type {Record<string, number|null>} */
  const out = {};
  /** @type {Record<string, { status: string, source: string }>} */
  const quality = {};
  const map = values || new Map();
  for (const e of model.equipment || []) {
    for (const role of Object.keys(e.points || {})) {
      const id = uuidOf(e.id, role);
      const v = map.get(id);
      const key = `${e.id}.${role}`;
      out[key] = v && Number.isFinite(v.value) ? v.value : null;
      const src = (v && v.source) || (out[key] === null ? 'missing' : 'model_state');
      quality[key] = {
        status: out[key] === null ? 'missing' : 'ok',
        source: src,
        ...(Number.isFinite(sourceTimeMs) ? { source_time_ms: sourceTimeMs } : {}),
      };
    }
    if (e.type === 'ahu') {
      out[`${e.id}.sim-engine`] = ENGINE.boptest;
      quality[`${e.id}.sim-engine`] = { status: 'engine', source: 'session' };
    }
  }
  return {
    values: out,
    quality,
    engine: ENGINE.boptest,
    label: engineLabel(ENGINE.boptest, {
      model_id: model.model_id,
      testcase: model.testcase,
      step_seconds: model.step_seconds || 60,
      physics_stack: model.physics_stack,
    }),
  };
}

module.exports = { observationToSim, ENGINE_BOPTEST: ENGINE.boptest };
