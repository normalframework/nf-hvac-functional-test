// State machine tab: each functional-test sequence (ahu.recirc, vav.max_cool, and any other step the plan holds) drawn
// as a state diagram, with the live state highlighted from the admin status, what each state writes and checks, and a
// read-only viewer of the actual hook source that drives that state (read from the app's deployed files, so it is the
// code that runs). Nothing here writes. Browser global NfftSequenceView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);

  /** Diagram nodes, left to right, and the failure branch underneath. */
  const MAIN = [
    { id: 'IDLE', label: 'Idle', sub: 'waiting for a start' },
    { id: 'PRECHECK', label: 'Precheck', sub: 'fan proven, points readable, priority slot free' },
    { id: 'SETTLE', label: 'Step · settle', sub: 'overrides written, plant settles' },
    { id: 'HOLD', label: 'Step · hold', sub: 'sampled every tick, interlocks watched' },
    { id: 'RELEASING', label: 'Releasing', sub: 'every override relinquished and verified' },
    { id: 'RECOVERY', label: 'Recovery', sub: 'normal control returns' },
    { id: 'COMPLETE', label: 'Complete', sub: 'evidence written' },
  ];
  const BRANCH = [
    { id: 'FAILED', label: 'Failed', sub: 'precheck refused, nothing written', from: 'PRECHECK' },
    { id: 'ABORTED', label: 'Aborted / interlock', sub: 'operator abort, zone limit, fan lost, tick gap', from: 'HOLD' },
    { id: 'NEEDS_ATTENTION', label: 'Needs attention', sub: 'a release could not be verified', from: 'RELEASING' },
  ];
  const EDGES = [['IDLE', 'PRECHECK', 'start'], ['PRECHECK', 'SETTLE', 'precheck ok'], ['SETTLE', 'HOLD', 'settle elapsed'], ['HOLD', 'RELEASING', 'hold elapsed'], ['RELEASING', 'RECOVERY', 'released'], ['RECOVERY', 'COMPLETE', 'recovered']];

  /** The source behind each state: [file, symbol]. Files are the app's deployed files (hooks) or this page (static). */
  /** @type {Record<string, Record<string, [string, string][]>>} */
  const CODE = {
    '*': {
      IDLE: [['hooks/lib/core/sequence/machine.js', 'next'], ['hooks/lib/apps/functional-test/admin.js', 'drive']],
      PRECHECK: [['hooks/lib/core/sequence/runner.js', 'precheck'], ['hooks/lib/core/sequence/capability.js', 'assessPriority']],
      RELEASING: [['hooks/lib/core/sequence/runner.js', 'release'], ['hooks/lib/core/sequence/machine.js', 'beginRelease']],
      RECOVERY: [['hooks/lib/core/sequence/machine.js', 'enter'], ['hooks/lib/core/sequence/machine.js', 'advance']],
      COMPLETE: [['hooks/lib/core/sequence/machine.js', 'next']],
      FAILED: [['hooks/lib/core/sequence/runner.js', 'precheck'], ['hooks/lib/core/sequence/machine.js', 'next']],
      ABORTED: [['hooks/lib/core/sequence/runner.js', 'look'], ['hooks/lib/core/sequence/interlocks.js', 'evaluateInterlocks'], ['hooks/lib/core/sequence/runner.js', 'abort']],
      NEEDS_ATTENTION: [['hooks/lib/core/sequence/runner.js', 'retryRelease'], ['hooks/lib/core/sequence/runner.js', 'acknowledge']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/sequence/machine.js', 'onTick']],
      SETTLE: [['hooks/lib/core/sequence/runner.js', 'writeStep']],
    },
    'ahu.recirc': {
      SETTLE: [['hooks/lib/apps/functional-test/airside/plan_airside.js', 'RECIRC_WRITES'], ['hooks/lib/core/sequence/runner.js', 'writeStep']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/evidence.js', 'recircChecks']],
    },
    'vav.max_cool': {
      SETTLE: [['hooks/lib/core/sequence/runner.js', 'writeVav'], ['hooks/lib/apps/functional-test/vav/execute.js', 'executeVav']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/evidence.js', 'maxCoolChecks']],
    },
    'hw.pump_dp': {
      PRECHECK: [['hooks/lib/apps/functional-test/admin.js', 'airsideFirstGate'], ['hooks/lib/core/sequence/runner.js', 'precheck']],
      SETTLE: [['hooks/lib/apps/functional-test/waterside/plan_water.js', 'buildWaterPlan'], ['hooks/lib/core/sequence/runner.js', 'writeStep']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/evidence.js', 'waterChecks'], ['hooks/lib/sim/sim.js', 'hotWater']],
    },
    'hw.reheat_max': {
      PRECHECK: [['hooks/lib/apps/functional-test/admin.js', 'airsideFirstGate'], ['hooks/lib/core/sequence/runner.js', 'precheck']],
      SETTLE: [['hooks/lib/apps/functional-test/waterside/plan_water.js', 'buildWaterPlan'], ['hooks/lib/core/sequence/runner.js', 'writeStep']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/evidence.js', 'waterChecks'], ['hooks/lib/sim/sim.js', 'hotWater']],
      ABORTED: [['hooks/lib/core/sequence/interlocks.js', 'evaluateInterlocks'], ['hooks/lib/core/sequence/runner.js', 'abort']],
    },
    'hw.boiler_enable': {
      PRECHECK: [['hooks/lib/apps/functional-test/admin.js', 'airsideFirstGate'], ['hooks/lib/core/sequence/runner.js', 'precheck']],
      SETTLE: [['hooks/lib/apps/functional-test/waterside/plan_water.js', 'buildWaterPlan'], ['hooks/lib/core/sequence/runner.js', 'writeStep']],
      HOLD: [['hooks/lib/core/sequence/runner.js', 'sample'], ['hooks/lib/core/evidence.js', 'waterChecks'], ['hooks/lib/sim/sim.js', 'hotWater']],
      ABORTED: [['hooks/lib/core/sequence/interlocks.js', 'evaluateInterlocks'], ['hooks/lib/core/sequence/runner.js', 'abort']],
    },
  };

  /** The two functional tests, airside first, as in test and balance. */
  const SUITES = {
    airside: { label: 'Airside state machine', steps: ['ahu.recirc', 'vav.max_cool'], match: (/** @type {string} */ id) => /^(ahu|vav)\./.test(id) },
    waterside: { label: 'Waterside state machine', steps: ['hw.pump_dp', 'hw.reheat_max', 'hw.boiler_enable'], match: (/** @type {string} */ id) => /^hw\./.test(id) },
  };
  /** Per-suite wording of the precheck and abort nodes. */
  const SUBS = {
    airside: { PRECHECK: 'fan proven, points readable, priority slot free', ABORTED: 'operator abort, zone limit, fan lost, tick gap' },
    waterside: { PRECHECK: 'airside passed first, points readable, slot free', ABORTED: 'HWS or DP high, zone limit, tick gap' },
  };

  const CHECKS = {
    'ahu.recirc': ['Mixed air ≈ return air (|MAT − RAT| ≤ 1.0 K) with the OA damper closed', 'Supply air = mixed air + fan heat (DAT − MAT between 0 and 2 K)', 'Cooling and heating valves closed, fan running'],
    'hw.pump_dp': ['Pump status proves on', 'Loop differential pressure on setpoint (±10 %, at least 2 kPa)', 'Pump keeps speed headroom (speed < 95 %)', 'Loop flow proven'],
    'hw.reheat_max': ['Every capable reheat valve stroked to 100 % (per box: reheat command, else fallback tags)', 'Loop DP still on setpoint with pump headroom', 'Loop flow near design (85–110 %)', 'Each tested box: discharge air at least 5 K above the AHU supply air', 'Supply above return (ΔT > 1 K)'],
    'hw.boiler_enable': ['Boiler status follows the enable command', 'Boiler fires', 'Supply temperature on setpoint (± 3 K)', 'Supply above return (ΔT > 1 K)'],
    'vav.max_cool': ['Duct static held at setpoint (±10 %, at least 25 Pa)', 'Supply fan keeps headroom (speed < 95 %)', 'Summed box airflow near design (85–110 % of Σ box max)', 'Each box: strategy picked per box (airflow setpoint, else purge point), with the reason when unsupported'],
  };

  /**
   * Pull one function, method or const out of a source file: its JSDoc, signature and balanced body.
   * @param {string} text @param {string} name
   * @returns {{ start: number, lines: string[] } | null}
   */
  function extract(text, name) {
    const lines = String(text || '').split('\n');
    const re = new RegExp(`^\\s*(?:async\\s+)?(?:function\\s+)?${name}\\s*\\(|^\\s*(?:const|let|var)\\s+${name}\\s*=`);
    const at = lines.findIndex((l) => re.test(l) && !/^\s*(?:if|return|await|for|while)\b/.test(l));
    if (at < 0) return null;
    let start = at;
    while (start > 0 && /^\s*(\*|\/\*\*|\*\/|\/\/)/.test(lines[start - 1])) start -= 1;
    let depth = 0;
    let opened = false;
    let end = at;
    for (let i = at; i < lines.length; i += 1) {
      const l = lines[i].replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""').replace(/\/\/.*$/, '');
      for (const ch of l) {
        if (ch === '{' || ch === '[') { depth += 1; opened = true; }
        if (ch === '}' || ch === ']') depth -= 1;
      }
      end = i;
      if (opened && depth <= 0) break;
      if (i - at > 400) break;
    }
    return { start: start + 1, lines: lines.slice(start, end + 1) };
  }

  /**
   * @param {{ api: any, demo: boolean, host: HTMLElement, status: () => any, preview: () => any, suite?: 'airside'|'waterside' }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const suite = SUITES[o.suite || 'airside'];
    const subs = /** @type {any} */ (SUBS)[o.suite || 'airside'];
    let seq = suite.steps[0];
    let picked = '';
    let snippet = 0;
    /** @type {Map<string, Promise<string>>} */
    const files = new Map();
    let lastKey = '';

    function fileText(/** @type {string} */ path) {
      if (!files.has(path)) {
        const p = path.startsWith('static/')
          ? fetch(path.slice('static/'.length), { cache: 'no-cache' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
          : (o.api.appFile ? o.api.appFile(path) : Promise.reject(new Error('the app files are only readable on a live NF (not in demo mode)')));
        files.set(path, p);
        p.catch(() => files.delete(path));
      }
      return /** @type {Promise<string>} */ (files.get(path));
    }

    function sequences() {
      const steps = ((o.preview() || {}).steps || []).map((/** @type {any} */ s) => s.step_id).filter((/** @type {string} */ id) => id !== 'recovery' && id !== 'ahu.baseline');
      return [...new Set([...suite.steps, ...steps.filter((/** @type {string} */ id) => suite.match(id))])];
    }

    /** The node lit up now for the chosen sequence, and whether the live run is on this sequence at all. */
    function liveNode() {
      const st = o.status() || {};
      const state = String(st.state || 'IDLE');
      const steps = st.steps || [];
      const current = st.step_index >= 0 && steps[st.step_index] ? steps[st.step_index].step_id : '';
      const runSeq = steps.find((/** @type {any} */ s) => s.step_id !== 'recovery' && s.step_id !== 'ahu.baseline');
      const other = steps.length && runSeq && !suite.match(runSeq.step_id);
      const mine = !steps.length || (runSeq && runSeq.step_id === seq) || current === seq;
      let node = state;
      if (state === 'STEP' || state === 'BASELINE') {
        const step = steps[st.step_index] || {};
        node = o.api.now() - (st.step_started_at || 0) < (step.settle_ms || 0) ? 'SETTLE' : 'HOLD';
      }
      return { node: other ? 'IDLE' : node, mine: !other && mine, state, current, reason: st.reason || '', runId: st.run_id || '' };
    }

    const subOf = (/** @type {{ id: string, sub: string }} */ n) => subs[n.id] || n.sub;

    function diagram(/** @type {any} */ live) {
      const s = d.svg;
      const W = 1180;
      const nodeW = 150;
      const gap = (W - 40 - MAIN.length * nodeW) / (MAIN.length - 1);
      /** @type {Record<string, { x: number, y: number }>} */
      const pos = {};
      MAIN.forEach((n, i) => { pos[n.id] = { x: 20 + i * (nodeW + gap), y: 40 }; });
      BRANCH.forEach((n) => { pos[n.id] = { x: pos[n.from].x, y: 170 }; });
      const kids = [s('defs', {}, s('marker', { id: 'sm-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, s('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'sm-arrowhead' })))];
      for (const [a, b, label] of EDGES) {
        const x1 = pos[a].x + nodeW;
        const x2 = pos[b].x;
        const y = pos[a].y + 32;
        kids.push(s('path', { d: `M ${x1} ${y} H ${x2 - 2}`, class: 'sm-edge', 'marker-end': 'url(#sm-arrow)' }));
        kids.push(s('text', { x: (x1 + x2) / 2, y: y - 8, class: 'sm-edge-label', 'text-anchor': 'middle', text: label }));
      }
      for (const n of BRANCH) {
        const x = pos[n.id].x + nodeW / 2;
        kids.push(s('path', { d: `M ${x} ${pos[n.from].y + 64} V ${pos[n.id].y - 2}`, class: 'sm-edge bad', 'marker-end': 'url(#sm-arrow)' }));
      }
      kids.push(s('path', { d: `M ${pos.ABORTED.x + nodeW} ${pos.ABORTED.y + 32} H ${pos.RELEASING.x + nodeW / 2} V ${pos.RELEASING.y + 66}`, class: 'sm-edge bad', 'marker-end': 'url(#sm-arrow)' }));
      kids.push(s('text', { x: pos.ABORTED.x + nodeW + 10, y: pos.ABORTED.y + 26, class: 'sm-edge-label', text: 'release everything' }));
      for (const n of [...MAIN, ...BRANCH]) {
        const p = pos[n.id];
        const isLive = live.mine && live.node === n.id;
        kids.push(s('g', { class: `sm-node${isLive ? ' live' : ''}${picked === n.id ? ' picked' : ''}${BRANCH.includes(/** @type {any} */ (n)) ? ' branch' : ''}`, tabindex: '0', role: 'button', 'aria-label': `${n.label}: show the code`, onclick: () => { picked = n.id; snippet = 0; lastKey = ''; render(); } },
          s('rect', { x: p.x, y: p.y, width: nodeW, height: 64, rx: 12 }),
          s('text', { x: p.x + 12, y: p.y + 24, class: 'sm-node-title', text: n.label }),
          s('text', { x: p.x + 12, y: p.y + 42, class: 'sm-node-sub', text: subOf(n).length > 26 ? `${subOf(n).slice(0, 25)}…` : subOf(n) }, s('title', { text: subOf(n) })),
          isLive ? s('text', { x: p.x + nodeW - 10, y: p.y + 20, class: 'sm-node-live', 'text-anchor': 'end', text: '● now' }) : null));
      }
      return s('svg', { viewBox: `0 0 ${W} 250`, class: 'sm-svg', role: 'img', 'aria-label': `${seq} state diagram` }, ...kids);
    }

    function writesFor(/** @type {string} */ id) {
      const step = ((o.preview() || {}).steps || []).find((/** @type {any} */ s) => s.step_id === id);
      if (!step) return d.el('p', { class: 'muted', text: 'This sequence is not in the current plan (or the plan preview is not loaded).' });
      const writes = step.writes || [];
      const boxes = step.boxes || [];
      const counts = boxes.reduce((/** @type {Record<string, number>} */ a, /** @type {any} */ b) => { const k = b.strategy || `unsupported${b.reason ? ` (${b.reason})` : ''}`; a[k] = (a[k] || 0) + 1; return a; }, {});
      return d.el('div', {},
        d.el('p', { class: 'hint', text: `hold ${d.duration(step.hold_ms)}${step.settle_ms ? `, of which settle ${d.duration(step.settle_ms)}` : ''} · ${writes.length} unit write${writes.length === 1 ? '' : 's'}${boxes.length ? ` · ${boxes.length} boxes` : ''}` }),
        writes.length ? d.el('div', { class: 'tablewrap' }, d.el('table', { class: 'bac' }, d.el('thead', {}, d.el('tr', {}, d.el('th', { text: 'Equipment' }), d.el('th', { text: 'Role' }), d.el('th', { text: 'Value' }))),
          d.el('tbody', {}, ...writes.map((/** @type {any} */ w) => d.el('tr', {}, d.el('td', { class: 'mono', text: w.equipment_id }), d.el('td', { class: 'mono', text: w.role }), d.el('td', { class: 'num', text: String(w.value) })))))) : null,
        boxes.length ? d.el('div', { class: 'sm-strats' }, ...Object.entries(counts).map(([k, n]) => d.el('span', { class: `pill ${/unsupported/.test(k) ? 'op-warn' : 'ok'}`, text: `${n} × ${k}` }))) : null);
    }

    async function showCode(/** @type {HTMLElement} */ host, /** @type {[string, string][]} */ list) {
      const [file, sym] = list[Math.min(snippet, list.length - 1)];
      const tabs = d.el('span', { class: 'seg flush' }, ...list.map(([f, n], i) => d.el('button', { type: 'button', class: i === snippet ? 'on' : '', text: `${n}()`, title: f, onclick: () => { snippet = i; lastKey = ''; render(); } })));
      d.fill(host, d.el('div', { class: 'sm-code-head' }, tabs, d.el('span', { class: 'mono muted', text: file })), d.el('pre', { class: 'sm-code mono', text: 'loading…' }));
      try {
        const text = await fileText(file);
        const cut = extract(text, sym);
        const pre = /** @type {HTMLElement} */ (host.querySelector('pre'));
        if (!cut) { pre.textContent = `${sym} not found in ${file}.`; return; }
        d.fill(pre, ...cut.lines.map((l, i) => d.el('span', { class: 'sm-line' }, d.el('i', { text: String(cut.start + i) }), `${l}\n`)));
      } catch (err) {
        const pre = host.querySelector('pre');
        if (pre) pre.textContent = `Could not read ${file}: ${String(/** @type {any} */ (err).message || err)}`;
      }
    }

    function render() {
      const host = o.host;
      if (!host) return;
      const live = liveNode();
      const node = picked || (live.mine ? live.node : 'SETTLE');
      const key = `${o.suite || 'airside'}|${seq}|${node}|${snippet}|${live.node}|${live.mine}|${live.state}`;
      if (key === lastKey) return;
      lastKey = key;
      const list = (CODE[seq] && CODE[seq][node]) || CODE['*'][node] || [];
      const codeHost = d.el('div', { class: 'sm-code-wrap' });
      const all = [...MAIN, ...BRANCH];
      const info = all.find((n) => n.id === node);
      d.fill(host,
        d.el('div', { class: 'panel' },
          d.el('h2', {}, suite.label,
            d.el('span', { class: 'seg flush' }, ...sequences().map((id) => d.el('button', { type: 'button', class: seq === id ? 'on' : '', text: id, onclick: () => { seq = id; picked = ''; snippet = 0; lastKey = ''; render(); } }))),
            d.el('span', { class: 'hint', text: live.mine ? `live: ${live.state}${live.current ? ` · ${live.current}` : ''}${live.reason ? ` (${live.reason})` : ''}${live.runId ? ` · run ${live.runId}` : ''}` : `the live run is on ${live.current || 'another sequence'}; this diagram is idle` })),
          diagram(live),
          d.el('p', { class: 'hint', text: 'Click a state to read the hook code that drives it. The same state machine (hooks/lib/core/sequence/machine.js) runs every sequence; the step writes and checks differ.' })),
        d.el('div', { class: 'grid57' },
          d.el('div', { class: 'panel' },
            d.el('h2', {}, `${info ? info.label : node}`, d.el('span', { class: 'hint', text: info ? subOf(info) : '' })),
            d.el('h3', { class: 'op-h3', text: `What ${seq} writes` }), writesFor(seq),
            d.el('h3', { class: 'op-h3', text: 'What the evidence report checks' }),
            d.el('ul', { class: 'sm-checks' }, ...(/** @type {any} */ (CHECKS)[seq] || ['Step-specific checks are not defined for this sequence yet.']).map((/** @type {string} */ c) => d.el('li', { text: c })))),
          d.el('div', { class: 'panel' }, d.el('h2', {}, 'Hook source', d.el('span', { class: 'hint', text: 'read-only · the deployed app files on this NF' })), codeHost)));
      if (list.length) showCode(codeHost, list);
      else d.fill(codeHost, d.el('p', { class: 'muted', text: 'No code mapped for this state.' }));
    }

    return { render, extract };
  }

  g.NfftSequenceView = { mount, extract, MAIN, BRANCH, CODE, SUITES };
})(globalThis);
