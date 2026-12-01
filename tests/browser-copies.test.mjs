import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { plan, COPIES } = require('../scripts/sync-browser-copies.js');

test('browser copies: the page copy of each shared file is the hooks/lib source plus its generated header', () => {
  for (const item of plan()) assert.equal(item.current, item.text, `${item.copy} is stale: run npm run sync:browser`);
  assert.deepEqual(COPIES.map(([s]) => s), ['hooks/lib/core/evidence.js', 'hooks/lib/apps/functional-test/vav/strategies.js', 'hooks/lib/core/scope.js', 'hooks/lib/apps/airside-g36/reference/trim_respond.js', 'hooks/lib/apps/airside-g36/tr_scenario.js', 'hooks/lib/apps/chiller-plant/plant_model.js', 'hooks/lib/apps/chiller-plant/teaching_plant.js', 'hooks/lib/apps/chiller-plant/dashboards.js']);
});

test('browser copies: the page loads them, and the shared code itself lives only under hooks/lib', () => {
  const html = fs.readFileSync('static/index.html', 'utf8');
  for (const [, copy] of COPIES) assert.ok(html.includes(`src="${copy.replace('static/', '')}"`), `${copy} is a page script`);
  for (const [, copy] of COPIES) assert.match(fs.readFileSync(copy, 'utf8'), /^\/\/ GENERATED browser copy of hooks\/lib\/(core|apps)\//);
});

test('regroup: hooks/ holds only the registered entry files and lib folders name their job', () => {
  assert.deepEqual(fs.readdirSync('hooks').filter((f) => f.endsWith('.js')).sort(), ['admin.js', 'airside.js', 'chwreset.js', 'optstart.js', 'sim.js', 'tick.js', 'trigger.js']);
  assert.deepEqual(fs.readdirSync('hooks/lib').sort(), ['apps', 'core', 'sim']);
  assert.deepEqual(fs.readdirSync('hooks/lib/apps/functional-test').sort(), ['admin.js', 'airside', 'runtime.js', 'signoff.js', 'status_page.js', 'trigger_run.js', 'trigger_store.js', 'vav', 'waterside']);
});