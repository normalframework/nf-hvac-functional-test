'use strict';

const { runOptimalStart } = require('./lib/apps/optimal-start/supervisor');
const { defaultStateRoot, nfBaseUrl, parseSiteConfig } = require('./lib/apps/functional-test/runtime');
const ScopeStore = require('./lib/core/scope_store');
const { NfClient } = require('./lib/core/client');

/**
 * Optimal start (LBNL CDL Buildings.Controls.OBC.Utilities.OptimalStart, compiled by obc into generated/obc), once a
 * minute. Does nothing to an air handler until the per-site scope enables it for optimization and
 * optimization.optimal_start in the site config names the occupancy schedule and allow-lists its start output; dry
 * run unless the site config says otherwise. See apps/optimal-start/README.md.
 * NF scheduled hooks receive app options as ctx.config (flat scalars or {boolean|string|number} wrappers).
 * @param {any} ctx
 */
async function onTick(ctx) {
  const sdk = ctx && ctx.sdk ? ctx.sdk : (ctx || {});
  const options = Object.assign({}, sdk.options || {}, (ctx && ctx.options) || {}, sdk.config || {}, (ctx && ctx.config) || {});
  const root = defaultStateRoot();
  let config = null;
  try {
    config = parseSiteConfig({ options, stateRoot: root });
  } catch {
    config = null;
  }
  const client = new NfClient({ baseUrl: nfBaseUrl({ options }), sleep: async () => {} });
  /** @type {number | null} */
  let servicePriority = null;
  try {
    servicePriority = await client.readCommandPriority();
  } catch {
    servicePriority = null;
  }
  const status = await runOptimalStart({ client, root, config, scope: ScopeStore.load(root), nowMs: Date.now(), servicePriority });
  return {
    ok: true,
    schedule: status.schedule,
    ahus: status.ahus.map((a) => ({ id: a.id, action: a.action, reason: a.reason, occupied: a.occupied, tNexOcc: a.tNexOcc, optOn: a.optOn, tOpt: a.tOpt })),
  };
}

module.exports = onTick;
