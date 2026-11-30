'use strict';

/**
 * Model download (cosim-http/1.0): whether the service offers the model IDF, and the checks on what it returns. The
 * service advertises `model_download: true` in GET /v1/capabilities, describes a session's model at
 * GET /v1/sessions/{id}/model and serves the IDF text at GET /v1/models/{bundle}/idf with the EnergyPlus version and
 * the SHA-256 of the bytes. See docs/COSIM_CONTRACT.md.
 *
 * The helpers are pure. relayIdf() is the one I/O function: the admin hook uses it to fetch the IDF from the worker
 * for the page (the page cannot reach the worker: its CSP allows connect-src 'self' only). No ajv and no schema read,
 * so the admin hook can load it.
 */
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** @param {any} capabilities body of GET /v1/capabilities */
function modelDownloadSupport(capabilities) {
  const c = capabilities && typeof capabilities === 'object' ? (capabilities.capabilities || capabilities) : null;
  if (!c) return { supported: false, reason: 'no_capabilities' };
  if (c.model_download === true) return { supported: true, reason: null };
  return { supported: false, reason: 'worker_lacks_model_download' };
}

/** @param {string} bundle */
function idfPath(bundle) {
  if (!BUNDLE.test(String(bundle))) throw new Error(`bad model bundle id: ${String(bundle)}`);
  return `/v1/models/${encodeURIComponent(bundle)}/idf`;
}

/**
 * GET /v1/sessions/{id}/model to a checked description, or an error code.
 * @param {any} body
 * @returns {{ ok: true, model: { bundle: string, model_id: string, energyplus_version: string|null, idf_version: string|null, sha256: string, bytes: number|null, idf_path: string } } | { ok: false, code: string }}
 */
function parseModelInfo(body) {
  if (!body || typeof body !== 'object') return { ok: false, code: 'model_info_missing' };
  const bundle = String(body.bundle || body.model_id || '');
  if (!BUNDLE.test(bundle)) return { ok: false, code: 'model_bundle_invalid' };
  const sha = String(body.idf_sha256 || body.sha256 || '').toLowerCase();
  if (!SHA256.test(sha)) return { ok: false, code: 'model_sha256_invalid' };
  return { ok: true, model: {
    bundle, model_id: String(body.model_id || bundle), energyplus_version: body.energyplus_version ? String(body.energyplus_version) : null,
    idf_version: body.idf_version ? String(body.idf_version) : null, sha256: sha, bytes: Number.isFinite(Number(body.idf_bytes)) ? Number(body.idf_bytes) : null,
    idf_path: idfPath(bundle),
  } };
}

/**
 * Check downloaded IDF bytes against the SHA-256 the service reported. The digest is computed by the caller (node:crypto
 * in hooks and the sim device, SubtleCrypto in a browser) so this stays pure.
 * @param {string} computedSha256 @param {string} reportedSha256
 */
function verifyIdf(computedSha256, reportedSha256) {
  const a = String(computedSha256 || '').toLowerCase();
  const b = String(reportedSha256 || '').toLowerCase();
  if (!SHA256.test(a)) return { ok: false, code: 'idf_sha256_not_computed' };
  if (!SHA256.test(b)) return { ok: false, code: 'idf_sha256_not_reported' };
  return a === b ? { ok: true, code: null } : { ok: false, code: 'idf_sha256_mismatch' };
}

/** Largest IDF the admin hook relays to the page. */
const MAX_IDF_BYTES = 8 * 1024 * 1024;

/**
 * Fetch a model's IDF from a cosim-http/1.0 worker and check it: capability, bundle id, size, SHA-256 against the
 * X-IDF-SHA256 header. Never throws: returns { ok, code, ... }. `withText` false returns only the version and hash.
 * @param {{ baseUrl: string, bundle: string, withText?: boolean, timeoutMs?: number, fetchImpl?: typeof fetch }} o
 */
async function relayIdf(o) {
  const f = o.fetchImpl || fetch;
  const base = String(o.baseUrl || '').replace(/\/$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(base)) return { ok: false, code: 'no_cosim_url' };
  let path;
  try { path = idfPath(o.bundle); } catch { return { ok: false, code: 'model_bundle_invalid' }; }
  const signal = AbortSignal.timeout(o.timeoutMs || 6000);
  try {
    const capRes = await f(`${base}/v1/capabilities`, { signal });
    if (!capRes.ok) return { ok: false, code: 'worker_unreachable', status: capRes.status };
    const support = modelDownloadSupport(await capRes.json());
    if (!support.supported) return { ok: false, code: String(support.reason) };
    const res = await f(`${base}${path}`, { signal });
    if (!res.ok) return { ok: false, code: 'idf_download_failed', status: res.status };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IDF_BYTES) return { ok: false, code: 'idf_too_large', bytes: buf.length };
    const sha = require('node:crypto').createHash('sha256').update(buf).digest('hex');
    const v = verifyIdf(sha, res.headers.get('x-idf-sha256') || '');
    if (!v.ok) return { ok: false, code: String(v.code), sha256: sha };
    const out = { ok: true, code: null, bundle: String(o.bundle), energyplus_version: res.headers.get('x-energyplus-version') || null, sha256: sha, bytes: buf.length };
    return o.withText ? { ...out, text: buf.toString('utf8') } : out;
  } catch (err) {
    return { ok: false, code: 'worker_unreachable', detail: String(/** @type {any} */ (err).message || err) };
  }
}

module.exports = { modelDownloadSupport, idfPath, parseModelInfo, verifyIdf, relayIdf, MAX_IDF_BYTES };
