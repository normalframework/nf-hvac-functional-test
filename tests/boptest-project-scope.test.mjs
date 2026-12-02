import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OV = require('../static/overview-model.js');
const sim = require('../hooks/lib/sim/sim.js');
const { boptestCatalog } = require('../hooks/lib/sim/boptest_catalog.js');
const model = require('../sim-device/boptest/models/boptest_multizone_office_simple_air.json');
const map = require('../sim-device/boptest/office_map_simple_air.json');

function rowsFromCatalog(cat, bindingId, engineValue = 4, latestTs = '2026-12-02T18:00:00Z') {
  const projectAttrs = bindingId ? { nfftSimBindingId: bindingId, nfftSimIdentityStatus: 'configured_unverified' } : {};
  return [
    { pointType: 'SITE', name: cat.site.dis, attrs: { id: cat.site.id, dis: cat.site.dis, markers: cat.site.markers, ...projectAttrs } },
    ...cat.equipment.map((e) => ({ pointType: 'EQUIPMENT', name: e.dis, attrs: { id: e.id, dis: e.dis, markers: e.markers, siteRef: e.siteRef, ...(e.airRef ? { airRef: e.airRef } : {}), ...(e.floor ? { floor: e.floor } : {}), ...projectAttrs } })),
    ...cat.points.map((p) => ({
      pointType: 'POINT', name: p.name,
      attrs: { id: p.sourceId, dis: p.dis, markers: p.markers, siteRef: p.siteRef, equipRef: p.equipRef, ...(p.unit ? { unit: p.unit } : {}), ...projectAttrs },
      latestValue: p.sourceId.endsWith('.sim-engine') ? { value: engineValue } : p.initial,
      latestTs: p.sourceId.endsWith('.sim-engine') ? latestTs : latestTs,
    })),
  ];
}

test('BOPTEST view filters a mixed legacy 36-zone model to the tagged five-zone project without mutating legacy rows', () => {
  const legacyCatalog = sim.catalog(undefined, { layout: 'office' });
  const legacyRows = rowsFromCatalog(legacyCatalog, null, 4, '2026-12-01T18:00:00Z');
  const projectCatalog = boptestCatalog({ model, map });
  const projectRows = rowsFromCatalog(projectCatalog, projectCatalog.simMetadata.binding_id);
  const localNamespaceRow = { pointType: 'EQUIPMENT', name: 'nfft-sim.local-ahu', attrs: { id: 'nfft-sim.local-ahu', dis: 'Local namespace AHU', markers: 'equip,ahu,rtu' } };
  const originalLegacyIds = legacyRows.filter((r) => r.pointType === 'EQUIPMENT').map((r) => r.attrs.id);
  const mixed = [...legacyRows, localNamespaceRow, ...projectRows];

  const result = OV.scopeBoptestRecords(mixed);
  const overview = OV.summarize(result.records, { source: 'sim' });

  assert.equal(result.status, 'scoped');
  assert.equal(result.bindingId, projectCatalog.simMetadata.binding_id);
  assert.equal(overview.counts.equipment, 6);
  assert.equal(overview.counts.vavs, 5);
  assert.equal(overview.counts.ahus, 1);
  assert.ok(!overview.vavs.some((v) => /vav-1-(0[6-9]|1[0-9])/.test(v.id)));
  assert.ok(overview.vavs.every((v) => v.design === null), 'BOPTEST cards do not inherit the office design nameplates');
  assert.ok(!overview.ahus.some((a) => a.id === 'nfft-sim.local-ahu'), 'dot-form local device names are not mistaken for BOPTEST records');
  assert.deepEqual(legacyRows.filter((r) => r.pointType === 'EQUIPMENT').map((r) => r.attrs.id), originalLegacyIds);
  assert.ok(mixed.some((r) => r.attrs && r.attrs.id === originalLegacyIds.at(-1)), 'out-of-scope legacy record remains in source data');
});

test('BOPTEST view fails closed when legacy records have no binding tag', () => {
  const legacy = rowsFromCatalog(sim.catalog(undefined, { layout: 'office' }), null, 4);
  const result = OV.scopeBoptestRecords(legacy);
  assert.equal(result.status, 'unscoped');
  assert.equal(result.records.some((r) => r.pointType === 'EQUIPMENT'), false);
  assert.ok(result.excluded > 0);
});

test('BOPTEST view does not mistake a fresh timestamp for explicit project selection', () => {
  const cat = boptestCatalog({ model, map });
  const previous = rowsFromCatalog(cat, 'sha256:previous-binding', 4, '2026-12-01T18:00:00Z');
  const active = rowsFromCatalog(cat, cat.simMetadata.binding_id, 4, '2026-12-02T18:00:00Z');
  const mixed = [...previous, ...active];
  const result = OV.scopeBoptestRecords(mixed);
  assert.equal(result.status, 'ambiguous', 'freshness does not choose an operator-selected project');
  assert.equal(result.records.some((r) => r.pointType === 'EQUIPMENT'), false);
  const explicit = OV.scopeBoptestRecords(mixed, cat.simMetadata.binding_id);
  assert.equal(explicit.status, 'scoped');
  assert.equal(explicit.bindingId, cat.simMetadata.binding_id);
  assert.equal(OV.summarize(explicit.records, { source: 'sim' }).counts.vavs, 5);
});

test('BOPTEST view fails closed when multiple current bindings are ambiguous', () => {
  const cat = boptestCatalog({ model, map });
  const a = rowsFromCatalog(cat, 'sha256:binding-a');
  const b = rowsFromCatalog(cat, 'sha256:binding-b');
  const result = OV.scopeBoptestRecords([...a, ...b]);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.records.some((r) => r.pointType === 'EQUIPMENT'), false);
});
