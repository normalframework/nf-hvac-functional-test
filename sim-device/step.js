'use strict';
// One physics step for the BACnet sim device: reads { values } (sourceId -> number) on stdin, prints the next values.
// Same catalog and stepPhysics the sim hook uses (hooks/lib/sim/sim.js), so the device and the hook never disagree.
const sim = require('../hooks/lib/sim/sim.js');

const opts = JSON.parse(process.env.NFFT_SIM_OPTIONS || '{}');
const cat = sim.catalog(undefined, { layout: 'office' });
const faults = String(opts.simulatorFaults || '').split(',').map((x) => x.trim()).filter(Boolean);
if (!faults.includes('starved_box')) /** @type {any} */ (cat).starve = undefined;

if (process.argv[2] === 'catalog') {
  process.stdout.write(JSON.stringify(cat.points.map((p, i) => ({
    name: p.name, sourceId: p.sourceId, dis: p.dis, unit: p.unit || '', objectType: p.objectType,
    instance: i + 1, initial: p.initial, writable: /(^|,)writable(,|$)/.test(p.markers),
  }))));
} else {
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    const { values } = JSON.parse(raw || '{}');
    const next = sim.stepPhysics({ ...sim.initialValues(cat), ...(values || {}) }, cat);
    process.stdout.write(JSON.stringify(next));
  });
}
