// Shared Lesson 9 / Lesson 10 overlay: unit conversion and the bench sensor configuration contract.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');
const TwinUi = require(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial09/twin_ui.js'));

test('fahrenheit and celsius convert both ways', () => {
  assert.equal(TwinUi.fToC(32), 0);
  assert.ok(Math.abs(TwinUi.fToC(69.3667) - 20.7593) < 1e-3);
  assert.ok(Math.abs(TwinUi.cToF(21.035) - 69.863) < 1e-3);
});

test('legacy Unity routes still load the shared overlay; the default twin is R3F', () => {
  const flask = fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial09/flask_app.py'), 'utf8');
  assert.ok(flask.includes('find_twin_dist'));
  assert.ok(flask.includes('/unity/'));
  assert.ok(flask.includes('/twin_ui.js'));
  const deploy = fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial10/deploy_nf.py'), 'utf8');
  assert.ok(deploy.includes('ensure_twin_built'));
  assert.ok(deploy.includes('twin_viewer_dist_stale'));
  assert.ok(deploy.indexOf('twin_ui.js?v={v}') < deploy.indexOf('twin_bar.js?v={v}'));
  assert.ok(fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/twin_bar.js'), 'utf8').includes('TwinUi.mount('));
  assert.ok(fs.existsSync(path.join(ROOT, 'energyplus-twin/viewer/package.json')));
});

test('the bench point is chosen at run time, never stored in the repository', () => {
  const bar = fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/twin_bar.js'), 'utf8');
  assert.ok(bar.includes("params.get('bench')"));
  assert.ok(!/ZN-T|PLATE-T|FEC-/.test(bar));
  assert.ok(fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl/labs/tutorial09/boptest_bar.js'), 'utf8').includes('No live bench sensor configured'));
});
