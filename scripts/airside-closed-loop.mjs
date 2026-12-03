#!/usr/bin/env node
// Closed-loop run of the airside hook against a live co-sim worker (cosim-http/1.0), fast-forward, no NF: the same
// supervisor code the hook runs (hooks/lib/apps/airside-g36/supervisor.js) reads the simulator's points from a
// stand-in for NF, its writes become held sim-device values, and each minute goes to EnergyPlus through the same
// co-sim client the sim device uses. Use it to compare the js and cdl engines on one model.
//
//   node scripts/airside-closed-loop.mjs --url http://localhost:8081 --engine cdl --minutes 240 --out run.json
//
// Every recorded number says where it came from: energyplus (worker output), synthetic (the sim's design fan curve
// at the EnergyPlus airflow), supervisor (computed by the hook) or command (the held value).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const simSiteConfig = require('../hooks/lib/sim/sim_site_config.js');
const Scope = require('../hooks/lib/core/scope.js');
const { runAirside, STATE_FILE } = require('../hooks/lib/apps/airside-g36/supervisor.js');
const { CosimClient, stepCosimDetailed } = require('../sim-device/cosim-client.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), /** @type {[string, string][]} */ ([])));
const url = args.url || 'http://localhost:8081';
const engine = /** @type {'js'|'cdl'} */ (args.engine || 'js');
const minutes = Number(args.minutes || 120);
const out = args.out || `airside-${engine}.json`;
const startHour = Number(args['start-hour'] || 0);
const ahu = 'rtu-1';
const ahuId = simSiteConfig.configId(ahu);

const cat = sim.catalog(undefined, { layout: 'office' });
const uuid = (/** @type {string} */ sid) => `sim:${sid}`;
const listing = { objects: cat.points.map((p) => ({ uuid: uuid(p.sourceId), props: [{ property: 'PROP_OBJECT_NAME', value: { characterString: p.name } }] })) };
const built = simSiteConfig.build(cat, listing, { priority: 8 });
if (!built) throw new Error('sim site config did not build');
const config = {
  ...built.config,
  dry_run: false,
  optimization: {
    airside: {
      outputs: [
        { equipment: ahuId, role: 'discharge_air_static_pressure_setpoint', min: 25, max: 400 },
        { equipment: ahuId, role: 'discharge_air_temperature_setpoint', min: 12, max: 18 },
      ],
      priority: 13,
      dry_run: false,
    },
  },
};
const ids = config.equipment.map((/** @type {any} */ e) => e.id);
const scope = Scope.setFlags(Scope.emptyScope(), ids.map((/** @type {string} */ id) => ({ id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date().toISOString());
// Site config items carry `ref` (their data-model id) and the hooks read only the flags stored under it (Scope.withRefs),
// so mirror every flag to the ref as the page would.
for (const e of config.equipment) if (e.ref && scope.items[e.id]) scope.items[e.ref] = scope.items[e.id];

/** @type {Record<string, any>} */
let values = sim.initialValues(cat);
/** Held values by sourceId: what the hook's command holds in the sim device's priority slot. */
/** @type {Map<string, number>} */
const held = new Map();
let simMs = 0;
const commands = /** @type {{ id: string, name: string }[]} */ ([]);
let nextId = 1;
const sidOf = (/** @type {string} */ u) => u.slice(4);
const nf = {
  async readPoints(/** @type {any[]} */ refs) {
    return { results: refs.map((r) => ({ point: r, scalar: values[sidOf(r.uuid)] === undefined ? '' : String(values[sidOf(r.uuid)]), ts: new Date(simMs).toISOString() })) };
  },
  async listCommands() { return { commands: commands.map((c) => ({ ...c })) }; },
  async startCommand(/** @type {any} */ s) { const c = { id: String(nextId++), name: s.name }; commands.push(c); return { id: c.id }; },
  async extendCommand() { return {}; },
  async cancelCommand(/** @type {string} */ id) {
    const i = commands.findIndex((c) => c.id === String(id));
    if (i >= 0) commands.splice(i, 1);
    held.clear();
    return {};
  },
  async writeInCommand(/** @type {any} */ spec) {
    for (const w of spec.writes) held.set(sidOf(w.point.uuid), Number(w.value.real));
    return { errors: [] };
  },
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), `airside-${engine}-`));
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const bindingFile = args.binding || path.join(here, '..', 'sim-device', 'bindings', 'acme_office_cz6a.worker-cosim-http-1.0.json');
const client = new CosimClient({ baseUrl: url, stateFile: path.join(root, 'cosim.json'), bindingFile, fastForward: false });
const t0 = Date.now();
await client.start();
const caps = client.info && client.info.capabilities ? client.info.capabilities : {};
const year = 2026;
/** @param {string | null} t "MM-DDTHH:MM" */
const toMs = (t) => {
  const m = /^(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(String(t || ''));
  return m ? Date.UTC(year, Number(m[1]) - 1, Number(m[2]), Number(m[3]) % 24, Number(m[4])) : simMs + 60000;
};

const rows = [];
let ff = 0;
try {
// Fast-forward with nothing held, so both engines see the same plant: through EnergyPlus's warmup days (the worker
// marks those steps warmup: true and reports no supply airflow) and on to the start hour of the first real day.
  while (true) {
    const st = await client.step(1);
    ff += 1;
    simMs = toMs(st.simulation_time);
    if (!st.warmup && new Date(simMs).getUTCHours() >= startHour) break;
    if (ff > 40000) throw new Error('fast-forward did not leave warmup in 40000 steps');
  }
  const first = await stepCosimDetailed(client, cat, values, []);
  values = { ...values, ...first.values };
  simMs = toMs(first.record.simulation_time);
for (let i = 0; i < minutes; i += 1) {
  const tHook = performance.now();
  const status = await runAirside({ client: nf, root, config, scope, engine, nowMs: simMs, ftActive: false, servicePriority: 13, periodS: 60 });
  const hookMs = performance.now() - tHook;
  // The sample the hook just stored (its T&R inputs): what the reference replay is fed.
  const st = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8'));
  const hist = st.ahus && st.ahus[ahuId] && st.ahus[ahuId].history;
  const sample = hist && hist.length ? hist[hist.length - 1] : null;
  for (const [sid, v] of held) values[sid] = v;
  const a = status.ahus.find((/** @type {any} */ x) => x.id === ahuId);
  const tPlant = performance.now();
  const r = await stepCosimDetailed(client, cat, values, [...held.keys()]);
  const plantMs = performance.now() - tPlant;
  values = { ...values, ...r.values };
  for (const [sid, v] of held) values[sid] = v;
  simMs = toMs(r.record.simulation_time);
  const raw = (id) => {
    const o = (client.lastOutputs || []).find((/** @type {any} */ x) => x.role_id === `${ahu}.${id}`);
    return o && o.quality !== 'invalid' && o.quality !== 'missing' && Number.isFinite(Number(o.value)) ? Number(o.value) : null;
  };
  rows.push({
    t: r.record.simulation_time,
    action: a.action, reason: a.reason,
    req_pressure: a.requests.pressure, req_cooling: a.requests.cooling,
    sat_sp_supervisor: a.setpoints.satSp, dsp_sp_supervisor: a.setpoints.dspSp,
    dat_sp_command: held.get(`${ahu}.dat-sp`) ?? null, dsp_sp_command: held.get(`${ahu}.dsp-sp`) ?? null,
    oat_energyplus: values[`${ahu}.oat`] ?? null,
    dat_energyplus: values[`${ahu}.dat`] ?? null,
    airflow_energyplus_m3s: raw('supply_airflow'),
    fan_power_energyplus_w: raw('fan_power'),
    fan_status_derived: values[`${ahu}.sf-status`] ?? null,
    dsp_synthetic_pa: values[`${ahu}.dsp`] ?? null,
    fan_speed_synthetic_pct: values[`${ahu}.sf-speed-fb`] ?? null,
    rejected: r.record.error ? r.record.error.message : null,
    sample,
    hook_ms: Math.round(hookMs * 10) / 10, plant_ms: Math.round(plantMs * 10) / 10, step_ms: Math.round((hookMs + plantMs) * 10) / 10,
  });
}
} catch (e) {
  await client.end().catch(() => null);
  throw e;
}
await client.releaseAll().catch(() => null);
await client.step(1).catch(() => null);
await client.end().catch(() => null);

const num = (/** @type {any[]} */ xs) => xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
const mean = (/** @type {any[]} */ xs) => { const n = num(xs); return n.length ? n.reduce((s, x) => s + x, 0) / n.length : null; };
const sum = (/** @type {any[]} */ xs) => num(xs).reduce((s, x) => s + x, 0);
const on = rows.filter((r) => r.fan_status_derived === 1);
/** @param {number[]} xs @param {number} p */
const pct = (xs, p) => { const s = num(xs).sort((a, b) => a - b); return s.length ? s[Math.max(0, Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1))] : null; };
const lat = (/** @type {string} */ k) => { const xs = rows.map((r) => r[k]); return { p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: pct(xs, 100), mean: mean(xs) }; };
const summary = {
  engine, url, minutes, start: rows[0] && rows[0].t, end: rows.at(-1) && rows.at(-1).t, wall_s: Math.round((Date.now() - t0) / 1000),
  session_engine: client.info && client.info.engine,
  writes: rows.filter((r) => r.action === 'write').length,
  actions: Object.fromEntries([...new Set(rows.map((r) => `${r.action}:${r.reason}`))].map((k) => [k, rows.filter((r) => `${r.action}:${r.reason}` === k).length])),
  fan_on_minutes: on.length,
  mean_sat_sp_command_c: mean(on.map((r) => r.dat_sp_command)),
  mean_dat_energyplus_c: mean(on.map((r) => r.dat_energyplus)),
  mean_dsp_sp_command_pa: mean(on.map((r) => r.dsp_sp_command)),
  final_sat_sp_command_c: rows.at(-1) ? rows.at(-1).dat_sp_command : null,
  final_dsp_sp_command_pa: rows.at(-1) ? rows.at(-1).dsp_sp_command : null,
  pressure_requests_total: sum(rows.map((r) => r.req_pressure)),
  cooling_requests_total: sum(rows.map((r) => r.req_cooling)),
  mean_airflow_energyplus_m3s: mean(on.map((r) => r.airflow_energyplus_m3s)),
  fan_energy_energyplus_kwh: sum(rows.map((r) => r.fan_power_energyplus_w)) * 60 / 3.6e6,
  mean_fan_speed_synthetic_pct: mean(on.map((r) => r.fan_speed_synthetic_pct)),
  fan_power_index_synthetic: mean(on.map((r) => (typeof r.fan_speed_synthetic_pct === 'number' ? (r.fan_speed_synthetic_pct / 100) ** 3 : null))),
  rejected_steps: rows.filter((r) => r.rejected).length,
  fast_forward_steps: ff,
  latency_ms: { hook: lat('hook_ms'), plant_step: lat('plant_ms'), closed_loop_step: lat('step_ms') },
  host: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, cpu_model: os.cpus()[0] && os.cpus()[0].model, node: process.version },
  capabilities: { run_period_calendar_start: caps.run_period_calendar_start, operational_start_simulation_time: caps.operational_start_simulation_time },
};
fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 1));
console.log(JSON.stringify(summary, null, 1));
