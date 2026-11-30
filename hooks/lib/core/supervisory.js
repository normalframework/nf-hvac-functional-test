'use strict';
/**
 * Supervisory (optimization) write policy shared by every optimization app. See docs/SAFETY_CLASSES.md.
 *
 * - Priority: an optimization writes at a lower BACnet priority (numerically higher) than any functional test.
 * - Clamps: every output is clamped to its configured limits before it is written.
 * - Stale-data watchdog: a missing, bad or old required input makes the sequence relinquish its slot so the BAS's own
 *   value applies again. It never holds a last value.
 * - Supervisory lock: one holder per equipment; a functional test pre-empts an optimization.
 *
 * Pure functions plus one small in-memory lock; the caller persists lock state if it needs to survive a restart.
 */

const DEFAULT_OPTIMIZATION_PRIORITY = 13;
const MIN_PRIORITY = 3;
const MAX_PRIORITY = 16;
const BAD = new Set(['null', 'fault', 'down', 'disabled', 'stale']);

/**
 * @param {number | undefined} requested optimization priority from the config
 * @param {number} [functionalTestPriority] the site's functional-test priority (default 8)
 * @returns {{ ok: true, priority: number } | { ok: false, code: string, message: string }}
 */
function optimizationPriority(requested, functionalTestPriority) {
  const ft = Number.isInteger(functionalTestPriority) ? /** @type {number} */ (functionalTestPriority) : 8;
  const p = requested === undefined ? DEFAULT_OPTIMIZATION_PRIORITY : requested;
  if (!Number.isInteger(p) || p < MIN_PRIORITY || p > MAX_PRIORITY) {
    return { ok: false, code: 'priority_out_of_range', message: `Optimization priority must be an integer ${MIN_PRIORITY} to ${MAX_PRIORITY}.` };
  }
  if (p <= ft) {
    return { ok: false, code: 'priority_not_below_functional_test', message: `Optimization priority ${p} must be numerically above the functional-test priority ${ft}.` };
  }
  return { ok: true, priority: p };
}

/**
 * @param {number} value
 * @param {{ min: number, max: number }} limits
 */
function clampOutput(value, limits) {
  if (!Number.isFinite(value)) return { value: null, clamped: false, valid: false };
  const v = Math.max(limits.min, Math.min(limits.max, value));
  return { value: v, clamped: v !== value, valid: true };
}

/**
 * @param {{ inputs: Array<{ name: string, value: any, status?: string, ts?: number | null }>, nowMs: number, maxAgeMs: number }} o
 */
function watchdog(o) {
  /** @type {string[]} */
  const stale = [];
  for (const i of o.inputs) {
    const bad = i.value === null || i.value === undefined || (typeof i.value === 'number' && !Number.isFinite(i.value)) || BAD.has(i.status || 'ok');
    const old = typeof i.ts === 'number' && o.nowMs - i.ts > o.maxAgeMs;
    const unknownAge = i.ts === null;
    if (bad || old || unknownAge) stale.push(i.name);
  }
  return { fresh: stale.length === 0, stale };
}

/** In-memory supervisory lock: one holder per equipment id. */
function createSupervisoryLock() {
  /** @type {Map<string, { owner: 'functional_test' | 'optimization', by: string }>} */
  const held = new Map();
  return {
    /**
     * @param {string} equipmentId
     * @param {'functional_test' | 'optimization'} owner
     * @param {string} by app or run id
     */
    acquire(equipmentId, owner, by) {
      const cur = held.get(equipmentId);
      if (!cur || cur.by === by) { held.set(equipmentId, { owner, by }); return { granted: true, preempted: null }; }
      if (owner === 'functional_test' && cur.owner === 'optimization') {
        held.set(equipmentId, { owner, by });
        return { granted: true, preempted: cur.by };
      }
      return { granted: false, preempted: null, heldBy: cur.by };
    },
    /** @param {string} equipmentId @param {string} by */
    release(equipmentId, by) {
      const cur = held.get(equipmentId);
      if (cur && cur.by === by) held.delete(equipmentId);
    },
    /** @param {string} equipmentId */
    holder: (equipmentId) => held.get(equipmentId) || null,
  };
}

/**
 * One supervisory write decision.
 * @param {{ holds: boolean, fresh: boolean, value: number, limits: { min: number, max: number }, priority: number }} o
 * @returns {{ action: 'write', value: number, priority: number, clamped: boolean } | { action: 'relinquish', priority: number, reason: string }}
 */
function decideWrite(o) {
  if (!o.holds) return { action: 'relinquish', priority: o.priority, reason: 'lock_not_held' };
  if (!o.fresh) return { action: 'relinquish', priority: o.priority, reason: 'stale_inputs' };
  const c = clampOutput(o.value, o.limits);
  if (!c.valid || c.value === null) return { action: 'relinquish', priority: o.priority, reason: 'invalid_output' };
  return { action: 'write', value: c.value, priority: o.priority, clamped: c.clamped };
}

module.exports = { DEFAULT_OPTIMIZATION_PRIORITY, optimizationPriority, clampOutput, watchdog, createSupervisoryLock, decideWrite };
