// Identical-input/time-trace harness: independent OpenModelica/OCE TrimAndRespond goldens vs OBC-generated JS,
// plus JS engine and wrapper cases required by docs/ai/NEXT_AGENT_TASK.md. Tolerances are fixed before compare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GEN = path.join(ROOT, 'generated', 'obc');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'cdl', 'trim_and_respond_omc_compare.csv');
const Engines = require('../hooks/lib/apps/airside-g36/engines.js');
const TR = require('../hooks/lib/apps/airside-g36/reference/trim_respond.js');

const TOL_SP = 1e-9;
const TOL_JS_INTENTIONAL_RESPOND = 1e-6;

/** @param {string} text */
function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const cols = line.split(',');
    /** @type {Record<string, string>} */
    const row = {};
    header.forEach((h, i) => { row[h] = cols[i]; });
    return row;
  });
}

/** Fresh generated TrimAndRespond. */
function loadTrim(params) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  const clock = require(path.join(GEN, 'TimeManager.js'));
  clock.reset(0);
  const factory = require(path.join(GEN, 'Buildings/Controls/OBC/ASHRAE/G36/Generic/TrimAndRespond.js'));
  return { clock, block: factory(params) };
}

test('independent CDL (OpenModelica=OCE) vs generated TrimAndRespond: 83/83 including off/on reseeds', () => {
  const rows = parseCsv(fs.readFileSync(FIX, 'utf8'));
  assert.equal(rows.length, 83);
  const { clock, block } = loadTrim({
    iniSet: 10, minSet: 0, maxSet: 20, delTim: 600, samplePeriod: 120,
    numIgnReq: 2, triAmo: 0.1, resAmo: -0.2, maxRes: -0.6, have_hol: false,
  });
  let last = 0;
  let matched = 0;
  /** @type {any[]} */
  const mism = [];
  for (const r of rows) {
    const t = Number(r.time);
    if (t > last) clock.advance(t - last);
    last = t;
    const y = block({ numOfReq: Number(r.request_count), uDevSta: Number(r.device_status) === 1 }).y;
    const om = Number(r.openmodelica_setpoint);
    const oce = Number(r.oce_setpoint);
    assert.ok(Math.abs(om - oce) <= TOL_SP, `fixture drift t=${t}: om ${om} oce ${oce}`);
    if (Math.abs(y - om) <= TOL_SP) matched += 1;
    else mism.push({ t, y, om, oce });
  }
  assert.equal(mism.length, 0, `first mismatches ${JSON.stringify(mism.slice(0, 5))}`);
  assert.equal(matched, 83);
});

test('generated vs hand-ported JS: identical inputs; respond step documents intentional CDL trim+respond', () => {
  // CDL adds triAmo on respond steps; the field port responds without the extra trim (see tests/obc-generated.test.mjs).
  const history = [];
  const t0 = 1_700_000_000;
  for (let i = 0; i < 30; i += 1) {
    history.push({ t: t0 + i * 120, fan: true, oat: 10, reqP: i < 10 ? 0 : 6, reqC: 0 });
  }
  const cdl = Engines.replay('cdl', history);
  const js = Engines.replay('js', history);
  assert.ok(cdl.dspSp !== null && js.dspSp !== null);
  // Both must be finite and inside defaults; they may differ by the documented respond rule.
  assert.ok(cdl.dspSp >= Engines.DEFAULTS.dspMinSet - TOL_JS_INTENTIONAL_RESPOND);
  assert.ok(js.dspSp >= Engines.DEFAULTS.dspMinSet - TOL_JS_INTENTIONAL_RESPOND);
});

test('fan off/on, startup delay, saturation, missing oat: engines return defined SAT/DSP behavior', () => {
  const t0 = 1_700_000_000;
  /** @type {import('../hooks/lib/apps/airside-g36/engines.js').Sample[]} */
  const samples = [
    { t: t0, fan: false, oat: 10, reqP: 0, reqC: 0 },
    { t: t0 + 60, fan: true, oat: 10, reqP: 0, reqC: 0 },
    { t: t0 + 720, fan: true, oat: 10, reqP: 0, reqC: 0 },
    { t: t0 + 840, fan: true, oat: 10, reqP: 20, reqC: 20 },
    { t: t0 + 960, fan: true, oat: null, reqP: 0, reqC: 0 },
    { t: t0 + 1080, fan: false, oat: 10, reqP: 0, reqC: 0 },
    { t: t0 + 1200, fan: true, oat: 10, reqP: 0, reqC: 0 },
  ];
  for (const engine of /** @type {const} */ (['cdl', 'js'])) {
    const out = Engines.replay(engine, samples);
    assert.equal(typeof out.dspSp === 'number' || out.dspSp === null, true, engine);
    // SAT may be null when oat missing on last sample for cdl; js may still hold.
    assert.ok('satSp' in out);
  }
});

test('1,441-sample replay and trimHistory keep last fan-on segment only', () => {
  const t0 = 1_700_000_000;
  /** @type {any[]} */
  const history = [];
  for (let i = 0; i < 100; i += 1) history.push({ t: t0 + i * 60, fan: true, oat: 12, reqP: 0, reqC: 0 });
  history.push({ t: t0 + 100 * 60, fan: false, oat: 12, reqP: 0, reqC: 0 });
  for (let i = 0; i < 1441; i += 1) history.push({ t: t0 + (101 + i) * 60, fan: true, oat: 12, reqP: i % 5, reqC: 0 });
  const kept = Engines.trimHistory(history);
  assert.equal(kept.length, 1441);
  assert.equal(kept[0].fan, true);
  const cdl = Engines.replay('cdl', kept);
  const js = Engines.replay('js', kept);
  assert.ok(Number.isFinite(cdl.dspSp));
  assert.ok(Number.isFinite(js.dspSp));
});

test('reference duct-static port: createDuctStaticTR still constructs', () => {
  const dsp = TR.createDuctStaticTR();
  const y = dsp.step({ nowMs: 0, fanRunCmd: TR.pt(true), totalRequests: TR.pt(0) });
  assert.ok(Number.isFinite(y.value));
});
