'use strict';
/**
 * Two interchangeable trim and respond engines for the airside supervisory sequence, with the same inputs, parameters
 * and outputs, so a site can run either and compare them:
 *
 * - `js` (default): the reference blocks ported from field programs (reference/trim_respond.js).
 * - `cdl`: the LBNL CDL sequences compiled by obc (generated/obc/, never edited by hand): `G36.Generic.TrimAndRespond`
 *   for duct static pressure (the block `SetPoints.SupplyFan` uses) and `SetPoints.SupplyTemperature` for the supply
 *   air temperature.
 *
 * NF starts a new process for each hook run, so neither engine can keep its state in memory. Both are replayed from
 * the stored input history (one entry per hook run since the supply fan last started, see `trimHistory`), which gives
 * the same result as one long-running process with the same samples. Pure apart from loading the generated modules.
 * SI throughout: Pa, degC.
 */

const path = require('node:path');
const TR = require('./reference/trim_respond');

const GEN = path.join(__dirname, '..', '..', '..', '..', 'generated', 'obc');
const G36 = 'Buildings/Controls/OBC/ASHRAE/G36';
const K = 273.15;
const ENGINES = Object.freeze(['js', 'cdl']);

/**
 * Guideline 36 parameters, SI. Defaults are the CDL defaults of SetPoints.SupplyFan (static pressure, with maxSet
 * given) and SetPoints.SupplyTemperature; the JS engine gets the same numbers.
 */
const DEFAULTS = Object.freeze({
  dspIniSet: 120, dspMinSet: 25, dspMaxSet: 400, dspTrim: -12, dspRes: 15, dspMaxRes: 32, dspIgnore: 2,
  satMin: 12, satMax: 18, oatMin: 16, oatMax: 21, satTrim: 0.1, satRes: -0.2, satMaxRes: -0.6, satIgnore: 2,
  delaySec: 600, periodSec: 120,
});
/** Allowed range of each parameter for per-item tuning (core/scope.js resolveTuning). */
const BOUNDS = Object.freeze({
  dspIniSet: [0, 1500], dspMinSet: [0, 1500], dspMaxSet: [0, 1500], dspTrim: [-100, 0], dspRes: [0, 200], dspMaxRes: [0, 300], dspIgnore: [0, 50],
  satMin: [8, 20], satMax: [10, 25], oatMin: [-10, 30], oatMax: [-10, 35], satTrim: [0, 1], satRes: [-2, 0], satMaxRes: [-5, 0], satIgnore: [0, 50],
  delaySec: [0, 3600], periodSec: [10, 1800],
});

/**
 * One stored sample: hook time, fan state, outdoor air temperature and request counts.
 * @typedef {{ t: number, fan: boolean, oat: number | null, reqP: number, reqC: number }} Sample
 */

/**
 * Preserve the complete fan-on controller replay. Only display/export callers may request
 * a truncated view; the supervisor releases at its replay budget instead of reseeding.
 * @param {Sample[]} history @param {number} [maxSamples]
 */
function trimHistory(history, maxSamples = Infinity) {
  let start = 0;
  for (let i = 1; i < history.length; i += 1) if (history[i].fan && !history[i - 1].fan) start = i;
  const kept = history.slice(start);
  return kept.length > maxSamples ? kept.slice(kept.length - maxSamples) : kept;
}

/**
 * The JS engine's settings for the same parameters. The CDL TrimAndRespond holds iniSet for delTim plus one
 * samplePeriod: its sampler fires at delTim too, but reads the enable signal from just before that instant (pre()),
 * so the first trim lands one period later (LBNL reference, test/reference in obc). The field program trims at
 * delTim, so it is given delTim + samplePeriod as its start-up delay; both engines then trim at the same samples.
 * @param {Record<string, number>} p
 */
function jsConfig(p) {
  const pt = (/** @type {number} */ v) => TR.pt(v);
  const startUpMinutes = (p.delaySec + p.periodSec) / 60;
  return {
    dsp: {
      SP0: pt(p.dspIniSet), SPmin: pt(p.dspMinSet), SPmax: pt(p.dspMaxSet), StartUpDelayMinutes: pt(startUpMinutes), UpdateMinutes: pt(p.periodSec / 60),
      Ignore: pt(p.dspIgnore), SPtrim: pt(p.dspTrim), SPres: pt(p.dspRes), SPResMax: pt(p.dspMaxRes),
    },
    sat: {
      SP0: pt(p.satMax), SPmin: pt(p.satMin), SPmax: pt(p.satMax), OatMin: pt(p.oatMin), OatMax: pt(p.oatMax),
      StartUpDelayMinutes: pt(startUpMinutes), UpdateMinutes: pt(p.periodSec / 60), Ignore: pt(p.satIgnore),
      SPtrim: pt(p.satTrim), SPres: pt(p.satRes), SPResMax: pt(p.satMaxRes),
    },
  };
}

/**
 * Supply air temperature setpoint from T-max and the outdoor air temperature (G36 5.16.2.3): T-max at or below oatMin,
 * satMin at or above oatMax, linear in between (the port's interpolate()).
 * @param {number} oat @param {number} tMax @param {Record<string, number>} p
 */
function oatReset(oat, tMax, p) {
  if (oat <= p.oatMin) return tMax;
  if (oat >= p.oatMax) return p.satMin;
  if (Math.abs(p.oatMin - p.oatMax) < 0.001) return tMax;
  const v = tMax + ((p.satMin - tMax) / (p.oatMax - p.oatMin)) * (oat - p.oatMin);
  return Math.min(Math.max(v, p.satMin), p.satMax);
}

/** @param {Sample[]} history @param {Record<string, number>} p */
function replayJs(history, p) {
  const cfg = jsConfig(p);
  const dsp = TR.createDuctStaticTR();
  const sat = TR.createSatTR({ config: cfg.sat });
  /** @type {any} */
  let d = null;
  /** @type {any} */
  let s = null;
  for (const h of history) {
    const nowMs = h.t * 1000;
    d = dsp.step({ nowMs, fanRunCmd: TR.pt(h.fan), totalRequests: TR.pt(h.reqP), config: cfg.dsp });
    s = sat.step({ nowMs, fanRunCmd: TR.pt(h.fan), outsideAirTemp: h.oat === null ? null : TR.pt(h.oat), totalRequests: TR.pt(h.reqC), config: cfg.sat });
  }
  // The field program holds its SAT output between trim-and-respond samples; Guideline 36 5.16.2.3 and the CDL
  // SupplyTemperature block keep resetting it from the outdoor air temperature every step with T-max held. The port
  // stays as the field program wrote it; the js engine applies the outdoor air reset on the samples in between.
  const last = history.length ? history[history.length - 1] : null;
  if (s && s.action === 'wait' && last && last.oat !== null && Number.isFinite(s.tMax)) {
    s = { ...s, value: oatReset(last.oat, /** @type {number} */ (s.tMax), p) };
  }
  return {
    dspSp: d && Number.isFinite(d.value) ? /** @type {number} */ (d.value) : null,
    satSp: s && Number.isFinite(s.value) ? /** @type {number} */ (s.value) : null,
    tMax: s && Number.isFinite(s.tMax) ? s.tMax : null,
    status: { dsp: d ? d.status : 'null', sat: s ? s.status : 'null' },
  };
}

/** Fresh generated modules and clock: generated blocks keep state in closures and share one clock. */
function loadCdl() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  return {
    clock: require(path.join(GEN, 'TimeManager.js')),
    trimAndRespond: require(path.join(GEN, G36, 'Generic/TrimAndRespond.js')),
    supplyTemperature: require(path.join(GEN, G36, 'AHUs/MultiZone/VAV/SetPoints/SupplyTemperature.js')),
  };
}

/** @param {Sample[]} history @param {Record<string, number>} p */
function replayCdl(history, p) {
  const { clock, trimAndRespond, supplyTemperature } = loadCdl();
  clock.reset(0);
  const dsp = trimAndRespond({
    iniSet: p.dspIniSet, minSet: p.dspMinSet, maxSet: p.dspMaxSet, delTim: p.delaySec, samplePeriod: p.periodSec,
    numIgnReq: p.dspIgnore, triAmo: p.dspTrim, resAmo: p.dspRes, maxRes: p.dspMaxRes,
  });
  const sat = supplyTemperature({
    TSupCoo_min: p.satMin + K, TSupCoo_max: p.satMax + K, TOut_min: p.oatMin + K, TOut_max: p.oatMax + K,
    delTim: p.delaySec, samplePeriod: p.periodSec, numIgnReq: p.satIgnore, triAmo: p.satTrim, resAmo: p.satRes, maxRes: p.satMaxRes,
  });
  /** @type {number | null} */
  let dspSp = null;
  /** @type {number | null} */
  let satSp = null;
  let last = history.length ? history[0].t : 0;
  for (const h of history) {
    if (h.t > last) clock.advance(h.t - last);
    last = h.t;
    dspSp = dsp({ numOfReq: h.reqP, uDevSta: h.fan }).y;
    // Operating mode: occupied (1) while the fan runs, unoccupied (7) otherwise; the hook has no mode point yet.
    const oat = h.oat === null ? null : h.oat + K;
    satSp = oat === null ? null : sat({ TOut: oat, u1SupFan: h.fan, uOpeMod: h.fan ? 1 : 7, uZonTemResReq: h.reqC }).TAirSupSet - K;
  }
  // The CDL blocks work in K: 285.15 - 273.15 leaves float noise (11.999999999999943), so round what gets written.
  const r4 = (/** @type {number | null} */ v) => (Number.isFinite(v) ? Math.round(/** @type {number} */ (v) * 1e4) / 1e4 : null);
  return {
    dspSp: r4(dspSp),
    satSp: r4(satSp),
    tMax: null,
    status: { dsp: 'ok', sat: satSp === null ? 'null' : 'ok' },
  };
}

/**
 * Replay one engine over the history and return the set points it would hold now.
 * @param {'js'|'cdl'} engine @param {Sample[]} history @param {Partial<typeof DEFAULTS>} [params]
 */
function replay(engine, history, params) {
  const p = { ...DEFAULTS, ...(params || {}) };
  if (!history.length) return { engine, dspSp: null, satSp: null, tMax: null, status: { dsp: 'null', sat: 'null' } };
  if (engine === 'cdl') return { engine, ...replayCdl(history, p) };
  if (engine === 'js') return { engine, ...replayJs(history, p) };
  throw new Error(`unknown airside engine ${engine} (js or cdl)`);
}

/** @param {unknown} v */
function engineOf(v) {
  const s = String(v && typeof v === 'object' && 'string' in /** @type {any} */ (v) ? /** @type {any} */ (v).string : v || 'js').trim().toLowerCase();
  return ENGINES.includes(s) ? /** @type {'js'|'cdl'} */ (s) : null;
}

module.exports = { ENGINES, DEFAULTS, BOUNDS, trimHistory, replay, engineOf };
