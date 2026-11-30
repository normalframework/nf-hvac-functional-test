// Airside G36 app: role binding on the ACME data model and the T&R teaching scenario (simulator data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { bindAirside } = require('../hooks/lib/apps/airside-g36/binding.js');
const Scenario = require('../hooks/lib/apps/airside-g36/tr_scenario.js');
const demo = require('../static/demo-acme.json');
const records = [...demo.model, ...demo.points];

test('binding: every box served by the air handler binds pressure inputs; the missing loop-output role is reported', () => {
  const { ahus, gaps } = bindAirside(records);
  assert.equal(ahus.length, 1);
  const a = ahus[0];
  assert.equal(a.coverage.zones, demo.model.filter((r) => String(r.attrs.markers).includes('vav') && r.attrs.airRef).length);
  assert.equal(a.coverage.pressureReady, a.coverage.zones);
  assert.equal(a.coverage.coolingReady, 0);
  assert.equal(a.io.ductStaticSp.role, 'discharge_air_static_pressure_setpoint');
  assert.equal(a.io.outsideAirTemp.role, 'outdoor_air_intake_temperature');
  assert.deepEqual(gaps.map((g) => g.role), ['zone_cooling_loop_output']);
});

test('binding: a second, differently sized building binds by its own model (no ids or counts assumed)', () => {
  const rec = [
    { pointType: 'EQUIPMENT', attrs: { id: 'ahu-a', markers: 'equip,ahu' } },
    { pointType: 'EQUIPMENT', attrs: { id: 'ahu-b', markers: 'equip,ahu' } },
    ...['x1', 'x2', 'x3'].map((id, i) => ({ pointType: 'EQUIPMENT', attrs: { id, markers: 'equip,vav', airRef: i < 2 ? 'ahu-a' : 'ahu-b' } })),
    ...['x1', 'x2', 'x3'].flatMap((id) => ['discharge_air_volume_flow_rate', 'discharge_air_volume_flow_rate_setpoint', 'damper_position', 'zone_air_temperature', 'zone_air_temperature_setpoint', 'zone_cooling_loop_output']
      .map((roleRef) => ({ uuid: `${id}-${roleRef}`, attrs: { id: `${id}.${roleRef}`, equipRef: id, roleRef, markers: 'point' } }))),
    { uuid: 'w', attrs: { id: 'wx.oat', equipRef: 'weather', roleRef: 'weather_service_air_temperature', markers: 'point' } },
  ];
  const { ahus } = bindAirside(rec);
  assert.deepEqual(ahus.map((a) => [a.id, a.coverage.zones, a.coverage.coolingReady]), [['ahu-a', 2, 2], ['ahu-b', 1, 1]]);
  assert.equal(ahus[0].io.outsideAirTemp.role, 'weather_service_air_temperature');
  assert.equal(ahus[0].io.ductStaticSp, null);
});

const zones = demo.model.filter((r) => String(r.attrs.markers).includes('vav') && r.attrs.airRef).map((r) => ({ id: r.attrs.id, maxLs: 152.7, minLs: 30.5, inScope: true }));

test('teaching scenario: duct static trims to SPmin with no requests and responds when requests exceed I', () => {
  const r = Scenario.run({ zones, ahuInScope: true });
  assert.equal(r.quality, 'sim');
  const { dsp } = Scenario.CONFIG;
  const early = r.series.filter((p) => p.fanOn && p.t >= 6 && p.t < 7);
  assert.ok(early.every((p) => p.reqP === 0), 'no pressure requests before occupancy');
  assert.equal(early[early.length - 1].dspSp, dsp.SPmin);
  const trims = r.actions.filter((a) => a.loop === 'dsp' && a.action === 'trim');
  const responds = r.actions.filter((a) => a.loop === 'dsp' && a.action === 'respond');
  assert.ok(trims.length > 0 && responds.length > 0);
  for (const p of r.series) assert.ok(p.dspSp >= dsp.SPmin && p.dspSp <= dsp.SPmax);
  const peak = Math.max(...r.series.map((p) => p.dspSp));
  assert.ok(peak > dsp.SP0, 'responds above SP0 under load');
});

test('teaching scenario: supply air temperature T-max trims up with no cooling requests and drops when they come', () => {
  const r = Scenario.run({ zones, ahuInScope: true });
  const { sat } = Scenario.CONFIG;
  const before = r.series.find((p) => p.fanOn && p.t >= 7 && p.reqC === 0);
  assert.equal(before.tMax, sat.SPmax);
  const responds = r.actions.filter((a) => a.loop === 'sat' && a.action === 'respond');
  assert.ok(responds.length > 0);
  assert.ok(Math.min(...r.series.filter((p) => p.fanOn).map((p) => p.tMax)) < sat.SPmax);
  const light = Scenario.run({ zones, ahuInScope: true, peak: 0.3 });
  assert.ok(light.series.filter((p) => p.fanOn).every((p) => p.reqC === 0));
  assert.ok(light.actions.filter((a) => a.loop === 'sat').every((a) => a.action === 'trim'));
});

test('teaching scenario: per-zone contributions sum to the request totals', () => {
  const r = Scenario.run({ zones: zones.slice(0, 6), ahuInScope: true, sampleMin: 1 / 6 });
  const total = r.series.reduce((s, p) => s + p.reqP, 0) * (10 / 60);
  const sum = Object.values(r.contrib).reduce((s, c) => s + c.pressure, 0);
  assert.ok(Math.abs(total - sum) < 1e-6);
});
