import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_PATH = path.join(ROOT, 'sim-device/boptest/models/boptest_multizone_office_simple_air.json');
const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
const { UnifiedBoptestBackend, makeProjectGraph, API_SCHEMA } = require('../sim-device/boptest/unified_backend.js');
const MODEL_HASH = 'a'.repeat(64);
const CONTROLLER_HASH = 'b'.repeat(64);

function rawValue(binding) {
  if (binding.unit === 'K') return 289.15;
  if (binding.unit === 'W') return 20;
  if (binding.unit === 'Pa') return 120;
  if (binding.unit === '1') return 0.5;
  if (binding.unit === 'm3/s') return 0.1;
  return 1;
}

function serviceFetch({ failAdvance = false } = {}) {
  const calls = [];
  let created;
  let seq = 0;
  let simTime = 16848000;
  const values = new Map();
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ route, method: options.method || 'GET', body });
    const response = (data, status = 200) => ({ status, json: async () => data });
    if (route === '/v1/sessions' && options.method === 'POST') {
      const request = body;
      for (const binding of request.graph.bindings) values.set(binding.port, rawValue(binding));
      created = {
        schema: API_SCHEMA, session_id: 'session_123', project_id: request.graph.project_id, revision: request.graph.revision,
        graph_hash: 'c'.repeat(64), model: { model_hash: request.model.model_hash, identity_status: 'configured_unverified' },
        controller: { controller_hash: request.model.controller_hash, identity_status: 'configured_unverified' }, status: 'running',
        inputs: request.graph.bindings.filter((binding) => binding.commandable).map((binding) => ({
          point_id: binding.point_id, port: binding.port, unit: binding.unit,
          configured: { min: binding.min, max: binding.max },
          backend: binding.port === 'hvac_oveAhu_dpSet_u'
            ? { min: 50, max: 410 }
            : { min: binding.min - 10, max: binding.max + 10 },
          effective: binding.port === 'hvac_oveAhu_dpSet_u'
            ? { min: 50, max: binding.max }
            : { min: binding.min, max: binding.max },
          policy: 'intersect_declared_limits',
        })),
        sim_time: simTime, seq: 0, lease_token: 'opaque-lease-token',
        last_result: {
          schema: API_SCHEMA, session_id: 'session_123', graph_hash: 'c'.repeat(64), seq: 0, sim_time: simTime,
          observations: request.graph.bindings.map((binding) => ({
            point_id: binding.point_id,
            value: binding.port === 'hvac_reaZonCor_TZon_y' ? null : values.get(binding.port),
            unit: binding.unit,
            quality: binding.port === 'hvac_reaZonCor_TZon_y' ? 'missing' : 'sim',
            source_kind: binding.source_kind, source: 'boptest', sim_time: simTime,
          })),
        },
      };
      return response(created, 201);
    }
    if (route === '/v1/sessions/session_123/advance' && options.method === 'POST') {
      if (failAdvance) throw new Error('mock timeout after dispatch');
      assert.equal(body.expected_seq, seq + 1);
      assert.equal(body.lease_token, 'opaque-lease-token');
      for (const command of body.commands) {
        const binding = createdGraph.bindings.find((b) => b.point_id === command.point_id);
        if (command.value === null) values.set(binding.port, rawValue(binding));
        else values.set(binding.port, command.value);
      }
      seq += 1;
      simTime += 60;
      return response({
        schema: API_SCHEMA, session_id: 'session_123', graph_hash: 'c'.repeat(64), seq, sim_time: simTime,
        status: 'running',
        commands: { accepted: true, applied: true, applied_seq: seq, requested: body.commands },
        observations: createdGraph.bindings.map((binding) => ({
          point_id: binding.point_id, value: values.get(binding.port), unit: binding.unit,
          quality: 'sim', source_kind: binding.source_kind, source: 'boptest', sim_time: simTime,
        })),
      });
    }
    if (route === '/v1/sessions/session_123' && options.method === 'DELETE') {
      assert.equal(body.lease_token, 'opaque-lease-token');
      return response({ schema: API_SCHEMA, session_id: 'session_123', status: 'stopped', release: { status: 'released' } });
    }
    if (route === '/v1/sessions/session_123/lease' && options.method === 'POST') {
      return response({ schema: API_SCHEMA, session_id: 'session_123', token: 'opaque-lease-token', expires_in_s: 30 });
    }
    throw new Error(`unexpected unified API request ${options.method} ${route}`);
  };
  let createdGraph;
  const wrappedFetch = async (url, options) => {
    if (new URL(url).pathname === '/v1/sessions' && options?.method === 'POST') {
      createdGraph = JSON.parse(options.body).graph;
    }
    return fetchImpl(url, options);
  };
  return { fetchImpl: wrappedFetch, calls, get created() { return created; } };
}

function backend(fetchImpl, extra = {}) {
  return new UnifiedBoptestBackend({
    unifiedUrl: 'http://unified.test', model, modelHash: MODEL_HASH,
    controllerId: 'controller:airside-g36', controllerHash: CONTROLLER_HASH,
    fetchImpl, ...extra,
  });
}

test('graph binds unique raw ports and keeps aliases and derivatives explicit', () => {
  const graph = makeProjectGraph(model, { controllerId: 'controller:airside-g36' });
  assert.equal(new Set(graph.bindings.map((binding) => binding.port)).size, graph.bindings.length);
  assert.ok(graph.nodes.some((node) => node.id === 'bop:ahu_1.supply_fan_operating_status' && node.kind === 'point'));
  const fan = graph.metadata.derived_points.find((item) => item.point_id === 'bop:ahu_1.supply_fan_operating_status');
  assert.equal(fan.source_port, 'hvac_reaAhu_PFanSup_y');
  assert.equal(fan.threshold, 10);
  const dsp = graph.bindings.find((binding) => binding.port === 'hvac_oveAhu_dpSet_u');
  assert.equal(dsp.commandable, true);
  assert.equal(dsp.unit, 'Pa');
  for (const item of graph.metadata.raw_port_aliases) assert.ok(item.point_ids.includes(item.primary_point_id));
});

test('unified backend consumes initial snapshot, converts commands, decodes qualities, and releases through service', async () => {
  const service = serviceFetch();
  const client = backend(service.fetchImpl);
  const started = await client.start();
  assert.equal(started.seq, 0);
  assert.equal(started.model_identity_status, 'configured_unverified');
  assert.equal(client.graph.bindings.find((binding) => binding.port === 'hvac_oveAhu_TSupSet_u').min, 285.15);
  assert.equal(client.inputs.hvac_oveAhu_dpSet_u.Minimum, 50);
  assert.equal(client.inputs.hvac_oveAhu_dpSet_u.Maximum, 400);
  assert.equal(service.calls.filter((call) => call.route.endsWith('/advance')).length, 0);
  assert.equal(client.last.values.get('bop:vav_cor.zone_air_temperature').value, null);
  assert.equal(client.last.values.get('bop:ahu_1.supply_fan_operating_status').value, 1);

  client.hold('bop:ahu_1.discharge_air_temperature_setpoint', 15);
  client.hold('bop:ahu_1.discharge_air_static_pressure_setpoint', 140);
  const step = await client.advance();
  assert.equal(step.seq, 1);
  assert.ok(Math.abs(step.sent.find((command) => command.point_id.endsWith('discharge_air_temperature_setpoint')).value - 288.15) < 1e-9);
  assert.equal(client.last.values.get('bop:ahu_1.discharge_air_temperature_setpoint').value, 15);
  assert.equal(client.last.values.get('bop:ahu_1.supply_fan_operating_status').value, 1);

  client.releaseAll();
  const released = await client.advance();
  assert.equal(released.seq, 2);
  assert.equal(released.sent.length, 2);
  assert.ok(released.sent.every((command) => command.value === null));
  await client.stop();
  assert.equal(client.state, 'stopped');
  assert.equal(service.calls.at(-1).method, 'DELETE');
});

test('unified advance is never retried after an ambiguous transport failure', async () => {
  const service = serviceFetch({ failAdvance: true });
  const client = backend(service.fetchImpl);
  await client.start();
  await assert.rejects(client.advance(), /mock timeout after dispatch/);
  assert.equal(client.state, 'fault');
  assert.equal(service.calls.filter((call) => call.route.endsWith('/advance')).length, 1);
});

test('unified backend requires real artifact hashes and never derives identity from names', () => {
  assert.throws(() => new UnifiedBoptestBackend({
    unifiedUrl: 'http://unified.test', model, modelHash: '', controllerId: 'controller:airside-g36',
    controllerHash: CONTROLLER_HASH, fetchImpl: async () => {},
  }), /modelHash must be an externally verified SHA-256 digest/);
});
