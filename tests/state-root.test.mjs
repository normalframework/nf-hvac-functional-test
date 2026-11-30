import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { defaultStateRoot } = require('../hooks/lib/apps/functional-test/runtime.js');

test('state root is local/ at the app root, where installs before the hooks/lib regroup keep state.json and the ledger', () => {
  const saved = process.env.NF_HVAC_STATE_DIR;
  delete process.env.NF_HVAC_STATE_DIR;
  try {
    assert.equal(defaultStateRoot(), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'local'));
  } finally {
    if (saved !== undefined) process.env.NF_HVAC_STATE_DIR = saved;
  }
});
