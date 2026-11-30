// Page controller: picks live or demo data, polls status and commands, and drives the views.
// Demo mode only with ?demo=1. If the hooks cannot be reached the page says STATUS UNKNOWN; it never
// falls back to fixture data on its own.
/* global onThemeChange */ // Open-FDD theme.js (static/vendor/open-fdd/theme.js)
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

  function start() {
    const d = g.NfftDom;
    const params = new URLSearchParams(root.location.search);
    const demo = params.get('demo') === '1';
    const api = demo ? g.NfftDemo.create() : g.NfftApi.createLive();
    /** @type {any} */
    let status = null;
    let statusOk = false;
    /** @type {any} */
    let triggerView = null;
    /** @type {any} */
    let preview = null;
    /** @type {any} */
    let waterPreview = null;
    /** @type {any} */
    let touch = null;
    /** @type {any[]} */
    let commands = [];
    let commandsAt = 0;
    // Old links: overview -> simulator, graphic/opoint -> airside, equipment -> state machine.
    const LEGACY = { overview: 'sim', graphic: 'airside', opoint: 'airside', equipment: 'machine' };
    let tab = params.get('tab') || 'sim';
    tab = /** @type {any} */ (LEGACY)[tab] || tab;
    let lastStepChart = '';
    const tz = () => (triggerView && triggerView.trigger && triggerView.trigger.rule.tz) || 'UTC';

    /**
     * @param {string} text
     * @param {boolean} [bad]
     */
    function notify(text, bad) {
      const box = $('err');
      box.textContent = text;
      box.className = bad ? 'banner bad-banner' : text ? 'banner' : '';
      if (text && !bad) setTimeout(() => { if (box.textContent === text) notify(''); }, 4000);
    }

    // Tabs.
    function showTab(/** @type {string} */ name) {
      tab = name;
      for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', /** @type {HTMLElement} */ (b).dataset.tab === name);
      for (const s of document.querySelectorAll('section.tab')) s.classList.toggle('on', s.id === `tab-${name}`);
      renderTab();
    }
    for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => showTab(/** @type {HTMLElement} */ (b).dataset.tab || 'sim'));

    // Theme: Open-FDD's theme.js owns the #themeToggle button, the storage key and html[data-theme]; redraw on a switch.
    if (typeof onThemeChange === 'function') {
      onThemeChange(() => {
        lastStepChart = '';
        renderTab();
      });
    }

    $('demoPill').hidden = !demo;
    if (demo) {
      $('footer').textContent = api.building === 'chiller-plant'
        ? 'Demo mode, building 2: a SAMPLE large office with a chilled-water plant (static/demo-chiller-plant.json), values from the plant teaching model. Nothing is sent to any station.'
        : 'Demo mode, building 1: the ACME building sim (36 VAV boxes, frames from static/demo-acme.json) and fixture data from examples/site-config.example.json on a 60x clock. Nothing is sent to any station.';
    }

    const machine = g.NfftMachineView.mount($('machineSvg'));
    /** @type {any} */
    let schedule;
    const graphic = g.NfftGraphicView.mount({
      api,
      demo,
      notify,
      onSystems(/** @type {{ id: string, label: string }[]} */ list) {
        if (schedule && typeof schedule.setSystems === 'function') schedule.setSystems(list);
      },
    });
    const airOp = g.NfftOperatingPointView.mount({ api, demo, notify, host: $('airPanels'), statusEl: $('airStatus'), kind: 'fan' });
    const waterOp = g.NfftOperatingPointView.mount({ api, demo, notify, host: $('waterPanels'), statusEl: $('waterStatus'), kind: 'pump' });
    const nfSchedule = g.NfftNfScheduleView.mount({ api, notify, host: $('nfSchedule') });
    let nfScheduleAt = 0;
    const simulator = g.NfftSimulatorView.mount({ api, demo, notify, host: $('simDash'), runInfo: () => runInfo(), preview: () => preview });
    // Airside and Waterside windows read the same model as the Simulator tab (same source switch and units).
    const feed = { ensure: () => simulator.ensure(), model: () => simulator.model(), records: () => simulator.records() };
    const airView = g.NfftAirsideView.mount({ api, host: $('airView'), feed, status: () => (statusOk ? status : null), preview: () => preview, units: () => simulator.units() });
    // Psychrometric chart and airside performance curves: same model feed and units as the airside window.
    const psychro = g.NfftPsychroView.mount({ host: $('airPsychro'), feed, units: () => simulator.units() });
    // Guideline 36 trim and respond reference panel: simulator data for the zones the model lists.
    // Per-equipment scope (default off, stored per site): the Scope tab, the header indicator, and the panels that use it.
    const scopeCtl = g.NfScopeView.createController({ api, demo });
    const scopeView = g.NfScopeView.mount({ host: $('scopeView'), feed, ctl: scopeCtl });
    const trPanel = g.NfG36TrView.mount({ host: $('airTR'), feed, units: () => simulator.units(), scope: scopeCtl });
    const plantView = g.NfChillerPlantView.mount({ host: $('plantView'), feed, units: () => simulator.units(), scope: scopeCtl });
    function renderScopePill() {
      const m = feed.model();
      const pill = $('scopePill');
      if (!m) { pill.textContent = 'Scope · reading model'; pill.className = 'pill scope-pill scope-off'; return; }
      const ind = g.NfScopeView.indicator(scopeCtl.get(), g.NfScopeView.treeFromOverview(m));
      pill.textContent = scopeCtl.error() ? 'Scope · unreadable, treated as off' : ind.text;
      pill.className = `pill scope-pill ${ind.any && !scopeCtl.error() ? 'scope-on' : 'scope-off'}`;
    }
    scopeCtl.onChange(() => { renderScopePill(); if (tab === 'airside') trPanel.render(); });
    $('scopePill').addEventListener('click', () => showTab('scope'));
    scopeCtl.load();
    Promise.resolve(feed.ensure()).then(renderScopePill, renderScopePill);
    const waterView = g.NfftWatersideView.mount({ api, host: $('waterView'), feed, status: () => (statusOk ? status : null), preview: () => waterPreview, units: () => simulator.units() });
    for (const [View, name, pv] of [[g.NfftAirsideView, 'simAir', () => preview], [g.NfftWatersideView, 'simWater', () => waterPreview]]) {
      const host = document.createElement('div');
      host.id = name;
      simulator.embed(host, View.mount({ api, host, feed, compact: true, status: () => (statusOk ? status : null), preview: pv, units: () => simulator.units() }));
    }
    // Display units: one header button, same text and behaviour as Open-FDD's #unitsToggle. Values and every check stay
    // SI; imperial is display only. SI is this app's default (stored under nfft-units).
    const syncUnits = () => {
      const si = simulator.units() === 'si';
      $('unitsToggle').textContent = si ? '°C · SI' : '°F · imperial';
      $('unitsToggle').title = `Showing ${si ? 'SI (°C, Pa, L/s)' : 'imperial (°F, inH₂O, cfm)'} · click for ${si ? 'imperial' : 'SI'}. Calculations are always SI.`;
    };
    syncUnits();
    $('unitsToggle').addEventListener('click', () => {
      simulator.setUnits(simulator.units() === 'si' ? 'imperial' : 'si');
      syncUnits();
      renderTab();
      if (tab === 'airside') { psychro.render(); trPanel.render(); }
      if (tab === 'plant') plantView.render();
    });
    const live = () => (statusOk ? status : null);
    const sequence = g.NfftSequenceView.mount({ api, demo, host: $('seqView'), status: live, preview: () => preview, suite: 'airside' });
    const sequenceW = g.NfftSequenceView.mount({ api, demo, host: $('seqViewW'), status: live, preview: () => waterPreview, suite: 'waterside' });
    const airSeq = g.NfftSequenceView.mount({ api, demo, host: $('airMachine'), status: live, preview: () => preview, suite: 'airside' });
    const waterSeq = g.NfftSequenceView.mount({ api, demo, host: $('waterMachine'), status: live, preview: () => waterPreview, suite: 'waterside' });
    let suite = 'airside';
    for (const b of document.querySelectorAll('#suiteSeg button')) {
      b.addEventListener('click', () => {
        suite = /** @type {HTMLElement} */ (b).dataset.suite || 'airside';
        for (const x of document.querySelectorAll('#suiteSeg button')) x.classList.toggle('on', x === b);
        $('seqView').hidden = suite !== 'airside';
        $('seqViewW').hidden = suite !== 'waterside';
        renderMachine();
      });
    }
    $('airRefresh').addEventListener('click', () => airOp.refresh());
    $('waterRefresh').addEventListener('click', () => waterOp.refresh());
    schedule = g.NfftScheduleView.mount({
      api,
      notify,
      onChange(/** @type {any} */ _saved, /** @type {any} */ view) {
        triggerView = view;
        renderBadge();
      },
    });

    /** Next runs with the blackout applied from the NF schedule the page loaded (fails closed if unreadable). */
    function upcoming() {
      if (!triggerView || !triggerView.trigger) return [];
      const sched = schedule.schedule();
      if (sched === undefined) return triggerView.next_runs || [];
      return g.NfftTrigger.preview(g.NfftTrigger.normalize(triggerView.trigger), Date.now(), sched, 6);
    }

    function nextRunAt() {
      const runs = upcoming();
      const next = runs.find((/** @type {any} */ r) => r.runs !== false) || runs[0];
      if (!next) return undefined;
      // Demo status runs on a fast clock; the trigger preview is wall time.
      return demo ? api.now() + (next.at - Date.now()) : next.at;
    }

    const active = () => statusOk && status && !['IDLE', 'COMPLETE', 'ABORTED', 'FAILED'].includes(status.state);

    function renderBadge() {
      const badge = $('modeBadge');
      const mode = triggerView && triggerView.trigger ? triggerView.trigger.mode : null;
      let cls = 'unknown';
      let text = 'STATUS UNKNOWN';
      let sub = 'cannot reach the app hooks';
      if (statusOk && mode) {
        if (active() && status.dry_run === false) {
          cls = 'armed'; text = 'LIVE RUN'; sub = 'overrides are being written';
        } else if (mode === 'armed') {
          cls = 'armed'; text = 'ARMED'; sub = 'next occurrence runs live';
        } else if (mode === 'dry_run') {
          cls = 'dry'; text = 'DRY RUN'; sub = 'scheduled rehearsal, no writes';
        } else {
          cls = 'disabled'; text = 'TRIGGER OFF'; sub = 'manual runs only';
        }
        if (active() && status.dry_run !== false && mode !== 'armed') sub = 'rehearsal in progress, no writes';
      }
      badge.className = `mode-badge ${cls}`;
      $('modeText').textContent = text;
      $('modeSub').textContent = sub;
      $('unknownBanner').hidden = statusOk;
      $('abortBtn').hidden = !active();
    }

    function card(/** @type {string} */ name, /** @type {string} */ value, /** @type {string} */ desc, /** @type {boolean} */ small) {
      return d.el('div', { class: 'card' }, d.el('div', { class: 'name', text: name }), d.el('div', { class: small ? 'val small' : 'val', text: value }), d.el('div', { class: 'desc', text: desc }));
    }

    function renderCards(/** @type {any} */ view) {
      const off = !triggerView || !triggerView.trigger || triggerView.trigger.mode === 'disabled';
      const next = off ? null : upcoming().find((/** @type {any} */ r) => r.runs !== false);
      const devices = touch ? touch.devices.length : 0;
      const written = touch ? touch.devices.reduce((/** @type {number} */ a, /** @type {any} */ x) => a + x.written, 0) : 0;
      d.fill($('overviewCards'),
        card('State', statusOk ? view.label : 'unknown', statusOk ? (status.run_id || 'no run') : 'status not reachable', true),
        card('Next scheduled run', next ? next.local : '—', next ? next.utc : 'trigger disabled', true),
        card('Rule', triggerView ? triggerView.describe : '—', triggerView ? triggerView.trigger.mode.replace('_', ' ') : '', true),
        card('Touches', `${devices} devices`, `${written} points written · priority ${preview ? preview.priority : '—'}`, true),
        card('Active commands', String(commands.length), commands.length ? 'each expires on its own' : 'nothing overridden', false),
        card('Plan length', touch ? d.duration(touch.total_ms) : '—', preview ? `lease ${preview.lease_s}s, renewed while running` : '', true));
    }

    function renderCommands() {
      const now = api.now();
      d.fill($('commands'), commands.length ? d.el('table', { class: 'bac' },
        d.el('thead', {}, d.el('tr', {}, ...['Command', 'Writes', 'Expires in', ''].map((h) => d.el('th', { text: h })))),
        d.el('tbody', {}, ...commands.map((c) => {
          const exp = Date.parse(c.expires_at || c.expiresAt || c.expiration || '');
          const left = Number.isFinite(exp) ? exp - now : NaN;
          const lease = c.lease_ms || (preview ? preview.lease_s * 1000 : 0);
          const bar = d.el('i');
          if (lease && Number.isFinite(left)) bar.style.width = `${Math.max(0, Math.min(100, (left / lease) * 100)).toFixed(0)}%`;
          return d.el('tr', {},
            d.el('td', { class: 'mono', text: c.name }),
            d.el('td', { class: 'num', text: String(c.writes !== undefined ? c.writes : (c.writes_list || c.points || []).length || '') }),
            d.el('td', {}, d.el('span', { class: 'cmd-left', text: Number.isFinite(left) ? g.NfftStateView.formatCountdown(left) : 'no expiry reported' }), d.el('div', { class: 'cmd-bar' }, bar)),
            d.el('td', { class: 'sub', text: 'auto-reverts at expiry' }));
        })))
        : d.el('p', { class: 'muted', text: statusOk ? 'No ftest commands are active. Nothing is overridden.' : 'Unknown: the command list could not be read.' }));
    }

    /** What the Overview dashboard shows about the run: state, progress, equipment under test, next run, commands. */
    function runInfo() {
      const view = g.NfftStateView.view(statusOk ? status : { state: 'IDLE' }, {
        now: api.now(), nextRunAt: nextRunAt(), triggerMode: triggerView && triggerView.trigger ? triggerView.trigger.mode : 'disabled',
      });
      const steps = (preview && preview.steps) || [];
      const off = !triggerView || !triggerView.trigger || triggerView.trigger.mode === 'disabled';
      const next = off ? null : upcoming().find((/** @type {any} */ r) => r.runs !== false);
      const on = active();
      const step = on && status.step_index >= 0 ? status.step_index + 1 : 0;
      return {
        label: statusOk ? view.label : 'STATUS UNKNOWN',
        sub: statusOk ? (status.dry_run !== false && on ? 'dry run, nothing written' : (status.run_id || view.detail || 'no run')) : 'hooks not reachable',
        active: on, step, steps: steps.length, fraction: steps.length ? Math.min(1, step / steps.length) : 0, detail: statusOk ? view.detail : '',
        equipment: on && touch ? touch.devices.map((/** @type {any} */ x) => `nfft-sim-${String(x.equipment_id).replace(/^nfft-sim-/, '')}`).concat(touch.devices.map((/** @type {any} */ x) => x.equipment_id)) : [],
        commands: commands.length,
        next: next ? next.local : '', nextSub: next ? next.utc : '',
      };
    }

    let simAt = 0;
    function renderSim() {
      if (Date.now() - simAt > 5000) { simAt = Date.now(); simulator.render(); }
    }

    function renderMachine() {
      if (suite === 'waterside') sequenceW.render(); else sequence.render();
      const view = g.NfftStateView.view(statusOk ? status : { state: 'IDLE' }, {
        now: api.now(),
        nextRunAt: nextRunAt(),
        triggerMode: triggerView && triggerView.trigger ? triggerView.trigger.mode : 'disabled',
      });
      machine.update(view);
      $('stateLabel').textContent = statusOk ? view.label : 'STATUS UNKNOWN';
      $('stateDetail').textContent = statusOk ? view.detail : 'The page cannot confirm the run state.';
      $('machineHint').textContent = statusOk && status.dry_run !== false && active() ? 'dry run: nothing is written' : '';
      g.NfftMachineView.rings($('rings'), statusOk ? view.countdowns : []);
      $('attentionBox').hidden = !view.attention;
      renderCards(view);
      renderCommands();
      const steps = (preview && preview.steps) || [];
      let elapsed = null;
      if (active() && status.step_index >= 0 && status.step_started_at > 0) {
        const before = steps.slice(0, status.step_index).reduce((/** @type {number} */ a, /** @type {any} */ s) => a + (s.hold_ms || 0), 0);
        elapsed = before + Math.max(0, api.now() - status.step_started_at);
      }
      const key = `${steps.length}|${elapsed === null ? '' : Math.round(elapsed / 30000)}|${d.themeName()}`;
      if (key !== lastStepChart) {
        lastStepChart = key;
        g.NfftHistoryView.stepChart($('stepChart'), steps, elapsed);
      }
    }

    async function renderHistory() {
      const runs = demo ? api.history() : [];
      const decisions = triggerView && triggerView.trigger ? triggerView.trigger.history : [];
      g.NfftHistoryView.render($('historyChart'), $('historyTable'), g.NfftHistoryView.rows(runs, decisions), tz());
      /** @type {Record<string, any[]>} */
      const byHook = {};
      for (const hook of ['trigger', 'tick']) {
        try { byHook[hook] = await api.hookRuns(hook); } catch { byHook[hook] = []; }
      }
      g.NfftHistoryView.hookRuns($('hookRuns'), byHook);
    }

    function renderTab() {
      renderBadge();
      if (tab === 'sim') renderSim();
      else if (tab === 'machine') renderMachine();
      else if (tab === 'airside') airSeq.render();
      else if (tab === 'waterside') waterSeq.render();
      else if (tab === 'history') renderHistory();
      else if (tab === 'schedule') {
        schedule.refresh();
        if (Date.now() - nfScheduleAt > 30000) { nfScheduleAt = Date.now(); nfSchedule.load(); }
      }
      // The 223P model check (Oxigraph) only loads when its section is opened.
      const modelCheck = /** @type {HTMLDetailsElement} */ ($('airModelCheck'));
      if (tab === 'airside') psychro.activate(); else psychro.deactivate();
      if (tab === 'airside') trPanel.activate(); else trPanel.deactivate();
      if (tab === 'scope') scopeView.activate(); else scopeView.deactivate();
      if (tab === 'plant') plantView.activate(); else plantView.deactivate();
      if (tab === 'airside') { airView.activate(); airOp.activate(); if (modelCheck.open) graphic.activate(); else graphic.deactivate(); } else { airView.deactivate(); graphic.deactivate(); airOp.deactivate(); }
      if (tab === 'waterside') { waterView.activate(); waterOp.activate(); } else { waterView.deactivate(); waterOp.deactivate(); }
      if (tab === 'sim') simulator.activate();
      else simulator.deactivate();
    }

    let statusDelay = 8000;
    function nextStatusDelay() {
      if (demo) return 1000;
      if (statusOk && active()) return 2000;
      if (statusOk) return 8000;
      return Math.min(30000, Math.max(8000, statusDelay * 2));
    }
    async function pollStatus() {
      try {
        status = await api.status();
        statusOk = Boolean(status && status.ok !== false && status.state);
        if (graphic && graphic.setStatus) graphic.setStatus(status);
      } catch (err) {
        statusOk = false;
      }
      statusDelay = nextStatusDelay();
      if (Date.now() - commandsAt > (demo ? 900 : (statusOk ? 15000 : 30000))) {
        commandsAt = Date.now();
        try { commands = await api.commands(); } catch { commands = []; }
      }
      renderBadge();
    }
    function loopStatus() {
      setTimeout(async () => {
        await pollStatus();
        loopStatus();
      }, statusDelay);
    }

    /**
     * @param {() => Promise<any>} call
     * @param {string} done
     */
    async function act(call, done) {
      try {
        const reply = await call();
        if (reply && reply.ok === false) notify(`Refused: ${reply.code || reply.error || 'unknown'}`, true);
        else notify(done);
      } catch (err) {
        notify(String(/** @type {any} */ (err).message || err), true);
      }
      await pollStatus();
      renderTab();
    }
    $('abortBtn').addEventListener('click', () => {
      if (root.confirm('Abort the run and release every override now?')) act(() => api.abort(), 'Abort requested. Overrides are being released.');
    });
    $('retryBtn').addEventListener('click', () => act(() => api.retryRelease(), 'Release retried.'));
    $('ackBtn').addEventListener('click', () => act(() => api.acknowledge(), 'Acknowledged.'));

    $('airModelCheck').addEventListener('toggle', () => renderTab());

    async function boot() {
      showTab(tab);
      await pollStatus();
      try {
        schedule.load(await api.trigger('get'));
      } catch (err) {
        notify(`Trigger settings not available: ${/** @type {any} */ (err).message || err}`, true);
      }
      try {
        preview = await api.planPreview();
        if (preview && preview.ok !== false) touch = g.NfftTouchMap.build(preview);
        else notify(`Plan preview refused: ${(preview && preview.code) || 'unknown'}`, true);
      } catch (err) {
        notify(`Plan preview not available: ${/** @type {any} */ (err).message || err}`, true);
      }
      // The waterside test's own plan (hw.* steps on the plant); a site with no plant just has none.
      try { waterPreview = await api.planPreview({ test: 'waterside' }); } catch { waterPreview = null; }
      lastStepChart = '';
      renderTab();
      loopStatus();
      setInterval(() => {
        if (tab === 'sim') renderSim();
        else if (tab === 'machine') renderMachine();
        else { renderBadge(); if (tab === 'airside') airSeq.render(); if (tab === 'waterside') waterSeq.render(); }
      }, 1000);
      setInterval(() => { if (tab === 'history') renderHistory(); }, 30000);
      g.NfftGraphicDebug = graphic;
    }
    boot();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(globalThis);
