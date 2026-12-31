// Lesson 10: Normal Framework hook that owns one BOPTEST session and publishes it as NF virtual points.
//
// BOPTEST (IBPSA project1-boptest 0.9.0) runs on the Windows workstation in Docker. This hook runs inside
// Normal Framework (edge gateway on the bench) and calls the BOPTEST REST API over the LAN, following the client
// contract in normalframework/boptest-sdk (docs/CLIENT_CONTRACT.md): async select, bounded waits, one advance
// at a time, check the returned model time, active zero vs release, stop the session you own.
//
// Trigger on demand:  POST /api/v1/apps/boptest-twin/hooks/boptest-twin   {"action": "step", ...}
// Actions: start | step | pause | resume | release | setpoint | fan | kpi | publish | stop | status
// start takes: boptest_url, owner, mode, heat_sp_c, cool_sp_c, setback_c, period, step_s (60-3600), profile (JSON), binding (JSON),
//   takeover, queue_wait_s (how long to wait for a free BOPTEST worker)
// fan takes: fan = auto | on. It overwrites the fan input of the test case, when the case profile names one.
//
// Rules this hook keeps:
//   - status only reads. It never writes points, clears an error or releases the guard.
//   - the guard covers the action AND the publication of its result; a second action is refused meanwhile.
//   - a failed publication is retried with the same values, timestamp and sample id. It never causes an advance.
//   - an advance with an unknown outcome is never repeated; stop the session or start a new one.
//   - the BOPTEST testid is dropped only after BOPTEST confirms that the session is gone.
//   - one session, because BOPTEST has one worker. A second owner is refused unless it asks for takeover.
//   - session state lives in this process. instance_id changes when Normal Framework restarts the hook, and
//     nothing is restored: the test has to be stopped by id and started again.
'use strict';

// Copy of labs/tutorial10/profiles/bestest_hydronic_heat_pump.v1.json; a test keeps the two equal.
const DEFAULT_PROFILE = {
  profile: 'bestest_hydronic_heat_pump',
  profile_version: 1,
  description: 'Heating-only house with an air-source heat pump and a radiant floor. Settings of the Lesson 10 bench.',
  boptest_version: '0.9.0',
  testcase: 'bestest_hydronic_heat_pump',
  scenario: {
    time_period: 'peak_heat_day',
    electricity_price: 'constant'
  },
  step_s: 900,
  setpoints_c: {
    heat: 21,
    cool: 24,
    setback: 16
  },
  band_k: 0.5,
  modes: [
    'baseline',
    'cdl',
    'setback'
  ],
  cooling: 'unsupported',
  signals: {
    zone_temp: {
      point: 'reaTZon_y',
      unit: 'K',
      required: true
    },
    outdoor_temp: {
      point: 'weaSta_reaWeaTDryBul_y',
      unit: 'K',
      required: true
    },
    supply_water_temp: {
      point: 'reaTSup_y',
      unit: 'K',
      required: false
    },
    hp_power: {
      point: 'reaPHeaPum_y',
      unit: 'W',
      required: false
    },
    floor_heat: {
      point: 'reaQFloHea_y',
      unit: 'W',
      required: true
    },
    schedule_setpoint: {
      point: 'reaTSetHea_y',
      unit: 'K',
      required: false
    }
  },
  overwrite: {
    value: 'oveTSet_u',
    activate: 'oveTSet_activate',
    unit: 'K'
  },
  fan: {
    value: 'oveFan_u',
    activate: 'oveFan_activate',
    power: 'reaPFan_y',
    role: 'heat pump outdoor (evaporator) fan'
  },
  fpt: {
    hours: 6,
    recovery_hours: 6,
    settle_s: 14400,
    min_response_k: 1,
    min_gap_k: 0.5
  }
};

// Which thermostat this is. tests/test_thermostat_parity.py compares it with a recorded run of the CDL FMU.
const THERMOSTAT = {
  route: 'hand port', source_model: 'labs/tutorial02/models/HeatingThermostat.mo',
  parity_trace: 'labs/tutorial02/models/thermostat_trace.json',
};
const HOOK_REVISION = 'source'; // deploy_nf.py stamps the SHA-256 of this file here
const MODES = ['baseline', 'cdl', 'setback']; // bop_mode publishes the index
const UNITS = { zone_temp: 'K', outdoor_temp: 'K', supply_water_temp: 'K', hp_power: 'W', floor_heat: 'W', schedule_setpoint: 'K' };
const MAX_BATCH = 192;
const STOP_TIMEOUT_MS = 60000;
const STEP_LIMITS_S = [60, 3600]; // BOPTEST itself only refuses negative steps
const QUEUE_WAIT_S = 30; // a free worker picks a test up within seconds; longer means another test holds it
const ANSWER_CHARS = 6000; // one log event carries at most this much of the answer
const INSTANCE_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

const session = {
  testid: null, url: null, owner: null, status: 'idle', mode: 'cdl', profile: DEFAULT_PROFILE, binding: null, stepS: null,
  period: DEFAULT_PROFILE.scenario.time_period, heatSpC: DEFAULT_PROFILE.setpoints_c.heat,
  coolSpC: DEFAULT_PROFILE.setpoints_c.cool, setbackC: DEFAULT_PROFILE.setpoints_c.setback,
  memory: { heating: false, cooling: false }, // hysteresis state after the last APPLIED decision
  sample: null, intervals: [], release: null, steps: 0, seq: 0, sampleId: 0, error: null, kpi: null,
  startTime: null, busy: false, busyAction: null, testDouble: false,
  pending: [], publication: null, result: null, limits: null,
  fan: 'auto', fanSupported: false, fanTouched: false,
};

const kToC = (k) => k - 273.15;
const cToK = (c) => c + 273.15;
const round = (x, n = 3) => Math.round(x * 10 ** n) / 10 ** n;
const clone = (x) => (x === undefined ? null : JSON.parse(JSON.stringify(x)));
const message = (e) => String(e && e.message ? e.message : e);

function deepFreeze(x) {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x);
    Object.values(x).forEach(deepFreeze);
  }
  return x;
}

function num(args, key, fallback) {
  if (!args || args[key] === undefined || args[key] === '') return fallback;
  const v = Number(args[key]);
  if (!Number.isFinite(v)) throw new Error(key + ' must be a number');
  return v;
}

function modeArg(args, fallback) {
  const mode = args.mode === undefined || args.mode === '' ? fallback : String(args.mode);
  if (!MODES.includes(mode)) throw new Error('unknown mode ' + mode + '; use ' + MODES.join(', '));
  return mode;
}

function jsonArg(args, key) {
  if (args[key] === undefined || args[key] === '') return null;
  if (typeof args[key] === 'object') return clone(args[key]);
  try { return JSON.parse(args[key]); } catch (e) { throw new Error(key + ' is not JSON'); }
}

const want = (ok, text) => { if (!ok) throw new Error('case profile: ' + text); };
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

/** Check a case profile before anything is started. */
function checkProfile(p) {
  want(p && typeof p === 'object' && p.profile && Number.isInteger(p.profile_version), 'profile and profile_version are required');
  want(p.boptest_version && p.testcase && p.scenario && p.scenario.time_period, 'boptest_version, testcase and scenario are required');
  want(finite(p.step_s) && p.step_s > 0, 'step_s must be more than zero');
  want(finite(p.band_k) && p.band_k > 0, 'band_k must be more than zero');
  want(Array.isArray(p.modes) && p.modes.length && p.modes.every((m) => MODES.includes(m)), 'modes must come from ' + MODES.join(', '));
  want(p.cooling === 'unsupported', 'this supervisor only writes a heating setpoint, so cooling must be unsupported');
  checkSetpoints(p.setpoints_c || {});
  for (const [name, unit] of Object.entries(UNITS)) {
    const s = (p.signals || {})[name];
    want(s && s.point && s.unit === unit, 'signal ' + name + ' needs a point in ' + unit);
  }
  want(p.signals.zone_temp.required === true, 'zone_temp must be required');
  const o = p.overwrite || {};
  const stem = String(o.value || '').replace(/_u$/, '');
  want(o.unit === 'K' && stem && o.value === stem + '_u' && o.activate === stem + '_activate', 'overwrite needs a matching _u and _activate pair in K');
  want(!p.fan || (p.fan.value && p.fan.activate && p.fan.power), 'fan needs value, activate and power');
  return p;
}

function checkSetpoints({ heat, cool, setback }) {
  want([heat, cool, setback].every(finite), 'heat, cool and setback setpoints must be numbers');
  want(setback <= heat && heat < cool, 'setpoints must satisfy setback <= heat < cool');
}

/** Compare the profile with what this test case declares. Runs before the first advance. */
function checkCapabilities(profile, inputs, measurements, setpointsC) {
  for (const [name, s] of Object.entries(profile.signals)) {
    const m = measurements[s.point];
    want(m || !s.required, 'test case has no measurement ' + s.point + ' for ' + name);
    want(!m || m.Unit === s.unit, s.point + ' is in ' + (m && m.Unit) + ', expected ' + s.unit);
  }
  const { value, activate, unit } = profile.overwrite;
  want(inputs[value] && inputs[activate], 'test case can not overwrite ' + value + ' with ' + activate);
  want(inputs[value].Unit === unit, value + ' is in ' + inputs[value].Unit + ', expected ' + unit);
  const { Minimum: low, Maximum: high } = inputs[value];
  for (const c of setpointsC) {
    want((!finite(low) || cToK(c) >= low) && (!finite(high) || cToK(c) <= high), c + ' C is outside the limits of ' + value);
  }
}

/** Optional point binding: NF points by UUID for one site and one piece of equipment. */
function checkBinding(b) {
  if (!b) return null;
  if (!b.site || !b.equipment || !b.points || typeof b.points !== 'object') throw new Error('binding needs site, equipment and points');
  const ids = Object.values(b.points);
  if (!ids.length || ids.some((id) => typeof id !== 'string' || !id)) throw new Error('binding points must map labels to UUIDs');
  if (new Set(ids).size !== ids.length) throw new Error('binding uses one UUID for two signals');
  return b;
}

const signal = (sample, name) => (sample || {})[session.profile.signals[name].point];

// --- BOPTEST REST -------------------------------------------------------------------------------
// error.outcome: 'rejected' = BOPTEST answered and did not act; 'unknown' = it may have acted.
function restError(text, outcome, httpStatus) {
  return Object.assign(new Error(text), { outcome, httpStatus });
}

async function boptestAt(base, method, path, body, timeoutMs = 60000) {
  let res;
  let text;
  try {
    res = await fetch(base + '/' + path, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    throw restError('BOPTEST ' + method + ' ' + path + ': ' + message(e), 'unknown');
  }
  if (!res.ok) {
    throw restError('BOPTEST ' + method + ' ' + path + ': HTTP ' + res.status + ' ' + text.slice(0, 200),
      res.status >= 400 && res.status < 500 ? 'rejected' : 'unknown', res.status);
  }
  if (path.startsWith('stop/')) return text;
  let json;
  try { json = JSON.parse(text); } catch (e) { throw restError('BOPTEST ' + method + ' ' + path + ': not JSON', 'unknown'); }
  if (json && typeof json === 'object' && 'status' in json && json.status !== 200) {
    throw restError('BOPTEST ' + method + ' ' + path + ': ' + (json.message || json.status),
      json.status >= 400 && json.status < 500 ? 'rejected' : 'unknown', json.status);
  }
  return json;
}

const boptest = (method, path, body, timeoutMs) => boptestAt(session.url, method, path, body, timeoutMs);

async function payload(method, path, body, timeoutMs) {
  const json = await boptest(method, path, body, timeoutMs);
  if (!json || typeof json !== 'object' || !('payload' in json)) {
    throw restError('BOPTEST ' + method + ' ' + path + ': no payload', 'unknown');
  }
  return json.payload;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isGone = (e) => e.outcome === 'rejected' && /invalid testid|testid not valid/i.test(e.message);

/** Stop one test and confirm it. If the stop answer is lost, ask BOPTEST whether the test still exists. */
async function confirmStop(url, testid) {
  try {
    await boptestAt(url, 'PUT', 'stop/' + testid, undefined, STOP_TIMEOUT_MS);
    return 'stopped';
  } catch (e) {
    if (isGone(e)) return 'already_gone';
    try {
      await boptestAt(url, 'GET', 'status/' + testid, undefined, STOP_TIMEOUT_MS);
    } catch (probe) {
      if (isGone(probe)) return 'reconciled_gone';
    }
    throw new Error('stop of ' + testid + ' is not confirmed, keeping ownership: ' + e.message);
  }
}

async function stopSession() {
  if (!session.testid) return 'no_session';
  try {
    const how = await confirmStop(session.url, session.testid);
    session.testid = null;
    return how;
  } catch (e) {
    session.status = 'stop_unconfirmed';
    throw e;
  }
}

async function startSession(args) {
  // Check the request first, so that a bad request cannot disturb a running session.
  const profile = checkProfile(jsonArg(args, 'profile') || clone(DEFAULT_PROFILE));
  const binding = checkBinding(jsonArg(args, 'binding'));
  const url = String(args.boptest_url || session.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) throw new Error('boptest_url is required, e.g. http://192.168.1.50:5000');
  const mode = modeArg(args, 'cdl');
  want(profile.modes.includes(mode), 'mode ' + mode + ' is not allowed');
  const heatSpC = num(args, 'heat_sp_c', profile.setpoints_c.heat);
  const setbackC = num(args, 'setback_c', profile.setpoints_c.setback);
  const coolSpC = num(args, 'cool_sp_c', profile.setpoints_c.cool); // CDL cooling call only, the plant never sees it
  checkSetpoints({ heat: heatSpC, cool: coolSpC, setback: setbackC });
  const waitS = num(args, 'wait_s', 600);
  const queueWaitS = num(args, 'queue_wait_s', QUEUE_WAIT_S);
  const stepS = num(args, 'step_s', profile.step_s);
  if (args.step_s !== undefined && args.step_s !== '') {
    want(Number.isInteger(stepS) && stepS >= STEP_LIMITS_S[0] && stepS <= STEP_LIMITS_S[1], 'step_s must be a whole number from ' + STEP_LIMITS_S.join(' to '));
  }
  await stopSession(); // throws, and starts nothing, while the previous test is not confirmed stopped
  Object.assign(session, {
    url, mode, profile, binding, heatSpC, coolSpC, setbackC, stepS: null,
    period: String(args.period || profile.scenario.time_period), owner: args.owner ? String(args.owner) : null,
    memory: { heating: false, cooling: false }, sample: null, intervals: [], release: null, steps: 0, kpi: null,
    error: null, startTime: null, pending: [], publication: null, status: 'starting',
    fan: 'auto', fanSupported: false, fanTouched: false,
  });
  try {
    const version = await payload('GET', 'version');
    if (version.version !== profile.boptest_version) throw new Error('expected BOPTEST ' + profile.boptest_version + ', got ' + version.version);
    session.testDouble = version.test_double === true;
    const selected = await boptest('POST', 'testcases/' + profile.testcase + '/select-async', undefined, 120000);
    if (!selected || !selected.testid) throw new Error('select-async returned no testid');
    session.testid = String(selected.testid);
    const deadline = Date.now() + waitS * 1000;
    const queueDeadline = Date.now() + queueWaitS * 1000;
    for (;;) {
      const st = await boptest('GET', 'status/' + session.testid);
      if (String(st).toLowerCase() === 'running') break;
      if (String(st).toLowerCase() === 'queued' && Date.now() > queueDeadline) {
        throw new Error('the BOPTEST worker is busy with another test (still queued after ' + queueWaitS + ' s); stop that test, then start again');
      }
      if (Date.now() > deadline) throw new Error('session still ' + st + ' after waiting');
      await sleep(2000);
    }
    const inputs = await payload('GET', 'inputs/' + session.testid);
    const measurements = await payload('GET', 'measurements/' + session.testid);
    session.limits = (temps) => checkCapabilities(profile, inputs, measurements, temps);
    session.limits([heatSpC, setbackC]);
    session.fanSupported = Boolean(profile.fan && inputs[profile.fan.value] && inputs[profile.fan.activate] && measurements[profile.fan.power]);
    await payload('PUT', 'scenario/' + session.testid, { ...profile.scenario, time_period: session.period }, 600000);
    await payload('PUT', 'step/' + session.testid, { step: stepS });
    const step = Number(await payload('GET', 'step/' + session.testid));
    if (!(Math.abs(step - stepS) <= 1e-6)) throw new Error('step is ' + step + ', expected ' + stepS);
    session.stepS = step; // the negotiated value; everything below derives from it
    session.sample = await advance({}); // one uncommanded step gives the first measurements
    session.startTime = session.sample.time;
    session.status = 'running';
  } catch (e) {
    session.status = 'failed';
    try { await stopSession(); } catch (cleanup) { e.message += '; cleanup: ' + cleanup.message; }
    throw e;
  }
}

async function advance(signals) {
  const before = session.sample ? session.sample.time : null;
  const sample = await payload('POST', 'advance/' + session.testid, signals, 300000);
  if (!sample || !Number.isFinite(sample.time)) throw new Error('advance returned no finite model time');
  if (before !== null && Math.abs(sample.time - before - session.stepS) > 1e-6) {
    throw new Error('model time moved from ' + before + ' to ' + sample.time + ', expected ' + session.stepS + ' s');
  }
  if (!Number.isFinite(signal(sample, 'zone_temp'))) throw new Error('zone temperature missing or non-finite');
  return sample;
}

// --- Lesson 2 CDL thermostat (HeatingThermostat.mo) ---------------------------------------------
// Pure: the caller decides when the returned memory is committed.
function thermostat(memory, heatSpC, coolSpC, zoneC, bandK = DEFAULT_PROFILE.band_k) {
  const uHeat = heatSpC - zoneC;
  const uCool = zoneC - coolSpC;
  return {
    heating: uHeat > bandK ? true : uHeat < -bandK ? false : memory.heating,
    cooling: uCool > bandK ? true : uCool < -bandK ? false : memory.cooling,
  };
}

const decide = (memory, sample) => thermostat(memory, session.heatSpC, session.coolSpC, kToC(signal(sample, 'zone_temp')), session.profile.band_k);

/** Fan part of the overwrite. Nothing is sent until the fan was touched once in this session. */
function fanOverride() {
  if (!session.fanSupported || !session.fanTouched) return {};
  const { value, activate } = session.profile.fan;
  return session.fan === 'on' ? { [value]: 1, [activate]: 1 } : { [activate]: 0 };
}

/** Overwrite for one interval. In baseline and setback modes the thermostat call is advisory only. */
function override(call) {
  const { value, activate } = session.profile.overwrite;
  if (session.mode === 'baseline') return { [activate]: 0, ...fanOverride() };
  const target = session.mode === 'cdl' && call.heating ? session.heatSpC : session.setbackC;
  return { [value]: round(cToK(target), 2), [activate]: 1, ...fanOverride() };
}

/** Advance one interval and record the command that was applied separately from the decision that follows. */
async function stepOnce() {
  const start = session.sample;
  const prior = { ...session.memory };
  const applied = decide(prior, start);
  const signals = override(applied);
  let sample;
  try {
    sample = await advance(signals);
  } catch (e) {
    // Without an answer the model may or may not have moved, so this session is never advanced again.
    session.status = e.outcome === 'unknown' ? 'advance_unknown' : 'failed';
    throw e;
  }
  session.sample = sample;
  session.memory = applied;
  session.steps += 1;
  const release = session.release;
  const { activate } = session.profile.overwrite;
  if (release && !release.applied && signals[activate] === 0) {
    release.returned_activate = Number.isFinite(sample[activate]) ? sample[activate] : null;
    release.applied = release.returned_activate === 0;
    release.applied_start_s = start.time;
    release.applied_end_s = sample.time;
  }
  return {
    index: session.steps,
    start_time_s: start.time,
    input_temp_k: signal(start, 'zone_temp'),
    input_temp_c: round(kToC(signal(start, 'zone_temp'))),
    heat_sp_c: session.heatSpC,
    cool_sp_c: session.coolSpC,
    prior_memory: prior,
    mode: session.mode,
    // The plant only heats, so a cooling call never reaches it in any mode.
    applied_call: { ...applied, advisory: session.mode !== 'cdl', cooling_advisory: true },
    actual_override_payload: signals,
    end_time_s: sample.time,
    result: measured(sample),
    next_call: decide(applied, sample),
  };
}

// --- NF virtual points -------------------------------------------------------------------------
function measured(s) {
  const { value, activate } = session.profile.overwrite;
  const c = (x, n = 3) => (Number.isFinite(x) ? round(kToC(x), n) : null);
  const w = (x) => (Number.isFinite(x) ? round(x, 1) : null);
  return {
    bop_zone_temp_c: c(signal(s, 'zone_temp')),
    bop_outdoor_temp_c: c(signal(s, 'outdoor_temp')),
    bop_supply_water_c: c(signal(s, 'supply_water_temp')),
    bop_hp_power_w: w(signal(s, 'hp_power')),
    bop_floor_heat_w: w(signal(s, 'floor_heat')), // signed: a cold floor can take heat out of the zone
    // BOPTEST returns the overwrite block OUTPUT as *_u: the external value while active, the native
    // signal while released. It is a different signal from the native schedule below.
    bop_setpoint_c: c(s[value], 2),
    bop_override_active: Number.isFinite(s[activate]) ? (s[activate] ? 1 : 0) : null,
    bop_baseline_setpoint_c: c(signal(s, 'schedule_setpoint'), 2),
    bop_sim_time_h: Number.isFinite(s.time) ? round(s.time / 3600, 4) : null,
  };
}

function controlValues() {
  return {
    bop_heat_setpoint_c: session.heatSpC,
    bop_mode: MODES.indexOf(session.mode),
    bop_running: session.status === 'running' ? 1 : 0,
  };
}

function pointValues() {
  const last = session.intervals[session.intervals.length - 1];
  const next = session.sample ? decide(session.memory, session.sample) : { heating: false, cooling: false };
  return {
    ...measured(session.sample || {}),
    ...controlValues(),
    // Call applied during the interval that produced this sample (0 for the first, uncommanded sample).
    bop_cdl_heating: last && last.applied_call.heating ? 1 : 0,
    bop_cdl_cooling: last && last.applied_call.cooling ? 1 : 0,
    // Decision for the following interval at the present setpoint.
    bop_next_heating: next.heating ? 1 : 0,
    bop_next_cooling: next.cooling ? 1 : 0,
    bop_step_s: session.stepS,
  };
}

/** Write one immutable publication. The sample id goes last, and only after every other write is acknowledged. */
async function writePublication(pub, globalVariables, sdk) {
  const report = {
    kind: pub.kind, ts: pub.ts, sample_id: pub.sampleId, clocks: pub.clocks,
    site: session.binding ? session.binding.site : null, equipment: session.binding ? session.binding.equipment : null, complete: false, sample_id_written: false,
    acknowledged: [], unavailable: [], missing: [], unsupported: [], failed: [],
  };
  const bound = session.binding && session.binding.points;
  if (!bound && (!globalVariables || typeof globalVariables.byLabel !== 'function')) return { ...report, state: 'unconfigured' };
  const write = async (label, value) => {
    // With a binding only its UUIDs are used. A label that is not bound is missing, never looked up by name.
    const v = bound ? (bound[label] ? { uuid: bound[label] } : null) : globalVariables.byLabel(label);
    if (!v) { report.missing.push(label); return false; }
    try {
      if (sdk && sdk.http && typeof sdk.http.post === 'function' && v.uuid) {
        const res = await sdk.http.post('/api/v1/point/data', { uuid: v.uuid, values: [{ ts: pub.ts, real: value }] });
        if (!res || !res.data || res.data.success !== true) throw new Error('write not acknowledged');
      } else if (typeof v.write === 'function') {
        if ((await v.write({ real: value })) === false) throw new Error('write not acknowledged');
      } else {
        report.unsupported.push(label);
        return false;
      }
    } catch (e) {
      report.failed.push({ label, error: message(e) });
      return false;
    }
    report.acknowledged.push({ label, uuid: v.uuid || null, value });
    return true;
  };
  for (const [label, value] of Object.entries(pub.values)) {
    if (value === null) report.unavailable.push(label); // keeps its older timestamp in NF, so readers see it as stale
    else await write(label, value);
  }
  const ok = report.acknowledged.length > 0 && !report.missing.length && !report.unsupported.length && !report.failed.length;
  if (ok && pub.kind === 'sample') report.sample_id_written = await write('bop_seq', pub.sampleId);
  report.complete = ok && (pub.kind !== 'sample' || report.sample_id_written);
  return { ...report, state: report.complete ? 'complete' : 'incomplete' };
}

/** Write queued publications in order. An incomplete one stays queued and is retried with its own timestamp. */
async function flush(globalVariables, sdk) {
  while (session.pending.length) {
    session.publication = await writePublication(session.pending[0], globalVariables, sdk);
    if (session.publication.state === 'incomplete') return false;
    session.pending.shift();
  }
  return true;
}

const publicationError = () => {
  const p = session.publication;
  return new Error('publication of sample ' + p.sample_id + ' is incomplete (missing ' + p.missing.length + ', unsupported ' +
    p.unsupported.length + ', failed ' + p.failed.length + '); the model already advanced, retry with action=publish');
};

/** Fan command and what the last sample returned for it. Values stay null until BOPTEST has answered. */
function fanState() {
  if (!session.fanSupported) return { supported: false };
  const { value, activate, power, role } = session.profile.fan;
  const s = session.sample || {};
  const read = (x) => (Number.isFinite(x) ? x : null);
  return {
    supported: true, role, command: session.fan, on: read(s[value]) === null ? null : s[value] > 0,
    override_active: read(s[activate]) === null ? null : s[activate] > 0, power_w: read(s[power]) === null ? null : round(s[power], 1),
  };
}

function snapshot() {
  return {
    status: session.status, busy: session.busy, busy_action: session.busyAction, instance_id: INSTANCE_ID,
    testid: session.testid, owner: session.owner, mode: session.mode, period: session.period, step_s: session.stepS,
    site: session.binding ? session.binding.site : null, equipment: session.binding ? session.binding.equipment : null,
    profile: session.profile.profile + '.v' + session.profile.profile_version, hook_revision: HOOK_REVISION, thermostat: THERMOSTAT,
    cool_sp_c: session.coolSpC, heat_sp_c: session.heatSpC, fan: fanState(),
    start_time_s: session.startTime, sim_time_s: session.sample ? session.sample.time : null,
    steps: session.steps, seq: session.seq, sample_id: session.sampleId, error: session.error, kpi: clone(session.kpi),
    boptest_url: session.url, test_double: session.testDouble, release: clone(session.release),
    publication_pending: session.pending.length > 0, publication: clone(session.publication), points: pointValues(),
  };
}

function queue(kind) {
  if (kind === 'sample') session.sampleId += 1;
  session.pending = session.pending.filter((p) => p.kind === 'sample'); // newer control values replace older ones
  const values = kind === 'sample' ? pointValues() : controlValues();
  const ts = new Date().toISOString();
  // Three separate clocks. A simulation has no field observation time, so that one stays empty.
  const clocks = { sim_time_s: session.sample ? session.sample.time : null, field_observed_utc: null, ingested_utc: ts };
  session.pending.push(deepFreeze({ kind, ts, clocks, sampleId: session.sampleId, values }));
}

/** Freeze what this action did. Later actions and polls cannot change it. */
function capture(action, extra) {
  session.seq += 1;
  const { publication, publication_pending, busy, busy_action, ...state } = snapshot();
  session.result = deepFreeze(clone({ action, ...extra, ...state }));
}

/** One session, one owner. Anyone may read status; only the owner may act, unless it asks for takeover. */
function checkOwner(args) {
  const owner = args.owner ? String(args.owner) : null;
  if (!session.testid || session.owner === owner || String(args.takeover) === 'true') return;
  throw new Error('session ' + session.testid + ' belongs to another owner (' + (session.owner || 'unnamed') +
    '); one BOPTEST worker runs one session, so this request is refused');
}

async function perform(action, args, io) {
  checkOwner(args);
  if (action === 'publish' || (action === 'step' && session.pending.some((p) => p.kind === 'sample'))) {
    // The last advance succeeded but its points did not: publish them. No second advance.
    const had = session.pending.length > 0;
    if (!(await flush(io.globalVariables, io.sdk))) throw publicationError();
    return { ...(session.result || snapshot()), action, advanced: 0, publication_retry: had };
  }
  let kind = 'control';
  let extra = {};
  if (action === 'start') {
    await startSession(args);
    kind = 'sample';
  } else if (action === 'step') {
    if (!session.testid) throw new Error('no BOPTEST session in hook instance ' + INSTANCE_ID + '; action=start first');
    if (session.status !== 'running') throw new Error('session is ' + session.status + '; it can not be advanced');
    const n = num(args, 'steps', 1);
    if (!Number.isInteger(n) || n < 1 || n > MAX_BATCH) throw new Error('steps must be a whole number from 1 to ' + MAX_BATCH);
    const done = [];
    let failure = null;
    try {
      while (done.length < n) {
        done.push(await stepOnce());
        session.intervals = done;
      }
    } catch (e) { failure = e; }
    if (failure) {
      // Keep and publish the intervals that did complete, then report the failure.
      session.error = message(failure);
      if (done.length) {
        queue('sample');
        capture(action, { advanced: done.length, intervals: done });
        await flush(io.globalVariables, io.sdk);
      }
      throw failure;
    }
    kind = 'sample';
    extra = { advanced: n, intervals: done };
  } else if (action === 'pause') {
    if (session.status === 'running') session.status = 'paused';
  } else if (action === 'resume') {
    if (session.status === 'paused') session.status = 'running';
  } else if (action === 'setpoint') {
    const heatSpC = num(args, 'heat_sp_c', session.heatSpC);
    const coolSpC = num(args, 'cool_sp_c', session.coolSpC);
    checkSetpoints({ heat: heatSpC, cool: coolSpC, setback: session.setbackC });
    const mode = modeArg(args, session.mode);
    want(session.profile.modes.includes(mode), 'mode ' + mode + ' is not allowed');
    if (session.limits) session.limits([heatSpC]);
    session.mode = mode;
    session.heatSpC = heatSpC;
    session.coolSpC = coolSpC;
  } else if (action === 'fan') {
    if (!session.testid) throw new Error('no BOPTEST session; action=start first');
    if (!session.fanSupported) throw new Error('this test case has no fan input');
    if (!['auto', 'on'].includes(String(args.fan))) throw new Error('fan must be auto or on');
    session.fan = String(args.fan);
    session.fanTouched = true;
  } else if (action === 'release') {
    session.release = {
      requested: true, requested_at_s: session.sample ? session.sample.time : null,
      override_was_active: Boolean(session.sample && session.sample[session.profile.overwrite.activate]),
      applied: false, returned_activate: null, applied_start_s: null, applied_end_s: null,
      physical_recovery: 'not_assessed', // needs a matched native run, see fpt.py
    };
    session.mode = 'baseline';
  } else if (action === 'kpi') {
    if (!session.testid) throw new Error('no BOPTEST session; action=start first');
    session.kpi = await payload('GET', 'kpi/' + session.testid);
  } else if (action === 'stop') {
    let stop;
    if (!session.testid && args.testid && args.boptest_url) {
      // This hook instance restarted and forgot the test; the caller still knows it.
      stop = await confirmStop(String(args.boptest_url).replace(/\/+$/, ''), String(args.testid));
    } else {
      if (session.testid && args.testid && session.testid !== String(args.testid)) {
        throw new Error('session is ' + session.testid + ', not ' + args.testid + '; not stopped');
      }
      if (session.testid) session.kpi = await payload('GET', 'kpi/' + session.testid).catch(() => null);
      stop = await stopSession();
    }
    session.status = 'stopped';
    extra = { stop };
  } else {
    throw new Error('unknown action ' + action);
  }
  session.error = null;
  queue(kind);
  capture(action, extra);
  const published = await flush(io.globalVariables, io.sdk);
  if (!published && kind === 'sample') throw publicationError();
  return session.result;
}

async function runHook({ sdk, globalVariables, args } = {}) {
  args = args || {};
  const action = String(args.action || 'status').toLowerCase();
  const requestId = args.request_id ? String(args.request_id) : null;
  const tag = requestId ? ' [request_id=' + requestId + ']' : '';
  if (action === 'status') {
    return { ok: true, action, request_id: requestId, read_only: true, written: 0, last_result: clone(session.result), ...snapshot() };
  }
  if (session.busy) throw new Error('another BOPTEST action is still running (' + session.busyAction + ')' + tag);
  session.busy = true;
  session.busyAction = action;
  try {
    const result = await perform(action, args, { globalVariables, sdk });
    session.error = null;
    return {
      ok: true, request_id: requestId, ...clone(result), error: null, publication: clone(session.publication),
      publication_pending: session.pending.length > 0,
      written: session.publication ? session.publication.acknowledged.length : 0,
    };
  } catch (e) {
    session.error = message(e);
    throw new Error(session.error + tag);
  } finally {
    session.busy = false;
    session.busyAction = null;
  }
}

/**
 * Log the answer of one run, in numbered parts. Normal Framework's runs API leaves returnValue empty, so the
 * log events of the run are the only way back to the browser bar and to fpt.py.
 */
function logAnswer(sdk, requestId, answer) {
  if (!sdk || typeof sdk.logEvent !== 'function') return;
  const text = JSON.stringify(answer);
  const parts = Math.max(1, Math.ceil(text.length / ANSWER_CHARS));
  for (let i = 0; i < parts; i++) {
    const data = text.slice(i * ANSWER_CHARS, (i + 1) * ANSWER_CHARS);
    try { sdk.logEvent(JSON.stringify({ twin_answer: requestId, part: i + 1, parts, data })); } catch (e) { return; }
  }
}

async function main(io = {}) {
  const requestId = io.args && io.args.request_id ? String(io.args.request_id) : null;
  try {
    const answer = await runHook(io);
    logAnswer(io.sdk, requestId, answer);
    return answer;
  } catch (e) {
    logAnswer(io.sdk, requestId, { ok: false, request_id: requestId, error: message(e) });
    throw e;
  }
}

module.exports = Object.assign(main, { session, thermostat, checkProfile, DEFAULT_PROFILE, THERMOSTAT, HOOK_REVISION, MODES, INSTANCE_ID });
