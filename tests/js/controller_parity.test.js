// vectors.json through every JavaScript copy of the shared CDL thermostat: thermostat_core.js, the source hook
// eplus_twin.js and the hook that deploy_nf.py packages for Normal Framework (which must carry the shared file, once).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python');

const ROOT = path.resolve(__dirname, '..', '..');
const CONTROLLER = path.join(ROOT, 'energyplus-twin', 'controller');
const sourceHook = require(path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'nf_app', 'hooks', 'eplus_twin.js'));
const { answers, expected } = require('./controller_vectors');

function packagedHook() {
  // Package into a private folder: results/nf_app may hold the package that somebody is about to install.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-parity-'));
  const code = 'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import deploy_nf; deploy_nf.package(out=Path(sys.argv[2]))';
  const lab = path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
  const python = findPython();
  const exe = python === 'py' ? 'py' : python;
  execFileSync(exe, pythonArgs(python, ['-c', code, lab, out]), { stdio: 'pipe' });
  const file = path.join(out, 'hooks', 'eplus_twin.js');
  const copy = out + '-eplus_twin.js';
  fs.copyFileSync(file, copy);
  fs.rmSync(out, { recursive: true, force: true });
  return copy;
}

test('the source hook uses the shared module, without its own copy of the math', () => {
  assert.deepEqual(answers(sourceHook), expected);
  const text = fs.readFileSync(path.join(ROOT, 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'nf_app', 'hooks', 'eplus_twin.js'), 'utf8');
  assert.match(text, /require\('\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/energyplus-twin\/controller\/thermostat_core\.js'\)/);
  assert.doesNotMatch(text, /const (BAND_K|MARGIN_K|POWER_ON_W) =/);
  assert.doesNotMatch(text, /function (thermostat|commands|proveResponse)\(/);
});

test('deploy_nf.py packages one self-contained hook with the shared thermostat bundled once', () => {
  const file = packagedHook();
  const text = fs.readFileSync(file, 'utf8');
  assert.equal((text.match(/const BAND_K = /g) || []).length, 1, 'BAND_K defined once');
  assert.equal((text.match(/function thermostat\(/g) || []).length, 1, 'thermostat defined once');
  assert.doesNotMatch(text, /require\(/, 'no require left: Normal Framework loads one file');
  assert.ok(text.includes(fs.readFileSync(path.join(CONTROLLER, 'thermostat_core.js'), 'utf8').trim()), 'bundled file is the shared file');
  delete require.cache[require.resolve(file)];
  try {
    assert.deepEqual(answers(require(file)), expected);
  } finally {
    fs.rmSync(file, { force: true });
  }
});
