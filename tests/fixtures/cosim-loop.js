'use strict';
// Closed loop for co-sim tests: the plugin's own Runner (the functional-test hook logic) writes NF commands to a fake
// NF whose objects are the office simulator catalog; once per simulated minute the commanded points (active priority
// slots) go to a co-sim service as actuators, the service steps one timestep, and its outputs become the sensor
// values the Runner reads next. The service is sim-device/fake-cosim.js in CI or cosim_server.py (live EnergyPlus).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFake } = require('./fake/server');
const { DeviceObject } = require('./fake/device');
const { VirtualClock } = require('./fake/clock');
const { NfClient } = require('../../hooks/lib/nf/client');
const { Ledger } = require('../../hooks/lib/nf/ledger');
const { buildPlan } = require('../../hooks/lib/hvac/airside/plan_airside');
const { Runner } = require('../../hooks/lib/hvac/sequence/runner');
const { validateSiteConfig } = require('../../hooks/lib/nf/config');
const { modelFromBindings } = require('../../hooks/lib/nf/runtime.js');
const sim = require('../../hooks/lib/sim/sim.js');
const simConfig = require('../../hooks/lib/sim/sim_site_config.js');
const { CosimClient, stepCosim } = require('../../sim-device/cosim-client.js');

const LAYER = 'hpl:bacnet:1';
const TERMINAL = new Set(['COMPLETE', 'FAILED', 'ABORTED', 'NEEDS_ATTENTION']);

/**
 * @param {{ cosimUrl: string, steps: { step_id: string, hold_minutes: number, settle_minutes?: number }[], maxMinutes?: number }} o
 */
async function runLoop(o) {
  const cat = sim.catalog(undefined, { layout: 'office' });
  const uuidOf = (/** @type {number} */ i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const listing = { objects: cat.points.map((p, i) => ({ uuid: uuidOf(i), props: [{ property: 'PROP_OBJECT_NAME', value: { characterString: p.name } }] })) };
  const built = simConfig.build(cat, listing, { priority: 8 }); // the fake NF's command priority
  const v = validateSiteConfig(built.config);
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  const config = { ...v.config, plan: { ...v.config.plan, steps: [...o.steps.map((s) => ({ ...s, enabled: true })), { step_id: 'recovery', enabled: true, hold_minutes: 1, settle_minutes: 0 }] } };
  const model = modelFromBindings(config);
  const plan = buildPlan(model, config);
  if (!plan.ready) throw new Error(`plan not ready: ${JSON.stringify(plan.blockers || plan)}`);

  const clock = new VirtualClock(Date.parse('2026-07-21T18:00:00Z'));
  const fake = await createFake({ clock });
  const client = new CosimClient({ baseUrl: o.cosimUrl });
  const info = await client.start();
  // Sensor values start from the plant's first output, not the teaching plant.
  let values = await stepCosim(client, cat, sim.initialValues(cat), []);
  const baseline = { ...values };
  /** @type {Map<string, { p: any, obj: any }>} */
  const objs = new Map();
  cat.points.forEach((p, i) => {
    const writable = /(^|,)writable(,|$)/.test(p.markers);
    const binary = p.objectType === 'OBJECT_BINARY_VALUE';
    const init = values[p.sourceId] ?? p.initial ?? 0;
    const obj = new DeviceObject({ uuid: uuidOf(i), layer: LAYER, type: writable ? (binary ? 'bo' : 'ao') : (binary ? 'bi' : 'ai'), relinquish: binary ? Boolean(init) : Number(init), unit: binary ? 'bool' : '' });
    fake.points.set(obj.uuid, obj);
    objs.set(p.sourceId, { p, obj });
  });
  const writeSensors = () => {
    for (const [sid, { p, obj }] of objs) {
      if (obj.commandable || values[sid] === undefined) continue;
      obj.presentOverride = p.objectType === 'OBJECT_BINARY_VALUE' ? Boolean(values[sid]) : Number(values[sid]);
    }
  };
  writeSensors();
  const nf = new NfClient({ baseUrl: fake.baseUrl, sleep: async () => {} });
  const ledger = new Ledger(fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-cosim-')));
  const runner = new Runner({ client: nf, ledger, config, plan, model, clock, fanOnMs: 0, confirmLive: true, sampleAgeS: 0, sleep: async () => {} });
  /** @type {Map<string, string>} uuid -> "equip:role" */
  const keyOf = new Map();
  for (const e of config.equipment) for (const [role, b] of Object.entries(e.points)) keyOf.set(/** @type {any} */ (b).uuid, `${e.id}:${role}`);
  const sourceOf = new Map(cat.points.map((p, i) => [uuidOf(i), p.sourceId]));
  /** @type {{ t: number, minute: number, phase: string, step: number, commanded: string[], v: Record<string, number>, raw: Record<string, number> }[]} */
  const samples = [];
  await runner.start('run_cosim');
  const max = o.maxMinutes || 60;
  for (let minute = 0; minute < max && !TERMINAL.has(runner.state.phase); minute += 1) {
    await runner.tick();
    // Present values and commanded points as the device would see them after the hook's writes.
    /** @type {Record<string, number>} */
    const pv = { ...values };
    const commanded = [];
    for (const [sid, { obj }] of objs) {
      if (!obj.commandable) continue;
      const val = obj.presentValue();
      pv[sid] = typeof val === 'boolean' ? (val ? 1 : 0) : Number(val);
      if (obj.slots.some((s) => s !== null && s !== undefined)) commanded.push(sid);
    }
    values = await stepCosim(client, cat, pv, commanded);
    writeSensors();
    clock.advance(60000);
    /** @type {Record<string, number>} */
    const vk = {};
    for (const [uuid, k] of keyOf) { const sid = sourceOf.get(uuid); if (sid && values[sid] !== undefined) vk[k] = values[sid]; }
    samples.push({ t: clock.now(), minute, phase: runner.state.phase, step: runner.state.stepIndex, commanded, v: vk, raw: { ...values } });
  }
  const leftover = [...objs.values()].filter(({ obj }) => obj.commandable && obj.slots.some((/** @type {any} */ s) => s !== null && s !== undefined)).length;
  await client.end().catch(() => {});
  await fake.close();
  return { info, config, plan, runner, samples, leftover, cat, baseline };
}

module.exports = { runLoop };
