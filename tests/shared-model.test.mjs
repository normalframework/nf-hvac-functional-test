// Shared data model: Open-FDD's roles file is the one vocabulary, NF Haystack tags on NF points are the one
// live model. These tests prove the functional-test hooks (plan, PRECHECK reads, writes) and the graphic
// bind the same NF points to the same Open-FDD roles, and that the hook path never reads RDF.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { readOpenfddPin } = require('../hooks/lib/core/roles_sync');
const { haystackProjection, functionalRoles } = require('../hooks/lib/core/model/vocabulary');
const { loadHaystackModel, pointTags } = require('../hooks/lib/core/model/haystack');
const { loadRdfModel, loadRdfMap, loadHaystackMap, RdfInputDisabledError } = require('../hooks/lib/core/model');
const { parseTtl } = require('../hooks/lib/core/model/rdf');
const { listRoles } = require('../hooks/lib/core/roles');
const { buildPlan, REQUIRED_AHU_READS, RECIRC_WRITES, ECONOMIZER_WRITES } = require('../hooks/lib/apps/functional-test/airside/plan_airside');
const W = require('../hooks/lib/core/model/water_roles');
const B = require('../static/haystack-bind.js');
const vocab = require('../static/roles-223p.js');
const { build: buildRoles223p } = require('../scripts/build-roles-223p.js');

const PIN = readOpenfddPin();
const BYTES = fs.readFileSync(path.join(ROOT, PIN.path));
const DOC = JSON.parse(BYTES.toString('utf8'));
const BY_ROLE = new Map(DOC.roles.map((r) => [r.role, r]));
const NFFT = DOC.roles.filter((r) => r.consumers && r.consumers['nf-hvac-functional-test']);
const A = require('../hooks/lib/core/model/air_roles.js');
const WATER_IDS = new Set([...W.WATER_ROLES, ...A.AIR_ROLES].map((r) => r.role));
const WATER_GAPS = new Set(W.WATER_ROLES.filter((r) => !r.catalog).map((r) => r.role));
// Declared nfft gap roles (waterside and airside extensions): the graphic binder has no role for them.
const EXT_GAPS = new Set([...W.WATER_ROLES, ...A.AIR_ROLES].filter((r) => !r.catalog).map((r) => r.role));
const records = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, 'static', file), 'utf8'));

/** NF point records (model layer) -> the hooks' Haystack model, the same shape runtime.js builds. */
function hookModel(recs) {
  const equipment = recs.model.filter((r) => r.pointType === 'EQUIPMENT')
    .map((r) => ({ id: r.attrs.id, attrs: r.attrs, ahuRef: r.attrs.airRef || r.attrs.ahuRef }));
  const points = recs.points.map((p) => ({ uuid: p.uuid, attrs: p.attrs, equipRef: p.attrs.equipRef }));
  return loadHaystackModel({ equipment, points });
}

/** uuid -> { role, fallback } as the hooks bound it. */
function hookBindings(model) {
  const out = new Map();
  for (const e of model.equipment) for (const p of Object.values(e.points)) out.set(p.uuid, { role: p.role, fallback: Boolean(p.fallback), equip: e.id });
  return out;
}

/** The graphic's binder: the roles file's haystack.binding_rules, nothing local. */
function graphicRole(recs, point) {
  const parent = recs.model.find((r) => r.attrs.id === point.attrs.equipRef);
  const parentMarkers = parent ? String(parent.attrs.markers || '').split(',').map((s) => s.trim()).filter(Boolean) : [];
  return B.bindPoint({ markers: [...pointTags(point)], cls: point.attrs.class }, parentMarkers, vocab).role;
}

const markersOf = (entry) => [...(entry.haystack.markers || []), ...(entry.haystack.custom_markers || [])];

test('vendored roles file is Open-FDD v5.0.22 byte for byte, and the pin says so', () => {
  assert.equal(PIN.pinned_to_tag, true);
  assert.equal(PIN.upstream.ref, 'v5.0.22');
  assert.equal(crypto.createHash('sha256').update(BYTES).digest('hex'), 'c36ff0ed62b4c31401f509ff7fd7dc1fc626ec783ea3717d694ea37fdc89b7cc');
  assert.equal(PIN.sha256, 'c36ff0ed62b4c31401f509ff7fd7dc1fc626ec783ea3717d694ea37fdc89b7cc');
  assert.equal(DOC.openfdd_release, '5.0.22');
  assert.equal(DOC.version, PIN.version);
  assert.equal(fs.readFileSync(path.join(ROOT, 'static', 'roles-223p.js'), 'utf8'), buildRoles223p(), 'static/roles-223p.js is generated from the pinned file');
});

test('the v5.0.22 change (supply fan status forbids a chiller parent) reaches the graphic binder', () => {
  const fan = BY_ROLE.get('supply_fan_operating_status');
  assert.deepEqual([...fan.haystack.equip_forbid].sort(), ['boiler', 'chiller', 'coolingTower']);
  const generated = vocab.roles.find((r) => r.role === 'supply_fan_operating_status');
  assert.deepEqual(generated.haystack.equip_forbid, fan.haystack.equip_forbid);
  const markers = markersOf(fan);
  assert.equal(B.bindPoint({ markers }, ['equip', 'ahu'], vocab).role, 'supply_fan_operating_status');
  assert.notEqual(B.bindPoint({ markers }, ['equip', 'chiller'], vocab).role, 'supply_fan_operating_status');
});

test('every nfft role in the hooks is the roles file entry: markers, forbid, direction, unit, writable', () => {
  const projection = haystackProjection();
  const roles = new Map(functionalRoles().map((r) => [r.id, r]));
  const wire = (u) => (typeof u === 'string' && u.startsWith('unit:') ? u.slice(5) : null);
  assert.ok(NFFT.length >= 29, 'nfft consumes at least the 29 roles of v5.0.22');
  for (const entry of NFFT) {
    const consumer = entry.consumers['nf-hvac-functional-test'];
    const mapped = projection.roles.filter((m) => m.role === entry.role);
    assert.equal(mapped.length, 1, entry.role);
    assert.deepEqual(mapped[0].tags, markersOf(entry), `${entry.role} markers`);
    assert.deepEqual(mapped[0].forbid, entry.haystack.forbid || [], `${entry.role} forbid`);
    const role = roles.get(entry.role);
    assert.ok(role, entry.role);
    assert.equal(role.direction, consumer, `${entry.role} direction`);
    const u = wire(entry.unit);
    if (u) assert.equal(role.unit, u, `${entry.role} unit`);
    if (consumer === 'write' || consumer === 'readwrite') assert.equal(entry.writable, 'model', `${entry.role} is writable in the roles file`);
    else assert.equal(entry.writable, 'never', `${entry.role} is read-only in the roles file`);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'haystack-role-map.json'), 'utf8')), projection);
});

test('a roles file edit changes the projection, so the shipped map check fails on drift', () => {
  const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'haystack-role-map.json'), 'utf8'));
  const edited = structuredClone(DOC);
  edited.roles.find((r) => r.role === 'mixed_air_temperature').haystack.markers.push('extra');
  assert.notDeepEqual(haystackProjection(edited).roles, shipped.roles);
  const dropped = structuredClone(DOC);
  delete dropped.roles.find((r) => r.role === 'return_air_temperature').consumers['nf-hvac-functional-test'];
  assert.ok(!haystackProjection(dropped).roles.some((r) => r.role === 'return_air_temperature'));
});

test('nfft has no second role vocabulary: every role is the roles file\'s, or a declared waterside or airside gap', () => {
  const nfftIds = new Set(NFFT.map((r) => r.role));
  for (const role of listRoles()) {
    assert.ok(nfftIds.has(role.id) || WATER_IDS.has(role.id), `${role.id} is not in the roles file`);
  }
  for (const entry of haystackProjection().roles) {
    assert.ok(nfftIds.has(entry.role) || WATER_IDS.has(entry.role), `${entry.role} in the Haystack map is not in the roles file`);
  }
  const aliases = new Set(DOC.roles.flatMap((r) => r.aliases || []));
  for (const w of [...W.WATER_ROLES, ...A.AIR_ROLES]) {
    const entry = BY_ROLE.get(w.role);
    if (w.catalog) {
      assert.ok(entry, `${w.role} says catalog but is not in the roles file`);
      assert.deepEqual(w.tags, markersOf(entry), `${w.role} uses the roles file markers`);
      assert.equal(w.gap, null);
    } else {
      // When Open-FDD adds the role, this fails so nfft adopts the file's entry instead of its own.
      assert.equal(entry, undefined, `${w.role} is now in the roles file: drop the nfft extension`);
      assert.ok(!aliases.has(w.role), `${w.role} is an alias in the roles file`);
      assert.match(String(w.gap), /Open-FDD catalog/);
    }
  }
  for (const f of W.WATER_FALLBACKS) assert.ok(BY_ROLE.has(f.role), `fallback ${f.role} is a roles file role`);
  assert.deepEqual(W.waterGaps().map((g) => g.role).filter((r) => WATER_GAPS.has(r)).sort(), [...WATER_GAPS].sort());
});

test('plan roles are roles file roles: PRECHECK reads, recirc and economizer writes', () => {
  for (const role of REQUIRED_AHU_READS) {
    const entry = BY_ROLE.get(role);
    assert.ok(entry && entry.consumers['nf-hvac-functional-test'], role);
    assert.ok(['read', 'readwrite'].includes(entry.consumers['nf-hvac-functional-test']), role);
  }
  for (const item of [...RECIRC_WRITES, ...ECONOMIZER_WRITES, { role: 'test_operating_mode_command' }]) {
    const entry = BY_ROLE.get(item.role);
    assert.ok(entry, item.role);
    assert.ok(['write', 'readwrite'].includes(entry.consumers['nf-hvac-functional-test']), item.role);
    assert.equal(entry.writable, 'model', item.role);
  }
  assert.deepEqual(REQUIRED_AHU_READS, [
    'discharge_air_temperature', 'mixed_air_temperature', 'return_air_temperature',
    'outdoor_air_intake_temperature', 'discharge_air_static_pressure', 'supply_fan_operating_status',
  ]);
});

const RECIRC_CONFIG = {
  version: 1,
  equipment: [{ id: 'ahu-1', type: 'ahu' }],
  plan: { ahu_strategy: 'per_point', steps: [{ step_id: 'ahu.baseline', hold_minutes: 5 }, { step_id: 'ahu.recirc', hold_minutes: 20 }, { step_id: 'recovery', hold_minutes: 10 }] },
};
const recirc = (plan) => plan.steps.find((s) => s.step_id === 'ahu.recirc');

test('ahu.recirc reads and writes exactly the NF points whose Haystack tags bind those roles in the roles file', () => {
  const recs = records('demo-nf-records.json');
  const model = hookModel(recs);
  const plan = buildPlan(model, RECIRC_CONFIG);
  assert.equal(plan.ready, true);
  const step = recirc(plan);
  assert.equal(step.status, 'included');
  assert.deepEqual(step.writes.map((w) => [w.role, w.value]), RECIRC_WRITES.map((w) => [w.role, w.value]));
  const ahu = model.equipment.find((e) => e.id === 'ahu-1');
  for (const role of [...REQUIRED_AHU_READS, ...step.writes.map((w) => w.role)]) {
    const bound = ahu.points[role];
    assert.ok(bound, role);
    const rec = recs.points.find((p) => p.uuid === bound.uuid);
    assert.equal(rec.attrs.equipRef, 'ahu-1', role);
    assert.equal(graphicRole(recs, rec), role, `${role}: the graphic binds the same NF point`);
  }
  for (const w of step.writes) assert.equal(ahu.points[w.role].writable, true, `${w.role} carries the writable marker`);
});

test('ahu.recirc never guesses: a missing or duplicated required read skips the step with no writes', () => {
  const base = records('demo-nf-records.json');
  const ahu = hookModel(base).equipment.find((e) => e.id === 'ahu-1');
  for (const role of REQUIRED_AHU_READS) {
    const recs = structuredClone(base);
    const rec = recs.points.find((p) => p.uuid === ahu.points[role].uuid);
    rec.attrs.markers = 'point,his';
    const step = recirc(buildPlan(hookModel(recs), RECIRC_CONFIG));
    assert.equal(step.status, 'skipped', role);
    assert.equal(step.skip_reason, `role_unbound:${role}`);
    assert.deepEqual(step.writes, []);
  }
  const twice = structuredClone(base);
  const mat = twice.points.find((p) => p.uuid === ahu.points.mixed_air_temperature.uuid);
  twice.points.push({ ...structuredClone(mat), uuid: '00000000-0000-4000-8000-00000000abcd', attrs: { ...mat.attrs, id: 'ahu-1.mat-2' } });
  const model = hookModel(twice);
  assert.ok(model.ambiguous.some((a) => a.roles.includes('mixed_air_temperature')));
  const step = recirc(buildPlan(model, RECIRC_CONFIG));
  assert.equal(step.status, 'skipped');
  assert.equal(step.skip_reason, 'role_unbound:mixed_air_temperature');
});

test('the hook path refuses RDF and never loads a Turtle parser', () => {
  const ttl = '@prefix s223: <http://data.ashrae.org/standard223#> .\n<urn:a> a s223:AirHandlingUnit .\n';
  assert.throws(() => loadRdfModel(ttl, loadHaystackMap()), RdfInputDisabledError);
  assert.throws(() => parseTtl(ttl), RdfInputDisabledError);
  assert.throws(() => loadRdfMap(), RdfInputDisabledError);
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.js')) files.push(full);
    }
  };
  walk(path.join(ROOT, 'hooks'));
  assert.ok(files.length > 20);
  const forbidden = /require\(\s*['"][^'"]*(oxigraph|static\/|tags-223p|s223\.js|model-source|rdflib|n3)['"]/;
  for (const file of files) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), forbidden, path.relative(ROOT, file));
  }
});

test('demo site: the hooks and the graphic bind every NF point to the same Open-FDD role', () => {
  const recs = records('demo-nf-records.json');
  const hook = hookBindings(hookModel(recs));
  const nfftIds = new Set(haystackProjection().roles.map((r) => r.role));
  let compared = 0;
  for (const p of recs.points) {
    const g = graphicRole(recs, p);
    const h = hook.get(p.uuid);
    if (!h && !(g && nfftIds.has(g))) continue;
    compared += 1;
    if (h && EXT_GAPS.has(h.role)) continue;
    assert.equal(h ? h.role : null, g, p.attrs.id);
  }
  assert.ok(compared >= 60, `compared ${compared}`);
});

test('ACME 36-VAV sim: the two binders agree except where nfft declares an extension', () => {
  const recs = records('demo-acme.json');
  const hook = hookBindings(hookModel(recs));
  const nfftIds = new Set(haystackProjection().roles.map((r) => r.role));
  const allowed = [];
  let agreed = 0;
  for (const p of recs.points) {
    const g = graphicRole(recs, p);
    const h = hook.get(p.uuid);
    const hookRole = h ? h.role : null;
    const graphicNfft = g && nfftIds.has(g) ? g : null;
    if (hookRole === graphicNfft) {
      if (hookRole) agreed += 1;
      continue;
    }
    // Only a declared gap role (not in the roles file) or a declared fallback tag set may differ.
    assert.ok(h && (EXT_GAPS.has(h.role) || h.fallback), `${p.attrs.id}: hooks ${hookRole}, graphic ${g}`);
    // The graphic may still bind a generic roles-file role nfft does not consume (the sim's boiler enable reads
    // as operating_mode_command there); it never binds a different nfft role.
    assert.equal(graphicNfft, null, `${p.attrs.id}: the graphic bound nfft role ${g}`);
    allowed.push(h.role);
  }
  assert.ok(agreed >= 200, `agreed ${agreed}`);
  for (const role of new Set(allowed)) assert.ok(EXT_GAPS.has(role) || W.WATER_FALLBACKS.some((f) => f.role === role), role);
});
