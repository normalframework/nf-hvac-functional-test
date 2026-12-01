'use strict';

const { runChillerPlantReset } = require('./lib/apps/chiller-plant/reset_supervisor');
const { defaultStateRoot, nfBaseUrl, parseSiteConfig } = require('./lib/apps/functional-test/runtime');
const ScopeStore = require('./lib/core/scope_store');
const { NfClient } = require('./lib/core/client');

/**
 * Chilled water plant reset (LBNL CDL Guideline 36 PlantRequests, ChilledWaterPlantReset and ChilledWaterSupply,
 * compiled by obc into generated/obc), once a minute. Does nothing to a plant until the per-site scope enables it for
 * optimization and optimization.chiller_plant_reset in the site config allow-lists its setpoint output; dry run unless
 * the site config says otherwise. See apps/chiller-plant/README.md.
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
  const status = await runChillerPlantReset({ client, root, config, scope: ScopeStore.load(root), nowMs: Date.now(), servicePriority });
  return {
    ok: true,
    plants: status.plants.map((p) => ({ id: p.id, action: p.action, reason: p.reason, requests: p.requests, setpoints: p.setpoints })),
  };
}

module.exports = onTick;