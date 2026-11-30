'use strict';

/**
 * Contract adapter between the plugin (its catalog roles and the functional-test Runner) and one co-sim service.
 * Pure: no I/O. All model- and service-specific translation comes from a binding configuration
 * (schema/cosim-binding.schema.json, files in sim-device/bindings/), validated on load, so a second model or a second
 * service is a second configuration file, not a source edit. See docs/COSIM_CONTRACT.md.
 *
 * What it guarantees:
 * - A commanded role the binding cannot serve is reported as unsupported, never sent as something else silently.
 * - A release (value null) is sent only for an override this adapter sent and still owns.
 * - An output row that is missing, null, non-finite or not flagged good by the service is invalid: it carries no
 *   value and never inherits a previous or teaching-plant value.
 * - Every conversion (fraction to percent, m3/s to L/s, a percent mapped to an availability schedule) is recorded
 *   with the row it came from.
 */

const fs = require('node:fs');
const path = require('node:path');
const { Ajv2020 } = require('ajv/dist/2020');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'schema', 'cosim-binding.schema.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true }).compile(SCHEMA);

/** Good quality values a service may send; anything else is invalid. A row without a quality field is good only when its value is finite. */
const GOOD = new Set(['ok', 'good', 'valid']);

/**
 * @typedef {{ role: string, equipment: 'ahu'|'vav'|'plant', kind: string, status: string, note: string, name?: string,
 *   send_value?: number, worker_unit?: string, implied_by?: string, implied_value?: number, worker_role_id?: string }} Control
 * @typedef {{ role: string, equipment: 'ahu'|'vav'|'plant', transform: string, name?: string, worker_equipment?: string,
 *   worker_role_id?: string, note?: string }} Output
 * @typedef {{ schema: string, binding_id: string, model_id: string, contract: string, worker_id: string, release: string,
 *   engine: { energyplus_version: string, idf_version: string, version_note: string }, controls: Control[], outputs: Output[], description?: string }} Binding
 * @typedef {{ equipment_id: string, role_id: string, value: number | null, unit?: string }} PluginRow
 * @typedef {{ equipment_id: string, role_id: string, value: number | null, unit?: string }} WorkerRow
 */

/**
 * Validate a binding configuration against the schema and its own cross-references.
 * @param {unknown} input
 * @returns {{ ok: true, binding: Binding } | { ok: false, errors: string[] }}
 */
function validateBinding(input) {
  if (!validate(input)) {
    return { ok: false, errors: (validate.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`) };
  }
  const b = /** @type {Binding} */ (input);
  /** @type {string[]} */
  const errors = [];
  const seen = new Set();
  for (const c of b.controls) {
    const key = `${c.equipment}|${c.role}`;
    if (seen.has(key)) errors.push(`controls: ${key} is declared twice`);
    seen.add(key);
    if (b.worker_id === '{equipment_id}.{name}' && c.kind !== 'unsupported' && c.kind !== 'implied' && !c.name && !c.worker_role_id) errors.push(`controls: ${key} needs a name`);
    if ((c.kind === 'zero_only' || c.kind === 'disable_only' || c.kind === 'max_forcing') && typeof c.send_value !== 'number') errors.push(`controls: ${key} (${c.kind}) needs send_value`);
    if (c.kind === 'implied' && (!c.implied_by || typeof c.implied_value !== 'number')) errors.push(`controls: ${key} (implied) needs implied_by and implied_value`);
  }
  for (const c of b.controls) {
    if (c.kind === 'implied' && c.implied_by && !seen.has(`${c.equipment}|${c.implied_by}`)) errors.push(`controls: ${c.role} is implied by undeclared ${c.implied_by}`);
  }
  const outs = new Set();
  for (const o of b.outputs) {
    const key = `${o.equipment}|${o.role}`;
    if (outs.has(key)) errors.push(`outputs: ${key} is declared twice`);
    outs.add(key);
    if (b.worker_id === '{equipment_id}.{name}' && !o.name && !o.worker_role_id) errors.push(`outputs: ${key} needs a name`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, binding: b };
}

/** @param {number} v */
const r3 = (v) => Math.round(v * 1000) / 1000;

const TRANSFORMS = Object.freeze({
  identity: { f: (/** @type {number} */ v) => v, unit: (/** @type {string} */ u) => u },
  fraction_to_percent: { f: (/** @type {number} */ v) => v * 100, unit: () => '%' },
  m3s_to_ls: { f: (/** @type {number} */ v) => v * 1000, unit: () => 'L/s' },
  ls_to_m3s: { f: (/** @type {number} */ v) => v / 1000, unit: () => 'm3/s' },
});

class CosimAdapter {
  /**
   * @param {unknown} binding a binding configuration (validated here)
   * @param {any} layout simulator layout (equipment kinds and box design maxima)
   */
  constructor(binding, layout) {
    const v = validateBinding(binding);
    if (!v.ok) throw new Error(`co-sim binding invalid: ${v.errors.join('; ')}`);
    this.binding = v.binding;
    /** @type {Map<string, 'ahu'|'vav'|'plant'>} co-sim equipment id -> kind */
    this.kind = new Map();
    /** @type {Map<string, number>} co-sim box id -> design maximum airflow, L/s */
    this.maxFlow = new Map();
    for (const a of layout.ahus || []) this.kind.set(a.id, 'ahu');
    for (const p of layout.hw_plants || []) this.kind.set(p.id, 'plant');
    for (const z of layout.zones || []) {
      if (!z.eplus_vav) continue;
      this.kind.set(z.eplus_vav, 'vav');
      this.maxFlow.set(z.eplus_vav, Number(z.max_flow_ls));
    }
    /** @type {Map<string, Control>} */
    this.controls = new Map(this.binding.controls.map((c) => [`${c.equipment}|${c.role}`, c]));
    /** @type {Set<string> | null} service-discovered control ids ("<equipment_id>|<worker role id>"), null when the service has no discovery */
    this.discovered = null;
    /** @type {Map<string, { worker: WorkerRow, transform: string }>} overrides this adapter sent and has not released, by "<equipment_id>|<plugin role>" */
    this.owned = new Map();
  }

  get contract() { return this.binding.contract; }

  /**
   * Service role id for a control or output on one piece of equipment.
   * @param {string} equipmentId co-sim equipment id @param {{ role: string, name?: string, worker_role_id?: string }} entry
   */
  workerRole(equipmentId, entry) {
    if (entry.worker_role_id) return entry.worker_role_id;
    return this.binding.worker_id === '{role}' ? entry.role : `${equipmentId}.${entry.name || entry.role}`;
  }

  /**
   * Record what the service says it serves (worker-cosim/2 GET /v1/capabilities). Without discovery, only controls the
   * binding marks available count, and the plan records that the capability came from the binding, not the service.
   * @param {{ controls?: { equipment_id: string, role_id: string }[] } | null} caps
   */
  setDiscovered(caps) {
    this.discovered = caps && Array.isArray(caps.controls) ? new Set(caps.controls.map((c) => `${c.equipment_id}|${c.role_id}`)) : null;
  }

  /**
   * Can the service carry this command? Pure check, used by the plan's downstream precheck and by translate().
   * @param {string} equipmentId co-sim equipment id @param {string} role plugin role @param {number | null} [value]
   * @returns {{ ok: boolean, reason: string | null, kind: string | null, source: string, note?: string }}
   */
  supports(equipmentId, role, value) {
    const kind = this.kind.get(equipmentId);
    const source = this.discovered ? 'service_capabilities' : 'binding_config';
    if (!kind) return { ok: false, reason: `unknown_equipment:${equipmentId}`, kind: null, source };
    const c = this.controls.get(`${kind}|${role}`);
    if (!c) return { ok: false, reason: `no_binding:${role}`, kind: null, source };
    if (c.kind === 'unsupported') return { ok: false, reason: `unsupported_by_model:${role}`, kind: c.kind, source, note: c.note };
    if (c.kind !== 'implied') {
      const wid = `${equipmentId}|${this.workerRole(equipmentId, c)}`;
      if (this.discovered && !this.discovered.has(wid)) return { ok: false, reason: `not_offered_by_service:${role}`, kind: c.kind, source, note: c.note };
      if (!this.discovered && c.status !== 'available') return { ok: false, reason: `intended_not_discovered:${role}`, kind: c.kind, source, note: c.note };
    }
    if (value === null || value === undefined) return { ok: true, reason: null, kind: c.kind, source, note: c.note };
    const v = Number(value);
    if (c.kind === 'zero_only' || c.kind === 'disable_only') {
      if (v !== 0) return { ok: false, reason: `value_unsupported:${role}=${v} (only 0)`, kind: c.kind, source, note: c.note };
    }
    if (c.kind === 'implied' && v !== c.implied_value) return { ok: false, reason: `value_unsupported:${role}=${v} (only ${c.implied_value})`, kind: c.kind, source, note: c.note };
    if (c.kind === 'max_forcing') {
      const max = this.maxFlow.get(equipmentId);
      const forced = role === 'purge_operating_mode_command' ? v >= 0.5 : max !== undefined && v >= 0.99 * max;
      if (!forced) return { ok: false, reason: `value_unsupported:${role}=${v} (only the design maximum ${max} L/s; the model cannot track a lower setpoint)`, kind: c.kind, source, note: c.note };
    }
    return { ok: true, reason: null, kind: c.kind, source, note: c.note };
  }

  /**
   * Plugin actuator rows (sim_eplus.actuatorRows: commanded rows carry a value, uncommanded rows carry null) to
   * service rows. Nulls go out only for overrides this adapter owns.
   * @param {PluginRow[]} rows
   */
  translate(rows) {
    /** @type {WorkerRow[]} */
    const send = [];
    /** @type {{ equipment_id: string, role_id: string, value: number | null, reason: string }[]} */
    const unsupported = [];
    /** @type {{ equipment_id: string, plugin_role: string, worker_role: string | null, value: number | null, sent: number | null, kind: string, unit?: string }[]} */
    const accepted = [];
    /** @type {Map<string, WorkerRow>} one service row per service role (two plugin roles can share one, such as setpoint and purge) */
    const merged = new Map();
    for (const row of rows) {
      const key = `${row.equipment_id}|${row.role_id}`;
      if (row.value === null || row.value === undefined) {
        const held = this.owned.get(key);
        if (!held) continue;
        const wkey = `${held.worker.equipment_id}|${held.worker.role_id}`;
        if (!merged.has(wkey)) merged.set(wkey, { equipment_id: held.worker.equipment_id, role_id: held.worker.role_id, value: null, unit: held.worker.unit });
        accepted.push({ equipment_id: row.equipment_id, plugin_role: row.role_id, worker_role: held.worker.role_id, value: null, sent: null, kind: 'release', unit: held.worker.unit });
        continue;
      }
      const s = this.supports(row.equipment_id, row.role_id, row.value);
      if (!s.ok) {
        unsupported.push({ equipment_id: row.equipment_id, role_id: row.role_id, value: row.value, reason: String(s.reason) });
        continue;
      }
      const kind = /** @type {'ahu'|'vav'|'plant'} */ (this.kind.get(row.equipment_id));
      const c = /** @type {Control} */ (this.controls.get(`${kind}|${row.role_id}`));
      if (c.kind === 'implied') {
        accepted.push({ equipment_id: row.equipment_id, plugin_role: row.role_id, worker_role: null, value: row.value, sent: null, kind: 'implied' });
        continue;
      }
      const sent = c.kind === 'passthrough' ? Number(row.value) : /** @type {number} */ (c.send_value);
      const worker = { equipment_id: row.equipment_id, role_id: this.workerRole(row.equipment_id, c), value: sent, unit: c.worker_unit || row.unit };
      const wkey = `${worker.equipment_id}|${worker.role_id}`;
      const prev = merged.get(wkey);
      if (!prev || prev.value === null || (worker.value !== null && worker.value > /** @type {number} */ (prev.value))) merged.set(wkey, worker);
      accepted.push({ equipment_id: row.equipment_id, plugin_role: row.role_id, worker_role: worker.role_id, value: row.value, sent, kind: c.kind, unit: worker.unit });
    }
    // A shared service role stays held while any plugin role on it is still commanded.
    for (const [wkey, w] of merged) {
      if (w.value !== null) continue;
      const stillHeld = accepted.some((a) => a.sent !== null && `${a.equipment_id}|${a.worker_role}` === wkey);
      if (stillHeld) merged.delete(wkey);
    }
    for (const w of merged.values()) send.push(w);
    return { send, unsupported, accepted };
  }

  /**
   * After the service acknowledged rows: update the owned-override table (only acknowledged rows count).
   * @param {ReturnType<CosimAdapter['translate']>} t @param {Set<string>} ackedWorkerKeys "<equipment_id>|<worker role>" the service acknowledged
   */
  commit(t, ackedWorkerKeys) {
    for (const a of t.accepted) {
      if (!a.worker_role) continue;
      const key = `${a.equipment_id}|${a.plugin_role}`;
      if (!ackedWorkerKeys.has(`${a.equipment_id}|${a.worker_role}`)) continue;
      if (a.sent === null) this.owned.delete(key);
      else this.owned.set(key, { worker: { equipment_id: a.equipment_id, role_id: a.worker_role, value: a.sent, unit: a.unit }, transform: a.kind });
    }
  }

  /** Overrides sent and not yet released, as plugin rows with value null (what a full release must send). */
  releaseRows() {
    return [...this.owned.keys()].map((k) => {
      const [equipment_id, role_id] = k.split('|');
      return { equipment_id, role_id, value: null };
    });
  }

  /**
   * Service output rows to plugin rows with quality. Rows the binding does not declare are listed as unmapped and
   * ignored; declared outputs the service did not send are missing.
   * @param {any[]} rows
   * @returns {{ rows: { equipment_id: string, role_id: string, value: number | null, unit: string, quality: 'ok'|'invalid'|'missing', source: string, worker_role_id: string, transform: string, note?: string }[], invalid: string[], missing: string[], unmapped: string[] }}
   */
  observe(rows) {
    /** @type {Map<string, any>} */
    const byWorker = new Map((rows || []).map((r) => [`${r.equipment_id}|${r.role_id}`, r]));
    const used = new Set();
    /** @type {ReturnType<CosimAdapter['observe']>['rows']} */
    const out = [];
    /** @type {string[]} */
    const invalid = [];
    /** @type {string[]} */
    const missing = [];
    for (const [eq, kind] of this.kind) {
      for (const o of this.binding.outputs) {
        if (o.equipment !== kind) continue;
        const weq = o.worker_equipment || eq;
        const wrole = this.workerRole(eq, o);
        const key = `${weq}|${wrole}`;
        const raw = byWorker.get(key);
        const id = `${eq}|${o.role}`;
        if (!raw) {
          missing.push(id);
          out.push({ equipment_id: eq, role_id: o.role, value: null, unit: '', quality: 'missing', source: 'none', worker_role_id: wrole, transform: o.transform, note: o.note });
          continue;
        }
        used.add(key);
        const t = TRANSFORMS[/** @type {keyof typeof TRANSFORMS} */ (o.transform)];
        const v = raw.value === null || raw.value === undefined || raw.value === '' ? NaN : Number(raw.value);
        const flagged = raw.quality === undefined ? true : GOOD.has(String(raw.quality));
        if (!Number.isFinite(v) || !flagged) {
          invalid.push(id);
          out.push({ equipment_id: eq, role_id: o.role, value: null, unit: t.unit(String(raw.unit || '')), quality: 'invalid', source: String(raw.source || raw.provenance || 'unknown'), worker_role_id: wrole, transform: o.transform, note: o.note });
          continue;
        }
        out.push({ equipment_id: eq, role_id: o.role, value: r3(t.f(v)), unit: t.unit(String(raw.unit || '')), quality: 'ok', source: String(raw.source || raw.provenance || 'unknown'), worker_role_id: wrole, transform: o.transform, note: o.note });
      }
    }
    const unmapped = [...byWorker.keys()].filter((k) => !used.has(k));
    return { rows: out, invalid, missing, unmapped };
  }

  /**
   * Capability report for the plan and the run record: every declared control per equipment kind, with whether the
   * service can carry it and where that answer came from.
   */
  capabilityReport() {
    /** @type {{ equipment: string, role: string, kind: string, supported: boolean, reason: string | null, source: string, note: string }[]} */
    const rows = [];
    const sample = new Map();
    for (const [eq, kind] of this.kind) if (!sample.has(kind)) sample.set(kind, eq);
    for (const c of this.binding.controls) {
      const eq = sample.get(c.equipment);
      if (!eq) continue;
      const s = this.supports(eq, c.role, null);
      rows.push({ equipment: c.equipment, role: c.role, kind: c.kind, supported: s.ok, reason: s.reason, source: s.source, note: c.note });
    }
    return { binding_id: this.binding.binding_id, contract: this.binding.contract, model_id: this.binding.model_id, engine: this.binding.engine, controls: rows };
  }
}

/**
 * Load a binding file (JSON) and build the adapter.
 * @param {string} file @param {any} layout
 */
function loadAdapter(file, layout) {
  return new CosimAdapter(JSON.parse(fs.readFileSync(file, 'utf8')), layout);
}

const { modelDownloadSupport, idfPath, parseModelInfo, verifyIdf } = require('./cosim_model.js');

module.exports = { CosimAdapter, validateBinding, loadAdapter, TRANSFORMS, modelDownloadSupport, idfPath, parseModelInfo, verifyIdf };
