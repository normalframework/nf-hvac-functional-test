'use strict';
// BOPTEST backend for the simulator: one BOPTEST test case behind the same semantic point identities the hooks bind
// to. A model configuration (sim-device/boptest/models/*.json, schema/sim-backend-model.schema.json) maps NF
// equipment, Open-FDD roles and units onto the test case's measurement (`*_y`) and input (`*_u`) names; nothing here
// knows a test case, a zone count or a point-name suffix.
//
// Lifecycle: discover (inputs/measurements), initialize (select, initialize, set and verify the 60 s step), apply and
// advance (held overrides go out as `<name>_u` with `<name>_activate` = 1, released ones with `_activate` = 0),
// observe (the payload of the advance that just ran, never an earlier one), release and stop. One session owner
// advances time. Every request has a timeout; a failed or timed-out advance is not retried, because the server may
// or may not have applied it: the session faults and must be restarted.
//
// Node 20+ (global fetch). `fetchImpl` can be injected so the contract tests open no network connection.
const fs = require('node:fs');
const path = require('node:path');
const { Ajv2020 } = require('ajv/dist/2020');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'schema', 'sim-backend-model.schema.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(SCHEMA);

class BoptestError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`boptest ${code}: ${message}`);
    this.code = code;
  }
}

/** Unit conversions from the model's unit to the NF (SI display) unit, and back for writes. */
const UNITS = Object.freeze({
  'K>degC': { to: (/** @type {number} */ v) => v - 273.15, from: (/** @type {number} */ v) => v + 273.15 },
  '1>%': { to: (/** @type {number} */ v) => v * 100, from: (/** @type {number} */ v) => v / 100 },
  'm3/s>L/s': { to: (/** @type {number} */ v) => v * 1000, from: (/** @type {number} */ v) => v / 1000 },
  identity: { to: (/** @type {number} */ v) => v, from: (/** @type {number} */ v) => v },
});

/**
 * Validate a model configuration and its cross-references.
 * @param {unknown} input
 * @returns {{ ok: true, model: any } | { ok: false, errors: string[] }}
 */
function validateModel(input) {
  if (!validate(input)) return { ok: false, errors: (validate.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`) };
  const m = /** @type {any} */ (input);
  const errors = [];
  const ids = new Set(m.equipment.map((/** @type {any} */ e) => e.id));
  if (ids.size !== m.equipment.length) errors.push('equipment ids must be unique');
  const writes = new Set();
  for (const e of m.equipment) {
    for (const s of e.serves || []) if (!ids.has(s)) errors.push(`${e.id} serves unknown ${s}`);
    for (const [role, p] of Object.entries(e.points)) {
      const pt = /** @type {any} */ (p);
      if (pt.write && !pt.write.endsWith('_u')) errors.push(`${e.id}.${role}: write ${pt.write} is not a BOPTEST input`);
      if (pt.write && writes.has(pt.write)) errors.push(`${e.id}.${role}: duplicate write port ${pt.write}`);
      if (pt.write) writes.add(pt.write);
      if (!pt.model_unit) errors.push(`${e.id}.${role}: model_unit is required`);
      if (pt.derive && !['threshold'].includes(pt.derive.kind)) errors.push(`${e.id}.${role}: unknown derive kind`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, model: m };
}

/** NF-side uuid of a point: the hooks only ever see these. */
const uuidOf = (/** @type {string} */ eq, /** @type {string} */ role) => `bop:${eq}.${role}`;

class BoptestBackend {
  /**
   * @param {{ baseUrl: string, model: any, fetchImpl?: typeof fetch, timeoutMs?: number, initTimeoutMs?: number,
   *   clock?: () => number }} o
   */
  constructor(o) {
    const v = validateModel(o.model);
    if (!v.ok) throw new Error(`boptest model invalid: ${v.errors.join('; ')}`);
    this.model = v.model;
    this.baseUrl = String(o.baseUrl).replace(/\/$/, '');
    this.fetch = o.fetchImpl || fetch;
    this.timeoutMs = o.timeoutMs || 30000;
    this.initTimeoutMs = o.initTimeoutMs || 10 * 60000;
    this.clock = o.clock || (() => Date.now());
    /** @type {string | null} */
    this.testid = null;
    this.simTime = null;
    this.stepSeconds = Number(this.model.step_seconds);
    this.state = 'new';
    this.inFlight = false;
    this.lastApiMessage = null;
    this.cleanupError = null;
    this.seq = 0;
    /** @type {Map<string, number>} uuid -> held NF value */
    this.held = new Map();
    /** @type {any} last observation: { seq, sim_time, acquired_ms, values: Map<uuid, {value, source, unit}> } */
    this.last = null;
    this.inputs = null;
    this.measurements = null;
    /** @type {Map<string, { eq: string, role: string, point: any }>} */
    this.byUuid = new Map();
    for (const e of this.model.equipment) for (const [role, p] of Object.entries(e.points)) this.byUuid.set(uuidOf(e.id, role), { eq: e.id, role, point: p });
  }

  /** @param {string} method @param {string} p @param {any} [body] @param {number} [timeoutMs] */
  async call(method, p, body, timeoutMs) {
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}/${p}`, {
        method, headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs || this.timeoutMs),
      });
    } catch (e) {
      throw new BoptestError('http', `${method} ${p}: ${e instanceof Error ? e.message : e}`);
    }
    const text = await res.text();
    if (res.status !== 200) throw new BoptestError('http', `${method} ${p}: HTTP ${res.status} ${text.slice(0, 200)}`);
    let data;
    try { data = JSON.parse(text); } catch { throw new BoptestError('payload', `${method} ${p}: not JSON`); }
    return data;
  }

  /** @param {string} method @param {string} p @param {any} [body] @param {number} [timeoutMs] */
  async payload(method, p, body, timeoutMs) {
    const d = await this.call(method, p, body, timeoutMs);
    if (!d || typeof d !== 'object' || !('payload' in d)) throw new BoptestError('payload', `${method} ${p}: no payload`);
    if (d.status !== undefined && d.status !== 200) throw new BoptestError('payload', `${method} ${p}: ${d.message}`);
    this.lastApiMessage = typeof d.message === 'string' ? d.message : null;
    return d.payload;
  }

  /** Select, initialize, set and verify the step, discover the test case's points and check the model's names exist. */
  async start() {
    if (this.state !== 'new') throw new BoptestError('state', `cannot start session in ${this.state}`);
    this.state = 'starting';
    try {
    const sel = await this.call('POST', `testcases/${this.model.testcase}/select`, undefined, this.initTimeoutMs);
    if (!sel.testid) throw new BoptestError('select', 'no testid');
    this.testid = String(sel.testid);
    const init = await this.payload('PUT', `initialize/${this.testid}`, { start_time: this.model.start_time_s, warmup_period: this.model.warmup_period_s }, this.initTimeoutMs);
    await this.payload('PUT', `step/${this.testid}`, { step: this.stepSeconds });
    const step = Number(await this.payload('GET', `step/${this.testid}`));
    if (Math.abs(step - this.stepSeconds) > 1e-6) throw new BoptestError('step', `step is ${step} s, expected ${this.stepSeconds} s`);
    this.inputs = await this.payload('GET', `inputs/${this.testid}`);
    this.measurements = await this.payload('GET', `measurements/${this.testid}`);
    const missing = [];
    for (const { eq, role, point } of this.byUuid.values()) {
      if (point.read && !(point.read in this.measurements) && !(point.read in this.inputs)) missing.push(`${eq}.${role} read ${point.read}`);
      if (point.write && (!(point.write in this.inputs) || !(`${point.write.slice(0, -2)}_activate` in this.inputs))) missing.push(`${eq}.${role} write ${point.write}`);
      if (point.derive && !(point.derive.from in this.measurements)) missing.push(`${eq}.${role} derive ${point.derive.from}`);
    }
    if (missing.length) throw new BoptestError('model', `test case does not declare: ${missing.join(', ')}`);
    for (const { eq, role, point } of this.byUuid.values()) {
      for (const name of new Set([point.read, point.write, point.derive && point.derive.from].filter(Boolean))) {
        const meta = this.measurements[name] || this.inputs[name];
        if (!meta || meta.Unit !== point.model_unit) throw new BoptestError('unit', `${eq}.${role}: ${name} unit ${meta && meta.Unit}, expected ${point.model_unit}`);
      }
      const sourceUnit = { 'K>degC': 'K', '1>%': '1', 'm3/s>L/s': 'm3/s' }[point.convert];
      if (sourceUnit && sourceUnit !== point.model_unit) throw new BoptestError('unit', `${eq}.${role}: conversion disagrees with model_unit`);
    }
    if (typeof init.time !== 'number' || !Number.isFinite(init.time)) throw new BoptestError('time', 'initialization has no finite simulation time');
    this.simTime = Number(init.time);
    this.state = 'running';
    this.last = this.observe(init, 0);
    return { testid: this.testid, sim_time: this.simTime, step_s: step, inputs: Object.keys(this.inputs).length, measurements: Object.keys(this.measurements).length };
    } catch (error) {
      if (this.testid) {
        try { await this.stop(); } catch (cleanup) { this.cleanupError = String(cleanup); }
      }
      this.state = 'fault';
      throw error;
    }
  }

  /** Map one BOPTEST payload to NF points. @param {Record<string, any>} payload @param {number} seq */
  observe(payload, seq) {
    const values = new Map();
    for (const [uuid, { point }] of this.byUuid) {
      if (point.derive) {
        const raw = payload[point.derive.from];
        values.set(uuid, typeof raw === 'number' && Number.isFinite(raw) ? { value: raw > point.derive.above ? 1 : 0, source: 'derived', quality: 'valid', note: point.derive.note } : { value: null, source: 'missing', quality: 'missing' });
        continue;
      }
      const name = point.read || null;
      if (!name) continue;
      const raw = payload[name];
      const conv = UNITS[/** @type {keyof typeof UNITS} */ (point.convert || 'identity')];
      values.set(uuid, typeof raw === 'number' && Number.isFinite(raw) ? { value: conv.to(raw), source: name.endsWith('_u') ? 'model_input_echo' : 'model_state', quality: 'valid', from: name } : { value: null, source: 'missing', quality: 'missing', from: name });
    }
    return { seq, sim_time: Number(payload.time), acquired_ms: this.clock(), values };
  }

  /** Hold (number) or release (null) an NF point's value. @param {string} uuid @param {number | null} value */
  hold(uuid, value) {
    const b = this.byUuid.get(uuid);
    if (!b || !b.point.write) throw new BoptestError('unsupported', `${uuid} is not writable in model ${this.model.model_id}`);
    if (value === null) this.held.delete(uuid);
    else {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new BoptestError('value', `${uuid} requires a finite number`);
      const conv = UNITS[/** @type {keyof typeof UNITS} */ (b.point.convert || 'identity')];
      const wire = conv.from(value);
      const meta = this.inputs && this.inputs[b.point.write];
      if (meta && ((typeof meta.Minimum === 'number' && wire < meta.Minimum) || (typeof meta.Maximum === 'number' && wire > meta.Maximum))) throw new BoptestError('range', `${uuid} is outside the declared model input range`);
      this.held.set(uuid, value);
    }
  }

  /** The advance body: every writable point gets an explicit _activate; held values (including 0) are sent. */
  signals() {
    /** @type {Record<string, number>} */
    const s = {};
    for (const [uuid, { point }] of this.byUuid) {
      if (!point.write) continue;
      const act = `${point.write.slice(0, -2)}_activate`;
      if (this.held.has(uuid)) {
        const conv = UNITS[/** @type {keyof typeof UNITS} */ (point.convert || 'identity')];
        s[point.write] = conv.from(/** @type {number} */ (this.held.get(uuid)));
        s[act] = 1;
      } else s[act] = 0;
    }
    return s;
  }

  /** Advance one step with the current holds; returns the fresh observation and the request trace. */
  async advance() {
    if (this.state !== 'running') throw new BoptestError('state', `session is ${this.state}`);
    if (this.inFlight) throw new BoptestError('busy', 'an advance is already in flight');
    this.inFlight = true;
    try {
    const seq = ++this.seq;
    const body = this.signals();
    const t0 = this.clock();
    let payload;
    try {
      payload = await this.payload('POST', `advance/${this.testid}`, body);
    } catch (e) {
      this.state = 'fault';
      throw e;
    }
    const t = Number(payload.time);
    if (!Number.isFinite(t) || Math.abs(t - (/** @type {number} */ (this.simTime) + this.stepSeconds)) > 1e-3) {
      this.state = 'fault';
      throw new BoptestError('time', `advance ${seq} returned time ${payload.time}, expected ${/** @type {number} */ (this.simTime) + this.stepSeconds}`);
    }
    this.simTime = t;
    this.last = this.observe(payload, seq);
    return { seq, sim_time: t, wall_ms: this.clock() - t0, sent: body, server_message: this.lastApiMessage, observation: this.last };
    } finally { this.inFlight = false; }
  }

  /** Release every hold; the next advance sends _activate = 0 for all of them. */
  releaseAll() { this.held.clear(); }

  async stop() {
    if (!this.testid || this.state === 'stopped') return;
    // PUT /stop answers 200 with a plain-text body.
    try {
      const res = await this.fetch(`${this.baseUrl}/stop/${this.testid}`, { method: 'PUT', signal: AbortSignal.timeout(this.timeoutMs) });
      await res.text();
      if (res.status !== 200) throw new BoptestError('http', `PUT stop: HTTP ${res.status}`);
      this.state = 'stopped';
    } catch (error) { this.state = 'fault'; throw error; }
  }
}

module.exports = { BoptestBackend, BoptestError, validateModel, uuidOf, UNITS };
