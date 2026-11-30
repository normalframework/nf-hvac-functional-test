'use strict';

// Checks the vendored Open-FDD role file against its pin and against Open-FDD itself: the local bytes, the file
// at the pinned release tag and the file at the commit that tag points at must all have the pinned sha256, the
// pinned version and release, and the same role names. Needs the network (raw.githubusercontent.com).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  assertDocMatchesPin,
  assertPinReady,
  assertSameRoleNames,
  readOpenfddPin,
  roleNames,
  upstreamUrls,
} = require('../hooks/lib/core/roles_sync');

const ROOT = path.join(__dirname, '..');

/**
 * @param {string} url
 */
async function fetchBytes(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Open-FDD roles fetch failed ${response.status} ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** @param {Buffer} bytes */
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function main() {
  const pin = assertPinReady(readOpenfddPin());
  const localBytes = fs.readFileSync(path.join(ROOT, pin.path));
  const localHash = sha256(localBytes);
  if (localHash !== pin.sha256) {
    throw new Error(`Vendored roles sha256 ${localHash} does not match pin ${pin.sha256}`);
  }
  const local = assertDocMatchesPin(pin, JSON.parse(localBytes.toString('utf8')));
  for (const url of upstreamUrls(pin)) {
    const remoteBytes = await fetchBytes(url);
    const remoteHash = sha256(remoteBytes);
    if (remoteHash !== pin.sha256) {
      throw new Error(`Open-FDD ${url} sha256 ${remoteHash} does not match pin ${pin.sha256}`);
    }
    if (!remoteBytes.equals(localBytes)) {
      throw new Error(`Open-FDD ${url} bytes differ from the vendored file`);
    }
    const remote = assertDocMatchesPin(pin, JSON.parse(remoteBytes.toString('utf8')));
    assertSameRoleNames(roleNames(local), roleNames(remote));
  }
  console.log(`roles: ${pin.version} pinned to ${pin.upstream.repo} ${pin.upstream.ref} (${pin.upstream.commit}), ${local.roles.length} roles, sha256 ${pin.sha256}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
