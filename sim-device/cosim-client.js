'use strict';
// Client for a co-sim service, through the contract adapter (hooks/lib/sim/cosim_adapter.js) and a binding
// configuration (sim-device/bindings/*.json) that names the service contract:
//   plugin-cosim/1  sim-device/eplus/cosim_server.py (and sim-device/fake-cosim.js): POST .../actuators {values},
//                   POST .../step {minutes}, GET .../outputs. No capability discovery and no command correlation:
//                   the client can verify only that the step count advanced by exactly the steps requested.
//   cosim-http/1.0  alfalfa-energyplus-worker's live co-sim API (its docs/cosim-http-contract.md, PR #19;
//                   sim-device/fake-cosim.js startFakeWorker in tests): GET /v1/capabilities, per-session writable
//                   catalog (GET .../io), POST .../actuators {values} with 422 for unknown role ids, null release
//                   through reset_actuator with actuator_resets_acknowledged, steps that report the commands they
//                   applied and the step index they were applied at, outputs with source and quality.
// Node 20+ (global fetch). Errors are thrown, never papered over: a rejected or unsupported command, a refused
// release, a step that did not advance or an observation older than the step all raise CosimError with a code.
const fs = require('node:fs');
const path = require('node:path');
const eplus = require('../hooks/lib/sim/sim_eplus.js');
const crypto = require('node:crypto');
const { CosimAdapter, modelDownloadSupport, parseModelInfo, verifyIdf } = require('../hooks/lib/sim/cosim_adapter.js');

const BINDINGS = path.join(__dirname, 'bindings');

class CosimError extends Error {
  /** @param {string} code @param {string} message @param {any} [detail] */
  constructor(code, message, detail) {
    super(`co-sim ${code}: ${message}`);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Default binding for a model: NFFT_COSIM_BINDING (a file path) or sim-device/bindings/<model>.plugin-cosim-v1.json.
 * @param {string} modelId
 */
function defaultBindingFile(modelId) {
  return process.env.NFFT_COSIM_BINDING || path.join(BINDINGS, `${modelId}.plugin-cosim-v1.json`);
}

/** A session the service reports as over (EnergyPlus run ended, failed or stopped): it will never step again. */
function sessionOver(/** @type {any} */ info) {
  return !!info && (info.ended === true || ['failed', 'error', 'ended'].includes(String(info.status)));
}

class CosimClient {
  /**
   * @param {{ baseUrl: string, timeoutMs?: number, createTimeoutMs?: number, warmupTimeoutMs?: number, pollMs?: number,
   *   stateFile?: string, modelId?: string, timestepMinutes?: number, binding?: any, bindingFile?: string, layout?: any,
   *   sleep?: (ms: number) => Promise<void>, fastForward?: boolean, maxFastForwardSteps?: number }} o
   *   timeoutMs: each ordinary request (default 120 s). createTimeoutMs: session create, which loads the model and may
   *   run EnergyPlus sizing and warmup before it answers (default 15 min). warmupTimeoutMs: how long to wait for a
   *   cosim-http/1.0 session to report running (default 15 min). stateFile keeps the session id between step.js
   *   processes. modelId and timestepMinutes default to the layout's `eplus` block (the data model).
   */
  constructor(o) {
    const layout = o.layout || require('../hooks/lib/sim/sim_office.js').LAYOUT;
    const ep = /** @type {any} */ (layout.eplus || {});
    this.modelId = String(o.modelId || ep.model_id || '');
    this.timestepMinutes = Number(o.timestepMinutes || ep.timestep_minutes || 1);
    if (!this.modelId) throw new Error('co-sim: no model id (set the layout eplus.model_id or pass modelId)');
    const binding = o.binding || JSON.parse(fs.readFileSync(o.bindingFile || defaultBindingFile(this.modelId), 'utf8'));
    this.adapter = new CosimAdapter(binding, layout);
    if (this.adapter.binding.model_id !== this.modelId) throw new Error(`co-sim: binding ${this.adapter.binding.binding_id} is for model ${this.adapter.binding.model_id}, not ${this.modelId}`);
    this.baseUrl = String(o.baseUrl).replace(/\/$/, '');
    this.timeoutMs = o.timeoutMs || 120000;
    this.createTimeoutMs = o.createTimeoutMs || 15 * 60000;
    this.warmupTimeoutMs = o.warmupTimeoutMs || 15 * 60000;
    this.pollMs = o.pollMs === undefined ? 2000 : o.pollMs;
    this.sleep = o.sleep || ((/** @type {number} */ ms) => new Promise((ok) => setTimeout(ok, ms)));
    this.stateFile = o.stateFile || '';
    // cosim-http/1.0 holds the EnergyPlus clock through the warmup days too (alfalfa-energyplus-worker steps them one
    // request at a time, warmup: true, no supply airflow). A new session is stepped through them, with nothing held,
    // to the service's operational_start_simulation_time before the first real step.
    this.fastForward = o.fastForward !== false;
    this.maxFastForwardSteps = o.maxFastForwardSteps || 40000;
    /** @type {string | null} */
    this.sessionId = null;
    /** @type {any} */
    this.info = null;
    /** @type {any} */
    this.capabilities = null;
    this.seq = 0;
    /** @type {{ steps: number | null, simulation_time: string | null }} last completed step the client saw */
    this.last = { steps: null, simulation_time: null };
    /** @type {{ wall_ms: number, phase: string }[]} */
    this.timings = [];
    /** @type {Record<string, number | null>} cosim-http/1.0: rows queued since the last step, by service role id */
    this.batch = {};
    /** The session start() replaced because the service reported it over, and why. @type {{ session_id: string | null, reason: string } | null} */
    this.replaced = null;
    /** @type {any[]} cosim-http/1.0: outputs carried by the last step reply */
    this.lastOutputs = [];
  }

  get contract() { return this.adapter.contract; }

  /** @param {string} p @param {string} [method] @param {any} [body] @param {number} [timeoutMs] */
  async call(p, method, body, timeoutMs) {
    const res = await fetch(`${this.baseUrl}${p}`, {
      method: method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs || this.timeoutMs),
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
    if (!res.ok) {
      const err = /** @type {Error & { status?: number, body?: any }} */ (new Error(`co-sim ${method || 'GET'} ${p}: ${res.status} ${/** @type {any} */ (data).error || /** @type {any} */ (data).detail ? JSON.stringify(/** @type {any} */ (data).error || /** @type {any} */ (data).detail) : text}`));
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return /** @type {any} */ (data);
  }

  /** Resume the session in the state file, else start one, then wait until it is ready to step. */
  async start() {
    const t0 = Date.now();
    if (this.contract === 'cosim-http/1.0') {
      try {
        this.capabilities = await this.call('/v1/capabilities');
      } catch (err) {
        throw new CosimError('contract_mismatch', `service has no GET /v1/capabilities (${/** @type {any} */ (err).status || err}); it does not serve cosim-http/1.0`);
      }
      const version = this.capabilities.contract_version || (this.capabilities.capabilities || {}).contract_version;
      if (version !== 'cosim-http/1.0') throw new CosimError('contract_mismatch', `service reports contract ${version}, binding needs cosim-http/1.0`, this.capabilities);
    }
    if (!this.sessionId && this.stateFile && fs.existsSync(this.stateFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (saved.baseUrl === this.baseUrl) {
          this.sessionId = saved.session_id;
          this.seq = Number(saved.seq || 0);
          this.last = saved.last || this.last;
          for (const o of saved.owned || []) this.adapter.owned.set(o.key, o.value);
        }
      } catch { /* start a new one */ }
    }
    if (this.sessionId) {
      try {
        this.info = await this.call(`/v1/sessions/${this.sessionId}`);
        if (!sessionOver(this.info)) return this.awaitReady(t0);
        this.replaced = { session_id: this.sessionId, reason: String(this.info.error || this.info.status) };
      } catch (err) {
        if (/** @type {any} */ (err).status !== 404) throw err;
        this.replaced = { session_id: this.sessionId, reason: 'session not found' };
      }
      this.forget();
    }
    this.info = await this.call('/v1/sessions', 'POST', { model_id: this.modelId, timestep_minutes: this.timestepMinutes }, this.createTimeoutMs);
    this.sessionId = String(this.info.session_id);
    this.save();
    const ready = await this.awaitReady(t0);
    if (this.fastForward) await this.skipWarmup();
    return ready;
  }

  /**
   * cosim-http/1.0: step a new session, with nothing held, until it is out of EnergyPlus warmup and at the service's
   * operational start (capabilities.operational_start_simulation_time, "MM-DDTHH:MM"). Recorded in timings.
   */
  async skipWarmup() {
    if (this.contract !== 'cosim-http/1.0') return { steps: 0 };
    const t0 = Date.now();
    const caps = (this.info && this.info.capabilities) || (this.capabilities && this.capabilities.capabilities) || {};
    const target = clockMinutes(caps.operational_start_simulation_time);
    let n = 0;
    /** @type {any} */
    let st = null;
    while (n < this.maxFastForwardSteps) {
      st = await this.call(`/v1/sessions/${this.sessionId}/step`, 'POST', undefined, Math.max(this.timeoutMs, 15 * 60000));
      n += 1;
      const now = clockMinutes(st.simulation_time);
      if (!st.warmup && (target === null || (now !== null && now >= target))) break;
    }
    if (st && st.warmup) throw new CosimError('warmup_not_done', `session ${this.sessionId} still in warmup after ${n} steps`, { steps: n });
    if (st) {
      this.last = { steps: Number(st.step_index), simulation_time: st.simulation_time || null };
      this.lastOutputs = st.outputs || [];
    }
    this.timings.push({ wall_ms: Date.now() - t0, phase: 'fast_forward' });
    this.save();
    return { steps: n, simulation_time: st ? st.simulation_time : null };
  }

  /**
   * cosim-http/1.0: poll the session until it is running (sizing and warmup done), then read its writable catalog,
   * which is the per-control capability discovery.
   * @param {number} t0
   */
  async awaitReady(t0) {
    if (this.contract === 'cosim-http/1.0') {
      const deadline = Date.now() + this.warmupTimeoutMs;
      while (this.info.status !== 'running' && this.info.status !== 'ready') {
        if (this.info.status === 'failed' || this.info.status === 'error' || this.info.status === 'ended' || this.info.error) throw new CosimError('session_failed', String(this.info.error || this.info.status), this.info);
        if (Date.now() > deadline) throw new CosimError('warmup_timeout', `session ${this.sessionId} still ${this.info.status} after ${this.warmupTimeoutMs} ms`, this.info);
        await this.sleep(this.pollMs);
        this.info = await this.call(`/v1/sessions/${this.sessionId}`);
      }
      const io = await this.call(`/v1/sessions/${this.sessionId}/io`);
      this.adapter.setDiscovered({ controls: (io.points || []).filter((/** @type {any} */ x) => x.writable === true).map((/** @type {any} */ x) => ({ equipment_id: String(x.equipment_id), role_id: String(x.role_id) })) });
    } else if (this.last.steps === null) {
      this.last = { steps: Number(this.info.steps || 0), simulation_time: this.info.simulation_time || null };
    }
    this.timings.push({ wall_ms: Date.now() - t0, phase: 'start' });
    return this.info;
  }

  /** Drop the current session (it ended or is gone): the next start() opens a new one. Nothing it held carries over. */
  forget() {
    this.sessionId = null;
    this.adapter.owned.clear();
    this.batch = {};
    this.last = { steps: null, simulation_time: null };
    this.save();
  }

  save() {
    if (!this.stateFile) return;
    fs.writeFileSync(this.stateFile, JSON.stringify({ baseUrl: this.baseUrl, session_id: this.sessionId, seq: this.seq, last: this.last, owned: [...this.adapter.owned].map(([key, value]) => ({ key, value })) }));
  }

  /**
   * Send plugin actuator rows through the adapter. Commanded rows the model cannot carry are unsupported and every
   * row the service did not acknowledge is rejected; both raise CosimError('command_rejected') after the acknowledged
   * part is recorded. A release the service refuses raises CosimError('release_refused').
   * @param {{ equipment_id: string, role_id: string, value: number | null, unit?: string }[]} rows
   */
  async command(rows) {
    this.seq += 1;
    const commandId = `${this.sessionId}:${this.seq}`;
    const t = this.adapter.translate(rows);
    /** @type {Set<string>} */
    const acked = new Set();
    /** @type {{ equipment_id: string, role_id: string, value: number | null, reason: string }[]} */
    const rejected = [];
    let released = 0;
    if (t.send.length) {
      let reply;
      try {
        reply = await this.call(`/v1/sessions/${this.sessionId}/actuators`, 'POST', { values: t.send });
      } catch (err) {
        const e = /** @type {any} */ (err);
        if (e.status === 422 && e.body && e.body.detail && Array.isArray(e.body.detail.rejected)) {
          // cosim-http/1.0 rejects the whole batch when any role id is unknown: nothing was queued.
          const rows = e.body.detail.rejected.map((/** @type {any} */ x) => ({ equipment_id: String(x.equipment_id || ''), role_id: String(x.role_id), value: null, reason: String(x.reason || 'rejected') }));
          throw new CosimError('command_rejected', `service rejected the batch (422): ${rows.map((/** @type {any} */ x) => `${x.role_id} ${x.reason}`).join(', ')}`, { command_id: commandId, sent: t.send, accepted: [], unsupported: t.unsupported, rejected: rows, released: 0 });
        }
        const nulls = t.send.filter((r) => r.value === null);
        if (nulls.length && e.status && e.status >= 400 && e.status < 500) {
          throw new CosimError('release_refused', `service refused ${nulls.length} release row(s) (value null): ${e.message}`, { command_id: commandId, rows: nulls });
        }
        throw err;
      }
      if (this.contract === 'cosim-http/1.0') {
        const pending = new Set((reply.pending || []).map(String));
        for (const x of reply.rejected || []) rejected.push({ equipment_id: String(x.equipment_id || ''), role_id: String(x.role_id), value: null, reason: String(x.reason || 'rejected') });
        for (const w of t.send) {
          if (!pending.has(w.role_id)) {
            if (!rejected.some((x) => x.role_id === w.role_id)) rejected.push({ ...w, reason: 'not in pending' });
            continue;
          }
          acked.add(`${w.equipment_id}|${w.role_id}`);
          this.batch[w.role_id] = w.value;
          if (w.value === null) released += 1;
        }
      } else {
        const bad = new Set((reply.rejected || []).map((/** @type {any} */ r) => `${r.equipment_id}|${r.role_id}`));
        for (const r of reply.rejected || []) rejected.push({ equipment_id: r.equipment_id, role_id: r.role_id, value: null, reason: String(r.reason || 'rejected') });
        if (Number(reply.accepted) !== t.send.length - bad.size) {
          throw new CosimError('ack_mismatch', `service accepted ${reply.accepted} of ${t.send.length} rows with ${bad.size} rejected`, reply);
        }
        for (const s of t.send) {
          if (bad.has(`${s.equipment_id}|${s.role_id}`)) continue;
          acked.add(`${s.equipment_id}|${s.role_id}`);
          if (s.value === null) released += 1;
        }
      }
    }
    this.adapter.commit(t, acked);
    this.save();
    const ack = { command_id: commandId, sent: t.send, accepted: t.accepted.filter((a) => a.worker_role === null || acked.has(`${a.equipment_id}|${a.worker_role}`)), unsupported: t.unsupported, rejected, released };
    const refusedRelease = rejected.filter((r) => t.send.some((s) => s.value === null && s.equipment_id === r.equipment_id && s.role_id === r.role_id));
    if (refusedRelease.length) throw new CosimError('release_refused', `service refused ${refusedRelease.length} release row(s)`, ack);
    if (t.unsupported.length || rejected.length) throw new CosimError('command_rejected', `${t.unsupported.length} unsupported, ${rejected.length} rejected`, ack);
    return ack;
  }

  /**
   * Advance n timesteps under the last command and verify the step is new. plugin-cosim/1: the reply's step count
   * must be exactly n more than the last one seen. cosim-http/1.0: one timestep per request; the step index must advance,
   * commands_applied must equal the batch queued since the last step, applied_at_step_index must be set, and every
   * release in the batch must be in actuator_resets_acknowledged.
   * @param {number} [n] @param {string} [commandId]
   */
  async step(n, commandId) {
    const k = n || 1;
    const before = this.last.steps;
    const t0 = Date.now();
    if (this.contract === 'cosim-http/1.0' && k !== 1) throw new CosimError('step_unsupported', 'cosim-http/1.0 releases one timestep per request');
    /** @type {any} */
    let st;
    try {
      st = this.contract === 'cosim-http/1.0'
        ? await this.call(`/v1/sessions/${this.sessionId}/step`, 'POST', undefined, Math.max(this.timeoutMs, 15 * 60000))
        : await this.call(`/v1/sessions/${this.sessionId}/step`, 'POST', { minutes: k * this.timestepMinutes });
    } catch (err) {
      const e = /** @type {any} */ (err);
      // cosim-http/1.0 answers 409 once the session's EnergyPlus run has ended (404 once it is gone): it will never
      // step again. Forget it so the next start() opens a new session, instead of failing every step from here on.
      if (this.contract === 'cosim-http/1.0' && (e.status === 409 || e.status === 404)) {
        const old = this.sessionId;
        this.forget();
        throw new CosimError('session_ended', `session ${old} ended (${e.status}): ${e.message}; the next step opens a new session`, { session_id: old, status: e.status, body: e.body });
      }
      throw err;
    }
    const wall = Date.now() - t0;
    /** @type {any} */
    let correlation;
    if (this.contract === 'cosim-http/1.0') {
      const batch = this.batch;
      this.batch = {};
      const idx = Number(st.step_index);
      if (!Number.isFinite(idx) || (before !== null && idx <= before)) throw new CosimError('step_not_advanced', `step_index ${st.step_index}, last completed ${before}`, st);
      const queued = Object.keys(batch);
      if (queued.length) {
        const applied = st.commands_applied || {};
        const differ = queued.filter((q) => !(q in applied) || applied[q] !== batch[q]);
        if (differ.length) throw new CosimError('step_uncorrelated', `step ${idx} applied ${JSON.stringify(applied)}, client queued ${JSON.stringify(batch)}`, st);
        if (st.applied_at_step_index === null || st.applied_at_step_index === undefined || Number(st.applied_at_step_index) > idx) throw new CosimError('step_uncorrelated', `applied_at_step_index ${st.applied_at_step_index} for observation step ${idx}`, st);
        const resets = new Set((st.actuator_resets_acknowledged || []).map(String));
        const unreset = queued.filter((q) => batch[q] === null && !resets.has(q));
        if (unreset.length) throw new CosimError('release_unverified', `no reset_actuator acknowledgement for ${unreset.join(', ')}`, st);
      }
      // The worker may hold a request for a few timesteps until its batch is applied, so one request can advance more
      // than one step. The record keeps the count (steps_advanced); nothing pretends it was one minute.
      correlation = { verified: 'commands_applied', command_id: st.command_id || null, request_command_id: st.request_command_id || null, client_command_id: commandId || null, step_before: before, step_after: idx, steps_advanced: before === null ? null : idx - before, applied_step: queued.length ? Number(st.applied_at_step_index) : null, applied_at: queued.length ? st.simulation_time || null : null, completed_at: st.simulation_time || null, resets_acknowledged: st.actuator_resets_acknowledged || [] };
      this.lastOutputs = st.outputs || [];
      this.last = { steps: idx, simulation_time: st.simulation_time || null };
    } else {
      if (st.completed === false) throw new CosimError('step_not_advanced', 'service reported completed false', st);
      if (before !== null && Number(st.steps) !== before + k) throw new CosimError('step_not_advanced', `step count ${st.steps}, expected ${before + k}`, st);
      if (this.last.simulation_time && st.simulation_time === this.last.simulation_time) throw new CosimError('step_not_advanced', `simulation time stayed at ${st.simulation_time}`, st);
      // plugin-cosim/1 has no command id: the service applies the actuator table it holds at the next timestep's
      // HVAC callback, so a command sent before this step is applied inside it. That is the server's documented
      // behaviour, not something this client can verify.
      correlation = { verified: 'step_count', command_id: commandId || null, step_before: before, step_after: Number(st.steps), applied_step: commandId ? Number(st.steps) - k + 1 : null, applied_at: null, completed_at: st.simulation_time || null };
      this.last = { steps: Number(st.steps), simulation_time: st.simulation_time || null };
    }
    this.save();
    return { ...st, correlation, wall_ms: wall };
  }

  /**
   * Outputs after the last step, translated to plugin roles with quality. The observation must belong to the last
   * completed step (cosim-http/1.0: the step reply itself; plugin-cosim/1: its simulation time).
   */
  async outputs() {
    // cosim-http/1.0 carries the observation in the step reply itself, which is what ties it to that step.
    const body = this.contract === 'cosim-http/1.0'
      ? { simulation_time: this.last.simulation_time, values: this.lastOutputs }
      : await this.call(`/v1/sessions/${this.sessionId}/outputs`);
    if (this.contract !== 'cosim-http/1.0' && this.last.simulation_time && body.simulation_time !== this.last.simulation_time) throw new CosimError('stale_observation', `outputs at ${body.simulation_time}, last step completed at ${this.last.simulation_time}`, { simulation_time: body.simulation_time });
    const seen = this.adapter.observe(/** @type {any[]} */ (body.values || []));
    return { step: this.last.steps, simulation_time: body.simulation_time || this.last.simulation_time, ...seen };
  }

  /** Release every override this client owns (cosim-http/1.0 confirms the resets on the next step reply). */
  async releaseAll() {
    const rows = this.adapter.releaseRows();
    const ack = rows.length ? await this.command(rows) : { command_id: null, released: 0, sent: [], accepted: [], unsupported: [], rejected: [] };
    return { ack, owned_after: this.adapter.owned.size };
  }

  /**
   * cosim-http/1.0: the session's model (bundle, EnergyPlus version, IDF SHA-256), when the service offers model
   * download. Raises CosimError('model_download_unsupported') otherwise.
   */
  async modelInfo() {
    if (this.contract !== 'cosim-http/1.0') throw new CosimError('model_download_unsupported', `contract ${this.contract} has no model download`);
    const caps = this.capabilities || await this.call('/v1/capabilities');
    const support = modelDownloadSupport(caps);
    if (!support.supported) throw new CosimError('model_download_unsupported', String(support.reason));
    if (!this.sessionId) throw new CosimError('no_session', 'start a session before asking for its model');
    const parsed = parseModelInfo(await this.call(`/v1/sessions/${this.sessionId}/model`));
    if (!parsed.ok) throw new CosimError(parsed.code, 'the service described the model incompletely');
    return parsed.model;
  }

  /**
   * Download the session's IDF and check it against the reported SHA-256. Returns the text with the version and hash.
   * @param {any} [model] from modelInfo()
   */
  async downloadIdf(model) {
    const m = model || await this.modelInfo();
    const res = await fetch(`${this.baseUrl}${m.idf_path}`, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new CosimError('idf_download_failed', `GET ${m.idf_path}: ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const v = verifyIdf(sha, m.sha256);
    if (!v.ok) throw new CosimError(String(v.code), `IDF SHA-256 ${sha} does not match the reported ${m.sha256}`);
    return { text: buf.toString('utf8'), sha256: sha, energyplus_version: m.energyplus_version, bundle: m.bundle, bytes: buf.length };
  }

  end() {
    return this.sessionId ? this.call(`/v1/sessions/${this.sessionId}`, 'DELETE') : Promise.resolve(null);
  }
}

/** Engine code for the page from the session info. @param {any} info */
function engineCode(info) {
  // The plugin server says mode "live"; alfalfa-energyplus-worker says "live_pyenergyplus". A replay or batch mode is not live.
  if (info && info.engine === 'energyplus' && (info.mode === 'live' || info.mode === 'live_pyenergyplus')) return eplus.ENGINE.energyplus;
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
 * One plant step through the co-sim with its full record: requested commands, the adapter's translation, the
 * service acknowledgement, the step correlation and the fresh observation with per-point quality.
 * A rejected or unsupported command does not stop the step (the service keeps its acknowledged state); it is in
 * `error` and the caller decides.
 * @param {CosimClient} client started
 * @param {any} cat office catalog
 * @param {Record<string, number>} values present values by sourceId
 * @param {Iterable<string>} commanded sourceIds with an active priority slot
 */
async function stepCosimDetailed(client, cat, values, commanded) {
  const held = new Set(commanded);
  const binds = eplus.bindings(cat);
  const rows = eplus.actuatorRows(binds, values, held);
  /** @type {any} */
  let ack = null;
  /** @type {CosimError | null} */
  let error = null;
  try {
    ack = await client.command(rows);
  } catch (err) {
    if (!(err instanceof CosimError)) throw err;
    error = err;
    ack = err.detail && err.detail.command_id ? err.detail : null;
  }
  const st = await client.step(1, ack ? ack.command_id : undefined);
  const seen = await client.outputs();
  const obs = eplus.observe(cat, values, seen.rows, { engine: engineCode(client.info), clockMin: clockMinutes(seen.simulation_time) ?? undefined });
  return {
    values: obs.values,
    quality: obs.quality,
    record: {
      command_id: ack ? ack.command_id : null,
      requested: rows.filter((r) => r.value !== null),
      accepted: ack ? ack.accepted : [],
      unsupported: ack ? ack.unsupported : [],
      rejected: ack ? ack.rejected : [],
      released: ack ? ack.released : 0,
      error: error ? { code: error.code, message: error.message } : null,
      step: st.correlation,
      simulation_time: seen.simulation_time,
      observation: { step: seen.step, invalid: seen.invalid, missing: seen.missing, unmapped: seen.unmapped.length },
      wall_ms: st.wall_ms,
    },
  };
}

/**
 * One plant step, values only (the sim device's view). Points EnergyPlus did not report have no value.
 * @param {CosimClient} client @param {any} cat @param {Record<string, number>} values @param {Iterable<string>} commanded
 */
async function stepCosim(client, cat, values, commanded) {
  const r = await stepCosimDetailed(client, cat, values, commanded);
  if (r.record.error) throw new CosimError(r.record.error.code, r.record.error.message, r.record);
  return r.values;
}

module.exports = { CosimClient, CosimError, stepCosim, stepCosimDetailed, engineCode, clockMinutes, defaultBindingFile, BINDINGS };
