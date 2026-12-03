#!/usr/bin/env node
// Score modelled physical response from a boptest-closed-loop.mjs JSON (not input-echo alone).
import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/score-boptest-physics.mjs <run.json>');
  process.exit(2);
}
const run = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = Array.isArray(run.rows) ? run.rows : [];
const s = run.summary || {};

// Frozen acceptance bounds for this score version. Echo checks are acknowledgement only; these limits apply to
// modelled physical outputs and must not be changed per run to manufacture a pass.
const CRITERIA = Object.freeze({
  minimum_steps: 30,
  minimum_fan_on_rows: 20,
  minimum_tracking_samples: 20,
  maximum_mean_dsp_error_pa: 50,
  maximum_mean_dat_error_k: 2,
  minimum_distinct_setpoints: 2,
});

const num = (/** @type {any} */ v) => typeof v === 'number' && Number.isFinite(v);
const fanOn = rows.filter((r) => r.fan_derived === 1);
const withDp = fanOn.filter((r) => num(r.dsp_model_pa) && num(r.dsp_sp_command));
const dpErr = withDp.map((r) => Math.abs(r.dsp_model_pa - r.dsp_sp_command));
const withDat = fanOn.filter((r) => num(r.dat_model_c) && num(r.sat_sp_command));
const datErr = withDat.map((r) => Math.abs(r.dat_model_c - r.sat_sp_command));
const mean = (/** @type {number[]} */ xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const writes = rows.filter((r) => r.action === 'write').length;
const respondish = rows.filter((r) => r.req_pressure > 2).length;
const distinct = (xs) => new Set(xs.filter(num).map((x) => Math.round(x * 1000) / 1000)).size;
const uniqueSteps = new Set(rows.filter((r) => Number.isInteger(r.seq)).map((r) => r.seq)).size;
const releaseRows = s.release && typeof s.release === 'object' ? Object.values(s.release) : [];
const releaseObserved = releaseRows.length > 0 && releaseRows.every((x) => num(x.held)
  && num(x.echo_after_release) && Math.abs(x.echo_after_release - x.held) > 1e-6);
const dspMean = mean(dpErr);
const datMean = mean(datErr);
const gates = {
  run_completed: !s.failure && s.steps_completed === uniqueSteps && uniqueSteps >= CRITERIA.minimum_steps,
  physical_coverage: fanOn.length >= CRITERIA.minimum_fan_on_rows
    && withDp.length >= CRITERIA.minimum_tracking_samples && withDat.length >= CRITERIA.minimum_tracking_samples,
  command_excitation: distinct(rows.map((r) => r.dsp_sp_command)) >= CRITERIA.minimum_distinct_setpoints
    && distinct(rows.map((r) => r.sat_sp_command)) >= CRITERIA.minimum_distinct_setpoints,
  physical_tracking: dspMean !== null && datMean !== null
    && dspMean <= CRITERIA.maximum_mean_dsp_error_pa && datMean <= CRITERIA.maximum_mean_dat_error_k,
  command_acknowledgement: s.dsp_command_applied && s.dsp_command_applied.steps_with_hold > 0
    && s.dsp_command_applied.echo_equals_hold === s.dsp_command_applied.steps_with_hold
    && s.sat_command_applied && s.sat_command_applied.steps_with_hold > 0
    && s.sat_command_applied.echo_equals_hold === s.sat_command_applied.steps_with_hold,
  release_observed: releaseObserved,
};
const noPhysicalEvidence = fanOn.length === 0 || withDp.length === 0 || withDat.length === 0;
const status = noPhysicalEvidence ? 'inconclusive' : Object.values(gates).every(Boolean) ? 'pass' : 'fail';

const score = {
  file,
  status,
  criteria: CRITERIA,
  gates,
  model_id: s.model_id,
  engine: s.engine,
  steps: s.steps_completed,
  failure: s.failure,
  echo: {
    dsp: s.dsp_command_applied,
    sat: s.sat_command_applied,
    pass: s.dsp_command_applied && s.dsp_command_applied.echo_equals_hold === s.dsp_command_applied.steps_with_hold
      && s.sat_command_applied && s.sat_command_applied.echo_equals_hold === s.sat_command_applied.steps_with_hold,
  },
  physical: {
    fan_on_rows: fanOn.length,
    duct_static_tracking: {
      samples: withDp.length,
      mean_abs_err_pa: dspMean,
      note: 'modelled duct static vs held DSP setpoint while fan derived on',
    },
    dat_tracking: {
      samples: withDat.length,
      mean_abs_err_k: datMean,
      note: 'modelled DAT vs held SAT setpoint while fan derived on',
    },
    pressure_request_rows: respondish,
    writes,
  },
  release_observed: releaseObserved,
  latency_p95_ms: s.latency_ms && s.latency_ms.closed_loop_step && s.latency_ms.closed_loop_step.p95,
};

console.log(JSON.stringify(score, null, 2));
process.exitCode = status === 'pass' ? 0 : 1;
