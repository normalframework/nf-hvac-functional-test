// Airside tab, psychrometric chart and performance curves (read only). The chart is a map: dry bulb across, humidity
// ratio up, with the saturation curve, RH and enthalpy lines, and the AHU loop outdoor (O), mixed (M), off coil (C),
// supply (S) and room/return (R) from the same model the airside schematic reads (NfftPsychro.loop). Every point and
// load shows its source quality; a state with no humidity is drawn as an incomplete dry-bulb marker, never guessed.
// The explainer plays the illustrative humid-coastal loop and is always labelled illustrative, not live.
// Performance curves come from NfftAirsideCurves: unsupported curves name their missing inputs instead of a drawing.
// ECharts (vendored) through NfftDom.chart; SI inside, imperial display only. Browser global NfftPsychroView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const POLL_MS = 10000;
  const STEPS = [
    { seg: 'mix', title: '1 Mixing: a straight line between two states', text: 'Return and outdoor air mix on the line between R and O; M sits the OA fraction of the way toward O (lever rule).' },
    { seg: 'coil', title: '2 Cooling and dehumidifying: down and to the left', text: 'The coil lowers temperature and moisture at once. The drop in humidity ratio is the water in the drain pan.' },
    { seg: 'fan', title: '3 Sensible heating: straight to the right', text: 'Fan heat raises the dry bulb with no moisture change, so the line is flat. Reheat or a warm ceiling void looks the same.' },
    { seg: 'room', title: '4 Room load: up and to the right', text: 'People, lights and sun add heat and moisture; the slope is the sensible heat ratio. The loop closes at R.' },
  ];
  /** Point marker per quality: shape, filled or hollow. */
  const MARK = /** @type {Record<string, { symbol: string, hollow: boolean, color: string }>} */ ({
    measured: { symbol: 'circle', hollow: false, color: '#16a34a' },
    derived: { symbol: 'diamond', hollow: false, color: '#2563eb' },
    eplus_live: { symbol: 'rect', hollow: false, color: '#7c3aed' },
    boptest: { symbol: 'rect', hollow: false, color: '#0f766e' },
    eplus_fill: { symbol: 'rect', hollow: true, color: '#7c3aed' },
    sim: { symbol: 'triangle', hollow: false, color: '#d97706' },
    design: { symbol: 'emptyCircle', hollow: true, color: '#64748b' },
    illustrative: { symbol: 'pin', hollow: false, color: '#db2777' },
    missing: { symbol: 'emptyCircle', hollow: true, color: '#94a3b8' },
  });
  /** Label side per state so the five labels do not overlap on a typical cooling loop. */
  const LABEL_POS = /** @type {Record<string, string>} */ ({ O: 'left', M: 'top', C: 'left', S: 'bottom', R: 'bottom' });

  /**
   * @param {{ host: HTMLElement, feed: any, units: () => 'si'|'imperial' }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const PS = g.NfftPsychro;
    const AC = g.NfftAirsideCurves;
    const U = g.ofddUnits;
    let on = false;
    /** @type {any} */
    let timer = null;
    /** @type {any} */
    let play = null;
    let view = 'chart';
    let mode = 'live';
    let step = -1;
    let ahuId = '';
    let lastErr = '';
    /** @type {Record<string, any[]>} */
    const samples = {};
    /** @type {any} */
    let bundle = null;
    let bundleTried = false;

    const imp = () => o.units() === 'imperial';
    /** Display conversion only. @param {string} q @param {number} v */
    function disp(q, v) {
      if (v === null || v === undefined || !Number.isFinite(v)) return null;
      if (!imp() || !U) return v;
      if (q === 'temp') return U.fromSI(v, '°C', 'imperial').value;
      if (q === 'flow') return U.fromSI(v, 'L/s', 'imperial').value;
      if (q === 'pa') return U.fromSI(v, 'Pa', 'imperial').value;
      if (q === 'w') return v * 7;
      return v;
    }
    const unit = (/** @type {string} */ q) => ({ temp: imp() ? '°F' : '°C', flow: imp() ? 'cfm' : 'L/s', pa: imp() ? 'in. w.c.' : 'Pa', w: imp() ? 'gr/lb' : 'g/kg', kw: 'kW', pct: '%' }[q] || '');
    const num = (/** @type {number|null} */ v, /** @type {number} */ dp) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(dp));
    const show = (/** @type {string} */ q, /** @type {number|null} */ v, /** @type {number} */ dp) => (v === null || v === undefined ? '—' : `${num(disp(q, v), dp)} ${unit(q)}`);
    const qPill = (/** @type {string} */ q) => d.el('span', { class: `pill pq pq-${q}`, text: (PS.QUALITY[q] || PS.QUALITY.missing).label });

    async function loadBundle() {
      if (bundleTried) return;
      bundleTried = true;
      const DV = g.NfftDesignValues;
      if (!DV || typeof g.fetch !== 'function') return;
      try {
        const reply = await g.fetch('design-values.json', { cache: 'no-cache' });
        if (reply.ok) bundle = DV.parseBundle(await reply.json());
      } catch { bundle = null; }
    }

    /** @param {any} m */
    const ahuOf = (m) => (m.ahus.find((/** @type {any} */ a) => a.id === ahuId) || m.ahus[0]);

    /** Chart option for one loop. @param {any} lp @param {boolean} illus */
    function psychOption(lp, illus) {
      const P = lp.pressure.pa;
      const pts = lp.points;
      const ts = Object.values(pts).map((/** @type {any} */ p) => p.t).filter(Number.isFinite);
      const tMin = Math.min(-5, Math.floor((Math.min(...ts, 10) - 5) / 5) * 5);
      const tMax = Math.max(35, Math.ceil((Math.max(...ts, 30) + 5) / 5) * 5);
      const lines = PS.chartLines(P, { tMin, tMax, wMax: 30 });
      const X = (/** @type {number} */ t) => disp('temp', t);
      const Y = (/** @type {number} */ wg) => disp('w', wg);
      const xy = (/** @type {number[][]} */ arr) => arr.map(([t, w]) => [X(t), Y(w)]);
      const muted = d.cssVar('--muted') || '#64748b';
      const line = d.cssVar('--line') || '#cbd5e1';
      /** @type {any[]} */
      const series = [
        { name: 'saturation', type: 'line', data: xy(lines.sat), showSymbol: false, silent: true, lineStyle: { width: 2, color: d.cssVar('--cool') || '#2563eb' }, z: 3 },
        ...lines.rh.map((/** @type {any} */ r) => ({ name: `${r.rh}% RH`, type: 'line', data: xy(r.pts), showSymbol: false, silent: true, lineStyle: { width: 0.8, color: line }, z: 1 })),
        // RH labels inside the plot, on each line where it crosses 80 % of the chart height (or near the right edge),
        // so they spread along the saturation curve instead of piling up on the axis.
        { name: 'RH labels', type: 'scatter', silent: true, symbolSize: 0, z: 2, data: lines.rh.filter((/** @type {any} */ r) => r.rh % 20 === 0 || r.rh === 50).map((/** @type {any} */ r) => {
          // Keep the label clear of the plotted states: try a few heights along the line.
          const busy = Object.values(pts).filter((/** @type {any} */ x) => x.complete).map((/** @type {any} */ x) => [x.t, x.w * 1000]);
          const clear = (/** @type {number[]} */ q) => busy.every(([bt, bw]) => Math.abs(bt - q[0]) > 4 || Math.abs(bw - q[1]) > 2.5);
          const tries = [0.8, 0.65, 0.5, 0.92, 0.35].map((f) => r.pts.find((/** @type {number[]} */ q) => q[1] >= f * lines.range.wMax) || r.pts.filter((/** @type {number[]} */ q) => q[0] <= tMax - 2 - 6 * (1 - f)).pop());
          const at = tries.find((q) => q && clear(q)) || tries.find(Boolean) || r.pts[r.pts.length - 1];
          return { value: [X(at[0]), Y(at[1])], label: { show: true, formatter: `${r.rh}%`, position: 'left', color: muted, fontSize: 10 } };
        }) },
        ...lines.enth.map((/** @type {any} */ h) => ({ name: `h ${h.h}`, type: 'line', data: xy(h.pts), showSymbol: false, silent: true, lineStyle: { width: 0.6, type: 'dashed', color: line }, z: 1 })),
      ];
      // Process segments with arrows, drawn only between complete states.
      const segs = [['mix', 'O', 'M'], ['mixR', 'R', 'M'], ['coil', 'M', 'C'], ['fan', 'C', 'S'], ['room', 'S', 'R']];
      const active = step >= 0 && illus ? STEPS[step].seg : '';
      const ml = segs.filter(([, a, b]) => pts[a].complete && pts[b].complete).map(([id, a, b]) => {
        const hot = active === id || (active === 'mix' && id === 'mixR');
        const est = pts[a].q !== 'measured' || pts[b].q !== 'measured';
        return [
          { coord: [X(pts[a].t), Y(pts[a].w * 1000)], symbol: 'none', lineStyle: { width: hot ? 4 : 2, type: est && !illus ? 'dashed' : 'solid', color: hot ? '#db2777' : (d.cssVar('--text') || '#0f172a') } },
          { coord: [X(pts[b].t), Y(pts[b].w * 1000)], symbol: 'arrow' },
        ];
      });
      // Incomplete states: a vertical dry-bulb marker, labelled with what is missing.
      const partial = lp.order.filter((/** @type {string} */ k) => !pts[k].complete && Number.isFinite(pts[k].t)).sort((/** @type {string} */ a, /** @type {string} */ b) => pts[a].t - pts[b].t).map((/** @type {string} */ k, /** @type {number} */ i) => ({
        // Letters above the plot, alternating height, so close dry bulbs (C and S) do not overlap.
        name: `${k} dry bulb only`, xAxis: X(pts[k].t), symbol: 'none', label: { show: true, formatter: `${k}?`, color: muted, fontSize: 11, fontWeight: 600, position: 'end', distance: i % 2 ? 16 : 3 }, lineStyle: { type: 'dotted', color: muted },
      }));
      series.push({ name: 'process', type: 'line', data: [], markLine: { silent: true, symbol: 'none', symbolSize: 9, label: { show: false }, data: [...ml, ...partial] }, z: 5 });
      for (const k of lp.order) {
        const p = pts[k];
        if (!p.complete) continue;
        const mk = MARK[p.q] || MARK.missing;
        series.push({
          name: `${k} ${p.label}`, type: 'scatter', symbol: mk.symbol, symbolSize: 13, z: 6,
          itemStyle: mk.hollow ? { color: 'transparent', borderColor: mk.color, borderWidth: 2 } : { color: mk.color },
          label: { show: true, position: LABEL_POS[k] || 'top', distance: 8, formatter: `${k}  ${num(X(p.t), 1)} ${unit('temp')} · ${num(Y(p.w * 1000), imp() ? 0 : 1)} ${unit('w')}`, fontSize: 11, fontWeight: 600 },
          data: [[X(p.t), Y(p.w * 1000)]],
        });
      }
      return {
        animation: illus, grid: { left: 40, right: 60, top: 44, bottom: 50 },
        tooltip: { trigger: 'item' },
        xAxis: { type: 'value', name: `Dry bulb (${unit('temp')})`, nameLocation: 'middle', nameGap: 28, min: X(tMin), max: X(tMax), splitLine: { show: false } },
        yAxis: { type: 'value', position: 'right', name: `Humidity ratio (${unit('w')})`, nameLocation: 'middle', nameGap: 45, min: 0, max: Y(30), splitLine: { show: false } },
        series,
      };
    }

    /** Small process-direction compass (SVG). */
    function compass() {
      const s = d.svg;
      const cx = 160;
      const cy = 80;
      const r = 46;
      const kids = [s('circle', { cx, cy, r: 3, class: 'pc-hub' })];
      for (const c of PS.COMPASS) {
        const len = Math.hypot(c.dx, c.dy);
        const x = cx + (c.dx / len) * r;
        const y = cy - (c.dy / len) * r;
        const lx = cx + (c.dx / len) * (r + 8);
        const ly = cy - (c.dy / len) * (r + 8) + (c.dy < 0 ? 10 : c.dy > 0 ? -2 : 4);
        kids.push(s('line', { x1: cx, y1: cy, x2: x, y2: y, class: `pc-arrow pc-${c.id}`, 'marker-end': 'url(#pc-head)' }));
        kids.push(s('text', { x: lx, y: ly, class: 'pc-label', 'text-anchor': c.dx > 0 ? 'start' : c.dx < 0 ? 'end' : 'middle' }, c.label));
      }
      return s('svg', { viewBox: '0 0 320 160', class: 'pc-compass', role: 'img', 'aria-label': 'Process directions on the chart' },
        s('defs', {}, s('marker', { id: 'pc-head', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, s('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'pc-headfill' }))),
        ...kids);
    }

    /** Caption for the dotted dry-bulb-only markers. @param {any} lp */
    function partialNote(lp) {
      const ks = lp.order.filter((/** @type {string} */ k) => !lp.points[k].complete && Number.isFinite(lp.points[k].t));
      return ks.length ? d.el('p', { class: 'hint', text: `Dotted verticals (${ks.map((/** @type {string} */ k) => `${k}?`).join(', ')}): dry bulb known, humidity ratio missing, so the state is not placed on the chart.` }) : null;
    }

    /** Points table with per-axis source quality. @param {any} lp */
    function pointTable(lp) {
      const rows = lp.order.map((/** @type {string} */ k) => {
        const p = lp.points[k];
        return d.el('tr', {},
          d.el('td', {}, d.el('b', { text: k }), ` ${p.label}`),
          d.el('td', { text: show('temp', p.t, 1) }), d.el('td', { text: p.complete ? show('w', p.w * 1000, imp() ? 0 : 1) : '—' }),
          d.el('td', { text: p.complete ? `${num(p.rh, 0)} %` : '—' }), d.el('td', { text: p.complete ? `${num(p.h / 1000, 1)} kJ/kg` : '—' }),
          d.el('td', {}, qPill(p.tq || 'missing'), d.el('div', { class: 'muted', text: p.tnote || '' })),
          d.el('td', {}, qPill(p.complete ? p.wq : 'missing'), d.el('div', { class: 'muted', text: p.wnote || '' })));
      });
      return d.el('div', { class: 'tablewrap' }, d.el('table', { class: 'pc-table' },
        d.el('thead', {}, d.el('tr', {}, ...['State', 'Dry bulb', 'Humidity ratio', 'RH', 'Enthalpy', 'Temperature source', 'Humidity source'].map((h) => d.el('th', { text: h })))),
        d.el('tbody', {}, ...rows)));
    }

    /** Loads with formulas and sources. @param {any} lp @param {boolean} illus */
    function loadList(lp, illus) {
      const L = lp.loads;
      const base = illus ? 'illustrative' : 'derived';
      /** @type {[string, string, string, string][]} */
      const rows = [
        ['Supply airflow', lp.flow.v !== null ? show('flow', lp.flow.v, 0) : '—', lp.flow.q, lp.flow.note || ''],
        ['OA fraction', lp.oaf.v !== null ? `${num(lp.oaf.v * 100, 0)} %` : '—', lp.oaf.q, lp.oaf.note || ''],
        ['Fan heat rise', lp.rise && lp.rise.v !== null ? `${num(lp.rise.v, 2)} K` : (illus ? '1.5 K' : '—'), illus ? 'illustrative' : (lp.rise ? lp.rise.q : 'missing'), illus ? 'from the example' : (lp.rise ? lp.rise.note : '')],
        ['Coil total load', L.coil && L.coil.totalW !== null ? `${num(L.coil.totalW / 1000, 1)} kW` : '—', L.coil && L.coil.totalW !== null ? base : 'missing', 'Q = m_da (h_M - h_C), m_da = V / v_S'],
        ['Coil sensible / latent', L.coil && L.coil.totalW !== null ? `${num(L.coil.sensibleW / 1000, 1)} / ${num(L.coil.latentW / 1000, 1)} kW` : '—', L.coil && L.coil.totalW !== null ? base : 'missing', 'sensible = m_da (h(T_M, W_C) - h_C)'],
        ['Condensate', L.coil && L.coil.condensateLph !== null ? `${num(L.coil.condensateLph, 0)} L/h` : '—', L.coil && L.coil.condensateLph !== null ? base : 'missing', 'm_w = m_da (W_M - W_C)'],
        ['Room load', L.room && L.room.totalW !== null ? `${num(L.room.totalW / 1000, 1)} kW` : '—', L.room && L.room.totalW !== null ? base : 'missing', 'Q = m_da (h_R - h_S)'],
        ['Sensible heat ratio', L.room && L.room.shr !== null ? num(L.room.shr, 2) : '—', L.room && L.room.shr !== null ? base : 'missing', 'SHR = (h(T_R, W_S) - h_S) / (h_R - h_S)'],
        ['OA share of coil load', L.oaShare !== null && L.oaShare !== undefined ? `${num(L.oaShare * 100, 0)} %` : '—', L.oaShare !== null && L.oaShare !== undefined ? base : 'missing', 'OAF (h_O - h_R) / (h_M - h_C)'],
      ];
      return d.el('dl', { class: 'pc-loads' }, ...rows.flatMap(([k, v, q, n]) => [d.el('dt', { text: k }), d.el('dd', {}, d.el('b', { text: v }), ' ', qPill(q), d.el('div', { class: 'muted', text: n }))]));
    }

    /** Coverage: which psychrometric inputs the data model has for this air handler. @param {any} lp */
    function coverage(lp) {
      const names = /** @type {Record<string, string>} */ ({ oat: 'Outdoor air temperature', oaRh: 'Outdoor air humidity', rat: 'Return air temperature', raRh: 'Return air humidity', mat: 'Mixed air temperature', maRh: 'Mixed air humidity', dat: 'Supply air temperature', saRh: 'Supply air humidity' });
      return d.el('ul', { class: 'pc-cover' }, ...Object.entries(names).map(([k, label]) => {
        const v = lp.inputs[k];
        return d.el('li', { class: v.q === 'missing' ? 'gap' : 'have' }, d.el('span', { text: `${label}: ` }), qPill(v.q), d.el('span', { class: 'muted', text: v.q === 'missing' ? ' gap' : ` ${v.note || ''}` }));
      }));
    }

    function chartPane(/** @type {any} */ m) {
      const illus = mode === 'explainer';
      const ahu = m && m.ahus.length ? ahuOf(m) : null;
      if (!illus && !ahu) return d.el('p', { class: 'muted', text: 'No air handler in this model (equipment with the ahu marker).' });
      const lp = illus ? PS.explainer() : PS.loop(ahu, { boxes: m.servedBy[ahu.id] || [], other: m.other, engine: m.engine ? m.engine.value : null, elevationM: m.elevationM });
      const host = d.el('div', { class: 'chart tall pc-chart' });
      const missing = lp.order.filter((/** @type {string} */ k) => !lp.points[k].complete);
      const verdict = illus
        ? d.el('p', { class: 'banner pc-illus', text: 'ILLUSTRATIVE, NOT LIVE. Humid coastal afternoon from the example: 40 °C / 50 % outside, 24 °C / 50 % room, 5 m³/s supply, 20 % outdoor air, coil to 12.5 °C / 8.6 g/kg, fan +1.5 K, sea level. Computed with PsychroLib.' })
        : d.el('p', { class: `pc-verdict ${lp.measuredLoop ? 'ok' : 'warn'}`, text: lp.measuredLoop ? 'Loop closed from measured points.' : lp.closed ? `Loop closed, but not all measured: ${lp.order.map((/** @type {string} */ k) => `${k} ${PS.QUALITY[lp.points[k].q].label.toLowerCase()}`).join(', ')}.` : `Loop incomplete: ${missing.map((/** @type {string} */ k) => `${k} (${lp.points[k].wnote})`).join('; ')}. No humidity is guessed; a gap fill from a calibrated EnergyPlus model is a follow-up.` });
      const engine = !illus && m.engine && ahu.sim ? d.el('span', { class: 'pill', text: m.engine.label }) : null;
      const caption = illus && step >= 0 ? d.el('div', { class: 'pc-step' }, d.el('b', { text: STEPS[step].title }), d.el('div', { text: STEPS[step].text })) : null;
      const out = d.el('div', { class: 'pc-wrap' },
        d.el('div', { class: 'pc-main' }, verdict, d.el('div', { class: 'pc-meta' }, engine, d.el('span', { class: 'muted', text: `Pressure ${num(lp.pressure.pa / 1000, 1)} kPa: ${lp.pressure.note}` })), host, caption,
          partialNote(lp),
          d.el('div', { class: 'pc-legend' }, ...Object.entries(MARK).filter(([k]) => k !== 'design').map(([k, v]) => d.el('span', {}, d.el('i', { class: `pc-sw pc-sw-${k}${v.hollow ? ' hollow' : ''}` }), PS.QUALITY[k].label)), d.el('span', {}, d.el('i', { class: 'pc-sw pc-sw-dashed' }), 'dashed segment: not all measured'))),
        d.el('div', { class: 'pc-side' }, d.el('h3', { text: 'Process directions' }), compass(), d.el('h3', { text: 'Loads' }), loadList(lp, illus),
          illus ? null : d.el('h3', { text: 'Humidity and temperature in the data model' }), illus ? null : coverage(lp)));
      // Draw after the host is attached.
      setTimeout(() => { if (!d.chart(host, psychOption(lp, illus))) host.textContent = 'ECharts is not loaded; the table below still lists every state.'; }, 0);
      return d.el('div', {}, out, pointTable(lp), illus ? d.el('p', { class: 'hint', text: 'The example post quotes SHR 0.83 using dry-air cp; the ASHRAE enthalpy split used here gives about 0.85. The OA share is 20 % of the airflow but about 44 % of the coil load.' }) : null);
    }

    /** Curve option. @param {any} c */
    function curveOption(c) {
      const colors = /** @type {Record<string, string>} */ ({ measured: '#16a34a', derived: '#2563eb', eplus_live: '#7c3aed', eplus_fill: '#a78bfa', sim: '#d97706', design: '#64748b', illustrative: '#db2777', missing: '#94a3b8' });
      const yq = (/** @type {any} */ s) => (s.axis === 1 ? c.y2.q : c.y.q);
      const series = c.series.map((/** @type {any} */ s) => {
        const data = s.pts.map((/** @type {any} */ p, /** @type {number} */ i) => ({ value: [disp(c.x.q, p.x), disp(yq(s), p.y)], name: p.label || '', itemStyle: { color: colors[p.q] || colors.missing }, symbolSize: i === s.pts.length - 1 && s.kind === 'operating' ? 11 : 6 }));
        if (s.kind === 'operating') return { name: s.name, type: 'scatter', yAxisIndex: s.axis || 0, data, symbol: s.axis === 1 ? 'diamond' : 'circle' };
        return { name: s.name, type: 'line', data: data.map((/** @type {any} */ x) => x.value), showSymbol: s.kind === 'design', symbol: 'emptyCircle', lineStyle: { type: s.kind === 'design' ? 'dashed' : 'dotted', width: s.kind === 'design' ? 2 : 1, color: '#64748b' }, itemStyle: { color: '#64748b' } };
      });
      const yAxis = [{ type: 'value', name: `${c.y.label} (${unit(c.y.q)})`, nameLocation: 'middle', nameGap: 42, scale: true }];
      if (c.y2) yAxis.push({ type: 'value', name: `${c.y2.label} (${unit(c.y2.q)})`, nameLocation: 'middle', nameGap: 42, scale: true });
      return { animation: false, grid: { left: 60, right: c.y2 ? 60 : 20, top: 30, bottom: 45 }, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'item' }, xAxis: { type: 'value', name: `${c.x.label} (${unit(c.x.q)})`, nameLocation: 'middle', nameGap: 26, scale: true }, yAxis, series };
    }

    function curvesPane(/** @type {any} */ m) {
      const ahu = m && m.ahus.length ? ahuOf(m) : null;
      if (!ahu) return d.el('p', { class: 'muted', text: 'No air handler in this model (equipment with the ahu marker).' });
      const rows = samples[ahu.id] || [];
      const DV = g.NfftDesignValues;
      const fan = DV && bundle ? DV.forEquipment(bundle, { id: ahu.id, label: ahu.label, kind: 'fan' }, m.ahus.length) : null;
      const designLabel = bundle ? (bundle.fromEnergyPlus ? 'EnergyPlus design' : bundle.label.includes('sample') ? 'SAMPLE design file' : 'fixture design file') : 'design';
      const list = AC.curves(rows, { fanDesign: fan, designLabel, designFlowLs: ahu.design && Number.isFinite(ahu.design.flowLs) ? ahu.design.flowLs : null, designFlowLabel: 'equipment nameplate designFlow' });
      const cards = list.map((/** @type {any} */ c) => {
        const head = d.el('div', { class: 'pc-curve-h' }, d.el('b', { text: c.title }), c.status === 'ok' ? qPill(c.quality) : d.el('span', { class: 'pill op-warn', text: 'Unsupported' }));
        if (c.status !== 'ok') return d.el('div', { class: 'pc-curve unsupported' }, head, d.el('ul', { class: 'pc-missing' }, ...c.missing.map((/** @type {string} */ t) => d.el('li', { text: t }))), ...c.notes.map((/** @type {string} */ t) => d.el('p', { class: 'muted', text: t })));
        const host = d.el('div', { class: 'chart pc-curve-chart' });
        setTimeout(() => { if (!d.chart(host, curveOption(c))) host.textContent = 'ECharts is not loaded.'; }, 0);
        return d.el('div', { class: 'pc-curve' }, head, host, ...c.notes.map((/** @type {string} */ t) => d.el('p', { class: 'muted', text: t })));
      });
      return d.el('div', {},
        d.el('p', { class: 'hint', text: `${rows.length} sample${rows.length === 1 ? '' : 's'} of ${ahu.label} since this tab opened (one every ${POLL_MS / 1000} s, newest drawn larger). Point colours follow the source quality; dashed grey is a design or catalog curve${bundle ? ` (${designLabel})` : ''}, dotted grey a reference line.` }),
        d.el('div', { class: 'pc-curves' }, ...cards));
    }

    function render() {
      const host = o.host;
      if (!host) return;
      const m = o.feed.model();
      const ahus = m ? m.ahus : [];
      const seg = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string} */ cur, /** @type {(v: string) => void} */ set) => d.el('button', { type: 'button', class: cur === id ? 'on' : '', text: label, onclick: () => { set(id); render(); } });
      const pick = ahus.length > 1 ? d.el('select', { 'aria-label': 'Air handler', onchange: (/** @type {any} */ e) => { ahuId = e.target.value; render(); } }, ...ahus.map((/** @type {any} */ a) => d.el('option', { value: a.id, text: a.label, selected: a.id === (ahuOf(m) || {}).id }))) : null;
      const modeSeg = view === 'chart' ? d.el('span', { class: 'seg flush' }, seg('live', 'Live from the model', mode, (v) => { mode = v; stopPlay(); }), seg('explainer', 'Illustrative explainer', mode, (v) => { mode = v; })) : null;
      const playBtn = view === 'chart' && mode === 'explainer' ? d.el('button', { type: 'button', class: 'btn', text: play ? 'Pause' : 'Play the loop', onclick: () => { if (play) stopPlay(); else startPlay(); render(); } }) : null;
      const body = !m && !(view === 'chart' && mode === 'explainer') ? d.el('p', { class: 'muted', text: lastErr || 'Reading the NF model…' }) : view === 'chart' ? chartPane(m) : curvesPane(m);
      d.fill(host, d.el('div', { class: 'panel pc-panel' },
        d.el('h2', {}, 'Psychrometrics and performance curves', d.el('span', { class: 'hint', text: 'from the same model as the airside schematic · PsychroLib (ASHRAE Fundamentals ch. 1) · every point shows its source · read only' })),
        d.el('div', { class: 'pc-bar' }, d.el('span', { class: 'seg flush' }, seg('chart', 'Psychrometric chart', view, (v) => { view = v; stopPlay(); }), seg('curves', 'Performance curves', view, (v) => { view = v; stopPlay(); })), modeSeg, playBtn, pick),
        body));
    }

    function startPlay() {
      stopPlay();
      step = 0;
      play = setInterval(() => { step = (step + 1) % STEPS.length; if (on) render(); }, 3500);
    }
    function stopPlay() { if (play) clearInterval(play); play = null; step = -1; }

    async function tick() {
      try {
        await o.feed.ensure();
        await loadBundle();
        const m = o.feed.model();
        if (m) {
          for (const a of m.ahus) {
            const list = (samples[a.id] = samples[a.id] || []);
            list.push(AC.sample(m, a));
            while (list.length > AC.MAX_SAMPLES) list.shift();
          }
        }
        lastErr = '';
      } catch (err) {
        lastErr = String(/** @type {any} */ (err).message || err);
      }
      if (on) render();
    }
    function schedule() {
      if (timer) clearTimeout(timer);
      timer = on ? setTimeout(async () => { await tick(); schedule(); }, POLL_MS) : null;
    }

    return {
      activate() { if (on) return; on = true; tick().then(schedule); },
      deactivate() { on = false; if (timer) clearTimeout(timer); timer = null; stopPlay(); },
      render,
      samples: () => samples,
      state: () => ({ view, mode, step }),
      set: (/** @type {{ view?: string, mode?: string }} */ s) => { if (s.view) view = s.view; if (s.mode) mode = s.mode; render(); },
    };
  }

  g.NfftPsychroView = { mount, STEPS };
})(globalThis);
