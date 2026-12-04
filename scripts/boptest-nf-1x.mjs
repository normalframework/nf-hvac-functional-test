#!/usr/bin/env node
// Acceptance: BOPTEST plant through the BACnet sim-device into real NF airside at 1x wall time.
// Prerequisites: isolation probe PASS; nfft-sim-device with NFFT_SIM_ENGINE=boptest; airside scheduled on nf-nf-1.
//
//   node scripts/boptest-nf-1x.mjs --minutes 30 --out docs/ai/evidence/boptest-nf-1x.json
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { observedBoptestAdvance, readReadyBoptestSession } from './lib/boptest-session-proof.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), /** @type {[string, string][]} */ ([])));
const minutes = Number(args.minutes || 30);
const nf = (args['nf-url'] || process.env.NFFT_NF_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const out = args.out || 'docs/ai/evidence/boptest-nf-1x.json';
const pollMs = Number(args['poll-ms'] || 15000);
const nfContainer = args['nf-container'] || 'nf-nf-1';
const simContainer = args['sim-container'] || 'nfft-sim-device';
const pointPrefix = args['point-prefix'] || 'nfft-sim.rtu-1';
if (!Number.isFinite(minutes) || minutes < 1 || !Number.isFinite(pollMs) || pollMs < 1000) {
  throw new Error('minutes must be positive and poll-ms at least 1000');
}

const jsonHeaders = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function pointByName(name) {
  let offset = 0;
  while (true) {
    const page = await fetch(`${nf}/api/v1/point/query`, {
      method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ page_size: 500, page_offset: offset }),
      signal: AbortSignal.timeout(30000),
    });
    const j = await page.json();
    if (!page.ok || !Array.isArray(j.points)) throw new Error('Point query failed or returned an invalid inventory');
    const pts = j.points || [];
    const hit = pts.find((p) => p.name === name);
    if (hit) return hit;
    if (pts.length < 500) return null;
    offset += pts.length;
  }
}

function dockerCat(p) {
  return execFileSync('docker', ['exec', nfContainer, 'cat', p], { encoding: 'utf8', timeout: 20000 });
}

function boptestEngineFromSimDevice() {
  try {
    const raw = execFileSync('docker', ['exec', simContainer, 'cat', '/tmp/nfft-boptest-session.json'], { encoding: 'utf8', timeout: 20000 });
    const session = readReadyBoptestSession(JSON.parse(raw));
    if (!session) return { engine: null, error: 'BOPTEST session state is incomplete, mismatched, or not ready' };
    return session;
  } catch (e) {
    return { engine: null, error: e instanceof Error ? e.message : String(e) };
  }
}

// Re-read current inventory/routes. A saved PASS from a prior run is not current isolation evidence.
const isolationFile = `${out}.isolation.json`;
execFileSync(process.execPath, ['scripts/nf-isolation-probe.mjs', nf, isolationFile], {
  encoding: 'utf8', timeout: 120000, stdio: 'pipe',
});
const isolation = JSON.parse(fs.readFileSync(isolationFile, 'utf8'));
if (isolation.verdict !== 'PASS') {
  console.error(JSON.stringify({ ok: false, reason: 'isolation_not_pass', isolation: isolation.verdict }, null, 2));
  process.exit(2);
}

const enginePt = await pointByName(`${pointPrefix}.sim-engine`);
const oatPt = await pointByName(`${pointPrefix}.oat`);
const dspSpPt = await pointByName(`${pointPrefix}.dsp-sp`);
const datSpPt = await pointByName(`${pointPrefix}.dat-sp`);

const t0 = Date.now();
const deadline = t0 + minutes * 60 * 1000;
/** @type {any[]} */
const samples = [];
let consecutive = 0;
let maxConsecutive = 0;
let lastTs = null;
let faultSeen = false;
let recoverSeen = false;
/** @type {Set<string>} */
const distinctTs = new Set();
let sawWrite = false;
let sawReleaseOrNone = false;
let engine4Seen = false;
let plantAdvanceSeen = false;
let lastPlant = null;

while (Date.now() < deadline) {
  let status = null;
  try {
    status = JSON.parse(dockerCat('/var/nf/apps/nf-hvac-functional-test/app/local/airside-status.json'));
  } catch (e) {
    faultSeen = true;
    status = { error: e instanceof Error ? e.message : String(e) };
  }
  const plant = boptestEngineFromSimDevice();
  if (plant.engine === 4) engine4Seen = true;
  if (observedBoptestAdvance(lastPlant, plant)) plantAdvanceSeen = true;
  if (plant.engine === 4) lastPlant = plant;
  if (plant.error) faultSeen = true;

  const ahu = status && status.ahus && status.ahus[0];
  const ts = status && status.ts;
  const okTick = Boolean(ahu && status.engine === 'cdl' && (ahu.action === 'write' || ahu.action === 'dry_run' || ahu.action === 'none' || ahu.action === 'release'));
  if (ahu && ahu.action === 'write') sawWrite = true;
  if (ahu && (ahu.action === 'none' || ahu.action === 'release' || (ahu.writes || []).length === 0)) sawReleaseOrNone = true;
  if (okTick && ts && ts !== lastTs) {
    consecutive += 1;
    lastTs = ts;
    distinctTs.add(ts);
    if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    if (faultSeen) recoverSeen = true;
  } else if (status && status.error) {
    consecutive = 0;
    faultSeen = true;
  }

  samples.push({
    wall: new Date().toISOString(),
    status_ts: ts || null,
    action: ahu && ahu.action,
    reason: ahu && ahu.reason,
    requests: ahu && ahu.requests,
    setpoints: ahu && ahu.setpoints,
    plant,
    writes: ahu && ahu.writes ? ahu.writes.length : 0,
  });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({
    summary: {
      minutes_requested: minutes,
      elapsed_s: Math.round((Date.now() - t0) / 1000),
      max_consecutive_status_ticks: maxConsecutive,
      distinct_status_ticks: distinctTs.size,
      samples: samples.length,
      engine4_seen: engine4Seen,
      plant_advance_seen: plantAdvanceSeen,
      plant_last: plant,
      fault_seen: faultSeen,
      recover_seen: recoverSeen,
      saw_write: sawWrite,
      saw_release_or_idle: sawReleaseOrNone,
      isolation: isolation.verdict,
      point_uuids: {
        sim_engine: enginePt && enginePt.uuid,
        oat: oatPt && oatPt.uuid,
        dsp_sp: dspSpPt && dspSpPt.uuid,
        dat_sp: datSpPt && datSpPt.uuid,
      },
    },
    samples,
  }, null, 2));

  await new Promise((r) => setTimeout(r, pollMs));
}

const need = Math.min(minutes, 30);
const activityPass = distinctTs.size >= need && engine4Seen && plantAdvanceSeen && sawWrite && isolation.verdict === 'PASS';
// This collector does not yet establish physical freshness/response, release or an injected recovery.
// Keep activity useful without promoting it to end-to-end qualification.
const pass = false;
const summary = {
  ok: pass,
  verdict: 'INCOMPLETE',
  activity_pass: activityPass,
  missing_acceptance: ['fresh physical observations and cadence', 'confirmed applied-command response', 'confirmed release', 'injected fault and recovery', 'rendered UI correlation'],
  minutes_requested: minutes,
  elapsed_s: Math.round((Date.now() - t0) / 1000),
  max_consecutive_status_ticks: maxConsecutive,
  distinct_status_ticks: distinctTs.size,
  engine4_seen: engine4Seen,
  plant_advance_seen: plantAdvanceSeen,
  fault_seen: faultSeen,
  recover_seen: recoverSeen,
  saw_write: sawWrite,
  saw_release_or_idle: sawReleaseOrNone,
  note: activityPass
    ? `ACTIVITY ONLY: ${distinctTs.size} status ticks; complete physical/release/recovery/UI acceptance remains required`
    : `INCOMPLETE: need >=${need} distinct airside status timestamps, a ready BOPTEST session that advances, and at least one write`,
};
fs.writeFileSync(out, JSON.stringify({ summary, samples }, null, 2));
console.log(JSON.stringify(summary, null, 2));
process.exitCode = pass ? 0 : 1;
