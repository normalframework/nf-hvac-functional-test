import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../hooks/lib/core/supervisory.js');

test('optimization priority defaults to 13 and must sit numerically above the functional-test priority', () => {
  assert.deepEqual(S.optimizationPriority(undefined), { ok: true, priority: 13 });
  assert.equal(S.optimizationPriority(8, 8).ok, false);
  assert.equal(S.optimizationPriority(2).ok, false);
  assert.equal(S.optimizationPriority(16, 12).ok, true);
  assert.equal(/** @type {any} */ (S.optimizationPriority(10, 12)).code, 'priority_not_below_functional_test');
});

test('watchdog: missing, bad status, unknown age or old inputs are stale', () => {
  const now = 1000000;
  const w = S.watchdog({ nowMs: now, maxAgeMs: 300000, inputs: [
    { name: 'a', value: 1, ts: now - 1000 },
    { name: 'b', value: null, ts: now },
    { name: 'c', value: 1, status: 'fault', ts: now },
    { name: 'd', value: 1, ts: now - 400000 },
    { name: 'e', value: 1, ts: null },
  ] });
  assert.deepEqual(w.stale, ['b', 'c', 'd', 'e']);
  assert.equal(S.watchdog({ nowMs: now, maxAgeMs: 1, inputs: [{ name: 'a', value: 2 }] }).fresh, true);
});

test('lock: a functional test pre-empts an optimization; an optimization cannot take a functional test lock', () => {
  const lock = S.createSupervisoryLock();
  assert.equal(lock.acquire('ahu-1', 'optimization', 'tr').granted, true);
  assert.deepEqual(lock.acquire('ahu-1', 'functional_test', 'run-1'), { granted: true, preempted: 'tr' });
  assert.equal(lock.acquire('ahu-1', 'optimization', 'tr').granted, false);
  lock.release('ahu-1', 'run-1');
  assert.equal(lock.holder('ahu-1'), null);
});

test('decideWrite clamps fresh values and relinquishes on stale inputs or a lost lock', () => {
  assert.deepEqual(S.decideWrite({ holds: true, fresh: true, value: 600, limits: { min: 100, max: 450 }, priority: 13 }), { action: 'write', value: 450, priority: 13, clamped: true });
  assert.equal(S.decideWrite({ holds: true, fresh: false, value: 200, limits: { min: 0, max: 1 }, priority: 13 }).action, 'relinquish');
  assert.equal(S.decideWrite({ holds: false, fresh: true, value: 200, limits: { min: 0, max: 500 }, priority: 13 }).action, 'relinquish');
  assert.equal(S.decideWrite({ holds: true, fresh: true, value: NaN, limits: { min: 0, max: 500 }, priority: 13 }).action, 'relinquish');
});
