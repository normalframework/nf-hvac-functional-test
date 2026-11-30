'use strict';
// Fake co-sim service for tests: the co-sim HTTP contract (alfalfa-energyplus-worker PR #17 plus `equipment_id`)
// over a small first-order plant built from the simulator layout's data model (its air handlers, plants and zone
// boxes with design flows). It is NOT EnergyPlus and says so: sessions report engine "fake", mode "fake". It exists so
// CI can prove the hook -> actuator -> next-step path without EnergyPlus; sim-device/eplus/cosim_server.py is the
// live EnergyPlus service with the same contract.
//   node sim-device/fake-cosim.js [--port 8093]
const http = require('node:http');
const office = require('../hooks/lib/sim/sim_office.js');

const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Math.max(lo, Math.min(hi, v));

/** @param {any} layout */
function plantFrom(layout) {
  const ep = layout.eplus || {};
  const ahus = layout.ahus.map((/** @type {any} */ a) => ({
    id: a.id,
    boxes: layout.zones.filter((/** @type {any} */ z) => z.eplus_vav && (z.fed_by_ahu || a.id) === a.id).map((/** @type {any} */ z) => ({ id: z.eplus_vav, max: Number(z.max_flow_ls), min: Number(z.min_flow_ls || 0.3 * z.max_flow_ls), zat: 24, hw: z.hw_source || null })),
  }));
  const plants = (layout.hw_plants || []).map((/** @type {any} */ p) => ({ id: p.id, design: Number(((ep.hw_plants || {})[p.id] || {}).pump_design_flow_ls || 1), hws: 60, sp: Number(((ep.hw_plants || {})[p.id] || {}).hws_setpoint_c || 82) }));
  return { modelId: String(ep.model_id || 'layout'), step: Number(ep.timestep_minutes || 1), ahus, plants };
}

/**
 * One plant step. Commands: Map "equipment|role" -> number (absent = released, the plant's own sequence).
 * @param {ReturnType<typeof plantFrom>} P @param {Map<string, number>} cmd @param {number} minute
 */
function stepPlant(P, cmd, minute) {
  /** @type {{ equipment_id: string, role_id: string, value: number, unit: string, source: string }[]} */
  const rows = [];
  const put = (/** @type {string} */ eq, /** @type {string} */ role, /** @type {number} */ value, /** @type {string} */ unit) => rows.push({ equipment_id: eq, role_id: role, value: Math.round(value * 1000) / 1000, unit, source: 'fake' });
  const c = (/** @type {string} */ eq, /** @type {string} */ role) => cmd.get(`${eq}|${role}`);
  const oat = 26 + 2 * Math.sin((minute / 1440) * 2 * Math.PI);
  /** @type {Map<string, number>} reheat water demand by plant, L/s */
  const hwDemand = new Map();
  for (const a of P.ahus) {
    const fanCmd = c(a.id, 'supply_fan_command');
    const on = fanCmd === undefined ? true : fanCmd >= 0.5;
    const rat = a.boxes.reduce((t, b) => t + b.zat, 0) / Math.max(1, a.boxes.length);
    const oaCmd = c(a.id, 'outdoor_air_intake_damper_position_command');
    const oaPct = on ? (oaCmd === undefined ? 19 : clamp(oaCmd, 0, 100)) : 0;
    const mat = (oaPct / 100) * oat + (1 - oaPct / 100) * rat;
    const datSp = c(a.id, 'discharge_air_temperature_setpoint') ?? 12.8;
    const clg = c(a.id, 'cooling_valve_position_command');
    const htg = c(a.id, 'heating_valve_position_command');
    const fanHeat = 0.7;
    let dat = mat + fanHeat;
    let clgPct = 0;
    if (on && !(clg !== undefined && clg <= 0) && dat > datSp) { clgPct = clamp((dat - datSp) * 10, 0, 100); dat = datSp; }
    if (on && !(htg !== undefined && htg <= 0) && dat < datSp) dat = datSp;
    let total = 0;
    for (const b of a.boxes) {
      const purge = c(b.id, 'purge_operating_mode_command');
      const sp = c(b.id, 'discharge_air_volume_flow_rate_setpoint');
      const native = clamp(b.min + (b.zat - 23.5) * 0.5 * (b.max - b.min), b.min, b.max);
      // A commanded airflow setpoint is a floor on the box's own flow, as in the EnergyPlus model (min-flow schedule).
      const floor = purge !== undefined && purge >= 0.5 ? b.max : sp === undefined ? 0 : clamp(sp, 0, b.max);
      const flow = on ? Math.max(native, floor) : 0;
      const rh = c(b.id, 'terminal_unit_heating_valve_position_command');
      const rhPct = rh === undefined ? 0 : clamp(rh, 0, 100);
      const plant = P.plants.find((p) => p.id === b.hw) || P.plants[0];
      const hot = plant ? plant.hws > 40 : false;
      const bdat = dat + (hot && flow > 0 ? (rhPct / 100) * 15 : 0);
      if (plant && rhPct > 0) hwDemand.set(plant.id, (hwDemand.get(plant.id) || 0) + (rhPct / 100) * plant.design * (b.max / a.boxes.reduce((t, x) => t + x.max, 0)));
      b.zat += flow > 0 ? ((bdat - b.zat) * flow) / (b.max * 60) + 0.02 : 0.03;
      total += flow;
      put(b.id, 'discharge_air_volume_flow_rate', flow, 'L/s');
      put(b.id, 'damper_position', on ? (100 * flow) / b.max : 0, '%');
      put(b.id, 'discharge_air_temperature', on ? bdat : b.zat, 'C');
      put(b.id, 'zone_air_temperature', b.zat, 'C');
      put(b.id, 'zone_air_temperature_setpoint', 24, 'C');
    }
    put(a.id, 'outdoor_air_intake_temperature', oat, 'C');
    put(a.id, 'return_air_temperature', rat, 'C');
    put(a.id, 'return_air_humidity', 45, '%');
    put(a.id, 'mixed_air_temperature', on ? mat : rat, 'C');
    put(a.id, 'discharge_air_temperature', on ? dat : rat, 'C');
    put(a.id, 'discharge_air_temperature_setpoint', datSp, 'C');
    put(a.id, 'outdoor_air_flow_fraction', oaPct, '%');
    put(a.id, 'cooling_valve_position', clgPct, '%');
    put(a.id, 'heating_valve_position', 0, '%');
    put(a.id, 'supply_air_volume_flow_rate', total / 1000, 'm3/s');
  }
  for (const p of P.plants) {
    const pumpCmd = c(p.id, 'hot_water_pump_command');
    const pumpOn = pumpCmd === undefined || pumpCmd >= 0.5;
    const blr = c(p.id, 'boiler_enable_command');
    const enabled = blr === undefined || blr >= 0.5;
    const flow = pumpOn ? Math.min(hwDemand.get(p.id) || 0, p.design * 1.05) : 0;
    const fire = enabled && flow > 0 && p.hws < p.sp ? 100 : 0;
    p.hws += fire ? Math.min(8, p.sp - p.hws) : -1;
    p.hws = Math.max(20, p.hws);
    put(p.id, 'hot_water_flow', flow, 'L/s');
    put(p.id, 'supply_hot_water_temperature', p.hws, 'C');
    put(p.id, 'return_hot_water_temperature', flow > 0 ? p.hws - 11 : p.hws, 'C');
    put(p.id, 'supply_hot_water_temperature_setpoint', p.sp, 'C');
    put(p.id, 'boiler_firing_rate', fire, '%');
  }
  return rows;
}

/**
 * Start a fake co-sim server.
 * @param {{ port?: number, layout?: any, startMinute?: number }} [o]
 * @returns {Promise<{ url: string, close: () => Promise<void>, sessions: Map<string, any> }>}
 */
function startFakeCosim(o = {}) {
  const layout = o.layout || office.LAYOUT;
  /** @type {Map<string, any>} */
  const sessions = new Map();
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const send = (/** @type {number} */ code, /** @type {any} */ body) => {
        const data = body === undefined ? '' : JSON.stringify(body);
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(data);
      };
      const body = raw ? JSON.parse(raw) : {};
      const parts = String(req.url || '').split('?')[0].split('/').filter(Boolean);
      const s = parts[2] ? sessions.get(parts[2]) : null;
      const info = (/** @type {any} */ x) => ({ session_id: x.id, model_id: x.P.modelId, engine: 'fake', mode: 'fake', energyplus_version: null, timestep_minutes: x.P.step, simulation_time: x.time(), steps: x.steps, ended: false });
      if (req.method === 'GET' && parts.join('/') === 'v1/health') return send(200, { ok: true, engine: 'fake', models: [plantFrom(layout).modelId] });
      if (req.method === 'POST' && parts.join('/') === 'v1/sessions') {
        const P = plantFrom(layout);
        if (body.model_id !== P.modelId) return send(400, { error: `unknown model_id; this server has ['${P.modelId}']` });
        n += 1;
        const x = { id: `fake-${n}`, P, cmd: new Map(), minute: o.startMinute ?? (201 * 1440 + 13 * 60), steps: 0, rows: /** @type {any[]} */ ([]),
          time() { const d = new Date(Date.UTC(2026, 0, 1) + this.minute * 60000); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; } };
        x.rows = stepPlant(P, x.cmd, x.minute);
        sessions.set(x.id, x);
        return send(200, info(x));
      }
      if (!s) return send(404, { error: 'unknown session' });
      if (req.method === 'GET' && parts.length === 3) return send(200, info(s));
      if (req.method === 'GET' && parts[3] === 'outputs') return send(200, { simulation_time: s.time(), values: s.rows });
      if (req.method === 'POST' && parts[3] === 'actuators') {
        for (const v of body.values || []) {
          const k = `${v.equipment_id}|${v.role_id}`;
          if (v.value === null || v.value === undefined) s.cmd.delete(k); else s.cmd.set(k, Number(v.value));
        }
        return send(200, { accepted: (body.values || []).length, rejected: [] });
      }
      if (req.method === 'POST' && parts[3] === 'step') {
        const k = Math.max(1, Math.round(Number(body.minutes || s.P.step) / s.P.step));
        for (let i = 0; i < k; i += 1) { s.minute += s.P.step; s.rows = stepPlant(s.P, s.cmd, s.minute); s.steps += 1; }
        return send(200, { simulation_time: s.time(), completed: true, steps: s.steps });
      }
      if (req.method === 'DELETE') { sessions.delete(s.id); return send(204, undefined); }
      return send(404, { error: 'not found' });
    });
  });
  return new Promise((ok) => server.listen(o.port || 0, '127.0.0.1', () => {
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    ok({ url: `http://127.0.0.1:${addr.port}`, sessions, close: () => new Promise((done) => server.close(() => done())) });
  }));
}

module.exports = { startFakeCosim, plantFrom, stepPlant };

if (require.main === module) {
  const i = process.argv.indexOf('--port');
  startFakeCosim({ port: i > 0 ? Number(process.argv[i + 1]) : 8093 }).then((f) => console.log(`fake co-sim (not EnergyPlus) on ${f.url}`));
}
