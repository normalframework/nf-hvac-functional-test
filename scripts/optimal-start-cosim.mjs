// Optimal start against the EnergyPlus co-simulation: the hook core (hooks/lib/apps/optimal-start/supervisor.js, the
// code NF runs) drives a worker-cosim HTTP session through a stand-in for the NF client. No NF, no BACnet.
//
// The script plays the building automation system: unoccupied, it turns the air system off and sets the thermostats
// back; occupied (from the occupancy schedule) or while optimal start holds the start output, it releases both so the
// model runs its occupied setpoints. Equipment and zones come from the session's /io (data model), not from names.
//
//   node scripts/optimal-start-cosim.mjs --mode base|optstart [--url http://localhost:8081] [--model acme_office_cz6a]
//     [--begin 01-12] [--days 3] [--occ 07:00-18:00] [--setback-heat 15.6] [--setup-cool 26.7] [--heat 21.1] [--cool 24] [--out file.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runOptimalStart } = require('../hooks/lib/apps/optimal-start/supervisor.js');
const Scope = require('../hooks/lib/core/scope.js');
const Timetable = require('../static/timetable.js');

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const URL_ = arg('url', 'http://localhost:8081').replace(/\/$/, '');
const MODEL = arg('model', 'acme_office_cz6a');
const MODE = arg('mode', 'optstart');
const DAYS = Number(arg('days', '3'));
// The worker runs one day unless the session asks for run_days; begin moves the run period (MM-DD).
const BEGIN = arg('begin', '');
const [OCC_ON, OCC_OFF] = arg('occ', '07:00-18:00').split('-');
const SETBACK = { heat: Number(arg('setback-heat', '15.6')), cool: Number(arg('setup-cool', '26.7')) };
const OCCUPIED = { heat: Number(arg('heat', '21.1')), cool: Number(arg('cool', '24')) };
const OUT = arg('out', '');
// Ben's spec: critical zones from a random 30 % of the zones; outdoor air damper 0 % (recirculation) while unoccupied.
const ZONE_SAMPLE = Number(arg('zone-sample', '0.3'));
const OA = arg('oa', 'on') === 'on';

const call = async (p, method = 'GET', body) => {
  const r = await fetch(URL_ + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(300000) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : {};
};

const weekdays = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].map((d) => [d, [{ time: OCC_ON, value: true }, { time: OCC_OFF, value: false }]]));
const SCHEDULE = Timetable.normalizeSchedule({ uuid: 'cosim-occupancy', name: 'occupancy', defaultValue: false, weeklySchedule: weekdays });

(async () => {
  const [bm, bd] = BEGIN ? BEGIN.split('-').map(Number) : [];
  const s = await call('/v1/sessions', 'POST', { model_id: MODEL, run_days: DAYS + 1, ...(BEGIN ? { begin_month: bm, begin_day: bd } : {}) });
  if (s.capabilities && s.capabilities.run_days !== DAYS + 1) console.error(`worker run_days=${s.capabilities.run_days} (asked ${DAYS + 1})`);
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
    const byRole = (role) => pts.filter((p) => p.openfdd_role === role);
    // The air system: the equipment whose availability is writable; its zones: every equipment with a zone temperature.
    const avail = byRole('operating_mode_command').find((p) => p.writable);
    if (!avail) throw new Error('the model has no writable operating_mode_command (air system availability)');
    const ahuId = avail.equipment_id;
    const heaCmd = byRole('zone_heating_air_temperature_setpoint').find((p) => p.writable && p.equipment_id === ahuId);
    const cooCmd = byRole('zone_cooling_air_temperature_setpoint').find((p) => p.writable && p.equipment_id === ahuId);
    const zones = byRole('zone_air_temperature');
    const fanPower = pts.find((p) => p.equipment_id === ahuId && /fan.*(power|electric)/.test(String(p.openfdd_role)));
    const oatPt = byRole('outside_air_temperature')[0] || byRole('outdoor_air_intake_temperature')[0];
    const oaCmd = OA ? byRole('outdoor_air_intake_damper_position_command').find((p) => p.writable && p.equipment_id === ahuId) : null;
    if (OA && !oaCmd) throw new Error('--oa on but the model has no writable outdoor_air_intake_damper_position_command');
    const oaFrac = pts.find((p) => p.equipment_id === ahuId && p.openfdd_role === 'outdoor_air_intake_damper_position');
    const config = {
      version: 1,
      dry_run: false,
      write: { backend: 'nf_command', bacnet_priority: 8 },
      optimization: {
        optimal_start: {
          schedule_uuid: SCHEDULE.uuid, timezone: 'UTC', occupied_heating_setpoint_c: OCCUPIED.heat, occupied_cooling_setpoint_c: OCCUPIED.cool,
          outputs: [{ equipment: ahuId, role: 'operating_mode_command' }, ...(oaCmd ? [{ equipment: ahuId, role: 'outdoor_air_intake_damper_position_command' }] : [])],
          priority: 13, dry_run: false, zone_sample_fraction: ZONE_SAMPLE,
        },
      },
      equipment: [
        { id: ahuId, type: 'ahu', serves: zones.map((z) => z.equipment_id), points: { operating_mode_command: { uuid: avail.role_id, layer: 'cosim' }, ...(oaCmd ? { outdoor_air_intake_damper_position_command: { uuid: oaCmd.role_id, layer: 'cosim' } } : {}) } },
        ...zones.map((z) => ({ id: z.equipment_id, type: 'vav', points: { zone_air_temperature: { uuid: z.role_id, layer: 'cosim' } } })),
      ],
    };
    const scope = Scope.setFlags(Scope.emptyScope(), config.equipment.map((e) => ({ id: e.id, cls: 'optimization', on: true })), Scope.treeFromConfig(config), new Date().toISOString());
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optstart-cosim-'));

    // NF client stand-in over the latest step: reads are the step's outputs at the sim time, commands are local.
    let last = { outputs: [] };
    let nowMs = 0;
    const commands = [];
    let nextId = 1;
    const value = (roleId) => { const o = (last.outputs || []).find((x) => x.role_id === roleId); return o && o.value !== null && o.quality !== 'invalid' ? Number(o.value) : null; };
    const client = {
      async readPoints(refs) { return { results: refs.map((r) => ({ point: r, scalar: value(r.uuid) === null ? '' : String(value(r.uuid)), ts: new Date(nowMs).toISOString() })) }; },
      async listCommands() { return { commands: commands.map((c) => ({ id: String(c.id), name: c.name, activeWrites: [...c.active].map((uuid) => ({ point: { uuid } })) })) }; },
      async startCommand({ name }) { const c = { id: nextId++, name, active: new Set(), values: {} }; commands.push(c); return { id: String(c.id) }; },
      async extendCommand() { return {}; },
      async cancelCommand(cid) { const i = commands.findIndex((c) => String(c.id) === String(cid)); if (i >= 0) commands.splice(i, 1); return {}; },
      async writeInCommand(spec) { const c = commands.find((x) => String(x.id) === String(spec.command_id)); for (const w of spec.writes) { c.active.add(w.point.uuid); c.values[w.point.uuid] = w.value.real; } return { errors: [] }; },
    };
    const held = () => commands.some((c) => c.values[avail.role_id] === 1);
    // The hook's outdoor air hold goes to the model as its own actuator (0 = no outdoor air), null once released.
    let oaSent;
    const oaHeld = () => (oaCmd ? commands.find((c) => c.active.has(oaCmd.role_id)) : null);
    const pushOa = async () => {
      if (!oaCmd) return;
      const c = oaHeld();
      const v = c ? c.values[oaCmd.role_id] : null;
      if (v === oaSent) return;
      oaSent = v;
      await call(`/v1/sessions/${id}/actuators`, 'PUT', { actuators: [{ role_id: oaCmd.role_id, equipment_id: ahuId, value: v }] });
    };

    let sent = '';
    const bas = async (occupiedMode) => {
      const want = occupiedMode ? 'occupied' : 'unoccupied';
      if (want === sent) return;
      sent = want;
      const v = (x) => (occupiedMode ? null : x);
      const acts = [{ role_id: avail.role_id, equipment_id: ahuId, value: v(0) }];
      if (heaCmd) acts.push({ role_id: heaCmd.role_id, equipment_id: ahuId, value: v(SETBACK.heat) });
      if (cooCmd) acts.push({ role_id: cooCmd.role_id, equipment_id: ahuId, value: v(SETBACK.cool) });
      await call(`/v1/sessions/${id}/actuators`, 'PUT', { actuators: acts });
    };

    const rows = [];
    let startDay = null;
    for (let i = 0; i < 40000; i += 1) {
      try {
        last = await call(`/v1/sessions/${id}/step`, 'POST');
      } catch (e) {
        // The run period ended (EnergyPlus finished) or the worker stopped answering: summarise what ran.
        console.error(`step ${i} failed: ${e.message || e}`);
        break;
      }
      if (i % 2000 === 0) console.error(`step ${i} warmup=${!!last.warmup} ${last.sim_month}-${last.sim_day} ${last.sim_hour}:${last.sim_minute}`);
      if (last.warmup) continue;
      nowMs = Date.UTC(last.sim_year, last.sim_month - 1, last.sim_day, last.sim_hour, last.sim_minute);
      if (startDay === null) startDay = Math.floor(nowMs / 86400000);
      const day = Math.floor(nowMs / 86400000) - startDay;
      if (day > DAYS || (day === DAYS && last.sim_hour >= 10)) break;
      if (rows.length && rows[rows.length - 1].t > new Date(nowMs).toISOString().slice(0, 16)) break; // clock wrapped
      const occ = Timetable.occupied(Timetable.valueAt(SCHEDULE, nowMs, 'UTC').value);
      let os = null;
      if (MODE === 'optstart') {
        const st = await runOptimalStart({ client, root, config, scope, nowMs, servicePriority: 13, ftActive: false, schedule: SCHEDULE });
        os = st.ahus[0];
      }
      await bas(occ || held());
      await pushOa();
      const z = zones.map((p) => value(p.role_id)).filter((x) => x !== null);
      rows.push({
        t: new Date(nowMs).toISOString().slice(0, 16), occ, mode: sent, zmax: Math.max(...z), zmin: Math.min(...z), zmean: z.reduce((a, b) => a + b, 0) / z.length,
        fanW: fanPower ? value(fanPower.role_id) : null, oat: oatPt ? value(oatPt.role_id) : null,
        oa_frac_energyplus: oaFrac ? value(oaFrac.role_id) : null, oa_cmd_held: oaCmd ? oaSent ?? null : undefined,
        ...(os ? { optOn: os.optOn, tOpt: os.tOpt, tNexOcc: os.tNexOcc, action: os.action, reason: os.reason, hook_mode: os.mode || null, sampled: (os.zones && os.zones.sampled) || null } : {}),
      });
    }
    // Per morning: when the system started, zone temperatures at occupancy, minutes until every zone was within
    // 0.5 K of the occupied band, and fan energy before occupancy.
    const mornings = [];
    for (const r of rows) {
      const [d, hm] = r.t.split('T');
      if (hm !== `${OCC_ON}`) continue;
      const dayRows = rows.filter((x) => x.t.startsWith(d));
      const start = dayRows.find((x) => x.t < r.t && x.mode === 'occupied' && x.t.slice(11) >= '00:00');
      const after = dayRows.filter((x) => x.t >= r.t);
      const ok = after.find((x) => x.zmax <= OCCUPIED.cool + 0.5 && x.zmin >= OCCUPIED.heat - 0.5);
      const pre = dayRows.filter((x) => x.t < r.t && x.t.slice(11) >= '00:00');
      mornings.push({
        day: d, system_start: start ? start.t.slice(11) : OCC_ON, zmax_at_occupancy: +r.zmax.toFixed(2), zmin_at_occupancy: +r.zmin.toFixed(2),
        minutes_to_band_after_occupancy: ok ? Math.round((Date.parse(`${ok.t}Z`) - Date.parse(`${r.t}Z`)) / 60000) : null,
        fan_kwh_before_occupancy: +(pre.reduce((a, x) => a + (x.fanW || 0), 0) / 60 / 1000).toFixed(2),
        oat_at_occupancy: r.oat === null ? null : +r.oat.toFixed(1),
        ...(MODE === 'optstart' ? { tOpt_at_start: start ? start.tOpt : null } : {}),
        // Outdoor air fraction (EnergyPlus) while the fan ran before occupancy, and the zones the hook sampled.
        oa_frac_before_occupancy_fan_on: (() => { const f = pre.filter((x) => x.mode === 'occupied' && x.oa_frac_energyplus !== null); return f.length ? { minutes: f.length, max: +Math.max(...f.map((x) => x.oa_frac_energyplus)).toFixed(3) } : null; })(),
        oa_frac_first_hour_occupied_mean: (() => { const f = after.slice(0, 60).filter((x) => x.oa_frac_energyplus !== null); return f.length ? +(f.reduce((a, x) => a + x.oa_frac_energyplus, 0) / f.length).toFixed(3) : null; })(),
        sampled_zones: start && start.sampled ? start.sampled : (pre.find((x) => x.sampled) || {}).sampled || null,
      });
    }
    const summary = { model: MODEL, mode: MODE, oa_hold: !!oaCmd, zone_sample_fraction: ZONE_SAMPLE, occupancy: `${OCC_ON}-${OCC_OFF} weekdays`, setback: SETBACK, occupied: OCCUPIED, zones: zones.length, ahu: ahuId, mornings };
    console.log(JSON.stringify(summary, null, 1));
    if (OUT) fs.writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 1));
  } finally {
    await call(`/v1/sessions/${id}`, 'DELETE').catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });
