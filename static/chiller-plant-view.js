// Chiller plant tab (read only). Finds chilled-water plants in the NF model (NfPlantModel.plantFromRecords: Haystack
// markers, plant refs, design attributes, Open-FDD roles), runs the plant teaching model (NfPlantSim) with the site's
// scope, and draws the dashboards from NfPlantDash: plant kW/ton vs load with Hartman bands, kW by device per load bin,
// per-chiller part-load kW/ton by condenser temperature over the model curves, tower approach vs wet bulb, low-ΔT,
// the plant reset day trace, and the staging map placeholder. Everything plotted is simulator output and says so; the
// model curves are illustrative. ECharts (vendored) through NfftDom.chart; SI inside, imperial display only.
// Browser global NfChillerPlantView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const KW_PER_TON = 3.517;
  const BAND_COLORS = ['rgba(22,163,74,0.10)', 'rgba(132,204,22,0.10)', 'rgba(234,179,8,0.12)', 'rgba(220,38,38,0.10)'];
  const BIN_COLORS = ['#0ea5e9', '#16a34a', '#d97706', '#dc2626'];

  /**
   * @param {{ host: HTMLElement, feed: any, units: () => 'si'|'imperial', scope?: any }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const U = g.ofddUnits;
    const S = g.NfScope;
    let on = false;
    let plantId = '';
    let chillerId = '';
    let day = -1;
    /** @type {any} */
    let play = null;
    /** @type {{ key: string, scoped: any, base: any } | null} */
    let cache = null;

    const imp = () => o.units() === 'imperial';
    const tc = (/** @type {number} */ v) => (imp() && U ? U.fromSI(v, '°C', 'imperial').value : v);
    const dk = (/** @type {number} */ v) => (imp() ? v * 1.8 : v);
    const tUnit = () => (imp() ? '°F' : '°C');
    const dUnit = () => (imp() ? '°F' : 'K');
    const load = (/** @type {number} */ kw) => (imp() ? kw / KW_PER_TON : kw);
    const loadUnit = () => (imp() ? 'tons' : 'kW');
    // Efficiency: kW/ton in imperial, kWe/kWth in SI (the same ratio divided by 3.517).
    const eff = (/** @type {number} */ kwPerTon) => (imp() ? kwPerTon : kwPerTon / KW_PER_TON);
    const effUnit = () => (imp() ? 'kW/ton' : 'kWe/kWth');
    const kpa = (/** @type {number} */ v) => (imp() ? v * 0.145038 : v);
    const kpaUnit = () => (imp() ? 'psi' : 'kPa');
    const simPill = () => d.el('span', { class: 'pill pq pq-sim', text: 'Simulator' });
    const illusPill = () => d.el('span', { class: 'pill pq pq-illustrative', text: 'Illustrative curve' });
    const scopeNow = () => (o.scope ? o.scope.get() : S.emptyScope());

    /** In-scope test for the teaching model, with parent gating over the model's own tree. */
    function inScopeFn() {
      const sc = scopeNow();
      const tree = S.treeFromRecords(o.feed.records ? o.feed.records() : []);
      return (/** @type {string} */ id) => S.isEnabled(sc, tree, id, 'optimization');
    }

    /** @param {any} plant */
    function results(plant) {
      const f = inScopeFn();
      const ids = [plant.id, ...plant.chillers.map((/** @type {any} */ c) => c.id), ...plant.towers.map((/** @type {any} */ t) => t.id), ...plant.ahus.map((/** @type {any} */ a) => a.id)];
      const key = `${plant.id}|${ids.map((id) => (f(id) ? 1 : 0)).join('')}`;
      if (!cache || cache.key !== key) {
        cache = { key, scoped: g.NfPlantSim.simulate(plant, { inScope: f }), base: cache && cache.key.startsWith(`${plant.id}|`) ? cache.base : g.NfPlantSim.simulate(plant, { inScope: () => false }) };
      }
      return { ...cache, f };
    }

    /** Value axes: tidy tick labels (no float noise from unit conversion). @param {any} option */
    function tidy(option) {
      for (const key of ['xAxis', 'yAxis']) {
        for (const ax of [].concat(option[key] || [])) {
          const a = /** @type {any} */ (ax);
          if (a.type !== 'value') continue;
          a.axisLabel = { formatter: (/** @type {number} */ v) => String(Number(Number(v).toPrecision(3))), ...(a.axisLabel || {}) };
          for (const k of ['min', 'max']) if (typeof a[k] === 'number') a[k] = Number(a[k].toPrecision(3));
        }
      }
      return option;
    }

    function chartBox(/** @type {string} */ title, /** @type {any} */ option, /** @type {any[]} */ pills, /** @type {string} */ note) {
      const host = d.el('div', { class: 'chart short' });
      setTimeout(() => { if (!d.chart(host, tidy(option))) host.textContent = 'ECharts is not loaded.'; }, 0);
      return d.el('div', { class: 'tr-card' }, d.el('div', { class: 'tr-card-h' }, d.el('b', { text: title }), ...pills), host, note ? d.el('p', { class: 'hint cp-note', text: note }) : null);
    }

    const baseGrid = { left: 58, right: 20, top: 36, bottom: 44 };
    const axisX = (/** @type {string} */ name, /** @type {any} */ extra = {}) => ({ type: 'value', name, nameLocation: 'middle', nameGap: 26, scale: true, ...(extra || {}) });

    /** @param {any[]} rows @param {any} plant */
    function scatterOption(rows, plant) {
      const pts = g.NfPlantDash.plantScatter(rows).filter((/** @type {any} */ p) => day < 0 || p.day <= day);
      const bands = g.NfPlantDash.HARTMAN_BANDS;
      const wbs = pts.map((/** @type {any} */ p) => p.wb);
      return {
        animation: false, grid: { ...baseGrid, right: 80 }, tooltip: { trigger: 'item', formatter: (/** @type {any} */ p) => `${p.value[0].toFixed(0)} ${loadUnit()} · ${p.value[1].toFixed(3)} ${effUnit()} · WB ${p.value[2].toFixed(1)} ${tUnit()}` },
        xAxis: axisX(`Plant load (${loadUnit()})`, { min: 0, max: Math.ceil(load(plant.design.peakLoadKw * 1.05)) }),
        yAxis: { type: 'value', name: `Plant ${effUnit()}`, min: eff(0.45), max: eff(1.2) },
        visualMap: { dimension: 2, min: wbs.length ? Math.floor(Math.min(...wbs)) : 0, max: wbs.length ? Math.ceil(Math.max(...wbs)) : 30, right: 0, top: 40, itemHeight: 120, text: [`WB ${tUnit()}`, ''], textStyle: { fontSize: 10 }, inRange: { color: ['#0ea5e9', '#22c55e', '#eab308', '#dc2626'] }, calculable: false },
        series: [{
          name: 'Hourly plant efficiency', type: 'scatter', symbolSize: 4, data: pts.map((/** @type {any} */ p) => [load(p.loadKw), eff(p.kwPerTon), tc(p.wb)]),
          markArea: { silent: true, data: bands.map((/** @type {any} */ b, /** @type {number} */ i) => [{ yAxis: eff(b.lo), itemStyle: { color: BAND_COLORS[i] }, label: { show: true, position: 'insideRight', formatter: b.label, fontSize: 10, color: '#64748b' } }, { yAxis: eff(Math.min(b.hi, 1.2)) }]) },
        }],
      };
    }

    /** @param {any[]} rows @param {any} plant */
    function stackedOption(rows, plant) {
      const bins = g.NfPlantDash.stackedByLoad(rows.filter((/** @type {any} */ r) => day < 0 || r.day <= day), plant.design.peakLoadKw, 8);
      const s = (/** @type {string} */ name, /** @type {string} */ key, /** @type {string} */ color, /** @type {string} */ stack) => ({ name, type: 'bar', stack, color, data: bins.map((/** @type {any} */ b) => (b[key] === null ? null : Math.round(b[key]))) });
      return {
        animation: false, grid: baseGrid, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        xAxis: { type: 'category', data: bins.map((/** @type {any} */ b) => b.label), name: 'Load, % of design', nameLocation: 'middle', nameGap: 26, axisLabel: { fontSize: 9 } },
        yAxis: { type: 'value', name: 'Mean kW' },
        series: [s('Chillers', 'chiller', '#2563eb', 'plant'), s('Tower fans', 'tower', '#0ea5e9', 'plant'), s('CW pumps', 'cwPump', '#7c3aed', 'plant'), s('CHW pumps (not in plant kW/ton)', 'chwPump', '#94a3b8', 'chw')],
      };
    }

    /** @param {any[]} rows @param {any} plant @param {any} ch */
    function partLoadOption(rows, plant, ch) {
      const bins = g.NfPlantDash.partLoad(rows.filter((/** @type {any} */ r) => day < 0 || r.day <= day), ch, g.NfPlantSim.chillerPoint, plant.design.chwSupplyC);
      /** @type {any[]} */
      const series = [];
      bins.forEach((/** @type {any} */ b, /** @type {number} */ i) => {
        series.push({ name: `CW ${b.bin}`, type: 'scatter', symbolSize: 4, color: BIN_COLORS[i], data: b.points.map((/** @type {number[]} */ p) => [p[0], eff(p[1])]) });
        series.push({ name: `Curve ${b.bin}`, type: 'line', showSymbol: false, color: BIN_COLORS[i], lineStyle: { type: 'dashed', width: 1.5 }, data: b.curve.map((/** @type {number[]} */ p) => [p[0], eff(p[1])]) });
      });
      return {
        animation: false, grid: baseGrid, legend: { top: 0, type: 'scroll', textStyle: { fontSize: 9 } }, tooltip: { trigger: 'item' },
        xAxis: axisX('Part-load ratio', { min: 0, max: 1.1 }), yAxis: { type: 'value', name: `Chiller ${effUnit()}`, min: eff(0.3), max: eff(1.6) },
        series,
      };
    }

    /** @param {any[]} rows @param {any} plant */
    function approachOption(rows, plant) {
      const t = g.NfPlantDash.towerApproach(rows.filter((/** @type {any} */ r) => day < 0 || r.day <= day), plant.design.towerApproachK);
      return {
        animation: false, grid: baseGrid, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'item' },
        xAxis: axisX(`Wet bulb (${tUnit()})`), yAxis: { type: 'value', name: `Approach (${dUnit()})`, min: 0 },
        series: [
          { name: 'Tower at its setpoint', type: 'scatter', symbolSize: 4, color: '#16a34a', data: t.points.filter((/** @type {any} */ p) => p.atSetpoint).map((/** @type {any} */ p) => [tc(p.wb), dk(p.approach)]) },
          { name: 'Fan at full speed (cannot reach setpoint)', type: 'scatter', symbolSize: 4, color: '#dc2626', data: t.points.filter((/** @type {any} */ p) => !p.atSetpoint).map((/** @type {any} */ p) => [tc(p.wb), dk(p.approach)]),
            markLine: { symbol: 'none', data: [{ yAxis: dk(t.design), label: { formatter: `Design approach ${dk(t.design).toFixed(1)} ${dUnit()}`, fontSize: 10, position: 'insideEndTop' }, lineStyle: { type: 'dashed', color: '#64748b' } }] } },
        ],
      };
    }

    /** @param {any[]} rows @param {any} plant */
    function deltaTOption(rows, plant) {
      const designDt = plant.design.chwReturnC - plant.design.chwSupplyC;
      const t = g.NfPlantDash.lowDeltaT(rows.filter((/** @type {any} */ r) => day < 0 || r.day <= day), plant.design.peakLoadKw, designDt);
      return {
        animation: false, grid: baseGrid, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'item' },
        xAxis: axisX('Load, % of design', { min: 0, max: 110 }), yAxis: { type: 'value', name: `CHW ΔT (${dUnit()})`, min: 0 },
        series: [
          { name: 'Staged for load', type: 'scatter', symbolSize: 4, color: '#2563eb', data: t.points.filter((/** @type {any} */ p) => !p.stagedForFlow).map((/** @type {any} */ p) => [p.loadPct, dk(p.dt)]) },
          { name: 'Extra chiller on for flow, not load', type: 'scatter', symbolSize: 5, symbol: 'diamond', color: '#dc2626', data: t.points.filter((/** @type {any} */ p) => p.stagedForFlow).map((/** @type {any} */ p) => [p.loadPct, dk(p.dt)]),
            markLine: { symbol: 'none', data: [{ yAxis: dk(designDt), label: { formatter: `Design ΔT ${dk(designDt).toFixed(1)} ${dUnit()}`, fontSize: 10, position: 'insideEndTop' }, lineStyle: { type: 'dashed', color: '#64748b' } }] } },
        ],
      };
    }

    /** @param {any[]} rows @param {number} dd */
    function resetOption(rows, dd) {
      const r = g.NfPlantDash.resetDay(rows, dd);
      return {
        animation: false, grid: { ...baseGrid, right: 56 }, legend: { top: 0, textStyle: { fontSize: 10 } }, tooltip: { trigger: 'axis' },
        xAxis: axisX(`Hour (simulated day ${dd + 1})`, { min: 0, max: 24, interval: 3, scale: false }),
        yAxis: [{ type: 'value', name: `CHWST SP (${tUnit()})`, scale: true }, { type: 'value', name: `DP SP (${kpaUnit()})`, scale: true, splitLine: { show: false } }, { type: 'value', name: 'Requests', position: 'right', offset: 0, show: false, min: 0 }],
        series: [
          { name: 'CHW supply setpoint', type: 'line', step: 'end', showSymbol: false, color: '#2563eb', data: r.map((/** @type {any} */ p) => [p.hour, p.chwsSp === null ? null : tc(p.chwsSp)]) },
          { name: 'CHW DP setpoint', type: 'line', step: 'end', showSymbol: false, yAxisIndex: 1, color: '#d97706', data: r.map((/** @type {any} */ p) => [p.hour, p.dpSp === null ? null : kpa(p.dpSp)]) },
          { name: 'Plant requests', type: 'bar', yAxisIndex: 2, color: 'rgba(220,38,38,0.35)', barWidth: 2, data: r.map((/** @type {any} */ p) => [p.hour, p.requests]) },
        ],
      };
    }

    /** @param {any[]} rows @param {any} plant */
    function stagingOption(rows, plant) {
      const s = g.NfPlantDash.stagingPoints(rows.filter((/** @type {any} */ r) => day < 0 || r.day <= day), plant.design.peakLoadKw, Object.fromEntries(plant.chillers.map((/** @type {any} */ c) => [c.id, c.label])));
      const combos = [...new Set(s.points.map((/** @type {any} */ p) => p.combo))];
      return {
        animation: false, grid: baseGrid, legend: { top: 0, textStyle: { fontSize: 9 }, type: 'scroll' }, tooltip: { trigger: 'item' },
        title: { text: 'Staging map: needs EnergyPlus gap fill', left: 'center', top: 'middle', textStyle: { fontSize: 15, color: 'rgba(100,116,139,0.55)', fontWeight: 600 } },
        xAxis: axisX('Load, % of design', { min: 0, max: 110 }), yAxis: { type: 'value', name: `CW supply (${tUnit()})`, scale: true },
        series: combos.map((c, i) => ({ name: c, type: 'scatter', symbolSize: 4, color: ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#dc2626', '#0ea5e9', '#64748b'][i % 7], data: s.points.filter((/** @type {any} */ p) => p.combo === c).map((/** @type {any} */ p) => [p.loadPct, tc(p.cwsC)]) })),
      };
    }

    function stopPlay() { if (play) clearInterval(play); play = null; }
    /** @param {number} days */
    function startPlay(days) { stopPlay(); day = 0; play = setInterval(() => { day += 1; if (day >= days) { day = -1; stopPlay(); } if (on) render(); }, 450); }

    function render() {
      const host = o.host;
      if (!host || !g.NfPlantModel || !g.NfPlantSim || !g.NfPlantDash) return;
      const head = d.el('h2', {}, 'Chiller plant', d.el('span', { class: 'hint', text: 'dashboards from the data model · read only, writes nothing' }));
      const records = o.feed.records ? o.feed.records() : [];
      if (!records.length) { d.fill(host, d.el('div', { class: 'panel' }, head, d.el('p', { class: 'muted', text: 'Reading the NF model…' }))); return; }
      const plants = g.NfPlantModel.plantFromRecords(records);
      if (!plants.length) {
        d.fill(host, d.el('div', { class: 'panel' }, head, d.el('p', { class: 'muted', text: 'No chilled-water plant in this model (equipment with the plant and chilled or chilledWaterPlant markers). In demo mode, open demo building 2 to see the dashboards on a sample plant.' }),
          d.el('p', {}, d.el('a', { href: '?demo=1&building=chiller-plant', text: 'Open demo building 2 (sample chiller plant, simulator)' }))));
        return;
      }
      const plant = plants.find((/** @type {any} */ p) => p.id === plantId) || plants[0];
      const ch = plant.chillers.find((/** @type {any} */ c) => c.id === chillerId) || plant.chillers[0];
      const runnable = plant.chillers.length && plant.chillers.every((/** @type {any} */ c) => c.capacityKw && c.powerKw) && ['chwSupplyC', 'chwReturnC', 'cwSupplyC', 'wetBulbC', 'chwDpKpa', 'peakLoadKw', 'towerApproachK', 'cwSupplyMinC'].every((k) => plant.design[k] !== null);
      const gapList = d.el('details', { class: 'cp-gaps' }, d.el('summary', { text: `Model gaps: ${plant.gaps.length}` }), d.el('ul', {}, ...plant.gaps.slice(0, 60).map((/** @type {any} */ x) => d.el('li', { text: `${x.id}: ${x.what}` }))));
      const selection = d.el('p', { class: 'hint', text: `From the data model: ${plant.label} with ${plant.chillers.length} chillers, ${plant.towers.length} tower cells, ${plant.chwPumps.length} CHW pumps, ${plant.cwPumps.length} CW pumps and ${plant.ahus.length} air handlers on its ref.${plant.sample ? ' SAMPLE layout (demo building 2), not a real site.' : ''}` });
      if (!runnable) { d.fill(host, d.el('div', { class: 'panel' }, head, selection, d.el('p', { class: 'muted', text: 'The model lacks the ratings or design temperatures the teaching model needs; see the gaps.' }), gapList)); return; }
      const { scoped, base, f } = results(plant);
      const rows = scoped.rows;
      const k = g.NfPlantDash.kpis(scoped.totals, base.totals);
      const days = scoped.days;
      const dd = day >= 0 ? day : Math.min(days - 1, Math.floor(days / 3));
      const plantIn = f(plant.id);
      const seq = scoped.sequences;
      const scopeLine = d.el('p', { class: 'scope-line' },
        d.el('span', { class: `pill ${plantIn ? 'scope-on' : 'scope-off'}`, text: `Optimization scope: ${plant.label} ${plantIn ? 'enabled' : 'not enabled'} · requests from ${seq.requestAhus.length} of ${plant.ahus.length} AHUs · CHW reset on ${seq.chwResetChillers.length} of ${plant.chillers.length} chillers · CW reset on ${seq.cwReset.length} of ${plant.towers.length} towers` }),
        d.el('span', { class: 'hint', text: ' Out-of-scope equipment stays on local control (design setpoints, local schedule). Change it on the Scope tab.' }));
      const banner = d.el('p', { class: 'banner tr-sim', text: `SIMULATOR, NOT LIVE. ${scoped.engine}. ${days} simulated days, samples every ${scoped.sampleMin} min. Plant enable: ${seq.plantEnable}; CHW: ${seq.chwReset}; staging: ${seq.staging}.` });
      const kpi = (/** @type {string} */ label, /** @type {string} */ value) => d.el('div', { class: 'cp-kpi' }, d.el('div', { class: 'cp-kpi-v', text: value }), d.el('div', { class: 'cp-kpi-l', text: label }));
      const kpis = d.el('div', { class: 'cp-kpis' },
        kpi(`Plant ${effUnit()} (as scoped)`, k.kwPerTon === null ? 'n/a' : eff(k.kwPerTon).toFixed(3)),
        kpi(`Plant ${effUnit()} (all local control)`, k.baselineKwPerTon === null ? 'n/a' : eff(k.baselineKwPerTon).toFixed(3)),
        kpi('Plant + CHW pump energy vs local control', k.savingPct === null ? 'n/a' : `${k.savingPct >= 0 ? '−' : '+'}${Math.abs(k.savingPct).toFixed(1)} %`),
        kpi('Hours with an extra chiller for flow', k.hoursStagedForFlow.toFixed(0)),
        kpi(imp() ? 'Ton-hours' : 'Cooling MWh', imp() ? Math.round(k.tonHours).toLocaleString() : (k.tonHours * KW_PER_TON / 1000).toFixed(0)));
      const plantPick = plants.length > 1 ? d.el('select', { 'aria-label': 'Plant', onchange: (/** @type {any} */ e) => { plantId = e.target.value; render(); } }, ...plants.map((/** @type {any} */ p) => d.el('option', { value: p.id, text: p.label, selected: p.id === plant.id }))) : null;
      const chPick = d.el('select', { 'aria-label': 'Chiller', onchange: (/** @type {any} */ e) => { chillerId = e.target.value; render(); } }, ...plant.chillers.map((/** @type {any} */ c) => d.el('option', { value: c.id, text: c.label, selected: c.id === ch.id })));
      const playBtn = d.el('button', { type: 'button', class: 'btn', text: play ? 'Pause' : 'Play the season', onclick: () => { if (play) stopPlay(); else startPlay(days); render(); } });
      const clock = d.el('span', { class: 'muted', text: day >= 0 ? `Through simulated day ${day + 1} of ${days}` : `All ${days} simulated days` });
      d.fill(host, d.el('div', { class: 'panel cp-panel' }, head, selection,
        d.el('div', { class: 'pc-bar' }, playBtn, clock, plantPick),
        scopeLine, banner, kpis,
        d.el('div', { class: 'tr-grid' },
          chartBox(`Plant ${effUnit()} vs load (Hartman bands)`, scatterOption(rows, plant), [simPill()], 'Plant = chillers + condenser pumps + tower fans. Bands: Hartman all-plant ratings for centrifugal plants (add 0.05 to 0.10 kW/ton for screw).'),
          chartBox('Plant kW by device and load', stackedOption(rows, plant), [simPill()], 'Mean kW per load bin. CHW pumps are shown beside the plant stack, not in plant kW/ton.'),
          d.el('div', {}, chartBox(`Part-load ${effUnit()} by condenser temperature`, partLoadOption(rows, plant, ch), [simPill(), illusPill()], 'Points: simulated operation, binned by condenser water entering temperature. Dashed: the model curve at each bin midpoint (EnergyPlus EIR form, illustrative coefficients).'), d.el('div', { class: 'pc-bar' }, chPick)),
          chartBox('Tower approach vs wet bulb', approachOption(rows, plant), [simPill()], ''),
          chartBox('Low-ΔT check', deltaTOption(rows, plant), [simPill()], 'Primary-variable plant: a chiller staged on because chilled-water flow exceeds the running chillers\u2019 design flow, not because of load.'),
          chartBox('Chilled-water plant reset (one day)', resetOption(rows, dd), [simPill()], plantIn && seq.requestAhus.length ? 'Reference chilled-water plant reset: DP first, then supply temperature, from requests of in-scope AHUs.' : 'Plant reset not active: the plant or all its AHUs are out of scope, so setpoints stay at design.'),
          chartBox('Staging map', stagingOption(rows, plant), [d.el('span', { class: 'pill pq pq-missing', text: 'Needs EnergyPlus gap fill' })], 'The map (best chiller, pump and tower combination over load and condenser temperature) needs an EnergyPlus sweep of every combination. Points show the combination the local staging ran.')),
        gapList,
        d.el('p', { class: 'hint', text: 'Field use is a separate, attended step: the dashboards read measured trends and the reset sequences run only on in-scope equipment through the supervisory core. See apps/chiller-plant/README.md.' })));
    }

    if (o.scope) o.scope.onChange(() => { if (on) render(); });
    return {
      activate() { if (on) return; on = true; Promise.resolve(o.feed.ensure()).then(() => { if (on) render(); }, () => { if (on) render(); }); },
      deactivate() { on = false; stopPlay(); },
      render,
      /** @param {number} dd simulated day to show through (-1: all), for screenshots */
      setDay(dd) { stopPlay(); day = dd; render(); },
    };
  }

  g.NfChillerPlantView = { mount };
})(globalThis);
