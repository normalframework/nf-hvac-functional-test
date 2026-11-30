'use strict';
/**
 * The page loads plain scripts from static/ only (the NF static server does not serve hooks/), but the HVAC pass/fail
 * rules and the VAV override strategies live with the other HVAC algorithms under hooks/lib/apps/functional-test/. These two files are
 * written for both the hooks (CommonJS) and the page (browser global). This script writes the page's copy: the source
 * file with a header saying it is generated. Edit the source, run `npm run sync:browser`; a test fails if they differ.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
/** @type {Array<[string, string]>} source of truth, then the browser copy */
const COPIES = [
  ['hooks/lib/core/evidence.js', 'static/evidence.js'],
  ['hooks/lib/apps/functional-test/vav/strategies.js', 'static/ftest-strategies.js'],
  ['hooks/lib/core/scope.js', 'static/scope-core.js'],
  ['hooks/lib/apps/airside-g36/reference/trim_respond.js', 'static/g36-trim-respond.js'],
  ['hooks/lib/apps/airside-g36/tr_scenario.js', 'static/g36-tr-scenario.js'],
  ['hooks/lib/apps/chiller-plant/plant_model.js', 'static/plant-model.js'],
  ['hooks/lib/apps/chiller-plant/teaching_plant.js', 'static/plant-sim.js'],
  ['hooks/lib/apps/chiller-plant/dashboards.js', 'static/plant-dash.js'],
];

/** @param {string} source */
function banner(source) {
  return `// GENERATED browser copy of ${source}. Do not edit here: edit the source and run \`npm run sync:browser\`.\n// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.\n`;
}

/** @returns {Array<{ source: string, copy: string, text: string, current: string | null }>} */
function plan() {
  return COPIES.map(([source, copy]) => {
    const text = banner(source) + fs.readFileSync(path.join(ROOT, source), 'utf8');
    const file = path.join(ROOT, copy);
    return { source, copy, text, current: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
  });
}

function main() {
  const check = process.argv.includes('--check');
  let bad = 0;
  for (const item of plan()) {
    if (item.current === item.text) continue;
    if (check) {
      bad += 1;
      console.error(`${item.copy} differs from ${item.source}; run npm run sync:browser`);
    } else {
      fs.writeFileSync(path.join(ROOT, item.copy), item.text);
      console.log(`wrote ${item.copy}`);
    }
  }
  if (bad) process.exit(1);
}

if (require.main === module) main();
module.exports = { COPIES, banner, plan };