// Simulator tab (the landing page): the same airside and waterside schematics as the two test windows (compact), drawn entirely from the NF model
// (Open-FDD roles / 223P, Haystack markers as fallback). Air handlers, floors, VAV boxes and plants are whatever the
// model holds; nothing is laid out per site. Animated airflow and water flow, live values, zone colours and the active
// functional-test step highlighted on the equipment it touches. Read only.
// Source switch: the simulator's equipment or the live NF site's equipment, next to the app's test target and the
// sign-off gate that keeps Live locked until a signed-off simulation run of the same plan exists.
// Browser global NfftSimulatorView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const UNITS_KEY = 'nfft-units';
  const SOURCE_KEY = 'nfft-sim-source';
  const POLL_MS = 15000;
  const norm = (/** @type {string} */ id) => String(id || '').toLowerCase().replace(/_/g, '-').replace(/^nfft-sim-/, '');

  /**
   * @param {{ api: any, demo: boolean, notify: (t: string, bad?: boolean) => void, host: HTMLElement, runInfo: () => any, preview: () => any }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const OV = g.NfftOverviewModel;
    /** @type {any[]} */
    let records = [];
    /** @type {any} */
    let target = null;
    let on = false;
    let busy = false;
    let error = '';
    let loadedAt = 0;
    /** @type {{ status: string, excluded: number }} */
    let simScope = { status: 'not_boptest', excluded: 0 };
    /** @type {any} */
    let timer = null;
    /** @type {'si'|'imperial'} */
    let units = 'si';
    /** @type {'sim'|'live'} */
    let source = 'sim';
    try {
      units = root.localStorage.getItem(UNITS_KEY) === 'imperial' ? 'imperial' : 'si';
      source = root.localStorage.getItem(SOURCE_KEY) === 'live' ? 'live' : 'sim';
    } catch { /* private mode */ }

    const fmt = (/** @type {any} */ r) => (r && r.value !== null && r.value !== undefined ? OV.format(r.q, r.value, units) : '—');

    async function load() {
      if (busy) return;
      busy = true;
      try {
        const modelRows = await o.api.queryAll({ layer: 'model' });
        const scoped = OV.scopeBoptestRecords(modelRows);
        records = scoped.records;
        simScope = scoped;
        error = '';
        loadedAt = Date.now();
        if (o.api.target && (!target || Date.now() - (target.at || 0) > 60000)) {
          try { target = { ...(await o.api.target()), at: Date.now() }; } catch { target = target || null; }
        }
      } catch (err) {
        error = String(/** @type {any} */ (err).message || err);
      } finally {
        busy = false;
      }
      render();
    }

    /** What the running test touches, and how: equipment ids, the step, and the per-box strategy for max cooling. */
    function testContext() {
      const run = o.runInfo ? o.runInfo() : null;
      const preview = o.preview ? o.preview() : null;
      const steps = (preview && preview.steps) || [];
      const stepId = run && run.active && run.step > 0 && steps[run.step - 1] ? steps[run.step - 1].step_id : '';
      const step = steps.find((/** @type {any} */ s) => s.step_id === stepId) || null;
      /** @type {Map<string, string>} */
      const strategy = new Map();
      const vavStep = steps.find((/** @type {any} */ s) => s.step_id === 'vav.max_cool');
      for (const b of (vavStep && vavStep.boxes) || []) strategy.set(norm(b.equipment_id), b.strategy || 'unsupported');
      const touched = new Set(((step && step.writes) || []).map((/** @type {any} */ w) => norm(w.equipment_id)));
      if (step && step.step_id === 'vav.max_cool') for (const b of step.boxes || []) touched.add(norm(b.equipment_id));
      return { run, stepId, step, strategy, touched, testing: (/** @type {any} */ card) => Boolean(run && run.active && touched.has(norm(card.id))) };
    }

    function seg(/** @type {[string, string][]} */ items, /** @type {string} */ value, /** @type {(k: string) => void} */ pick, /** @type {string} */ cls) {
      return d.el('span', { class: `seg flush ${cls || ''}` }, ...items.map(([k, label]) => d.el('button', { type: 'button', class: value === k ? 'on' : '', text: label, onclick: () => pick(k) })));
    }

    function sourceBar(/** @type {any} */ m) {
      const t = target || {};
      const signed = Boolean(t.signed_off);
      const testTarget = t.target || 'simulation';
      const gate = testTarget === 'live'
        ? (signed ? 'Live target: a signed-off simulation run matches this plan.' : 'Live target is locked: no signed-off simulation run matches this plan yet.')
        : `Tests run against the simulator${t.plan_hash ? ` · plan ${String(t.plan_hash).slice(0, 12)}` : ''}${signed ? ' · signed off, Live may be enabled' : ' · Live stays locked until a sim run is signed off'}.`;
      return d.el('div', { class: 'sim-bar' },
        d.el('div', {}, d.el('h2', { class: 'ov-site', text: source === 'sim' ? `${m.site || 'Simulated building'} · simulator` : `${m.site || 'Site'} · live NF` }),
          d.el('div', { class: 'muted', text: `${m.counts.ahus} air handler${m.counts.ahus === 1 ? '' : 's'} · ${m.counts.vavs} VAV boxes · ${Object.keys(m.floors).length} floor${Object.keys(m.floors).length === 1 ? '' : 's'} · ${m.plants.length} plant${m.plants.length === 1 ? '' : 's'} · from the NF model · updated ${loadedAt ? new Date(loadedAt).toLocaleTimeString() : '—'}` })),
        d.el('div', { class: 'spacer' }),
        d.el('div', { class: 'sim-source' },
          d.el('span', { class: 'sim-source-label', text: 'Source' }),
          seg([['sim', 'Simulation'], ['live', 'Live NF (real site)']], source, (k) => {
            source = /** @type {any} */ (k);
            try { root.localStorage.setItem(SOURCE_KEY, k); } catch { /* */ }
            render();
          }, 'sim-source-seg'),
          d.el('span', { class: `pill ${testTarget === 'live' ? (signed ? 'ok' : 'op-warn') : ''}`, title: gate, text: `test target: ${testTarget}${testTarget === 'live' && !signed ? ' (locked)' : ''}` })),
        source === 'sim' ? engineLine(m) : null,
        source === 'sim' && simScope.status === 'ambiguous' ? d.el('p', { class: 'hint', text: 'BOPTEST project scope is ambiguous; simulator records are hidden until one active model binding is identifiable.' }) : null,
        source === 'sim' && simScope.status === 'unscoped' ? d.el('p', { class: 'hint', text: 'BOPTEST project scope is not tagged; simulator records are hidden until the selected model binding is tagged.' }) : null,
        d.el('p', { class: 'hint sim-gate', text: `${gate} The test target is the app's testTarget setting in NF; this switch only changes what the schematic shows.` }));
    }

    /** Which plant the simulator values come from, and which shown points are not plant-model outputs. */
    function engineLine(/** @type {any} */ m) {
      const e = m.engine;
      const kind = e ? e.kind : 'unknown';
      const synth = (m.synthetic || []).length ? `Synthetic (computed by the plugin, not the model): ${m.synthetic.join(', ')}.` : '';
      const derived = kind === 'energyplus' && (m.derived || []).length ? ` Derived from model outputs: ${m.derived.length} points (status, damper positions, read-only airflow setpoints).` : '';
      return d.el('div', { class: `sim-engine ${kind}` },
        d.el('span', { class: `pill ${kind === 'energyplus' ? 'ok' : kind === 'unknown' ? '' : 'op-warn'}`, title: 'From the simulator engine point (nfft-sim.<ahu>.sim-engine)', text: e ? e.label : 'Simulator engine not reported' }),
        kind === 'energyplus' || kind === 'external' || kind === 'fake' ? d.el('span', { class: 'muted', text: ` ${synth}${derived}` }) : null,
        /** @type {any} */ (globalThis).NfIdfDownload ? d.el('div', { class: 'sim-idf' }, /** @type {any} */ (globalThis).NfIdfDownload.mount(d, o.api, e, () => render())) : null);
    }

    function stepBanner(/** @type {any} */ t) {
      const run = t.run;
      if (!run || !run.active) {
        return d.el('div', { class: 'sim-step idle' }, d.el('b', { text: run ? run.label : 'STATUS UNKNOWN' }), d.el('span', { class: 'muted', text: run && run.next ? `next scheduled run ${run.next}` : 'no test running · open State machine to see each sequence' }));
      }
      const what = t.stepId === 'ahu.recirc' ? 'OA damper closed: mixed air should equal return air, supply air = mixed air + fan heat'
        : t.stepId === 'vav.max_cool' ? 'every box to max cooling airflow: the unit should hold duct static with fan headroom'
          : t.stepId ? `step ${t.stepId}` : 'preparing';
      const bar = d.el('i');
      bar.style.width = `${Math.round(run.fraction * 100)}%`;
      return d.el('div', { class: 'sim-step live' },
        d.el('span', { class: 'sim-pulse' }),
        d.el('b', { text: `${run.label}${t.stepId ? ` · ${t.stepId}` : ''} · step ${run.step} of ${run.steps}` }),
        d.el('span', { text: what }),
        d.el('span', { class: 'muted', text: run.detail || '' }),
        d.el('div', { class: 'ov-flowbar big' }, bar));
    }

    /** @type {{ host: HTMLElement, view: any }[]} */
    const embeds = [];
    function render() {
      const host = o.host;
      if (!host) return;
      if (!records.length) {
        d.fill(host, d.el('div', { class: 'panel' }, d.el('p', { class: 'muted', text: error ? `Cannot read the NF model: ${error}` : 'Reading the NF model…' })));
        return;
      }
      const m = OV.summarize(records, { now: o.api.now(), source });
      const t = testContext();
      const empty = !m.ahus.length && !m.vavs.length && !m.plants.length;
      d.fill(host,
        sourceBar(m),
        stepBanner(t),
        d.el('div', { class: 'panel sim-panel' },
          empty ? d.el('p', { class: 'muted', text: source === 'live' ? 'No live equipment in this NF model yet (only the simulator). Import and tag the site, then it appears here with the same drawing.' : 'No simulator equipment in the model. Turn on the sim hook (enableSimulator + simulatorConfirm).' }) : d.el('div', { class: 'sim-embeds' }, ...embeds.map((e) => e.host)),
          d.el('div', { class: 'legend mt6' },
            d.el('span', {}, d.el('i', { class: 'lg-cool' }), 'zone cold'), d.el('span', {}, d.el('i', { class: 'lg-ok' }), 'in band'), d.el('span', {}, d.el('i', { class: 'lg-warm' }), 'zone warm'),
            d.el('span', {}, d.el('i', { class: 'lg-amber' }), 'touched by the running test'), d.el('span', {}, d.el('i', { class: 'lg-hw' }), 'hot water'),
            d.el('span', { class: 'muted', text: 'Airside and Waterside windows hold the detail, checks and state machine for each test' }))));
      if (!empty) for (const e of embeds) e.view.render();
    }

    function schedule() {
      if (timer) clearTimeout(timer);
      timer = on ? setTimeout(async () => { await load(); schedule(); }, POLL_MS) : null;
    }

    return {
      /** The Simulator tab shows the same airside and waterside drawings as the two test windows (compact, no checks). */
      embed(/** @type {HTMLElement} */ host, /** @type {any} */ view) { embeds.push({ host, view }); },
      activate() {
        for (const e of embeds) e.view.activate();
        if (on) { render(); return; }
        on = true;
        load().then(schedule);
      },
      deactivate() { for (const e of embeds) e.view.deactivate(); on = false; if (timer) clearTimeout(timer); timer = null; },
      render,
      refresh: load,
      /** Feed for the Airside and Waterside windows: reload when older than one poll, same source and units. */
      async ensure() { if (!records.length || Date.now() - loadedAt > POLL_MS - 500) await load(); },
      units: () => units,
      /** Display units from the header button. Values stay SI; imperial is display only. @param {'si'|'imperial'} u */
      setUnits(u) {
        units = u === 'imperial' ? 'imperial' : 'si';
        try { root.localStorage.setItem(UNITS_KEY, units); } catch { /* private mode */ }
        render();
      },
      model: () => (records.length ? OV.summarize(records, { now: o.api.now(), source }) : null),
      /** Waterside: one card per plant with its live readings, same source as the schematic. */
      async plants(/** @type {HTMLElement} */ host) {
        if (!records.length || Date.now() - loadedAt > POLL_MS) await load();
        const m = records.length ? OV.summarize(records, { now: o.api.now(), source }) : null;
        if (!m) { d.fill(host, d.el('p', { class: 'muted', text: error || 'Reading the NF model…' })); return; }
        d.fill(host, m.plants.length ? d.el('div', { class: 'ov-row' }, ...m.plants.map((/** @type {any} */ p) => d.el('section', { class: `ov-card ov-plant${p.stale ? ' stale' : ''}` },
          d.el('header', { class: 'ov-card-head' }, d.el('div', {}, d.el('div', { class: 'ov-card-title', text: p.label }), d.el('div', { class: 'ov-card-sub', text: `${p.points} points · serves VAV reheat${p.stale ? ' · values stale' : ''}` }))),
          d.el('dl', { class: 'ov-readings' }, ...p.readings.flatMap((/** @type {any} */ r) => [d.el('dt', { text: r.label, title: r.point || '' }), d.el('dd', { text: fmt(r) })])))))
          : d.el('p', { class: 'muted', text: `No plant in the ${source === 'sim' ? 'simulator' : 'live'} model (equipment with the plant, boiler, chiller or pump marker).` }));
      },
      records: () => records,
    };
  }

  g.NfftSimulatorView = { mount };
})(globalThis);
