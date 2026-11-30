// App catalog (apps/catalog.json): one row per app folder, scope entries default OFF, roles from the vendored Open-FDD
// file, known EnergyPlus bundles, and docs/CDL_COVERAGE.md in step with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = require('../apps/catalog.json');
const Scope = require('../hooks/lib/core/scope.js');
const roles = new Set(require('../vendor/roles/openfdd-roles.json').roles.map((r) => r.role));

const OBC = new Set(['generated', 'translated', 'translated_dropped_loop', 'not_in_obc_cxf', 'not_in_buildings_master', 'unknown']);
const STATUS = new Set(['implemented', 'reference', 'placeholder']);
const BUNDLES = new Set(['acme_office_cz6a', 'ashrae901_large_office_chw']);
const MARKERS = ['chilledWaterPlant', 'hotWaterPlant', 'plant', 'chiller', 'boiler', 'coolingTower', 'pump', 'ahu', 'heatPump',
  'radiantEquip', 'vav', 'dualDuct', 'fcu', 'zone', 'equip'];
const KINDS = new Set(MARKERS.map((m) => Scope.kindOfMarkers([m])));

test('every app folder has one catalog row and a README with its status', () => {
  const folders = fs.readdirSync(path.join(root, 'apps'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const ids = catalog.apps.map((a) => a.id);
  assert.deepEqual([...ids].sort(), folders);
  assert.equal(new Set(ids).size, ids.length);
  for (const a of catalog.apps) {
    assert.ok(STATUS.has(a.status), a.id);
    const readme = fs.readFileSync(path.join(root, 'apps', a.id, 'README.md'), 'utf8');
    if (a.status === 'placeholder') assert.match(readme, /Status: placeholder/, a.id);
    for (const c of a.cdl) assert.ok(readme.includes(c.class), `${a.id} README names ${c.class}`);
  }
});

test('scope entries default OFF and use kinds the scope tree builds', () => {
  for (const a of catalog.apps) {
    assert.equal(a.scope.default, false, a.id);
    assert.ok(a.scope.kinds.length > 0, a.id);
    for (const k of a.scope.kinds) assert.ok(KINDS.has(k), `${a.id}: kind ${k}`);
    for (const c of a.scope.classes) assert.ok(Scope.CLASSES.includes(c), `${a.id}: class ${c}`);
  }
  const tree = Scope.buildTree([
    { id: 'hp-1', kind: Scope.kindOfMarkers(['equip', 'heatPump']), parent: null },
    { id: 'rad-1', kind: Scope.kindOfMarkers(['equip', 'radiantEquip']), parent: null },
    { id: 'dd-1', kind: Scope.kindOfMarkers(['equip', 'dualDuct']), parent: null },
  ]);
  assert.deepEqual([...tree.nodes.values()].map((n) => n.kind), ['heat_pump', 'radiant', 'zone']);
  const s = Scope.emptyScope();
  for (const id of tree.nodes.keys()) for (const c of Scope.CLASSES) assert.equal(Scope.isEnabled(s, tree, id, c), false);
});

test('CDL rows, roles and EnergyPlus bundles are known values', () => {
  for (const a of catalog.apps) {
    for (const c of a.cdl) {
      assert.match(c.class, /^Buildings\.[A-Za-z0-9_.]+$/, a.id);
      assert.ok(OBC.has(c.obc), `${a.id}: ${c.obc}`);
    }
    for (const r of a.roles.required) assert.ok(roles.has(r), `${a.id}: role ${r} is not in the vendored file`);
    for (const b of a.eplus.bundles) assert.ok(BUNDLES.has(b), `${a.id}: bundle ${b}`);
  }
});

test('every class marked generated is a root of the vendored obc output', () => {
  const manifest = require('../generated/obc/MANIFEST.json');
  const roots = new Set(manifest.roots.map((/** @type {string} */ r) => r.replace(/\.js$/, '').split('/').join('.')));
  assert.ok(catalog.references.obc_fix.includes(manifest.source.commit));
  for (const a of catalog.apps) {
    for (const c of a.cdl) if (c.obc === 'generated') assert.ok(roots.has(c.class), `${a.id}: ${c.class}`);
  }
});

test('docs/CDL_COVERAGE.md lists every app and credits obc and gl36-demo', () => {
  const doc = fs.readFileSync(path.join(root, 'docs', 'CDL_COVERAGE.md'), 'utf8');
  for (const a of catalog.apps) assert.ok(doc.includes(`[${a.id}](../apps/${a.id}/)`), a.id);
  assert.ok(doc.includes('https://github.com/normalframework/obc'));
  assert.ok(doc.includes('https://github.com/normalframework/gl36-demo'));
  assert.ok(doc.includes('Stephen Dawson-Haggerty'));
});
