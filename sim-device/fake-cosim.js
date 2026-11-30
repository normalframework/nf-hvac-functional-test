'use strict';
// Fake co-sim service for tests: the co-sim HTTP contract (alfalfa-energyplus-worker PR #17 plus `equipment_id`)
// over a small first-order plant built from the simulator layout's data model (its air handlers, plants and zone
// boxes with design flows). It is NOT EnergyPlus and says so: sessions report engine "fake", mode "fake". It exists so
// CI can prove the hook -> actuator -> next-step path without EnergyPlus; sim-device/eplus/cosim_server.py is the
// live EnergyPlus service with the same contract.
//   node sim-device/fake-cosim.js [--port 8093]
const http = require('node:http');
const crypto = require('node:crypto');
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

/** Roles the fake plant reads, per equipment kind; anything else is rejected, as a real service must. */
const FAKE_CONTROLS = Object.freeze({
  ahu: new Set(['supply_fan_command', 'outdoor_air_intake_damper_position_command', 'return_damper_position_command', 'cooling_valve_position_command', 'heating_valve_position_command', 'discharge_air_temperature_setpoint']),
  vav: new Set(['discharge_air_volume_flow_rate_setpoint', 'purge_operating_mode_command', 'terminal_unit_heating_valve_position_command']),
  plant: new Set(['hot_water_pump_command', 'hot_water_pump_speed_command', 'boiler_enable_command']),
});

/** @param {ReturnType<typeof plantFrom>} P @returns {Map<string, 'ahu'|'vav'|'plant'>} */
function knownEquipment(P) {
  /** @type {Map<string, 'ahu'|'vav'|'plant'>} */
  const m = new Map();
  for (const a of P.ahus) { m.set(a.id, 'ahu'); for (const b of a.boxes) m.set(b.id, 'vav'); }
  for (const p of P.plants) m.set(p.id, 'plant');
  return m;
}

/** "MM-DDTHH:MM" of a minute of 2026. @param {number} minute */
function simTime(minute) {
  const d = new Date(Date.UTC(2026, 0, 1) + minute * 60000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * Start a fake co-sim server (contract plugin-cosim/1).
 * @param {{ port?: number, layout?: any, startMinute?: number, staleOutputs?: boolean }} [o]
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
      // o.staleOutputs emulates a server that answers with the packet completed before the last step.
      if (req.method === 'GET' && parts[3] === 'outputs') return send(200, o.staleOutputs && s.prev ? s.prev : { simulation_time: s.time(), values: s.rows });
      if (req.method === 'POST' && parts[3] === 'actuators') {
        let accepted = 0;
        /** @type {any[]} */
        const rejected = [];
        const known = knownEquipment(s.P);
        for (const v of body.values || []) {
          const k = `${v.equipment_id}|${v.role_id}`;
          const kind = known.get(v.equipment_id);
          if (!kind || !FAKE_CONTROLS[kind].has(v.role_id)) { rejected.push({ equipment_id: v.equipment_id, role_id: v.role_id, reason: kind ? 'unknown role_id' : 'unknown equipment_id' }); continue; }
          if (v.value === null || v.value === undefined) s.cmd.delete(k); else s.cmd.set(k, Number(v.value));
          accepted += 1;
        }
        return send(200, { accepted, rejected });
      }
      if (req.method === 'POST' && parts[3] === 'step') {
        const k = Math.max(1, Math.round(Number(body.minutes || s.P.step) / s.P.step));
        s.prev = { simulation_time: s.time(), values: s.rows };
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


/**
 * Worker-side ids of the fake worker, mirroring alfalfa-energyplus-worker models/cosim_bundles/<model>/role_map.json
 * (`<equipment_id>.<name>`; plant rows under "plant." on equipment "HW Loop"). Output rows: plugin role of the fake
 * plant -> worker name, factor from the plant's unit, worker unit.
 */
const WORKER_OUTPUTS = Object.freeze({
  ahu: [['outdoor_air_intake_temperature', 'oat', 1, '°C'], ['mixed_air_temperature', 'mat', 1, '°C'], ['return_air_temperature', 'rat', 1, '°C'], ['discharge_air_temperature', 'dat', 1, '°C'], ['supply_air_volume_flow_rate', 'supply_airflow', 1, 'm³/s'], ['outdoor_air_flow_fraction', 'oa_damper_position', 0.01, 'fraction']],
  vav: [['zone_air_temperature', 'zone_temp', 1, '°C'], ['discharge_air_volume_flow_rate', 'airflow', 0.001, 'm³/s'], ['damper_position', 'damper_position', 0.01, 'fraction']],
  plant: [['supply_hot_water_temperature', 'hw_supply_temp', 1, '°C'], ['return_hot_water_temperature', 'hw_return_temp', 1, '°C']],
});

/**
 * Fake worker serving contract cosim-http/1.0 as alfalfa-energyplus-worker PR #19 documents it
 * (docs/cosim-http-contract.md there). NOT EnergyPlus: engine "fake". Options emulate defects seen on 2026-11-30 so
 * tests can prove the client refuses them:
 * - coilAvailability false: no cooling/heating availability commands in the writable catalog (the worker at 9f6c3e1);
 * - nullRelease false: a null value is refused with 422 (the worker at 9f6c3e1);
 * - applyLag true: the step answers with the packet completed before the batch was applied (the packet-queue offset);
 * - silentUnknown true: an unknown role id is accepted into pending and then dropped (the worker at 9f6c3e1);
 * - missingOutputs: worker names whose rows come back null with source and quality "missing" (default: damper
 *   position and the hot-water temperatures, as on the worker at 9f6c3e1);
 * - warmupPolls: session GETs that report "starting" before "running".
 * - warmupSteps: step replies marked warmup: true (EnergyPlus warmup days, as the worker reports them) before real ones.
 * - modelDownload true: advertise model_download and serve GET /v1/sessions/{id}/model and /v1/models/{bundle}/idf
 *   (a fake IDF); idfCorrupt true reports a SHA-256 that does not match the bytes.
 * @param {{ port?: number, layout?: any, startMinute?: number, coilAvailability?: boolean, nullRelease?: boolean, applyLag?: boolean, silentUnknown?: boolean, missingOutputs?: string[], warmupPolls?: number, warmupSteps?: number, operationalStart?: string, modelDownload?: boolean, idfCorrupt?: boolean }} [o]
 * @returns {Promise<{ url: string, close: () => Promise<void>, sessions: Map<string, any> }>}
 */
function startFakeWorker(o = {}) {
  const layout = o.layout || office.LAYOUT;
  const coils = o.coilAvailability !== false;
  const missingOutputs = new Set(o.missingOutputs || ['damper_position', 'hw_supply_temp', 'hw_return_temp']);
  const CONTRACT = 'cosim-http/1.0';
  const capabilities = { contract_version: CONTRACT, model_download: o.modelDownload === true, supports_null_release: o.nullRelease !== false, supports_command_correlation: true, vav_max_flow_strategy: 'scheduled_minimum_air_flow_fraction_to_terminal_maximum', oa_recirc_strategy: 'outdoor_air_controller_mass_flow_override', coil_off_strategy: coils ? 'availability_schedule_override' : null, ...(o.operationalStart ? { operational_start_simulation_time: o.operationalStart } : {}) };
  /** @type {Map<string, any>} */
  const sessions = new Map();
  let n = 0;
  /** @param {ReturnType<typeof plantFrom>} P */
  const writable = (P) => {
    const c = [];
    for (const a of P.ahus) {
      c.push({ equipment_id: a.id, role_id: `${a.id}.oa_damper_command`, unit: 'kg/s', writable: true });
      if (coils) {
        c.push({ equipment_id: a.id, role_id: `${a.id}.cooling_availability_command`, unit: 'fraction', writable: true });
        c.push({ equipment_id: a.id, role_id: `${a.id}.heating_availability_command`, unit: 'fraction', writable: true });
      }
      for (const b of a.boxes) c.push({ equipment_id: b.id, role_id: `${b.id}.min_flow_fraction`, unit: 'fraction', writable: true });
    }
    return c;
  };
  /** Worker overrides -> the fake plant's command map. @param {any} x */
  const plantCmd = (x) => {
    /** @type {Map<string, number>} */
    const cmd = new Map();
    for (const a of x.P.ahus) {
      const oa = x.over.get(`${a.id}.oa_damper_command`);
      if (oa !== undefined) cmd.set(`${a.id}|outdoor_air_intake_damper_position_command`, oa <= 0 ? 0 : clamp((100 * oa) / Math.max(0.1, 1.2 * x.supply), 0, 100));
      const clg = x.over.get(`${a.id}.cooling_availability_command`);
      if (clg !== undefined && clg <= 0) cmd.set(`${a.id}|cooling_valve_position_command`, 0);
      const htg = x.over.get(`${a.id}.heating_availability_command`);
      if (htg !== undefined && htg <= 0) cmd.set(`${a.id}|heating_valve_position_command`, 0);
      for (const b of a.boxes) {
        const f = x.over.get(`${b.id}.min_flow_fraction`);
        if (f !== undefined) cmd.set(`${b.id}|discharge_air_volume_flow_rate_setpoint`, clamp(f, 0, 1) * b.max);
      }
    }
    return cmd;
  };
  /** Plant rows -> worker rows. @param {any} x @param {any[]} rows */
  const workerRows = (x, rows) => {
    const by = new Map(rows.map((r) => [`${r.equipment_id}|${r.role_id}`, r]));
    const out = [];
    for (const [eq, kind] of knownEquipment(x.P)) {
      for (const [role, name, k, unit] of WORKER_OUTPUTS[kind]) {
        const plant = kind === 'plant';
        const r = by.get(`${eq}|${role}`);
        const bad = missingOutputs.has(String(name)) || !r;
        out.push({ equipment_id: plant ? 'HW Loop' : eq, role_id: plant ? `plant.${name}` : `${eq}.${name}`, value: bad ? null : Math.round(Number(r.value) * Number(k) * 100000) / 100000, unit, source: bad ? 'missing' : 'fake', quality: bad ? 'missing' : 'valid' });
      }
    }
    return out;
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const send = (/** @type {number} */ code, /** @type {any} */ body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      const body = raw ? JSON.parse(raw) : {};
      const parts = String(req.url || '').split('?')[0].split('/').filter(Boolean);
      const s = parts[2] ? sessions.get(parts[2]) : null;
      const P0 = plantFrom(layout);
      const info = (/** @type {any} */ x) => ({ session_id: x.id, model_id: x.P.modelId, status: x.status, energyplus_version: null, timestep_minutes: x.P.step, mode: 'fake', error: null, engine: 'fake', warmup_typical_steps: 0, capabilities });
      if (req.method === 'GET' && parts.join('/') === 'v1/health') return send(200, { ok: true, contract_version: CONTRACT, engine: 'fake', mode: 'fake', bundles: [P0.modelId], capabilities });
      if (req.method === 'GET' && parts.join('/') === 'v1/capabilities') return send(200, { contract_version: CONTRACT, capabilities });
      // Model download (only with modelDownload: true): a fake IDF, NOT an EnergyPlus model.
      const fakeIdf = `! Fake IDF from the contract test double, not an EnergyPlus model.\nVersion,24.2;\nBuilding,${P0.modelId};\n`;
      const fakeSha = crypto.createHash('sha256').update(o.idfCorrupt ? `${fakeIdf}x` : fakeIdf).digest('hex');
      if (o.modelDownload === true && req.method === 'GET' && parts.length === 4 && parts[0] === 'v1' && parts[1] === 'models' && parts[3] === 'idf') {
        if (decodeURIComponent(parts[2]) !== P0.modelId) return send(404, { detail: 'unknown bundle' });
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-EnergyPlus-Version': '24.2.0-fake', 'X-IDF-SHA256': fakeSha });
        res.end(fakeIdf);
        return undefined;
      }
      if (o.modelDownload === true && req.method === 'GET' && parts.length === 4 && parts[0] === 'v1' && parts[1] === 'sessions' && parts[3] === 'model') {
        if (!sessions.get(parts[2])) return send(404, { detail: 'session not found' });
        return send(200, { model_id: P0.modelId, bundle: P0.modelId, energyplus_version: '24.2.0-fake', idf_version: '24.2', idf_sha256: fakeSha, idf_bytes: Buffer.byteLength(fakeIdf), idf_url: `/v1/models/${P0.modelId}/idf` });
      }
      if (req.method === 'POST' && parts.join('/') === 'v1/sessions') {
        if (body.model_id !== P0.modelId) return send(404, { detail: `unknown model_id ${body.model_id}` });
        n += 1;
        const x = { id: `fakew-${n}`, P: P0, over: new Map(), pending: /** @type {Record<string, number | null>} */ ({}), lagged: /** @type {any} */ (null), minute: o.startMinute ?? (201 * 1440 + 13 * 60), steps: 0, supply: 5, status: (o.warmupPolls || 0) > 0 ? 'starting' : 'running', polls: 0, rows: /** @type {any[]} */ ([]) };
        x.rows = workerRows(x, stepPlant(x.P, new Map(), x.minute));
        sessions.set(x.id, x);
        return send(201, info(x));
      }
      if (!s) return send(404, { detail: 'session not found' });
      if (req.method === 'GET' && parts.length === 3) {
        s.polls += 1;
        if (s.status === 'starting' && s.polls >= (o.warmupPolls || 0)) s.status = 'running';
        return send(200, info(s));
      }
      if (req.method === 'DELETE') { sessions.delete(s.id); return send(204, undefined); }
      if (s.status !== 'running') return send(409, { detail: `session is ${s.status}` });
      if (req.method === 'GET' && parts[3] === 'io') {
        const outs = [...knownEquipment(s.P)].flatMap(([eq, kind]) => WORKER_OUTPUTS[kind].map(([, name, , unit]) => ({ equipment_id: kind === 'plant' ? 'HW Loop' : eq, role_id: kind === 'plant' ? `plant.${name}` : `${eq}.${name}`, unit, writable: false })));
        return send(200, { session_id: s.id, model_id: s.P.modelId, timestep_minutes: s.P.step, points: [...writable(s.P), ...outs] });
      }
      if (req.method === 'GET' && parts[3] === 'outputs') return send(200, { session_id: s.id, simulation_time: null, outputs: s.rows, values: s.rows });
      if (req.method === 'POST' && parts[3] === 'actuators') {
        const values = body.values || [];
        if (o.nullRelease === false && values.some((/** @type {any} */ v) => v.value === null)) return send(422, { detail: [{ type: 'float_type', loc: ['body', 'values', 0, 'value'], msg: 'Input should be a valid number' }] });
        const known = new Set(writable(s.P).map((c) => c.role_id));
        const unknown = values.filter((/** @type {any} */ v) => !known.has(v.role_id));
        if (unknown.length && !o.silentUnknown) return send(422, { detail: { message: 'one or more unknown role_ids', rejected: unknown.map((/** @type {any} */ v) => ({ role_id: v.role_id, reason: 'unknown_role_id' })) } });
        /** @type {Record<string, number | null>} */
        const pending = {};
        for (const v of values) pending[v.role_id] = v.value === null ? null : Number(v.value);
        s.pending = pending; // as the worker does: a new write replaces the queued batch
        return send(200, { accepted: values.length, rejected: [], pending: Object.keys(pending), session_id: s.id });
      }
      if (req.method === 'POST' && parts[3] === 'step') {
        const batch = s.pending;
        s.pending = {};
        /** @type {string[]} */
        const resets = [];
        const known = new Set(writable(s.P).map((c) => c.role_id));
        for (const [rid, v] of Object.entries(batch)) {
          if (!known.has(rid)) continue; // silentUnknown: dropped here, as the worker at 9f6c3e1 did
          if (v === null) { if (s.over.delete(rid)) resets.push(rid); } else s.over.set(rid, v);
        }
        const prev = { rows: s.rows, minute: s.minute, steps: s.steps };
        s.minute += s.P.step;
        const rows = stepPlant(s.P, plantCmd(s), s.minute);
        s.steps += 1;
        const supply = rows.find((r) => r.role_id === 'supply_air_volume_flow_rate');
        if (supply) s.supply = Number(supply.value);
        s.rows = workerRows(s, rows);
        const applied = Object.keys(batch).length ? batch : {};
        const reply = o.applyLag && Object.keys(batch).length
          ? { step_index: prev.steps, simulation_time: simTime(prev.minute), outputs: prev.rows, commands_applied: {}, applied_at_step_index: null, actuator_resets_acknowledged: [] }
          : { step_index: s.steps, simulation_time: simTime(s.minute), outputs: s.rows, commands_applied: applied, applied_at_step_index: Object.keys(applied).length ? s.steps : null, actuator_resets_acknowledged: resets };
        return send(200, { session_id: s.id, warmup: s.steps <= (o.warmupSteps || 0), meta: { mode: 'fake' }, command_id: `obs-${s.steps}`, request_command_id: `req-${s.steps}`, completed_at_step_index: reply.step_index, ...reply });
      }
      return send(404, { detail: 'not found' });
    });
  });
  return new Promise((ok) => server.listen(o.port || 0, '127.0.0.1', () => {
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    ok({ url: `http://127.0.0.1:${addr.port}`, sessions, close: () => new Promise((done) => server.close(() => done())) });
  }));
}

module.exports = { startFakeCosim, startFakeWorker, plantFrom, stepPlant, FAKE_CONTROLS };

if (require.main === module) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 8093;
  const start = process.argv.includes('--worker') ? startFakeWorker : startFakeCosim;
  start({ port }).then((f) => console.log(`fake co-sim (not EnergyPlus) on ${f.url}`));
}
