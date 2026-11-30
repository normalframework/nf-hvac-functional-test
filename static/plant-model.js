// GENERATED browser copy of hooks/lib/apps/chiller-plant/plant_model.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Chiller plant data model: the roles the plant app binds, a sample layout turned into NF model records, and the plant
 * read back from any NF model (equipment by Haystack markers and plant refs, ratings from design attributes, points by
 * Open-FDD role). The dashboards and the teaching plant only ever see what plantFromRecords() returns, so a building
 * is selected by its data model, never by ids, names or counts.
 *
 * Roles: where the vendored Open-FDD catalog has the role, the same id and Haystack markers are used (`catalog: true`).
 * Where it has none, the role is a plugin-local Haystack extension and `gap` says what is missing, as in
 * hooks/lib/core/model/water_roles.js.
 *
 * Design attributes on equipment rows (plugin-local, strings with units, read like designFlow / designHead):
 * designCapacity (kW thermal), designPower (kW electric), designFlow (L/s), designHead (kPa), designApproach (K),
 * minPartLoad (0..1), drive (constant-speed | variable-speed). Plant rows carry the design temperatures.
 *
 * Pure functions, no I/O. CommonJS for hooks and tests; browser global NfPlantModel (generated copy in static/).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).NfPlantModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * @typedef {{ role: string, equipment: 'plant'|'chiller'|'tower'|'chw_pump'|'cw_pump'|'ahu', markers: string[], unit: string,
   *   use: string, catalog: boolean, gap: string|null }} PlantRole
   */
  /** @type {PlantRole[]} */
  const PLANT_ROLES = [
    { role: 'supply_chilled_water_temperature', equipment: 'plant', markers: ['chilled', 'water', 'leaving', 'temp', 'sensor'], unit: '°C', use: 'plant supply, low-ΔT', catalog: true, gap: null },
    { role: 'return_chilled_water_temperature', equipment: 'plant', markers: ['chilled', 'water', 'entering', 'temp', 'sensor'], unit: '°C', use: 'plant load, low-ΔT', catalog: true, gap: null },
    { role: 'supply_chilled_water_temperature_setpoint', equipment: 'plant', markers: ['chilled', 'water', 'leaving', 'temp', 'sp'], unit: '°C', use: 'CHW supply reset', catalog: true, gap: null },
    { role: 'chilled_water_pressure_delta', equipment: 'plant', markers: ['chilled', 'water', 'delta', 'pressure', 'sensor'], unit: 'Pa', use: 'DP reset', catalog: true, gap: null },
    { role: 'chilled_water_pressure_delta_setpoint', equipment: 'plant', markers: ['chilled', 'water', 'delta', 'pressure', 'sp'], unit: 'Pa', use: 'DP reset', catalog: true, gap: null },
    { role: 'chilled_water_volume_flow_rate', equipment: 'plant', markers: ['chilled', 'water', 'flow', 'sensor'], unit: 'L/s', use: 'plant load (tons), low-ΔT', catalog: true, gap: null },
    { role: 'chilled_water_reset_request_count', equipment: 'plant', markers: ['chilled', 'water', 'request', 'sensor'], unit: '', use: 'plant reset requests', catalog: true, gap: null },
    { role: 'weather_service_air_wet_bulb_temperature', equipment: 'plant', markers: ['weather', 'outside', 'air', 'wetBulb', 'sensor'], unit: '°C', use: 'tower approach, kW/ton colour', catalog: true, gap: null },
    { role: 'electric_power', equipment: 'plant', markers: ['elec', 'power', 'sensor'], unit: 'kW', use: 'whole-plant kW when devices are not metered', catalog: true, gap: null },
    { role: 'chiller_command', equipment: 'chiller', markers: ['chiller', 'run', 'cmd'], unit: '', use: 'staging', catalog: true, gap: null },
    { role: 'chiller_operating_status', equipment: 'chiller', markers: ['chiller', 'run', 'sensor'], unit: '', use: 'staging, running count', catalog: true, gap: null },
    { role: 'chiller_electric_power', equipment: 'chiller', markers: ['elec', 'power', 'sensor'], unit: 'kW', use: 'kW/ton, part-load curve', catalog: true, gap: null },
    { role: 'supply_condenser_water_temperature', equipment: 'tower', markers: ['condenser', 'water', 'leaving', 'temp', 'sensor'], unit: '°C', use: 'tower approach, part-load bins', catalog: true, gap: null },
    { role: 'return_condenser_water_temperature', equipment: 'tower', markers: ['condenser', 'water', 'entering', 'temp', 'sensor'], unit: '°C', use: 'tower range', catalog: true, gap: null },
    { role: 'cooling_tower_fan_command', equipment: 'tower', markers: ['fan', 'run', 'cmd'], unit: '', use: 'tower status', catalog: true, gap: null },
    { role: 'cooling_tower_fan_speed', equipment: 'tower', markers: ['fan', 'speed', 'sensor'], unit: '%', use: 'tower kW estimate', catalog: false, gap: 'Open-FDD catalog has no cooling tower fan speed role yet' },
    { role: 'cooling_tower_fan_electric_power', equipment: 'tower', markers: ['fan', 'elec', 'power', 'sensor'], unit: 'kW', use: 'plant kW/ton', catalog: false, gap: 'Open-FDD catalog has no cooling tower fan power role yet' },
    { role: 'supply_condenser_water_temperature_setpoint', equipment: 'tower', markers: ['condenser', 'water', 'leaving', 'temp', 'sp'], unit: '°C', use: 'condenser water reset', catalog: false, gap: 'Open-FDD catalog has no condenser water supply setpoint role yet' },
    { role: 'chilled_water_pump_command', equipment: 'chw_pump', markers: ['chilled', 'water', 'pump', 'run', 'cmd'], unit: '', use: 'pump staging', catalog: true, gap: null },
    { role: 'chilled_water_pump_operating_status', equipment: 'chw_pump', markers: ['chilled', 'water', 'pump', 'run', 'sensor'], unit: '', use: 'pump staging', catalog: true, gap: null },
    { role: 'chilled_water_pump_electric_power', equipment: 'chw_pump', markers: ['pump', 'elec', 'power', 'sensor'], unit: 'kW', use: 'wire-to-water kW', catalog: false, gap: 'Open-FDD catalog has no pump power role yet' },
    { role: 'condenser_water_pump_command', equipment: 'cw_pump', markers: ['condenser', 'water', 'pump', 'run', 'cmd'], unit: '', use: 'pump status', catalog: true, gap: null },
    { role: 'condenser_water_pump_electric_power', equipment: 'cw_pump', markers: ['pump', 'elec', 'power', 'sensor'], unit: 'kW', use: 'plant kW/ton', catalog: false, gap: 'Open-FDD catalog has no pump power role yet' },
    { role: 'condenser_water_volume_flow_rate', equipment: 'cw_pump', markers: ['condenser', 'water', 'flow', 'sensor'], unit: 'L/s', use: 'tower range check', catalog: false, gap: 'Open-FDD catalog has no condenser water flow role yet' },
    { role: 'cooling_valve_position_command', equipment: 'ahu', markers: ['cool', 'valve', 'cmd'], unit: '%', use: 'plant requests and enable', catalog: true, gap: null },
    { role: 'discharge_air_temperature', equipment: 'ahu', markers: ['discharge', 'air', 'temp', 'sensor'], unit: '°C', use: 'plant requests', catalog: true, gap: null },
    { role: 'discharge_air_temperature_setpoint', equipment: 'ahu', markers: ['discharge', 'air', 'temp', 'sp'], unit: '°C', use: 'plant requests', catalog: true, gap: null },
  ];

  const EQUIP_MARKERS = {
    plant: ['equip', 'chilled', 'water', 'plant', 'chilledWaterPlant'],
    chiller: ['equip', 'chiller', 'cool', 'water'],
    tower: ['equip', 'coolingTower', 'condenser', 'water'],
    chw_pump: ['equip', 'pump', 'chilled', 'water'],
    cw_pump: ['equip', 'pump', 'condenser', 'water'],
    ahu: ['equip', 'ahu', 'air'],
  };

  /** @param {any} a */
  const markersOf = (a) => String((a && a.markers) || '').split(/[\s,]+/).filter(Boolean);
  /** @param {unknown} v */
  function numAttr(v) {
    const m = /^\s*(-?[0-9.]+)/.exec(String(v === undefined || v === null ? '' : v));
    return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : null;
  }

  /** @param {string[]} m @returns {'plant'|'chiller'|'tower'|'chw_pump'|'cw_pump'|'ahu'|null} */
  function plantKind(m) {
    const has = (/** @type {string} */ x) => m.includes(x);
    if (has('plant') && (has('chilledWaterPlant') || has('chilled'))) return 'plant';
    if (has('chiller')) return 'chiller';
    if (has('coolingTower')) return 'tower';
    if (has('pump') && has('condenser')) return 'cw_pump';
    if (has('pump') && has('chilled')) return 'chw_pump';
    if (has('ahu')) return 'ahu';
    return null;
  }

  /**
   * NF model records for a sample plant layout (static/demo-chiller-plant.json). Points carry roleRef and equipRef;
   * child equipment carries chilledWaterPlantRef; dedicated towers and condenser pumps name their chiller in
   * `chillerRef`. Values are not set here; the teaching plant fills them.
   * @param {any} layout @param {{ idPrefix?: string, namePrefix?: string }} [opts]
   */
  function modelFromLayout(layout, opts) {
    const o = opts || {};
    const P = o.idPrefix || '';
    const N = o.namePrefix || '';
    const site = layout.site || {};
    const plant = layout.plant || {};
    const D = plant.design || {};
    const siteId = P + (site.id || 'site');
    const plantId = P + plant.id;
    /** @type {any[]} */
    const rows = [];
    rows.push({ name: N + (site.id || 'site'), pointType: 'SITE', attrs: { id: siteId, dis: site.dis || 'Site', markers: 'site', geoElevation: site.elevationM !== undefined ? `${site.elevationM}m` : undefined } });
    /** @param {string} kind @param {any} e @param {Record<string, any>} extra */
    const equip = (kind, e, extra) => {
      const id = P + e.id;
      rows.push({ name: N + e.id, pointType: 'EQUIPMENT', attrs: { id, dis: e.dis || e.id, markers: /** @type {any} */ (EQUIP_MARKERS)[kind].join(','), siteRef: siteId, ...extra } });
      return id;
    };
    /** @param {string} equipId @param {string} key @param {string} dis */
    const point = (equipId, key, dis) => {
      const r = PLANT_ROLES.find((x) => x.role === key);
      if (!r) throw new Error(`unknown plant role ${key}`);
      rows.push({ name: `${N}${equipId.slice(P.length)}.${key}`, pointType: 'POINT', attrs: { id: `${equipId}.${key}`, dis, markers: ['point', 'his', ...r.markers].join(','), siteRef: siteId, equipRef: equipId, unit: r.unit, kind: r.unit ? 'Number' : 'Bool', roleRef: key } });
    };
    equip('plant', plant, {
      designSupplyTemp: `${D.chwSupplyC} °C`, designReturnTemp: `${D.chwReturnC} °C`, designCondenserSupplyTemp: `${D.cwSupplyC} °C`,
      designCondenserReturnTemp: `${D.cwReturnC} °C`, designWetBulb: `${D.wetBulbC} °C`, designPressure: `${D.chwDpKpa} kPa`,
      minCondenserSupplyTemp: `${D.cwSupplyMinC} °C`, designLoad: `${D.peakLoadKw} kW`, sample: layout.sample ? 'true' : undefined,
    });
    for (const k of ['supply_chilled_water_temperature', 'return_chilled_water_temperature', 'supply_chilled_water_temperature_setpoint', 'chilled_water_pressure_delta', 'chilled_water_pressure_delta_setpoint', 'chilled_water_volume_flow_rate', 'chilled_water_reset_request_count', 'weather_service_air_wet_bulb_temperature', 'electric_power']) {
      point(plantId, k, `${plant.dis || 'Plant'} ${k.replaceAll('_', ' ')}`);
    }
    for (const c of plant.chillers || []) {
      const id = equip('chiller', c, { chilledWaterPlantRef: plantId, designCapacity: `${c.capacityKw} kW`, designPower: `${c.powerKw} kW`, designFlow: `${c.chwFlowLs} L/s`, minPartLoad: String(c.minPlr), drive: c.drive });
      for (const k of ['chiller_command', 'chiller_operating_status', 'chiller_electric_power']) point(id, k, `${c.dis} ${k.replaceAll('_', ' ')}`);
    }
    for (const t of plant.towers || []) {
      const id = equip('tower', t, { chilledWaterPlantRef: plantId, chillerRef: t.serves ? P + t.serves : undefined, designPower: `${t.fanKw} kW`, designFlow: `${t.cwFlowLs} L/s`, designApproach: `${D.towerApproachK} K` });
      for (const k of ['supply_condenser_water_temperature', 'return_condenser_water_temperature', 'cooling_tower_fan_command', 'cooling_tower_fan_speed', 'cooling_tower_fan_electric_power', 'supply_condenser_water_temperature_setpoint']) point(id, k, `${t.dis} ${k.replaceAll('_', ' ')}`);
    }
    for (const p of plant.chwPumps || []) {
      const id = equip('chw_pump', p, { chilledWaterPlantRef: plantId, designFlow: `${p.flowLs} L/s`, designHead: `${p.headKpa} kPa`, designPower: `${p.powerKw} kW`, drive: p.vfd ? 'variable-speed' : 'constant-speed' });
      for (const k of ['chilled_water_pump_command', 'chilled_water_pump_operating_status', 'chilled_water_pump_electric_power']) point(id, k, `${p.dis} ${k.replaceAll('_', ' ')}`);
    }
    for (const p of plant.cwPumps || []) {
      const id = equip('cw_pump', p, { chilledWaterPlantRef: plantId, chillerRef: p.serves ? P + p.serves : undefined, designFlow: `${p.flowLs} L/s`, designHead: `${p.headKpa} kPa`, designPower: `${p.powerKw} kW`, drive: p.vfd ? 'variable-speed' : 'constant-speed' });
      for (const k of ['condenser_water_pump_command', 'condenser_water_pump_electric_power']) point(id, k, `${p.dis} ${k.replaceAll('_', ' ')}`);
    }
    for (const a of layout.ahus || []) {
      const id = equip('ahu', a, { chilledWaterPlantRef: plantId, designCoolingCapacity: `${a.coolingKw} kW` });
      for (const k of ['cooling_valve_position_command', 'discharge_air_temperature', 'discharge_air_temperature_setpoint']) point(id, k, `${a.dis} ${k.replaceAll('_', ' ')}`);
    }
    for (const r of rows) for (const k of Object.keys(r.attrs)) if (r.attrs[k] === undefined) delete r.attrs[k];
    return rows;
  }

  /**
   * The chilled-water plants in an NF model, with their equipment, ratings and bound roles. Missing ratings and roles
   * are listed in `gaps`; nothing is invented. Equipment and AHUs belong to a plant only when they carry its ref
   * (chilledWaterPlantRef or plantRef).
   * @param {any[]} records
   */
  function plantFromRecords(records) {
    /** @type {Map<string, any>} */
    const equips = new Map();
    /** @type {Map<string, any[]>} */
    const pointsBy = new Map();
    let site = '';
    for (const r of records || []) {
      const a = (r && r.attrs) || {};
      const m = markersOf(a);
      if (r.pointType === 'SITE' || m.includes('site')) { site = site || a.dis || ''; continue; }
      if (r.pointType === 'EQUIPMENT' || (m.includes('equip') && !a.equipRef)) {
        const kind = plantKind(m);
        if (kind) equips.set(a.id || r.name, { id: a.id || r.name, kind, label: a.dis || r.name || a.id, attrs: a });
        continue;
      }
      if (a.equipRef && a.roleRef) {
        const list = pointsBy.get(a.equipRef) || [];
        list.push(r);
        pointsBy.set(a.equipRef, list);
      }
    }
    const all = [...equips.values()];
    const plants = all.filter((e) => e.kind === 'plant');
    return plants.map((p) => {
      const a = p.attrs;
      // Membership only by ref: equipment without a plant ref is not assumed to belong to any plant.
      const mine = (/** @type {string} */ kind) => all.filter((e) => e.kind === kind && (e.attrs.chilledWaterPlantRef === p.id || e.attrs.plantRef === p.id));
      /** @type {Array<{ id: string, what: string }>} */
      const gaps = [];
      /** @param {any} e */
      const roles = (e) => {
        /** @type {Record<string, { uuid: string|null, id: string, value: any, ts: string|null }>} */
        const out = {};
        for (const pt of pointsBy.get(e.id) || []) {
          const lv = pt.latestValue;
          out[pt.attrs.roleRef] = { uuid: pt.uuid || null, id: pt.attrs.id || pt.name, value: lv && typeof lv === 'object' ? lv.value : lv === undefined ? null : lv, ts: lv && lv.ts ? lv.ts : null };
        }
        for (const r of PLANT_ROLES.filter((x) => x.equipment === e.kind)) if (!out[r.role]) gaps.push({ id: e.id, what: `no ${r.role} point${r.gap ? ` (${r.gap})` : ''}` });
        return out;
      };
      /** @param {any} e @param {string} key @param {string} what */
      const rating = (e, key, what) => {
        const v = numAttr(e.attrs[key]);
        if (v === null) gaps.push({ id: e.id, what: `no ${what} (${key})` });
        return v;
      };
      const chillers = mine('chiller').map((e) => ({
        id: e.id, label: e.label, capacityKw: rating(e, 'designCapacity', 'rated capacity'), powerKw: rating(e, 'designPower', 'rated power'),
        flowLs: numAttr(e.attrs.designFlow), minPlr: numAttr(e.attrs.minPartLoad) ?? 0.15, drive: e.attrs.drive === 'variable-speed' ? 'variable-speed' : 'constant-speed', roles: roles(e),
      }));
      const byChiller = (/** @type {any[]} */ list) => list.map((e) => ({ ...e, chillerRef: e.attrs.chillerRef || null }));
      const towers = byChiller(mine('tower')).map((e) => ({ id: e.id, label: e.label, chillerRef: e.chillerRef, fanKw: rating(e, 'designPower', 'fan power'), flowLs: numAttr(e.attrs.designFlow), approachK: numAttr(e.attrs.designApproach), roles: roles(e) }));
      const pump = (/** @type {any} */ e) => ({ id: e.id, label: e.label, chillerRef: e.attrs.chillerRef || null, flowLs: numAttr(e.attrs.designFlow), headKpa: numAttr(e.attrs.designHead), powerKw: rating(e, 'designPower', 'pump power'), vfd: e.attrs.drive === 'variable-speed', roles: roles(e) });
      const chwPumps = mine('chw_pump').map(pump);
      const cwPumps = mine('cw_pump').map(pump);
      const ahus = mine('ahu').map((e) => ({ id: e.id, label: e.label, coolingKw: numAttr(e.attrs.designCoolingCapacity), roles: roles(e) }));
      const design = {
        chwSupplyC: numAttr(a.designSupplyTemp), chwReturnC: numAttr(a.designReturnTemp), cwSupplyC: numAttr(a.designCondenserSupplyTemp),
        cwReturnC: numAttr(a.designCondenserReturnTemp), wetBulbC: numAttr(a.designWetBulb), chwDpKpa: numAttr(a.designPressure),
        cwSupplyMinC: numAttr(a.minCondenserSupplyTemp), peakLoadKw: numAttr(a.designLoad),
        towerApproachK: towers.map((t) => t.approachK).find((v) => v !== null) ?? null,
      };
      for (const [k, v] of Object.entries(design)) if (v === null) gaps.push({ id: p.id, what: `no design ${k}` });
      return { id: p.id, label: p.label, site, sample: a.sample === 'true', design, roles: roles(p), chillers, towers, chwPumps, cwPumps, ahus, gaps };
    });
  }

  return { PLANT_ROLES, EQUIP_MARKERS, plantKind, modelFromLayout, plantFromRecords, numAttr };
});
