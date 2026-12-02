/**
 * Overview dashboard model: groups the NF model layer into equipment cards (air handlers, plants, VAV boxes by floor),
 * picks each card's key readings by Haystack markers, and says whether each piece of equipment can run the AHU or
 * the VAV max-cooling test, and what is missing when it cannot. Fault and FDD result points are left out. SI values
 * in, display conversion to imperial on request. No DOM. Browser global NfftOverviewModel; CommonJS for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/open-fdd/units.js'));
  else /** @type {any} */ (root).NfftOverviewModel = factory(/** @type {any} */ (root).ofddUnits);
})(typeof self !== 'undefined' ? self : this, function (/** @type {any} */ U) {
  'use strict';

  // Unit factors: Open-FDD's units.js (static/vendor/open-fdd/units.js, v5.0.22), the same table the Open-FDD app
  // uses. Values are SI inside; imperial is display only.
  const per = (/** @type {string} */ unit) => U.toSI(1, unit).value;

  const markersOf = (/** @type {any} */ t) => String(t || '').split(/[,\s]+/).map((m) => m.trim()).filter(Boolean);
  const has = (/** @type {string[]} */ m, /** @type {string[]} */ need) => need.every((x) => m.includes(x));

  /** Card readings. `need` markers must all be present, `not` markers must be absent. First match wins. */
  const READINGS = {
    ahu: [
      { key: 'sat', label: 'Supply air', need: ['discharge', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'satSp', label: 'Supply air setpoint', need: ['discharge', 'air', 'temp', 'sp'], q: 'temp' },
      { key: 'static', label: 'Duct static', need: ['discharge', 'air', 'pressure', 'sensor'], q: 'pa' },
      { key: 'staticSp', label: 'Static setpoint', need: ['discharge', 'air', 'pressure', 'sp'], q: 'pa' },
      { key: 'fan', label: 'Supply fan speed', need: ['fan', 'speed'], not: ['return', 'exhaust'], q: 'pct', prefer: ['sensor'] },
      { key: 'fanStatus', label: 'Supply fan', need: ['fan', 'run', 'sensor'], q: 'bool' },
      { key: 'oat', label: 'Outdoor air', need: ['outside', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'mat', label: 'Mixed air', need: ['mixed', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'rat', label: 'Return air', need: ['return', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'oaDamper', label: 'OA damper', need: ['outside', 'damper'], q: 'pct', prefer: ['sensor'] },
      { key: 'raDamper', label: 'RA damper', need: ['return', 'damper'], q: 'pct', prefer: ['sensor'] },
      { key: 'cooling', label: 'Cooling', need: ['cool'], not: ['sp'], q: 'pct', prefer: ['sensor'] },
      { key: 'heating', label: 'Heating', need: ['heat', 'valve'], q: 'pct', prefer: ['sensor'] },
      // Psychrometric and airside-curve inputs (psychro-model.js, airside-curves.js). Shown only when the model has them.
      { key: 'raRh', label: 'Return air humidity', need: ['return', 'air', 'humidity', 'sensor'], q: 'rh' },
      { key: 'oaRh', label: 'Outdoor air humidity', need: ['outside', 'air', 'humidity', 'sensor'], q: 'rh' },
      { key: 'maRh', label: 'Mixed air humidity', need: ['mixed', 'air', 'humidity', 'sensor'], q: 'rh' },
      { key: 'saRh', label: 'Supply air humidity', need: ['discharge', 'air', 'humidity', 'sensor'], q: 'rh' },
      { key: 'saFlow', label: 'Supply airflow', need: ['discharge', 'air', 'flow', 'sensor'], not: ['max', 'min', 'sp'], q: 'flow' },
      { key: 'oaFlow', label: 'Outdoor airflow', need: ['outside', 'air', 'flow', 'sensor'], not: ['max', 'min', 'sp'], q: 'flow' },
      { key: 'fanPower', label: 'Supply fan power', need: ['fan', 'power', 'sensor'], not: ['return', 'exhaust'], q: 'kw' },
      { key: 'fanCmd', label: 'Supply fan speed command', need: ['fan', 'speed', 'cmd'], not: ['return', 'exhaust'], q: 'pct' },
      { key: 'oaDamperCmd', label: 'OA damper command', need: ['outside', 'damper', 'cmd'], q: 'pct' },
    ],
    // Weather or other site equipment that carries outdoor conditions.
    other: [
      { key: 'oat', label: 'Outdoor air', need: ['outside', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'oaRh', label: 'Outdoor air humidity', need: ['outside', 'air', 'humidity', 'sensor'], q: 'rh' },
    ],
    plant: [
      { key: 'hws', label: 'HW supply', need: ['hot', 'water', 'leaving', 'temp'], not: ['sp'], q: 'temp' },
      { key: 'hwsSp', label: 'HW supply setpoint', need: ['hot', 'water', 'leaving', 'temp', 'sp'], q: 'temp' },
      { key: 'hwr', label: 'HW return', need: ['hot', 'water', 'entering', 'temp'], not: ['sp'], q: 'temp' },
      { key: 'dp', label: 'Loop DP', need: ['water', 'delta', 'pressure', 'sensor'], q: 'kpa' },
      { key: 'dpSp', label: 'Loop DP setpoint', need: ['water', 'delta', 'pressure', 'sp'], q: 'kpa' },
      { key: 'flow', label: 'Loop flow', need: ['water', 'flow', 'sensor'], q: 'lps' },
      { key: 'pump', label: 'Pump speed', need: ['pump', 'speed'], q: 'pct', prefer: ['sensor'] },
      { key: 'pumpCmd', label: 'Pump command', need: ['pump', 'run', 'cmd'], q: 'bool' },
      { key: 'pumpStatus', label: 'Pump status', need: ['pump', 'run', 'sensor'], q: 'bool' },
      { key: 'boiler', label: 'Boiler firing', need: ['boiler'], not: ['temp', 'pressure', 'run', 'enable'], q: 'pct' },
      { key: 'boilerEn', label: 'Boiler enable', need: ['boiler', 'enable', 'cmd'], q: 'bool' },
      { key: 'boilerStatus', label: 'Boiler status', need: ['boiler', 'run', 'sensor'], q: 'bool' },
    ],
    vav: [
      { key: 'zat', label: 'Zone', need: ['zone', 'air', 'temp', 'sensor'], q: 'temp' },
      { key: 'zatSp', label: 'Setpoint', need: ['zone', 'air', 'temp', 'sp'], q: 'temp' },
      { key: 'flow', label: 'Airflow', need: ['air', 'flow', 'sensor'], not: ['max', 'min'], q: 'flow' },
      { key: 'flowSp', label: 'Flow setpoint', need: ['air', 'flow', 'sp'], not: ['max', 'min'], q: 'flow' },
      { key: 'flowMax', label: 'Max flow', need: ['max', 'air', 'flow', 'sp'], q: 'flow' },
      { key: 'damper', label: 'Damper', need: ['damper'], not: ['outside', 'return'], q: 'pct', prefer: ['sensor'] },
      { key: 'reheat', label: 'Reheat', need: ['heat', 'cmd'], q: 'pct' },
      { key: 'dat', label: 'Discharge', need: ['discharge', 'air', 'temp', 'sensor'], q: 'temp' },
    ],
  };

  /** A latest value as a number: NF {double|float|int|boolean}, plain numbers and booleans. */
  function scalar(/** @type {any} */ v) {
    let x = v;
    for (let i = 0; i < 3 && x && typeof x === 'object'; i += 1) {
      const k = ['value', 'double', 'float', 'real', 'integer', 'int', 'unsigned', 'boolean', 'bool', 'enumerated'].find((key) => key in x);
      x = k ? x[k] : null;
    }
    if (x === true || x === 'true' || x === 'active') return 1;
    if (x === false || x === 'false' || x === 'inactive') return 0;
    if (x === null || x === undefined || x === '') return null;
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  }

  /** @param {any} v @returns {string|null} */
  function tsOf(v) {
    return v && typeof v === 'object' && typeof v.ts === 'string' ? v.ts : null;
  }

  /** Input values are converted to SI from the point's own unit. */
  function toSI(/** @type {string} */ q, /** @type {number} */ v, /** @type {string} */ unit) {
    const u = String(unit || '').trim();
    const si = U.toSI(v, u);
    if (!si) return v;
    if (q === 'temp' && si.quantity === 'temperature') return si.value;
    if ((q === 'flow' || q === 'lps') && si.quantity === 'flow') return si.value;
    if (q === 'kw' && si.quantity === 'power') return si.value;
    if (q === 'pa' && si.quantity === 'pressure') return si.value;
    if (q === 'kpa' && si.quantity === 'pressure') return /^kPa$/i.test(u) ? v : si.value / 1000;
    return v;
  }

  /** Display text, SI default, imperial on request. @param {string} q @param {number|null} v @param {'si'|'imperial'} units */
  function format(q, v, units) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    const imp = units === 'imperial';
    switch (q) {
      case 'temp': return imp ? `${U.fromSI(v, '°C', 'imperial').value.toFixed(1)} °F` : `${v.toFixed(1)} °C`;
      case 'flow': return imp ? `${Math.round(U.fromSI(v, 'L/s', 'imperial').value)} cfm` : `${Math.round(v)} L/s`;
      case 'pa': return imp ? `${U.fromSI(v, 'Pa', 'imperial').value.toFixed(2)} in. w.c.` : `${Math.round(v)} Pa`;
      case 'kpa': return imp ? `${((v * 1000) / per('psi')).toFixed(1)} psi` : `${v.toFixed(1)} kPa`;
      case 'pct': return `${Math.round(v)} %`;
      case 'rh': return `${Math.round(v)} % RH`;
      case 'kw': return imp ? `${Math.round(U.fromSI(v, 'kW', 'imperial').value)} ${U.fromSI(v, 'kW', 'imperial').unit}` : `${v.toFixed(1)} kW`;
      case 'lps': return imp ? `${(v / per('gpm')).toFixed(1)} gpm` : `${v.toFixed(2)} L/s`;
      case 'bool': return v >= 0.5 ? 'On' : 'Off';
      default: return String(v);
    }
  }

  /** @param {any[]} points @param {any} spec */
  function pick(points, spec) {
    const hits = points.filter((p) => has(p.markers, spec.need) && !(spec.not || []).some((/** @type {string} */ m) => p.markers.includes(m)));
    if (!hits.length) return null;
    const preferred = (spec.prefer || []).length ? hits.find((p) => spec.prefer.every((/** @type {string} */ m) => p.markers.includes(m))) : null;
    return preferred || hits[0];
  }

  const kindOf = (/** @type {string[]} */ m) => (m.includes('ahu') ? 'ahu' : (m.includes('vav') || m.includes('airTerminalUnit')) ? 'vav'
    : (m.includes('plant') || m.includes('boiler') || m.includes('chiller') || m.includes('coolingTower') || m.includes('pump')) ? 'plant' : 'other');

  /** Test readiness by the same rules the planner uses, read from markers. */
  function readiness(/** @type {string} */ kind, /** @type {any[]} */ points) {
    const find = (/** @type {string[]} */ need, /** @type {string[]} */ [not] = []) => points.find((p) => has(p.markers, need) && !(not ? [not] : []).some((x) => p.markers.includes(x)));
    const writable = (/** @type {any} */ p) => !!p && p.markers.includes('writable');
    /** @type {string[]} */
    const missing = [];
    if (kind === 'ahu') {
      for (const [need, label] of /** @type {[string[], string][]} */ ([
        [['discharge', 'air', 'temp', 'sensor'], 'supply air temperature'], [['mixed', 'air', 'temp', 'sensor'], 'mixed air temperature'],
        [['return', 'air', 'temp', 'sensor'], 'return air temperature'], [['outside', 'air', 'temp', 'sensor'], 'outdoor air temperature'],
        [['discharge', 'air', 'pressure', 'sensor'], 'duct static pressure'], [['fan', 'run', 'sensor'], 'supply fan status'],
      ])) if (!find(need)) missing.push(label);
      if (!writable(find(['cool', 'valve', 'cmd']))) missing.push('writable cooling command');
      if (!writable(find(['heat', 'valve', 'cmd']))) missing.push('writable heating command');
      if (!writable(find(['outside', 'damper', 'cmd']))) missing.push('writable OA damper command');
      return { test: 'AHU functional test', ok: missing.length === 0, missing };
    }
    if (kind === 'vav') {
      const sp = points.find((p) => has(p.markers, ['air', 'flow', 'sp']) && !p.markers.includes('max') && !p.markers.includes('min'));
      // Same per-box fallback order as the planner: a writable airflow setpoint, else a writable purge point.
      const purge = points.find((p) => has(p.markers, ['purge', 'cmd']));
      const strategy = writable(sp) ? 'airflow_setpoint' : writable(purge) ? 'flush_point' : null;
      if (!strategy) missing.push(!sp ? 'airflow setpoint' : 'writable airflow setpoint or purge point');
      if (!points.find((p) => has(p.markers, ['air', 'flow', 'sensor']))) missing.push('airflow sensor');
      return { test: 'VAV max cooling', ok: missing.length === 0, missing, strategy };
    }
    if (kind === 'plant') {
      for (const [need, label] of /** @type {[string[], string][]} */ ([
        [['hot', 'water', 'leaving', 'temp', 'sensor'], 'hot-water supply temperature'], [['hot', 'water', 'entering', 'temp', 'sensor'], 'hot-water return temperature'],
        [['water', 'delta', 'pressure', 'sensor'], 'loop differential pressure'],
      ])) if (!find(need)) missing.push(label);
      if (!writable(find(['pump', 'run', 'cmd']))) missing.push('writable pump start command');
      if (!writable(find(['boiler', 'enable', 'cmd']))) missing.push('writable boiler enable command');
      return { test: 'Waterside functional test', ok: missing.length === 0, missing };
    }
    return { test: '', ok: false, missing: [] };
  }

  /**
   * Nameplate design values from equipment attributes ("2.5 L/s", "40 gpm", "750 Pa", "140 kPa"), SI. Null when absent.
   * @param {any} a equipment attrs
   */
  function nameplate(a) {
    const num = (/** @type {any} */ v) => {
      const m = /^\s*(-?[0-9.]+)\s*(.*)$/.exec(String(v === undefined || v === null ? '' : v));
      return m && Number.isFinite(Number(m[1])) ? { v: Number(m[1]), u: m[2] } : null;
    };
    const f = num(a.designFlow);
    const h = num(a.designHead);
    const p = num(a.designPressure);
    const fSI = f ? U.toSI(f.v, f.u.trim()) : null;
    const flowLs = f ? (fSI && fSI.quantity === 'flow' ? fSI.value : f.v) : null;
    const headKpa = h ? toSI('kpa', h.v, h.u) : null;
    const pressurePa = p ? toSI('pa', p.v, p.u) : null;
    return flowLs === null && headKpa === null && pressurePa === null ? null : { flowLs, headKpa, pressurePa };
  }

  /**
   * Site elevation in m from a Haystack geoElevation value ("260m", "850 ft", 260). Null when absent or unreadable.
   * @param {any} v
   */
  function elevation(v) {
    const m = /^\s*(-?[0-9.]+)\s*([a-zA-Z]*)\s*$/.exec(String(v === undefined || v === null ? '' : v));
    if (!m || !Number.isFinite(Number(m[1]))) return null;
    return /^(ft|foot|feet)$/i.test(m[2]) ? Number(m[1]) * 0.3048 : Number(m[1]);
  }

  /**
   * Group model records into equipment cards.
   * @param {any[]} records model-layer rows (EQUIPMENT and POINT) with latestValue
   * @param {{ now?: number, staleMs?: number, source?: 'sim'|'live' }} [opts]
   */
  function summarize(records, opts) {
    const now = (opts && opts.now) || Date.now();
    const staleMs = (opts && opts.staleMs) || 15 * 60000;
    /** @type {Map<string, any>} */
    const equips = new Map();
    /** @type {Map<string, any[]>} */
    const pointsBy = new Map();
    let site = '';
    /** @type {number|null} Site elevation in m from the Haystack geoElevation tag, for the psychrometric pressure. */
    let elevationM = null;
    /** @type {{ value: number|null, model: string, version: string, timestep: number, backendVersion?: string, timestepSeconds?: number, physicsStack?: any, identityStatus?: string } | null} */
    let engine = null;
    for (const r of records || []) {
      const a = r.attrs || {};
      const m = markersOf(a.markers);
      if (r.pointType === 'SITE') { site = site || a.dis || r.name || ''; if (elevationM === null) elevationM = elevation(a.geoElevation); continue; }
      if (r.pointType === 'EQUIPMENT' || (m.includes('equip') && !a.equipRef)) {
        const id = a.id || r.name;
        equips.set(id, { id, label: a.dis || r.name || id, markers: m, kind: kindOf(m), airRef: a.airRef || a.isFedBy || '', plantRef: a.chilledWaterPlantRef || a.hotWaterPlantRef || a.condenserWaterPlantRef || a.plantRef || '', floor: a.floor || '', zoneGroup: a.zoneGroup || '', site: a.siteRef || '', sim: isSimulatorId(id, r.name), design: nameplate(a) });
        continue;
      }
      if (!a.equipRef || m.includes('fdd') || m.includes('fault') || a.application_id === 'open-fdd' || a.type === 'fdd-result') continue;
      const list = pointsBy.get(a.equipRef) || [];
      list.push({ uuid: r.uuid, id: a.id || r.name, label: a.dis || r.name, markers: m, unit: a.unit || '', value: scalar(r.latestValue), ts: tsOf(r.latestValue), simOnly: a.nfftSimOnly === 'true', simSource: a.nfftSimSource || '' });
      if (m.includes('nfftSimEngine')) {
        let physicsStack = null;
        try { physicsStack = a.nfftSimPhysicsStack ? JSON.parse(a.nfftSimPhysicsStack) : null; } catch { physicsStack = null; }
        engine = {
          value: scalar(r.latestValue), model: a.nfftSimModel || '', version: a.nfftSimEngineVersion || '',
          backendVersion: a.nfftSimBackendVersion || '', timestep: Number(a.nfftSimTimestepMin || 1),
          timestepSeconds: Number(a.nfftSimTimestepSeconds || 0), physicsStack, identityStatus: a.nfftSimIdentityStatus || '',
        };
      }
      pointsBy.set(a.equipRef, list);
    }
    const cards = [...equips.values()].map((e) => {
      const pts = pointsBy.get(e.id) || [];
      const specs = /** @type {any} */ (READINGS)[e.kind] || [];
      const readings = specs.map((/** @type {any} */ s) => {
        const p = pick(pts, s);
        const v = p && p.value !== null ? toSI(s.q, p.value, p.unit) : null;
        return { key: s.key, label: s.label, q: s.q, value: v, point: p ? p.label : null, simOnly: !!(p && p.simOnly), simSource: p ? p.simSource : '' };
      }).filter((/** @type {any} */ r) => r.point);
      const fresh = pts.map((p) => (p.ts ? Date.parse(p.ts) : NaN)).filter(Number.isFinite);
      const newest = fresh.length ? Math.max(...fresh) : null;
      return {
        ...e, points: pts.length, simOnly: pts.filter((p) => p.simOnly).length, readings,
        stale: newest === null ? true : now - newest > staleMs, newest,
        ready: readiness(e.kind, pts),
      };
    // Equipment the model no longer types (retired sim rows, untyped leftovers) only shows while it still reports.
    }).filter((c) => !c.markers.includes('retired') && (c.kind !== 'other' || (c.points > 0 && !c.stale)))
      // Source: 'sim' keeps the simulator's equipment only, 'live' everything else (the real site); unset keeps both.
      .filter((c) => !(opts && opts.source) || (opts.source === 'sim' ? c.sim : !c.sim));
    cards.sort((a, b) => a.kind.localeCompare(b.kind) || String(a.floor).localeCompare(String(b.floor)) || a.id.localeCompare(b.id, undefined, { numeric: true }));
    const ahus = cards.filter((c) => c.kind === 'ahu');
    const vavs = cards.filter((c) => c.kind === 'vav');
    /** @type {Record<string, any[]>} */
    const floors = {};
    for (const v of vavs) (floors[v.floor || '—'] = floors[v.floor || '—'] || []).push(v);
    // Boxes per air handler, from each box's airRef (or isFedBy); a box with no known air handler goes to the first.
    /** @type {Record<string, any[]>} */
    const servedBy = {};
    for (const v of vavs) {
      const ahu = ahus.find((x) => x.id === v.airRef) || ahus[0];
      const k = ahu ? ahu.id : '';
      (servedBy[k] = servedBy[k] || []).push(v);
    }
    /** Simulator points whose value is not a plant-model output, by kind, for the label next to the engine. */
    const notModel = (/** @type {string} */ src) => cards.flatMap((c) => (pointsBy.get(c.id) || []).filter((p) => p.simSource === src).map((p) => p.label));
    return {
      site, elevationM, ahus, plants: cards.filter((c) => c.kind === 'plant'), vavs, floors, servedBy, other: cards.filter((c) => c.kind === 'other'),
      engine: engine ? { ...engine, ...engineInfo(engine) } : null,
      synthetic: notModel('synthetic'), derived: notModel('derived'),
      counts: { equipment: cards.length, vavs: vavs.length, ahus: ahus.length, plants: cards.filter((c) => c.kind === 'plant').length, testable: cards.filter((c) => c.ready.test).length, ready: cards.filter((c) => c.ready.ok).length, notReady: cards.filter((c) => c.ready.test && !c.ready.ok).length },
    };
  }

  /**
   * When a selected BOPTEST project is explicitly identified, retain only simulator records carrying that exact
   * configured model+map fingerprint. Without an explicit selection, a single candidate can be scoped; multiple
   * candidates are ambiguous. Records outside that binding remain untouched in NF and omitted from this view.
   * This is a configuration scope, not a claim that the fingerprint verifies the FMU.
   * @param {any[]} records NF model rows
   * @param {string|null} [selectedBindingId] optional binding explicitly supplied by validated app configuration
   * @returns {{ records: any[], status: 'not_boptest'|'scoped'|'unscoped'|'ambiguous', bindingId: string|null, excluded: number }}
   */
  function scopeBoptestRecords(records, selectedBindingId) {
    const rows = records || [];
    const engines = rows.filter((r) => markersOf((r.attrs || {}).markers).includes('nfftSimEngine'));
    const reportsBoptest = engines.some((r) => scalar(r.latestValue) === 4 || (r.attrs || {}).nfftSimIdentityStatus === 'configured_unverified');
    if (!reportsBoptest) return { records: rows, status: 'not_boptest', bindingId: null, excluded: 0 };

    const candidates = engines.filter((r) => scalar(r.latestValue) === 4 && typeof (r.attrs || {}).nfftSimBindingId === 'string' && (r.attrs || {}).nfftSimBindingId);
    const ids = [...new Set(candidates.map((r) => r.attrs.nfftSimBindingId))];
    if (!ids.length) return excludeUnscopedSim(rows);
    const bindingId = selectedBindingId || (ids.length === 1 ? ids[0] : null);
    if (!bindingId || !ids.includes(bindingId)) {
      const safe = rows.filter((r) => !isSimulatorRecord(r));
      return { records: safe, status: 'ambiguous', bindingId: null, excluded: rows.length - safe.length };
    }

    const scoped = rows.filter((r) => !isSimulatorRecord(r) || (r.attrs || {}).nfftSimBindingId === bindingId);
    return { records: scoped, status: 'scoped', bindingId, excluded: rows.length - scoped.length };
  }

  /** @param {any[]} rows @returns {{ records: any[], status: 'unscoped', bindingId: null, excluded: number }} */
  function excludeUnscopedSim(rows) {
    const safe = rows.filter((r) => !isSimulatorRecord(r));
    return { records: safe, status: 'unscoped', bindingId: null, excluded: rows.length - safe.length };
  }

  function isSimulatorRecord(row) {
    const attrs = row.attrs || {};
    const id = String(attrs.id || row.name || '');
    return Boolean(attrs.nfftSimBindingId || isSimulatorId(id, row.name) || markersOf(attrs.markers).includes('nfftSimEngine'));
  }

  // These are the plugin's two explicit identifier forms: model-layer IDs use a dash, device point names a dot.
  function isSimulatorId(id, name) { return String(id || '').startsWith('nfft-sim-') || String(name || '').startsWith('nfft-sim.'); }

  /**
   * Which plant produced the simulator's values, from the sim-engine point and its model attributes.
   * @param {{ value: number|null, model: string, version: string, timestep: number, testcase?: string, backendVersion?: string, timestepSeconds?: number, physicsStack?: any, identityStatus?: string }} e
   */
  function engineInfo(e) {
    const step = `${e.timestep || 1}-min`;
    if (e.value === 1) return { kind: 'energyplus', label: `EnergyPlus ${e.version} live ${step} co-sim · model ${e.model || 'unknown'}`.replace(/\s+/g, ' ') };
    if (e.value === 2) return { kind: 'external', label: `External co-sim · model ${e.model || 'unknown'} (not reported as live EnergyPlus)` };
    if (e.value === 3) return { kind: 'fake', label: 'Fake co-sim (test double, not EnergyPlus)' };
    if (e.value === 4) {
      const cadence = e.timestepSeconds > 0 ? `${e.timestepSeconds}-s` : step;
      const s = e.physicsStack || {};
      const stack = [s.hvac, s.envelope, s.energyplus_version ? `EnergyPlus ${s.energyplus_version}` : null].filter(Boolean).join('; ');
      const identity = e.identityStatus === 'configured_unverified' ? '; configured model binding, FMU identity unverified' : '';
      return { kind: 'boptest', label: `BOPTEST ${cadence} controls benchmark · ${e.model || e.testcase || 'testcase'} (declared stack: ${stack || 'unspecified'}${identity})` };
    }
    if (e.value === 0) return { kind: 'js', label: 'JS teaching plant (not EnergyPlus)' };
    return { kind: 'unknown', label: 'Simulator engine not reported yet' };
  }

  /** Boxes per terminal group before a floor is drawn as groups instead of one box per slot. */
  const GROUP_AT = 8;

  /** Display label for a zone group id ("perimeter-north" -> "Perimeter north"). @param {string} key */
  const groupLabel = (key) => {
    const t = String(key || '').replace(/[-_]+/g, ' ').trim();
    return t ? t[0].toUpperCase() + t.slice(1) : '';
  };

  /**
   * Terminal groups for the boxes of one floor, from the model: each box's zoneGroup attribute when every box has one,
   * else runs of `size` boxes in id order ("Boxes 1-6"). Order follows the boxes (already sorted by id).
   * @param {any[]} list @param {number} [size]
   * @returns {{ key: string, label: string, boxes: any[] }[]}
   */
  function terminalGroups(list, size) {
    const n = size || 6;
    const boxes = list || [];
    /** @type {Map<string, { key: string, label: string, boxes: any[] }>} */
    const by = new Map();
    const tagged = boxes.length > 0 && boxes.every((b) => b.zoneGroup);
    boxes.forEach((b, i) => {
      const key = tagged ? String(b.zoneGroup) : `boxes-${Math.floor(i / n) + 1}`;
      const label = tagged ? groupLabel(key) : `Boxes ${Math.floor(i / n) * n + 1}–${Math.min(boxes.length, Math.floor(i / n) * n + n)}`;
      if (!by.has(key)) by.set(key, { key, label, boxes: [] });
      /** @type {any} */ (by.get(key)).boxes.push(b);
    });
    return [...by.values()];
  }

  /** Zone temperature state for colouring: cold / ok / warm, 1 K band. @param {any} card */
  function zoneState(card) {
    const r = Object.fromEntries(card.readings.map((/** @type {any} */ x) => [x.key, x.value]));
    if (r.zat === null || r.zat === undefined) return 'unknown';
    const sp = r.zatSp === null || r.zatSp === undefined ? 22 : r.zatSp;
    if (r.zat > sp + 1) return 'warm';
    if (r.zat < sp - 1) return 'cold';
    return 'ok';
  }

  /** Readings of a card by key. @param {any} card */
  const byKey = (card) => Object.fromEntries((card.readings || []).map((/** @type {any} */ x) => [x.key, x]));

  return { READINGS, summarize, scopeBoptestRecords, elevation, engineInfo, readiness, format, toSI, scalar, zoneState, byKey, markersOf, nameplate, terminalGroups, groupLabel, GROUP_AT };
});
