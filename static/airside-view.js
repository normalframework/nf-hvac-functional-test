// Airside window: the airside functional test (ahu.recirc, then vav.max_cool), drawn from the NF model. Per air
// handler: outdoor air louver and damper, return damper, mixing box, filter, coils, supply fan, supply duct, the
// risers and floor branches, and every VAV box it serves with its damper and zone. Particles move through the ducts
// at the measured airflow and take the air temperature's colour; the fan spins with its speed; damper blades stroke to
// their positions. Live checks run the same evidence functions as the report over the last minutes of values.
// Nothing is laid out per site and nothing here writes. Browser global NfftAirsideView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const POLL_MS = 10000;
  const STEPS = ['ahu.recirc', 'vav.max_cool'];
  const norm = (/** @type {string} */ id) => String(id || '').toLowerCase().replace(/_/g, '-').replace(/^nfft-sim-/, '');

  /**
   * @param {{ api: any, host: HTMLElement, feed: any, compact?: boolean, status: () => any, preview: () => any, units: () => 'si'|'imperial' }} o
   */
  function mount(o) {
    const compact = Boolean(o.compact);
    const d = g.NfftDom;
    const OV = g.NfftOverviewModel;
    const FA = g.NfftFlowAnim;
    const E = g.NfftEvidence;
    let on = false;
    /** @type {any} */
    let timer = null;
    /** @type {any} */
    let anim = null;
    /** @type {{ t: number, v: Record<string, number|null> }[]} */
    const buffer = [];
    let pick = 'ahu.recirc';
    let lastErr = '';

    const val = (/** @type {any} */ card, /** @type {string} */ k) => {
      const r = OV.byKey(card)[k];
      return r && r.value !== null && r.value !== undefined ? r.value : null;
    };
    const fmt = (/** @type {any} */ card, /** @type {string} */ k) => {
      const r = OV.byKey(card)[k];
      return r ? OV.format(r.q, r.value, o.units()) : '—';
    };

    /** The running step when it is an airside step. */
    function running() {
      const st = o.status() || {};
      const steps = st.steps || [];
      const cur = st.step_index >= 0 && steps[st.step_index] ? steps[st.step_index].step_id : '';
      const active = ['PRECHECK', 'BASELINE', 'STEP', 'RELEASING', 'RECOVERY'].includes(st.state);
      return { st, cur: STEPS.includes(cur) ? cur : '', active: active && steps.some((/** @type {any} */ s) => STEPS.includes(s.step_id)) };
    }

    /** What the preview says each airside step touches. */
    function touched(/** @type {string} */ stepId) {
      const steps = ((o.preview() || {}).steps || []);
      const step = steps.find((/** @type {any} */ s) => s.step_id === stepId);
      const ids = new Set(((step && step.writes) || []).map((/** @type {any} */ w) => norm(w.equipment_id)));
      for (const b of (step && step.boxes) || []) if (b.strategy) ids.add(norm(b.equipment_id));
      /** @type {Map<string, string>} */
      const strat = new Map();
      const vav = steps.find((/** @type {any} */ s) => s.step_id === 'vav.max_cool');
      for (const b of (vav && vav.boxes) || []) strat.set(norm(b.equipment_id), b.strategy || 'unsupported');
      return { ids, strat };
    }

    /** One sample row in the evidence key shape (equipment:role, SI). @param {any} m */
    function snapshot(m) {
      /** @type {Record<string, number|null>} */
      const v = {};
      for (const a of m.ahus) {
        const k = norm(a.id);
        v[`${k}:return_air_temperature`] = val(a, 'rat');
        v[`${k}:mixed_air_temperature`] = val(a, 'mat');
        v[`${k}:discharge_air_temperature`] = val(a, 'sat');
        v[`${k}:outdoor_air_intake_damper_position`] = val(a, 'oaDamper');
        v[`${k}:discharge_air_static_pressure`] = val(a, 'static');
        v[`${k}:discharge_air_static_pressure_setpoint`] = val(a, 'staticSp');
        v[`${k}:supply_fan_speed_feedback`] = val(a, 'fan');
      }
      for (const b of m.vavs) {
        const k = norm(b.id);
        v[`${k}:discharge_air_volume_flow_rate`] = val(b, 'flow');
        v[`${k}:discharge_air_volume_flow_rate_maximum`] = val(b, 'flowMax');
      }
      return { t: Date.now(), v };
    }

    /** Live checks for one step on one air handler, over the last three minutes of samples. */
    function liveChecks(/** @type {any} */ m, /** @type {any} */ ahu, /** @type {string} */ stepId) {
      const rows = buffer.filter((r) => r.t >= Date.now() - 3 * 60000);
      const a = norm(ahu.id);
      if (stepId === 'ahu.recirc') return { checks: E.recircChecks(rows, a), extra: null };
      const t = touched('vav.max_cool');
      const boxes = (m.servedBy[ahu.id] || []).map((/** @type {any} */ b) => ({ id: norm(b.id), strategy: t.strat.get(norm(b.id)) || 'unsupported', ok: t.strat.has(norm(b.id)) && t.strat.get(norm(b.id)) !== 'unsupported' }));
      const r = E.maxCoolChecks(rows, { ahu: a, boxes });
      return { checks: r.checks, extra: r };
    }

    function render() {
      const host = o.host;
      if (!host) return;
      const m = o.feed.model();
      if (!m) {
        d.fill(host, d.el('div', { class: 'panel' }, d.el('p', { class: 'muted', text: lastErr || 'Reading the NF model…' })));
        return;
      }
      if (anim) anim.stop();
      anim = FA.engine();
      const s = d.svg;
      const K = g.NfftSchem;
      const run = running();
      const stepNow = run.active ? run.cur : '';
      const tc = touched(stepNow);
      const blocks = [];
      for (const ahu of m.ahus.length ? m.ahus : []) {
        const served = m.servedBy[ahu.id] || [];
        /** @type {Record<string, any[]>} */
        const floors = {};
        for (const b of served) (floors[b.floor || '—'] = floors[b.floor || '—'] || []).push(b);
        const floorIds = Object.keys(floors).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const maxN = Math.max(1, ...floorIds.map((f) => floors[f].length));
        // Grid: 10 px. Box pitch is 40 or 60 so every box centre is on the grid.
        const x0 = 480;
        const pitch = maxN * 60 <= 740 ? 60 : 40;
        const W = Math.max(1240, x0 + maxN * pitch + 80);
        const xRet = W - 30; // return riser
        const xSup = 420; // supply riser
        const yRet = 40; // return duct, above the unit
        const yS = 130; // supply centreline through the unit
        const fy0 = 300;
        const rowH = 160;
        const lastFy = fy0 + Math.max(0, floorIds.length - 1) * rowH;
        const H = Math.max(280, lastFy + 140);
        const kit = K.create(s);
        const kids = [];
        const flowsKids = s('g', { class: 'fa-flows' });
        /** @type {{ key: string, d: string, frac: number, color: string, r: number }[]} */
        const guides = [];
        /** @param {string} key @param {'trunk'|'branch'|'stub'} size @param {[number, number][]} pts @param {number} frac @param {string} color */
        const duct = (key, size, pts, frac, color) => {
          const dd = kit.pipe('duct', size, pts);
          guides.push({ key: `${ahu.id}:${key}`, d: dd, frac, color, r: size === 'trunk' ? 3 : size === 'branch' ? 2.6 : 2.2 });
        };
        const testing = run.active && (tc.ids.has(norm(ahu.id)) || stepNow === 'vav.max_cool');
        const fanOn = val(ahu, 'fanStatus') === null ? (val(ahu, 'fan') || 0) > 1 : (val(ahu, 'fanStatus') || 0) >= 0.5;
        const sumFlow = served.reduce((t, b) => t + (val(b, 'flow') || 0), 0);
        const sumMax = served.reduce((t, b) => t + (val(b, 'flowMax') || 0), 0) || 1;
        const supplyFrac = fanOn ? sumFlow / sumMax : 0;
        const oaPos = val(ahu, 'oaDamper');
        const raPos = val(ahu, 'raDamper') !== null ? val(ahu, 'raDamper') : oaPos === null ? null : 100 - oaPos;
        const oaFrac = oaPos === null || raPos === null ? 0.2 : (oaPos + raPos > 0 ? oaPos / (oaPos + raPos) : 0);
        const tOA = val(ahu, 'oat'); const tRA = val(ahu, 'rat'); const tMA = val(ahu, 'mat'); const tSA = val(ahu, 'sat');
        const hot = (/** @type {string} */ id) => stepNow === id;
        const pctText = (/** @type {number|null} */ v) => (v === null ? '—' : `${Math.round(v)}%`);

        // Equipment: ports sit on grid points, the ducts below end exactly on them.
        const oaD = K.damper(s, 80, yS, oaPos, false);
        const raD = K.damper(s, 120, 70, raPos, true);
        const clg = val(ahu, 'cooling'); const htg = val(ahu, 'heating');
        const fanSpd = val(ahu, 'fan');
        const rot = s('g', { class: 'fa-rotor' }, ...[0, 90, 180, 270].map((a) => s('path', { d: 'M 340 130 q 4 -14 0 -18 q -7 4 0 18 z', transform: `rotate(${a} 340 130)` })));

        // Ducts, in the direction the air moves. OA: louver -> OA damper -> mixing tee.
        duct('oa1', 'trunk', [[40, yS], [70, yS]], supplyFrac * oaFrac, FA.tempColor(tOA));
        duct('oa2', 'trunk', [[90, yS], [120, yS]], supplyFrac * oaFrac, FA.tempColor(tOA));
        // Mixed air through filter, coils and fan.
        const ma = FA.tempColor(tMA);
        duct('ma1', 'trunk', [[120, yS], [160, yS]], supplyFrac, ma);
        duct('ma2', 'trunk', [[180, yS], [210, yS]], supplyFrac, ma);
        duct('ma3', 'trunk', [[230, yS], [260, yS]], supplyFrac, ma);
        duct('ma4', 'trunk', [[280, yS], [320, yS]], supplyFrac, ma);
        // Supply: fan -> riser (down the building).
        const sa = FA.tempColor(tSA);
        duct('sa', 'trunk', [[360, yS], [xSup, yS], [xSup, lastFy]], supplyFrac, sa);
        // Return: riser up, along the top, down through the RA damper into the mixing tee.
        const ra = FA.tempColor(tRA);
        duct('ra1', 'trunk', [[xRet, lastFy + 110], [xRet, yRet], [120, yRet], [120, 60]], supplyFrac * (1 - oaFrac), ra);
        duct('ra2', 'trunk', [[120, 80], [120, yS]], supplyFrac * (1 - oaFrac), ra);
        kit.tee(120, yS, 'duct');

        // Unit casing and equipment icons.
        kids.push(s('text', { x: 20, y: 24, class: 'fa-title', text: `${ahu.label}${ahu.stale ? ' · values stale' : ''}`, 'text-anchor': 'start' }));
        kids.push(s('rect', { x: 50, y: 90, width: 340, height: 90, rx: 8, class: `fa-unit${testing ? ' fa-test' : ''}` }));
        kids.push(s('rect', { x: 20, y: 110, width: 20, height: 40, class: 'fa-louver-box' }), ...[0, 1, 2, 3].map((i) => s('line', { x1: 20, y1: 118 + i * 8, x2: 40, y2: 118 + i * 8, class: 'fa-louver' })));
        kids.push(K.label(s, 30, 168, 'OA'), oaD.el, K.label(s, 80, 168, `OA ${pctText(oaPos)}`));
        kids.push(raD.el, K.label(s, 150, 74, `RA ${pctText(raPos)}`, '', 'start'));
        kids.push(s('rect', { x: 160, y: 110, width: 20, height: 40, class: 'fa-filter' }), ...[0, 1, 2].map((i) => s('line', { x1: 164 + i * 6, y1: 114, x2: 164 + i * 6, y2: 146, class: 'fa-filter-line' })), K.label(s, 170, 168, 'filter'));
        kids.push(s('rect', { x: 210, y: 110, width: 20, height: 40, class: 'fa-coil cool', 'fill-opacity': String(0.15 + 0.75 * Math.min(1, (clg || 0) / 100)) }), K.label(s, 220, 168, `CC ${pctText(clg)}`));
        kids.push(s('rect', { x: 260, y: 110, width: 20, height: 40, class: 'fa-coil heat', 'fill-opacity': String(0.15 + 0.75 * Math.min(1, (htg || 0) / 100)) }), K.label(s, 270, 168, `HC ${pctText(htg)}`));
        kids.push(s('circle', { cx: 340, cy: 130, r: 20, class: `fa-fan${fanOn ? ' on' : ''}` }), rot, K.label(s, 340, 168, `SF ${pctText(fanSpd)}${fanOn ? '' : ' off'}`));
        // Reading chips: under the unit, and beside the supply riser; none sits on a line.
        kids.push(K.badge(s, 60, 220, 'OAT', fmt(ahu, 'oat')), K.badge(s, 160, 220, 'MAT', fmt(ahu, 'mat'), hot('ahu.recirc')),
          K.badge(s, 300, 70, 'RAT', fmt(ahu, 'rat'), hot('ahu.recirc')),
          K.badge(s, 500, 130, 'DAT', fmt(ahu, 'sat'), hot('ahu.recirc')), K.badge(s, 600, 130, 'STATIC', fmt(ahu, 'static'), hot('vav.max_cool')),
          K.badge(s, 700, 130, 'SP', fmt(ahu, 'staticSp')), K.badge(s, 800, 130, 'FLOW', OV.format('flow', fanOn ? sumFlow : 0, o.units()), hot('vav.max_cool')));

        // Floors: a supply branch off the riser, boxes hanging under it, a return branch into the return riser.
        floorIds.forEach((f, fi) => {
          const fy = fy0 + fi * rowH;
          const list = floors[f];
          const xs = list.map((_, i) => x0 + pitch * i + pitch / 2);
          const fFlow = list.reduce((t, b) => t + (val(b, 'flow') || 0), 0);
          const fMax = list.reduce((t, b) => t + (val(b, 'flowMax') || 0), 0) || 1;
          const fr = fanOn ? Math.min(1.2, fFlow / fMax) : 0;
          kids.push(s('text', { x: 20, y: fy + 4, class: 'fa-floor', text: `Floor ${f}`, 'text-anchor': 'start' }), K.label(s, 20, fy + 24, `${list.length} boxes · ${OV.format('flow', fFlow, o.units())}`, '', 'start'));
          duct(`f${f}`, 'branch', [[xSup, fy], [xs[xs.length - 1], fy]], fr * 0.9, sa);
          duct(`r${f}`, 'branch', [[xs[0], fy + 110], [xRet, fy + 110]], fr * 0.7, ra);
          if (fi < floorIds.length - 1) kit.tee(xSup, fy, 'duct');
          if (fi < floorIds.length - 1) kit.tee(xRet, fy + 110, 'duct');
          list.forEach((b, i) => {
            const cx = xs[i];
            const flow = val(b, 'flow'); const max = val(b, 'flowMax');
            const frac = fanOn && flow !== null && max ? Math.min(1.2, flow / max) : 0;
            const under = run.active && stepNow === 'vav.max_cool' && tc.ids.has(norm(b.id));
            const strat = tc.strat.get(norm(b.id));
            const skip = strat === 'unsupported' && stepNow === 'vav.max_cool';
            const dpos = val(b, 'damper');
            const bd = K.damper(s, cx, fy + 40, dpos, true, { n: 1, len: 18, across: 30 });
            const rh = val(b, 'reheat');
            const tw = pitch - 10;
            duct(`${b.id}:in`, 'stub', [[cx, fy], [cx, fy + 30]], frac, sa);
            duct(`${b.id}:out`, 'stub', [[cx, fy + 50], [cx, fy + 60]], frac, FA.tempColor(val(b, 'dat') !== null ? val(b, 'dat') : tSA));
            duct(`${b.id}:ret`, 'stub', [[cx, fy + 90], [cx, fy + 110]], frac * 0.8, ra);
            kit.tee(cx, fy, 'duct'); kit.tee(cx, fy + 110, 'duct');
            kids.push(s('rect', { x: cx - 15, y: fy + 30, width: 30, height: 20, rx: 3, class: `fa-box${under ? ' fa-test' : ''}${skip ? ' fa-skip' : ''}` }), bd.el);
            if (rh !== null && rh > 0) kids.push(s('rect', { x: cx + 9, y: fy + 32, width: 5, height: 5, class: 'fa-rh', 'fill-opacity': String(0.3 + 0.7 * Math.min(1, rh / 100)) }));
            kids.push(s('rect', { x: cx - tw / 2, y: fy + 60, width: tw, height: 30, rx: 4, class: `fa-zone ${OV.zoneState(b)}` }),
              s('rect', { x: cx - tw / 2 + 3, y: fy + 63, width: Math.max(0, Math.min(1, frac)) * (tw - 6), height: 3, class: `fa-bar${frac >= 0.9 ? ' full' : ''}` }),
              s('text', { x: cx, y: fy + 79, 'text-anchor': 'middle', class: 'fa-zone-t', text: fmt(b, 'zat').replace(' °C', '°').replace(' °F', '°') }),
              s('text', { x: cx, y: fy + 88, 'text-anchor': 'middle', class: 'fa-zone-id', text: norm(b.id).replace(/^vav-/, '') }, s('title', { text: `${b.label}: ${fmt(b, 'flow')} of ${fmt(b, 'flowMax')} · damper ${fmt(b, 'damper')}${strat ? ` · max-cool strategy ${strat}` : ''}` })));
            bd.blades.forEach(([el, bx, by], k) => anim.blade(`${b.id}:d${k}`, el, bx, by, bd.target));
          });
        });
        oaD.blades.forEach(([el, x, y], k) => anim.blade(`${ahu.id}:oa${k}`, el, x, y, oaD.target));
        raD.blades.forEach(([el, x, y], k) => anim.blade(`${ahu.id}:ra${k}`, el, x, y, raD.target));
        const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fa-svg', role: 'img', 'aria-label': `${ahu.label} airside schematic` }, ...kit.pipeLayers(), ...kids, flowsKids);
        // Particle guides: invisible copies of each duct centreline in the same SVG.
        const gs = guides.map((gd) => {
          const el = /** @type {SVGPathElement} */ (/** @type {unknown} */ (s('path', { d: gd.d, class: 'fa-guide' })));
          svg.appendChild(el);
          return { ...gd, el };
        });
        blocks.push({ ahu, svg, guides: gs, flowsKids, rot, fanOn, fanSpd, H });
      }
      const sel = run.active && run.cur ? run.cur : pick;
      const side = d.el('div', { class: 'fa-side' });
      const ahu0 = m.ahus[0];
      if (!compact && ahu0) {
        const live = liveChecks(m, ahu0, sel);
        d.fill(side,
          d.el('div', { class: 'fa-steps' },
            ...STEPS.map((id) => d.el('button', { type: 'button', class: `fa-step${sel === id ? ' on' : ''}${run.active && run.cur === id ? ' live' : ''}`, text: `${STEPS.indexOf(id) + 1}. ${id}${run.active && run.cur === id ? ' · running' : ''}`, onclick: () => { pick = id; render(); } }))),
          d.el('p', { class: 'hint', text: run.active && run.cur ? `Live: ${run.st.state} on ${run.cur}. Checks over the last 3 minutes of values.` : `No airside step running. Checks show what the ${sel} report would say about the current values.` }),
          d.el('ul', { class: 'fa-checks' }, ...live.checks.map((/** @type {any} */ c) => d.el('li', { class: c.status }, d.el('b', { text: c.status === 'no_data' ? 'NO DATA' : c.status.toUpperCase() }), d.el('span', { text: ` ${c.label}` }), d.el('div', { class: 'muted', text: c.detail })))),
          live.extra && live.extra.strategies ? d.el('div', { class: 'sm-strats' }, ...Object.entries(live.extra.strategies).map(([k, n]) => d.el('span', { class: `pill ${k === 'unsupported' ? 'op-warn' : 'ok'}`, text: `${n} × ${k}` }))) : null,
          d.el('div', { class: 'fa-legend' }, d.el('span', {}, d.el('i', { class: 'lg-cool' }), 'cold air'), d.el('span', {}, d.el('i', { class: 'lg-ok' }), 'neutral'), d.el('span', {}, d.el('i', { class: 'lg-warm' }), 'warm air'), d.el('span', {}, d.el('i', { class: 'lg-amber' }), 'under test')));
      }
      const stage = d.el('div', { class: 'fa-stage' }, ...blocks.map((b) => b.svg));
      d.fill(host, d.el('div', { class: compact ? 'fa-embed' : 'panel' },
        compact ? d.el('h3', { class: 'fa-embed-h', text: 'Airside' }) : d.el('h2', {}, 'Airside', d.el('span', { class: 'hint', text: `test 1 of 2 (test and balance order: airside first, then waterside) · ${m.ahus.length} air handler${m.ahus.length === 1 ? '' : 's'} · ${m.vavs.length} boxes · particles at measured airflow, coloured by air temperature · read only` })),
        m.ahus.length ? d.el('div', { class: compact ? 'fa-wrap solo' : 'fa-wrap' }, stage, side) : d.el('p', { class: 'muted', text: 'No air handler in this model (equipment with the ahu marker).' })));
      // Particles need the SVG attached to measure paths.
      for (const b of blocks) {
        for (const gd of b.guides) anim.stream(gd.key, gd.el, b.flowsKids, { frac: gd.frac, color: gd.color, r: gd.r });
        anim.rotor(`${b.ahu.id}:fan`, b.rot, 340, 130, b.fanOn ? Math.max(0.15, (b.fanSpd || 0) / 100) * 1.6 : 0);
      }
      anim.start();
    }

    async function tick() {
      try {
        await o.feed.ensure();
        const m = o.feed.model();
        if (m) {
          buffer.push(snapshot(m));
          while (buffer.length && buffer[0].t < Date.now() - 15 * 60000) buffer.shift();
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
      deactivate() { on = false; if (timer) clearTimeout(timer); timer = null; if (anim) anim.stop(); },
      render,
      counts: () => (anim ? anim.counts() : null),
    };
  }

  g.NfftAirsideView = { mount, STEPS };
})(globalThis);
