// The unattended edge service on Normal Framework: a scheduled hook that runs energyplus-twin/edge once a minute.
//
// It needs no browser. Out of the box it only watches (shadow mode): it reads the points that are set, decides, stores its status and has
// nothing to write with. Bench mode drives simulated relays from the simulated house. Field mode commands the real outputs over BACnet. It is
// switched off in the code below, and no setting, argument or stored value can switch it on: only deploy_nf.py --outputs builds a package with it.
//
// This file only connects the parts. On the device they are in lib/, each with one job:
//   lib/controller/heating_thermostat.cdl.js   the CDL sequence, translated from HeatingThermostat.mo. Never edited
//   lib/controller/thermostat_core.js          setpoints and limits around it
//   lib/edge/sequence_core.js, service.js      one decision a minute, and the work of a minute
//   lib/edge/nf_*.js                           Normal Framework: points, readings, relays, memory
//   lib/edge/web_weather.js, twin_link.js      outdoor weather, and the EnergyPlus server
//   lib/settings.json                          the points and the addresses of this site
// After its minute the run stays and looks for orders every second, so a press on the page switches the relays at once.
//
// Trigger:  the schedule in app.json, without arguments: one minute of work.
//           POST /api/v1/apps/energyplus-twin/hooks/thermostat (the same file; the platform promises a direct call only for a hook on request)
//              {"action": "status" | "enable" | "disable" | "reset" | "hold" (setpoint_c, or heat_c and cool_c with hours) | "resume" | "configure", "by": ...}
//           "enable" also needs "stop": the id of the stop in the status, so that nobody ends a stop that they have not seen.
'use strict';

const FIELD_OUTPUTS = false;
const SHADOW_ONLY = false; // deploy_nf.py --shadow-only sets this in the package and leaves out nf_outputs.js and fake_outputs.js
const DEFAULT_CONFIG = {}; // lib/settings.json in a package: the points of the page, and always shadow mode

const service = require('../../../../../energyplus-twin/edge/service.js'); // deploy_nf.py turns these paths into ../lib/ and copies the files there
const nf = require('../../../../../energyplus-twin/edge/nf_ports.js');
const { createWebWeather } = require('../../../../../energyplus-twin/edge/web_weather.js');
const real = SHADOW_ONLY ? null : require('../../../../../energyplus-twin/edge/nf_outputs.js');
const fake = SHADOW_ONLY ? null : require('../../../../../energyplus-twin/edge/fake_outputs.js');
const { createHealth } = require('../../../../../energyplus-twin/edge/health.js');
const clock = { now: () => Date.now() };
const timing = { watch_until_s: 53 }; // of the minute; then there is time to finish before the next one. Tests shorten it
const fakeOutputs = fake ? fake.createFakeOutputs({ clock }) : nf.NO_RELAYS; // lives as long as this process, like the instance
const instance = Math.random().toString(36).slice(2, 12);
const health = createHealth({ clock });
let twin = null;
let twinFor = '';
let points = null;
let running = null;
let platform = null; // the http client of the hook, for a package that only watches behind a gate
let sent = []; // the readings of the newest minute
const weather = {}; // what the web said last, and a request that may still hang

function clientOf(sdk) {
  if (!SHADOW_ONLY) return sdk.http;
  if (!platform || platform.of !== sdk.http) platform = { of: sdk.http, gate: Object.assign(nf.watchOnly(sdk.http), platform ? { refused: platform.gate.refused } : {}) };
  return platform.gate;
}

/** The records of the service. A package that only watches reads its own points and mode whatever was stored, and says what it is in its status. */
function storeOf(http, comparing) {
  const store = nf.createStore(http);
  if (!SHADOW_ONLY) return store;
  return {
    get: async (key) => (key === service.KEYS.config ? nf.watchConfig(await store.get(key), DEFAULT_CONFIG) : store.get(key)),
    set: (key, value) => store.set(key, key === service.KEYS.status ? { ...value, watch_only: true, refused: http.refused, comparison: nf.comparison(sent, comparing, (DEFAULT_CONFIG.sensors || []).filter((s) => s.room).map((s) => s.id)) } : value),
  };
}

function build(sdk, config) {
  const http = clientOf(sdk);
  points = points || nf.createPoints(http, clock);
  const url = String(config.twin_url || '').replace(/\/+$/, '');
  const sender = nf.senderOf(config) || 'nf-edge-' + instance; // without a review: a name for as long as this process lives
  if (url + config.twin_token + sender !== twinFor) {
    twin = url ? nf.createTwin(fetch, url, config.twin_token || '', undefined, undefined, sender, config.link) : null;
    twinFor = url + config.twin_token + sender;
  }
  const store = storeOf(http, !!twin);
  const inputs = nf.createInputs(http, points, createWebWeather({ http, store, clock, fetcher: fetch, memory: weather }));
  const { telemetry } = inputs;
  inputs.telemetry = async (...of) => (sent = await telemetry(...of));
  const none = { read: async () => { throw new Error('twin_url is not set'); }, write: async () => {} };
  return service.create({
    clock, instance, fakeOutputs, twin, health, fieldOutputs: FIELD_OUTPUTS, store, defaults: DEFAULT_CONFIG,
    inputs, bench: twin && !SHADOW_ONLY ? nf.createBench(twin, clock, config.bench_start || 'now') : none,
    outputs: (c) => (SHADOW_ONLY ? nf.createNoOutputs(http, points, c) : real.createOutputs(http, points, c, { allowed: FIELD_OUTPUTS })),
    log: (event) => { if (typeof sdk.logEvent === 'function') sdk.logEvent(JSON.stringify(event)); },
  });
}

async function main({ sdk, args } = {}) {
  const action = args && args.action ? String(args.action) : '';
  const config = { ...DEFAULT_CONFIG, ...((await storeOf(clientOf(sdk), false).get(service.KEYS.config)) || {}) };
  if (SHADOW_ONLY && action === 'enable') throw new Error('this package only watches: there is nothing to switch on');
  if (SHADOW_ONLY && action === 'configure') {
    const why = nf.watchRefuses(typeof args.config === 'string' ? JSON.parse(args.config) : args.config);
    if (why) throw new Error(why);
  }
  const edge = build(sdk, config);
  if (action) {
    const answer = await edge.operate({ ...args, action });
    if (args.request_id && typeof sdk.logEvent === 'function') sdk.logEvent(JSON.stringify({ twin_answer: String(args.request_id), part: 1, parts: 1, data: JSON.stringify({ ...answer, status: undefined, audit: undefined }) }));
    return answer;
  }
  if (running) return { ok: true, skipped: 'busy' }; // the minute before is not done
  sent = [];
  running = (async () => {
    const done = await edge.tick();
    const end = (Math.floor(clock.now() / 60000) * 60 + timing.watch_until_s) * 1000;
    if (config.at_once && done.skipped !== 'standby') await edge.watch(end, (ms) => new Promise((r) => setTimeout(r, ms)));
    return done;
  })();
  try { return await running; } finally { running = null; }
}

module.exports = Object.assign(main, { FIELD_OUTPUTS, SHADOW_ONLY, instance, timing });
