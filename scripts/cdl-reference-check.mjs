#!/usr/bin/env node
// Compare what the airside hook commanded in a closed-loop run (scripts/airside-closed-loop.mjs --engine cdl) with an
// independent CDL execution of the same sequence fed the same inputs.
//
// The hook's duct static pressure reset is Buildings.Controls.OBC.ASHRAE.G36.Generic.TrimAndRespond, translated to JS
// by obc (generated/obc). The reference is the same CDL class run by another engine (Open Control Engine, `oce-tick
// replay` on a flattened CXF with the hook's parameters), ticked every second with the hook's sampled inputs held
// between samples. The supply air temperature branch (SetPoints.SupplyTemperature) has no independent reference here
// and is reported as not compared.
//
//   node scripts/cdl-reference-check.mjs emit --run run.json --out oce-input.json
//   oce-tick replay tr.jsonld oce-input.json > oce-output.json
//   node scripts/cdl-reference-check.mjs compare --run run.json --reference oce-output.json --out verdict.json
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Engines = require('../hooks/lib/apps/airside-g36/engines.js');

const [mode, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), /** @type {[string, string][]} */ ([])));
const run = JSON.parse(fs.readFileSync(args.run, 'utf8'));
const tol = Number(args.tol || 1e-3);
// Runs with several air handlers record one row per air handler per step; pick one with --ahu.
if (args.ahu) run.rows = run.rows.filter((/** @type {any} */ r) => r.ahu === args.ahu);

/** The samples of the last continuous fan-on stretch, as the hook stores them (Engines.trimHistory). */
function segment(rows) {
  const samples = rows.map((/** @type {any} */ r) => r.sample).filter(Boolean);
  return Engines.trimHistory(samples, Number.MAX_SAFE_INTEGER);
}

if (mode === 'emit') {
  const seg = segment(run.rows);
  const out = { tick_s: 1, outputs: ['y'], rows: seg.map((/** @type {any} */ h) => ({ t: h.t, inputs: { numOfReq: h.reqP, uDevSta: Boolean(h.fan) } })) };
  fs.writeFileSync(args.out, JSON.stringify(out));
  console.log(JSON.stringify({ emitted: out.rows.length, t0: out.rows[0] && out.rows[0].t, t1: out.rows.at(-1) && out.rows.at(-1).t }));
} else if (mode === 'compare') {
  const ref = JSON.parse(fs.readFileSync(args.reference, 'utf8'));
  const refAt = new Map(ref.rows.map((/** @type {any} */ r) => [r.t, r.y]));
  const seg = segment(run.rows);
  const t0 = seg.length ? seg[0].t : null;
  const rows = run.rows.filter((/** @type {any} */ r) => r.sample && t0 !== null && r.sample.t >= t0);
  let matched = 0;
  let edge = 0;
  let consistent = 0;
  /** @type {any} */
  let first = null;
  const detail = [];
  let prevRef = null;
  for (const r of rows) {
    const hook = r.dsp_sp_supervisor;
    const y = refAt.get(r.sample.t);
    // The value the hook's own CDL engine gives when replayed from the stored samples (checks the run is self-consistent).
    const replay = Engines.replay('cdl', seg.filter((/** @type {any} */ h) => h.t <= r.sample.t)).dspSp;
    if (typeof replay === 'number' && typeof hook === 'number' && Math.abs(replay - hook) <= tol) consistent += 1;
    const ok = typeof y === 'number' && typeof hook === 'number' && Math.abs(hook - y) <= tol;
    const okEdge = !ok && typeof prevRef === 'number' && typeof hook === 'number' && Math.abs(hook - prevRef) <= tol;
    if (ok) matched += 1;
    else if (okEdge) edge += 1;
    else if (!first) first = { t: r.sample.t, sim_time: r.t, hook_pa: hook, reference_pa: y, numOfReq: r.sample.reqP, fan: r.sample.fan };
    detail.push({ t: r.sample.t, hook, reference: y, reqP: r.sample.reqP, fan: r.sample.fan });
    prevRef = y;
  }
  const verdict = {
    sequence: 'Buildings.Controls.OBC.ASHRAE.G36.Generic.TrimAndRespond (duct static pressure setpoint)',
    hook_engine: 'cdl (obc-generated JS, generated/obc)',
    reference: ref.sequence ? `oce-tick replay ${String(ref.sequence).split(/[\\/]/).pop()} tick ${ref.tick_s} s` : 'reference file',
    tolerance_pa: tol,
    steps: rows.length,
    exact_match: matched,
    within_one_sample: edge,
    mismatched: rows.length - matched - edge,
    hook_self_consistent: consistent,
    first_mismatch: first,
    pass: rows.length > 0 && matched === rows.length,
    not_compared: ['SetPoints.SupplyTemperature (supply air temperature setpoint): no independent CDL reference in this check'],
  };
  fs.writeFileSync(args.out, JSON.stringify({ verdict, detail }, null, 1));
  console.log(JSON.stringify(verdict, null, 1));
  process.exitCode = verdict.pass ? 0 : 1;
} else {
  console.error('usage: cdl-reference-check.mjs emit|compare --run run.json ...');
  process.exitCode = 2;
}
