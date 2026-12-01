// GENERATED browser copy of hooks/lib/apps/airside-g36/reference/trim_respond.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Guideline 36 trim and respond: REFERENCE implementation for cross-checking, not the production G36 path.
 *
 * Production Guideline 36 logic in this repository is meant to come from the LBNL Modelica CDL sequences compiled to
 * NF JavaScript (normalframework/obc). This file is a faithful port of seven field-validated program blocks (VAV zone
 * request generator, AHU duct static T&R, AHU supply air temperature T&R, AHU/FCU plant request counter, simple
 * chiller plant enable, hot-water supply temperature T&R, chilled-water DP-then-temperature T&R). Use it to check a
 * generated sequence or a vendor sequence in the simulator. Thresholds, timers, state machines, fail-safes and the
 * trim/respond arithmetic follow the original blocks; departures are listed in apps/airside-g36/README.md.
 *
 * Point inputs are `{ value, status }`. `status` is one of ok, overridden, stale, null, fault, down, disabled, alarm.
 * `undefined` or `null` means unwired and reads as status null, as the original blocks do. Time is passed in as
 * `nowMs`; the 10 s execution cadence is the caller's job. Units: `units: 'SI'` (default) or `'IP'`. IP uses the
 * original numbers exactly; SI converts them (Pa, degC, K, kPa). Pure functions and closures, no I/O.
 * CommonJS for hooks and tests; browser global NfG36TrimRespond (generated copy in static/).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).NfG36TrimRespond = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Guideline 36 Table 5.1.14.3 trim and respond variables. */
  const TR_VARIABLES = Object.freeze([
    { name: 'Device', definition: 'Associated device (e.g. fan, pump)' },
    { name: 'SP0', definition: 'Initial setpoint' },
    { name: 'SPmin', definition: 'Minimum setpoint' },
    { name: 'SPmax', definition: 'Maximum setpoint' },
    { name: 'Td', definition: 'Delay timer' },
    { name: 'T', definition: 'Time step' },
    { name: 'I', definition: 'Number of ignored requests' },
    { name: 'R', definition: 'Number of requests from zones or systems' },
    { name: 'SPtrim', definition: 'Trim amount' },
    { name: 'SPres', definition: 'Respond amount (opposite in sign to SPtrim)' },
    { name: 'SPres-max', definition: 'Maximum response per time interval (same sign as SPres)' },
  ]);

  const PA_PER_INWC = 249.0889;
  const KPA_PER_PSI = 6.894757;
  const fToC = (/** @type {number} */ f) => (f - 32) / 1.8;
  const dF = (/** @type {number} */ d) => d / 1.8;

  /** @typedef {{ value: any, status?: string } | null | undefined} Pt */

  /** @param {Pt} p */
  const statusOf = (p) => (p === null || p === undefined ? 'null' : p.status || 'ok');
  /** Strict "ok" (ok or overridden only). @param {Pt} p */
  function isOk(p) { const s = statusOf(p); return s === 'ok' || s === 'overridden'; }
  /** Loose validity used by the plant blocks: not fault, down, null or disabled (stale and alarm still read). @param {Pt} p */
  function isUsable(p) { const s = statusOf(p); return !(s === 'fault' || s === 'down' || s === 'null' || s === 'disabled'); }
  /** @param {Pt} p */
  const num = (p) => (p === null || p === undefined ? NaN : Number(p.value));
  /** @param {Pt} p @param {number} min @param {number} max */
  function okInRange(p, min, max) { if (!isOk(p)) return false; const v = num(p); return v >= min && v <= max; }
  /** @param {Pt} p @param {number} min @param {number} max */
  function usableInRange(p, min, max) { if (p === null || p === undefined || !isUsable(p)) return false; const v = num(p); return v >= min && v <= max; }
  /** @param {Pt} p @param {number} def */
  const numericOrDefault = (p, def) => (isOk(p) ? num(p) : def);
  /** @param {Pt} p @param {number} def */
  function safeNum(p, def) { if (!isOk(p)) return def; const v = num(p); return Number.isNaN(v) ? def : v; }
  /** Plant-counter / HW boolean: unwired or null reads the default, anything else its value. @param {Pt} p @param {boolean} def */
  const boolOrDefault = (p, def) => (statusOf(p) === 'null' ? def : !!(/** @type {any} */ (p).value));
  /** @param {Pt} p @param {boolean} def */
  const safeBool = (p, def) => (isOk(p) ? !!(/** @type {any} */ (p).value) : def);
  /** @param {number} v @param {number} lo @param {number} hi */
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  /** @param {number} v */
  const round1 = (v) => Math.round(v * 10) / 10;
  /** @param {number} v */
  const round3 = (v) => Math.round(v * 1000) / 1000;
  /** @param {Pt} p @param {number} defMin */
  function minutesToSecondsSafe(p, defMin) {
    let m = defMin;
    if (isOk(p)) m = num(p);
    m = Math.max(0, Math.min(m, 240));
    return Math.round(m * 60);
  }
  /** Java long division for a non-negative interval. @param {number} ms */
  const secs = (ms) => Math.trunc(ms / 1000);
  /** @param {string|undefined} u */
  const isIP = (u) => u === 'IP';

  // ---------------------------------------------------------------------------------------------------------------
  // VAV box zone request generator (cooling SAT requests and static pressure requests), 10 s execution.
  // ---------------------------------------------------------------------------------------------------------------
  const ZONE = Object.freeze({
    PRESS_PERSIST_SEC: 60, PRESS_RATIO_3REQ: 0.5, PRESS_DAMPER_3REQ_MIN: 95, PRESS_RATIO_2REQ: 0.7, PRESS_DAMPER_2REQ_MIN: 95,
    PRESS_DAMPER_1REQ_ON: 95, PRESS_DAMPER_1REQ_OFF: 85,
    TEMP_HIGH_DIFF_C: 3, TEMP_MED_DIFF_C: 2, TEMP_HIGH_DIFF_F: 5, TEMP_MED_DIFF_F: 3,
    TEMP_PERSIST_SEC: 120, TEMP_SUPPRESS_SEC: 60, TEMP_LOOP_1REQ_ON: 95, TEMP_LOOP_1REQ_OFF: 85,
    SANITY_DAMPER_MIN_PCT: -10, SANITY_DAMPER_MAX_PCT: 110, SANITY_FLOW_MIN: -10, SANITY_FLOW_MAX: 100000,
    SANITY_MIN_C: 0, SANITY_MAX_C: 50, SANITY_MIN_F: 32, SANITY_MAX_F: 125, DEMAND_SANITY_MIN: -200, DEMAND_SANITY_MAX: 200,
  });

  /**
   * @param {{ units?: 'SI'|'IP', periodSec?: number }} [opts]
   */
  function createZoneRequestGenerator(opts) {
    const o = opts || {};
    const P = o.periodSec || 10;
    const s = { pressHigh: 0, pressMed: 0, lastPressureReq: 0, lastPressDamper: 0, lastPressRatio: 0, tempHigh: 0, tempMed: 0, tempSuppress: 0, lastTempReq: 0, lastTempDiff: 0, lastTempLoop: 0 };

    /** @param {any} i */
    function pressure(i) {
      const damperOk = okInRange(i.damper, ZONE.SANITY_DAMPER_MIN_PCT, ZONE.SANITY_DAMPER_MAX_PCT);
      const flowOk = okInRange(i.flow, ZONE.SANITY_FLOW_MIN, ZONE.SANITY_FLOW_MAX);
      const spOk = okInRange(i.flowSp, ZONE.SANITY_FLOW_MIN, ZONE.SANITY_FLOW_MAX);
      if (!damperOk || !flowOk || !spOk) { s.pressHigh = 0; s.pressMed = 0; s.lastPressDamper = 0; s.lastPressRatio = 0; return 0; }
      const damper = num(i.damper);
      const flow = num(i.flow);
      const sp = num(i.flowSp);
      if (!(sp > 0)) { s.pressHigh = 0; s.pressMed = 0; s.lastPressDamper = damper; s.lastPressRatio = 0; return 0; }
      const ratio = flow / sp;
      s.lastPressDamper = damper;
      s.lastPressRatio = ratio;
      if (ratio < ZONE.PRESS_RATIO_3REQ && damper >= ZONE.PRESS_DAMPER_3REQ_MIN) s.pressHigh += P; else s.pressHigh = 0;
      if (s.pressHigh >= ZONE.PRESS_PERSIST_SEC) { s.pressMed = 0; return 3; }
      if (ratio < ZONE.PRESS_RATIO_2REQ && damper >= ZONE.PRESS_DAMPER_2REQ_MIN) s.pressMed += P; else s.pressMed = 0;
      if (s.pressMed >= ZONE.PRESS_PERSIST_SEC) return 2;
      if (damper > ZONE.PRESS_DAMPER_1REQ_ON) return 1;
      if (s.lastPressureReq === 1 && damper >= ZONE.PRESS_DAMPER_1REQ_OFF) return 1;
      return 0;
    }

    /** @param {any} i @param {boolean} imp */
    function temperature(i, imp) {
      const validMin = imp ? ZONE.SANITY_MIN_F : ZONE.SANITY_MIN_C;
      const validMax = imp ? ZONE.SANITY_MAX_F : ZONE.SANITY_MAX_C;
      const highDiff = imp ? ZONE.TEMP_HIGH_DIFF_F : ZONE.TEMP_HIGH_DIFF_C;
      const medDiff = imp ? ZONE.TEMP_MED_DIFF_F : ZONE.TEMP_MED_DIFF_C;
      const spOk = okInRange(i.zoneCoolingSp, validMin, validMax);
      const tempOk = okInRange(i.zoneTemp, validMin, validMax);
      const demandOk = okInRange(i.zoneDemand, ZONE.DEMAND_SANITY_MIN, ZONE.DEMAND_SANITY_MAX);
      if (!spOk || !tempOk || !demandOk) { s.tempHigh = 0; s.tempMed = 0; s.lastTempDiff = 0; s.lastTempLoop = 0; return 0; }
      const diff = num(i.zoneTemp) - num(i.zoneCoolingSp);
      const demand = num(i.zoneDemand);
      s.lastTempDiff = diff;
      s.lastTempLoop = demand;
      if (s.tempSuppress >= ZONE.TEMP_SUPPRESS_SEC) {
        if (diff >= highDiff) { s.tempHigh += P; s.tempMed = 0; } else if (diff >= medDiff) { s.tempMed += P; s.tempHigh = 0; } else { s.tempHigh = 0; s.tempMed = 0; }
        if (s.tempHigh >= ZONE.TEMP_PERSIST_SEC) return 3;
        if (s.tempMed >= ZONE.TEMP_PERSIST_SEC) return 2;
      } else { s.tempHigh = 0; s.tempMed = 0; }
      if (demand > ZONE.TEMP_LOOP_1REQ_ON) return 1;
      if (s.lastTempReq === 1 && demand >= ZONE.TEMP_LOOP_1REQ_OFF) return 1;
      return 0;
    }

    return {
      /**
       * @param {{ damper?: Pt, flow?: Pt, flowSp?: Pt, zoneTemp?: Pt, zoneCoolingSp?: Pt, zoneDemand?: Pt }} inputs
       */
      step(inputs) {
        const imp = isIP(o.units);
        if (s.tempSuppress < ZONE.TEMP_SUPPRESS_SEC) s.tempSuppress = Math.min(s.tempSuppress + P, ZONE.TEMP_SUPPRESS_SEC);
        const pressReq = clamp(pressure(inputs || {}), 0, 3);
        const coolReq = clamp(temperature(inputs || {}, imp), 0, 3);
        s.lastPressureReq = pressReq;
        s.lastTempReq = coolReq;
        const u = imp ? 'F' : 'C';
        return {
          pressureRequests: pressReq,
          coolingRequests: coolReq,
          pressTrace: `Req=${pressReq} Dmp=${round1(s.lastPressDamper)}% Flow/Stpt=${round1(s.lastPressRatio * 100)}% Tmr[Hi=${Math.trunc(s.pressHigh)}s/Med=${Math.trunc(s.pressMed)}s]`,
          tempTrace: `Req=${coolReq} dT=${round1(s.lastTempDiff)}${u} Loop=${round1(s.lastTempLoop)}% Tmr[Hi=${Math.trunc(s.tempHigh)}s/Med=${Math.trunc(s.tempMed)}s]`,
        };
      },
      state: () => ({ ...s }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // AHU duct static pressure T&R (G36 5.1.14.4 example sequence). Strict status, soft reboot on bad data.
  // ---------------------------------------------------------------------------------------------------------------
  const DSP_DEFAULTS_IP = Object.freeze({ SP0: 1.25, SPmin: 0.40, SPmax: 1.75, TdMin: 10, TMin: 2, Ignore: 6, SPtrim: -0.02, SPres: 0.04, SPResMax: 0.08 });
  const DSP_DEFAULTS_SI = Object.freeze({
    SP0: 1.25 * PA_PER_INWC, SPmin: 0.40 * PA_PER_INWC, SPmax: 1.75 * PA_PER_INWC, TdMin: 10, TMin: 2, Ignore: 6,
    SPtrim: -0.02 * PA_PER_INWC, SPres: 0.04 * PA_PER_INWC, SPResMax: 0.08 * PA_PER_INWC,
  });

  /**
   * @param {{ units?: 'SI'|'IP' }} [opts]
   */
  function createDuctStaticTR(opts) {
    const D = isIP(opts && opts.units) ? DSP_DEFAULTS_IP : DSP_DEFAULTS_SI;
    const s = { lastMainLogicRunMs: 0, fanOnStableSinceMs: 0, lastFanRun: false };
    /** @type {{ value: number|null, status: string }} */
    const out = { value: null, status: 'null' };
    let trace = 'sp-trim-and-respond: program started.';
    let action = '';

    /** @param {number} sp0 @param {number} lo @param {number} hi @param {string} reason */
    function softReboot(sp0, lo, hi, reason) {
      const v = clamp(sp0, lo, hi);
      out.value = v; out.status = 'fault';
      s.lastMainLogicRunMs = 0; s.fanOnStableSinceMs = 0; s.lastFanRun = false;
      trace = `RESTART: ${reason} -> driving SP0=${round3(v)} and re-running startup delay.`;
      action = 'restart';
    }

    return {
      /**
       * @param {{ nowMs: number, fanRunCmd?: Pt, totalRequests?: Pt, config?: Record<string, Pt> }} i
       */
      step(i) {
        const now = i.nowMs;
        const c = i.config || {};
        const SP0 = numericOrDefault(c.SP0, D.SP0);
        const SPmin = numericOrDefault(c.SPmin, D.SPmin);
        const SPmax = numericOrDefault(c.SPmax, D.SPmax);
        const TdSec = minutesToSecondsSafe(c.StartUpDelayMinutes, D.TdMin);
        const TSec = minutesToSecondsSafe(c.UpdateMinutes, D.TMin);
        const Ignore = numericOrDefault(c.Ignore, D.Ignore);
        const SPtrim = numericOrDefault(c.SPtrim, D.SPtrim);
        const SPres = numericOrDefault(c.SPres, D.SPres);
        const SPResMax = numericOrDefault(c.SPResMax, D.SPResMax);
        const currentSp = out.status === 'ok' || out.status === 'overridden' ? /** @type {number} */ (out.value) : SP0;
        action = '';
        if (!isOk(i.fanRunCmd)) { softReboot(SP0, SPmin, SPmax, 'fanRunCmd not Ok'); return this.output(); }
        const fanRun = !!(/** @type {any} */ (i.fanRunCmd).value);
        if (!fanRun) {
          const sp0 = clamp(SP0, SPmin, SPmax);
          out.value = sp0;
          if (s.lastFanRun) trace = `Fan OFF -> driving SP0 = ${round3(sp0)}`;
          s.fanOnStableSinceMs = 0; s.lastFanRun = false;
          action = 'fan_off';
          return this.output();
        }
        if (!s.lastFanRun && fanRun) {
          s.fanOnStableSinceMs = now; s.lastFanRun = true;
          out.value = clamp(SP0, SPmin, SPmax);
          trace = 'Fan ON -> holding SP0 during startup delay...';
          action = 'startup';
          return this.output();
        }
        s.lastFanRun = true;
        if (!(secs(now - s.fanOnStableSinceMs) >= TdSec)) {
          const remaining = TdSec - secs(now - s.fanOnStableSinceMs);
          const sp0 = clamp(SP0, SPmin, SPmax);
          out.value = sp0;
          trace = `Waiting Td (${remaining}s left)... SP=${round3(sp0)}`;
          action = 'startup';
          return this.output();
        }
        if (!(s.lastMainLogicRunMs === 0 || secs(now - s.lastMainLogicRunMs) >= TSec)) { action = 'wait'; return this.output(); }
        if (!isOk(i.totalRequests)) { softReboot(SP0, SPmin, SPmax, 'totalRequests not Ok'); return this.output(); }
        const R = num(i.totalRequests);
        let newSetpoint;
        if (R <= Ignore) { action = 'trim'; newSetpoint = clamp(currentSp + SPtrim, SPmin, SPmax); } else {
          action = 'respond';
          newSetpoint = clamp(currentSp + Math.min(SPres * (R - Ignore), SPResMax), SPmin, SPmax);
        }
        out.value = newSetpoint; out.status = 'ok';
        s.lastMainLogicRunMs = now;
        trace = `R=${round3(R)} -> ${action.toUpperCase()} SP: ${round3(currentSp)} -> ${round3(newSetpoint)}`;
        return this.output();
      },
      output: () => ({ value: out.value, status: out.status, action, trace }),
      state: () => ({ ...s }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // AHU supply air temperature T&R with the OAT reset (T-max between SPmin and SPmax).
  // ---------------------------------------------------------------------------------------------------------------
  const SAT_DEFAULTS_IP = Object.freeze({ SPmin: 55, SPmax: 70, OatMin: 60, OatMax: 70, TdMin: 10, TMin: 2, Ignore: 2, SPtrim: 0.2, SPres: -0.3, SPResMax: -1.0 });
  const SAT_DEFAULTS_SI = Object.freeze({ SPmin: fToC(55), SPmax: fToC(70), OatMin: fToC(60), OatMax: fToC(70), TdMin: 10, TMin: 2, Ignore: 2, SPtrim: dF(0.2), SPres: dF(-0.3), SPResMax: dF(-1.0) });

  /** Linear interpolation clamped to [finalMin, finalMax]; x at or beyond the ends returns the end value unclamped. */
  function interpolate(/** @type {number} */ x, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2, /** @type {number} */ finalMin, /** @type {number} */ finalMax) {
    if (x <= x1) return y1;
    if (x >= x2) return y2;
    if (Math.abs(x1 - x2) < 0.001) return y1;
    return clamp(y1 + ((y2 - y1) / (x2 - x1)) * (x - x1), finalMin, finalMax);
  }

  /**
   * @param {{ units?: 'SI'|'IP', config?: Record<string, Pt> }} [opts] config is read at start for the initial T-max
   */
  function createSatTR(opts) {
    const D = isIP(opts && opts.units) ? SAT_DEFAULTS_IP : SAT_DEFAULTS_SI;
    const c0 = (opts && opts.config) || {};
    const s = { lastMainLogicRunMs: 0, fanOnStableSinceMs: 0, lastFanRun: false, tMaxState: numericOrDefault(c0.SP0, numericOrDefault(c0.SPmax, D.SPmax)) };
    /** @type {{ value: number|null, status: string }} */
    const out = { value: null, status: 'null' };
    let trace = 'sat-trim-and-respond: program started.';
    let action = '';

    /** @param {number} sp0 @param {number} lo @param {number} hi @param {string} reason */
    function softReboot(sp0, lo, hi, reason) {
      const v = clamp(sp0, lo, hi);
      s.tMaxState = v;
      out.value = v; out.status = 'fault';
      s.lastMainLogicRunMs = 0; s.fanOnStableSinceMs = 0; s.lastFanRun = false;
      trace = `RESTART: ${reason} -> driving SP0=${round1(v)} and re-running startup delay.`;
      action = 'restart';
    }

    return {
      /**
       * @param {{ nowMs: number, fanRunCmd?: Pt, outsideAirTemp?: Pt, totalRequests?: Pt, config?: Record<string, Pt> }} i
       */
      step(i) {
        const now = i.nowMs;
        const c = i.config || {};
        const minSAT = numericOrDefault(c.SPmin, D.SPmin);
        const maxSAT = numericOrDefault(c.SPmax, D.SPmax);
        const minOAT = numericOrDefault(c.OatMin, D.OatMin);
        const maxOAT = numericOrDefault(c.OatMax, D.OatMax);
        const TdSec = minutesToSecondsSafe(c.StartUpDelayMinutes, D.TdMin);
        const TSec = minutesToSecondsSafe(c.UpdateMinutes, D.TMin);
        const Ignore = numericOrDefault(c.Ignore, D.Ignore);
        const trimVal = numericOrDefault(c.SPtrim, D.SPtrim);
        const respVal = numericOrDefault(c.SPres, D.SPres);
        const respMax = numericOrDefault(c.SPResMax, D.SPResMax);
        const sp0 = clamp(numericOrDefault(c.SP0, numericOrDefault(c.SPmax, maxSAT)), minSAT, maxSAT);
        action = '';
        if (!isOk(i.fanRunCmd)) { softReboot(sp0, minSAT, maxSAT, 'fanRunCmd not Ok'); return this.output(); }
        if (!isOk(i.outsideAirTemp)) { softReboot(sp0, minSAT, maxSAT, 'outsideAirTemp not Ok'); return this.output(); }
        const fanRun = !!(/** @type {any} */ (i.fanRunCmd).value);
        const oat = num(i.outsideAirTemp);
        if (!fanRun) {
          s.tMaxState = clamp(sp0, minSAT, maxSAT);
          out.value = s.tMaxState;
          if (s.lastFanRun) trace = `Fan OFF -> resetting SP to SP0 = ${round1(s.tMaxState)}`;
          s.fanOnStableSinceMs = 0; s.lastFanRun = false;
          action = 'fan_off';
          return this.output();
        }
        if (!s.lastFanRun && fanRun) {
          s.fanOnStableSinceMs = now; s.lastFanRun = true;
          s.tMaxState = clamp(sp0, minSAT, maxSAT);
          out.value = interpolate(oat, minOAT, s.tMaxState, maxOAT, minSAT, minSAT, maxSAT);
          trace = 'Fan ON -> holding initial SP during startup delay...';
          action = 'startup';
          return this.output();
        }
        s.lastFanRun = true;
        if (!(secs(now - s.fanOnStableSinceMs) >= TdSec)) {
          const remaining = TdSec - secs(now - s.fanOnStableSinceMs);
          out.value = interpolate(oat, minOAT, s.tMaxState, maxOAT, minSAT, minSAT, maxSAT);
          trace = `Waiting Td (${remaining}s left)... SP=${round1(out.value)}`;
          action = 'startup';
          return this.output();
        }
        if (!(s.lastMainLogicRunMs === 0 || secs(now - s.lastMainLogicRunMs) >= TSec)) {
          // Between trim-and-respond samples T-max holds, but the setpoint keeps following the outdoor air reset
          // (G36 5.16.2.3; the CDL Supply block interpolates continuously).
          out.value = interpolate(oat, minOAT, s.tMaxState, maxOAT, minSAT, minSAT, maxSAT);
          action = 'wait';
          return this.output();
        }
        if (!isOk(i.totalRequests)) { softReboot(sp0, minSAT, maxSAT, 'totalRequests not Ok'); return this.output(); }
        const R = num(i.totalRequests);
        if (R <= Ignore) { action = 'trim'; s.tMaxState = clamp(s.tMaxState + trimVal, minSAT, maxSAT); } else {
          action = 'respond';
          s.tMaxState = clamp(s.tMaxState + Math.max(respVal * (R - Ignore), respMax), minSAT, maxSAT);
        }
        out.value = interpolate(oat, minOAT, s.tMaxState, maxOAT, minSAT, minSAT, maxSAT);
        out.status = 'ok';
        s.lastMainLogicRunMs = now;
        trace = `R=${round1(R)} -> ${action.toUpperCase()} -> tMax=${round1(s.tMaxState)} -> Final SP=${round1(out.value)}`;
        return this.output();
      },
      output: () => ({ value: out.value, status: out.status, action, trace, tMax: s.tMaxState }),
      state: () => ({ ...s }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Central plant request counter per AHU/FCU (cooling and heating), parallel timers, wall-clock step clamped to 60 s.
  // ---------------------------------------------------------------------------------------------------------------
  const COUNTER = Object.freeze({ ERR_CRITICAL_F: 10, ERR_FAILING_F: 5, TIME_LIMIT_CRITICAL: 600, TIME_LIMIT_FAILING: 300, VALVE_ON_PCT: 95, VALVE_OFF_PCT: 85, SANITY_VALVE_MIN: -5, SANITY_VALVE_MAX: 105, SANITY_TEMP_MIN_F: -50, SANITY_TEMP_MAX_F: 250 });

  /**
   * @param {{ units?: 'SI'|'IP', periodSec?: number, startMs?: number }} [opts]
   */
  function createPlantRequestCounter(opts) {
    const o = opts || {};
    const imp = isIP(o.units);
    const P = o.periodSec || 10;
    const crit = imp ? COUNTER.ERR_CRITICAL_F : dF(COUNTER.ERR_CRITICAL_F);
    const fail = imp ? COUNTER.ERR_FAILING_F : dF(COUNTER.ERR_FAILING_F);
    const tMin = imp ? COUNTER.SANITY_TEMP_MIN_F : fToC(COUNTER.SANITY_TEMP_MIN_F);
    const tMax = imp ? COUNTER.SANITY_TEMP_MAX_F : fToC(COUNTER.SANITY_TEMP_MAX_F);
    const u = imp ? '°F' : 'K';
    let lastRun = typeof o.startMs === 'number' ? o.startMs : null;
    const cool = { crit: 0, fail: 0, latched: false };
    const heat = { crit: 0, fail: 0, latched: false };
    const reset = (/** @type {typeof cool} */ x) => { x.crit = 0; x.fail = 0; x.latched = false; };
    /** @param {Pt} p */
    const unwiredOrValid = (p) => (statusOf(p) === 'null' ? true : usableInRange(p, COUNTER.SANITY_VALVE_MIN, COUNTER.SANITY_VALVE_MAX));
    /** @param {Pt} p */
    const wired = (p) => statusOf(p) !== 'null';

    /** @param {typeof cool} st @param {number} err @param {number} vlv @param {number} dt @param {string} sign */
    function ladder(st, err, vlv, dt, sign) {
      if (err >= crit) { st.crit += dt; st.fail += dt; } else if (err >= fail) { st.crit = 0; st.fail += dt; } else { st.crit = 0; st.fail = 0; }
      if (vlv >= COUNTER.VALVE_ON_PCT) st.latched = true; else if (vlv < COUNTER.VALVE_OFF_PCT) st.latched = false;
      if (st.crit >= COUNTER.TIME_LIMIT_CRITICAL) return { req: 3, trace: `CRITICAL (3): Temp ${sign}${err.toFixed(1)}${u} for ${Math.trunc(st.crit)}s` };
      if (st.fail >= COUNTER.TIME_LIMIT_FAILING) return { req: 2, trace: `FAILING (2): Temp ${sign}${err.toFixed(1)}${u} for ${Math.trunc(st.fail)}s` };
      if (st.latched) return { req: 1, trace: `SATURATED (1): Valve ${vlv.toFixed(0)}% > 95%` };
      return { req: 0, trace: `Satisfied: Error ${sign}${err.toFixed(1)}${u}` };
    }

    return {
      /**
       * @param {{ nowMs: number, fanStatus?: Pt, supplyAirTemp?: Pt, supplyAirTempSetpoint?: Pt, coolValveCommand?: Pt, heatValveCommand?: Pt }} i
       */
      step(i) {
        let dt = lastRun === null ? P : (i.nowMs - lastRun) / 1000;
        if (dt < 0) dt = P;
        if (dt > 60) dt = 60;
        lastRun = i.nowMs;
        if (!boolOrDefault(i.fanStatus, false)) {
          reset(cool); reset(heat);
          const msg = 'System Status: Fan OFF - Monitoring Disabled';
          return { coolingRequests: 0, heatingRequests: 0, coolingTrace: msg, heatingTrace: msg };
        }
        const satValid = usableInRange(i.supplyAirTemp, tMin, tMax);
        const spValid = usableInRange(i.supplyAirTempSetpoint, tMin, tMax);
        const sat = num(i.supplyAirTemp);
        const sp = num(i.supplyAirTempSetpoint);
        /** @param {Pt} vlvPt @param {typeof cool} st @param {number} err @param {string} sign @param {string} none */
        const side = (vlvPt, st, err, sign, none) => {
          if (!satValid || !spValid || !unwiredOrValid(vlvPt)) { reset(st); return { req: 0, trace: 'Fault: Sensor or Valve Data Invalid' }; }
          if (!wired(vlvPt)) { reset(st); return { req: 0, trace: none }; }
          return ladder(st, err, num(vlvPt), dt, sign);
        };
        const c = side(i.coolValveCommand, cool, sat - sp, '+', 'Config: No Cooling Coil Wired');
        const h = side(i.heatValveCommand, heat, sp - sat, '-', 'Config: No Heating Coil Wired');
        return { coolingRequests: c.req, heatingRequests: h.req, coolingTrace: c.trace, heatingTrace: h.trace };
      },
      state: () => ({ cool: { ...cool }, heat: { ...heat } }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Simple chiller plant enable (G36 5.18.15.2 requests) with minimum on/off times. Any number of AHU valves.
  // ---------------------------------------------------------------------------------------------------------------
  const ENABLE = Object.freeze({ REQ_THRESH_DEFAULT: 95, DIS_THRESH: 10, NUM_REQ_DEFAULT: 2, MIN_ON_DEFAULT: 10, MIN_OFF_DEFAULT: 10, REQ_THRESH_MIN: 30, MIN_ON_OFF_CLAMP_MIN: 10 });

  /** @param {{ periodSec?: number }} [opts] */
  function createChillerPlantEnable(opts) {
    const P = (opts && opts.periodSec) || 10;
    let running = false;
    let offSec = 0;
    let onSec = 0;
    /** @type {number[]} */
    let states = [];

    return {
      /**
       * @param {{ valves: Pt[], config?: { requestThresholdPct?: Pt, numOfAhusReq?: Pt, minOnTimeMinutes?: Pt, minOffTimeMinutes?: Pt } }} i
       */
      step(i) {
        const c = i.config || {};
        /** @type {Record<string, number>} */
        const writeBack = {};
        let reqThresh = numericOrDefault(c.requestThresholdPct, ENABLE.REQ_THRESH_DEFAULT);
        if (reqThresh < ENABLE.REQ_THRESH_MIN) { reqThresh = ENABLE.REQ_THRESH_MIN; writeBack.requestThresholdPct = reqThresh; }
        const disThresh = ENABLE.DIS_THRESH;
        let numReq = numericOrDefault(c.numOfAhusReq, ENABLE.NUM_REQ_DEFAULT);
        if (numReq < 1) { numReq = 1; writeBack.numOfAhusReq = 1; }
        let minOn = numericOrDefault(c.minOnTimeMinutes, ENABLE.MIN_ON_DEFAULT);
        if (minOn < ENABLE.MIN_ON_OFF_CLAMP_MIN) { minOn = ENABLE.MIN_ON_OFF_CLAMP_MIN; writeBack.minOnTimeMinutes = minOn; }
        let minOff = numericOrDefault(c.minOffTimeMinutes, ENABLE.MIN_OFF_DEFAULT);
        if (minOff < ENABLE.MIN_ON_OFF_CLAMP_MIN) { minOff = ENABLE.MIN_ON_OFF_CLAMP_MIN; writeBack.minOffTimeMinutes = minOff; }
        const minOnSec = Math.trunc(minOn * 60);
        const minOffSec = Math.trunc(minOff * 60);
        const valves = i.valves || [];
        if (states.length !== valves.length) states = valves.map((_, k) => states[k] || 0);
        let count = 0;
        let wiredCount = 0;
        valves.forEach((v, k) => {
          if (isOk(v)) {
            wiredCount += 1;
            const pos = num(v);
            if (pos >= reqThresh) states[k] = 1; else if (pos <= disThresh) states[k] = 0;
            count += states[k];
          } else states[k] = 0;
        });
        const base = { totalRequests: count, disableThresholdPct: disThresh, writeBack };
        if (wiredCount === 0) {
          running = false; onSec = 0; offSec = 0;
          return { ...base, chillerEnableCommand: false, trace: 'No AHU inputs wired. Chiller forced OFF.' };
        }
        const head = () => `Wired: ${wiredCount} | Req: ${count}/${Math.trunc(numReq)}`;
        let trace;
        if (!running) {
          onSec = 0; offSec += P;
          if (count >= numReq) {
            if (offSec >= minOffSec) { running = true; offSec = 0; trace = `Status: STARTED | ${head()} | OffTimer: ${offSec}s | Min Off Time met.`; } else trace = `Status: OFF | ${head()} | OffTimer: ${offSec}s | Waiting for Min Off Time (${minOffSec - offSec}s left).`;
          } else trace = `Status: OFF | ${head()} | OffTimer: ${offSec}s | Waiting for requests.`;
        } else {
          offSec = 0; onSec += P;
          if (count === 0) {
            if (onSec >= minOnSec) { running = false; onSec = 0; trace = `Status: STOPPED | ${head()} | OnTimer: ${onSec}s | Min On Time met.`; } else trace = `Status: ON | ${head()} | OnTimer: ${onSec}s | Waiting for Min On Time (${minOnSec - onSec}s left).`;
          } else trace = `Status: ON | ${head()} | OnTimer: ${onSec}s | Running normally.`;
        }
        return { ...base, chillerEnableCommand: running, trace };
      },
      state: () => ({ running, offSec, onSec, states: states.slice() }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Hot-water supply temperature T&R (G36 5.21.4.1). Active only when enabled and plant proven on.
  // ---------------------------------------------------------------------------------------------------------------
  const HW_IP = Object.freeze({ SANITY_TEMP_MIN: 60, SANITY_TEMP_MAX: 210, SP0: 150, SPMIN: 90, SPMAX: 180, RES: 3, RES_LIM: [0, 20], RESMAX: 7, RESMAX_LIM: [0, 50], TRIM: -2, TRIM_LIM: [-20, 0] });
  const HW_SI = Object.freeze({
    SANITY_TEMP_MIN: fToC(60), SANITY_TEMP_MAX: fToC(210), SP0: fToC(150), SPMIN: fToC(90), SPMAX: fToC(180),
    RES: dF(3), RES_LIM: [0, dF(20)], RESMAX: dF(7), RESMAX_LIM: [0, dF(50)], TRIM: dF(-2), TRIM_LIM: [dF(-20), 0],
  });

  /** @param {{ units?: 'SI'|'IP', startMs?: number }} [opts] */
  function createHwSupplyTempTR(opts) {
    const H = isIP(opts && opts.units) ? HW_IP : HW_SI;
    let lastStepMs = (opts && opts.startMs) || 0;
    let wasEnabled = false;
    let lastPlantOn = false;
    /** @type {{ value: number|null, status: string }} */
    const out = { value: 0, status: 'ok' };
    let effR = 0;
    let trace = '';
    /** @param {Pt} p @param {number} def @param {number} lo @param {number} hi */
    const valOrDefault = (p, def, lo, hi) => (usableInRange(p, lo, hi) ? num(p) : def);

    return {
      /**
       * @param {{ nowMs: number, enable?: Pt, plantProvenOn?: Pt, totalHwResetReq?: Pt, config?: Record<string, Pt> }} i
       */
      step(i) {
        const now = i.nowMs;
        const c = i.config || {};
        const sp0Of = () => valOrDefault(c.sp0, H.SP0, H.SANITY_TEMP_MIN, H.SANITY_TEMP_MAX);
        const enabled = boolOrDefault(i.enable, false);
        const plantOn = boolOrDefault(i.plantProvenOn, false);
        const wasActive = wasEnabled && lastPlantOn;
        const isActive = enabled && plantOn;
        const becameActive = isActive && !wasActive;
        wasEnabled = enabled; lastPlantOn = plantOn;
        const safe = (/** @type {string} */ msg) => { const v = sp0Of(); out.value = v; effR = 0; trace = `${msg} Holding SP0=${round1(v)}`; };
        if (!isActive) { safe(!enabled ? 'T&R disabled.' : 'Plant OFF -> SP0.'); return this.output('inactive'); }
        if (becameActive) {
          lastStepMs = now;
          const v = sp0Of();
          out.value = v; out.status = 'ok'; effR = 0; trace = `Init: Plant ON -> SP0=${round1(v)}`;
          return this.output('init');
        }
        if (!usableInRange(i.totalHwResetReq, 0, 999)) { safe('FAULT: totalHwResetReq Bad/Unwired -> SP0.'); out.status = 'fault'; return this.output('fault'); }
        const stepMin = valOrDefault(c.stepMinutes, 5, 1, 60);
        if (now - lastStepMs < stepMin * 60000) return this.output('wait');
        lastStepMs = now;
        const R = num(i.totalHwResetReq);
        const I = valOrDefault(c.ignoredReq, 2, 0, 50);
        effR = Math.max(0, R - I);
        const spMin = valOrDefault(c.spMin, H.SPMIN, H.SANITY_TEMP_MIN, H.SANITY_TEMP_MAX);
        const spMax = valOrDefault(c.spMax, H.SPMAX, H.SANITY_TEMP_MIN, H.SANITY_TEMP_MAX);
        let cur = /** @type {number} */ (out.value);
        if (cur < H.SANITY_TEMP_MIN || cur > H.SANITY_TEMP_MAX) { cur = sp0Of(); out.value = cur; }
        let next;
        let act;
        if (effR > 0) {
          const amt = Math.min(effR * valOrDefault(c.spRespond, H.RES, H.RES_LIM[0], H.RES_LIM[1]), valOrDefault(c.spRespondMax, H.RESMAX, H.RESMAX_LIM[0], H.RESMAX_LIM[1]));
          next = cur + amt; act = `Respond ↑ ${round1(amt)}`;
        } else {
          const trim = valOrDefault(c.spTrim, H.TRIM, H.TRIM_LIM[0], H.TRIM_LIM[1]);
          next = cur + trim; act = `Trim ↓ ${round1(trim)}`;
        }
        next = Math.max(spMin, Math.min(spMax, next));
        out.value = next; out.status = 'ok';
        trace = `${act} | R=${Math.trunc(R)}, I=${Math.trunc(I)}, effR=${Math.trunc(effR)}, SP=${round1(next)}`;
        return this.output(effR > 0 ? 'respond' : 'trim');
      },
      /** @param {string} [action] */
      output: (action) => ({ value: out.value, status: out.status, effectiveRequestCount: effR, action: action || '', trace }),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Chilled-water plant reset (G36 5.20.5.2): one 0-100 % T&R loop mapped to DP (0-50 %) then CHWST (50-100 %).
  // The original block is marked not field tested; it is ported as written.
  // ---------------------------------------------------------------------------------------------------------------
  const CHW_IP = Object.freeze({ DP_MIN: 10, DP_MAX: 25, ST_MIN: 42, ST_MAX: 55 });
  const CHW_SI = Object.freeze({ DP_MIN: 10 * KPA_PER_PSI, DP_MAX: 25 * KPA_PER_PSI, ST_MIN: fToC(42), ST_MAX: fToC(55) });

  /** Map the loop value to DP and CHWST setpoints. @param {number} loopVal @param {{ dpMin: number, dpMax: number, stMin: number, stMax: number }} r */
  function chwMap(loopVal, r) {
    const loop = clamp(loopVal, 0, 100);
    let { dpMin, dpMax } = r;
    if (dpMax < dpMin) { const t = dpMin; dpMin = dpMax; dpMax = t; }
    if (loop <= 50) return { loop, dp: dpMin + (loop / 50) * (dpMax - dpMin), st: r.stMax, stage: 'Stg1 (DP Reset)' };
    return { loop, dp: dpMax, st: r.stMax - ((loop - 50) / 50) * (r.stMax - r.stMin), stage: 'Stg2 (Temp Reset)' };
  }

  /** @param {{ units?: 'SI'|'IP', startMs?: number }} [opts] */
  function createChwPlantReset(opts) {
    const C = isIP(opts && opts.units) ? CHW_IP : CHW_SI;
    let lastStepMs = (opts && opts.startMs) || 0;
    let enableStartMs = 0;
    let wasEnabled = false;
    /** @type {{ loop: number|null, dp: number|null, st: number|null, status: string }} */
    const out = { loop: null, dp: null, st: null, status: 'ok' };
    let trace = '';
    let stage = '';

    return {
      /**
       * @param {{ nowMs: number, enable?: Pt, totalChwResetRequests?: Pt, config?: Record<string, Pt> }} i
       */
      step(i) {
        const now = i.nowMs;
        const c = i.config || {};
        const range = () => ({ dpMin: safeNum(c.chwDpMin, C.DP_MIN), dpMax: safeNum(c.chwDpMax, C.DP_MAX), stMin: safeNum(c.chwstMin, C.ST_MIN), stMax: safeNum(c.chwstMax, C.ST_MAX) });
        const write = (/** @type {number} */ v, /** @type {string} */ act) => {
          const m = chwMap(v, range());
          out.loop = m.loop; out.dp = m.dp; out.st = m.st; stage = m.stage;
          trace = `${act} | Loop=${round1(m.loop)}% | ${m.stage} | DP=${round1(m.dp)} | ST=${round1(m.st)}`;
        };
        const plantEnabled = safeBool(i.enable, false);
        const sp0 = clamp(safeNum(c.sp0, 100), 0, 100);
        // As in the original block: the raw enable value (status ignored) with a bad request input forces SP0.
        if (i.enable && i.enable.value && !isOk(i.totalChwResetRequests)) { write(sp0, 'Input Fault (Req)'); return this.output('fault'); }
        const totalReq = safeNum(i.totalChwResetRequests, 0);
        const becameActive = plantEnabled && !wasEnabled;
        wasEnabled = plantEnabled;
        if (!plantEnabled) { enableStartMs = 0; lastStepMs = now; write(sp0, 'Disabled'); return this.output('disabled'); }
        if (becameActive) { enableStartMs = now; lastStepMs = now; write(sp0, 'Start/Init'); return this.output('init'); }
        const loopPt = { value: out.loop, status: out.loop === null ? 'null' : out.status };
        const tdMs = Math.trunc(safeNum(c.startDelayMinutes, 15) * 60000);
        const elapsed = now - enableStartMs;
        if (elapsed < tdMs) {
          const hold = clamp(safeNum(loopPt, sp0), 0, 100);
          trace = `Holding Td (${round1((tdMs - elapsed) / 60000)}m) @ ${round1(hold)}%`;
          return this.output('startup');
        }
        if (now - lastStepMs < Math.trunc(safeNum(c.stepMinutes, 5) * 60000)) return this.output('wait');
        lastStepMs = now;
        const current = clamp(safeNum(loopPt, sp0), 0, 100);
        const ignore = clamp(safeNum(c.ignoredReq, 2), 0, 1000);
        const eff = Math.max(0, totalReq - ignore);
        let delta;
        let act;
        if (eff > 0) { delta = Math.min(eff * safeNum(c.spRespond, 3), safeNum(c.spRespondMax, 7)); act = 'Respond ↑'; } else { delta = safeNum(c.spTrim, -2); act = 'Trim ↓'; }
        write(clamp(current + delta, 0, 100), `${act} (R=${Math.trunc(totalReq)})`);
        return this.output(eff > 0 ? 'respond' : 'trim');
      },
      /** @param {string} [action] */
      output: (action) => ({ plantResetOut: out.loop, chwDpSpOut: out.dp, chwstSpOut: out.st, stage, action: action || '', trace }),
    };
  }

  /** Point helper for callers and tests. @param {any} value @param {string} [status] */
  const pt = (value, status) => ({ value, status: status || 'ok' });

  return {
    TR_VARIABLES, ZONE, COUNTER, ENABLE, DSP_DEFAULTS_IP, DSP_DEFAULTS_SI, SAT_DEFAULTS_IP, SAT_DEFAULTS_SI, HW_IP, HW_SI, CHW_IP, CHW_SI,
    PA_PER_INWC, KPA_PER_PSI, pt, isOk, isUsable, interpolate, chwMap,
    createZoneRequestGenerator, createDuctStaticTR, createSatTR, createPlantRequestCounter, createChillerPlantEnable,
    createHwSupplyTempTR, createChwPlantReset,
  };
});
