// The edge app as deploy_nf.py packs it, for tests: hooks/edge_twin.js and its parts in lib/. So a test runs the files that a device gets.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findPython, pythonArgs } = require('./find_python.js');

const LESSON = path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10');
const CODE = 'import json, sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import deploy_nf; s = json.loads(sys.argv[3]); watch = sys.argv[4] == "1"; '
  + 'no = deploy_nf.shadow_problems(s) if watch else None; assert not no, no; deploy_nf.pack_edge(Path(sys.argv[2]), s, watch)';

/** Packs into folder/name and gives back the path of the hook. */
function pack(folder, name, settings, watchOnly) {
  const out = path.join(folder, name);
  fs.mkdirSync(out, { recursive: true });
  const python = findPython();
  const done = spawnSync(python, pythonArgs(python, ['-c', CODE, LESSON, out, JSON.stringify(settings), watchOnly ? '1' : '0']), { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  return path.join(out, 'hooks', 'edge_twin.js');
}
const rootOf = (hook) => path.dirname(path.dirname(hook));
/** Every script of the package by its name. */
function scripts(hook) {
  const root = rootOf(hook);
  return Object.fromEntries(fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => [f.replaceAll('\\', '/'), fs.readFileSync(path.join(root, f), 'utf8')]));
}
/** The hook as a new process has it: nothing of the run before is in memory. */
function fresh(hook) {
  const root = fs.realpathSync(rootOf(hook)) + path.sep;
  for (const key of Object.keys(require.cache)) if (key.startsWith(root) || key.startsWith(rootOf(hook) + path.sep)) delete require.cache[key];
  return require(hook);
}

module.exports = { pack, scripts, fresh };
