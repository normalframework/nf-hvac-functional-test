// Lesson 10 with the Lesson 14 server: the CDL thermostat runs here, the EnergyPlus house runs on another computer.
//
// The hook reads the zone temperature from the twin server over HTTP, decides with the Lesson 2 thermostat, writes the
// command back and stores the result as Normal Framework points (ept_*). It never touches BACnet: bench relays are the
// job of the page, behind its Arm button.
//
// Trigger:  POST /api/v1/apps/energyplus-twin/hooks/eplus-twin   {"action": "start", "twin_url": "http://<twin-host>:5010", ...}
// Actions:
//   start    clock = live (the server ticks once a minute) | fast (this hook asks for every minute), hours, start_at,
//            heat_sp_c, cool_sp_c, fan = auto | on, owner, takeover
//   run      fast clock only: steps minutes, one decision per minute
//   control  live clock only: read, decide, write. Called every minute and right after a setpoint change
//   stop | status
// Live clock: something must call action control about once a minute (this page does; for unattended runs use a
// scheduled hook invocation on the edge device — the twin server does not run CDL for cdl_edge_hook by itself).
// heat_sp_c, cool_sp_c and fan may come with run and control too. Session state lives in this process; after a restart
// run and control can adopt the run again when they carry twin_url, run_id and clock.
'use strict';

const MAX_STEPS = 240;
// SHARED_CONTROLLER_BEGIN: the thermostat lives in energyplus-twin/controller/thermostat_core.js, the one copy for this hook,
// the Python controller and the FMU controller. deploy_nf.py bundles that file into this place when it packages the app.
const {
  BAND_K, MARGIN_K, LIMITS_C, MINUTES_TO_PROVE, POWER_ON_W, POWER_OFF_W, thermostat, commands, proveResponse,
} = require('../../../../../energyplus-twin/controller/thermostat_core.js');
// SHARED_CONTROLLER_END
const ANSWER_CHARS = 6000;
const EDGE_HOLD = 'energyplus-twin/edge/hold'; // the records of the edge service; a test compares the names
const EDGE_AUDIT = 'energyplus-twin/edge/orders-audit';

const fresh = () => ({
  url: null, runId: null, clock: null, owner: null, status: 'idle', heatSpC: 20, coolSpC: 22, fan: 'auto',
  memory: { heating: false, cooling: false }, changedAt: 0, step: 0, sample: null, run: null, seq: 0,
  check: { state: 'waiting', passed: 0, failed: 0, text: 'no call has held long enough yet' }, error: null,
});
const session = fresh();
let busy = null;

const message = (e) => String(e && e.message ? e.message : e);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The address of a twin server, or an error. A query, a login or a path into an API could lead a request of this hook to something else, also on this platform. */
function twinAddress(given) {
  const text = String(given || '').trim().replace(/\/+$/, '');
  let url = null;
  try { url = new URL(text); } catch { /* said below */ }
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('twin_url is required, e.g. http://192.168.1.50:5010');
  if (/[?#\\]/.test(text) || url.username || url.password || /^\/api(\/|$)/i.test(url.pathname) || /%2e|%2f/i.test(text)) throw new Error('twin_url must be the plain address of a twin server, e.g. http://192.168.1.50:5010');
  return text;
}
const runName = (id) => { if (!/^[\w-]{1,64}$/.test(String(id))) throw new Error('run_id is not the name of a run'); return String(id); };

async function call(method, path, body, timeoutMs = 30000) {
  let res;
  let answer;
  try {
    res = await fetch(session.url + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
        ...(session.owner ? { 'X-Control-Owner': session.owner } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error', // an answer that leads elsewhere, for example back to this platform, is not followed
    });
    answer = await res.json();
  } catch (e) {
    throw new Error('twin server ' + session.url + ': ' + message(e));
  }
  if (!res.ok) throw Object.assign(new Error('twin server: ' + (answer.detail || answer.error || 'HTTP ' + res.status)), { status: res.status });
  return answer;
}

function judge(step, points) {
  const seen = proveResponse(session.memory, step - session.changedAt, points);
  if (!seen) return;
  session.check[seen.ok ? 'passed' : 'failed'] += 1;
  Object.assign(session.check, { state: seen.ok ? 'pass' : 'fail', text: seen.text });
}

function decide() {
  const next = thermostat(session.memory, session.heatSpC, session.coolSpC, session.sample.zone_temp_c);
  if (next.heating !== session.memory.heating || next.cooling !== session.memory.cooling) session.changedAt = session.step;
  session.memory = next;
  return commands(next, session.heatSpC, session.coolSpC, session.fan);
}

function take(step, points) {
  if (!Number.isFinite(points.zone_temp_c)) throw new Error('twin server sent no zone temperature');
  session.sample = points;
  session.step = step;
}

// --- actions ----------------------------------------------------------------------------------
function number(args, key, fallback) {
  if (args[key] === undefined || args[key] === '') return fallback;
  const v = Number(args[key]);
  if (!Number.isFinite(v)) throw new Error(key + ' must be a number');
  return v;
}

function settings(args) {
  const heatSpC = number(args, 'heat_sp_c', session.heatSpC);
  const coolSpC = number(args, 'cool_sp_c', session.coolSpC);
  if (heatSpC < LIMITS_C.low || coolSpC > LIMITS_C.high || coolSpC - heatSpC < LIMITS_C.gap - 1e-6) {
    throw new Error('setpoints must stay from ' + LIMITS_C.low + ' to ' + LIMITS_C.high + ' C, heating at least ' + LIMITS_C.gap + ' K below cooling');
  }
  const fan = args.fan === undefined || args.fan === '' ? session.fan : String(args.fan);
  if (!['auto', 'on'].includes(fan)) throw new Error('fan must be auto or on');
  return { heatSpC, coolSpC, fan };
}

async function readLatest() {
  const rows = await call('GET', '/api/runs/' + session.runId + '/values?source=engine');
  if (!rows.length) throw new Error('twin server has no values yet');
  take(rows[0].step_index, Object.fromEntries(rows.map((r) => [r.point_name, r.value])));
}

async function stopRun() {
  if (!session.runId) return 'no_run';
  try {
    await call('POST', '/api/runs/' + session.runId + '/stop', {});
  } catch (e) {
    if (e.status !== 404) throw e; // 404: the server restarted without its history, so the run is gone
  }
  session.status = 'stopped';
  session.runId = null;
  return 'stopped';
}

async function start(args) {
  const url = twinAddress(args.twin_url || session.url);
  const clock = String(args.clock || 'live');
  if (!['live', 'fast'].includes(clock)) throw new Error('clock must be live or fast');
  const hours = number(args, 'hours', 24);
  const wanted = settings(args);
  await stopRun().catch(() => {}); // a server that has gone must not block a new start; it ends idle runs itself
  Object.assign(session, fresh(), wanted, { url, clock, seq: session.seq, owner: args.owner ? String(args.owner) : null, status: 'starting' });
  try {
    const run = await call('POST', '/api/runs', {
      controller_id: 'cdl_edge_hook', fan_mode: wanted.fan || 'auto',
      clock_mode: clock === 'live' ? 'realtime' : 'external', step_seconds: 60, duration_s: Math.round(hours * 3600), config: { start_at: String(args.start_at || 'now') },
      ...(session.owner ? { control_owner: session.owner } : {}),
      inputs: { heating_setpoint_c: wanted.heatSpC, cooling_setpoint_c: wanted.coolSpC },
    });
    session.runId = run.run_id;
    const until = Date.now() + 120000;
    for (;;) {
      session.run = await call('GET', '/api/runs/' + session.runId);
      if (['ready', 'running'].includes(session.run.status)) break;
      if (session.run.status === 'failed' || Date.now() > until) throw new Error('the house did not start: ' + (session.run.error_text || session.run.status));
      await sleep(300);
    }
    if (session.run.step_seconds !== 60) throw new Error('the twin did not accept the 60 s communication step');
    await readLatest();
    session.status = 'running';
    if (clock === 'live') await write(decide());
  } catch (e) {
    await stopRun().catch(() => undefined);
    session.status = 'failed';
    throw e;
  }
}

const write = (inputs) => call('POST', '/api/runs/' + session.runId + '/inputs', { inputs });

/** After a restart of this hook the page still knows the run. */
async function adopt(args) {
  if (session.runId) return;
  if (!args.run_id || !args.twin_url) throw new Error('no run; action=start first');
  Object.assign(session, fresh(), { url: twinAddress(args.twin_url), runId: runName(args.run_id), clock: String(args.clock || 'live'), owner: args.owner ? String(args.owner) : null, status: 'running' });
  try { await readLatest(); } catch (e) { session.runId = null; throw e; }
}

async function work(action, args) {
  await adopt(args);
  if (args.run_id && String(args.run_id) !== session.runId) throw new Error('another run is active; start again');
  if ((action === 'run') !== (session.clock === 'fast')) throw new Error('action ' + action + ' does not fit the ' + session.clock + ' clock');
  Object.assign(session, settings(args));
  if (action === 'run') {
    const steps = number(args, 'steps', 60);
    if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) throw new Error('steps must be a whole number from 1 to ' + MAX_STEPS);
    for (let i = 0; i < steps; i++) {
      const job = await call('POST', '/api/runs/' + session.runId + '/advance', { wait: true, inputs: decide() });
      take(job.result.step_index, job.result.points);
      judge(session.step, session.sample);
      session.run = { ...session.run, ...job.result, points: undefined };
      if (job.result.finished) break;
    }
  } else {
    session.run = await call('GET', '/api/runs/' + session.runId);
    await readLatest();
    judge(session.step, session.sample);
    if (session.run.status === 'running') await write(decide());
  }
  if (session.run.finished || ['stopped', 'failed', 'lost'].includes(session.run.status)) {
    session.status = session.run.finished ? 'finished' : session.run.status;
    session.memory = { heating: false, cooling: false }; // no run, no call
    if (session.run.finished) session.runId = null;
  }
}

// --- answers and points -----------------------------------------------------------------------
function pointValues() {
  const p = session.sample || {};
  return {
    ept_zone_temp_c: p.zone_temp_c, ept_outdoor_temp_c: p.outdoor_temp_c, ept_supply_temp_c: p.supply_air_temp_c,
    ept_heating_w: p.heating_power_w, ept_cooling_w: p.cooling_power_w, ept_fan_w: p.fan_power_w,
    ept_heat_setpoint_c: session.heatSpC, ept_cool_setpoint_c: session.coolSpC,
    ept_cdl_heating: session.memory.heating ? 1 : 0, ept_cdl_cooling: session.memory.cooling ? 1 : 0,
    ept_unit_check: session.check.state === 'fail' ? 0 : 1, ept_running: session.status === 'running' ? 1 : 0,
  };
}

/** Store the values as Normal Framework points. The sample number goes last, after every other write was accepted. */
async function publish(globalVariables, sdk) {
  if (!globalVariables || typeof globalVariables.byLabel !== 'function') return { complete: false, written: 0, failed: ['no virtual points'] };
  const ts = new Date().toISOString();
  const failed = [];
  let written = 0;
  const store = async (label, value) => {
    if (!Number.isFinite(value)) return;
    try {
      const v = globalVariables.byLabel(label);
      if (!v || !v.uuid) throw new Error('point missing');
      const res = await sdk.http.post('/api/v1/point/data', { uuid: v.uuid, values: [{ ts, real: value }] });
      if (!res || !res.data || res.data.success !== true) throw new Error('not acknowledged');
      written += 1;
    } catch (e) { failed.push(label + ': ' + message(e)); }
  };
  for (const [label, value] of Object.entries(pointValues())) await store(label, value);
  session.seq += 1;
  if (!failed.length) await store('ept_seq', session.seq);
  return { complete: !failed.length, written, failed: failed.slice(0, 3), ts };
}

const snapshot = () => ({
  status: session.status, busy, run_id: session.runId, twin_url: session.url, clock: session.clock, owner: session.owner,
  heat_sp_c: session.heatSpC, cool_sp_c: session.coolSpC, fan: session.fan, call: { ...session.memory }, step: session.step,
  check: { ...session.check }, sample: session.sample, error: session.error, thermostat: 'labs/tutorial02/models/HeatingThermostat.mo (hand port)',
  run: session.run && {
    status: session.run.status, model_time: session.run.model_time, progress_pct: session.run.progress_pct, finished: session.run.finished,
    sim_time_s: session.run.sim_time_s, step_index: session.run.step_index, step_ms: session.run.step_ms,
  },
});

async function runHook({ sdk, globalVariables, args } = {}) {
  args = args || {};
  const action = String(args.action || 'status');
  if (action === 'hold' || action === 'resume') return holdThermostat(sdk.http, action, args);
  if (action === 'status') return { ok: true, action, ...snapshot() };
  if (busy) throw new Error('another action is still running (' + busy + ')');
  const owner = args.owner ? String(args.owner) : null;
  if (session.runId && session.owner !== owner && String(args.takeover) !== 'true') throw new Error('the run belongs to another owner');
  busy = action;
  try {
    let extra = {};
    if (action === 'start') await start(args);
    else if (action === 'run' || action === 'control') await work(action, args);
    else if (action === 'stop') {
      if (!session.runId && args.run_id && args.twin_url) Object.assign(session, { url: twinAddress(args.twin_url), runId: runName(args.run_id) });
      extra = { stop: await stopRun() };
      session.status = 'stopped';
      session.memory = { heating: false, cooling: false };
    } else throw new Error('unknown action ' + action);
    session.error = null;
    const publication = await publish(globalVariables, sdk);
    return { ok: true, action, ...extra, ...snapshot(), busy: null, publication };
  } catch (e) {
    session.error = message(e);
    throw e;
  } finally {
    busy = null;
  }
}

/**
 * The arrows of the site page. The edge service runs on a schedule, and the platform promises a direct call only for a hook like this one.
 * This stores the setpoints where the edge service reads them (the same record as its own action hold, see energyplus-twin/edge/service.js).
 * It switches nothing: the thermostat there checks them again and decides at its next minute.
 */
async function holdThermostat(http, action, args) {
  const by = String(args.by || '').trim().slice(0, 80);
  if (!by) throw new Error('by is required: who asks for this?');
  const now = Date.now();
  const row = { at: now, what: action, by };
  const id = String(args.hold_id || args.request_id || '').slice(0, 80); // the page finds its own order again by this, also when no answer reaches it
  let hold = { id, by };
  if (action === 'hold') {
    const [heat, cool, hours] = [args.heat_c, args.cool_c, args.hours === undefined ? 2 : args.hours].map((v) => (String(v === undefined || v === null ? '' : v).trim() === '' ? NaN : Number(v)));
    if (!(heat >= LIMITS_C.low && cool <= LIMITS_C.high && cool - heat >= LIMITS_C.gap - 1e-6)) throw new Error('setpoints must stay from ' + LIMITS_C.low + ' to ' + LIMITS_C.high + ' °C, heating at least ' + LIMITS_C.gap + ' K below cooling');
    if (!(hours > 0 && hours <= 24)) throw new Error('hours must be more than 0 and at most 24');
    hold = { heat_c: heat, cool_c: cool, until: now + hours * 3600000, by, id };
    row.why = heat + ' / ' + cool + ' °C';
  }
  const url = '/api/v1/point/configkeys';
  const set = (key, value) => http.post(url, { key, value: Buffer.from(JSON.stringify(value)).toString('base64') });
  await set(EDGE_HOLD, hold);
  let audited = true;
  try { // the order is in force from here on: a missing line in the list does not make it fail
    const { data } = await http.get(url, { params: { keys: EDGE_AUDIT } });
    const raw = data && data.values && data.values[EDGE_AUDIT];
    await set(EDGE_AUDIT, [...(raw ? JSON.parse(Buffer.from(raw, 'base64').toString()) : []), row].slice(-200));
  } catch { audited = false; }
  return { ok: true, action, hold, audited };
}

/** Normal Framework drops return values, so the answer travels as log events of the run (same as boptest_twin.js). */
function logAnswer(sdk, requestId, answer) {
  if (!sdk || typeof sdk.logEvent !== 'function') return;
  const text = JSON.stringify(answer);
  const parts = Math.max(1, Math.ceil(text.length / ANSWER_CHARS));
  for (let i = 0; i < parts; i++) {
    sdk.logEvent(JSON.stringify({ twin_answer: requestId, part: i + 1, parts, data: text.slice(i * ANSWER_CHARS, (i + 1) * ANSWER_CHARS) }));
  }
}

async function main(io = {}) {
  const requestId = io.args && io.args.request_id ? String(io.args.request_id) : null;
  try {
    const answer = await runHook(io);
    logAnswer(io.sdk, requestId, { request_id: requestId, ...answer });
    return answer;
  } catch (e) {
    logAnswer(io.sdk, requestId, { ok: false, request_id: requestId, error: message(e) });
    throw e;
  }
}

module.exports = Object.assign(main, { session, thermostat, commands, proveResponse });
