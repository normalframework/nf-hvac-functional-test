// The unattended edge service on Normal Framework: a scheduled hook that runs energyplus-twin/edge once a minute.
//
// It needs no browser. Out of the box it only watches (shadow mode): it reads the points that are set, decides, stores its status and has
// nothing to write with. Bench mode drives simulated relays from the simulated house. Field mode exists for reviews and tests and is
// switched off in the code below: no setting, argument or stored value can switch it on.
//
// Trigger:  the schedule in app.json, without arguments: one minute of work.
//           POST /api/v1/apps/energyplus-twin/hooks/edge-twin  {"action": "status" | "enable" | "disable" | "reset" | "hold" | "resume" | "configure", "by": ...}
//           "enable" also needs "stop": the id of the stop in the status, so that nobody ends a stop that they have not seen.
'use strict';

const FIELD_OUTPUTS = false;
// EDGE_MODULES_BEGIN: deploy_nf.py bundles these files into this place when it packages the app.
const load = (name) => require('../../../../../energyplus-twin/' + name);
// EDGE_MODULES_END
const DEFAULT_CONFIG = {}; // deploy_nf.py fills in the points of the page: names only, and always shadow mode

const service = load('edge/service.js');
const nf = load('edge/nf_ports.js');
const { createFakeOutputs } = load('edge/fake_outputs.js');
const { createHealth } = load('edge/health.js');
const clock = { now: () => Date.now() };
const fakeOutputs = createFakeOutputs({ clock }); // lives as long as this process, like the instance
const instance = Math.random().toString(36).slice(2, 12);
const health = createHealth({ clock });
let twin = null;
let twinFor = '';
let points = null;
let running = null;

function build(sdk, config) {
  const http = sdk.http;
  points = points || nf.createPoints(http, clock);
  const url = String(config.twin_url || '').replace(/\/+$/, '');
  if (url + config.twin_token !== twinFor) {
    twin = url ? nf.createTwin(fetch, url, config.twin_token || '') : null;
    twinFor = url + config.twin_token;
  }
  const none = { read: async () => { throw new Error('twin_url is not set'); }, write: async () => {} };
  return service.create({
    clock, instance, fakeOutputs, twin, health, fieldOutputs: FIELD_OUTPUTS, store: nf.createStore(http), defaults: DEFAULT_CONFIG,
    inputs: nf.createInputs(http, points), bench: twin ? nf.createBench(twin, clock, config.bench_start || 'now') : none,
    outputs: (c) => nf.createOutputs(http, points, c, { allowed: FIELD_OUTPUTS }),
    log: (event) => { if (typeof sdk.logEvent === 'function') sdk.logEvent(JSON.stringify(event)); },
  });
}

async function main({ sdk, args } = {}) {
  const action = args && args.action ? String(args.action) : '';
  const config = { ...DEFAULT_CONFIG, ...((await nf.createStore(sdk.http).get(service.KEYS.config)) || {}) };
  const edge = build(sdk, config);
  if (action) {
    const answer = await edge.operate({ ...args, action });
    if (args.request_id && typeof sdk.logEvent === 'function') sdk.logEvent(JSON.stringify({ twin_answer: String(args.request_id), part: 1, parts: 1, data: JSON.stringify({ ...answer, status: undefined, audit: undefined }) }));
    return answer;
  }
  if (running) return { ok: true, skipped: 'busy' }; // the minute before is not done
  running = edge.tick();
  try { return await running; } finally { running = null; }
}

module.exports = Object.assign(main, { FIELD_OUTPUTS, instance });
