'use strict';
/**
 * Chilled water plant reset engine: the LBNL CDL Guideline 36 sequences compiled by obc (generated/obc/, never edited
 * by hand), chained as Guideline 36 5.20.5 describes and replayed over the stored hook samples:
 *
 *   per air handler  G36.AHUs.MultiZone.VAV.SetPoints.PlantRequests   (supply air temperature vs its setpoint and the
 *                                                                       cooling coil valve -> chilled water reset requests)
 *   plant            G36.Plants.Chillers.SetPoints.ChilledWaterPlantReset  (trim and respond on the summed requests,
 *                                                                       enabled while any chilled water pump runs)
 *   plant            G36.Plants.Chillers.SetPoints.ChilledWaterSupply  (plant reset 0..1 -> differential pressure
 *                                                                       setpoint first, then supply temperature setpoint)
 *
 * A plant whose site config binds chilled_water_reset_request_count takes that count instead of the air handler
 * requests. NF starts a new process for each hook run, so the blocks are replayed from the stored samples (one per hook
 * run since a chilled water pump last started). SI: degC and Pa in the samples, K inside the blocks.
 */

const path = require('node:path');

const GEN = path.join(__dirname, '..', '..', '..', '..', 'generated', 'obc');
const G36 = 'Buildings/Controls/OBC/ASHRAE/G36';
const K = 273.15;

/**
 * CDL defaults: ChilledWaterPlantReset (delTim 900 s, holTim 900 s, samplePeriod 300 s, triAmo -0.02, resAmo 0.03,
 * maxRes 0.07, numIgnReq 2, iniSet 1), ChilledWaterSupply (TPlaChiWatSupMax 288.706 K = 15.56 degC, dpChiWatMin
 * 34473.8 Pa). TChiWatSupMin and dpChiWatMax have no CDL default: they are the plant's design values (here 5.56 degC
 * = 42 degF, the Guideline 36 example, and 137895 Pa = 20 psi).
 */
const DEFAULTS = Object.freeze({
  delTim: 900, holTim: 900, samplePeriod: 300, triAmo: -0.02, resAmo: 0.03, maxRes: 0.07, numIgnReq: 2, iniSet: 1,
  chwsMinC: 5.56, chwsMaxC: 15.556, dpMinPa: 34473.8, dpMaxPa: 137895,
});
const BOUNDS = Object.freeze({
  delTim: [0, 3600], holTim: [0, 3600], samplePeriod: [60, 1800], triAmo: [-0.2, 0], resAmo: [0, 0.2], maxRes: [0, 0.5],
  numIgnReq: [0, 20], iniSet: [0, 1], chwsMinC: [3, 12], chwsMaxC: [6, 20], dpMinPa: [0, 500000], dpMaxPa: [0, 500000],
});

/**
 * One stored sample: hook time (s), each chilled water pump's status, and either each air handler's supply air
 * temperature, its setpoint (degC) and cooling valve (0..1), or the plant's own request count.
 * @typedef {{ tSup: number, tSupSet: number, uCoo: number }} AhuSample
 * @typedef {{ t: number, pumps: boolean[], ahus?: (AhuSample | null)[], req?: number | null }} Sample `ahus` follows the
 *   plant's served air handlers in a fixed order; null where that air handler had no fresh reading (it sends no requests).
 */

/**
 * Keep the samples since a chilled water pump last started, at most maxSamples (oldest dropped).
 * @param {Sample[]} history @param {number} [maxSamples]
 */
function trimHistory(history, maxSamples = 1440) {
  const on = (/** @type {Sample} */ s) => s.pumps.some(Boolean);
  let start = 0;
  for (let i = 1; i < history.length; i += 1) if (on(history[i]) && !on(history[i - 1])) start = i;
  const kept = history.slice(start);
  return kept.length > maxSamples ? kept.slice(kept.length - maxSamples) : kept;
}

/** Fresh generated modules and clock: generated blocks keep state in closures and share one clock. */
function loadCdl() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  return {
    clock: require(path.join(GEN, 'TimeManager.js')),
    plantRequests: require(path.join(GEN, G36, 'AHUs/MultiZone/VAV/SetPoints/PlantRequests.js')),
    plantReset: require(path.join(GEN, G36, 'Plants/Chillers/SetPoints/ChilledWaterPlantReset.js')),
    supply: require(path.join(GEN, G36, 'Plants/Chillers/SetPoints/ChilledWaterSupply.js')),
  };
}

const r4 = (/** @type {number} */ v) => Math.round(v * 1e4) / 1e4;

/**
 * Replay the chain over the samples and return its outputs at the last one.
 * @param {Sample[]} history @param {Partial<typeof DEFAULTS>} [params]
 * @returns {{ reset: number | null, chwsSpC: number | null, dpSpPa: number | null, requests: number, perAhu: number[] }}
 */
function replay(history, params) {
  const p = { ...DEFAULTS, ...(params || {}) };
  if (!history.length) return { reset: null, chwsSpC: null, dpSpPa: null, requests: 0, perAhu: [] };
  const { clock, plantRequests, plantReset, supply } = loadCdl();
  clock.reset(history[0].t);
  const nPum = Math.max(1, history[history.length - 1].pumps.length);
  const reset = plantReset({
    delTim: p.delTim, holTim: p.holTim, samplePeriod: p.samplePeriod, triAmo: p.triAmo, resAmo: p.resAmo, maxRes: p.maxRes,
    numIgnReq: p.numIgnReq, iniSet: p.iniSet, nPum,
  });
  const sup = supply({ nRemDpSen: 1, dpChiWatMin: [p.dpMinPa], dpChiWatMax: [p.dpMaxPa], TChiWatSupMin: p.chwsMinC + K, TPlaChiWatSupMax: p.chwsMaxC + K });
  /** @type {any[]} */
  const reqBlocks = [];
  /** @type {any} */
  let out = null;
  /** @type {any} */
  let res = null;
  let requests = 0;
  /** @type {number[]} */
  let perAhu = [];
  let last = history[0].t;
  for (const s of history) {
    if (s.t > last) clock.advance(s.t - last);
    last = s.t;
    perAhu = [];
    for (const [i, a] of (s.ahus || []).entries()) {
      if (!reqBlocks[i]) reqBlocks[i] = plantRequests({});
      if (!a) { perAhu.push(0); continue; }
      const r = reqBlocks[i]({ TAirSup: a.tSup + K, TAirSupSet: a.tSupSet + K, uCooCoiSet: a.uCoo, uHeaCoiSet: 0 });
      perAhu.push(Number(r.yChiWatResReq) || 0);
    }
    requests = Number.isFinite(s.req) ? Math.max(0, Math.round(/** @type {number} */ (s.req))) : perAhu.reduce((x, y) => x + y, 0);
    const pumps = Array.from({ length: nPum }, (_, i) => Boolean(s.pumps[i]));
    // chaPro (chiller staging in progress) is false: this hook does not stage chillers.
    res = reset({ uChiWatPum: pumps, TChiWatSupResReq: requests, chaPro: false });
    out = sup({ uChiWatPlaRes: res.yChiWatPlaRes });
  }
  const dp = Array.isArray(out.dpChiWatSet) ? out.dpChiWatSet[0] : out.dpChiWatSet;
  return { reset: r4(Number(res.yChiWatPlaRes)), chwsSpC: r4(Number(out.TChiWatSupSet) - K), dpSpPa: Math.round(Number(dp)), requests, perAhu };
}

module.exports = { DEFAULTS, BOUNDS, trimHistory, replay };