import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCORER = path.join(ROOT, 'scripts/score-boptest-physics.mjs');

function runScore(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfft-boptest-score-'));
  const input = path.join(dir, 'run.json');
  try {
    fs.writeFileSync(input, JSON.stringify(run));
    const result = spawnSync(process.execPath, [SCORER, input], { encoding: 'utf8' });
    return { ...result, score: JSON.parse(result.stdout) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('physics scorer rejects an empty run even when zero command echoes match', () => {
  const result = runScore({ rows: [], summary: {
    model_id: 'empty', engine: 'cdl', steps_completed: 0, failure: null,
    dsp_command_applied: { steps_with_hold: 0, echo_equals_hold: 0 },
    sat_command_applied: { steps_with_hold: 0, echo_equals_hold: 0 },
  } });
  assert.equal(result.status, 1);
  assert.equal(result.score.status, 'inconclusive');
  assert.equal(result.score.echo.pass, true);
  assert.equal(result.score.gates.physical_coverage, false);
});

test('physics scorer passes only covered, excited physical tracking with release evidence', () => {
  const rows = Array.from({ length: 30 }, (_, i) => {
    const dsp = i < 15 ? 120 : 150;
    const sat = i < 15 ? 15 : 16;
    return {
      seq: i + 1, action: 'write', req_pressure: 3,
      dsp_sp_command: dsp, sat_sp_command: sat,
      dsp_model_pa: dsp + 10, dat_model_c: sat + 0.5, fan_derived: 1,
    };
  });
  const result = runScore({ rows, summary: {
    model_id: 'fixture', engine: 'cdl', steps_completed: rows.length, failure: null,
    dsp_command_applied: { steps_with_hold: rows.length, echo_equals_hold: rows.length },
    sat_command_applied: { steps_with_hold: rows.length, echo_equals_hold: rows.length },
    release: { dsp: { held: 150, echo_after_release: 100 }, sat: { held: 16, echo_after_release: 14 } },
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.score.status, 'pass');
  assert.ok(Object.values(result.score.gates).every(Boolean));
});

test('physics scorer fails a run whose physical response exceeds fixed acceptance bounds', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    seq: i + 1, action: 'write', req_pressure: 3,
    dsp_sp_command: i < 15 ? 120 : 150, sat_sp_command: i < 15 ? 15 : 16,
    dsp_model_pa: 300, dat_model_c: 25, fan_derived: 1,
  }));
  const result = runScore({ rows, summary: {
    model_id: 'fixture', engine: 'cdl', steps_completed: rows.length, failure: null,
    dsp_command_applied: { steps_with_hold: rows.length, echo_equals_hold: rows.length },
    sat_command_applied: { steps_with_hold: rows.length, echo_equals_hold: rows.length },
    release: { dsp: { held: 150, echo_after_release: 100 }, sat: { held: 16, echo_after_release: 16 } },
  } });
  assert.equal(result.status, 1);
  assert.equal(result.score.gates.physical_tracking, false);
  assert.equal(result.score.gates.release_observed, false);
});
