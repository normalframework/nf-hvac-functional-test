'use strict';
// Client for the co-sim HTTP contract (alfalfa-energyplus-worker PR #17, nf_bridge/docs/cosim-http-contract.md) with
// the `equipment_id` field on every row. Talks to sim-device/eplus/cosim_server.py (live EnergyPlus), the alfalfa
// co-sim API once it serves this contract, or sim-device/fake-cosim.js in tests. Node 20+ (global fetch).
const fs = require('node:fs');
const eplus = require('../hooks/lib/sim/sim_eplus.js');

class CosimClient {
  /**
   * @param {{ baseUrl: string, timeoutMs?: number, stateFile?: string, modelId?: string, timestepMinutes?: number }} o
   *   stateFile keeps the session id between step.js processes (one process per device step); modelId and
   *   timestepMinutes default to the layout's `eplus` block (the data model), never a built-in name
   */
  constructor(o) {
    const ep = /** @type {any} */ (require('../hooks/lib/sim/sim_office.js').LAYOUT.eplus || {});
    this.modelId = String(o.modelId || ep.model_id || '');
    this.timestepMinutes = Number(o.timestepMinutes || ep.timestep_minutes || 1);
    if (!this.modelId) throw new Error('co-sim: no model id (set the layout eplus.model_id or pass modelId)');
    this.baseUrl = String(o.baseUrl).replace(/\/$/, '');
    this.timeoutMs = o.timeoutMs || 120000;
    this.stateFile = o.stateFile || '';
    /** @type {string | null} */
    this.sessionId = null;
    /** @type {any} */
    this.info = null;
  }

  /** @param {string} path @param {string} [method] @param {any} [body] */
  async call(path, method, body) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = /** @type {Error & { status?: number }} */ (new Error(`co-sim ${method || 'GET'} ${path}: ${res.status} ${data.error || text}`));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /** Resume the session in the state file, else start one. */
  async start() {
    if (!this.sessionId && this.stateFile && fs.existsSync(this.stateFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (saved.baseUrl === this.baseUrl) this.sessionId = saved.session_id;
      } catch { /* start a new one */ }
    }
    if (this.sessionId) {
      try {
        this.info = await this.call(`/v1/sessions/${this.sessionId}`);
        if (!this.info.ended) return this.info;
      } catch (err) {
        if (/** @type {any} */ (err).status !== 404) throw err;
      }
    }
    this.info = await this.call('/v1/sessions', 'POST', { model_id: this.modelId, timestep_minutes: this.timestepMinutes });
    this.sessionId = String(this.info.session_id);
    if (this.stateFile) fs.writeFileSync(this.stateFile, JSON.stringify({ baseUrl: this.baseUrl, session_id: this.sessionId }));
    return this.info;
  }

  /** @param {any[]} rows */
  writeActuators(rows) {
    return this.call(`/v1/sessions/${this.sessionId}/actuators`, 'POST', { values: rows });
  }

  /** @param {number} [minutes] */
  step(minutes) {
    return this.call(`/v1/sessions/${this.sessionId}/step`, 'POST', { minutes: minutes || 1 });
  }

  async outputs() {
    const body = await this.call(`/v1/sessions/${this.sessionId}/outputs`);
    return /** @type {any[]} */ (body.values || []);
  }

  end() {
    return this.sessionId ? this.call(`/v1/sessions/${this.sessionId}`, 'DELETE') : Promise.resolve(null);
  }
}

/** Engine code for the page from the session info. @param {any} info */
function engineCode(info) {
  if (info && info.engine === 'energyplus' && info.mode === 'live') return eplus.ENGINE.energyplus;
  if (info && info.engine === 'fake') return eplus.ENGINE.fake;
  return eplus.ENGINE.external;
}

/** Simulated minute of the year from "MM-DDTHH:MM" or an ISO time. @param {string} t */
function clockMinutes(t) {
  const m = String(t || '').match(/(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const days = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][Number(m[1]) - 1] + Number(m[2]) - 1;
  return days * 1440 + Number(m[3]) * 60 + Number(m[4]);
}

/**
 * One 1-minute plant step through the co-sim: commands in, step, outputs onto the sensor values.
 * @param {CosimClient} client started
 * @param {any} cat office catalog
 * @param {Record<string, number>} values present values by sourceId
 * @param {Iterable<string>} commanded sourceIds with an active priority slot
 */
async function stepCosim(client, cat, values, commanded) {
  const binds = eplus.bindings(cat);
  await client.writeActuators(eplus.actuatorRows(binds, values, new Set(commanded)));
  const st = await client.step(1);
  const outputs = await client.outputs();
  return eplus.applyOutputs(cat, values, outputs, { engine: engineCode(client.info), clockMin: clockMinutes(st.simulation_time) ?? undefined });
}

module.exports = { CosimClient, stepCosim, engineCode, clockMinutes };
