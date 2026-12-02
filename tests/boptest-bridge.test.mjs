import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { observationToSim, ENGINE_BOPTEST } = require('../hooks/lib/sim/boptest_bridge.js');
const { engineInfo } = require('../static/overview-model.js');
const Psychro = require('../static/psychro-model.js');

test('boptest bridge tags engine 4 and preserves model_state quality keys', () => {
  const model = JSON.parse(fs.readFileSync(path.join(ROOT, 'sim-device/boptest/models/boptest_multizone_office_simple_air.json'), 'utf8'));
  const values = new Map([
    ['bop:ahu_1.discharge_air_temperature', { value: 14.2, source: 'model_state' }],
    ['bop:ahu_1.discharge_air_static_pressure_setpoint', { value: 120, source: 'model_input_echo' }],
  ]);
  const obs = observationToSim(model, values, 123456);
  assert.equal(obs.engine, ENGINE_BOPTEST);
  assert.equal(obs.engine, 4);
  assert.match(obs.label, /BOPTEST/);
  assert.equal(obs.values['ahu_1.sim-engine'], 4);
  assert.equal(obs.quality['ahu_1.discharge_air_temperature'].source, 'model_state');
  assert.equal(obs.quality['ahu_1.discharge_air_temperature'].source_time_ms, 123456);
  assert.match(obs.label, /60-s/);
  assert.match(obs.label, /declared stack: Modelica Buildings VAVReheat; Modelica Buildings thermal-zone model/);
  assert.doesNotMatch(obs.label, /not EnergyPlus/);
  assert.equal(obs.quality['ahu_1.supply_fan_operating_status'].status, 'missing');
});

test('overview and psychro label the declared BOPTEST stack without guessing from its testcase name', () => {
  const info = engineInfo({ value: 4, model: 'multizone_office_complex_air', version: '', timestep: 1, identityStatus: 'configured_unverified' });
  assert.equal(info.kind, 'boptest');
  assert.match(info.label, /declared stack: unspecified/);
  assert.match(info.label, /FMU identity unverified/);
  const complex = JSON.parse(fs.readFileSync(path.join(ROOT, 'sim-device/boptest/models/boptest_multizone_office_complex_air.json'), 'utf8'));
  const complexInfo = engineInfo({ value: 4, model: complex.model_id, timestepSeconds: complex.step_seconds, physicsStack: complex.physics_stack });
  assert.match(complexInfo.label, /Modelica; Spawn-coupled EnergyPlus; EnergyPlus 9\.6/);
  assert.doesNotMatch(complexInfo.label, /native API/);
  const q = Psychro.qualityOf({ value: 20, point: 'oat', simSource: 'model_state' }, { sim: true, engine: 4 });
  assert.equal(q.q, 'boptest');
  const echo = Psychro.qualityOf({ value: 120, point: 'dsp', simSource: 'model_input_echo' }, { sim: true, engine: 4 });
  assert.equal(echo.q, 'derived');
});
