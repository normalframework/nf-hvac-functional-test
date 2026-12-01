// Chilled water plant reset against the EnergyPlus co-simulation: the hook core
// (hooks/lib/apps/chiller-plant/reset_supervisor.js, the code NF runs) drives a worker-cosim HTTP session through a
// stand-in for the NF client. No NF, no BACnet.
//
// --mode base leaves the plant on its own chilled water supply setpoint; --mode reset lets the hook hold the
// allow-listed setpoint. Plant, pumps and air handlers come from the session's /io (data model), not from names:
// the plant is the equipment with a writable chilled_water_loop_supply_temperature_setpoint, the pumps are the
// equipment whose id ends in "-pump" and that share the plant's chilled water system prefix, and the air handlers are
// every equipment with both discharge_air_temperature and discharge_air_temperature_setpoint.
//
//   node scripts/chiller-reset-cosim.mjs --mode base|reset [--url http://localhost:8081]
//     [--model ashrae901_large_office_chw] [--begin 07-21] [--days 1] [--min 5.56] [--max 15.56] [--valve on|off] [--out file.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runChillerPlantReset } = require('../hooks/lib/apps/chiller-plant/reset_supervisor.js');
const Scope = require('../hooks/lib/core/scope.js');

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const URL_ = arg('url', 'http://localhost:8081').replace(/\/$/, '');
const MODEL = arg('model', 'ashrae901_large_office_chw');
const MODE = arg('mode', 'reset');
const DAYS = Number(arg('days', '1'));
const BEGIN = arg('begin', '07-21');
const MIN = Number(arg('min', '5.56'));
const MAX = Number(arg('max', '15.56'));
const OUT = arg('out', '');

const call = async (p, method = 'GET', body) => {
  const r = await fetch(URL_ + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(600000) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : {};
};

(async () => {
  const [bm, bd] = BEGIN.split('-').map(Number);
  const s = await call('/v1/sessions', 'POST', { model_id: MODEL, run_days: DAYS + 1, begin_month: bm, begin_day: bd });
  const id = s.session_id;
  let info = s;
  while (info.status !== 'running' && info.status !== 'ready') {
    await new Promise((r) => setTimeout(r, 2000));
    info = await call(`/v1/sessions/${id}`);
    if (info.status === 'failed') throw new Error(JSON.stringify(info));
  }
  try {
    const io = await call(`/v1/sessions/${id}/io`);
    const pts = io.points || [];
    const sp = pts.find((p) => p.openfdd_role === 'chilled_water_loop_supply_temperature_setpoint' && p.writable);
    if (!sp) throw new Error('no writable chilled_water_loop_supply_temperature_setpoint');
    const plantId = sp.equipment_id;
    const chws = pts.find((p) => p.equipment_id === plantId && p.openfdd_role === 'chilled_water_loop_supply_temperature');
    const chillers = [...new Set(pts.filter((p) => /chiller\d+$/.test(p.equipment_id)).map((p) => p.equipment_id))];
    // Pump Part Load Ratio is a report-only variable in this bundle; the live pump electricity rate tells running.
    const pumps = pts.filter((p) => p.role_id.endsWith('.electric_power') && chillers.some((c) => p.equipment_id === `${c}-pump`));
    const chillerKw = pts.filter((p) => chillers.includes(p.equipment_id) && p.role_id.endsWith('.electric_power'));
    const pumpKw = pts.filter((p) => /pump/.test(p.equipment_id) && /^coolsys/.test(p.equipment_id) && p.role_id.endsWith('.electric_power'));
    const plantKw = pts.find((p) => p.role_id.endsWith('.total_kw'));
    const valveOf = (a) => pts.find((p) => p.equipment_id === a && p.openfdd_role === 'cooling_valve_position');
    const ahuIds = [...new Set(pts.filter((p) => p.openfdd_role === 'discharge_air_temperature_setpoint').map((p) => p.equipment_id))]
      .filter((e) => pts.some((p) => p.equipment_id === e && p.openfdd_role === 'discharge_air_temperature'));
    const PUMP_ANY = 'cosim:any-primary-chw-pump';
    const config = {
      version: 1,
      dry_run: false,
      write: { backend: 'nf_command', bacnet_priority: 8 },
      optimization: {
        chiller_plant_reset: {
          outputs: [{ equipment: 'chw', role: 'supply_chilled_water_temperature_setpoint', min: MIN, max: MAX }],
          air_handlers: { chw: ahuIds.map((a) => a.replace(/[^a-z0-9_]/g, '_')) },
          priority: 13,
          dry_run: false,
        },
      },
      equipment: [
        // The site config has one binding per role: the pump status is "any primary chilled water pump running"
        // (pump electricity rate > 0), computed by this stand-in.
        { id: 'chw', type: 'plant', points: { supply_chilled_water_temperature_setpoint: { uuid: sp.role_id, layer: 'cosim' }, chilled_water_pump_operating_status: { uuid: PUMP_ANY, layer: 'cosim' } } },
        ...ahuIds.map((a) => ({
          id: a.replace(/[^a-z0-9_]/g, '_'), type: 'ahu',
          points: {
            discharge_air_temperature: { uuid: pts.find((p) => p.equipment_id === a && p.openfdd_role === 'discharge_air_temperature').role_id, layer: 'cosim' },
            discharge_air_temperature_setpoint: { uuid: pts.find((p) => p.equipment_id === a && p.openfdd_role === 'discharge_air_temperature_setpoint').role_id, layer: 'cosim' },
            ...(valveOf(a) && arg('valve', 'on') !== 'off' ? { cooling_valve_position: { uuid: valveOf(a).role_id, layer: 'cosim' } } : {}),
          },
        })),
      ],
    };
    const scope = Scope.setFlags(Scope.emptyScope(), config.equipment.map((e) => ({ id: e.id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date().toISOString());
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chwreset-cosim-'));

    let last = { outputs: [] };
    let nowMs = 0;
    const commands = [];
    let nextId = 1;
    const raw = (roleId) => { const o = (last.outputs || []).find((x) => x.role_id === roleId); return o && o.value !== null && o.quality !== 'invalid' ? Number(o.value) : null; };
    const value = (uuid) => (uuid === PUMP_ANY ? (pumps.some((p) => (raw(p.role_id) || 0) > 0) ? 1 : 0) : raw(uuid));
    const pending = new Map();
    const client = {
      async readPoints(refs) { return { results: refs.map((r) => ({ point: r, scalar: value(r.uuid) === null ? '' : String(value(r.uuid)), ts: new Date(nowMs).toISOString() })) }; },
      async listCommands() { return { commands: commands.map((c) => ({ id: String(c.id), name: c.name, activeWrites: [...c.active].map((uuid) => ({ point: { uuid } })) })) }; },
      async startCommand({ name }) { const c = { id: nextId++, name, active: new Set() }; commands.push(c); return { id: String(c.id) }; },
      async extendCommand() { return {}; },
      async cancelCommand(cid) { const i = commands.findIndex((c) => String(c.id) === String(cid)); if (i >= 0) { for (const u of commands[i].active) pending.set(u, null); commands.splice(i, 1); } return {}; },
      async writeInCommand(spec) { const c = commands.find((x) => String(x.id) === String(spec.command_id)); for (const w of spec.writes) { c.active.add(w.point.uuid); pending.set(w.point.uuid, w.value.real); } return { errors: [] }; },
    };
    const sent = new Map();
    const flush = async () => {
      const acts = [];
      for (const [u, v] of pending) if (sent.get(u) !== v) { acts.push({ role_id: u, equipment_id: plantId, value: v }); sent.set(u, v); }
      pending.clear();
      if (acts.length) await call(`/v1/sessions/${id}/actuators`, 'PUT', { actuators: acts });
    };

    const rows = [];
    let startDay = null;
    for (let i = 0; i < 60000; i += 1) {
      try {
        last = await call(`/v1/sessions/${id}/step`, 'POST');
      } catch (e) {
        console.error(`step ${i} failed: ${e.message || e}`);
        break;
      }
      if (i % 2000 === 0) console.error(`step ${i} warmup=${!!last.warmup} ${last.sim_month}-${last.sim_day} ${last.sim_hour}:${last.sim_minute}`);
      if (last.warmup) continue;
      nowMs = Date.UTC(last.sim_year, last.sim_month - 1, last.sim_day, last.sim_hour, last.sim_minute);
      if (startDay === null) startDay = Math.floor(nowMs / 86400000);
      if (Math.floor(nowMs / 86400000) - startDay >= DAYS) break;
      if (rows.length && rows[rows.length - 1].t > new Date(nowMs).toISOString().slice(0, 16)) break;
      let st = null;
      if (MODE === 'reset') {
        st = (await runChillerPlantReset({ client, root, config, scope, nowMs, servicePriority: 13, ftActive: false })).plants[0];
        await flush();
      }
      const sum = (arr) => arr.reduce((a, p) => a + (raw(p.role_id) || 0), 0);
      const dats = ahuIds.map((a) => {
        const d = raw(pts.find((p) => p.equipment_id === a && p.openfdd_role === 'discharge_air_temperature').role_id);
        const s2 = raw(pts.find((p) => p.equipment_id === a && p.openfdd_role === 'discharge_air_temperature_setpoint').role_id);
        return d === null || s2 === null ? null : d - s2;
      });
      rows.push({
        t: new Date(nowMs).toISOString().slice(0, 16), pump_on: value(PUMP_ANY), chws: chws ? raw(chws.role_id) : null, chws_sp: sent.has(sp.role_id) && sent.get(sp.role_id) !== null ? sent.get(sp.role_id) : null,
        chiller_kw: sum(chillerKw) / 1000, pump_kw: sum(pumpKw) / 1000, plant_kw: plantKw ? raw(plantKw.role_id) : null, dat_minus_sp: dats, valves: ahuIds.map((a) => (valveOf(a) ? raw(valveOf(a).role_id) : null)),
        ...(st ? { action: st.action, reason: st.reason, requests: st.requests, reset: st.setpoints.reset, hook_chws_sp: st.setpoints.chwsSpC } : {}),
      });
    }
    const on = rows.filter((r) => r.pump_on);
    const kwh = (k, rr = rows) => +(rr.reduce((a, r) => a + (r[k] || 0), 0) / 60).toFixed(1);
    const maxDev = on.map((r) => Math.max(...r.dat_minus_sp.filter((x) => x !== null)));
    const summary = {
      model: MODEL, mode: MODE, begin: BEGIN, days: DAYS, plant: plantId, air_handlers: ahuIds, chillers, pumps: pumps.map((p) => p.equipment_id), minutes: rows.length,
      pump_on_minutes: on.length,
      // The setpoint actuator has no readback: chws_sp is the value this script wrote (null = the plant's own schedule).
      chws_sp_written_c: on.some((r) => r.chws_sp !== null) ? { min: +Math.min(...on.filter((r) => r.chws_sp !== null).map((r) => r.chws_sp)).toFixed(2), max: +Math.max(...on.filter((r) => r.chws_sp !== null).map((r) => r.chws_sp)).toFixed(2) } : null,
      chws_c: on.length ? { min: +Math.min(...on.map((r) => r.chws ?? Infinity)).toFixed(2), max: +Math.max(...on.map((r) => r.chws ?? -Infinity)).toFixed(2) } : null,
      chws_c_mean: on.length ? +(on.reduce((a, r) => a + (r.chws || 0), 0) / on.length).toFixed(2) : null,
      chiller_kwh: kwh('chiller_kw'), chw_pump_kwh: kwh('pump_kw'), plant_kwh: kwh('plant_kw'),
      valve_pct_max: Math.max(0, ...on.flatMap((r) => r.valves.filter((v) => v !== null))), minutes_any_valve_over_95: on.filter((r) => r.valves.some((v) => v > 95)).length,
      valve_bound: ahuIds.map((a) => Boolean(valveOf(a))),
      minutes_any_dat_over_sp_by_2k: maxDev.filter((d) => d >= 2).length, minutes_any_dat_over_sp_by_1k: maxDev.filter((d) => d >= 1).length,
      ...(MODE === 'reset' ? { write_minutes: rows.filter((r) => r.action === 'write').length, max_requests: Math.max(0, ...rows.map((r) => r.requests || 0)), actions: [...new Set(rows.map((r) => `${r.action}:${r.reason}`))] } : {}),
    };
    console.log(JSON.stringify(summary, null, 1));
    if (OUT) fs.writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 1));
  } finally {
    await call(`/v1/sessions/${id}`, 'DELETE').catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });