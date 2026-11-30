'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LCOV = path.join(ROOT, 'coverage', 'lcov.info');
const LINE_FLOOR = 90;

const ALWAYS = [
  'hooks/lib/core/roles.js',
  'hooks/lib/core/units.js',
  'hooks/lib/core/config/allowlist.js',
  'hooks/lib/core/config/defaults.js',
  'hooks/lib/core/config/errors.js',
  'hooks/lib/core/config/gates.js',
  'hooks/lib/core/config/index.js',
  'hooks/lib/core/config/priority.js',
  'hooks/lib/core/config/schema.js',
  'hooks/lib/core/config/semantic.js',
  'hooks/lib/core/model/errors.js',
  'hooks/lib/core/model/map.js',
  'hooks/lib/core/model/haystack.js',
  'hooks/lib/core/model/rdf.js',
  'hooks/lib/core/model/role_iri.js',
  'hooks/lib/core/model/role_pin.js',
  'hooks/lib/core/model/writable.js',
  'hooks/lib/core/model/vocabulary.js',
  'hooks/lib/core/roles_sync.js',
  'hooks/lib/apps/functional-test/runtime.js',
  'hooks/lib/sim/sim.js',
  'hooks/lib/core/model/index.js',
  'hooks/lib/apps/functional-test/airside/plan_airside.js',
  'hooks/lib/core/client.js',
  'hooks/lib/core/duration.js',
  'hooks/lib/core/run_seq.js',
  'hooks/lib/core/ulid.js',
  'hooks/lib/core/manifest.js',
  'hooks/lib/apps/functional-test/trigger_store.js',
  'hooks/lib/apps/functional-test/trigger_run.js',
  'static/rrule.js',
  'static/timetable.js',
  'static/trigger.js',
  'static/stateview.js',
  'static/touchmap.js',
  'static/s223.js',
  'static/haystack-bind.js',
  'static/tags-223p.js',
  'static/model-source.js',
  'static/systems.js',
  'hooks/lib/apps/functional-test/vav/strategies.js',
  'static/ftest.js',
  'static/deficiencies.js',
  'static/graphic.js',
  'static/psychro-model.js',
  'static/airside-curves.js',
];

const WHEN_PRESENT = [
  'hooks/lib/core/sequence/machine.js',
  'hooks/lib/core/ledger.js',
  'hooks/lib/core/sequence/runner.js',
  'hooks/lib/core/sequence/interlocks.js',
  'hooks/lib/core/writers/nf_command.js',
  'hooks/lib/core/writers/dry_run.js',
  'hooks/lib/core/writers/verify.js',
  'hooks/lib/core/writers/release.js',
];

/**
 * @param {string} text
 * @returns {Map<string, { hit: number, found: number }>}
 */
function parseLcov(text) {
  /** @type {Map<string, { hit: number, found: number }>} */
  const files = new Map();
  for (const record of text.split('end_of_record')) {
    const lines = record.split('\n');
    let file = '';
    let hit = 0;
    let found = 0;
    let saw = false;
    for (const line of lines) {
      if (line.startsWith('SF:')) {
        file = line.slice(3).trim();
        saw = true;
      } else if (line.startsWith('LH:')) hit = Number(line.slice(3));
      else if (line.startsWith('LF:')) found = Number(line.slice(3));
    }
    if (saw && file) files.set(normalize(file), { hit, found });
  }
  return files;
}

/**
 * @param {string} file
 */
function normalize(file) {
  const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
  return path.relative(ROOT, abs).split(path.sep).join('/');
}

function testFiles() {
  return fs.readdirSync(path.join(ROOT, 'tests'))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => `tests/${name}`);
}

function main() {
  fs.mkdirSync(path.dirname(LCOV), { recursive: true });
  const args = [
    '--test',
    '--experimental-test-coverage',
    '--test-reporter=spec',
    '--test-reporter=lcov',
    '--test-reporter-destination=stdout',
    '--test-reporter-destination=coverage/lcov.info',
    ...testFiles(),
  ];
  const child = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (child.status !== 0) process.exit(child.status || 1);
  const report = parseLcov(fs.readFileSync(LCOV, 'utf8'));
  const required = ALWAYS.slice();
  for (const rel of WHEN_PRESENT) {
    if (fs.existsSync(path.join(ROOT, rel))) required.push(rel);
  }
  let failed = false;
  for (const rel of required) {
    const row = report.get(rel);
    if (!row || row.found === 0) {
      console.error(`coverage: ${rel} has no line data`);
      failed = true;
      continue;
    }
    const pct = (100 * row.hit) / row.found;
    const rounded = Math.floor(pct * 10) / 10;
    if (pct < LINE_FLOOR) {
      console.error(`coverage: ${rel} line coverage ${rounded}% is below ${LINE_FLOOR}%`);
      failed = true;
    } else {
      console.log(`coverage: ${rel} lines ${rounded}%`);
    }
  }
  if (failed) process.exit(1);
}

main();
