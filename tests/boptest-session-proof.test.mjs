import test from 'node:test';
import assert from 'node:assert/strict';
import { observedBoptestAdvance, readReadyBoptestSession } from '../scripts/lib/boptest-session-proof.mjs';

function state(overrides = {}) {
  return {
    phase: 'ready', testid: 'test-123', model_id: 'single_zone_spawn_g36', server_version: '0.9.0',
    label: 'BOPTEST 60-s controls Â· single_zone_spawn_g36', seq: 4, sim_time: 240,
    wall_ms: 125, held: {},
    last_observation: { seq: 4, sim_time: 240, values: [] },
    ...overrides,
  };
}

test('session proof rejects arbitrary, incomplete and in-flight JSON state', () => {
  assert.equal(readReadyBoptestSession({ anything: true }), null);
  assert.equal(readReadyBoptestSession(state({ phase: 'advance_in_flight' })), null);
  assert.equal(readReadyBoptestSession(state({ last_observation: { seq: 3, sim_time: 180, values: [] } })), null);
  assert.equal(readReadyBoptestSession(state({ sim_time: Number.NaN })), null);
  assert.equal(readReadyBoptestSession(state({ wall_ms: -1 })), null);
  const withoutHeld = state();
  delete withoutHeld.held;
  assert.equal(readReadyBoptestSession(withoutHeld), null, 'missing held state must not be represented as verified idle');
});

test('session proof accepts only a coherent ready checkpoint with model and observation identity', () => {
  const got = readReadyBoptestSession(state());
  assert.equal(got?.engine, 4);
  assert.equal(got?.testid, 'test-123');
  assert.equal(got?.seq, 4);
  assert.equal(got?.sim_time, 240);
});

test('activity evidence requires sequence and simulation time to advance in the same session', () => {
  const a = readReadyBoptestSession(state());
  const b = readReadyBoptestSession(state({ seq: 5, sim_time: 300, last_observation: { seq: 5, sim_time: 300, values: [] } }));
  const restarted = readReadyBoptestSession(state({ testid: 'other', seq: 5, sim_time: 300, last_observation: { seq: 5, sim_time: 300, values: [] } }));
  const otherModel = readReadyBoptestSession(state({ model_id: 'different_model', seq: 5, sim_time: 300, last_observation: { seq: 5, sim_time: 300, values: [] } }));
  const otherServer = readReadyBoptestSession(state({ server_version: '0.9.1', seq: 5, sim_time: 300, last_observation: { seq: 5, sim_time: 300, values: [] } }));
  const noTimeAdvance = readReadyBoptestSession(state({ seq: 5, last_observation: { seq: 5, sim_time: 240, values: [] } }));
  const wrongCadence = readReadyBoptestSession(state({ seq: 6, sim_time: 420, last_observation: { seq: 6, sim_time: 420, values: [] } }));
  assert.equal(observedBoptestAdvance(a, b), true);
  assert.equal(observedBoptestAdvance(a, restarted), false);
  assert.equal(observedBoptestAdvance(a, otherModel), false);
  assert.equal(observedBoptestAdvance(a, otherServer), false);
  assert.equal(observedBoptestAdvance(a, noTimeAdvance), false);
  assert.equal(observedBoptestAdvance(a, wrongCadence), false, 'two sequence increments must advance exactly 120 simulated seconds');
  assert.equal(observedBoptestAdvance(a, null), false);
});
