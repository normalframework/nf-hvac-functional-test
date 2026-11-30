'use strict';

const { runAirside } = require('./lib/apps/airside-g36/supervisor');
const { engineOf } = require('./lib/apps/airside-g36/engines');
const { defaultStateRoot, nfBaseUrl, parseSiteConfig } = require('./lib/apps/functional-test/runtime');
const ScopeStore = require('./lib/core/scope_store');
const { NfClient } = require('./lib/core/client');

/**
 * Airside supervisory reset (Guideline 36 static pressure and supply air temperature trim and respond), once a
 * minute. Does nothing to an air handler until the per-site scope enables it for optimization and the site config
 * allow-lists its outputs; dry run unless the site config says otherwise. airsideEngine picks the engine: js (default,
 * the reference port) or cdl (the obc-generated LBNL sequences in generated/obc). See docs/AIRSIDE-RESETS.md.
 * NF scheduled hooks receive app options as ctx.config (flat scalars or {boolean|string|number} wrappers).
 * @param {any} ctx
 */
async function onTick(ctx) {
  const sdk = ctx && ctx.sdk ? ctx.sdk : (ctx || {});
  const options = Object.assign({}, sdk.options || {}, (ctx && ctx.options) || {}, sdk.config || {}, (ctx && ctx.config) || {});
  const root = defaultStateRoot();
  const engine = engineOf(options.airsideEngine);
  if (!engine) return { ok: false, code: 'unknown_engine' };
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
  const status = await runAirside({ client, root, config, scope: ScopeStore.load(root), engine, nowMs: Date.now(), servicePriority, periodS: 60 });
  return { ok: true, engine, ahus: status.ahus.map((a) => ({ id: a.id, action: a.action, reason: a.reason, setpoints: a.setpoints, requests: a.requests })) };
}

module.exports = onTick;
