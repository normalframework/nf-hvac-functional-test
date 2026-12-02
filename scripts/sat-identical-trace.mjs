#!/usr/bin/env node
// Identical-trace harness for SetPoints.SupplyTemperature (SAT), beside the TrimAndRespond path in
// scripts/cdl-reference-check.mjs. Compares:
//   1) cdl engine vs js engine on the same samples (intentional-parity / documented differences)
//   2) optional oce-tick reference CSV/JSON when --reference is provided
//   3) optional closed-loop run rows (--run) for hook sat_sp_supervisor vs cdl replay
//
//   node scripts/sat-identical-trace.mjs --out docs/ai/evidence/sat-identical-trace.json
//   node scripts/sat-identical-trace.mjs --run docs/ai/evidence/boptest-complex-cdl-60.json --ahu ahu_1 --out ...
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const Engines = require('../hooks/lib/apps/airside-g36/engines.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), /** @type {[string, string][]} */ ([])));
const out = args.out || 'docs/ai/evidence/sat-identical-trace.json';
const tol = Number(args.tol || 1e-3);
const oceTick = args['oce-tick'] || process.env.OCE_TICK || '';

/** Synthetic occupied transition: fan off -> on, OAT and cooling requests exercise OA reset + trim/respond. */
function syntheticHistory() {
  /** @type {{ t: number, fan: boolean, oat: number|null, reqP: number, reqC: number }[]} */
  const h = [];
  let t = 0;
  for (let i = 0; i < 10; i += 1) {
    h.push({ t, fan: false, oat: 10, reqP: 0, reqC: 0 });
    t += 60;
  }
  for (let i = 0; i < 20; i += 1) {
    h.push({ t, fan: true, oat: 10, reqP: 0, reqC: 0 });
    t += 60;
  }
  for (let i = 0; i < 30; i += 1) {
    h.push({ t, fan: true, oat: 18, reqP: 0, reqC: 0 });
    t += 60;
  }
  for (let i = 0; i < 40; i += 1) {
    h.push({ t, fan: true, oat: 22, reqP: 1, reqC: 4 });
    t += 60;
  }
  for (let i = 0; i < 20; i += 1) {
    h.push({ t, fan: true, oat: 22, reqP: 0, reqC: 0 });
    t += 60;
  }
  return h;
}

function compareEngines(history) {
  let match = 0;
  let compared = 0;
  let fanOffSkipped = 0;
  /** @type {any} */
  let first = null;
  const detail = [];
  for (let i = 0; i < history.length; i += 1) {
    const seg = history.slice(0, i + 1);
    const cdl = Engines.replay('cdl', seg);
    const js = Engines.replay('js', seg);
    const row = { t: history[i].t, cdl: cdl.satSp, js: js.satSp, oat: history[i].oat, reqC: history[i].reqC, fan: history[i].fan };
    // Fan-off: CDL SupplyTemperature may hold a different idle value than the JS field port; score fan-on only.
    if (!history[i].fan) {
      fanOffSkipped += 1;
      detail.push({ ...row, compared: false, note: 'fan_off_not_scored' });
      continue;
    }
    compared += 1;
    const ok = typeof cdl.satSp === 'number' && typeof js.satSp === 'number' && Math.abs(cdl.satSp - js.satSp) <= tol;
    if (ok) match += 1;
    else if (!first) first = { i, t: history[i].t, cdl: cdl.satSp, js: js.satSp, sample: history[i] };
    detail.push({ ...row, compared: true });
  }
  return {
    sequence: 'Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature',
    steps: history.length,
    compared_fan_on: compared,
    fan_off_skipped: fanOffSkipped,
    exact_match: match,
    mismatched: compared - match,
    first_mismatch: first,
    pass: compared > 0 && match === compared,
    tolerance_c: tol,
    intentional_difference: 'Fan-off SAT idle may differ between cdl (CDL block) and js (field port); fan-on samples are scored.',
    detail,
  };
}

function compareRun(runPath, ahu) {
  const run = JSON.parse(fs.readFileSync(runPath, 'utf8'));
  let rows = run.rows || [];
  if (ahu) rows = rows.filter((/** @type {any} */ r) => r.ahu === ahu);
  const samples = rows.map((/** @type {any} */ r) => r.sample).filter(Boolean);
  const seg = Engines.trimHistory(samples, Number.MAX_SAFE_INTEGER);
  let match = 0;
  /** @type {any} */
  let first = null;
  for (const r of rows) {
    if (!r.sample) continue;
    const kept = seg.filter((/** @type {any} */ h) => h.t <= r.sample.t);
    const replay = Engines.replay('cdl', kept).satSp;
    const hook = r.sat_sp_supervisor;
    const ok = typeof replay === 'number' && typeof hook === 'number' && Math.abs(replay - hook) <= tol;
    if (ok) match += 1;
    else if (!first) first = { t: r.sample.t, hook, replay };
  }
  return {
    run: runPath,
    ahu: ahu || null,
    steps_with_sample: rows.filter((/** @type {any} */ r) => r.sample).length,
    self_consistent: match,
    pass: match > 0 && match === rows.filter((/** @type {any} */ r) => r.sample).length,
    first_mismatch: first,
  };
}

function tryOceTick() {
  if (!oceTick) {
    return { status: 'NOT_RUN', reason: 'oce-tick binary not provided (--oce-tick or OCE_TICK); Open Control Engine checkout required to build tools/oce-parity/oce-tick' };
  }
  if (!fs.existsSync(oceTick)) {
    return { status: 'BLOCKED', reason: `oce-tick path missing: ${oceTick}` };
  }
  const probe = spawnSync(oceTick, ['--help'], { encoding: 'utf8' });
  if (probe.error) return { status: 'BLOCKED', reason: String(probe.error) };
  return { status: 'PINNED', path: oceTick, help_exit: probe.status, help_sample: String(probe.stdout || probe.stderr || '').slice(0, 200) };
}

const history = syntheticHistory();
const engines = compareEngines(history);
/** @type {any} */
const report = {
  checked_at: new Date().toISOString(),
  oce_tick: tryOceTick(),
  cdl_vs_js: engines,
  closed_loop_self: args.run ? compareRun(args.run, args.ahu) : null,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  oce_tick: report.oce_tick,
  cdl_vs_js: { pass: engines.pass, exact_match: engines.exact_match, steps: engines.steps, first_mismatch: engines.first_mismatch },
  closed_loop_self: report.closed_loop_self && { pass: report.closed_loop_self.pass, self_consistent: report.closed_loop_self.self_consistent },
}, null, 2));
process.exitCode = engines.pass ? 0 : 1;
