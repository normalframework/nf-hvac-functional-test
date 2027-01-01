// The hook that deploy_nf.py packages carries the one shared CDL thermostat, once and word for word, and gives its answers.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python');
const { answers, expected } = require('./controller_vectors');

const ROOT = path.resolve(__dirname, '..', '..');

test('deploy_nf.py packages one self-contained hook with the shared thermostat in it once', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-parity-')); // results/nf_app may hold the package that somebody is about to install
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const code = 'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import deploy_nf; deploy_nf.package(out=Path(sys.argv[2]))';
  const python = findPython();
  execFileSync(python, pythonArgs(python, ['-c', code, path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10'), out]), { stdio: 'pipe' });
  const text = fs.readFileSync(path.join(out, 'hooks', 'edge_twin.js'), 'utf8');
  for (const name of ['heating_thermostat.cdl.js', 'thermostat_core.js']) { // the translated CDL and what stands around it
    const shared = fs.readFileSync(path.join(ROOT, 'energyplus-twin', 'controller', name), 'utf8').replace(/\r\n/g, '\n').trimEnd();
    assert.equal(text.replace(/\r\n/g, '\n').split(shared).length, 2, name);
  }
  assert.equal((text.match(/function thermostat\(/g) || []).length, 1);
  assert.doesNotMatch(text, /require\('\.\.\/\.\.\/\.\./, 'Normal Framework loads one file');
  assert.equal(typeof require(path.join(out, 'hooks', 'edge_twin.js')), 'function');
  assert.deepEqual(answers(require('../../energyplus-twin/controller/thermostat_core.js')), expected);
});
