import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { slotMatches } = require('../hooks/lib/core/writers/verify');

test('a BACnet REAL slot matches the value we wrote after float32 rounding', () => {
  // NF and the device store analog values as 32-bit REAL: 152.7 reads back as 152.6999969482422.
  assert.equal(slotMatches(Math.fround(152.7), 152.7), true);
  assert.equal(slotMatches(Math.fround(12.3), 12.3), true);
  assert.equal(slotMatches(Math.fround(-0.1), -0.1), true);
  assert.equal(slotMatches(100, 100), true);
});

test('a slot holding a different value still does not match', () => {
  assert.equal(slotMatches(152.6, 152.7), false);
  assert.equal(slotMatches(Math.fround(152.71), 152.7), false);
  assert.equal(slotMatches(null, 152.7), false);
  assert.equal(slotMatches(1, true), true);
  assert.equal(slotMatches(0, true), false);
  assert.equal(slotMatches('active', 1), false);
});
