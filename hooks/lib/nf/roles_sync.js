'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PIN_FILE = path.join(__dirname, '..', '..', '..', 'schema', 'openfdd-roles.pin.json');

/** The one upstream the role file may come from. */
const UPSTREAM_REPO = 'bbartling/open-fdd';
const UPSTREAM_PATH = 'roles/openfdd-roles.json';

/**
 * @param {string} [file]
 */
function readOpenfddPin(file = PIN_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * @param {string} code
 * @param {string} message
 */
function pinError(code, message) {
  const error = new Error(message);
  /** @type {any} */ (error).code = code;
  return error;
}

/**
 * The pin names an Open-FDD release tag and the commit that tag points at. CI fetches the role file at both
 * and both must hash to the pinned sha256, so a moved tag or a hand-edited vendored file fails the check.
 * @param {any} pin
 */
function assertPinReady(pin) {
  if (!pin || typeof pin !== 'object') throw pinError('pin_shape', 'Role pin is missing');
  if (pin.pinned_to_tag !== true) {
    throw pinError('pin_not_tagged', 'pinned_to_tag must be true: the role file is pinned to an Open-FDD release tag');
  }
  const upstream = pin.upstream || {};
  if (upstream.repo !== UPSTREAM_REPO || upstream.path !== UPSTREAM_PATH) {
    throw pinError('pin_upstream', `upstream must be ${UPSTREAM_REPO} ${UPSTREAM_PATH}`);
  }
  const tag = upstream.ref;
  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw pinError('pin_not_a_tag', 'upstream.ref must be an Open-FDD release tag such as v5.0.22');
  }
  if (typeof upstream.commit !== 'string' || !/^[0-9a-f]{40}$/.test(upstream.commit)) {
    throw pinError('pin_not_a_commit', 'upstream.commit must be the 40-character commit the tag points at');
  }
  if (typeof pin.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(pin.sha256)) {
    throw pinError('pin_hash', 'sha256 must be the 64-character hash of the tagged file');
  }
  if (typeof pin.version !== 'string' || !pin.version) {
    throw pinError('pin_shape', 'version must be the roles file version');
  }
  if (pin.openfdd_release !== tag.slice(1)) {
    throw pinError('pin_release', `openfdd_release must be ${tag.slice(1)} to match the tag`);
  }
  return pin;
}

/**
 * The vendored file must say it is the release the pin names.
 * @param {any} pin
 * @param {any} doc
 */
function assertDocMatchesPin(pin, doc) {
  if (!doc || doc.version !== pin.version) {
    throw pinError('pin_version', `roles file version ${doc && doc.version} does not match pin ${pin.version}`);
  }
  if (doc.openfdd_release !== pin.openfdd_release) {
    throw pinError('pin_release', `roles file openfdd_release ${doc.openfdd_release} does not match pin ${pin.openfdd_release}`);
  }
  return doc;
}

/**
 * @param {any} pin
 * @returns {string[]} raw.githubusercontent.com URLs for the tag and for its commit
 */
function upstreamUrls(pin) {
  const { repo, path: file, ref, commit } = pin.upstream;
  return [ref, commit].map((at) => `https://raw.githubusercontent.com/${repo}/${at}/${file}`);
}

/**
 * @param {any} doc
 * @returns {string[]}
 */
function roleNames(doc) {
  return (doc.roles || []).map((entry) => entry.role).filter((name) => typeof name === 'string');
}

/**
 * @param {string[]} localNames
 * @param {string[]} upstreamNames
 */
function diffRoleNames(localNames, upstreamNames) {
  const local = new Set(localNames);
  const upstream = new Set(upstreamNames);
  const missing = [...upstream].filter((name) => !local.has(name)).sort();
  const extra = [...local].filter((name) => !upstream.has(name)).sort();
  return { missing, extra };
}

/**
 * @param {string[]} localNames
 * @param {string[]} upstreamNames
 */
function assertSameRoleNames(localNames, upstreamNames) {
  const diff = diffRoleNames(localNames, upstreamNames);
  if (diff.missing.length === 0 && diff.extra.length === 0 && localNames.length === upstreamNames.length) {
    return diff;
  }
  const error = pinError('role_name_drift', `Open-FDD role names drifted. missing=${diff.missing.join(',') || '-'} extra=${diff.extra.join(',') || '-'}`);
  /** @type {any} */ (error).diff = diff;
  throw error;
}

module.exports = {
  PIN_FILE,
  UPSTREAM_REPO,
  UPSTREAM_PATH,
  readOpenfddPin,
  assertPinReady,
  assertDocMatchesPin,
  upstreamUrls,
  roleNames,
  diffRoleNames,
  assertSameRoleNames,
};
