'use strict';
/**
 * Role binding layer for airside supervisory sequences: maps the connector names a sequence uses (the T&R reference
 * blocks today, CDL-generated sequences later) to Open-FDD roles on NF points. Input is NF model records (equipment
 * and points with `roleRef`, `equipRef` and `airRef`), so any building that carries the data model binds the same way;
 * nothing names a site, an equipment id or a point count.
 */

const Scope = require('../../core/scope');

/** Zone (VAV) connectors: first role present wins. `gap` marks a role the Open-FDD catalog does not have yet. */
const ZONE_CONNECTORS = Object.freeze({
  zoneTemp: { roles: ['zone_air_temperature'], use: 'cooling requests' },
  zoneCoolingSp: { roles: ['zone_cooling_air_temperature_setpoint', 'zone_air_temperature_setpoint'], use: 'cooling requests' },
  zoneDemand: { roles: ['zone_cooling_loop_output'], use: 'cooling requests', gap: 'Open-FDD catalog has no zone cooling loop output role yet; without it the reference block sends no cooling requests (its fail-safe)' },
  flow: { roles: ['discharge_air_volume_flow_rate'], use: 'pressure requests' },
  flowSp: { roles: ['discharge_air_volume_flow_rate_setpoint'], use: 'pressure requests' },
  damper: { roles: ['damper_position_command', 'damper_position'], use: 'pressure requests' },
});

/** AHU connectors. Outputs are the setpoints a sequence would write. */
const AHU_CONNECTORS = Object.freeze({
  fanRunCmd: { roles: ['supply_fan_command', 'supply_fan_operating_status'], dir: 'in' },
  outsideAirTemp: { roles: ['outdoor_air_intake_temperature'], dir: 'in', site: ['weather_service_air_temperature', 'outdoor_air_intake_temperature'] },
  ductStaticSp: { roles: ['discharge_air_static_pressure_setpoint'], dir: 'out' },
  supplyAirTempSp: { roles: ['discharge_air_temperature_setpoint'], dir: 'out' },
  ductStatic: { roles: ['discharge_air_static_pressure'], dir: 'in' },
  supplyAirTemp: { roles: ['air_handling_unit_discharge_air_temperature', 'discharge_air_temperature'], dir: 'in' },
});

/** @param {any} r */
const attrs = (r) => r.attrs || {};
/** @param {any} r */
const markers = (r) => String(attrs(r).markers || '').split(/[,\s]+/).filter(Boolean);
/** @param {any} r */
const isEquip = (r) => r.pointType === 'EQUIPMENT' || (markers(r).includes('equip') && !attrs(r).equipRef);

/**
 * @param {any[]} points
 * @param {string[]} roles
 */
function pick(points, roles) {
  for (const role of roles) {
    const p = points.find((x) => attrs(x).roleRef === role);
    if (p) return { role, uuid: p.uuid || null, id: attrs(p).id || p.name, writable: markers(p).includes('writable') };
  }
  return null;
}

/**
 * @param {any[]} records NF model-layer rows
 * @param {{ scope?: any, cls?: 'optimization'|'functional_test' }} [opts] per-site scope (core/scope.js); default
 *   empty, so nothing is in scope until the site enables it. A zone is in scope only when it and its air handler are.
 */
function bindAirside(records, opts = {}) {
  const scope = Scope.normalize(opts.scope);
  const cls = opts.cls || 'optimization';
  const tree = Scope.treeFromRecords(records);
  /** @type {Map<string, any>} */
  const equips = new Map();
  /** @type {Map<string, any[]>} */
  const byEquip = new Map();
  for (const r of records || []) {
    const a = attrs(r);
    if (isEquip(r)) { equips.set(a.id || r.name, r); continue; }
    if (!a.equipRef || !a.roleRef) continue;
    const list = byEquip.get(a.equipRef) || [];
    list.push(r);
    byEquip.set(a.equipRef, list);
  }
  const allPoints = [...byEquip.values()].flat();
  const ahuIds = [...equips.keys()].filter((id) => markers(equips.get(id)).includes('ahu'));
  const vavIds = [...equips.keys()].filter((id) => markers(equips.get(id)).includes('vav') && !markers(equips.get(id)).includes('ahu'));
  const ahus = ahuIds.map((id) => {
    const pts = byEquip.get(id) || [];
    /** @type {Record<string, any>} */
    const io = {};
    for (const [k, c] of Object.entries(AHU_CONNECTORS)) {
      io[k] = pick(pts, c.roles) || (/** @type {any} */ (c).site ? pick(allPoints, /** @type {any} */ (c).site) : null);
    }
    const ahuIn = Scope.isEnabled(scope, tree, id, cls);
    const zones = vavIds.filter((v) => (attrs(equips.get(v)).airRef || attrs(equips.get(v)).isFedBy || (ahuIds.length === 1 ? id : '')) === id).map((v) => {
      const zp = byEquip.get(v) || [];
      /** @type {Record<string, any>} */
      const zin = {};
      for (const [k, c] of Object.entries(ZONE_CONNECTORS)) zin[k] = pick(zp, c.roles);
      const missing = Object.keys(ZONE_CONNECTORS).filter((k) => !zin[k]);
      return {
        id: v, label: attrs(equips.get(v)).dis || v, inputs: zin, missing,
        inScope: ahuIn && Scope.selfFlag(scope, v, cls),
        pressureReady: ['flow', 'flowSp', 'damper'].every((k) => zin[k]),
        coolingReady: ['zoneTemp', 'zoneCoolingSp', 'zoneDemand'].every((k) => zin[k]),
      };
    });
    return {
      id, label: attrs(equips.get(id)).dis || id, io, zones, inScope: ahuIn,
      outputsWritable: { ductStaticSp: !!(io.ductStaticSp && io.ductStaticSp.writable), supplyAirTempSp: !!(io.supplyAirTempSp && io.supplyAirTempSp.writable) },
      coverage: { zones: zones.length, pressureReady: zones.filter((z) => z.pressureReady).length, coolingReady: zones.filter((z) => z.coolingReady).length, inScope: zones.filter((z) => z.inScope).length },
    };
  });
  const gaps = Object.entries(ZONE_CONNECTORS).filter(([, c]) => /** @type {any} */ (c).gap).map(([k, c]) => ({ connector: k, role: c.roles[0], gap: /** @type {any} */ (c).gap }));
  return { ahus, gaps };
}

module.exports = { ZONE_CONNECTORS, AHU_CONNECTORS, bindAirside };
