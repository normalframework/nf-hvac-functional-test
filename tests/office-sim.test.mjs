import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const office = require('../hooks/lib/sim/sim_office.js');
const roles = require('../hooks/lib/core/openfdd_roles.js');
const simConfig = require('../hooks/lib/sim/sim_site_config.js');
const signoff = require('../hooks/lib/apps/functional-test/signoff.js');
const E = require('../hooks/lib/core/evidence.js');
const { validateSiteConfig } = require('../hooks/lib/core/config');
const { modelFromBindings, parseSiteConfig } = require('../hooks/lib/apps/functional-test/runtime.js');
const { buildPlan } = require('../hooks/lib/apps/functional-test/airside/plan_airside.js');
const { runnableSteps } = require('../hooks/lib/core/sequence/runner.js');

const cat = sim.catalog(undefined, { layout: 'office' });
const fakeListing = () => ({ objects: cat.points.map((p, i) => ({ uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, props: [{ property: 'PROP_OBJECT_NAME', value: { characterString: p.name } }] })) });

test('office catalog mirrors the generic layout: 1 rooftop unit, 1 plant, 36 boxes on two floors in zone groups', () => {
  const kinds = cat.equipment.map((e) => e.markers);
  assert.equal(kinds.filter((m) => m.includes('ahu')).length, 1);
  assert.equal(kinds.filter((m) => m.includes('airTerminalUnit')).length, 36);
  const boxes = cat.equipment.filter((e) => e.markers.includes('airTerminalUnit'));
  assert.deepEqual([1, 2].map((f) => boxes.filter((b) => b.floor === String(f)).length), [18, 18]);
  assert.deepEqual([...new Set(boxes.map((b) => b.zoneGroup))].sort(), ['core', 'perimeter-east', 'perimeter-north']);
  assert.ok(boxes.every((b) => b.zoneGroup));
  assert.equal(kinds.filter((m) => m.includes('plant')).length, 1);
  assert.equal(cat.site.dis, 'ACME building');
});

test('vendor-b boxes keep the read-only airflow setpoint; five get a purge point, three none', () => {
  const zones = office.LAYOUT.zones;
  const counts = { flow_sp: 0, purge: 0, none: 0 };
  for (const z of zones) counts[office.overrideOf(z)] += 1;
  assert.deepEqual(counts, { flow_sp: 28, purge: 5, none: 3 });
});

test('stepOffice: max cooling raises the fan speed, holds duct static and keeps headroom', () => {
  let v = sim.initialValues(cat);
  for (let i = 0; i < 8; i += 1) v = sim.stepPhysics(v, cat);
  const before = v['rtu-1.sf-speed-fb'];
  for (const k of Object.keys(v)) {
    const m = k.match(/^(vav-.*)\.flow-sp$/);
    if (m) v[k] = v[`${m[1]}.flow-max`];
    if (k.endsWith('.purge-cmd')) v[k] = 1;
  }
  for (let i = 0; i < 10; i += 1) v = sim.stepPhysics(v, cat);
  assert.ok(v['rtu-1.sf-speed-fb'] > before + 20);
  assert.ok(v['rtu-1.sf-speed-fb'] < 95);
  assert.ok(Math.abs(v['rtu-1.dsp'] - 175) < 17.5, `static ${v['rtu-1.dsp']}`);
  const q = Object.keys(v).filter((k) => /^vav-.*\.flow$/.test(k)).reduce((t, k) => t + v[k], 0);
  assert.ok(q > 6500 && q < 7300, `flow ${q} (EnergyPlus design 7193 L/s)`);
});

test('stepOffice: recirculation makes MAT track RAT and DAT carry fan heat', () => {
  let v = { ...sim.initialValues(cat), 'rtu-1.oa-dmp-cmd': 0, 'rtu-1.ra-dmp-cmd': 100, 'rtu-1.clg-vlv-cmd': 0, 'rtu-1.htg-vlv-cmd': 0 };
  for (let i = 0; i < 6; i += 1) v = sim.stepPhysics(v, cat);
  assert.ok(Math.abs(v['rtu-1.mat'] - v['rtu-1.rat']) <= 0.5);
  const rise = v['rtu-1.dat'] - v['rtu-1.mat'];
  assert.ok(rise > 0 && rise < 2, `rise ${rise}`);
});

test('Open-FDD roles: most sim points bind to a 223P role, gaps are reported', () => {
  const c = roles.conformance(cat);
  assert.equal(c.release, '5.0.22');
  assert.ok(c.s223 > 250);
  const gaps = c.rows.filter((r) => r.gap).map((r) => r.id.split('.').slice(1).join('.'));
  assert.ok(gaps.includes('sf-speed-fb'));
  assert.ok(gaps.includes('dp'));
  assert.equal(roles.matchRole('discharge,air,temp,sensor', 'equip,vav,airTerminalUnit').role, 'terminal_unit_discharge_air_temperature');
  assert.equal(roles.matchRole('discharge,air,temp,sensor', 'equip,ahu').role, 'air_handling_unit_discharge_air_temperature');
});

test('sim site config binds only sim objects and plans every sequence with per-box fallbacks', () => {
  assert.equal(simConfig.build(cat, { objects: [] }), null);
  const built = simConfig.build(cat, fakeListing());
  const v = validateSiteConfig(built.config);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const air = built.config.optimization.airside;
  assert.deepEqual(air.outputs.map((o) => `${o.equipment}:${o.role}:${o.min}-${o.max}`).sort(), [
    'rtu_1:discharge_air_static_pressure_setpoint:25-400', 'rtu_1:discharge_air_temperature_setpoint:12-18',
  ]);
  assert.equal(air.priority, built.config.write.bacnet_priority);
  assert.equal(air.shared_priority, true);
  const plan = buildPlan(modelFromBindings(v.config), v.config);
  assert.ok(plan.ready);
  assert.deepEqual(plan.steps.map((s) => s.status), ['included', 'included', 'included', 'included', 'included']);
  const vav = runnableSteps(plan, v.config).find((s) => s.step_id === 'vav.max_cool');
  const by = {};
  for (const b of vav.boxes) by[b.strategy || 'unsupported'] = (by[b.strategy || 'unsupported'] || 0) + 1;
  assert.deepEqual(by, { airflow_setpoint: 28, flush_point: 5, unsupported: 3 });
});

test('every office box binds the zone cooling setpoint and cooling loop output that zone cooling requests need', () => {
  const built = simConfig.build(cat, fakeListing());
  const vavs = built.config.equipment.filter((e) => e.type === 'vav');
  assert.equal(vavs.length, 36);
  for (const v of vavs) {
    assert.ok(v.points.zone_air_temperature_setpoint, v.id);
    assert.ok(v.points.zone_cooling_loop_output, v.id);
    assert.ok(!v.points.zone_cooling_loop_output.writable, v.id);
  }
  const loop = cat.points.find((x) => x.sourceId === 'vav-1-01.clg-loop');
  assert.equal(loop.simSource, 'energyplus');
  assert.ok(loop.simOnly);
});

test('simulation target uses only the sim config; live target only the siteConfig option', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-target-'));
  const built = simConfig.build(cat, fakeListing());
  simConfig.save(root, built.config);
  const armed = { enableSimulator: true, simulatorConfirm: sim.CONFIRM_PHRASE };
  assert.equal(parseSiteConfig({ options: { ...armed, testTarget: 'simulation', siteConfig: '{"version":1}' }, stateRoot: root }).equipment.length, 38);
  assert.equal(parseSiteConfig({ options: { ...armed, testTarget: 'live' }, stateRoot: root }), null);
  assert.equal(parseSiteConfig({ options: { testTarget: 'simulation' }, stateRoot: root }), null);
});

test('live writes need a signed-off simulation run of the same plan fingerprint', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-signoff-'));
  const config = validateSiteConfig(simConfig.build(cat, fakeListing()).config).config;
  const live = { testTarget: 'live' };
  assert.equal(signoff.gate(root, live, config, { live: true }).code, 'sim_signoff_required');
  assert.ok(signoff.gate(root, live, { ...config, dry_run: true }, { live: true }).ok, 'dry run stays allowed');
  const report = { schema: E.SCHEMA, target: 'simulation', verdict: 'pass', plan_hash: signoff.planHash(config), run_ids: ['r1'], sequences: [] };
  assert.equal(signoff.signOff(root, { ...report, verdict: 'fail' }, config).code, 'not_passed');
  assert.equal(signoff.signOff(root, { ...report, plan_hash: 'x' }, config).code, 'plan_changed');
  assert.ok(signoff.signOff(root, report, config).ok);
  assert.ok(signoff.gate(root, live, config, { live: true }).ok);
  const renamed = { ...config, equipment: config.equipment.map((e) => ({ ...e, id: `x_${e.id}`, points: Object.fromEntries(Object.entries(e.points).map(([r, b]) => [r, { ...b, uuid: '11111111-1111-4111-8111-111111111111' }])) })) };
  assert.equal(signoff.planHash(renamed), signoff.planHash(config), 'ids and uuids are outside the fingerprint');
  const changed = { ...config, plan: { ...config.plan, steps: config.plan.steps.slice(1) } };
  assert.equal(signoff.gate(root, live, changed, { live: true }).code, 'sim_signoff_required');
});

test('evidence checks: recirc and max cooling', () => {
  const rows = [0, 1, 2].map((i) => ({ t: i * 60000, v: { 'a:return_air_temperature': 22.5, 'a:mixed_air_temperature': 22.7, 'a:discharge_air_temperature': 23.3, 'a:outdoor_air_intake_damper_position': 0 } }));
  const rc = E.recircChecks(rows, 'a');
  assert.deepEqual(rc.map((c) => c.status), ['pass', 'pass', 'pass']);
  const bad = E.recircChecks(rows.map((r) => ({ ...r, v: { ...r.v, 'a:mixed_air_temperature': 18 } })), 'a');
  assert.equal(bad[1].status, 'fail');
  const mrows = [{ t: 0, v: { 'a:discharge_air_static_pressure': 172, 'a:discharge_air_static_pressure_setpoint': 175, 'a:supply_fan_speed_feedback': 87, 'b1:discharge_air_volume_flow_rate': 480, 'b1:discharge_air_volume_flow_rate_maximum': 500, 'b2:discharge_air_volume_flow_rate': 100, 'b2:discharge_air_volume_flow_rate_maximum': 300 } }];
  const mc = E.maxCoolChecks(mrows, { ahu: 'a', boxes: [{ id: 'b1', strategy: 'airflow_setpoint' }, { id: 'b2', strategy: 'unsupported', ok: false }], curve: { p0: 1000, a: 2.5, designFlowM3s: 0.5, designPressurePa: 750 } });
  assert.deepEqual(mc.checks.map((c) => c.status), ['pass', 'pass', 'pass', 'pass']);
  assert.deepEqual(mc.strategies, { airflow_setpoint: 1, unsupported: 1 });
  assert.equal(mc.operating_point.flow_m3s, 0.48);
  assert.equal(E.verdict(mc.checks), 'pass');
  assert.match(E.trendCsv(mrows, ['a:discharge_air_static_pressure']), /^time_utc,a:discharge_air_static_pressure\n1970-01-01T00:00:00.000Z,172\n$/);
});

test('device backend tags the sim device points and binds the site config without creating objects', async () => {
  const pts = cat.points.map((p, i) => ({ uuid: sim.stableUuid(`dev:${p.name}`), name: p.name, attrs: { device_prop_object_name: sim.SIM_DEVICE_NAME, instance: String(i + 1) } }));
  pts.push({ uuid: sim.stableUuid('other'), name: 'other.point', attrs: { device_prop_object_name: 'some-other-device' } });
  /** @type {any[]} */
  const posts = [];
  const http = {
    async get() { return { variables: [{ id: 'BACNET_PRIORITY', integer: 12 }] }; },
    async post(/** @type {string} */ url, /** @type {any} */ body) {
      posts.push([url, body]);
      if (url === '/api/v1/point/query') return { points: pts.slice(body.page_offset, body.page_offset + body.page_size) };
      return {};
    },
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-dev-'));
  const r = await sim.run({}, { http, stateRoot: root, options: { enableSimulator: true, simulatorConfirm: sim.CONFIRM_PHRASE, simulatorLayout: 'office', simulatorBackend: 'device' } });
  assert.equal(r.backend, 'device');
  assert.equal(r.created, 0);
  assert.equal(r.missing, 0);
  assert.ok(posts.every(([url]) => url === '/api/v1/point/query' || url === '/api/v1/point/points'), 'no object creates or patches');
  const tags = posts.find(([url]) => url === '/api/v1/point/points')[1].points;
  assert.ok(tags.every((/** @type {any} */ t) => t.layer === 'model'));
  assert.ok(!tags.some((/** @type {any} */ t) => t.uuid === sim.stableUuid('other')), 'never tags a point on another device');
  assert.equal(tags.filter((/** @type {any} */ t) => !sim.isModelRecord(t)).length, cat.points.length);
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'sim-site-config.json'), 'utf8'));
  assert.equal(cfg.write.bacnet_priority, 12);
  assert.ok(JSON.stringify(cfg).includes(pts[0].uuid));
  assert.ok(r.site_config && r.site_config.bound > 0);
});

test('priority array reads route to BACnet port 0 (NF first interface) and fail closed on a bad port', async () => {
  const { NfClient } = require('../hooks/lib/core/client.js');
  const urls = [];
  const point = (portId) => ({ uuid: 'u1', hpldata: { deviceAddress: { mac: 'rBYAMrrA', ...(portId === undefined ? {} : { portId }) }, property: { objectId: { objectType: 'OBJECT_ANALOG_VALUE', instance: 100 } }, hasPriorityArray: true } });
  let current = point(0);
  const fetchImpl = async (url) => {
    urls.push(url);
    const body = url.includes('/point/query') ? { points: [current] } : { value: { array: Array.from({ length: 16 }, () => ({ null: true })) } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), headers: { get: () => 'application/json' } };
  };
  const client = new NfClient({ baseUrl: 'http://nf', fetch: fetchImpl, retries: 1 });
  assert.equal((await client.readPriorityArray({ uuid: 'u1' })).length, 16);
  assert.ok(urls.some((u) => u.includes('device_address.port_id=0')));
  current = point(undefined);
  assert.ok(await client.readPriorityArray({ uuid: 'u1' }), 'omitted zero port');
  current = point(-1);
  assert.equal(await client.readPriorityArray({ uuid: 'u1' }), null);
});

test('sim site config keeps optimization.optimal_start from the overlay file across rewrites', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-simcfg-'));
  const built = simConfig.build(cat, fakeListing(), { priority: 12 });
  assert.ok(built);
  simConfig.save(root, built.config);
  assert.equal(simConfig.load(root).optimization.optimal_start, undefined);
  const os1 = { schedule_uuid: 'sched-1', timezone: 'America/Chicago', outputs: [{ equipment: 'rtu_1', role: 'supply_fan_command' }], dry_run: false };
  fs.writeFileSync(path.join(root, simConfig.OVERLAY_FILE), JSON.stringify({ optimization: { optimal_start: os1, airside: { outputs: [] } }, dry_run: true }));
  assert.equal(simConfig.save(root, built.config), true);
  const got = simConfig.load(root);
  assert.deepEqual(got.optimization.optimal_start, os1);
  // Only optimal_start is taken: the generated airside block and dry_run stay as built.
  assert.deepEqual(got.optimization.airside, built.config.optimization.airside);
  assert.equal(got.dry_run, false);
  const v = validateSiteConfig(got);
  assert.ok(v.ok, JSON.stringify(v.errors));
  // A second rewrite with the same overlay changes nothing.
  assert.equal(simConfig.save(root, built.config), false);
  fs.writeFileSync(path.join(root, simConfig.OVERLAY_FILE), '{not json');
  simConfig.save(root, built.config);
  assert.equal(simConfig.load(root).optimization.optimal_start, undefined);
});
