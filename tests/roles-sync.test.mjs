import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { haystackProjection } = require('../hooks/lib/core/model/vocabulary');
const {
  assertDocMatchesPin,
  assertPinReady,
  assertSameRoleNames,
  diffRoleNames,
  readOpenfddPin,
  roleNames,
  upstreamUrls,
} = require('../hooks/lib/core/roles_sync');

const code = (name) => (error) => /** @type {any} */ (error).code === name;

test('the roles pin is the Open-FDD v5.0.22 release tag and the commit it points at', () => {
  const pin = readOpenfddPin();
  assert.equal(assertPinReady(pin), pin);
  assert.equal(pin.pinned_to_tag, true);
  assert.equal(pin.upstream.repo, 'bbartling/open-fdd');
  assert.equal(pin.upstream.path, 'roles/openfdd-roles.json');
  assert.equal(pin.upstream.ref, 'v5.0.22');
  assert.equal(pin.upstream.commit, '634b2dc648f1fecfb53aeff19567e8eb0a146a76');
  assert.equal(pin.openfdd_release, '5.0.22');
  assert.equal(pin.version, '1.1.0-draft.1');
  assert.equal(pin.source, 'https://github.com/bbartling/open-fdd/blob/v5.0.22/roles/openfdd-roles.json');
  const bytes = fs.readFileSync(pin.path);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pin.sha256);
  const doc = JSON.parse(bytes.toString('utf8'));
  assert.equal(assertDocMatchesPin(pin, doc), doc);
  assert.equal(doc.status, 'draft');
  assert.deepEqual(upstreamUrls(pin), [
    'https://raw.githubusercontent.com/bbartling/open-fdd/v5.0.22/roles/openfdd-roles.json',
    'https://raw.githubusercontent.com/bbartling/open-fdd/634b2dc648f1fecfb53aeff19567e8eb0a146a76/roles/openfdd-roles.json',
  ]);
});

test('a pin that is not a release tag plus its commit is refused', () => {
  const pin = readOpenfddPin();
  assert.throws(() => assertPinReady(null), code('pin_shape'));
  assert.throws(() => assertPinReady({ ...pin, pinned_to_tag: false }), code('pin_not_tagged'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, repo: 'someone/fork' } }), code('pin_upstream'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, path: 'roles/other.json' } }), code('pin_upstream'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, ref: 'master' } }), code('pin_not_a_tag'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, ref: pin.upstream.commit } }), code('pin_not_a_tag'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, commit: 'v5.0.22' } }), code('pin_not_a_commit'));
  assert.throws(() => assertPinReady({ ...pin, upstream: { ...pin.upstream, commit: pin.upstream.commit.slice(0, 7) } }), code('pin_not_a_commit'));
  assert.throws(() => assertPinReady({ ...pin, sha256: 'c36ff0ed' }), code('pin_hash'));
  assert.throws(() => assertPinReady({ ...pin, version: '' }), code('pin_shape'));
  assert.throws(() => assertPinReady({ ...pin, openfdd_release: '5.0.21' }), code('pin_release'));
});

test('a roles file whose version or release differs from the pin is refused', () => {
  const pin = readOpenfddPin();
  const doc = JSON.parse(fs.readFileSync(pin.path, 'utf8'));
  assert.throws(() => assertDocMatchesPin(pin, { ...doc, version: '1.2.0' }), code('pin_version'));
  assert.throws(() => assertDocMatchesPin(pin, { ...doc, openfdd_release: '5.0.23' }), code('pin_release'));
  assert.throws(() => assertDocMatchesPin(pin, null), code('pin_version'));
});

test('role name drift fails the sync check', () => {
  const names = roleNames({ roles: [{ role: 'discharge_air_temperature' }, { role: 'supply_fan_command' }, { role: 1 }] });
  assert.deepEqual(names, ['discharge_air_temperature', 'supply_fan_command']);
  assert.deepEqual(diffRoleNames(names, names), { missing: [], extra: [] });
  const drifted = diffRoleNames(['supply_fan_command'], ['supply_fan_command', 'zone_air_temperature']);
  assert.deepEqual(drifted.missing, ['zone_air_temperature']);
  assert.deepEqual(diffRoleNames(['extra_role'], []).extra, ['extra_role']);
  assert.throws(() => assertSameRoleNames(['a'], ['a', 'b']), code('role_name_drift'));
  assert.throws(() => assertSameRoleNames(['a', 'a'], ['a']), code('role_name_drift'));
  assert.deepEqual(assertSameRoleNames(['b', 'a'], ['a', 'b']), { missing: [], extra: [] });
});

test('a pin file can be read from an explicit path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-'));
  const file = path.join(dir, 'pin.json');
  const pin = readOpenfddPin();
  fs.writeFileSync(file, JSON.stringify(pin));
  assert.equal(readOpenfddPin(file).sha256, pin.sha256);
});

test('the shipped Haystack map role names match the vocabulary projection', () => {
  const file = JSON.parse(fs.readFileSync('schema/haystack-role-map.json', 'utf8'));
  const live = haystackProjection();
  assert.deepEqual(file.roles.map((entry) => entry.role), live.roles.map((entry) => entry.role));
  assert.deepEqual(file.roles, live.roles);
});
