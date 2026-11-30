// Chiller plant app: roles, data model round trip, teaching plant with scope gating, dashboard shapers, co-sim seam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../hooks/lib/apps/chiller-plant/plant_model.js');
const PS = require('../hooks/lib/apps/chiller-plant/teaching_plant.js');
const PD = require('../hooks/lib/apps/chiller-plant/dashboards.js');
const Scope = require('../hooks/lib/core/scope.js');
const { validateBinding } = require('../hooks/lib/sim/cosim_adapter.js');
const layout = require('../static/demo-chiller-plant.json');
const vendored = require('../vendor/roles/openfdd-roles.json');
const binding = require('../sim-device/bindings/sample_office_chiller_plant.worker-cosim-http-1.0.json');

const records = PM.modelFromLayout(layout);
const plant = PM.plantFromRecords(records)[0];
const DAYS = 10;
const runs = new Map();
const sim = (key, inScope) => { if (!runs.has(key)) runs.set(key, PS.simulate(plant, { days: DAYS, inScope })); return runs.get(key); };
const base = () => sim('base', () => false);
const all = () => sim('all', () => true);

test('roles: catalog roles exist in the vendored Open-FDD file with the same markers; plugin-local roles state their gap', () => {
  const byId = new Map(vendored.roles.map((r) => [r.role, r]));
  for (const r of PM.PLANT_ROLES) {
    if (r.catalog) {
      assert.ok(byId.has(r.role), `${r.role} is not in the catalog`);
      const hs = byId.get(r.role).haystack || {};
      for (const m of hs.markers || []) assert.ok(r.markers.includes(m), `${r.role} lacks catalog marker ${m}`);
      assert.equal(r.gap, null);
    } else {
      assert.ok(!byId.has(r.role), `${r.role} is in the catalog; mark it catalog: true`);
      assert.match(String(r.gap), /Open-FDD catalog has no/);
    }
  }
});

test('data model: the sample layout round-trips through NF records; membership is by plant ref only', () => {
  assert.equal(layout.sample, true);
  assert.deepEqual([plant.chillers.length, plant.towers.length, plant.chwPumps.length, plant.cwPumps.length, plant.ahus.length], [3, 3, 3, 3, 6]);
  assert.equal(plant.sample, true);
  assert.equal(plant.design.peakLoadKw, layout.plant.design.peakLoadKw);
  assert.ok(plant.towers.every((t) => plant.chillers.some((c) => c.id === t.chillerRef)));
  assert.ok(plant.gaps.every((g) => /condenser_water_volume_flow_rate/.test(g.what)), JSON.stringify(plant.gaps));
  const stray = [...records, { name: 'other-ahu', pointType: 'EQUIPMENT', attrs: { id: 'other-ahu', markers: 'equip,ahu' } }];
  assert.equal(PM.plantFromRecords(stray)[0].ahus.length, 6, 'an AHU without the plant ref is not adopted');
});

test('data model: a differently sized plant binds by its own model, and missing ratings are gaps, not defaults', () => {
  const small = JSON.parse(JSON.stringify(layout));
  small.plant.chillers = small.plant.chillers.slice(0, 2);
  small.plant.towers = small.plant.towers.slice(0, 2);
  small.ahus = small.ahus.slice(0, 2);
  const rows = PM.modelFromLayout(small, { idPrefix: 'b2-' });
  const p = PM.plantFromRecords(rows)[0];
  assert.deepEqual([p.id, p.chillers.length, p.ahus.length], ['b2-chw-plant-1', 2, 2]);
  const broken = rows.map((r) => (r.attrs.id === 'b2-ch-1' ? { ...r, attrs: { ...r.attrs, designPower: undefined } } : r));
  const q = PM.plantFromRecords(broken)[0];
  assert.equal(q.chillers[0].powerKw, null);
  assert.ok(q.gaps.some((g) => g.id === 'b2-ch-1' && /rated power/.test(g.what)));
  assert.equal(PS.simulate(p, { days: 2 }).quality, 'sim');
});

test('scope tree: an air handler with a plant ref is its own system, plant equipment hangs off the plant', () => {
  const tree = Scope.treeFromRecords(records);
  assert.equal(tree.nodes.get('ahu-1').parent, null);
  assert.equal(tree.nodes.get('ch-1').parent, 'chw-plant-1');
  assert.equal(tree.nodes.get('chw-plant-1').kind, 'chiller_plant');
});

test('teaching plant, nothing in scope: local schedule and fixed design setpoints, labelled simulator', () => {
  const r = base();
  assert.equal(r.quality, 'sim');
  assert.match(r.engine, /not EnergyPlus/);
  assert.equal(r.sequences.plantEnable, 'local schedule');
  const on = r.rows.filter((x) => x.plantOn);
  assert.ok(on.length > 0);
  assert.ok(on.every((x) => x.chwsSp === plant.design.chwSupplyC && x.dpSp === plant.design.chwDpKpa));
  assert.ok(on.every((x) => x.chillers.every((c) => c.cwsSpC === plant.design.cwSupplyC)));
  for (const x of on) assert.ok(Math.abs(x.kwPerTon - (x.chillerKw + x.towerKw + x.cwPumpKw) / (x.loadKw / 3.517)) < 1e-9);
});

test('teaching plant, everything in scope: plant reset and condenser reset run and plant kW/ton improves', () => {
  const r = all();
  assert.match(r.sequences.chwReset, /reference chilled-water plant reset/);
  assert.equal(r.sequences.requestAhus.length, 6);
  const sp = new Set(r.rows.filter((x) => x.plantOn).map((x) => x.chwsSp.toFixed(2)));
  assert.ok(sp.size > 3, 'the supply setpoint moves');
  const k = PD.kpis(r.totals, base().totals);
  assert.ok(k.kwPerTon < k.baselineKwPerTon, `${k.kwPerTon} vs ${k.baselineKwPerTon}`);
  for (const x of r.rows.filter((y) => y.plantOn)) for (const c of x.chillers) assert.ok(c.cwsSpC >= plant.design.cwSupplyMinC - 1e-9 && c.cwsSpC <= plant.design.cwSupplyC + 1e-9);
});

test('scope gating: plant without any in-scope AHU stays local; requests come only from in-scope AHUs', () => {
  const noAhu = sim('plant-only', (id) => id === plant.id || plant.chillers.some((c) => c.id === id));
  assert.equal(noAhu.sequences.plantEnable, 'local schedule');
  assert.equal(noAhu.sequences.requestAhus.length, 0);
  const one = sim('one-ahu', (id) => id === plant.id || id === 'ahu-1' || plant.chillers.some((c) => c.id === id));
  assert.deepEqual(one.sequences.requestAhus, ['ahu-1']);
  const maxOne = Math.max(...one.rows.map((x) => x.requests));
  assert.ok(maxOne <= 3, 'one AHU sends at most 3 requests');
  assert.ok(Math.max(...all().rows.map((x) => x.requests)) > maxOne);
});

test('scope gating: an out-of-scope chiller keeps the design supply temperature, an out-of-scope tower the design condenser setpoint', () => {
  const r = sim('partial', (id) => !['ch-2', 'ct-3'].includes(id));
  assert.deepEqual(r.sequences.chwResetChillers, ['ch-1', 'ch-3']);
  assert.deepEqual(r.sequences.cwReset, ['ct-1', 'ct-2']);
  for (const x of r.rows.filter((y) => y.plantOn)) {
    for (const c of x.chillers) {
      if (c.id === 'ch-2') assert.equal(c.chwsC, plant.design.chwSupplyC);
      if (c.id === 'ch-3') assert.equal(c.cwsSpC, plant.design.cwSupplyC);
    }
  }
});

test('dashboards: Hartman bands, load bins, part-load curves, approach, low-ΔT and the staging placeholder', () => {
  const rows = all().rows;
  assert.deepEqual(PD.HARTMAN_BANDS.map((b) => [b.lo, b.hi]), [[0.5, 0.7], [0.7, 0.85], [0.85, 1.0], [1.0, 1.6]]);
  assert.equal(PD.band(0.6), 'Excellent');
  assert.equal(PD.band(1.2), 'Needs improvement');
  const n = rows.filter((r) => r.plantOn && r.loadKw > 0).length;
  assert.equal(PD.plantScatter(rows).length, n);
  assert.equal(PD.stackedByLoad(rows, plant.design.peakLoadKw, 8).reduce((s, b) => s + b.count, 0), n);
  const pl = PD.partLoad(rows, plant.chillers[0], PS.chillerPoint, plant.design.chwSupplyC);
  assert.equal(pl.length, 4);
  for (const b of pl) assert.ok(b.curve.length > 10);
  const warm = pl[3].curve.find((p) => p[0] === 0.8)[1];
  const cool = pl[0].curve.find((p) => p[0] === 0.8)[1];
  assert.ok(cool < warm, 'colder condenser water, lower kW/ton');
  const ap = PD.towerApproach(rows, plant.design.towerApproachK);
  assert.ok(ap.points.every((p) => p.approach > 0));
  const dt = PD.lowDeltaT(rows, plant.design.peakLoadKw, plant.design.chwReturnC - plant.design.chwSupplyC);
  assert.ok(dt.points.some((p) => p.stagedForFlow) && dt.points.some((p) => !p.stagedForFlow));
  assert.equal(PD.stagingPoints(rows, plant.design.peakLoadKw).status, 'needs EnergyPlus gap fill');
});

test('demo stamping: point values come from a simulated row by role, keyed by the model point ids', () => {
  const row = all().rows.find((r) => r.plantOn);
  const v = PS.pointValues(plant, row);
  assert.equal(v[plant.roles.supply_chilled_water_temperature.id], row.chwsC);
  assert.equal(v[plant.chillers[0].roles.chiller_operating_status.id], row.combo.includes(plant.chillers[0].id));
  const ids = new Set(records.map((r) => r.attrs.id));
  assert.ok(Object.keys(v).every((id) => ids.has(id)));
});

test('co-sim seam: the plant binding validates, uses plant-app roles, and claims nothing as available', () => {
  assert.equal(validateBinding(binding).ok, true);
  const roles = new Set(PM.PLANT_ROLES.map((r) => r.role));
  for (const x of [...binding.controls, ...binding.outputs]) assert.ok(roles.has(x.role), x.role);
  assert.ok(binding.controls.every((c) => c.status === 'intended'));
});
