// The functional-test hook logic (Runner) closed around a co-sim plant stepped one minute at a time.
// CI uses the fake co-sim (sim-device/fake-cosim.js, NOT EnergyPlus). Set NFFT_EPLUS_COSIM_URL to a running
// sim-device/eplus/cosim_server.py to run the same loop on live EnergyPlus (the optional CI job does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const office = require('../hooks/lib/sim/sim_office.js');
const eplus = require('../hooks/lib/sim/sim_eplus.js');
const E = require('../hooks/lib/hvac/checks/evidence.js');
const { startFakeCosim } = require('../sim-device/fake-cosim.js');
const { engineCode, clockMinutes } = require('../sim-device/cosim-client.js');
const { runLoop } = require('./fixtures/cosim-loop.js');

const cat = sim.catalog(undefined, { layout: 'office' });
const L = office.LAYOUT;
const STEPS = [{ step_id: 'ahu.recirc', hold_minutes: 3, settle_minutes: 1 }, { step_id: 'vav.max_cool', hold_minutes: 3, settle_minutes: 1 }];

test('the co-sim binding comes from the layout data model: every box, air handler and plant, no built-in list', () => {
  const zones = L.zones.filter((z) => z.eplus_vav);
  assert.equal(Object.keys(eplus.VAV_TO_EPLUS).length, zones.length);
  for (const z of zones) assert.equal(eplus.VAV_TO_EPLUS[z.vav], z.eplus_vav);
  const binds = eplus.bindings(cat);
  assert.equal(binds.length, cat.points.length, 'every catalog point has a source');
  const eq = new Set(binds.map((b) => b.equipment_id));
  for (const a of L.ahus) assert.ok(eq.has(a.id));
  for (const p of L.hw_plants) assert.ok(eq.has(p.id));
  assert.equal(eplus.MODEL_ID, L.eplus.model_id);
  const label = eplus.engineLabel(eplus.ENGINE.energyplus);
  assert.ok(label.includes(L.eplus.model_id) && label.includes(String(L.eplus.energyplus_version)), label);
  assert.equal(eplus.engineLabel(eplus.ENGINE.energyplus, { model_id: 'other_model', energyplus_version: '25.1', timestep_minutes: 1 }), 'EnergyPlus 25.1 live 1-min co-sim, model other_model');
  assert.match(eplus.engineLabel(eplus.ENGINE.js), /not EnergyPlus/);
  assert.match(eplus.engineLabel(eplus.ENGINE.fake), /not EnergyPlus/);
  const fan = eplus.fanCurve(L.ahus[0].id);
  assert.equal(fan.designFlowM3s, L.eplus.ahus[L.ahus[0].id].design_supply_m3s);
  // Every point is labelled by where its value comes from; synthetic ones are few and named.
  const synthetic = cat.points.filter((p) => p.simSource === 'synthetic').map((p) => p.sourceId).sort();
  assert.deepEqual(synthetic, ['hw-plant-1.dp', 'hw-plant-1.pump-speed-fb', 'rtu-1.dsp', 'rtu-1.sf-speed-fb']);
});

test('uncommanded points release their actuator; commanded ones go out in SI with the co-sim equipment id', () => {
  const binds = eplus.bindings(cat);
  const box = L.zones[0];
  const v = { ...sim.initialValues(cat), [`${box.vav}.flow-sp`]: box.max_flow_ls, 'rtu-1.oa-dmp-cmd': 0 };
  const rows = eplus.actuatorRows(binds, v, [`${box.vav}.flow-sp`, 'rtu-1.oa-dmp-cmd']);
  const get = (eq, role) => rows.find((r) => r.equipment_id === eq && r.role_id === role);
  assert.deepEqual(get(box.eplus_vav, 'discharge_air_volume_flow_rate_setpoint'), { equipment_id: box.eplus_vav, role_id: 'discharge_air_volume_flow_rate_setpoint', value: box.max_flow_ls, unit: 'L/s' });
  assert.equal(get('rtu-1', 'outdoor_air_intake_damper_position_command').value, 0);
  assert.equal(get('rtu-1', 'cooling_valve_position_command').value, null);
  assert.equal(get(L.zones[1].eplus_vav, 'discharge_air_volume_flow_rate_setpoint').value, null);
  assert.ok(!rows.some((r) => r.role_id === 'supply_fan_speed_command'), 'fan speed is not actuated (the model runs its own fan)');
});

test('engine codes: only a live EnergyPlus session counts as EnergyPlus; the clock is the simulated minute', () => {
  assert.equal(engineCode({ engine: 'energyplus', mode: 'live' }), eplus.ENGINE.energyplus);
  assert.equal(engineCode({ engine: 'energyplus', mode: 'replay' }), eplus.ENGINE.external);
  assert.equal(engineCode({ engine: 'fake', mode: 'fake' }), eplus.ENGINE.fake);
  assert.equal(clockMinutes('07-21T13:01'), (181 + 20) * 1440 + 13 * 60 + 1);
});

test('the fake co-sim rejects a model it does not have', async () => {
  const f = await startFakeCosim();
  try {
    const res = await fetch(`${f.url}/v1/sessions`, { method: 'POST', body: JSON.stringify({ model_id: 'no_such_model' }) });
    assert.equal(res.status, 400);
  } finally {
    await f.close();
  }
});

/** Checks shared by the fake and the live EnergyPlus run. @param {Awaited<ReturnType<typeof runLoop>>} r */
function assertHookDrivesPlant(r) {
  assert.equal(r.runner.state.phase, 'COMPLETE', r.runner.state.reason);
  assert.equal(r.leftover, 0, 'every override released');
  const ahuId = r.config.equipment.find((e) => e.type === 'ahu').id;
  const recirc = r.samples.filter((s) => s.step === 0);
  const maxCool = r.samples.filter((s) => s.step === 1);
  assert.ok(recirc.length >= 3 && maxCool.length >= 2);
  // ahu.recirc: before the hook, the model's own economizer brings in outside air; the step after the hook's
  // command the plant's outside-air fraction is 0 and mixed air is return air.
  assert.ok(r.baseline['rtu-1.oa-dmp'] > 5, `baseline OA ${r.baseline['rtu-1.oa-dmp']}`);
  assert.ok(recirc[0].commanded.includes('rtu-1.oa-dmp-cmd'));
  assert.ok(recirc[0].raw['rtu-1.oa-dmp'] < 0.5, `OA after command ${recirc[0].raw['rtu-1.oa-dmp']}`);
  for (const s of recirc) assert.ok(Math.abs(s.raw['rtu-1.mat'] - s.raw['rtu-1.rat']) < 0.3);
  const rc = E.recircChecks(recirc, ahuId);
  assert.ok(rc.every((c) => c.status === 'pass'), JSON.stringify(rc));
  // vav.max_cool: the step after a box's airflow command its flow is at its design maximum (the model's minimum-flow
  // schedule is the actuator, so this is a floor the box reaches, not setpoint tracking).
  const vavs = L.zones.filter((z) => z.eplus_vav).map((z) => z.vav);
  const before = r.samples[r.samples.indexOf(maxCool[0]) - 1];
  const hit = maxCool.find((s) => vavs.filter((x) => s.commanded.includes(`${x}.flow-sp`) || s.commanded.includes(`${x}.purge-cmd`)).length >= 30);
  assert.ok(hit, 'the hook commanded the boxes');
  let raised = 0;
  for (const z of L.zones.filter((x) => x.eplus_vav)) {
    if (!hit.commanded.includes(`${z.vav}.flow-sp`) && !hit.commanded.includes(`${z.vav}.purge-cmd`)) continue;
    assert.ok(hit.raw[`${z.vav}.flow`] >= 0.9 * z.max_flow_ls, `${z.vav} ${hit.raw[`${z.vav}.flow`]} of ${z.max_flow_ls}`);
    if (before.raw[`${z.vav}.flow`] < 0.9 * z.max_flow_ls) raised += 1;
  }
  assert.ok(raised > 0, 'some box was below its maximum before the command');
  return { recirc, maxCool, hit };
}

test('hook loop on the fake co-sim: recirc and max cooling commands change the next step', async () => {
  const f = await startFakeCosim();
  try {
    const r = await runLoop({ cosimUrl: f.url, steps: STEPS });
    assert.equal(r.info.engine, 'fake');
    assertHookDrivesPlant(r);
    assert.ok(r.samples.every((s) => s.raw['rtu-1.sim-engine'] === eplus.ENGINE.fake));
    const clocks = r.samples.map((s) => s.raw['rtu-1.sim-clock']);
    assert.ok(clocks.every((c, i) => i === 0 || c === clocks[i - 1] + 1), 'one simulated minute per step');
  } finally {
    await f.close();
  }
});

const LIVE = process.env.NFFT_EPLUS_COSIM_URL;
test('hook loop on live EnergyPlus (NFFT_EPLUS_COSIM_URL)', { skip: !LIVE && 'set NFFT_EPLUS_COSIM_URL to a running sim-device/eplus/cosim_server.py' }, async () => {
  const r = await runLoop({ cosimUrl: String(LIVE), steps: STEPS });
  assert.equal(r.info.engine, 'energyplus');
  assert.equal(r.info.mode, 'live');
  assert.equal(r.info.model_id, L.eplus.model_id);
  const { hit } = assertHookDrivesPlant(r);
  assert.ok(r.samples.every((s) => s.raw['rtu-1.sim-engine'] === eplus.ENGINE.energyplus));
  console.log(`live EnergyPlus ${r.info.energyplus_version}, model ${r.info.model_id}, ${r.samples.length} one-minute steps; box flows at max cooling: ${L.zones.slice(0, 3).map((z) => `${z.vav} ${hit.raw[`${z.vav}.flow`]}/${z.max_flow_ls} L/s`).join(', ')}`);
});

/** hw.reheat_max: within two steps of the hook opening every reheat valve the plant carries hot water and boxes heat. */
function assertReheatDrivesPlant(r) {
  assert.equal(r.runner.state.phase, 'COMPLETE', r.runner.state.reason);
  assert.equal(r.leftover, 0);
  const plant = L.hw_plants[0].id;
  const design = L.eplus.hw_plants[plant].pump_design_flow_ls;
  assert.ok(r.baseline[`${plant}.hw-flow`] < 0.1 * design, 'no reheat before the test (summer afternoon)');
  const step = r.samples.filter((s) => s.step === 0);
  const first = step.findIndex((s) => s.commanded.filter((c) => c.endsWith('.rh-cmd')).length >= 30);
  assert.ok(first >= 0, 'the hook commanded the reheat valves');
  const after = step[Math.min(first + 1, step.length - 1)];
  assert.ok(after.raw[`${plant}.hw-flow`] > 0.8 * design, `HW flow ${after.raw[`${plant}.hw-flow`]} of ${design} L/s`);
  assert.ok(after.raw[`${plant}.blr-fire`] > 50, 'boiler fires');
  const box = L.zones[0].vav;
  assert.ok(after.raw[`${box}.dat`] - after.raw['rtu-1.dat'] >= 5, `reheat rise ${after.raw[`${box}.dat`] - after.raw['rtu-1.dat']} K`);
}

const WATER = [{ step_id: 'hw.reheat_max', hold_minutes: 4, settle_minutes: 1 }];
test('hook loop on the fake co-sim: reheat valve commands bring hot-water flow and box heat', async () => {
  const f = await startFakeCosim();
  try {
    assertReheatDrivesPlant(await runLoop({ cosimUrl: f.url, steps: WATER }));
  } finally {
    await f.close();
  }
});

test('hook loop on live EnergyPlus: reheat (NFFT_EPLUS_COSIM_URL)', { skip: !LIVE && 'set NFFT_EPLUS_COSIM_URL' }, async () => {
  const r = await runLoop({ cosimUrl: String(LIVE), steps: WATER });
  assert.equal(r.info.engine, 'energyplus');
  assertReheatDrivesPlant(r);
});
