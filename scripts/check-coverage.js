'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LCOV = path.join(ROOT, 'coverage', 'lcov.info');
const LINE_FLOOR = 90;

const ALWAYS = [
  'hooks/lib/nf/roles.js',
  'hooks/lib/nf/units.js',
  'hooks/lib/nf/config/allowlist.js',
  'hooks/lib/nf/config/defaults.js',
  'hooks/lib/nf/config/errors.js',
  'hooks/lib/nf/config/gates.js',
  'hooks/lib/nf/config/index.js',
  'hooks/lib/nf/config/priority.js',
  'hooks/lib/nf/config/schema.js',
  'hooks/lib/nf/config/semantic.js',
  'hooks/lib/nf/model/errors.js',
  'hooks/lib/nf/model/map.js',
  'hooks/lib/nf/model/haystack.js',
  'hooks/lib/nf/model/rdf.js',
  'hooks/lib/nf/model/role_iri.js',
  'hooks/lib/nf/model/role_pin.js',
  'hooks/lib/nf/model/writable.js',
  'hooks/lib/nf/model/vocabulary.js',
  'hooks/lib/nf/roles_sync.js',
  'hooks/lib/nf/runtime.js',
  'hooks/lib/sim/sim.js',
  'hooks/lib/nf/model/index.js',
  'hooks/lib/hvac/airside/plan_airside.js',
  'hooks/lib/nf/client.js',
  'hooks/lib/nf/duration.js',
  'hooks/lib/nf/run_seq.js',
  'hooks/lib/nf/ulid.js',
  'hooks/lib/nf/manifest.js',
  'hooks/lib/nf/trigger_store.js',
  'hooks/lib/nf/trigger_run.js',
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
  'hooks/lib/hvac/vav/strategies.js',
  'static/ftest.js',
  'static/deficiencies.js',
  'static/graphic.js',
  'static/psychro-model.js',
  'static/airside-curves.js',
];

const WHEN_PRESENT = [
  'hooks/lib/hvac/sequence/machine.js',
  'hooks/lib/nf/ledger.js',
  'hooks/lib/hvac/sequence/runner.js',
  'hooks/lib/hvac/sequence/interlocks.js',
  'hooks/lib/nf/writers/nf_command.js',
  'hooks/lib/nf/writers/dry_run.js',
  'hooks/lib/nf/writers/verify.js',
  'hooks/lib/nf/writers/release.js',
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
