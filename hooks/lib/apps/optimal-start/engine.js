'use strict';
/**
 * Optimal start engine: the LBNL CDL block `Buildings.Controls.OBC.Utilities.OptimalStart`, compiled by obc
 * (generated/obc/, never edited by hand), replayed over the stored hook samples.
 *
 * One air handler serves a zone group. The block runs twice: a heating-only instance fed the zone with the largest
 * heating deficit (occupied heating setpoint minus zone temperature) and a cooling-only instance fed the zone with the
 * largest cooling excess. The group starts when either instance says so (G36 5.1.9: the group's start time is the
 * earliest start any of its zones needs); tOpt is the larger of the two.
 *
 * NF starts a new process for each hook run, so the block cannot keep its state in memory. It is replayed from the
 * stored samples (one per hook run, kept for nDay + 1 days, which is what the block's nDay moving mean of the learned
 * temperature slope looks back over). The block is checked against the LBNL Dymola reference results at this
 * replay step in tests/optimal-start.test.mjs.
 * SI: degC in the samples, K inside the block, seconds.
 */

const path = require('node:path');

const GEN = path.join(__dirname, '..', '..', '..', '..', 'generated', 'obc');
const BLOCK = 'Buildings/Controls/OBC/Utilities/OptimalStart.js';
const K = 273.15;

/** CDL parameter defaults of OptimalStart (tOptMax 3 h, nDay 3, thrOptOn 60 s, uLow 0, uHigh 0.5 K). */
const DEFAULTS = Object.freeze({ tOptMax: 10800, nDay: 3, thrOptOn: 60, uLow: 0, uHigh: 0.5 });
/** Allowed range of each parameter for per-site tuning. */
const BOUNDS = Object.freeze({ tOptMax: [0, 21600], nDay: [1, 7], thrOptOn: [0, 3600], uLow: [0, 1], uHigh: [0.1, 3] });

/**
 * One stored sample: hook time (s), seconds to the next occupancy start, and the critical zones in degC.
 * hT/hSp: zone with the largest heating deficit and its occupied heating setpoint; cT/cSp: largest cooling excess.
 * @typedef {{ t: number, tNexOcc: number, hT: number, hSp: number, cT: number, cSp: number }} Sample
 */

/**
 * Keep the samples of the last nDay + 1 days.
 * @param {Sample[]} history @param {number} nowS @param {number} [nDay]
 */
function trimHistory(history, nowS, nDay = DEFAULTS.nDay) {
  const from = nowS - (nDay + 1) * 86400;
  return history.filter((h) => h.t >= from && h.t <= nowS);
}

/** Fresh generated modules and clock: generated blocks keep state in closures and share one clock. */
function loadCdl() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(GEN)) delete require.cache[k];
  return { clock: require(path.join(GEN, 'TimeManager.js')), optimalStart: require(path.join(GEN, BLOCK)) };
}

/**
 * Replay the block over the samples and return its outputs at the last one.
 * @param {Sample[]} history @param {Partial<Record<keyof typeof DEFAULTS, number>>} [params]
 * @returns {{ optOn: boolean, tOpt: number | null, heating: { optOn: boolean, tOpt: number } | null, cooling: { optOn: boolean, tOpt: number } | null }}
 */
function replay(history, params) {
  const p = { ...DEFAULTS, ...(params || {}) };
  if (!history.length) return { optOn: false, tOpt: null, heating: null, cooling: null };
  const { clock, optimalStart } = loadCdl();
  clock.reset(history[0].t);
  const common = { nDay: p.nDay, thrOptOn: p.thrOptOn, tOptMax: p.tOptMax, uLow: p.uLow, uHigh: p.uHigh };
  const hea = optimalStart({ ...common, computeHeating: true, computeCooling: false });
  const coo = optimalStart({ ...common, computeHeating: false, computeCooling: true });
  /** @type {any} */
  let h = null;
  /** @type {any} */
  let c = null;
  let last = history[0].t;
  for (const s of history) {
    if (s.t > last) clock.advance(s.t - last);
    last = s.t;
    // The block reads both setpoints; the one its mode does not compute is only wired to a constant.
    h = hea({ tNexOcc: s.tNexOcc, TZon: s.hT + K, TSetZonHea: s.hSp + K, TSetZonCoo: s.cSp + K });
    c = coo({ tNexOcc: s.tNexOcc, TZon: s.cT + K, TSetZonHea: s.hSp + K, TSetZonCoo: s.cSp + K });
  }
  const r1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;
  const heating = { optOn: h.optOn === true, tOpt: r1(Number(h.tOpt)) };
  const cooling = { optOn: c.optOn === true, tOpt: r1(Number(c.tOpt)) };
  return { optOn: heating.optOn || cooling.optOn, tOpt: Math.max(heating.tOpt, cooling.tOpt), heating, cooling };
}

module.exports = { DEFAULTS, BOUNDS, BLOCK, trimHistory, replay };
