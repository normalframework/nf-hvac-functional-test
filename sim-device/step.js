'use strict';
// One plant step for the BACnet sim device: reads { values, commanded } on stdin (values: sourceId -> number,
// commanded: sourceIds with an active priority slot) and prints the next values.
//
// NFFT_SIM_ENGINE picks the plant:
//   js (default)  the JS teaching plant (hooks/lib/sim/sim.js stepPhysics), the same one the sim hook uses. Not
//                 EnergyPlus; the engine point says so (0).
//   cosim         a co-sim service at NFFT_COSIM_URL (sim-device/eplus/cosim_server.py runs live EnergyPlus): the
//                 commands go out as actuators, the service steps one timestep, its outputs come back. The session
//                 id is kept in NFFT_COSIM_STATE between steps. The engine point says what the service reported.
//   boptest       BOPTEST REST plant at NFFT_BOPTEST_URL (sim-device/boptest/). Session id in NFFT_BOPTEST_STATE.
//                 Engine code 4. Office map NFFT_BOPTEST_MAP (default office_map_simple_air.json).
const sim = require('../hooks/lib/sim/sim.js');

const opts = JSON.parse(process.env.NFFT_SIM_OPTIONS || '{}');
const engine = String(process.env.NFFT_SIM_ENGINE || 'js').toLowerCase();
const cat = engine === 'boptest'
  ? require('./boptest/catalog.js').loadBoptestCatalog({
    modelPath: process.env.NFFT_BOPTEST_MODEL,
    mapPath: process.env.NFFT_BOPTEST_MAP,
  })
  : sim.catalog(undefined, { layout: 'office' });
const faults = String(opts.simulatorFaults || '').split(',').map((x) => x.trim()).filter(Boolean);
if (!faults.includes('starved_box')) /** @type {any} */ (cat).starve = undefined;

async function stepOnce(/** @type {any} */ input) {
  const values = { ...sim.initialValues(cat), ...((input && input.values) || {}) };
  if (engine === 'cosim') {
    const { CosimClient, stepCosim } = require('./cosim-client.js');
    const url = process.env.NFFT_COSIM_URL;
    if (!url) throw new Error('NFFT_SIM_ENGINE=cosim needs NFFT_COSIM_URL');
    const client = new CosimClient({ baseUrl: url, stateFile: process.env.NFFT_COSIM_STATE || '' });
    await client.start();
    return stepCosim(client, cat, values, (input && input.commanded) || []);
  }
  if (engine === 'boptest') {
    const { stepBoptest } = require('./boptest/step_boptest.js');
    const url = process.env.NFFT_BOPTEST_URL;
    if (!url) throw new Error('NFFT_SIM_ENGINE=boptest needs NFFT_BOPTEST_URL');
    return stepBoptest({
      cat,
      values,
      commanded: (input && input.commanded) || [],
      baseUrl: url,
      stateFile: process.env.NFFT_BOPTEST_STATE || '/tmp/nfft-boptest-session.json',
    });
  }
  if (engine !== 'js') throw new Error(`unknown NFFT_SIM_ENGINE ${engine} (js, cosim, or boptest)`);
  const next = sim.stepPhysics(values, cat);
  for (const p of cat.points) if (/(^|,)nfftSimEngine(,|$)/.test(p.markers)) next[p.sourceId] = 0;
  return next;
}

if (process.argv[2] === 'catalog') {
  process.stdout.write(JSON.stringify(cat.points.map((p, i) => ({
    name: p.name, sourceId: p.sourceId, dis: p.dis, unit: p.unit || '', objectType: p.objectType,
    instance: p.instance || i + 1, initial: p.initial, writable: /(^|,)writable(,|$)/.test(p.markers),
    source: /** @type {any} */ (p).simSource || null,
  }))));
} else {
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    stepOnce(JSON.parse(raw || '{}')).then((next) => process.stdout.write(JSON.stringify(next)), (err) => {
      process.stderr.write(`${err && err.message ? err.message : err}\n`);
      process.exit(1);
    });
  });
}

module.exports = { stepOnce };
