import assert from 'node:assert/strict';
import test from 'node:test';
import { planReleaseProbe } from '../scripts/lib/boptest-release-probe.mjs';

test('release probe chooses a distinct interior target inside each effective command range', () => {
  const held = { 'bop:ahu.dsp': 400, 'bop:ahu.sat': 15 };
  const byUuid = new Map([
    ['bop:ahu.dsp', { eq: 'ahu', role: 'dsp', point: { write: 'dp_u', model_unit: 'Pa' } }],
    ['bop:ahu.sat', { eq: 'ahu', role: 'sat', point: { write: 'sat_u', model_unit: 'degC' } }],
  ]);
  const outputLimits = { 'ahu.dsp': { used: [50, 400] }, 'ahu.sat': { used: [12, 18] } };
  const { plan, skipped } = planReleaseProbe(held, byUuid, outputLimits);
  assert.equal(skipped.length, 0);
  assert.equal(plan.length, 2);
  for (const item of plan) {
    assert.ok(item.target > item.low && item.target < item.high);
    assert.notEqual(item.target, item.current);
  }
  assert.equal(plan.find((item) => item.uuid.endsWith('.dsp')).target, 190);
  assert.equal(plan.find((item) => item.uuid.endsWith('.sat')).target, 14.4);
});

test('release probe declines a setpoint with no distinct interior value', () => {
  const { plan, skipped } = planReleaseProbe(
    { 'bop:ahu.sp': 1 },
    new Map([['bop:ahu.sp', { eq: 'ahu', role: 'sp', point: { write: 'sp_u' } }]]),
    { 'ahu.sp': { used: [1, 1] } },
  );
  assert.deepEqual(plan, []);
  assert.equal(skipped[0].reason, 'no distinct interior setpoint is available');
});
