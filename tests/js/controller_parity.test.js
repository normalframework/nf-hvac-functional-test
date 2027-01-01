// The hook that deploy_nf.py packages carries the one shared CDL thermostat as its own file, word for word, and gives its answers.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pack, scripts, fresh } = require('./packaged.js');
const { answers, expected } = require('./controller_vectors');

const ROOT = path.resolve(__dirname, '..', '..');

test('the package has the translated CDL and the one thermostat as files of their own, word for word', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-parity-')); // results/nf_app may hold the package that somebody is about to install
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const files = scripts(pack(out, 'package', {}));
  const plain = (text) => text.replace(/\r\n/g, '\n');
  for (const name of ['heating_thermostat.cdl.js', 'thermostat_core.js']) {
    assert.equal(files['lib/controller/' + name], plain(fs.readFileSync(path.join(ROOT, 'energyplus-twin', 'controller', name), 'utf8')), name);
  }
  assert.equal(Object.values(files).filter((text) => /function thermostat\(/.test(text)).length, 1);
  for (const [name, text] of Object.entries(files)) { // every part is in the package, and none is looked for outside of it
    for (const [, at] of text.matchAll(/^(?!\s*\/\/).*\brequire\('(\.[^']+)'\)/gm)) {
      const to = path.posix.join(path.posix.dirname(name), at);
      assert.ok(to in files || to === 'lib/settings.json' || /nf_outputs|fake_outputs/.test(to), name + ' needs ' + to);
    }
    assert.ok(text.split('\n').length < 500, name + ' is too long to read');
  }
  assert.equal(typeof fresh(path.join(out, 'package', 'hooks', 'edge_twin.js')), 'function');
  assert.deepEqual(answers(require('../../energyplus-twin/controller/thermostat_core.js')), expected);
});
