// Demo mode: the whole page on fixture data (demo-data.js) with no station. Nothing is sent anywhere.
// A simulated run loops on an accelerated clock so the state machine, countdowns and commands move.
// Browser global NfftDemo.
(function (root) {
  'use strict';

  const SCALE = 60;
  const IDLE_MS = 8000;
  const PRECHECK_MS = 3000;
  const WRITE_MS = 1500;
  const RELEASE_MS = 3000;
  const REPORT_MS = 8000;

  function create() {
    const data = /** @type {any} */ (root).NfftDemoData;
    const Trigger = /** @type {any} */ (root).NfftTrigger;
    const Rrule = /** @type {any} */ (root).NfftRrule;
    const preview = data.preview;
    const steps = preview.steps;
    const work = steps.filter((/** @type {any} */ s) => s.step_id !== 'recovery');
    const recovery = steps.find((/** @type {any} */ s) => s.step_id === 'recovery');
    let doc = Trigger.normalize(data.trigger);
    let t0 = Date.now();
    /** @type {null | { at: number, from: string }} */
    let aborted = null;
    let attention = false;
    let runSeq = 1;

    const simNow = () => t0 + (Date.now() - t0) * SCALE;
    const runId = () => `demo-run-${String(runSeq).padStart(3, '0')}`;

    /** Timeline in real ms from t0. */
    function timeline() {
      /** @type {{ phase: string, start: number, end: number, index: number, written: number }[]} */
      const parts = [];
      let t = IDLE_MS;
      parts.push({ phase: 'IDLE', start: 0, end: t, index: -1, written: 0 });
      parts.push({ phase: 'PRECHECK', start: t, end: t + PRECHECK_MS, index: -1, written: 0 });
      t += PRECHECK_MS;
      work.forEach((/** @type {any} */ step, /** @type {number} */ i) => {
        const len = step.hold_ms / SCALE;
        const phase = step.step_id === 'ahu.baseline' ? 'BASELINE' : 'STEP';
        const writes = (step.writes || []).length;
        parts.push({ phase, start: t, end: t + len, index: steps.indexOf(step) >= 0 ? steps.indexOf(step) : i, written: writes ? t + WRITE_MS : t });
        t += len;
      });
      parts.push({ phase: 'RELEASING', start: t, end: t + RELEASE_MS, index: steps.length - 2, written: 0 });
      t += RELEASE_MS;
      if (recovery) {
        const len = recovery.hold_ms / SCALE;
        parts.push({ phase: 'RECOVERY', start: t, end: t + len, index: steps.indexOf(recovery), written: 0 });
        t += len;
      }
      parts.push({ phase: 'COMPLETE', start: t, end: t + REPORT_MS, index: steps.length - 1, written: 0 });
      return { parts, total: t + REPORT_MS };
    }
    const plan = timeline();

    function current() {
      let elapsed = Date.now() - t0;
      if (aborted) {
        const since = Date.now() - aborted.at;
        if (since > RELEASE_MS + REPORT_MS) {
          aborted = null;
          runSeq += 1;
          t0 = Date.now();
          elapsed = 0;
        } else {
          return { phase: since < RELEASE_MS ? 'RELEASING' : 'ABORTED', start: aborted.at - t0, index: -1, written: 0, reason: 'abort' };
        }
      }
      if (elapsed >= plan.total) {
        runSeq += 1;
        t0 = Date.now();
        elapsed = 0;
      }
      const part = plan.parts.find((p) => elapsed >= p.start && elapsed < p.end) || plan.parts[0];
      return { ...part, reason: part.phase === 'COMPLETE' ? 'complete' : '' };
    }

    function status() {
      const part = current();
      const sim = (/** @type {number} */ realOffset) => t0 + realOffset * SCALE;
      const active = !['IDLE', 'COMPLETE', 'ABORTED'].includes(part.phase);
      const elapsedReal = Date.now() - t0;
      return {
        ok: true,
        state: attention ? 'NEEDS_ATTENTION' : part.phase,
        step_index: part.index,
        run_id: part.phase === 'IDLE' ? '' : runId(),
        overrides: active ? 4 : 0,
        needs_attention: attention,
        dry_run: true,
        capability: [],
        reason: part.reason || '',
        run_started_at: sim(IDLE_MS),
        step_started_at: sim(part.start),
        step_written: part.written === 0 || elapsedReal >= part.written,
        max_total_ms: 150 * 60000,
        pending_start: false,
        steps: steps.map((/** @type {any} */ s) => ({ step_id: s.step_id, hold_ms: s.hold_ms, settle_ms: s.settle_ms, writes: (s.writes || []).length })),
      };
    }

    function commands() {
      const s = status();
      if (!['BASELINE', 'STEP'].includes(s.state) || !s.step_written) return [];
      const step = steps[s.step_index];
      const byEquip = new Map();
      for (const w of step.writes || []) byEquip.set(w.equipment_id, (byEquip.get(w.equipment_id) || 0) + 1);
      const now = simNow();
      const lease = preview.lease_s * 1000;
      const renewed = now - ((now - s.step_started_at) % 60000);
      return [...byEquip.entries()].map(([equip, count], i) => ({
        id: 100 + i,
        name: `ftest-${s.run_id}-${equip}`,
        writes: count,
        expires_at: new Date(renewed + lease).toISOString(),
        lease_ms: lease,
      }));
    }

    function view(note) {
      const now = Date.now();
      return {
        ok: true,
        note: note || null,
        trigger: { ...doc, history: doc.history.slice(-20) },
        describe: Rrule.describe(doc.rule),
        rrule: Rrule.toRrule(doc.rule),
        next_runs: Trigger.preview(doc, now, undefined, 6),
        arm_phrase: Trigger.ARM_PHRASE,
        writes: 0,
      };
    }

    const later = (/** @type {any} */ value) => new Promise((ok) => setTimeout(() => ok(value), 120));
    /** @type {Promise<any>|null} */
    let records = null;
    // Demo NF records (static/demo-nf-records.json): the graphic derives its model from these tags as it would on a live NF.
    const demoRecords = () => {
      if (!records) records = fetch('demo-nf-records.json', { credentials: 'same-origin' }).then((r) => r.json());
      return records;
    };

    // Demo building: 1 = ACME (RTU, VAV boxes, hot-water reheat; frames from demo-acme.json). 2 = sample large office with a
    // chilled-water plant (layout demo-chiller-plant.json turned into NF model rows, values from the plant teaching model).
    const building = new URLSearchParams((root.location && root.location.search) || '').get('building') === 'chiller-plant' ? 'chiller-plant' : 'acme';
    /** @type {Promise<any>|null} */
    let plantDemo = null;
    const plantRows = async () => {
      const PM = /** @type {any} */ (root).NfPlantModel;
      const PS = /** @type {any} */ (root).NfPlantSim;
      if (!plantDemo) {
        plantDemo = fetch('demo-chiller-plant.json', { credentials: 'same-origin' }).then((r) => r.json()).then((layout) => {
          const rows = PM.modelFromLayout(layout, { idPrefix: 'nfft-sim-', namePrefix: 'nfft-sim.' });
          const plant = PM.plantFromRecords(rows)[0];
          return { rows, plant, sim: PS.simulate(plant, { days: 28, sampleMin: 15 }) };
        }).catch(() => null);
      }
      const p = await plantDemo;
      if (!p) return [];
      const param = new URLSearchParams((root.location && root.location.search) || '').get('frame');
      const fixed = param === null || param === '' ? NaN : Number(param);
      const i = Number.isInteger(fixed) && fixed >= 0 ? fixed : Math.floor(Date.now() / 5000);
      // A weekday in the middle of the run, 06:00 to 19:00 in 15 minute steps.
      const dayRows = p.sim.rows.filter((/** @type {any} */ r) => r.day === 9 && r.hour >= 6 && r.hour < 19);
      const row = dayRows[i % dayRows.length];
      const values = /** @type {any} */ (root).NfPlantSim.pointValues(p.plant, row);
      const ts = new Date(simNow() + 15 * 60000).toISOString();
      return p.rows.map((/** @type {any} */ r) => (r.pointType === 'POINT' && values[r.attrs.id] !== undefined ? { ...r, latestValue: { value: values[r.attrs.id], ts } } : r));
    };

    /** @type {Promise<any>|null} */
    let acme = null;
    // ACME building frames (static/demo-acme.json, built from the office sim): the Simulator, Airside and Waterside
    // windows read them as the sim hook's rows in the NF model layer. One frame every 5 s, or a fixed ?frame=N.
    const acmeRows = async () => {
      if (building === 'chiller-plant') return plantRows();
      if (!acme) acme = fetch('demo-acme.json', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => null);
      const a = await acme;
      if (!a || !a.frames || !a.frames.length) return [];
      const param = new URLSearchParams((root.location && root.location.search) || '').get('frame');
      const fixed = param === null || param === '' ? NaN : Number(param);
      const i = Number.isInteger(fixed) && fixed >= 0 ? fixed % a.frames.length : Math.floor(Date.now() / 5000) % a.frames.length;
      // Stamped on the demo clock (60x) plus 15 demo minutes: the page re-reads the model every 15 s, which is 15 demo minutes, so
      // a plain stamp would read as stale between reads.
      const ts = new Date(simNow() + 15 * 60000).toISOString();
      const values = a.frames[i].values;
      return [...a.model, ...a.points.map((/** @type {any} */ p, /** @type {number} */ k) => ({ ...p, latestValue: { value: values[k], ts } }))];
    };

    const MIXED_VENDOR_CONFIG = {
      version: 1,
      dry_run: true,
      equipment: [
        { id: 'vav-01', type: 'vav', vav_override: { strategy: 'write_airflow_setpoint' } },
        { id: 'vav-02', type: 'vav', vav_override: { strategy: 'toggle_boolean', role: 'purge_operating_mode_command', on: 1, off: 0 } },
        { id: 'vav-03', type: 'vav', vav_override: { strategy: 'set_multistate', role: 'maximum_cooling_operating_mode_command', value: 1, release: 0 } },
      ],
    };
    return {
      kind: 'demo',
      building,
      siteConfig: MIXED_VENDOR_CONFIG,
      scale: SCALE,
      now: simNow,
      status: () => later(status()),
      async trigger(/** @type {string} */ op, /** @type {any} */ payload) {
        if (op === 'get') return later(view(null));
        const result = Trigger.apply(doc, { ...(payload || {}), op, now: Date.now() });
        if (!result.ok) return later({ ...result, writes: 0 });
        doc = result.doc;
        return later(view(result.note));
      },
      planPreview: (/** @type {any} */ payload) => later(payload && payload.test === 'waterside' ? (data.waterPreview || { ok: false, code: 'no_plant', kind: 'waterside', steps: [] }) : preview),
      start(/** @type {any} */ _payload) {
        return later({ ok: true, demo: true, state: 'IDLE', pending: false, writes: 0 });
      },
      abort(/** @type {any} */ _payload) {
        if (!aborted) aborted = { at: Date.now(), from: current().phase };
        return later(status());
      },
      retryRelease() {
        attention = false;
        return later(status());
      },
      acknowledge() {
        attention = false;
        return later(status());
      },
      commands: () => later(commands()),
      /** Demo mode has no co-sim worker: the Download IDF control shows why instead of a button. */
      cosimModel: () => later({ ok: false, code: 'demo_no_worker', writes: 0 }),
      openFddHook: null,
      demoRecords,
      async queryAll(/** @type {any} */ body) {
        const r = await demoRecords();
        const list = body.layer === 'model' ? [...await acmeRows(), ...r.model] : r.points;
        const f = body.structuredQuery && body.structuredQuery.field;
        return f ? list.filter((/** @type {any} */ x) => (x.attrs || {})[f.property] === f.text) : list;
      },
      schedules: () => later([{ uuid: data.schedule.schedule.uuid, name: data.schedule.schedule.name }]),
      schedule: () => later(data.schedule),
      hookRuns(/** @type {string} */ hook) {
        const now = Date.now();
        const every = hook === 'tick' ? 10000 : 60000;
        return later(Array.from({ length: 8 }, (_, i) => ({
          pid: 4000 + i,
          state: 'STATE_SUCCESS',
          start_time: new Date(Math.floor(now / every) * every - i * every).toISOString(),
          duration_ms: hook === 'tick' ? 180 : 35,
        })));
      },
      history: () => data.history,
      site: data.site,
    };
  }

  root.NfftDemo = { create };
})(globalThis);
