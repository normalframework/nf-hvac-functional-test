/**
 * Psychrometric model for the Airside tab: air states, the AHU process loop (outdoor, mixed, off-coil, supply,
 * room/return), coil, fan and room loads, and the chart's background lines. Property math is PsychroLib 2.5.0
 * (static/vendor/psychrolib, ASHRAE Handbook Fundamentals chapter 1, MIT), always in SI; imperial is display only.
 *
 * Every value carries its source quality (QUALITY): measured NF point, derived from other values (with the formula),
 * EnergyPlus live, EnergyPlus gap fill, simulator (JS teaching plant, fake or external co-sim) or missing. A state
 * with a missing humidity is drawn as incomplete; the loop is only closed from values that exist. Nothing here
 * invents a humidity or an airflow.
 *
 * Gap-fill contract (not implemented as calibration here): a caller may pass `fill` with per-state values from a
 * calibrated EnergyPlus model or the teaching plant. A fill only replaces a value that is missing, never a measured
 * one, and the filled value keeps the fill's quality (eplus_fill or sim) so the page can draw it hollow.
 * No DOM. Browser global NfftPsychro; CommonJS for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/psychrolib/psychrolib.js'));
  else /** @type {any} */ (root).NfftPsychro = factory(/** @type {any} */ (root).psychrolib);
})(typeof self !== 'undefined' ? self : this, function (/** @type {any} */ PL) {
  'use strict';

  if (PL) PL.SetUnitSystem(PL.SI);
  const SEA_LEVEL_PA = 101325;
  /** Assumed off-coil relative humidity of a wet (condensing) cooling coil when no sensor reads it. */
  const WET_COIL_RH = 0.95;
  /** Assumed fan total efficiency for the fan-heat temperature rise when only the design pressure is known. */
  const FAN_ETA = 0.7;
  /** Below this OAT-RAT spread the temperature-based OA fraction is not trusted. */
  const OAF_MIN_SPREAD_K = 2;

  /** Source qualities, best first. `rank` orders them so a derived value carries the worst of its inputs. */
  const QUALITY = Object.freeze({
    measured: { rank: 0, label: 'Measured NF point' },
    derived: { rank: 1, label: 'Derived from other values' },
    eplus_live: { rank: 2, label: 'EnergyPlus live' },
    eplus_fill: { rank: 3, label: 'EnergyPlus gap fill' },
    boptest: { rank: 3, label: 'BOPTEST model state' },
    sim: { rank: 4, label: 'Simulator (teaching plant or co-sim double)' },
    design: { rank: 5, label: 'Design or catalog value' },
    illustrative: { rank: 6, label: 'Illustrative example, not live' },
    missing: { rank: 7, label: 'Missing' },
  });

  /**
   * Source quality of one card reading (overview-model readings: value, simSource) under the reported engine.
   * Real site points are measured. Simulator points are EnergyPlus live only when the engine reported live EnergyPlus
   * and the point's own source is energyplus; a synthetic, design or derived sim point is never measured.
   * @param {any} r reading or null
   * @param {{ sim?: boolean, engine?: number|null }} ctx
   * @returns {{ q: string, note: string }}
   */
  function qualityOf(r, ctx) {
    if (!r || r.value === null || r.value === undefined || !Number.isFinite(r.value)) return { q: 'missing', note: r && r.point ? `${r.point} has no value` : 'no point in the model' };
    if (!ctx.sim) return { q: 'measured', note: r.point || '' };
    const src = r.simSource || '';
    if (src === 'synthetic') return { q: 'sim', note: 'synthetic: computed from design curves, not modelled' };
    if (src === 'design') return { q: 'design', note: 'design value from the layout data model' };
    if (ctx.engine === 1 && src === 'energyplus') return { q: 'eplus_live', note: 'EnergyPlus output (as tagged by the sim device)' };
    if (ctx.engine === 1 && src === 'derived') return { q: 'sim', note: 'sim device value derived from EnergyPlus outputs' };
    if (ctx.engine === 1) return { q: 'sim', note: `sim device ${src || 'value'}, not an EnergyPlus output` };
    if (ctx.engine === 4 && (src === 'model_state' || src === 'energyplus' || src === '')) {
      return { q: 'boptest', note: 'BOPTEST modelled measurement (controls benchmark)' };
    }
    if (ctx.engine === 4 && src === 'model_input_echo') {
      return { q: 'derived', note: 'BOPTEST input echo (command applied by the plant)' };
    }
    if (ctx.engine === 4 && src === 'derived') {
      return { q: 'derived', note: 'derived from BOPTEST outputs (for example fan status from power)' };
    }
    if (ctx.engine === 4) return { q: 'boptest', note: `BOPTEST ${src || 'value'}` };
    if (ctx.engine === 3) return { q: 'sim', note: 'fake co-sim (test double)' };
    if (ctx.engine === 2) return { q: 'sim', note: 'external co-sim, not reported as live EnergyPlus' };
    return { q: 'sim', note: 'JS teaching plant' };
  }

  /** Worst quality of a list (missing wins). @param {string[]} qs */
  function worst(qs) {
    let w = 'measured';
    for (const q of qs) if ((QUALITY[q] || QUALITY.missing).rank > QUALITY[w].rank) w = q;
    return w;
  }

  /** Atmospheric pressure (Pa) from elevation, standard atmosphere; sea level when the site has no elevation. @param {number|null|undefined} elevM */
  function pressure(elevM) {
    if (elevM === null || elevM === undefined || !Number.isFinite(elevM)) return { pa: SEA_LEVEL_PA, note: 'sea level assumed: the site has no geoElevation tag' };
    return { pa: PL.GetStandardAtmPressure(elevM), note: `standard atmosphere at ${Math.round(elevM)} m (site geoElevation)` };
  }

  /** Humidity ratio (kg/kg) from dry bulb (°C) and RH (%). @param {number} t @param {number} rhPct @param {number} p */
  const wFromRh = (t, rhPct, p) => PL.GetHumRatioFromRelHum(t, Math.min(1, Math.max(0, rhPct / 100)), p);
  /** Saturation humidity ratio at t. @param {number} t @param {number} p */
  const wSat = (t, p) => PL.GetSatHumRatio(t, p);

  /**
   * Full air state from T and W (kg/kg). Null fields stay null; `complete` only when both exist.
   * @param {number|null} t @param {number|null} w @param {number} p
   */
  function stateTW(t, w, p) {
    const ok = Number.isFinite(t) && Number.isFinite(w);
    return {
      t: Number.isFinite(t) ? t : null, w: ok ? w : null, complete: ok,
      rh: ok ? PL.GetRelHumFromHumRatio(t, Math.max(w, 1e-7), p) * 100 : null,
      h: ok ? PL.GetMoistAirEnthalpy(t, w) : null,
      v: ok ? PL.GetMoistAirVolume(t, w, p) : null,
      twb: ok ? PL.GetTWetBulbFromHumRatio(t, Math.max(w, 1e-7), p) : null,
      tdp: ok ? PL.GetTDewPointFromHumRatio(t, Math.max(w, 1e-7), p) : null,
    };
  }

  /** Mixing (lever rule) on dry-air mass fraction f of stream a: W and h mix linearly; T from h and W. */
  function mix(/** @type {any} */ a, /** @type {any} */ b, /** @type {number} */ f, /** @type {number} */ p) {
    const w = f * a.w + (1 - f) * b.w;
    const h = f * a.h + (1 - f) * b.h;
    return stateTW(PL.GetTDryBulbFromEnthalpyAndHumRatio(h, w), w, p);
  }

  /** Coil between entering and leaving states for dry-air mass flow md (kg/s): total, sensible, latent load, condensate. */
  function coil(/** @type {any} */ inS, /** @type {any} */ outS, /** @type {number|null} */ md) {
    const dh = inS.h - outS.h;
    const dw = inS.w - outS.w;
    const sens = PL.GetMoistAirEnthalpy(inS.t, outS.w) - outS.h;
    return {
      dhJkg: dh, dwKgkg: dw,
      totalW: Number.isFinite(md) ? md * dh : null,
      sensibleW: Number.isFinite(md) ? md * sens : null,
      latentW: Number.isFinite(md) ? md * (dh - sens) : null,
      condensateLph: Number.isFinite(md) ? Math.max(0, md * dw) * 3600 : null,
    };
  }

  /** Fan heat temperature rise (K) from total pressure rise (Pa), motor in the air stream: dT = dP / (eta rho cp). */
  const fanRiseK = (/** @type {number} */ dpPa, /** @type {number} */ eta = FAN_ETA) => dpPa / (eta * 1.2 * 1006);

  /** Room process from supply to room state: total, sensible (ASHRAE enthalpy split) and SHR. */
  function room(/** @type {any} */ supply, /** @type {any} */ rm, /** @type {number|null} */ md) {
    const dh = rm.h - supply.h;
    const sens = PL.GetMoistAirEnthalpy(rm.t, supply.w) - supply.h;
    return { totalW: Number.isFinite(md) ? md * dh : null, sensibleW: Number.isFinite(md) ? md * sens : null, shr: dh !== 0 ? sens / dh : null };
  }

  /** Dry-air mass flow (kg/s) from a volume flow (L/s) at a state's specific volume (m³/kg dry air). */
  const massFlow = (/** @type {number|null} */ lps, /** @type {any} */ s) => (Number.isFinite(lps) && s && s.v ? (lps / 1000) / s.v : null);

  /** One plotted value with its quality. @param {number|null} v @param {string} q @param {string} [note] */
  const val = (v, q, note) => ({ v: Number.isFinite(v) ? v : null, q: Number.isFinite(v) ? q : 'missing', note: note || '' });

  /**
   * The AHU loop from one air handler card and the boxes it serves.
   * @param {any} ahu overview card (readings)
   * @param {{ boxes?: any[], other?: any[], engine?: number|null, elevationM?: number|null, fill?: Record<string, { t?: number, rh?: number, q: string }> }} [opts]
   */
  function loop(ahu, opts) {
    const o = opts || {};
    const by = Object.fromEntries((ahu.readings || []).map((/** @type {any} */ r) => [r.key, r]));
    const ctx = { sim: !!ahu.sim, engine: o.engine === undefined ? null : o.engine };
    const atm = pressure(o.elevationM);
    const p = atm.pa;
    /** @param {any} r */
    const read = (r) => { const q = qualityOf(r, ctx); return val(r ? r.value : null, q.q, q.note || (r && r.point) || ''); };
    // Outdoor humidity: the AHU's own sensor, else a weather or site equipment reading.
    let oaRh = read(by.oaRh);
    if (oaRh.q === 'missing') {
      for (const c of o.other || []) {
        const r = (c.readings || []).find((/** @type {any} */ x) => x.key === 'oaRh');
        if (r && r.value !== null) { const q = qualityOf(r, { sim: !!c.sim, engine: ctx.engine }); oaRh = val(r.value, q.q, `${r.point} on ${c.label}`); break; }
      }
    }
    /** @type {Record<string, any>} */
    const inputs = { oat: read(by.oat), oaRh, rat: read(by.rat), raRh: read(by.raRh), mat: read(by.mat), maRh: read(by.maRh), dat: read(by.sat), saRh: read(by.saRh) };
    // The JS teaching plant and the fake co-sim do not model moisture: their return humidity is a fixed catalog value.
    if (ctx.sim && (ctx.engine === 0 || ctx.engine === 3 || ctx.engine === null) && inputs.raRh.q === 'sim') inputs.raRh.note = `${ctx.engine === 3 ? 'fake co-sim' : 'JS teaching plant'}: fixed catalog value, moisture is not modelled`;
    // Gap fill: only where the input is missing, and the filled value keeps the fill's quality.
    const fills = o.fill || {};
    /** @type {[string, string, 't'|'rh'][]} */
    const FILLS = [['oat', 'O', 't'], ['oaRh', 'O', 'rh'], ['rat', 'R', 't'], ['raRh', 'R', 'rh'], ['mat', 'M', 't'], ['maRh', 'M', 'rh'], ['dat', 'S', 't'], ['saRh', 'S', 'rh']];
    for (const [key, state, field] of FILLS) {
      const fill = fills[state];
      if (inputs[key].q !== 'missing' || !fill || !Number.isFinite(fill[field])) continue;
      const q = fill.q === 'sim' ? 'sim' : 'eplus_fill';
      inputs[key] = val(fill[field], q, `gap fill (${q === 'sim' ? 'teaching plant' : 'EnergyPlus'})`);
      inputs[key].fill = true;
    }
    const W = (/** @type {any} */ t, /** @type {any} */ rh) => (t.v !== null && rh.v !== null ? wFromRh(t.v, rh.v, p) : null);
    /** @type {Record<string, any>} */
    const pts = {};
    const mk = (/** @type {string} */ id, /** @type {string} */ label, /** @type {any} */ t, /** @type {any} */ w, /** @type {string} */ wq, /** @type {string} */ wnote) => {
      const s = stateTW(t.v, w, p);
      pts[id] = { id, label, ...s, tq: t.q, wq: s.complete ? wq : 'missing', tnote: t.note, wnote: s.complete ? wnote : wnote || 'humidity missing', q: s.complete ? worst([t.q, wq]) : 'missing' };
    };
    mk('O', 'Outdoor', inputs.oat, W(inputs.oat, inputs.oaRh), inputs.oaRh.q, inputs.oaRh.q === 'missing' ? 'no outdoor humidity point' : `RH ${inputs.oaRh.note}`);
    mk('R', 'Return / room', inputs.rat, W(inputs.rat, inputs.raRh), inputs.raRh.q, inputs.raRh.q === 'missing' ? 'no return humidity point' : `RH ${inputs.raRh.note}`);
    // OA fraction from temperatures (derived), only with enough OAT-RAT spread.
    /** @type {any} */
    let oaf = val(null, 'missing', 'needs OAT, RAT and MAT');
    if (inputs.oat.v !== null && inputs.rat.v !== null && inputs.mat.v !== null) {
      const spread = inputs.oat.v - inputs.rat.v;
      oaf = Math.abs(spread) < OAF_MIN_SPREAD_K
        ? val(null, 'missing', `OAT-RAT spread ${Math.abs(spread).toFixed(1)} K is under ${OAF_MIN_SPREAD_K} K; OA fraction not resolvable from temperatures`)
        : { v: Math.min(1, Math.max(0, (inputs.mat.v - inputs.rat.v) / spread)), q: 'derived', basis: worst([inputs.oat.q, inputs.rat.q, inputs.mat.q]), note: 'OAF = (MAT - RAT) / (OAT - RAT)' };
    }
    // Mixed: measured T; W from a mixed humidity sensor, else lever rule W_R + OAF (W_O - W_R).
    if (inputs.maRh.q !== 'missing') mk('M', 'Mixed', inputs.mat, W(inputs.mat, inputs.maRh), inputs.maRh.q, `RH ${inputs.maRh.note}`);
    else {
      const ok = pts.O.complete && pts.R.complete && oaf.v !== null;
      mk('M', 'Mixed', inputs.mat, ok ? pts.R.w + oaf.v * (pts.O.w - pts.R.w) : null, ok ? 'derived' : 'missing', ok ? 'W_M = W_R + OAF (W_O - W_R), lever rule' : 'needs outdoor and return humidity and an OA fraction');
    }
    // Supply: measured DAT; W from a supply humidity sensor, else W_C (off-coil), which needs the coil model below.
    const design = ahu.design || {};
    const rise = Number.isFinite(design.pressurePa) ? val(fanRiseK(design.pressurePa), 'design', `dT = dP / (eta rho cp), design ${Math.round(design.pressurePa)} Pa, eta ${FAN_ETA} assumed`) : val(null, 'missing', 'no fan design pressure on the equipment (designPressure)');
    const tC = inputs.dat.v !== null && rise.v !== null ? val(inputs.dat.v - rise.v, 'derived', 'T_C = DAT - fan rise') : val(null, 'missing', 'needs DAT and a fan rise');
    let wC = null;
    let wCq = 'missing';
    let wCnote = '';
    if (inputs.saRh.q !== 'missing' && inputs.dat.v !== null) { wC = wFromRh(inputs.dat.v, inputs.saRh.v, p); wCq = inputs.saRh.q; wCnote = `RH ${inputs.saRh.note}`; }
    else if (pts.M.complete && tC.v !== null) {
      // A coil only removes moisture: W_C = min(W_M, W at the assumed wet-coil RH at T_C).
      wC = Math.min(pts.M.w, PL.GetHumRatioFromRelHum(tC.v, WET_COIL_RH, p));
      wCq = 'derived';
      wCnote = `W_C = min(W_M, W(T_C, ${Math.round(WET_COIL_RH * 100)} % RH)), wet-coil assumption`;
    }
    mk('C', 'Off coil', tC, tC.v !== null ? wC : null, wCq, wCnote || 'needs DAT, a fan rise and the mixed state');
    if (pts.C.complete) pts.C.tq = 'derived';
    mk('S', 'Supply', inputs.dat, wC, wCq, wCnote || 'needs a supply humidity or the off-coil state');
    // Supply airflow: AHU sensor, else the sum of the boxes it serves (derived), else missing.
    const boxes = o.boxes || [];
    /** @type {any} */
    let flow = read(by.saFlow);
    if (flow.q === 'missing' && boxes.length) {
      const fl = boxes.map((b) => (b.readings || []).find((/** @type {any} */ r) => r.key === 'flow'));
      const have = fl.filter((r) => r && r.value !== null);
      if (have.length === boxes.length) flow = { v: have.reduce((a, r) => a + r.value, 0), q: 'derived', basis: worst(have.map((r) => qualityOf(r, { sim: !!ahu.sim, engine: ctx.engine }).q)), note: `sum of ${boxes.length} box airflows` };
      else flow = val(null, 'missing', `${boxes.length - have.length} of ${boxes.length} box airflows missing`);
    }
    const md = pts.S.complete ? massFlow(flow.v, pts.S) : null;
    const loads = {
      coil: pts.M.complete && pts.C.complete ? coil(pts.M, pts.C, md) : null,
      room: pts.S.complete && pts.R.complete ? room(pts.S, pts.R, md) : null,
      oaShare: pts.O.complete && pts.R.complete && pts.M.complete && pts.C.complete && oaf.v !== null && pts.M.h !== pts.C.h ? (oaf.v * (pts.O.h - pts.R.h)) / (pts.M.h - pts.C.h) : null,
    };
    const order = ['O', 'M', 'C', 'S', 'R'];
    const closed = order.every((k) => pts[k].complete);
    const measuredLoop = closed && order.every((k) => pts[k].q === 'measured');
    return { pressure: atm, inputs, oaf, rise, flow, md, points: pts, order, loads, closed, measuredLoop, quality: worst(order.map((k) => pts[k].q)) };
  }

  /**
   * The illustrative humid-coastal loop (40 °C / 50 % outside, 24 °C / 50 % room, 5 m³/s, 20 % OA, coil to 12.5 °C and
   * 8.6 g/kg, fan +1.5 K), sea level. Every value is quality `illustrative`; never shown as live.
   */
  function explainer() {
    const p = SEA_LEVEL_PA;
    const O = stateTW(40, wFromRh(40, 50, p), p);
    const R = stateTW(24, wFromRh(24, 50, p), p);
    const M = mix(O, R, 0.2, p);
    const C = stateTW(12.5, 0.0086, p);
    const S = stateTW(14, 0.0086, p);
    const md = massFlow(5000, S);
    const tag = (/** @type {any} */ s, /** @type {string} */ id, /** @type {string} */ label) => ({ id, label, ...s, q: 'illustrative', tq: 'illustrative', wq: 'illustrative' });
    const points = { O: tag(O, 'O', 'Outdoor'), M: tag(M, 'M', 'Mixed'), C: tag(C, 'C', 'Off coil'), S: tag(S, 'S', 'Supply'), R: tag(R, 'R', 'Return / room') };
    return {
      pressure: { pa: p, note: 'sea level (illustrative)' }, points, order: ['O', 'M', 'C', 'S', 'R'], closed: true, measuredLoop: false, quality: 'illustrative', md,
      flow: { v: 5000, q: 'illustrative', note: '5 m³/s supply' }, oaf: { v: 0.2, q: 'illustrative', note: '20 % outdoor air' },
      loads: { coil: coil(M, C, md), room: room(S, R, md), oaShare: (0.2 * (O.h - R.h)) / (M.h - C.h) },
    };
  }

  /**
   * Chart background: saturation curve, RH lines, constant-enthalpy lines over a dry-bulb range, W in g/kg.
   * @param {number} p Pa @param {{ tMin?: number, tMax?: number, wMax?: number }} [r]
   */
  function chartLines(p, r) {
    const tMin = (r && r.tMin) ?? -10;
    const tMax = (r && r.tMax) ?? 45;
    const wMax = (r && r.wMax) ?? 30;
    const ts = [];
    for (let t = tMin; t <= tMax + 1e-9; t += 0.5) ts.push(Math.round(t * 10) / 10);
    const cap = (/** @type {number[][]} */ pts) => pts.filter((x) => x[1] <= wMax);
    const rh = [10, 20, 30, 40, 50, 60, 70, 80, 90].map((pct) => ({ rh: pct, pts: cap(ts.map((t) => [t, wFromRh(t, pct, p) * 1000])) }));
    const sat = cap(ts.map((t) => [t, wSat(t, p) * 1000]));
    const enth = [];
    for (let hk = 0; hk <= 120; hk += 10) {
      const pts = [];
      for (const t of ts) {
        const w = PL.GetHumRatioFromEnthalpyAndTDryBulb(hk * 1000, t);
        if (w >= 0 && w <= wSat(t, p)) pts.push([t, w * 1000]);
      }
      if (pts.length > 1) enth.push({ h: hk, pts: cap(pts) });
    }
    return { sat, rh, enth, range: { tMin, tMax, wMax } };
  }

  /** Process directions for the compass: dx (heat +), dy (humidify +). */
  const COMPASS = Object.freeze([
    { id: 'heat', dx: 1, dy: 0, label: 'Sensible heat (fan, reheat)' },
    { id: 'cool', dx: -1, dy: 0, label: 'Sensible cool (dry coil)' },
    { id: 'humidify', dx: 0, dy: 1, label: 'Humidify (steam)' },
    { id: 'dehumidify', dx: 0, dy: -1, label: 'Dehumidify (desiccant)' },
    { id: 'coolDehum', dx: -1, dy: -1, label: 'Cool and dehumidify (wet coil)' },
    { id: 'evap', dx: -1, dy: 1, label: 'Evaporative cooling' },
    { id: 'room', dx: 1, dy: 1, label: 'Room load (slope = SHR)' },
  ]);

  return { QUALITY, qualityOf, worst, pressure, wFromRh, wSat, stateTW, mix, coil, fanRiseK, room, massFlow, loop, explainer, chartLines, COMPASS, SEA_LEVEL_PA, WET_COIL_RH, FAN_ETA };
});
