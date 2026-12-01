'use strict';

// Copy the obc-generated Guideline 36 resets and the CDL blocks they require into generated/obc/, and record the
// source commit and a sha256 per file in generated/obc/MANIFEST.json. The files under generated/ are never edited by
// hand; regenerate them in obc (translate ./cxf, then ./cxf-mj3, into out) and run this script again.
//
//   node scripts/vendor-obc.js <obc checkout> <repository URL> <commit>

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'generated', 'obc');
const ROOTS = [
  'Buildings/Controls/OBC/ASHRAE/G36/Generic/TrimAndRespond.js',
  'Buildings/Controls/OBC/ASHRAE/G36/AHUs/MultiZone/VAV/SetPoints/SupplyTemperature.js',
  'Buildings/Controls/OBC/ASHRAE/G36/AHUs/MultiZone/VAV/SetPoints/SupplyFan.js',
  'Buildings/Controls/OBC/Utilities/OptimalStart.js',
  'Buildings/Controls/OBC/ASHRAE/G36/AHUs/MultiZone/VAV/SetPoints/PlantRequests.js',
  'Buildings/Controls/OBC/ASHRAE/G36/Plants/Chillers/SetPoints/ChilledWaterPlantReset.js',
  'Buildings/Controls/OBC/ASHRAE/G36/Plants/Chillers/SetPoints/ChilledWaterSupply.js',
];

/** sha256 of a file with line endings normalized, so a CRLF checkout hashes the same. @param {string} file */
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
}

/** Files reachable from the roots through relative require() calls. @param {string} out */
function closure(out) {
  /** @type {Set<string>} */
  const seen = new Set();
  const stack = [...ROOTS];
  while (stack.length > 0) {
    const file = /** @type {string} */ (stack.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(path.join(out, file), 'utf8');
    for (const m of src.matchAll(/require\(\s*["'](\.[^"']+)["']\s*\)/g)) {
      let dep = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
      if (!dep.endsWith('.js')) dep += '.js';
      stack.push(dep);
    }
  }
  return [...seen].sort();
}

function main() {
  const [obc, repository, commit] = process.argv.slice(2);
  if (!obc || !repository || !commit) {
    console.error('usage: node scripts/vendor-obc.js <obc checkout> <repository URL> <commit>');
    process.exit(2);
  }
  const out = path.join(obc, 'out');
  const files = closure(out);
  fs.rmSync(path.join(DEST, 'Buildings'), { recursive: true, force: true });
  /** @type {Record<string, string>} */
  const hashes = {};
  for (const file of files) {
    const target = path.join(DEST, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(out, file), target);
    hashes[file] = sha256(target);
  }
  const manifest = { source: { repository, commit, command: 'npx tsx src/index translate -i ./cxf -o out && npx tsx src/index translate -i ./cxf-mj3 -o out' }, roots: ROOTS, files: hashes };
  fs.writeFileSync(path.join(DEST, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`vendored ${files.length} files from ${repository} ${commit}`);
}

if (require.main === module) main();

module.exports = { ROOTS, sha256, closure };
