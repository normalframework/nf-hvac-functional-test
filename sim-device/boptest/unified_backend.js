'use strict';
/**
 * Adapter for the SDK's graph-bound unified simulation HTTP service. It preserves the BoptestBackend interface used
 * by the NF airside supervisor while leaving session ownership, command sequencing, and release to the service.
 */
const { BoptestBackend, BoptestError, uuidOf, UNITS } = require('./boptest_backend.js');

const API_SCHEMA = 'nf-unified-sim/1';

function makeProjectGraph(model, options) {
  const projectId = options.projectId || `nf:${model.model_id}`;
  const revision = options.revision || model.model_id;
  const projectNode = `project:${projectId}`;
  const siteNode = `${projectNode}:site`;
  const modelNode = `model:${model.model_id}`;
  const controllerId = options.controllerId;
  const nodes = [
    { id: projectNode, kind: 'project' },
    { id: siteNode, kind: 'site' },
    { id: modelNode, kind: 'model' },
    { id: controllerId, kind: 'controller' },
  ];
  const edges = [
    { subject: projectNode, predicate: 'hasPart', object: siteNode },
    { subject: projectNode, predicate: 'hasPart', object: modelNode },
  ];
  const bindingsByPort = new Map();
  const derivedPoints = [];

  for (const equipment of model.equipment) {
    const equipmentId = `equipment:${equipment.id}`;
    nodes.push({ id: equipmentId, kind: 'equipment' });
    edges.push({ subject: siteNode, predicate: 'hasPart', object: equipmentId });
    if (equipment.type === 'ahu') edges.push({ subject: controllerId, predicate: 'controls', object: equipmentId });
    for (const served of equipment.serves || []) {
      edges.push({ subject: equipmentId, predicate: 'serves', object: `equipment:${served}` });
    }
    for (const [role, point] of Object.entries(equipment.points || {})) {
      const pointId = uuidOf(equipment.id, role);
      nodes.push({ id: pointId, kind: 'point' });
      edges.push({ subject: equipmentId, predicate: 'hasPoint', object: pointId });
      const port = point.read || (point.derive && point.derive.from);
      if (!port) continue;
      if (point.derive) {
        derivedPoints.push({ point_id: pointId, source_port: port, kind: point.derive.kind,
          threshold: point.derive.above, note: point.derive.note || '' });
      }
      const commandable = Boolean(point.write);
      const current = bindingsByPort.get(port) || { port, aliases: [], commandable: false };
      if (current.unit && current.unit !== point.model_unit) {
        throw new BoptestError('graph', `shared port ${port} has conflicting units`);
      }
      if (current.commandable && commandable) throw new BoptestError('graph', `duplicate command port ${port}`);
      current.unit = point.model_unit;
      current.aliases.push({ point_id: pointId, equipment_id: equipmentId, role, point });
      if (commandable) current.commandable = true;
      bindingsByPort.set(port, current);
    }
  }

  const bindings = [];
  const portAliases = [];
  for (const entry of bindingsByPort.values()) {
    const primary = entry.commandable
      ? entry.aliases.find((alias) => alias.point.write)
      : entry.aliases[0];
    const binding = {
      point_id: primary.point_id,
      equipment_id: primary.equipment_id,
      role: primary.role,
      unit: entry.unit,
      port: entry.port,
      source_kind: entry.commandable ? 'input_echo' : 'model',
      commandable: entry.commandable,
    };
    if (entry.commandable) {
      const range = primary.point.range;
      if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1]) {
        throw new BoptestError('graph', `commandable point ${primary.point_id} has no finite model range`);
      }
      const convert = UNITS[primary.point.convert || 'identity'];
      binding.min = convert.from(range[0]);
      binding.max = convert.from(range[1]);
      if (binding.min > binding.max) throw new BoptestError('graph', `converted command range is inverted for ${primary.point_id}`);
    }
    bindings.push(binding);
    portAliases.push({ port: entry.port, primary_point_id: primary.point_id,
      point_ids: entry.aliases.map((alias) => alias.point_id) });
  }

  return {
    schema: 'nf-project-graph/1', project_id: projectId, revision, nodes, edges, bindings, parameters: [],
    metadata: { raw_port_aliases: portAliases, derived_points: derivedPoints },
  };
}

function makeServiceModel(model, { modelHash, controllerId, controllerHash }) {
  if (!/^[0-9a-f]{64}$/.test(modelHash || '')) throw new BoptestError('identity', 'modelHash must be an externally verified SHA-256 digest');
  if (!controllerId) throw new BoptestError('identity', 'controllerId is required');
  if (!/^[0-9a-f]{64}$/.test(controllerHash || '')) throw new BoptestError('identity', 'controllerHash must be an externally verified SHA-256 digest');
  return {
    model_id: `model:${model.model_id}`,
    model_hash: modelHash,
    controller_id: controllerId,
    controller_hash: controllerHash,
    backend_version: model.backend_version,
    testcase: model.testcase,
    step_seconds: model.step_seconds,
    start_time_s: model.start_time_s,
    warmup_period_s: model.warmup_period_s,
  };
}

class UnifiedBoptestBackend extends BoptestBackend {
  /** @param {{ unifiedUrl: string, model: any, modelHash: string, controllerId: string, controllerHash: string,
   * projectId?: string, revision?: string, owner?: string, fetchImpl?: typeof fetch, timeoutMs?: number, clock?: () => number }} o */
  constructor(o) {
    super({ baseUrl: o.unifiedUrl, model: o.model, fetchImpl: o.fetchImpl, timeoutMs: o.timeoutMs, clock: o.clock });
    this.unifiedUrl = String(o.unifiedUrl).replace(/\/$/, '');
    this.fetch = o.fetchImpl || fetch;
    this.owner = o.owner || 'nf-boptest-client';
    this.modelHash = o.modelHash;
    this.controllerId = o.controllerId;
    this.controllerHash = o.controllerHash;
    this.graph = makeProjectGraph(this.model, { projectId: o.projectId, revision: o.revision, controllerId: o.controllerId });
    this.serviceModel = makeServiceModel(this.model, o);
    this.bindingsByPoint = new Map(this.graph.bindings.map((binding) => [binding.point_id, binding]));
    this.portAliases = new Map(this.graph.metadata.raw_port_aliases.map((row) => [row.port, row.point_ids]));
    this.pendingReleases = new Set();
    this.leaseToken = null;
    this.leaseExpiresAt = 0;
    this.sessionInfo = null;
    this.graphHash = null;
    this.stopResult = null;
    this.state = 'new';
  }

  async request(method, route, body) {
    let response;
    try {
      response = await this.fetch(`${this.unifiedUrl}${route}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new BoptestError('http', `${method} ${route} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new BoptestError('http', `${method} ${route} returned HTTP ${response.status}`);
    }
    let data;
    try { data = await response.json(); } catch { throw new BoptestError('payload', `${method} ${route} returned invalid JSON`); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BoptestError('payload', `${method} ${route} returned a non-object response`);
    if (data.schema !== API_SCHEMA) throw new BoptestError('schema', `${method} ${route} returned an unexpected API schema`);
    return data;
  }

  async start() {
    if (this.state !== 'new') throw new BoptestError('state', `cannot start session in ${this.state}`);
    this.state = 'starting';
    try {
      const created = await this.request('POST', '/v1/sessions', {
        graph: this.graph, model: this.serviceModel, owner: this.owner,
      });
      if (!created.session_id || typeof created.lease_token !== 'string' || !created.lease_token) {
        throw new BoptestError('create', 'service did not return a session id and lease token');
      }
      if (created.status !== 'running' || !Number.isFinite(created.sim_time) || !Number.isInteger(created.seq)) {
        throw new BoptestError('create', 'service returned an invalid initialized session');
      }
      if (created.model?.model_hash !== this.modelHash || created.controller?.controller_hash !== this.controllerHash) {
        throw new BoptestError('identity', 'service session artifact identity does not match the requested hashes');
      }
      if (!Array.isArray(created.inputs)) throw new BoptestError('inputs', 'service did not return actual BOPTEST input ranges');
      this.inputs = {};
      for (const input of created.inputs) {
        const binding = this.bindingsByPoint.get(input.point_id);
        const effective = input.effective;
        const configured = input.configured;
        const upstream = input.backend;
        if (!binding || !binding.commandable || input.port !== binding.port || input.unit !== binding.unit
          || !effective || !configured || !upstream
          || ![effective.min, effective.max, configured.min, configured.max, upstream.min, upstream.max].every(Number.isFinite)
          || effective.min > effective.max || configured.min > configured.max || upstream.min > upstream.max) {
          throw new BoptestError('inputs', 'service returned invalid effective input range metadata');
        }
        this.inputs[binding.port] = { Unit: input.unit, Minimum: effective.min, Maximum: effective.max,
          ConfiguredMinimum: configured.min, ConfiguredMaximum: configured.max,
          BackendMinimum: upstream.min, BackendMaximum: upstream.max };
      }
      for (const binding of this.graph.bindings) if (binding.commandable && !this.inputs[binding.port]) {
        throw new BoptestError('inputs', `service omitted effective range for ${binding.point_id}`);
      }
      this.testid = String(created.session_id);
      this.leaseToken = created.lease_token;
      this.seq = created.seq;
      this.simTime = created.sim_time;
      this.leaseExpiresAt = this.clock() + 30000;
      this.sessionInfo = created;
      this.graphHash = created.graph_hash;
      this.state = 'running';
      const initial = created.last_result;
      if (!initial || initial.seq !== this.seq || initial.sim_time !== this.simTime
        || initial.session_id !== this.testid || initial.graph_hash !== this.graphHash) {
        throw new BoptestError('observation', 'service did not return its initialized seq-0 observation snapshot');
      }
      this.last = this.decodeResult(initial);
      return {
        session_id: this.testid,
        testid: this.testid,
        sim_time: this.simTime,
        step_s: this.stepSeconds,
        seq: this.seq,
        engine: 'boptest-unified',
        model_id: this.model.model_id,
        model_hash: this.modelHash,
        controller_id: this.controllerId,
        controller_hash: this.controllerHash,
        model_identity_status: created.model.identity_status || 'unknown',
        controller_identity_status: created.controller.identity_status || 'unknown',
        graph_hash: created.graph_hash,
      };
    } catch (error) {
      this.state = 'fault';
      throw error;
    }
  }

  async renewLeaseIfNeeded() {
    if (this.clock() < this.leaseExpiresAt - 10000) return;
    const lease = await this.request('POST', `/v1/sessions/${encodeURIComponent(this.testid)}/lease`, {
      owner: this.owner, ttl_s: 30, current_token: this.leaseToken,
    });
    if (typeof lease.token !== 'string' || !lease.token) throw new BoptestError('lease', 'service returned no renewed lease token');
    this.leaseToken = lease.token;
    this.leaseExpiresAt = this.clock() + Number(lease.expires_in_s || 30) * 1000;
  }

  hold(uuid, value) {
    super.hold(uuid, value);
    if (value === null) this.pendingReleases.add(uuid);
    else this.pendingReleases.delete(uuid);
  }

  releaseAll() {
    for (const uuid of this.held.keys()) this.pendingReleases.add(uuid);
    super.releaseAll();
  }

  async advance() {
    if (this.state !== 'running') throw new BoptestError('state', `session is ${this.state}`);
    if (this.inFlight) throw new BoptestError('busy', 'an advance is already in flight');
    this.inFlight = true;
    const expectedSeq = this.seq + 1;
    try {
      await this.renewLeaseIfNeeded();
      const commands = [];
      for (const [uuid, value] of this.held) {
        const item = this.byUuid.get(uuid);
        const conversion = UNITS[item.point.convert || 'identity'];
        commands.push({ point_id: uuid, value: conversion.from(value), unit: item.point.model_unit });
      }
      for (const uuid of this.pendingReleases) {
        const item = this.byUuid.get(uuid);
        if (!item || !item.point.write) throw new BoptestError('unsupported', `${uuid} is not a commandable model point`);
        commands.push({ point_id: uuid, value: null, unit: item.point.model_unit });
      }
      const response = await this.request('POST', `/v1/sessions/${encodeURIComponent(this.testid)}/advance`, {
        lease_token: this.leaseToken, expected_seq: expectedSeq, commands,
      });
      if (response.session_id !== this.testid || response.graph_hash !== this.graphHash
        || response.seq !== expectedSeq || response.status !== 'running' || response.commands?.accepted !== true
        || response.commands?.applied !== true || response.commands?.applied_seq !== expectedSeq) {
        throw new BoptestError('advance', 'service did not confirm the expected command application and sequence');
      }
      if (!Number.isFinite(response.sim_time) || Math.abs(response.sim_time - (this.simTime + this.stepSeconds)) > 1e-3) {
        throw new BoptestError('time', `unified advance ${expectedSeq} returned unexpected simulation time ${response.sim_time}`);
      }
      const result = this.decodeResult(response);
      this.seq = result.seq;
      this.simTime = result.sim_time;
      this.last = result;
      this.pendingReleases.clear();
      return { seq: this.seq, sim_time: this.simTime, wall_ms: 0, sent: commands,
        acknowledgement: response.commands, server_message: null, observation: result };
    } catch (error) {
      // Do not retry an ambiguous advance. A retry with the same sequence could duplicate applied control.
      this.state = 'fault';
      throw error;
    } finally {
      this.inFlight = false;
    }
  }

  decodeResult(response) {
    if (!Number.isInteger(response.seq) || !Number.isFinite(response.sim_time) || !Array.isArray(response.observations)) {
      throw new BoptestError('observation', 'service returned an invalid observation snapshot');
    }
    const raw = { time: response.sim_time };
    const seen = new Set();
    for (const item of response.observations) {
      if (!item || typeof item.point_id !== 'string' || typeof item.unit !== 'string' || seen.has(item.point_id)) {
        throw new BoptestError('observation', 'service returned duplicate or malformed observation records');
      }
      seen.add(item.point_id);
      const binding = this.bindingsByPoint.get(item.point_id);
      if (!binding) throw new BoptestError('observation', `service returned unknown point ${item.point_id}`);
      if (item.unit !== binding.unit) throw new BoptestError('observation', `unit mismatch for ${item.point_id}`);
      raw[binding.port] = item.quality === 'missing' || item.value === null ? null : item.value;
      if (item.value !== null && (typeof item.value !== 'number' || !Number.isFinite(item.value))) {
        throw new BoptestError('observation', `non-finite observation for ${item.point_id}`);
      }
    }
    for (const binding of this.graph.bindings) if (!seen.has(binding.point_id)) raw[binding.port] = null;
    const observed = this.observe(raw, response.seq);
    return { ...observed, sim_time: response.sim_time };
  }

  async stop() {
    if (!this.testid || this.state === 'stopped') return;
    if (!this.leaseToken) throw new BoptestError('lease', 'cannot stop unified session without its lease token');
    await this.renewLeaseIfNeeded();
    const result = await this.request('DELETE', `/v1/sessions/${encodeURIComponent(this.testid)}`, { lease_token: this.leaseToken });
    this.stopResult = result;
    this.held.clear();
    this.pendingReleases.clear();
    this.leaseToken = null;
    this.state = result.status === 'stopped' && result.release?.status === 'released' ? 'stopped' : 'fault';
    if (this.state !== 'stopped') throw new BoptestError('stop', 'service did not confirm stopped session');
  }
}

module.exports = { UnifiedBoptestBackend, makeProjectGraph, makeServiceModel, API_SCHEMA };
