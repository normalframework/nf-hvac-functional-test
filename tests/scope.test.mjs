// Per-equipment scope (core/scope.js): default OFF, parent gating, per-site storage, tuning overrides, and the effect
// on functional-test configs and the Guideline 36 trim and respond requests for 0, 1, 2 and all zones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Scope = require('../hooks/lib/core/scope.js');
const Store = require('../hooks/lib/core/scope_store.js');
const { bindAirside } = require('../hooks/lib/apps/airside-g36/binding.js');
const Scenario = require('../hooks/lib/apps/airside-g36/tr_scenario.js');
const demo = require('../static/demo-acme.json');
const records = [...demo.model, ...demo.points];

const tree = Scope.treeFromRecords(records);
const ahuId = [...tree.nodes.values()].find((n) => n.kind === 'ahu').id;
const zoneIds = tree.nodes.get(ahuId).children;
const on = (ids, cls = 'optimization') => ids.map((id) => ({ id, cls, on: true }));

test('default scope is OFF for every item and class; damaged input never reads as ON', () => {
  const s = Scope.emptyScope();
  assert.ok(tree.nodes.size > 1);
  for (const n of tree.nodes.values()) for (const c of Scope.CLASSES) assert.equal(Scope.isEnabled(s, tree, n.id, c), false);
  const bad = Scope.normalize({ items: { [ahuId]: { optimization: 'true', functional_test: 1 }, 'bad id!': { optimization: true } } });
  assert.deepEqual(bad.items, {});
  assert.equal(Scope.normalize(null).version, 1);
  assert.throws(() => Scope.setFlags(s, [{ id: ahuId, cls: 'write_anything', on: true }]));
});

test('tree comes from Haystack refs: the air handler is the parent of every box that names it in airRef', () => {
  const expected = demo.model.filter((r) => String(r.attrs.markers).includes('vav') && r.attrs.airRef === ahuId).length;
  assert.equal(zoneIds.length, expected);
  assert.ok(zoneIds.every((z) => tree.nodes.get(z).kind === 'zone'));
});

test('parent gating: a ticked box under an air handler that is not enabled is out of scope', () => {
  let s = Scope.setFlags(Scope.emptyScope(), on(zoneIds));
  assert.equal(Scope.isEnabled(s, tree, zoneIds[0], 'optimization'), false);
  assert.equal(Scope.whyNot(s, tree, zoneIds[0], 'optimization'), `parent_not_enabled:${ahuId}`);
  s = Scope.setFlags(s, on([ahuId]));
  assert.equal(Scope.isEnabled(s, tree, zoneIds[0], 'optimization'), true);
  assert.equal(Scope.isEnabled(s, tree, zoneIds[0], 'functional_test'), false, 'classes are independent');
  assert.equal(Scope.enabledChildren(s, tree, ahuId, 'optimization').length, zoneIds.length);
});

test('cascade sets a whole branch; summary counts what is in scope', () => {
  const s = Scope.setFlags(Scope.emptyScope(), [{ id: ahuId, cls: 'functional_test', on: true, cascade: true }], tree);
  const sum = Scope.summary(s, tree);
  assert.equal(sum.functional_test, zoneIds.length + 1);
  assert.equal(sum.optimization, 0);
  const off = Scope.setFlags(s, [{ id: ahuId, cls: 'functional_test', on: false }], tree);
  assert.equal(Scope.summary(off, tree).functional_test, 0, 'switching the parent off drops the branch');
});

test('per-site storage: scope.json in the state folder round-trips; a missing or damaged file is empty', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-'));
  assert.deepEqual(Store.load(root).items, {});
  Store.save(root, Scope.setFlags(Scope.emptyScope(), on([ahuId])));
  assert.equal(Store.load(root).items[ahuId].optimization, true);
  fs.writeFileSync(Store.scopeFile(root), '{not json');
  assert.deepEqual(Store.load(root).items, {});
});

test('tuning overrides: only keys the defaults define, inside bounds', () => {
  const s = Scope.setTuning(Scope.emptyScope(), ahuId, { SPmax: 300, SPmin: 5, bogus: 1 });
  const r = Scope.resolveTuning({ SP0: 120, SPmin: 37, SPmax: 370 }, s, ahuId, { SPmin: [25, 100] });
  assert.deepEqual(r.values, { SP0: 120, SPmin: 37, SPmax: 300 });
  assert.deepEqual(r.applied, ['SPmax']);
  assert.deepEqual(r.rejected.map((x) => x.key).sort(), ['SPmin', 'bogus']);
  assert.equal(Scope.isEnabled(s, tree, ahuId, 'optimization'), false, 'tuning alone does not enable');
});

test('functional-test config: only in-scope equipment is kept, and an air handler keeps only in-scope boxes', () => {
  const config = { version: 1, equipment: [
    { id: 'ahu_1', type: 'ahu', points: {}, serves: ['vav_1', 'vav_2', 'vav_3'] },
    { id: 'vav_1', type: 'vav', points: {} }, { id: 'vav_2', type: 'vav', points: {} }, { id: 'vav_3', type: 'vav', points: {} },
    { id: 'hw_plant', type: 'plant', points: {} },
  ] };
  assert.equal(Scope.applyToConfig(config, Scope.emptyScope(), 'functional_test').config, null);
  const s = Scope.setFlags(Scope.emptyScope(), on(['ahu_1', 'vav_2', 'hw_plant'], 'functional_test'));
  const r = Scope.applyToConfig(config, s, 'functional_test');
  assert.deepEqual(r.config.equipment.map((e) => e.id), ['ahu_1', 'vav_2', 'hw_plant']);
  assert.deepEqual(r.config.equipment[0].serves, ['vav_2']);
  assert.deepEqual(r.excluded.map((e) => e.reason), ['not_enabled', 'not_enabled']);
  const noParent = Scope.applyToConfig(config, Scope.setFlags(Scope.emptyScope(), on(['vav_1'], 'functional_test')), 'functional_test');
  assert.equal(noParent.config, null, 'a box without its air handler is out of scope');
});

test('admin scope action stores per site and the start gate refuses an empty scope', async () => {
  const { createSession, adminAction } = require('../hooks/lib/apps/functional-test/admin');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-admin-'));
  const session = createSession();
  session.root = root;
  session.options = { siteConfig: fs.readFileSync('examples/site-config.example.json', 'utf8') };
  assert.deepEqual((await adminAction(session, 'scope', { op: 'get' })).scope.items, {});
  assert.equal((await adminAction(session, 'start', { confirm_live: true, live: true })).code, 'scope_empty');
  const set = await adminAction(session, 'scope', { op: 'set', changes: [{ id: 'ahu_1', cls: 'optimization', on: true }] });
  assert.equal(set.ok, true);
  assert.equal(set.writes, 0);
  assert.equal(Store.load(root).items.ahu_1.optimization, true);
  assert.equal((await adminAction(session, 'scope', { op: 'set', changes: [{ id: 'ahu_1', cls: 'nope', on: true }] })).code, 'bad_scope');
});

/** Scenario zones from the binding, with the site's scope applied. */
function scenarioFor(scope) {
  const a = bindAirside(records, { scope }).ahus[0];
  return { a, r: Scenario.run({ zones: a.zones.map((z) => ({ id: z.id, maxLs: 152.7, minLs: 30.5, inScope: z.inScope })), ahuInScope: a.inScope }) };
}
const reqZones = (r) => new Set(r.series.flatMap((p) => p.zones.filter((z) => z.p + z.c > 0).map((z) => z.id)));
const maxReq = (r) => Math.max(...r.series.map((p) => p.reqP + p.reqC));

test('trim and respond with 0 zones enabled: air handler in scope, no requests, duct static trims to SPmin', () => {
  const { a, r } = scenarioFor(Scope.setFlags(Scope.emptyScope(), on([ahuId])));
  assert.equal(a.coverage.inScope, 0);
  assert.equal(r.inScope, 0);
  assert.equal(maxReq(r), 0);
  const occupied = r.series.filter((p) => p.fanOn && p.t > 7);
  assert.ok(occupied.every((p) => p.dspSp === Scenario.CONFIG.dsp.SPmin));
});

test('trim and respond with 1 and 2 zones enabled: requests come only from those zones', () => {
  for (const n of [1, 2]) {
    const picked = zoneIds.slice(0, n);
    const { a, r } = scenarioFor(Scope.setFlags(Scope.emptyScope(), on([ahuId, ...picked])));
    assert.equal(a.coverage.inScope, n);
    assert.equal(r.inScope, n);
    for (const id of reqZones(r)) assert.ok(picked.includes(id), `${id} is not enabled`);
    assert.ok(maxReq(r) <= n * 3 * 2, 'each zone sends at most 3 pressure and 3 cooling requests');
  }
});

test('trim and respond with all zones enabled matches the ungated run; with the air handler off nothing runs', () => {
  const all = Scope.setFlags(Scope.emptyScope(), on([ahuId, ...zoneIds]));
  const { a, r } = scenarioFor(all);
  assert.equal(a.coverage.inScope, zoneIds.length);
  const ref = Scenario.run({ zones: zoneIds.map((id) => ({ id, maxLs: 152.7, minLs: 30.5, inScope: true })), ahuInScope: true });
  assert.deepEqual(r.series.map((p) => [p.reqP, p.dspSp]), ref.series.map((p) => [p.reqP, p.dspSp]));
  assert.ok(maxReq(r) > 0);
  const off = scenarioFor(Scope.setFlags(Scope.emptyScope(), on(zoneIds)));
  assert.equal(off.a.inScope, false);
  assert.equal(off.r.skipped, 'ahu_not_in_scope');
  assert.equal(off.r.series.length, 0);
});

test('applyToConfig: flags the page stores under the data-model id (ref) apply to the snake-case config id', () => {
  const config = {
    equipment: [
      { id: 'rtu_1', ref: 'nfft-sim-rtu-1', type: 'ahu', points: {}, serves: ['vav_1_01', 'vav_1_02'] },
      { id: 'vav_1_01', ref: 'nfft-sim-vav-1-01', type: 'vav', points: {} },
      { id: 'vav_1_02', ref: 'nfft-sim-vav-1-02', type: 'vav', points: {} },
    ],
  };
  let scope = Scope.emptyScope();
  scope = Scope.setFlags(scope, [{ id: 'nfft-sim-rtu-1', cls: 'optimization', on: true }, { id: 'nfft-sim-vav-1-02', cls: 'optimization', on: true }]);
  const r = Scope.applyToConfig(config, scope, 'optimization');
  assert.deepEqual(r.kept.sort(), ['rtu_1', 'vav_1_02']);
  assert.deepEqual(r.config.equipment.find((e) => e.id === 'rtu_1').serves, ['vav_1_02']);
  // With a ref only the ref's flags count (the page is what the hooks act on); no ref uses the config id.
  scope = Scope.setFlags(scope, [{ id: 'rtu_1', cls: 'optimization', on: true }, { id: 'nfft-sim-rtu-1', cls: 'optimization', on: false }]);
  assert.equal(Scope.applyToConfig(config, scope, 'optimization').config, null);
  const noRef = { equipment: [{ id: 'rtu_1', type: 'ahu', points: {} }] };
  assert.deepEqual(Scope.applyToConfig(noRef, scope, 'optimization').kept, ['rtu_1']);
});
