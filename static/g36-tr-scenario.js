// GENERATED browser copy of hooks/lib/apps/airside-g36/tr_scenario.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Trim and respond teaching scenario: runs the reference T&R blocks (reference/trim_respond.js) against a small
 * closed-form teaching plant built from the zones the data model lists for one air handler. Output is SIMULATOR data
 * (source quality `sim`) for the Airside dashboard panel and the tests, never a measurement.
 *
 * Teaching plant (stated, deliberately simple): each zone has a load fraction from occupancy, an outdoor air
 * temperature profile and a per-zone solar phase derived from its id; required airflow scales with the load and the
 * supply air temperature; the airflow a fully open damper can pass scales with the square root of duct static; a zone
 * that cannot get its airflow warms toward its setpoint plus a deficit, with a 15 minute time constant. The coil is
 * assumed to hold the supply air temperature setpoint. SI throughout.
 * CommonJS for tests; browser global NfG36TrScenario (generated copy in static/).
 */
(function (root, factory) {
  // The dependency path is a variable so the generated browser copy (static/) type-checks without it.
  const dep = './reference/trim_respond.js';
  if (typeof module === 'object' && module.exports) module.exports = factory(require(dep));
  else /** @type {any} */ (root).NfG36TrScenario = factory(/** @type {any} */ (root).NfG36TrimRespond);
})(typeof self !== 'undefined' ? self : this, function (/** @type {any} */ TR) {
  'use strict';

  /** Guideline 36 example T&R values (duct static Table 5.1.14.4, supply air temperature example), SI. */
  const CONFIG = Object.freeze({
    dsp: { SP0: 120, SPmin: 37, SPmax: 370, StartUpDelayMinutes: 5, UpdateMinutes: 2, Ignore: 2, SPtrim: -10, SPres: 15, SPResMax: 37 },
    sat: { SP0: 18, SPmin: 12, SPmax: 18, OatMin: 16, OatMax: 21, StartUpDelayMinutes: 10, UpdateMinutes: 2, Ignore: 2, SPtrim: 0.1, SPres: -0.2, SPResMax: -0.6 },
  });
  const PERIOD_S = 10;
  const DESIGN_SP_PA = 250;
  const ZONE_SP_C = 23.5;

  /** Stable 0..1 from a string id. @param {string} s */
  function hash01(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 10000) / 10000;
  }
  /** @param {Record<string, number>} o */
  const pts = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, TR.pt(v)]));

  /**
   * Scope (core/scope.js): the air handler runs trim and respond only when `ahuInScope` is true; otherwise it is left to
   * its local control and the result is `skipped`. Every zone still draws air, but only zones with `inScope: true`
   * send requests to the loops. Both default to OFF.
   * @param {{ zones: Array<{ id: string, maxLs?: number|null, minLs?: number|null, inScope?: boolean }>, ahuInScope?: boolean, startHour?: number, hours?: number, peak?: number, sampleMin?: number }} o
   */
  function run(o) {
    const engine = 'T&R teaching scenario (reference blocks on a closed-form plant, not EnergyPlus)';
    if (o.ahuInScope !== true) {
      return { quality: 'sim', engine, config: CONFIG, skipped: 'ahu_not_in_scope', inScope: 0, zones: [], series: [], actions: [], contrib: {} };
    }
    const zones = (o.zones || []).map((z) => {
      const max = Number.isFinite(z.maxLs) && /** @type {number} */ (z.maxLs) > 0 ? /** @type {number} */ (z.maxLs) : 150;
      const min = Number.isFinite(z.minLs) && /** @type {number} */ (z.minLs) >= 0 ? /** @type {number} */ (z.minLs) : 0.2 * max;
      return { id: z.id, inScope: z.inScope === true, max, min, phase: hash01(z.id), gain: 0.75 + 0.5 * hash01(`${z.id}#g`), tz: ZONE_SP_C, gen: TR.createZoneRequestGenerator() };
    });
    const startH = o.startHour === undefined ? 5 : o.startHour;
    const hours = o.hours || 14;
    const peak = o.peak === undefined ? 1 : o.peak;
    const every = Math.max(1, Math.round(((o.sampleMin || 1) * 60) / PERIOD_S));
    const dsp = TR.createDuctStaticTR();
    const sat = TR.createSatTR({ config: pts(CONFIG.sat) });
    const dspCfg = pts(CONFIG.dsp);
    const satCfg = pts(CONFIG.sat);
    let dspSp = CONFIG.dsp.SP0;
    let satSp = CONFIG.sat.SP0;
    /** @type {Array<any>} */
    const series = [];
    /** @type {Array<{ t: number, loop: 'dsp'|'sat', action: string, value: number }>} */
    const actions = [];
    /** Request-minutes per zone. @type {Record<string, { pressure: number, cooling: number }>} */
    const contrib = Object.fromEntries(zones.map((z) => [z.id, { pressure: 0, cooling: 0 }]));
    const steps = Math.round((hours * 3600) / PERIOD_S);
    for (let k = 0; k <= steps; k += 1) {
      const h = startH + (k * PERIOD_S) / 3600;
      const nowMs = Math.round(h * 3600000);
      const fanOn = h >= 6 && h < startH + hours - 0.25;
      const oat = 17 + 9 * Math.sin((Math.PI * (h - 9)) / 12);
      const occ = h < 7 ? 0 : h < 8 ? h - 7 : h < 18 ? 1 : 0.3;
      let reqP = 0;
      let reqC = 0;
      const cap = Math.sqrt(Math.max(dspSp, 1) / DESIGN_SP_PA) * 1.15;
      const perZone = [];
      for (const z of zones) {
        const solar = Math.max(0, Math.sin((Math.PI * (h - 6 - 6 * z.phase)) / 10));
        const load = fanOn ? peak * z.gain * (0.1 + 0.4 * occ + 0.25 * solar + 0.02 * Math.max(0, oat - 22)) : 0;
        const qReq = load * z.max * ((ZONE_SP_C - 12.8) / Math.max(ZONE_SP_C - satSp, 3));
        const loop = Math.max(0, Math.min(100, ((qReq - z.min) / Math.max(z.max - z.min, 1)) * 100 + (qReq > z.max ? 100 : 0)));
        const flowSp = z.min + (Math.min(loop, 100) / 100) * (z.max - z.min);
        const qCap = cap * z.max;
        const flow = fanOn ? Math.min(flowSp, qCap) : 0;
        const damper = fanOn ? Math.min(100, (flowSp / Math.max(qCap, 1)) * 100) : 0;
        const deficit = Math.max(0, qReq - flow) / z.max;
        const target = ZONE_SP_C + 6 * deficit - (fanOn && qReq < z.min ? 0.5 : 0);
        z.tz += (target - z.tz) * (PERIOD_S / 900);
        const r = fanOn
          ? z.gen.step({ damper: TR.pt(damper), flow: TR.pt(flow), flowSp: TR.pt(flowSp), zoneTemp: TR.pt(z.tz), zoneCoolingSp: TR.pt(ZONE_SP_C), zoneDemand: TR.pt(loop) })
          : z.gen.step({});
        // Out-of-scope zones are left to local control: their requests are not counted.
        const rp = z.inScope ? r.pressureRequests : 0;
        const rc = z.inScope ? r.coolingRequests : 0;
        reqP += rp;
        reqC += rc;
        contrib[z.id].pressure += (rp * PERIOD_S) / 60;
        contrib[z.id].cooling += (rc * PERIOD_S) / 60;
        perZone.push({ id: z.id, inScope: z.inScope, p: rp, c: rc, damper, flow, flowSp, tz: z.tz, loop });
      }
      const d = dsp.step({ nowMs, fanRunCmd: TR.pt(fanOn), totalRequests: TR.pt(reqP), config: dspCfg });
      const s = sat.step({ nowMs, fanRunCmd: TR.pt(fanOn), outsideAirTemp: TR.pt(oat), totalRequests: TR.pt(reqC), config: satCfg });
      if (d.value !== null) dspSp = d.value;
      if (s.value !== null) satSp = s.value;
      if (d.action === 'trim' || d.action === 'respond') actions.push({ t: h, loop: 'dsp', action: d.action, value: dspSp });
      if (s.action === 'trim' || s.action === 'respond') actions.push({ t: h, loop: 'sat', action: s.action, value: satSp });
      if (k % every === 0) series.push({ t: h, fanOn, oat, reqP, reqC, dspSp, satSp, tMax: s.tMax, zones: perZone });
    }
    return { quality: 'sim', engine, config: CONFIG, skipped: null, inScope: zones.filter((z) => z.inScope).length, zones: zones.map((z) => ({ id: z.id, inScope: z.inScope, maxLs: z.max, minLs: z.min })), series, actions, contrib };
  }

  return { CONFIG, run, hash01 };
});
