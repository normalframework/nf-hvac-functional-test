// GENERATED browser copy of hooks/lib/apps/chiller-plant/teaching_plant.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Chiller plant teaching model: a closed-form plant built from plantFromRecords() (plant_model.js) that runs the
 * plant supervisory sequences from the reference blocks (airside-g36/reference/trim_respond.js) on the equipment the
 * site's scope enables. Output is SIMULATOR data (source quality `sim`), never a measurement, and the chiller curves
 * are illustrative EnergyPlus EIR-form curves, not a vendor selection.
 *
 * Model (stated, deliberately simple; SI throughout, 1 minute steps):
 * - Weather: a deterministic run of days from shoulder season to peak and back; dry bulb and wet bulb follow a daily
 *   cosine with a larger wet-bulb depression in the afternoon.
 * - Load: base, occupancy and weather terms scaled to the plant's design peak; AHUs share it by their cooling rating.
 * - AHU coils: capacity rises as the chilled-water supply gets colder; a coil that cannot meet its share lets its
 *   discharge air temperature rise. Valve position follows load over capacity.
 * - Staging (local control, never written here): the smallest chiller combination whose available capacity covers
 *   the load at 90 % and whose design flow covers the chilled-water flow; stage down after 15 minutes below 75 %.
 *   Hours staged up for flow rather than load are flagged (low-ΔT syndrome).
 * - Chillers: capacity and power from CAPFT(chws, cws) x EIRFT(chws, cws) x EIRFPLR(PLR) (EnergyPlus Electric EIR
 *   form) with illustrative coefficients; below minimum PLR the chiller false-loads.
 * - Towers: approach at full fan from wet bulb and heat-rejection fraction; fan speed to meet the condenser setpoint,
 *   fan power by the cube law. Condenser pumps are constant speed, one per chiller.
 * - CHW pumps: variable speed on the plant DP setpoint; power from flow fraction and DP setpoint.
 * - CHW ΔT: falls at part load and when the supply temperature is reset warmer.
 *
 * Supervisory sequences run only on in-scope equipment (opts.inScope, from core/scope.js with parent gating):
 * - Plant in scope and at least one AHU in scope: chiller plant enable from the in-scope AHU valves, plant requests
 *   from those AHUs only, and the chilled-water plant reset (DP first, then supply temperature). Otherwise the plant
 *   runs on its local schedule with fixed design setpoints.
 * - The reset supply temperature goes to in-scope chillers only; out-of-scope chillers keep the design setpoint.
 * - Condenser water reset (teaching heuristic: wet bulb plus a load-scaled approach, clamped to the plant's minimum
 *   and design condenser supply) on in-scope towers only; out-of-scope towers keep the design setpoint.
 *
 * CommonJS for tests; browser global NfPlantSim (generated copy in static/).
 */
(function (root, factory) {
  // The dependency path is a variable so the generated browser copy (static/) type-checks without it.
  const dep = '../airside-g36/reference/trim_respond.js';
  if (typeof module === 'object' && module.exports) module.exports = factory(require(dep));
  else /** @type {any} */ (root).NfPlantSim = factory(/** @type {any} */ (root).NfG36TrimRespond);
})(typeof self !== 'undefined' ? self : this, function (/** @type {any} */ TR) {
  'use strict';

  const CP = 4.186; // kJ/(kg K), water at ~1 kg/L
  const KW_PER_TON = 3.517;
  const ENGINE = 'Chiller plant teaching model (closed-form; illustrative EnergyPlus EIR-form curves; not EnergyPlus)';

  /** Illustrative curves in the EnergyPlus Electric EIR chiller form (temperatures in °C). */
  const CURVES = Object.freeze({
    capft: [0.258, 0.0389, -0.000217, 0.0469, -0.000943, -0.000343],
    eirft: [0.934, -0.0582, 0.0045, 0.00243, 0.000486, -0.00122],
    eirfplr: { 'constant-speed': [0.222, 0.313, 0.464], 'variable-speed': [0.12, 0.3, 0.58] },
  });

  const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Math.max(lo, Math.min(hi, v));
  /** @param {number[]} c @param {number} x @param {number} y */
  const biq = (c, x, y) => c[0] + c[1] * x + c[2] * x * x + c[3] * y + c[4] * y * y + c[5] * x * y;

  /**
   * Chiller power and available capacity at an operating point.
   * @param {{ capacityKw: number, powerKw: number, minPlr?: number, drive?: string }} ch
   * @param {{ chwsC: number, cwsC: number, loadKw: number }} op
   */
  function chillerPoint(ch, op) {
    const capAvail = ch.capacityKw * biq(CURVES.capft, op.chwsC, op.cwsC);
    const plr = op.loadKw / capAvail;
    const c = CURVES.eirfplr[ch.drive === 'variable-speed' ? 'variable-speed' : 'constant-speed'];
    const p = Math.max(plr, ch.minPlr === undefined ? 0.15 : ch.minPlr);
    const eirfplr = c[0] + c[1] * p + c[2] * p * p;
    const kw = (capAvail / (ch.capacityKw / ch.powerKw)) * biq(CURVES.eirft, op.chwsC, op.cwsC) * eirfplr;
    return { capAvail, plr, kw, kwPerTon: op.loadKw > 0 ? kw / (op.loadKw / KW_PER_TON) : null };
  }

  /** Stable 0..1 from a string. @param {string} s */
  function hash01(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 10000) / 10000;
  }

  /** Weather for day d of n at hour h. @param {number} d @param {number} n @param {number} h */
  function weather(d, n, h) {
    const season = 0.5 + 0.5 * Math.sin((Math.PI * (d + 0.5)) / n) + 0.08 * (hash01(`d${d}`) - 0.5);
    const peakDb = 15 + 19 * clamp(season, 0, 1.05);
    const c = Math.cos((2 * Math.PI * (h - 15)) / 24);
    const db = peakDb - 4.5 + 4.5 * c;
    const wb = db - (3.5 + 5.5 * (0.5 + 0.5 * c));
    return { db, wb, season };
  }

  /** All chiller combinations, smallest capacity first. @param {any[]} chillers */
  function combos(chillers) {
    const out = [];
    for (let mask = 1; mask < 1 << chillers.length; mask += 1) {
      const on = chillers.filter((_, i) => mask & (1 << i));
      out.push({ on, cap: on.reduce((s, c) => s + c.capacityKw, 0), flow: on.reduce((s, c) => s + (c.flowLs || c.capacityKw / (CP * 5.5)), 0) });
    }
    return out.sort((a, b) => a.cap - b.cap || a.on.length - b.on.length);
  }

  /**
   * @param {any} plant from plantFromRecords()
   * @param {{ days?: number, sampleMin?: number, inScope?: (id: string) => boolean }} [opts]
   */
  function simulate(plant, opts) {
    const o = opts || {};
    const inScope = typeof o.inScope === 'function' ? o.inScope : () => false;
    const D = plant.design;
    const days = o.days || 28;
    const sampleMin = o.sampleMin || 15;
    const designDt = D.chwReturnC - D.chwSupplyC;
    const chillers = plant.chillers.filter((/** @type {any} */ c) => c.capacityKw && c.powerKw);
    const all = combos(chillers);
    const towerOf = (/** @type {string} */ id) => plant.towers.find((/** @type {any} */ t) => t.chillerRef === id) || null;
    const cwPumpOf = (/** @type {string} */ id) => plant.cwPumps.find((/** @type {any} */ p) => p.chillerRef === id) || null;
    const ahus = plant.ahus.filter((/** @type {any} */ a) => a.coolingKw);
    const ahuTotal = ahus.reduce((/** @type {number} */ s, /** @type {any} */ a) => s + a.coolingKw, 0) || 1;
    const plantIn = inScope(plant.id);
    const ahuIn = ahus.map((/** @type {any} */ a) => inScope(a.id));
    const supervisor = plantIn && ahuIn.some(Boolean);
    const chillerIn = Object.fromEntries(chillers.map((/** @type {any} */ c) => [c.id, plantIn && inScope(c.id)]));
    const towerIn = Object.fromEntries(plant.towers.map((/** @type {any} */ t) => [t.id, plantIn && inScope(t.id)]));
    const counters = ahus.map(() => TR.createPlantRequestCounter({ periodSec: 60, startMs: 0 }));
    const enable = TR.createChillerPlantEnable({ periodSec: 60 });
    const reset = TR.createChwPlantReset({ startMs: 0 });
    const resetCfg = {
      chwDpMin: TR.pt(0.5 * D.chwDpKpa), chwDpMax: TR.pt(D.chwDpKpa), chwstMin: TR.pt(D.chwSupplyC), chwstMax: TR.pt(Math.min(D.chwSupplyC + 4.4, 12.8)),
      sp0: TR.pt(100), startDelayMinutes: TR.pt(15), stepMinutes: TR.pt(5), ignoredReq: TR.pt(2), spRespond: TR.pt(3), spRespondMax: TR.pt(7), spTrim: TR.pt(-2),
    };
    let chwsSp = D.chwSupplyC;
    let dpSp = D.chwDpKpa;
    /** @type {any} */
    let current = null;
    let belowMin = 0;
    /** @type {Record<string, number>} */
    const lastKw = Object.fromEntries(chillers.map((/** @type {any} */ c) => [c.id, c.powerKw]));
    let ahuSat = ahus.map(() => 12.8);
    const rows = [];
    const totals = { plantKwh: 0, chillerKwh: 0, towerKwh: 0, cwPumpKwh: 0, chwPumpKwh: 0, tonHours: 0, hoursOn: 0, hoursStagedForFlow: 0 };
    for (let d = 0; d < days; d += 1) {
      const weekend = d % 7 >= 5;
      for (let m = 0; m < 1440; m += 1) {
        const h = m / 60;
        const nowMs = (d * 1440 + m) * 60000;
        const w = weather(d, days, h);
        const occ = weekend ? (h >= 8 && h < 14 ? 0.3 : 0) : h < 6 ? 0 : h < 7 ? h - 6 : h < 18 ? 1 : h < 19 ? 19 - h : 0;
        const fansOn = weekend ? h >= 8 && h < 14 : h >= 6 && h < 19;
        const demand = fansOn ? D.peakLoadKw * (0.1 + 0.35 * occ + 0.55 * clamp((w.db - 12) / 22, 0, 1.1)) : 0;
        // AHU coils and their requests at the current supply temperature.
        const capF = 1 + 0.09 * (D.chwSupplyC - chwsSp);
        let plantOnPrev = rows.length ? rows[rows.length - 1].plantOn : false;
        const valves = ahus.map((/** @type {any} */ a, /** @type {number} */ k) => {
          const share = (demand * a.coolingKw) / ahuTotal;
          const cap = a.coolingKw * capF;
          const need = plantOnPrev ? share / cap : (share > 0 ? 1.4 : 0);
          ahuSat[k] = 12.8 + (fansOn ? 6 * Math.max(0, need - 1) : 0);
          return fansOn ? clamp(100 * need, 0, 100) : 0;
        });
        let requests = 0;
        ahus.forEach((/** @type {any} */ _a, /** @type {number} */ k) => {
          const r = counters[k].step({ nowMs, fanStatus: TR.pt(fansOn), supplyAirTemp: TR.pt(ahuSat[k]), supplyAirTempSetpoint: TR.pt(12.8), coolValveCommand: TR.pt(valves[k]), heatValveCommand: TR.pt(null, 'null') });
          if (ahuIn[k]) requests += r.coolingRequests;
        });
        // Plant enable: supervisor from the in-scope AHU valves, otherwise the local schedule.
        let plantOn;
        if (supervisor) {
          const e = enable.step({ valves: ahus.map((/** @type {any} */ _a, /** @type {number} */ k) => (ahuIn[k] ? TR.pt(valves[k]) : TR.pt(null, 'null'))), config: { numOfAhusReq: TR.pt(1) } });
          plantOn = e.chillerEnableCommand;
        } else plantOn = fansOn;
        if (supervisor) {
          const r = reset.step({ nowMs, enable: TR.pt(plantOn), totalChwResetRequests: TR.pt(requests), config: resetCfg });
          if (r.chwstSpOut !== null) chwsSp = r.chwstSpOut;
          if (r.chwDpSpOut !== null) dpSp = r.chwDpSpOut;
        } else { chwsSp = D.chwSupplyC; dpSp = D.chwDpKpa; }
        plantOnPrev = plantOn;
        const load = plantOn ? demand : 0;
        if (!plantOn || load <= 0 || !all.length) {
          current = null;
          if (m % sampleMin === 0) rows.push({ day: d, hour: h, plantOn: false, db: w.db, wb: w.wb, loadKw: 0, requests, chwsSp, dpSp });
          continue;
        }
        // Chilled water flow from the ΔT model, then staging on capacity and flow.
        const dt = designDt * (0.55 + 0.45 * clamp(load / D.peakLoadKw, 0, 1)) * clamp(1 - 0.03 * (chwsSp - D.chwSupplyC), 0.7, 1);
        const flow = load / (CP * dt);
        const avail = (/** @type {any} */ c) => c.on.reduce((/** @type {number} */ s, /** @type {any} */ ch) => s + ch.capacityKw * biq(CURVES.capft, chillerIn[ch.id] ? chwsSp : D.chwSupplyC, D.cwSupplyC), 0);
        const byLoad = all.find((c) => avail(c) * 0.9 >= load) || all[all.length - 1];
        const want = all.find((c) => avail(c) * 0.9 >= load && c.flow * 1.1 >= flow) || all[all.length - 1];
        if (!current) current = want;
        if (want.cap > current.cap) { current = want; belowMin = 0; } else if (want.cap < current.cap) {
          belowMin += 1;
          const smaller = all.find((c) => avail(c) * 0.75 >= load && c.flow * 1.1 >= flow);
          if (belowMin >= 15 && smaller && smaller.cap < current.cap) { current = smaller; belowMin = 0; }
        } else belowMin = 0;
        const stagedForFlow = want.cap > byLoad.cap;
        // Per chiller: equal loading by available capacity; condenser side from its tower.
        const capOn = avail(current);
        let chillerKw = 0;
        let towerKw = 0;
        let cwPumpKw = 0;
        let supplyMix = 0;
        let flowOn = 0;
        const per = current.on.map((/** @type {any} */ ch) => {
          const chws = chillerIn[ch.id] ? chwsSp : D.chwSupplyC;
          const capA = ch.capacityKw * biq(CURVES.capft, chws, D.cwSupplyC);
          const loadI = (load * capA) / capOn;
          const t = towerOf(ch.id);
          const pump = cwPumpOf(ch.id);
          const rejFrac = (loadI + lastKw[ch.id]) / (ch.capacityKw + ch.powerKw);
          const approachDes = t && t.approachK ? t.approachK : D.towerApproachK;
          const appFull = approachDes * (0.35 + 0.65 * clamp(rejFrac, 0, 1.2)) * (1 + 0.03 * (D.wetBulbC - w.wb));
          // Tower: condenser supply reached at a fan speed. Approach grows as the fan slows (approach ~ speed^-0.6).
          const cwsAt = (/** @type {number} */ s) => w.wb + appFull / Math.pow(s, 0.6);
          const fanAt = (/** @type {number} */ s) => (t && t.fanKw ? t.fanKw * s ** 3 : 0);
          let cwsSp = D.cwSupplyC;
          if (t && towerIn[t.id]) {
            // Condenser water reset (teaching optimizer): the setpoint that minimises chiller plus fan kW over fan
            // speed, clamped to the plant's minimum and design condenser supply.
            let best = Infinity;
            for (let s = 0.2; s <= 1.0001; s += 0.05) {
              const c = clamp(cwsAt(s), D.cwSupplyMinC, D.cwSupplyC);
              const kw = chillerPoint(ch, { chwsC: chws, cwsC: c, loadKw: loadI }).kw + fanAt(s);
              if (kw < best) { best = kw; cwsSp = c; }
            }
          }
          let speed = 1;
          let cws = cwsAt(1);
          if (cwsSp > cws) { speed = clamp(Math.pow(appFull / (cwsSp - w.wb), 1 / 0.6), 0.15, 1); cws = Math.max(cwsSp, cwsAt(speed)); }
          const pt = chillerPoint(ch, { chwsC: chws, cwsC: cws, loadKw: loadI });
          lastKw[ch.id] = pt.kw;
          const cwFlow = (t && t.flowLs) || (pump && pump.flowLs) || (ch.capacityKw + ch.powerKw) / (CP * 5.6);
          const cwr = cws + (loadI + pt.kw) / (CP * cwFlow);
          const fanKw = fanAt(speed);
          const pumpKw = pump && pump.powerKw ? pump.powerKw : 0;
          chillerKw += pt.kw; towerKw += fanKw; cwPumpKw += pumpKw;
          const fi = ch.flowLs || capA / (CP * designDt);
          supplyMix += fi * chws; flowOn += fi;
          return { id: ch.id, loadKw: loadI, plr: pt.plr, kw: pt.kw, kwPerTon: pt.kwPerTon, chwsC: chws, cwsC: cws, cwrC: cwr, cwsSpC: cwsSp, towerSpeed: speed, towerKw: fanKw, cwPumpKw: pumpKw };
        });
        // CHW pumps: fewest pumps whose design flow covers the flow, speed on the DP setpoint.
        const pumps = [...plant.chwPumps].filter((/** @type {any} */ p) => p.flowLs && p.powerKw).sort((/** @type {any} */ a, /** @type {any} */ b) => b.flowLs - a.flowLs);
        let pumpFlow = 0;
        const running = [];
        for (const p of pumps) { if (pumpFlow >= flow && running.length) break; running.push(p); pumpFlow += p.flowLs; }
        const f = pumpFlow ? clamp(flow / pumpFlow, 0.2, 1.2) : 0;
        const chwPumpKw = running.reduce((s, p) => s + p.powerKw * f * (0.35 * (dpSp / D.chwDpKpa) + 0.65 * f * f), 0);
        const plantKw = chillerKw + towerKw + cwPumpKw;
        const tons = load / KW_PER_TON;
        const stepH = 1 / 60;
        totals.plantKwh += plantKw * stepH; totals.chillerKwh += chillerKw * stepH; totals.towerKwh += towerKw * stepH;
        totals.cwPumpKwh += cwPumpKw * stepH; totals.chwPumpKwh += chwPumpKw * stepH; totals.tonHours += tons * stepH; totals.hoursOn += stepH;
        if (stagedForFlow) totals.hoursStagedForFlow += stepH;
        if (m % sampleMin === 0) {
          rows.push({
            day: d, hour: h, plantOn: true, db: w.db, wb: w.wb, loadKw: load, tons, requests, chwsSp, dpSp,
            chwsC: supplyMix / flowOn, chwrC: supplyMix / flowOn + dt, dtK: dt, flowLs: flow, designFlowOnLs: current.flow,
            combo: current.on.map((/** @type {any} */ c) => c.id), stagedForFlow, chillers: per,
            chillerKw, towerKw, cwPumpKw, chwPumpKw, plantKw, kwPerTon: plantKw / tons, chillerKwPerTon: chillerKw / tons,
          });
        }
      }
    }
    return {
      quality: 'sim', engine: ENGINE, curves: CURVES, days, sampleMin, rows, totals,
      sequences: {
        plantEnable: supervisor ? 'reference block (in-scope AHU valves)' : 'local schedule',
        chwReset: supervisor ? 'reference chilled-water plant reset (DP, then supply temperature)' : 'fixed design setpoints',
        chwResetChillers: chillers.filter((/** @type {any} */ c) => chillerIn[c.id]).map((/** @type {any} */ c) => c.id),
        cwReset: plant.towers.filter((/** @type {any} */ t) => towerIn[t.id]).map((/** @type {any} */ t) => t.id),
        requestAhus: ahus.filter((/** @type {any} */ _a, /** @type {number} */ k) => ahuIn[k] && plantIn).map((/** @type {any} */ a) => a.id),
        staging: 'local control (capacity and flow), not written',
      },
    };
  }

  /**
   * Point values for one simulated row, keyed by NF point id, for stamping a model's points (demo building 2). Roles a
   * row does not carry stay absent, never invented.
   * @param {any} plant from plantFromRecords() @param {any} row a simulate() row
   */
  function pointValues(plant, row) {
    /** @type {Record<string, any>} */
    const out = {};
    const put = (/** @type {any} */ roles, /** @type {string} */ role, /** @type {any} */ v) => { if (roles && roles[role] && v !== undefined && v !== null && !Number.isNaN(v)) out[roles[role].id] = v; };
    const on = !!row.plantOn;
    put(plant.roles, 'weather_service_air_wet_bulb_temperature', row.wb);
    put(plant.roles, 'chilled_water_reset_request_count', row.requests);
    put(plant.roles, 'supply_chilled_water_temperature_setpoint', row.chwsSp);
    put(plant.roles, 'chilled_water_pressure_delta_setpoint', row.dpSp * 1000);
    if (on) {
      put(plant.roles, 'supply_chilled_water_temperature', row.chwsC);
      put(plant.roles, 'return_chilled_water_temperature', row.chwrC);
      put(plant.roles, 'chilled_water_volume_flow_rate', row.flowLs);
      put(plant.roles, 'chilled_water_pressure_delta', row.dpSp * 1000);
      put(plant.roles, 'electric_power', row.plantKw + row.chwPumpKw);
    }
    for (const ch of plant.chillers) {
      const c = on ? (row.chillers || []).find((/** @type {any} */ x) => x.id === ch.id) : null;
      put(ch.roles, 'chiller_command', !!c);
      put(ch.roles, 'chiller_operating_status', !!c);
      put(ch.roles, 'chiller_electric_power', c ? c.kw : 0);
      const t = plant.towers.find((/** @type {any} */ x) => x.chillerRef === ch.id);
      if (t) {
        put(t.roles, 'cooling_tower_fan_command', !!c);
        put(t.roles, 'cooling_tower_fan_speed', c ? 100 * c.towerSpeed : 0);
        put(t.roles, 'cooling_tower_fan_electric_power', c ? c.towerKw : 0);
        if (c) { put(t.roles, 'supply_condenser_water_temperature', c.cwsC); put(t.roles, 'return_condenser_water_temperature', c.cwrC); put(t.roles, 'supply_condenser_water_temperature_setpoint', c.cwsSpC); }
      }
      const p = plant.cwPumps.find((/** @type {any} */ x) => x.chillerRef === ch.id);
      if (p) { put(p.roles, 'condenser_water_pump_command', !!c); put(p.roles, 'condenser_water_pump_electric_power', c ? c.cwPumpKw : 0); }
    }
    return out;
  }

  return { CURVES, KW_PER_TON, ENGINE, chillerPoint, weather, combos, simulate, pointValues, hash01 };
});
