/**
 * Validate persisted BOPTEST state before treating the sim-device as an observed BOPTEST engine.
 * A leftover, partial, or in-flight JSON file is not evidence of a ready session.
 * @param {any} value
 */
export function readReadyBoptestSession(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obs = value.last_observation;
  if (value.phase !== 'ready'
      || typeof value.testid !== 'string' || value.testid.length === 0
      || typeof value.model_id !== 'string' || value.model_id.length === 0
      || typeof value.server_version !== 'string' || value.server_version.length === 0
      || typeof value.label !== 'string' || !/\bBOPTEST\b/i.test(value.label)
      || !Number.isInteger(value.seq) || value.seq < 1
      || !Number.isFinite(value.sim_time) || value.sim_time < 0
      || !Number.isFinite(value.wall_ms) || value.wall_ms < 0
      || !Object.hasOwn(value, 'held') || !value.held || typeof value.held !== 'object' || Array.isArray(value.held)
      || !obs || typeof obs !== 'object'
      || obs.seq !== value.seq || obs.sim_time !== value.sim_time
      || !Array.isArray(obs.values)) return null;
  return {
    engine: 4,
    label: value.label,
    model_id: value.model_id,
    server_version: value.server_version,
    sim_time: value.sim_time,
    seq: value.seq,
    testid: value.testid,
    held: value.held,
    wall_ms: value.wall_ms,
  };
}

/**
 * Require a coherent advance in the same BOPTEST session before claiming observed plant activity.
 * @param {ReturnType<typeof readReadyBoptestSession>} previous
 * @param {ReturnType<typeof readReadyBoptestSession>} current
 */
export function observedBoptestAdvance(previous, current) {
  return Boolean(previous && current
    && previous.testid === current.testid
    && previous.model_id === current.model_id
    && previous.server_version === current.server_version
    && current.seq > previous.seq
    && Math.abs((current.sim_time - previous.sim_time) - 60 * (current.seq - previous.seq)) <= 1e-3);
}
