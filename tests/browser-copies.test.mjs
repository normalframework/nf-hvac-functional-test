import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { plan, COPIES } = require('../scripts/sync-browser-copies.js');

test('browser copies: the page copy of each shared HVAC file is the hvac/ source plus its generated header', () => {
  for (const item of plan()) assert.equal(item.current, item.text, `${item.copy} is stale: run npm run sync:browser`);
  assert.deepEqual(COPIES.map(([s]) => s), ['hooks/lib/hvac/checks/evidence.js', 'hooks/lib/hvac/vav/strategies.js']);
});

test('browser copies: the page loads them, and the HVAC code itself lives only under hooks/lib/hvac', () => {
  const html = fs.readFileSync('static/index.html', 'utf8');
  for (const [, copy] of COPIES) assert.ok(html.includes(`src="${copy.replace('static/', '')}"`), `${copy} is a page script`);
  for (const [, copy] of COPIES) assert.match(fs.readFileSync(copy, 'utf8'), /^\/\/ GENERATED browser copy of hooks\/lib\/hvac\//);
});

test('regroup: hooks/ holds only the four registered entry files and lib folders name their job', () => {
  assert.deepEqual(fs.readdirSync('hooks').filter((f) => f.endsWith('.js')).sort(), ['admin.js', 'sim.js', 'tick.js', 'trigger.js']);
  assert.deepEqual(fs.readdirSync('hooks/lib').sort(), ['hvac', 'nf', 'sim']);
  assert.deepEqual(fs.readdirSync('hooks/lib/hvac').sort(), ['airside', 'checks', 'sequence', 'vav', 'waterside']);
});