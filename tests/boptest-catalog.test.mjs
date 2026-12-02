import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { boptestCatalog, validateBoptestProject } = require('../hooks/lib/sim/boptest_catalog.js');
const { loadBoptestCatalog } = require('../sim-device/boptest/catalog.js');
const sim = require('../hooks/lib/sim/sim.js');

const load = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

test('simple BOPTEST catalog exposes one AHU and five mapped VAVs with stable existing instances', () => {
  const modelPath = path.join(ROOT, 'sim-device/boptest/models/boptest_multizone_office_simple_air.json');
  const mapPath = path.join(ROOT, 'sim-device/boptest/office_map_simple_air.json');
  const cat = loadBoptestCatalog({ modelPath, mapPath });
  const base = sim.catalog(undefined, { layout: 'office' });
  assert.equal(cat.equipment.filter((e) => e.kind === 'ahu').length, 1);
  assert.equal(cat.equipment.filter((e) => e.kind === 'vav').length, 5);
  assert.equal(cat.equipment.length, 6);
  assert.equal(cat.site.dis, 'BOPTEST multizone_office_simple_air');
  assert.ok(!cat.equipment.some((e) => /vav-1-(0[6-9]|1[0-9])/.test(e.id)));
  for (const p of cat.points) {
    const oldIndex = base.points.findIndex((b) => b.sourceId === p.sourceId);
    if (oldIndex >= 0) assert.equal(p.instance, oldIndex + 1, p.sourceId);
  }
  assert.ok(cat.points.every((p) => p.initial === 0), 'no teaching-plant latestValue is copied into the BOPTEST catalog');
  assert.ok(cat.equipment.every((e) => !e.floor && !e.zoneGroup && !e.extra), 'no unrelated office floor/group/nameplate assumptions are inherited');
  assert.equal(cat.points.find((p) => p.sourceId === 'vav-1-01.zat').roleRef, 'zone_air_temperature');
  assert.equal(cat.simMetadata.model_id, load('sim-device/boptest/models/boptest_multizone_office_simple_air.json').model_id);
});

test('complex BOPTEST catalog exposes exactly its explicit three AHUs and fifteen served VAVs', () => {
  const modelPath = path.join(ROOT, 'sim-device/boptest/models/boptest_multizone_office_complex_air.json');
  const mapPath = path.join(ROOT, 'sim-device/boptest/office_map_complex_air.json');
  const model = load('sim-device/boptest/models/boptest_multizone_office_complex_air.json');
  const map = load('sim-device/boptest/office_map_complex_air.json');
  const cat = loadBoptestCatalog({ modelPath, mapPath });
  const base = sim.catalog(undefined, { layout: 'office' });
  assert.equal(cat.equipment.filter((e) => e.kind === 'ahu').length, 3);
  assert.equal(cat.equipment.filter((e) => e.kind === 'vav').length, 15);
  assert.equal(cat.equipment.length, 18);
  assert.equal(cat.site.dis, 'BOPTEST multizone_office_complex_air');
  assert.deepEqual(cat.equipment.filter((e) => e.kind === 'vav').map((e) => e.airRef).sort(), [
    ...Array(5).fill('nfft-sim-rtu-1'), ...Array(5).fill('nfft-sim-rtu-2'), ...Array(5).fill('nfft-sim-rtu-3'),
  ].sort());
  assert.ok(!cat.equipment.some((e) => /^nfft-sim-vav-[23]-/.test(e.id)));
  const modelTargets = new Set(Object.values(map.equipment).map((id) => `nfft-sim-${id}`));
  assert.ok(cat.points.every((p) => modelTargets.has(p.equipRef)));
  for (const p of cat.points) {
    const oldIndex = base.points.findIndex((b) => b.sourceId === p.sourceId);
    if (oldIndex >= 0) assert.equal(p.instance, oldIndex + 1, p.sourceId);
    else assert.ok(p.instance > base.points.length, `new ${p.sourceId} appended after existing object range`);
  }
  assert.equal(cat.points.find((p) => p.sourceId === 'rtu-1.sf-speed').roleRef, 'supply_fan_speed_command');
  assert.equal(cat.points.find((p) => p.sourceId === 'vav-1-01.rh-cmd').roleRef, 'terminal_unit_heating_valve_position_command');
  assert.equal(cat.points.find((p) => p.sourceId === 'rtu-2.sf-power').unit, 'kW');
  assert.deepEqual(cat.simMetadata.physics_stack, model.physics_stack);
  assert.equal(cat.simMetadata.identity_status, 'configured_unverified');
});

test('BOPTEST catalog rejects missing explicit equipment or role mappings instead of inferring by names', () => {
  const model = load('sim-device/boptest/models/boptest_multizone_office_simple_air.json');
  const map = load('sim-device/boptest/office_map_simple_air.json');
  delete map.equipment.vav_cor;
  assert.throws(() => boptestCatalog({ model, map }), /no explicit target for vav_cor/);
  const complex = load('sim-device/boptest/models/boptest_multizone_office_complex_air.json');
  const complexMap = load('sim-device/boptest/office_map_complex_air.json');
  delete complexMap.equipment_templates.ahu;
  assert.throws(() => boptestCatalog({ model: complex, map: complexMap }), /no declared ahu equipment template/);
});

test('typed BOPTEST project JSON validates model/map fields and rejects unsafe or unknown keys', () => {
  const model = load('sim-device/boptest/models/boptest_multizone_office_simple_air.json');
  const map = load('sim-device/boptest/office_map_simple_air.json');
  assert.equal(validateBoptestProject({ schema: 'nf-boptest-project/1', model, map }).ok, true);
  assert.equal(validateBoptestProject({ schema: 'nf-boptest-project/1', model, map, ignored: true }).ok, false);
  assert.equal(validateBoptestProject({ schema: 'nf-boptest-project/1', model, map: { ...map, role_suffix: { ...map.role_suffix, fake_role: 'dsp' } } }).ok, false);
  const bad = JSON.parse(JSON.stringify(map));
  Object.defineProperty(bad, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.equal(validateBoptestProject({ schema: 'nf-boptest-project/1', model, map: bad }).ok, false);
});

test('hook and device model AJV schemas remain identical', () => {
  assert.deepEqual(load('hooks/lib/sim/boptest_model.schema.json'), load('schema/sim-backend-model.schema.json'));
});

test('device tagging uses only an explicitly selected BOPTEST project catalog and labels identity unverified', async () => {
  const model = load('sim-device/boptest/models/boptest_multizone_office_simple_air.json');
  const map = load('sim-device/boptest/office_map_simple_air.json');
  const project = JSON.stringify({ schema: 'nf-boptest-project/1', model, map });
  const cat = boptestCatalog({ model, map });
  const points = cat.points.map((p) => ({
    uuid: sim.stableUuid(`device:${p.name}`), name: p.name,
    attrs: { device_prop_object_name: sim.SIM_DEVICE_NAME, instance: String(p.instance), type: p.objectType },
  }));
  const posts = [];
  const http = {
    async get() { return { variables: [] }; },
    async post(url, body) {
      posts.push([url, body]);
      if (url === '/api/v1/point/query') return { points: points.slice(body.page_offset, body.page_offset + body.page_size) };
      return {};
    },
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-catalog-'));
  const result = await sim.run({}, { http, stateRoot: root, options: {
    enableSimulator: true, simulatorConfirm: sim.CONFIRM_PHRASE, simulatorBackend: 'device', simulatorBoptestModel: project,
  } });
  assert.equal(result.points, cat.points.length);
  assert.equal(result.missing, 0);
  const tags = posts.find(([url]) => url === '/api/v1/point/points')[1].points;
  const equipmentTags = tags.filter((row) => row.pointType === 'EQUIPMENT');
  assert.equal(equipmentTags.length, 6);
  assert.ok(!equipmentTags.some((row) => /^vav-1-(0[6-9]|1[0-9])$/.test(row.attrs.id)));
  const bindingId = cat.simMetadata.binding_id;
  assert.match(bindingId, /^sha256:[0-9a-f]{64}$/);
  assert.ok(tags.filter((row) => row.pointType === 'SITE' || row.pointType === 'EQUIPMENT' || row.name).every((row) => row.attrs.nfftSimBindingId === bindingId));
  const engine = tags.find((row) => row.attrs.id === 'nfft-sim-rtu-1.sim-engine');
  assert.equal(engine.attrs.nfftSimModel, model.model_id);
  assert.equal(engine.attrs.nfftSimIdentityStatus, 'configured_unverified');
  assert.equal(engine.attrs.nfftSimEngineVersion, undefined);
  assert.equal(result.identity_status, 'configured_unverified');
  assert.equal(result.model_id, model.model_id);
  const simEngine = points.find((p) => p.name === 'nfft-sim.rtu-1.sim-engine');
  simEngine.latestValue = { value: 1 };
  posts.length = 0;
  await assert.rejects(sim.run({}, { http, stateRoot: root, options: {
    enableSimulator: true, simulatorConfirm: sim.CONFIRM_PHRASE, simulatorBackend: 'device', simulatorBoptestModel: project,
  } }), /device engine point reports 1, expected BOPTEST code 4/);
  assert.equal(posts.some(([url]) => url === '/api/v1/point/points'), false, 'a known non-BOPTEST device is not tagged with BOPTEST model identity');
});
