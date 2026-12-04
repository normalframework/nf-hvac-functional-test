'use strict';
/**
 * One BACnet sim-device plant step backed by BOPTEST. Persists the BOPTEST session across step.js process
 * invocations (same pattern as NFFT_COSIM_STATE). Maps BOPTEST model equipment onto office catalog sourceIds
 * through an office map file (default: office_map_simple_air.json).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { BoptestBackend, uuidOf } = require('./boptest_backend.js');
const { ENGINE, engineLabel } = require('../../hooks/lib/sim/sim_eplus.js');
const { observationToSim } = require('../../hooks/lib/sim/boptest_bridge.js');

const HERE = __dirname;

/**
 * @param {string} [mapFile]
 */
function loadMap(mapFile) {
  const file = mapFile || process.env.NFFT_BOPTEST_MAP || path.join(HERE, 'office_map_simple_air.json');
  return { file, map: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

/**
 * @param {any} map
 */
function loadModel(map) {
  const modelPath = process.env.NFFT_BOPTEST_MODEL
    || path.join(HERE, map.model_file || 'models/boptest_multizone_office_simple_air.json');
  return { modelPath, model: JSON.parse(fs.readFileSync(modelPath, 'utf8')) };
}

/**
 * @param {string} stateFile
 * @returns {any | null}
 */
function readState(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) return null;
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('Saved BOPTEST state is not a session object; refusing a new selection');
  }
  return state;
}

/**
 * @param {string} stateFile
 * @param {any} state
 */
function writeState(stateFile, state) {
  if (!stateFile) return;
  const temp = `${stateFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify(state), { flag: 'wx' });
    fs.renameSync(temp, stateFile);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* keep the original persistence error */ }
    throw error;
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function stateIdentity({ baseUrl, model, modelPath, mapPath, rangePolicy }) {
  return {
    baseUrl,
    model_id: model.model_id,
    model_sha256: sha256File(modelPath),
    map_sha256: sha256File(mapPath),
    effective_model_sha256: crypto.createHash('sha256').update(JSON.stringify(model)).digest('hex'),
    range_policy: rangePolicy,
  };
}

function acquireStateLock(stateFile) {
  if (!stateFile) return null;
  const lockFile = `${stateFile}.lock`;
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  let fd;
  try {
    fd = fs.openSync(lockFile, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch { /* an incomplete lock stays busy */ }
    const ownerLabel = Number.isInteger(owner && owner.pid) ? ` (recorded PID ${owner.pid})` : '';
    throw new Error(`BOPTEST state has an existing lock${ownerLabel}: ${lockFile}; verify any in-flight advance, then reconcile and remove the lock explicitly`);
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, acquired_ms: Date.now() }));
    return { fd, lockFile };
  } catch (error) {
    try { fs.closeSync(fd); } catch { /* keep the original persistence error */ }
    try { fs.unlinkSync(lockFile); } catch { /* keep the original persistence error */ }
    throw error;
  }
}

function releaseStateLock(lock) {
  if (!lock) return;
  try { fs.closeSync(lock.fd); } finally { fs.unlinkSync(lock.lockFile); }
}

/**
 * Attach a previously selected BOPTEST testid so advance can continue without re-initialize.
 * @param {InstanceType<typeof BoptestBackend>} backend
 * @param {any} saved
 */
async function resume(backend, saved) {
  if (!saved || !saved.testid) return false;
  backend.testid = String(saved.testid);
  backend.simTime = Number(saved.sim_time);
  backend.seq = Number(saved.seq || 0);
  backend.state = 'running';
  backend.held = new Map(Object.entries(saved.held || {}).map(([k, v]) => [k, Number(v)]));
  const version = await backend.payload('GET', 'version');
  if (!version || version.version !== backend.model.backend_version) {
    throw new Error(`BOPTEST resumed server version ${version && version.version} does not match ${backend.model.backend_version}`);
  }
  backend.serverVersion = version.version;
  backend.inputs = await backend.payload('GET', `inputs/${backend.testid}`);
  backend.measurements = await backend.payload('GET', `measurements/${backend.testid}`);
  const cadence = Number(await backend.payload('GET', `step/${backend.testid}`));
  if (!Number.isFinite(cadence) || Math.abs(cadence - backend.stepSeconds) > 1e-6) {
    throw new Error(`BOPTEST resumed cadence ${cadence} s does not match configured ${backend.stepSeconds} s`);
  }
  backend.validateRuntimeInputRanges();
  if (saved.last_observation && Array.isArray(saved.last_observation.values)) {
    backend.last = {
      seq: saved.last_observation.seq,
      sim_time: saved.last_observation.sim_time,
      acquired_ms: saved.last_observation.acquired_ms,
      values: new Map(saved.last_observation.values),
    };
  }
  return true;
}

/**
 * @param {any} map
 * @param {string} officeEquip
 * @param {string} suffix
 */
function sourceId(map, officeEquip, suffix) {
  return `${officeEquip}.${suffix}`;
}

/**
 * Apply commanded office setpoints onto BOPTEST holds; advance one minute; return next office values.
 * @param {{ cat: any, values: Record<string, number>, commanded: Iterable<string>,
 *   baseUrl?: string, stateFile?: string, mapFile?: string, startTimeS?: number, fetchImpl?: typeof fetch,
 *   rangePolicy?: 'strict'|'intersect_declared_limits' }} o
 */
async function stepBoptestUnlocked(o) {
  const { map, file: mapPath } = loadMap(o.mapFile);
  const { model, modelPath } = loadModel(map);
  if (o.startTimeS !== null && o.startTimeS !== undefined && Number.isFinite(Number(o.startTimeS))) model.start_time_s = Number(o.startTimeS);
  else if (process.env.NFFT_BOPTEST_START_TIME_S) model.start_time_s = Number(process.env.NFFT_BOPTEST_START_TIME_S);

  const baseUrl = o.baseUrl || process.env.NFFT_BOPTEST_URL || 'http://127.0.0.1:18080';
  const stateFile = o.stateFile || process.env.NFFT_BOPTEST_STATE || '/tmp/nfft-boptest-session.json';
  const rangePolicy = o.rangePolicy || process.env.NFFT_BOPTEST_RANGE_POLICY || 'strict';
  const identity = stateIdentity({ baseUrl, model, modelPath, mapPath, rangePolicy });
  const backend = new BoptestBackend({
    baseUrl,
    model,
    timeoutMs: Number(process.env.NFFT_BOPTEST_TIMEOUT_MS || 60000),
    initTimeoutMs: Number(process.env.NFFT_BOPTEST_INIT_TIMEOUT_MS || 15 * 60000),
    selectTimeoutMs: Number(process.env.NFFT_BOPTEST_SELECT_TIMEOUT_MS || 15000),
    queueTimeoutMs: Number(process.env.NFFT_BOPTEST_QUEUE_TIMEOUT_MS || 180000),
    queuePollMs: Number(process.env.NFFT_BOPTEST_QUEUE_POLL_MS || 1000),
    rangePolicy,
    lifecycleHook: (phase, details = {}) => writeState(stateFile, {
      ...identity, ...details, phase, lifecycle_updated_ms: Date.now(),
    }),
    ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
  });

  let saved = readState(stateFile);
  let resumed = false;
  if (saved) {
    if (!Object.entries(identity).every(([key, value]) => saved[key] === value)) {
      throw new Error('Saved BOPTEST session identity does not match URL, model, or map; refusing unsafe resume');
    }
    if (saved.phase === 'select_in_flight' || saved.phase === 'selection_unknown') {
      throw new Error('BOPTEST selection outcome is unknown with no owned test ID; refusing another select until upstream expiry or explicit reconciliation');
    }
    if (['allocation_waiting', 'initializing', 'cleanup_required'].includes(saved.phase)) {
      if (typeof saved.testid !== 'string' || saved.testid.length === 0) {
        throw new Error('BOPTEST allocation recovery state has no test ID; refusing another select');
      }
      backend.testid = saved.testid;
      backend.state = 'starting';
      try {
        await backend.stop();
      } catch (error) {
        writeState(stateFile, {
          ...identity, phase: 'cleanup_required', testid: saved.testid,
          error: String(error instanceof Error ? error.message : error), lifecycle_updated_ms: Date.now(),
        });
        throw new Error(`Known BOPTEST allocation cleanup is still required; next tick will retry stopping its owned test ID (${error.message || error})`);
      }
      writeState(stateFile, { ...identity, phase: 'allocation_cleaned', testid: saved.testid, lifecycle_updated_ms: Date.now() });
      throw new Error('Stopped the previously allocated BOPTEST session; no new selection was sent on this tick');
    }
    if (saved.phase === 'allocation_cleaned') {
      saved = null;
    } else if (saved.testid && (!saved.phase || saved.phase === 'ready')) {
      resumed = await resume(backend, saved);
    } else {
      if (saved.testid && saved.phase && saved.phase !== 'ready') {
        throw new Error('Saved BOPTEST advance outcome is unknown or faulted; reconcile/stop the session before restarting');
      }
      throw new Error(`Saved BOPTEST state phase ${JSON.stringify(saved.phase)} is not safe to resume or reselect`);
    }
  }
  if (!resumed) {
    await backend.start();
  }

  const eqMap = map.equipment || {};
  const roleSuffix = map.role_suffix || {};
  const writable = new Set(map.writable_suffixes || ['dsp-sp', 'dat-sp']);
  const commanded = new Set(o.commanded || []);

  // Reverse: office sourceId -> bop uuid for writable setpoints
  /** @type {Map<string, string>} */
  const officeToBop = new Map();
  for (const e of model.equipment) {
    const officeEquip = eqMap[e.id];
    if (!officeEquip) continue;
    for (const [role, point] of Object.entries(e.points || {})) {
      const suffix = roleSuffix[role];
      if (!suffix) continue;
      const sid = sourceId(map, officeEquip, suffix);
      if (point.write) officeToBop.set(sid, uuidOf(e.id, role));
    }
  }

  // A rejected request releases all holds, advances once to send deactivation, checkpoints, and then fails.
  const rejected = [];
  for (const [sid, uuid] of officeToBop) {
    if (commanded.has(sid)) {
      if (typeof o.values[sid] !== 'number' || !Number.isFinite(o.values[sid])) {
        rejected.push({ source_id: sid, requested: o.values[sid], reason: 'command must be a finite number' });
        continue;
      }
      try {
        backend.hold(uuid, Number(o.values[sid]));
      } catch (error) {
        rejected.push({ source_id: sid, requested: Number(o.values[sid]), reason: String(error.message || error) });
      }
    } else if (backend.held.has(uuid) && !commanded.has(sid)) {
      backend.hold(uuid, null);
    }
  }

  const mappedWritable = new Set(officeToBop.keys());
  for (const sid of commanded) {
    if (!mappedWritable.has(sid)) rejected.push({ source_id: sid, requested: o.values[sid], reason: 'command is unsupported by the selected BOPTEST model map' });
  }
  if (rejected.length) backend.releaseAll();

  // Persist intent before a potentially applied network operation. A process crash or timeout must not let a
  // later step process silently reuse the old clock and send a second advance.
  writeState(stateFile, {
    ...identity, testid: backend.testid, sim_time: backend.simTime, seq: backend.seq,
    server_version: backend.serverVersion,
    effective_input_ranges: Object.fromEntries(backend.effectiveInputRanges),
    phase: 'advance_in_flight', held: Object.fromEntries(backend.held),
  });
  let step;
  try {
    step = await backend.advance();
  } catch (error) {
    writeState(stateFile, {
      ...identity, testid: backend.testid, sim_time: backend.simTime, seq: backend.seq,
      phase: 'advance_unknown', attempted_seq: backend.seq, command_receipt: backend.lastCommandReceipt,
      server_version: backend.serverVersion, effective_input_ranges: Object.fromEntries(backend.effectiveInputRanges),
      held: Object.fromEntries(backend.held), error: String(error.message || error),
    });
    throw error;
  }
  const obs = observationToSim(model, step.observation.values, step.observation.acquired_ms);

  /** @type {Record<string, number|null>} */
  const next = Object.fromEntries(Object.keys(o.values || {}).map((sid) => [sid, null]));
  for (const e of model.equipment) {
    const officeEquip = eqMap[e.id];
    if (!officeEquip) continue;
    for (const role of Object.keys(e.points || {})) {
      const suffix = roleSuffix[role];
      if (!suffix) continue;
      const key = `${e.id}.${role}`;
      const v = obs.values[key];
      if (v === null || v === undefined || !Number.isFinite(Number(v))) {
        next[sourceId(map, officeEquip, suffix)] = null;
        continue;
      }
      // Do not overwrite a commanded writable present value with the model echo when NF still holds the slot;
      // the commandable object's present value is already the command. Sensors always update.
      const sid = sourceId(map, officeEquip, suffix);
      if (writable.has(suffix) && commanded.has(sid)) {
        next[sid] = Number(o.values[sid]);
        continue;
      }
      next[sid] = Number(v);
    }
  }

  // Engine + clock on every mapped AHU (office rtu-1).
  for (const e of model.equipment) {
    if (e.type !== 'ahu') continue;
    const officeEquip = eqMap[e.id];
    if (!officeEquip) continue;
    next[`${officeEquip}.sim-engine`] = ENGINE.boptest;
    next[`${officeEquip}.sim-clock`] = Math.floor(Number(step.sim_time) / 60);
  }

  const checkpoint = {
    ...identity,
    phase: 'ready',
    baseUrl,
    model_id: model.model_id,
    model_path: modelPath,
    map_path: mapPath,
    testid: backend.testid,
    sim_time: backend.simTime,
    seq: backend.seq,
    server_version: backend.serverVersion,
    range_policy: backend.rangePolicy,
    effective_input_ranges: Object.fromEntries(backend.effectiveInputRanges),
    command_receipt: step.command_receipt,
    held: Object.fromEntries([...backend.held.entries()]),
    last_observation: {
      seq: step.observation.seq,
      sim_time: step.observation.sim_time,
      acquired_ms: step.observation.acquired_ms,
      values: [...step.observation.values.entries()],
    },
    label: engineLabel(ENGINE.boptest, {
      model_id: model.model_id,
      testcase: model.testcase,
      timestep_minutes: backend.stepSeconds / 60,
    }),
    wall_ms: step.wall_ms,
  };
  writeState(stateFile, checkpoint);

  if (rejected.length) {
    const detail = rejected.map((x) => `${x.source_id} requested ${x.requested}: ${x.reason}`).join('; ');
    throw new Error(`BOPTEST command rejected; all holds released and deactivated: ${detail}`);
  }

  return next;
}

async function stepBoptest(o) {
  const stateFile = o.stateFile || process.env.NFFT_BOPTEST_STATE || '/tmp/nfft-boptest-session.json';
  const lock = acquireStateLock(stateFile);
  try { return await stepBoptestUnlocked(o); } finally { releaseStateLock(lock); }
}

module.exports = { stepBoptest, loadMap, loadModel, readState, writeState, stateIdentity, acquireStateLock, releaseStateLock };
