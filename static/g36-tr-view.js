// Airside tab, Guideline 36 trim and respond panel (reference implementation, simulator data). Runs the reference T&R
// blocks (NfG36TrimRespond) on the teaching scenario (NfG36TrScenario) for the zones the NF model lists under the
// chosen air handler, and charts zone requests, the duct static and supply air temperature setpoint trajectories with
// their SP0 / SPmin / SPmax bands and trim / respond steps, the ignore count, and each zone's request contribution.
// Everything plotted here is simulator output and is labelled so. The binding summary below the charts reports which
// T&R inputs the live model has. ECharts (vendored) through NfftDom.chart; SI inside, imperial display only.
// Browser global NfG36TrView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);

  /**
   * @param {{ host: HTMLElement, feed: any, units: () => 'si'|'imperial', scope?: any }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const U = g.ofddUnits;
    let on = false;
    let ahuId = '';
    let hour = 24;
    /** @type {any} */
    let play = null;
    /** @type {{ key: string, result: any } | null} */
    let cache = null;

    const imp = () => o.units() === 'imperial';
    const pa = (/** @type {number} */ v) => (imp() && U ? U.fromSI(v, 'Pa', 'imperial').value : v);
    const tc = (/** @type {number} */ v) => (imp() && U ? U.fromSI(v, '°C', 'imperial').value : v);
    const paUnit = () => (imp() ? 'in. w.c.' : 'Pa');
    const tUnit = () => (imp() ? '°F' : '°C');
    const hhmm = (/** @type {number} */ h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`;
    /** The site's scope (core/scope.js), empty (everything off) until the page has read it. */
    const scopeNow = () => (o.scope ? o.scope.get() : g.NfScope.emptyScope());
    const simPill = () => d.el('span', { class: 'pill pq pq-sim', text: 'Simulator' });

    /** @param {any} m */
    function ahuOf(m) { return m.ahus.find((/** @type {any} */ a) => a.id === ahuId) || m.ahus[0]; }

    /** Zones for the scenario from the model: id and max airflow reading when present. @param {any} m @param {any} ahu */
    function zonesOf(m, ahu) {
      const boxes = (m.servedBy && m.servedBy[ahu.id]) || [];
      const sc = scopeNow();
      return boxes.map((/** @type {any} */ b) => {
        const r = (b.readings || []).find((/** @type {any} */ x) => x.key === 'flowMax');
        const max = r && Number.isFinite(r.value) && r.value > 0 ? r.value : null;
        return { id: b.id, label: b.label, inScope: g.NfScope.selfFlag(sc, b.id, 'optimization'), maxLs: max, minLs: max ? 0.2 * max : null, maxFrom: max ? 'model max-flow point' : 'teaching default 150 L/s' };
      });
    }

    /** @param {any} m @param {any} ahu */
    function result(m, ahu) {
      const zones = zonesOf(m, ahu);
      const ahuInScope = g.NfScope.selfFlag(scopeNow(), ahu.id, 'optimization');
      const key = `${ahu.id}|${ahuInScope}|${zones.map((z) => `${z.id}:${z.maxLs}:${z.inScope}`).join(',')}`;
      if (!cache || cache.key !== key) cache = { key, result: g.NfG36TrScenario.run({ zones, ahuInScope, sampleMin: 2 }) };
      return { zones, r: cache.result, ahuInScope };
    }

    /** @param {any} r */
    function requestsOption(r) {
      const s = r.series.filter((/** @type {any} */ p) => p.t <= hour + 5);
      const I = r.config.dsp.Ignore;
      return {
        animation: false, grid: { left: 50, right: 20, top: 34, bottom: 40 }, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'axis' },
        xAxis: { type: 'value', min: 5, max: 19, name: 'Hour (simulated day)', nameLocation: 'middle', nameGap: 24, axisLabel: { formatter: (/** @type {number} */ v) => hhmm(v) } },
        yAxis: { type: 'value', name: 'Requests (R)', minInterval: 1 },
        series: [
          { name: 'Pressure requests', type: 'line', step: 'end', showSymbol: false, data: s.map((/** @type {any} */ p) => [p.t, p.reqP]), lineStyle: { width: 1.5 }, color: '#2563eb',
            markLine: { symbol: 'none', label: { formatter: `I = ${I} (ignored)`, fontSize: 10 }, lineStyle: { type: 'dashed', color: '#64748b' }, data: [{ yAxis: I }] } },
          { name: 'Cooling requests', type: 'line', step: 'end', showSymbol: false, data: s.map((/** @type {any} */ p) => [p.t, p.reqC]), lineStyle: { width: 1.5 }, color: '#dc2626' },
        ],
      };
    }

    /** @param {any} r @param {'dsp'|'sat'} loop */
    function setpointOption(r, loop) {
      const c = r.config[loop];
      const conv = loop === 'dsp' ? pa : tc;
      const unit = loop === 'dsp' ? paUnit() : tUnit();
      const dp = loop === 'dsp' ? (imp() ? 2 : 0) : 1;
      const s = r.series.filter((/** @type {any} */ p) => p.t <= hour + 5);
      const acts = r.actions.filter((/** @type {any} */ a) => a.loop === loop && a.t <= hour + 5);
      const band = (/** @type {string} */ name, /** @type {number} */ v, /** @type {string} */ color) => ({ name, yAxis: conv(v), lineStyle: { color, type: 'dashed' }, label: { formatter: `${name} ${conv(v).toFixed(dp)}`, fontSize: 10, position: 'insideEndTop' } });
      /** @type {any[]} */
      const series = [
        { name: loop === 'dsp' ? 'Duct static setpoint' : 'Supply air temperature setpoint', type: 'line', step: 'end', showSymbol: false, data: s.map((/** @type {any} */ p) => [p.t, conv(loop === 'dsp' ? p.dspSp : p.satSp)]), color: '#d97706', lineStyle: { width: 2 },
          markLine: { symbol: 'none', data: [band('SPmax', c.SPmax, '#64748b'), band('SP0', c.SP0, '#16a34a'), band('SPmin', c.SPmin, '#64748b')] },
          markArea: { silent: true, itemStyle: { color: 'rgba(100,116,139,0.06)' }, data: [[{ yAxis: conv(c.SPmin) }, { yAxis: conv(c.SPmax) }]] } },
        { name: 'Trim step', type: 'scatter', symbolSize: 4, data: acts.filter((/** @type {any} */ a) => a.action === 'trim').map((/** @type {any} */ a) => [a.t, conv(a.value)]), color: '#0ea5e9' },
        { name: 'Respond step', type: 'scatter', symbolSize: 6, symbol: 'triangle', data: acts.filter((/** @type {any} */ a) => a.action === 'respond').map((/** @type {any} */ a) => [a.t, conv(a.value)]), color: '#dc2626' },
      ];
      if (loop === 'sat') series.push({ name: 'T-max (before OAT reset)', type: 'line', showSymbol: false, data: s.map((/** @type {any} */ p) => [p.t, conv(p.tMax)]), color: '#7c3aed', lineStyle: { type: 'dotted', width: 1.5 } });
      return {
        animation: false, grid: { left: 60, right: 20, top: 34, bottom: 40 }, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'axis' },
        xAxis: { type: 'value', min: 5, max: 19, name: 'Hour (simulated day)', nameLocation: 'middle', nameGap: 24, axisLabel: { formatter: (/** @type {number} */ v) => hhmm(v) } },
        yAxis: { type: 'value', name: unit, scale: true, min: conv(c.SPmin) - (loop === 'dsp' ? conv(20) - conv(0) : 0.5), max: conv(c.SPmax) + (loop === 'dsp' ? conv(20) - conv(0) : 0.5) },
        series,
      };
    }

    /** @param {any} r @param {any[]} zones */
    function contribOption(r, zones) {
      const rows = zones.filter((z) => z.inScope).map((z) => ({ id: z.id, label: z.label, ...r.contrib[z.id] })).sort((a, b) => (b.pressure + b.cooling) - (a.pressure + a.cooling)).slice(0, 18);
      return {
        animation: false, grid: { left: 110, right: 20, top: 30, bottom: 30 }, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        xAxis: { type: 'value', name: 'Request-minutes', nameLocation: 'middle', nameGap: 20 },
        yAxis: { type: 'category', inverse: true, data: rows.map((x) => x.label), axisLabel: { fontSize: 10 } },
        series: [
          { name: 'Pressure', type: 'bar', stack: 'r', data: rows.map((x) => Math.round(x.pressure)), color: '#2563eb' },
          { name: 'Cooling', type: 'bar', stack: 'r', data: rows.map((x) => Math.round(x.cooling)), color: '#dc2626' },
        ],
      };
    }

    /** Which T&R inputs the live model carries for this air handler. @param {any} m @param {any} ahu */
    function bindingList(m, ahu) {
      const boxes = (m.servedBy && m.servedBy[ahu.id]) || [];
      const have = (/** @type {any} */ b, /** @type {string} */ k) => (b.readings || []).some((/** @type {any} */ x) => x.key === k);
      const count = (/** @type {string} */ k) => boxes.filter((/** @type {any} */ b) => have(b, k)).length;
      const ahuHas = (/** @type {string} */ k) => (ahu.readings || []).some((/** @type {any} */ x) => x.key === k);
      const rows = [
        ['Zone temperature', `${count('zat')} of ${boxes.length} boxes`],
        ['Zone setpoint', `${count('zatSp')} of ${boxes.length} boxes`],
        ['Zone cooling loop output', 'not in the model (no Open-FDD role yet): the reference block sends no cooling requests without it'],
        ['Box airflow and setpoint', `${Math.min(count('flow'), count('flowSp'))} of ${boxes.length} boxes`],
        ['Box damper', `${count('damper')} of ${boxes.length} boxes`],
        ['Duct static setpoint (output)', ahuHas('staticSp') ? 'present' : 'missing'],
        ['Supply air temperature setpoint (output)', ahuHas('satSp') ? 'present' : 'missing'],
        ['Outdoor air temperature', ahuHas('oat') || (m.other || []).some((/** @type {any} */ x) => (x.readings || []).some((/** @type {any} */ r) => r.key === 'oat')) ? 'present' : 'missing'],
      ];
      return d.el('dl', { class: 'tr-bind' }, ...rows.flatMap(([k, v]) => [d.el('dt', { text: k }), d.el('dd', { text: v })]));
    }

    function chartBox(/** @type {string} */ title, /** @type {any} */ option, /** @type {string} */ cls) {
      const host = d.el('div', { class: `chart ${cls}` });
      setTimeout(() => { if (!d.chart(host, option)) host.textContent = 'ECharts is not loaded.'; }, 0);
      return d.el('div', { class: 'tr-card' }, d.el('div', { class: 'tr-card-h' }, d.el('b', { text: title }), simPill()), host);
    }

    function stopPlay() { if (play) clearInterval(play); play = null; }
    function startPlay() {
      stopPlay();
      hour = 0;
      play = setInterval(() => { hour += 0.25; if (hour >= 14) { hour = 14; stopPlay(); } if (on) render(); }, 250);
    }

    function render() {
      const host = o.host;
      if (!host || !g.NfG36TrScenario) return;
      const m = o.feed.model();
      const head = d.el('h2', {}, 'Trim and respond (Guideline 36)', d.el('span', { class: 'hint', text: 'reference implementation on the simulator · zones from the data model · read only, writes nothing' }));
      if (!m) { d.fill(host, d.el('div', { class: 'panel tr-panel' }, head, d.el('p', { class: 'muted', text: 'Reading the NF model…' }))); return; }
      if (!m.ahus.length) { d.fill(host, d.el('div', { class: 'panel tr-panel' }, head, d.el('p', { class: 'muted', text: 'No air handler in this model (equipment with the ahu marker).' }))); return; }
      const ahu = ahuOf(m);
      const { zones, r, ahuInScope } = result(m, ahu);
      if (!zones.length) { d.fill(host, d.el('div', { class: 'panel tr-panel' }, head, d.el('p', { class: 'muted', text: `${ahu.label} serves no VAV boxes in this model (airRef).` }))); return; }
      const nIn = zones.filter((z) => z.inScope).length;
      const scopeLine = d.el('p', { class: 'scope-line' }, d.el('span', { class: `pill ${ahuInScope && nIn ? 'scope-on' : 'scope-off'}`, text: `Optimization scope: ${ahu.label} ${ahuInScope ? 'enabled' : 'not enabled'} · ${ahuInScope ? nIn : 0} of ${zones.length} zones send requests` }),
        d.el('span', { class: 'hint', text: ' Out-of-scope equipment stays on its local control. Change it on the Scope tab.' }));
      if (!ahuInScope) {
        d.fill(host, d.el('div', { class: 'panel tr-panel' }, head, scopeLine,
          d.el('p', { class: 'muted', text: `${ahu.label} is not enabled for optimization, so trim and respond does not run on it in the simulator either. Enable the air handler and the zones that should send requests on the Scope tab.` }),
          d.el('h3', { text: 'Live model binding for these inputs' }), bindingList(m, ahu)));
        return;
      }
      const pick = m.ahus.length > 1 ? d.el('select', { 'aria-label': 'Air handler', onchange: (/** @type {any} */ e) => { ahuId = e.target.value; render(); } }, ...m.ahus.map((/** @type {any} */ a) => d.el('option', { value: a.id, text: a.label, selected: a.id === ahu.id }))) : null;
      const playBtn = d.el('button', { type: 'button', class: 'btn', text: play ? 'Pause' : 'Play the day', onclick: () => { if (play) stopPlay(); else startPlay(); render(); } });
      const clock = d.el('span', { class: 'muted', text: hour < 14 ? `Simulated ${hhmm(hour + 5)}` : 'Simulated 05:00 to 19:00' });
      const fromModel = zones.filter((z) => z.maxLs).length;
      const banner = d.el('p', { class: 'banner tr-sim', text: `SIMULATOR, NOT LIVE. ${r.engine}. ${zones.length} zones under ${ahu.label} from the data model (${fromModel} with a max-flow point, the rest a 150 L/s teaching default; minimum flow 20 % of max). Duct static and supply air temperature use the Guideline 36 example T&R values; the coil is assumed to hold its setpoint.` });
      d.fill(host, d.el('div', { class: 'panel tr-panel' }, head,
        d.el('div', { class: 'pc-bar' }, playBtn, clock, pick),
        scopeLine,
        banner,
        d.el('div', { class: 'tr-grid' },
          chartBox('Zone requests vs time', requestsOption(r), 'short'),
          chartBox(`Duct static setpoint (${paUnit()})`, setpointOption(r, 'dsp'), 'short'),
          chartBox(`Supply air temperature setpoint (${tUnit()})`, setpointOption(r, 'sat'), 'short'),
          chartBox('Request contribution by in-scope zone (top 18)', contribOption(r, zones), 'short')),
        d.el('h3', { text: 'Live model binding for these inputs' }),
        bindingList(m, ahu),
        d.el('p', { class: 'hint', text: 'Production Guideline 36 sequences are planned as LBNL CDL compiled to NF JavaScript; this reference port of field-validated blocks is for cross-checking in the simulator. See apps/airside-g36/README.md.' })));
    }

    return {
      activate() { if (on) return; on = true; Promise.resolve(o.feed.ensure()).then(() => { if (on) render(); }, () => { if (on) render(); }); },
      deactivate() { on = false; stopPlay(); },
      render,
      /** @param {number} h hours after 05:00 to show (0..14), for screenshots */
      setHour(h) { stopPlay(); hour = h; render(); },
    };
  }

  g.NfG36TrView = { mount };
})(globalThis);
