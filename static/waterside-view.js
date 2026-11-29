// Waterside window: the waterside functional test (hw.pump_dp, hw.reheat_max, hw.boiler_enable), run after the
// airside test as in test and balance. Drawn from the NF model: boiler with its flame, the system pump, supply and
// return mains, the differential pressure sensor, the bypass, and every reheat coil the plant serves with its valve,
// floor by floor; a floor with more than OV.GROUP_AT coils is drawn as its zone groups (mean valve, a status chip per
// coil) and opens one group, or the whole floor, on a click. Particles move through the pipes at the measured water flow and take the water temperature's colour;
// the pump impeller spins with its speed; each valve stem strokes to its position. Live checks run the same evidence
// functions as the waterside report. Nothing is laid out per site and nothing here writes. Browser global
// NfftWatersideView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const POLL_MS = 10000;
  const STEPS = ['hw.pump_dp', 'hw.reheat_max', 'hw.boiler_enable'];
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
    let pick = 'hw.pump_dp';
    let lastErr = '';
    /** Open terminal group: `${plant}|${floor}|${group}`, or `${plant}|${floor}|*`; '' keeps every floor grouped. */
    let openKey = '';
    const NODE_W = 220;

    const val = (/** @type {any} */ card, /** @type {string} */ k) => {
      const r = card ? OV.byKey(card)[k] : null;
      return r && r.value !== null && r.value !== undefined ? r.value : null;
    };
    const fmt = (/** @type {any} */ card, /** @type {string} */ k) => {
      const r = card ? OV.byKey(card)[k] : null;
      return r ? OV.format(r.q, r.value, o.units()) : '—';
    };

    function running() {
      const st = o.status() || {};
      const steps = st.steps || [];
      const cur = st.step_index >= 0 && steps[st.step_index] ? steps[st.step_index].step_id : '';
      const active = ['PRECHECK', 'BASELINE', 'STEP', 'RELEASING', 'RECOVERY'].includes(st.state);
      return { st, cur: STEPS.includes(cur) ? cur : '', active: active && steps.some((/** @type {any} */ s) => STEPS.includes(s.step_id)) };
    }

    /** Boxes a plant serves: every box with a reheat output when the model has one plant. @param {any} m @param {any} plant */
    function servedBy(m, plant) {
      const boxes = m.vavs.filter((/** @type {any} */ b) => OV.byKey(b).reheat);
      return m.plants.length === 1 ? boxes : boxes.filter((/** @type {any} */ b) => String(b.hwRef || '') === plant.id);
    }

    /** Per-box reheat binding from the waterside preview. */
    function strategies() {
      const steps = ((o.preview() || {}).steps || []);
      const rh = steps.find((/** @type {any} */ s) => s.step_id === 'hw.reheat_max');
      /** @type {Map<string, string>} */
      const out = new Map();
      for (const b of (rh && rh.boxes) || []) out.set(norm(b.equipment_id), b.strategy || 'unsupported');
      return out;
    }

    function snapshot(/** @type {any} */ m) {
      /** @type {Record<string, number|null>} */
      const v = {};
      for (const p of m.plants) {
        const k = norm(p.id);
        v[`${k}:supply_hot_water_temperature`] = val(p, 'hws');
        v[`${k}:supply_hot_water_temperature_setpoint`] = val(p, 'hwsSp');
        v[`${k}:return_hot_water_temperature`] = val(p, 'hwr');
        v[`${k}:hot_water_differential_pressure`] = val(p, 'dp');
        v[`${k}:hot_water_differential_pressure_setpoint`] = val(p, 'dpSp');
        v[`${k}:hot_water_pump_speed`] = val(p, 'pump');
        v[`${k}:pump_operating_status`] = val(p, 'pumpStatus');
        v[`${k}:hot_water_flow`] = val(p, 'flow');
        v[`${k}:boiler_operating_status`] = val(p, 'boilerStatus');
        v[`${k}:boiler_firing_rate`] = val(p, 'boiler');
      }
      for (const a of m.ahus) v[`${norm(a.id)}:discharge_air_temperature`] = val(a, 'sat');
      for (const b of m.vavs) v[`${norm(b.id)}:discharge_air_temperature`] = val(b, 'dat');
      return { t: Date.now(), v };
    }

    function liveChecks(/** @type {any} */ m, /** @type {any} */ plant, /** @type {string} */ stepId) {
      const rows = buffer.filter((r) => r.t >= Date.now() - 3 * 60000);
      const st = strategies();
      const boxes = servedBy(m, plant).map((/** @type {any} */ b) => ({ id: norm(b.id), strategy: st.has(norm(b.id)) ? (st.get(norm(b.id)) === 'unsupported' ? null : st.get(norm(b.id))) : 'reheat_valve' }));
      return E.waterChecks(stepId, rows, { plant: norm(plant.id), ahu: m.ahus[0] ? norm(m.ahus[0].id) : null, boxes, curve: plant.design && plant.design.flowLs ? { designFlowLs: plant.design.flowLs, designHeadKpa: plant.design.headKpa } : null });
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
      const strat = strategies();
      const blocks = [];
      for (const plant of m.plants) {
        const served = servedBy(m, plant);
        /** @type {Record<string, any[]>} */
        const floors = {};
        for (const b of served) (floors[b.floor || '—'] = floors[b.floor || '—'] || []).push(b);
        const floorIds = Object.keys(floors).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const rows = floorIds.map((f) => {
          const list = floors[f];
          const grouped = list.length > OV.GROUP_AT;
          const groups = grouped ? OV.terminalGroups(list) : [{ key: '*', label: '', boxes: list }];
          const isOpen = (/** @type {string} */ k) => !grouped || openKey === `${plant.id}|${f}|*` || openKey === `${plant.id}|${f}|${k}`;
          return { f, list, grouped, groups, isOpen, nOpen: groups.filter((gr) => isOpen(gr.key)).reduce((t, gr) => t + gr.boxes.length, 0) };
        });
        const maxN = Math.max(1, ...rows.map((r) => r.nOpen));
        // Grid: 10 px. Pitch 40 or 60 and a 220 wide closed group keep every coil centre on the grid.
        const x0 = 520;
        const pitch = maxN * 60 <= 640 ? 60 : 40;
        const lay = rows.map((r) => K.groupRow(r.groups, r.isOpen, x0, pitch, NODE_W));
        const xSup = Math.max(x0, ...lay.map((l) => l.end)) + 40; // supply riser, right of the coils
        const xRet = 460; // return riser, left of the coils
        const W = Math.max(1240, xSup + 60);
        const yS = 120; const yR = 240;
        const fy0 = 360; const rowH = 150;
        const lastFy = fy0 + Math.max(0, floorIds.length - 1) * rowH;
        const H = Math.max(340, lastFy + 140);
        const kit = K.create(s);
        const kids = [];
        const dots = s('g', { class: 'fa-flows' });
        /** @type {{ key: string, d: string, frac: number, color: string, r: number }[]} */
        const guides = [];
        const hws = val(plant, 'hws'); const hwr = val(plant, 'hwr');
        const flow = val(plant, 'flow');
        const design = plant.design && plant.design.flowLs ? plant.design.flowLs : null;
        const pumpOn = val(plant, 'pumpStatus') === null ? (val(plant, 'pump') || 0) > 1 : (val(plant, 'pumpStatus') || 0) >= 0.5;
        const mainFrac = pumpOn ? (flow !== null && design ? Math.min(1.2, flow / design) : 0.5) : 0;
        const fire = val(plant, 'boiler');
        const blrOn = val(plant, 'boilerStatus') === null ? (fire || 0) > 0 : (val(plant, 'boilerStatus') || 0) >= 0.5;
        const pumpSpd = val(plant, 'pump');
        const testing = (/** @type {string} */ id) => run.active && stepNow === id;
        const cS = FA.waterColor(hws); const cR = FA.waterColor(hwr);
        /** @param {string} key @param {'hws'|'hwr'} kind @param {'trunk'|'branch'|'stub'} size @param {[number, number][]} pts @param {number} frac */
        const pipe = (key, kind, size, pts, frac) => {
          const dd = kit.pipe(kind, size, pts);
          guides.push({ key: `${plant.id}:${key}`, d: dd, frac, color: kind === 'hws' ? cS : cR, r: size === 'trunk' ? 2.6 : size === 'branch' ? 2.2 : 1.8 });
        };
        const pct = (/** @type {number|null} */ v) => (v === null ? '—' : `${Math.round(v)}%`);
        const bypassOpen = 30;

        // Mains. Supply: boiler -> isolation valve -> pump -> isolation valve -> supply riser. Return mirrors it.
        const vB1 = K.valve(s, 130, yS, 100, false, 'static');
        const vB2 = K.valve(s, 230, yS, 100, false, 'static');
        const vR1 = K.valve(s, 130, yR, 100, false, 'static');
        const vBy = K.valve(s, 320, 180, bypassOpen, true, 'bypass');
        pipe('s1', 'hws', 'trunk', [[100, yS], [120, yS]], mainFrac);
        pipe('s2', 'hws', 'trunk', [[140, yS], [160, yS]], mainFrac);
        pipe('s3', 'hws', 'trunk', [[200, yS], [220, yS]], mainFrac);
        pipe('s4', 'hws', 'trunk', [[240, yS], [xSup, yS], [xSup, lastFy]], mainFrac);
        pipe('r1', 'hwr', 'trunk', [[xRet, lastFy + 80], [xRet, yR], [140, yR]], mainFrac);
        pipe('r2', 'hwr', 'trunk', [[120, yR], [100, yR]], mainFrac);
        // Bypass: from the supply main down through its valve into the return main.
        pipe('by1', 'hws', 'branch', [[320, yS], [320, 170]], pumpOn ? 0.15 : 0);
        pipe('by2', 'hwr', 'branch', [[320, 190], [320, yR]], pumpOn ? 0.15 : 0);
        kit.tee(320, yS, 'hws'); kit.tee(320, yR, 'hwr');
        // Differential pressure sensor between the mains: two dashed impulse lines, not pipes.
        kids.push(s('path', { d: `M 400 ${yS} V 168`, class: 'fa-sense' }), s('path', { d: `M 400 ${yR} V 192`, class: 'fa-sense' }),
          s('circle', { cx: 400, cy: 180, r: 12, class: `fa-dp-sensor${testing('hw.pump_dp') || testing('hw.reheat_max') ? ' fa-test' : ''}` }), K.label(s, 400, 184, 'DP', 'fa-dp-t'));
        kit.tee(400, yS, 'hws'); kit.tee(400, yR, 'hwr');

        // Boiler.
        kids.push(s('text', { x: 20, y: 24, class: 'fa-title', text: `${plant.label}${plant.stale ? ' · values stale' : ''}`, 'text-anchor': 'start' }));
        kids.push(s('rect', { x: 20, y: 90, width: 80, height: 180, rx: 8, class: `fa-boiler${blrOn ? ' on' : ''}${testing('hw.boiler_enable') ? ' fa-test' : ''}` }),
          K.label(s, 60, 108, 'BOILER'), K.label(s, 60, 126, `${blrOn ? 'on' : 'off'}${val(plant, 'boilerEn') === null ? '' : ` · en ${val(plant, 'boilerEn') >= 0.5 ? 'on' : 'off'}`}`),
          s('path', { d: 'M 60 225 C 40 210 48 185 60 160 C 72 185 80 210 60 225 Z', class: 'fa-flame', 'fill-opacity': String(blrOn ? 0.3 + 0.7 * Math.min(1, (fire || 0) / 100) : 0.08) }),
          K.label(s, 60, 256, `fire ${pct(fire)}`));
        // Pump.
        const imp = s('g', { class: 'fa-impeller' }, ...[0, 120, 240].map((a) => s('path', { d: 'M 180 120 q 8 -3 10 -12', transform: `rotate(${a} 180 120)` })));
        kids.push(s('circle', { cx: 180, cy: 120, r: 20, class: `fa-pump${pumpOn ? ' on' : ''}${testing('hw.pump_dp') ? ' fa-test' : ''}` }), imp,
          K.label(s, 180, 158, `P-1 ${pct(pumpSpd)}${pumpOn ? '' : ' off'}`));
        kids.push(vB1.el, vB2.el, vR1.el, vBy.el, K.label(s, 338, 184, 'bypass', '', 'start'));
        kids.push(K.label(s, 130, 150, 'iso'), K.label(s, 230, 150, 'iso'), K.label(s, 130, 270, 'iso'));
        // Reading chips: above the supply main and below the return main, clear of every line.
        kids.push(K.badge(s, 260, 70, 'HWS', fmt(plant, 'hws'), testing('hw.boiler_enable')), K.badge(s, 360, 70, 'HWS SP', fmt(plant, 'hwsSp')),
          K.badge(s, 460, 70, 'FLOW', fmt(plant, 'flow'), testing('hw.reheat_max')), K.badge(s, 260, 290, 'HWR', fmt(plant, 'hwr'), testing('hw.reheat_max')),
          K.badge(s, 500, 180, 'DP', fmt(plant, 'dp'), testing('hw.pump_dp') || testing('hw.reheat_max')), K.badge(s, 600, 180, 'DP SP', fmt(plant, 'dpSp')));

        // Floors: a supply branch off the supply riser, one valve and coil per box (or per closed zone group), a return
        // branch into the return riser.
        /** One reheat coil in full: valve, coil, zone tile with the valve position. @param {any} b @param {number} cx @param {number} fy */
        const drawCoil = (b, cx, fy) => {
          const pos = val(b, 'reheat');
          const frac = pumpOn && pos !== null ? pos / 100 : 0;
          const id = norm(b.id);
          const st = strat.get(id);
          const under = testing('hw.reheat_max') && st && st !== 'unsupported';
          const v = K.valve(s, cx, fy + 30, pos, true, under ? 'fa-test' : '');
          const dat = val(b, 'dat');
          const tw = pitch - 10;
          const mid = hws !== null && hwr !== null ? (hws + hwr) / 2 : hws;
          pipe(`${b.id}:dn`, 'hws', 'stub', [[cx, fy], [cx, fy + 20]], frac);
          pipe(`${b.id}:up`, 'hwr', 'stub', [[cx, fy + 70], [cx, fy + 80]], frac);
          kit.tee(cx, fy, 'hws'); kit.tee(cx, fy + 80, 'hwr');
          const last = guides[guides.length - 1];
          last.color = FA.waterColor(dat !== null && frac > 0 ? Math.min(mid || 40, 20 + dat) : mid);
          kids.push(v.el,
            s('rect', { x: cx - 8, y: fy + 40, width: 16, height: 30, rx: 2, class: 'fa-hcoil-box' }),
            s('rect', { x: cx - 8, y: fy + 40, width: 16, height: 30, rx: 2, class: 'fa-hcoil-fill', 'fill-opacity': String(0.1 + 0.8 * Math.min(1, frac)) }),
            ...[0, 1, 2].map((k) => s('line', { x1: cx - 8, y1: fy + 48 + k * 7, x2: cx + 8, y2: fy + 48 + k * 7, class: 'fa-hcoil' })),
            s('rect', { x: cx - tw / 2, y: fy + 90, width: tw, height: 30, rx: 4, class: `fa-zone ${OV.zoneState(b)}${st === 'reheat_valve_fallback_tags' ? ' fa-fallback' : ''}` }),
            s('text', { x: cx, y: fy + 105, 'text-anchor': 'middle', class: 'fa-zone-t', text: pos === null ? '—' : `${Math.round(pos)}%` }),
            s('text', { x: cx, y: fy + 115, 'text-anchor': 'middle', class: 'fa-zone-id', text: id.replace(/^vav-/, '') }, s('title', { text: `${b.label}: reheat valve ${fmt(b, 'reheat')} · discharge ${fmt(b, 'dat')} · zone ${fmt(b, 'zat')}${st ? ` · bound as ${st}` : ''}` })));
          anim.blade(`${b.id}:v`, v.disc, cx, fy + 30, v.target);
        };
        /** One closed zone group: one valve at the group's mean position, one coil, and a card with a chip per coil. @param {any} slot @param {string} f @param {number} fy */
        const drawGroup = (slot, f, fy) => {
          const gb = slot.boxes;
          const ps = gb.map((/** @type {any} */ b) => val(b, 'reheat')).filter((/** @type {any} */ v) => v !== null);
          const pos = ps.length ? ps.reduce((/** @type {number} */ t, /** @type {number} */ v) => t + v, 0) / ps.length : null;
          const frac = pumpOn && pos !== null ? pos / 100 : 0;
          const underOf = (/** @type {any} */ b) => { const st = strat.get(norm(b.id)); return Boolean(testing('hw.reheat_max') && st && st !== 'unsupported'); };
          const under = gb.filter(underOf).length;
          const fallback = gb.filter((/** @type {any} */ b) => strat.get(norm(b.id)) === 'reheat_valve_fallback_tags').length;
          const cx = slot.cx; const x = slot.x + 10; const w = slot.w - 20;
          const v = K.valve(s, cx, fy + 30, pos, true, under ? 'fa-test' : '');
          pipe(`g${f}-${slot.key}:dn`, 'hws', 'stub', [[cx, fy], [cx, fy + 20]], frac);
          pipe(`g${f}-${slot.key}:up`, 'hwr', 'stub', [[cx, fy + 70], [cx, fy + 80]], frac);
          kit.tee(cx, fy, 'hws'); kit.tee(cx, fy + 80, 'hwr');
          const status = under ? `${under} under test` : `${Math.round((pos || 0))}% open`;
          kids.push(v.el,
            s('rect', { x: cx - 8, y: fy + 40, width: 16, height: 30, rx: 2, class: 'fa-hcoil-box' }),
            s('rect', { x: cx - 8, y: fy + 40, width: 16, height: 30, rx: 2, class: 'fa-hcoil-fill', 'fill-opacity': String(0.1 + 0.8 * Math.min(1, frac)) }),
            ...[0, 1, 2].map((k) => s('line', { x1: cx - 8, y1: fy + 48 + k * 7, x2: cx + 8, y2: fy + 48 + k * 7, class: 'fa-hcoil' })),
            K.hit(s, 'fa-group-hit', `${slot.label}, floor ${f}: ${gb.length} reheat coils, mean valve ${status}${fallback ? ` · ${fallback} bound by fallback tags` : ''} · click to show the coils`, () => { openKey = `${plant.id}|${f}|${slot.key}`; render(); },
              s('rect', { x, y: fy + 88, width: w, height: 46, rx: 6, class: `fa-group${under ? ' fa-test' : ''}` }),
              s('text', { x: x + 8, y: fy + 101, class: 'fa-group-t', text: slot.label, 'text-anchor': 'start' }),
              s('text', { x: x + w - 8, y: fy + 101, class: `fa-group-s${under ? ' hot' : ''}`, text: status, 'text-anchor': 'end' }),
              s('text', { x: x + 8, y: fy + 113, class: 'fa-group-s', text: `${gb.length} coils${fallback ? ` · ${fallback} by fallback tags` : ''}`, 'text-anchor': 'start' }),
              K.chips(s, x + 8, fy + 118, gb.map((/** @type {any} */ b) => ({ cls: `${OV.zoneState(b)}${underOf(b) ? ' fa-test' : ''}`, title: `${b.label}: reheat ${fmt(b, 'reheat')} · zone ${fmt(b, 'zat')}` })), Math.max(1, Math.floor((w - 16) / 12)))));
          anim.blade(`${plant.id}:g${f}-${slot.key}:v`, v.disc, cx, fy + 30, v.target);
        };
        rows.forEach((r, fi) => {
          const f = r.f;
          const fy = fy0 + fi * rowH;
          const list = r.list;
          const l = lay[fi];
          const open = list.reduce((t, b) => t + (val(b, 'reheat') || 0), 0) / (100 * Math.max(1, list.length));
          const fr = pumpOn ? Math.max(0.05, open) : 0;
          const wholeOpen = openKey === `${plant.id}|${f}|*`;
          const floorText = s('text', { x: 20, y: fy + 4, class: 'fa-floor', text: `Floor ${f}`, 'text-anchor': 'start' });
          kids.push(r.grouped
            ? K.hit(s, 'fa-floor-hit', wholeOpen ? `Floor ${f}: show its zone groups` : `Floor ${f}: show all ${list.length} coils`, () => { openKey = wholeOpen ? '' : `${plant.id}|${f}|*`; render(); }, floorText)
            : floorText,
          K.label(s, 20, fy + 24, `${list.length} reheat coils · ${Math.round(open * 100)}% open`, '', 'start'));
          if (r.grouped) kids.push(K.label(s, 20, fy + 42, `${r.groups.length} zone groups · ${wholeOpen ? 'tap name to group' : 'tap a group or the name'}`, 'fa-hint', 'start'));
          pipe(`f${f}`, 'hws', 'branch', [[xSup, fy], [l.firstCx, fy]], fr);
          pipe(`r${f}`, 'hwr', 'branch', [[l.lastCx, fy + 80], [xRet, fy + 80]], fr);
          if (fi < rows.length - 1) { kit.tee(xSup, fy, 'hws'); kit.tee(xRet, fy + 80, 'hwr'); }
          for (const slot of l.slots) {
            if (!slot.open) { drawGroup(slot, f, fy); continue; }
            if (r.grouped) {
              kids.push(K.hit(s, 'fa-group-head', `${slot.label}: show as one group`, () => { openKey = ''; render(); },
                s('text', { x: slot.cx, y: fy - 12, class: 'fa-group-t open', 'text-anchor': 'middle', text: `${slot.label} ▾` })));
            }
            slot.boxes.forEach((/** @type {any} */ b, /** @type {number} */ i) => drawCoil(b, slot.xs[i], fy));
          }
        });
        anim.blade(`${plant.id}:byp`, vBy.disc, 320, 180, vBy.target);
        const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fa-svg', role: 'img', 'aria-label': `${plant.label} waterside schematic` }, ...kit.pipeLayers(), ...kids, dots);
        const gs = guides.map((gd) => {
          const el = /** @type {SVGPathElement} */ (/** @type {unknown} */ (s('path', { d: gd.d, class: 'fa-guide' })));
          svg.appendChild(el);
          return { ...gd, el };
        });
        blocks.push({ plant, svg, guides: gs, dots, imp, pumpOn, pumpSpd, px: 180 });
      }
      const sel = run.active && run.cur ? run.cur : pick;
      const side = d.el('div', { class: 'fa-side' });
      const plant0 = m.plants[0];
      if (!compact && plant0) {
        const live = liveChecks(m, plant0, sel);
        d.fill(side,
          d.el('div', { class: 'fa-steps' },
            ...STEPS.map((id) => d.el('button', { type: 'button', class: `fa-step${sel === id ? ' on' : ''}${run.active && run.cur === id ? ' live' : ''}`, text: `${STEPS.indexOf(id) + 1}. ${id}${run.active && run.cur === id ? ' · running' : ''}`, onclick: () => { pick = id; render(); } }))),
          d.el('p', { class: 'hint', text: run.active && run.cur ? `Live: ${run.st.state} on ${run.cur}. Checks over the last 3 minutes of values.` : `No waterside step running. Checks show what the ${sel} report would say about the current values.` }),
          d.el('ul', { class: 'fa-checks' }, ...live.checks.map((/** @type {any} */ c) => d.el('li', { class: c.status }, d.el('b', { text: c.status === 'no_data' ? 'NO DATA' : c.status.toUpperCase() }), d.el('span', { text: ` ${c.label}` }), d.el('div', { class: 'muted', text: c.detail })))),
          strat.size ? d.el('div', { class: 'sm-strats' }, ...Object.entries([...strat.values()].reduce((/** @type {Record<string, number>} */ a, k) => { a[k] = (a[k] || 0) + 1; return a; }, {})).map(([k, n]) => d.el('span', { class: `pill ${k === 'unsupported' ? 'op-warn' : 'ok'}`, text: `${n} × ${k}` }))) : null,
          d.el('div', { class: 'fa-legend' }, d.el('span', {}, d.el('i', { class: 'lg-warm' }), 'hot water'), d.el('span', {}, d.el('i', { class: 'lg-hwr' }), 'cooler return water'), d.el('span', {}, d.el('i', { class: 'lg-amber' }), 'under test'), d.el('span', {}, d.el('i', { class: 'lg-fallback' }), 'reheat bound by fallback tags')));
      }
      d.fill(host, d.el('div', { class: compact ? 'fa-embed' : 'panel' },
        compact ? d.el('h3', { class: 'fa-embed-h', text: 'Waterside' }) : d.el('h2', {}, 'Waterside', d.el('span', { class: 'hint', text: `test 2 of 2 (runs after the airside test) · ${m.plants.length} plant${m.plants.length === 1 ? '' : 's'} · particles at measured water flow, coloured by water temperature · read only` })),
        m.plants.length ? d.el('div', { class: compact ? 'fa-wrap solo' : 'fa-wrap' }, d.el('div', { class: 'fa-stage' }, ...blocks.map((b) => b.svg)), side) : d.el('p', { class: 'muted', text: 'No plant in this model (equipment with the plant, boiler or pump marker).' })));
      for (const b of blocks) {
        for (const gd of b.guides) anim.stream(gd.key, gd.el, b.dots, { frac: gd.frac, color: gd.color, r: gd.r, spacing: 22 });
        anim.rotor(`${b.plant.id}:pump`, b.imp, b.px, 120, b.pumpOn ? Math.max(0.2, (b.pumpSpd || 0) / 100) * 2.2 : 0);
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

  g.NfftWatersideView = { mount, STEPS };
})(globalThis);
