// GENERATED browser copy of hooks/lib/apps/chiller-plant/dashboards.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Chiller plant dashboard data: pure shapers from plant rows (teaching_plant.js today; measured or EnergyPlus-filled
 * trends later, same row shape) to chart series. No charting and no I/O; the view (static/chiller-plant-view.js) draws
 * them with ECharts. SI in, SI out; the view converts for display.
 *
 * Plant kW/ton follows Hartman: chillers + condenser pumps + tower fans. Chilled-water pumps are reported separately.
 * CommonJS for hooks and tests; browser global NfPlantDash (generated copy in static/).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).NfPlantDash = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KW_PER_TON = 3.517;

  /** Hartman all-plant efficiency bands, kW/ton (centrifugal plants; add 0.05 to 0.10 for screw chillers). */
  const HARTMAN_BANDS = Object.freeze([
    { label: 'Excellent', lo: 0.5, hi: 0.7 },
    { label: 'Good', lo: 0.7, hi: 0.85 },
    { label: 'Fair', lo: 0.85, hi: 1.0 },
    { label: 'Needs improvement', lo: 1.0, hi: 1.6 },
  ]);

  /** Condenser-water entering temperature bins for part-load curves, °C. */
  const CW_BINS = Object.freeze([
    { label: '< 21 °C', lo: -Infinity, hi: 21, mid: 19 },
    { label: '21 to 25 °C', lo: 21, hi: 25, mid: 23 },
    { label: '25 to 28 °C', lo: 25, hi: 28, mid: 26.5 },
    { label: '≥ 28 °C', lo: 28, hi: Infinity, mid: 29.4 },
  ]);

  /** @param {any[]} rows */
  const running = (rows) => (rows || []).filter((r) => r.plantOn && r.loadKw > 0);

  /** Band an efficiency value falls in. @param {number} kwPerTon */
  function band(kwPerTon) {
    return (HARTMAN_BANDS.find((b) => kwPerTon >= b.lo && kwPerTon < b.hi) || (kwPerTon < 0.5 ? HARTMAN_BANDS[0] : HARTMAN_BANDS[3])).label;
  }

  /** Plant kW/ton vs load, one point per sample. @param {any[]} rows */
  function plantScatter(rows) {
    return running(rows).map((r) => ({ loadKw: r.loadKw, tons: r.loadKw / KW_PER_TON, kwPerTon: r.plantKw / (r.loadKw / KW_PER_TON), wb: r.wb, day: r.day, hour: r.hour, band: band(r.plantKw / (r.loadKw / KW_PER_TON)) }));
  }

  /**
   * Mean kW by device group per load bin (percent of design peak).
   * @param {any[]} rows @param {number} peakKw @param {number} [n]
   */
  function stackedByLoad(rows, peakKw, n) {
    const k = n || 8;
    const bins = Array.from({ length: k }, (_, i) => ({ lo: (100 * i) / k, hi: (100 * (i + 1)) / k, count: 0, chiller: 0, tower: 0, cwPump: 0, chwPump: 0 }));
    for (const r of running(rows)) {
      const pct = (100 * r.loadKw) / peakKw;
      const b = bins[Math.min(k - 1, Math.max(0, Math.floor(pct / (100 / k))))];
      b.count += 1; b.chiller += r.chillerKw; b.tower += r.towerKw; b.cwPump += r.cwPumpKw; b.chwPump += r.chwPumpKw;
    }
    return bins.map((b) => ({ label: `${Math.round(b.lo)} to ${Math.round(b.hi)} %`, count: b.count,
      chiller: b.count ? b.chiller / b.count : null, tower: b.count ? b.tower / b.count : null, cwPump: b.count ? b.cwPump / b.count : null, chwPump: b.count ? b.chwPump / b.count : null }));
  }

  /**
   * One chiller's kW/ton vs PLR, binned by condenser entering temperature, with the model curve per bin.
   * @param {any[]} rows @param {any} chiller @param {(ch: any, op: any) => { kw: number, capAvail: number }} point
   * @param {number} chwsC design supply temperature for the curves
   */
  function partLoad(rows, chiller, point, chwsC) {
    const pts = CW_BINS.map(() => /** @type {number[][]} */ ([]));
    for (const r of running(rows)) {
      const c = (r.chillers || []).find((/** @type {any} */ x) => x.id === chiller.id);
      if (!c || !c.loadKw) continue;
      const i = CW_BINS.findIndex((b) => c.cwsC >= b.lo && c.cwsC < b.hi);
      if (i >= 0) pts[i].push([c.plr, c.kw / (c.loadKw / KW_PER_TON)]);
    }
    const curves = CW_BINS.map((b) => {
      const cap = point(chiller, { chwsC, cwsC: b.mid, loadKw: 1 }).capAvail;
      const out = [];
      for (let p = 0.1; p <= 1.0001; p += 0.05) {
        const load = p * cap;
        out.push([Number(p.toFixed(2)), point(chiller, { chwsC, cwsC: b.mid, loadKw: load }).kw / (load / KW_PER_TON)]);
      }
      return out;
    });
    return CW_BINS.map((b, i) => ({ bin: b.label, mid: b.mid, points: pts[i], curve: curves[i] }));
  }

  /**
   * Tower approach (condenser supply minus wet bulb) vs wet bulb for each running tower, with the design approach.
   * @param {any[]} rows @param {number} designApproachK
   */
  function towerApproach(rows, designApproachK) {
    const pts = [];
    for (const r of running(rows)) for (const c of r.chillers || []) pts.push({ wb: r.wb, approach: c.cwsC - r.wb, speed: c.towerSpeed, id: c.id, atSetpoint: Math.abs(c.cwsC - c.cwsSpC) < 0.05 });
    return { points: pts, design: designApproachK };
  }

  /**
   * Chilled-water ΔT vs load with the design ΔT, and flow per running chiller against design.
   * @param {any[]} rows @param {number} peakKw @param {number} designDtK
   */
  function lowDeltaT(rows, peakKw, designDtK) {
    const pts = running(rows).map((r) => ({ loadPct: (100 * r.loadKw) / peakKw, dt: r.dtK, flowRatio: r.flowLs / r.designFlowOnLs, stagedForFlow: !!r.stagedForFlow, chillers: (r.combo || []).length }));
    const flagged = pts.filter((p) => p.stagedForFlow).length;
    return { points: pts, designDt: designDtK, stagedForFlowShare: pts.length ? flagged / pts.length : 0 };
  }

  /**
   * Operating points for the staging map. The map itself (best combination over load and condenser temperature)
   * needs an EnergyPlus sweep of every combination; until the co-sim worker exposes plant outputs it is a placeholder.
   * @param {any[]} rows @param {number} peakKw @param {Record<string, string>} [labels] chiller id to label
   */
  function stagingPoints(rows, peakKw, labels) {
    return {
      status: 'needs EnergyPlus gap fill',
      points: running(rows).map((r) => ({ loadPct: (100 * r.loadKw) / peakKw, cwsC: (r.chillers || []).reduce((/** @type {number} */ s, /** @type {any} */ c) => s + c.cwsC, 0) / Math.max(1, (r.chillers || []).length), combo: (r.combo || []).map((/** @type {string} */ id) => (labels && labels[id]) || id).join(' + ') })),
    };
  }

  /** One day of the plant reset (setpoints and requests). @param {any[]} rows @param {number} day */
  function resetDay(rows, day) {
    return (rows || []).filter((r) => r.day === day).map((r) => ({ hour: r.hour, plantOn: r.plantOn, chwsSp: r.plantOn ? r.chwsSp : null, dpSp: r.plantOn ? r.dpSp : null, requests: r.requests, loadKw: r.loadKw }));
  }

  /** Energy summary and the comparison with a baseline run. @param {any} totals @param {any} [base] */
  function kpis(totals, base) {
    const kwPerTon = totals.tonHours ? totals.plantKwh / totals.tonHours : null;
    const baseKpt = base && base.tonHours ? base.plantKwh / base.tonHours : null;
    return {
      plantKwh: totals.plantKwh, chwPumpKwh: totals.chwPumpKwh, tonHours: totals.tonHours, kwPerTon, hoursStagedForFlow: totals.hoursStagedForFlow,
      baselineKwPerTon: baseKpt, savingPct: base && base.plantKwh ? (100 * (base.plantKwh + base.chwPumpKwh - totals.plantKwh - totals.chwPumpKwh)) / (base.plantKwh + base.chwPumpKwh) : null,
    };
  }

  return { KW_PER_TON, HARTMAN_BANDS, CW_BINS, band, plantScatter, stackedByLoad, partLoad, towerApproach, lowDeltaT, stagingPoints, resetDay, kpis };
});
