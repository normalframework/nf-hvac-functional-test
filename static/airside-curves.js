/**
 * Airside performance curves for the Airside tab, built from the NF model (overview-model cards) and a short buffer
 * of samples: fan airflow vs power, vs speed and vs duct static; coil entering and leaving air and sensible load vs
 * airflow; OA fraction vs OA damper; VAV airflow vs damper and vs design maximum, per box. A curve is only drawn from
 * signals the model actually has. When an input is missing, or the simulator only has a synthetic value for it, the
 * curve is `unsupported` and names what is missing; it is never filled with a made-up shape.
 *
 * Every axis value carries the same source quality as the psychrometric chart (NfftPsychro.QUALITY). Design and
 * catalog curves are series of kind `design` with their source label (the checked-in design-values.json is a SAMPLE
 * file and is labelled so); operating samples are kind `operating`. SI throughout; the page converts for display.
 * No DOM. Browser global NfftAirsideCurves; CommonJS for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./psychro-model.js'));
  else /** @type {any} */ (root).NfftAirsideCurves = factory(/** @type {any} */ (root).NfftPsychro);
})(typeof self !== 'undefined' ? self : this, function (/** @type {any} */ PS) {
  'use strict';

  /** Samples kept per air handler (one per poll). */
  const MAX_SAMPLES = 360;
  const CP_AIR = 1006;
  const RHO_AIR = 1.2;

  const by = (/** @type {any} */ card) => Object.fromEntries(((card && card.readings) || []).map((/** @type {any} */ r) => [r.key, r]));

  /**
   * One value with quality for a reading.
   * @param {any} r @param {{ sim: boolean, engine: number|null }} ctx
   */
  function q(r, ctx) {
    const x = PS.qualityOf(r, ctx);
    return { v: x.q === 'missing' ? null : r.value, q: x.q, note: x.note, point: r ? r.point : null, synthetic: !!(r && r.simSource === 'synthetic') };
  }

  /**
   * One sample of every curve input for one air handler and its boxes.
   * @param {any} m overview model @param {any} ahu card @param {number} [t]
   */
  function sample(m, ahu, t) {
    const ctx = { sim: !!ahu.sim, engine: m.engine ? m.engine.value : null };
    const a = by(ahu);
    const boxes = (m.servedBy && m.servedBy[ahu.id]) || [];
    const lp = PS.loop(ahu, { boxes, other: m.other, engine: ctx.engine, elevationM: m.elevationM });
    /** @type {Record<string, any>} */
    const bx = {};
    for (const b of boxes) {
      const r = by(b);
      bx[b.id] = { flow: q(r.flow, ctx), max: q(r.flowMax, ctx), damper: q(r.damper, ctx) };
    }
    return {
      t: t || Date.now(),
      flow: lp.flow, power: q(a.fanPower, ctx), speed: q(a.fan, ctx), speedCmd: q(a.fanCmd, ctx), static: q(a.static, ctx),
      mat: q(a.mat, ctx), dat: q(a.sat, ctx), oat: q(a.oat, ctx), rat: q(a.rat, ctx), cooling: q(a.cooling, ctx),
      oaDamper: q(a.oaDamper, ctx), oaDamperCmd: q(a.oaDamperCmd, ctx), oaf: lp.oaf, boxes: bx,
    };
  }

  /** @param {string} id @param {string} title @param {string[]} missing @param {string[]} [notes] */
  const unsupported = (id, title, missing, notes) => ({ id, title, status: 'unsupported', missing, notes: notes || [], series: [] });

  /** Why one input cannot carry a curve: missing, or a synthetic simulator value. @param {any} v @param {string} name */
  function blocker(v, name) {
    if (!v || v.q === 'missing') return `${name}: no point with a value in the model`;
    if (v.synthetic) return `${name}: simulator value is synthetic (from the design curve), not measured or modelled`;
    return '';
  }

  const pairs = (/** @type {any[]} */ rows, /** @type {(r: any) => any} */ fx, /** @type {(r: any) => any} */ fy) => rows
    .map((r) => [fx(r), fy(r)]).filter(([x, y]) => x && y && x.v !== null && y.v !== null).map(([x, y]) => ({ x: x.v, y: y.v, q: PS.worst([x.q, y.q]) }));

  /**
   * Every airside curve for one air handler.
   * @param {any[]} rows samples for that air handler, oldest first
   * @param {{ fanDesign?: any, designLabel?: string, designFlowLs?: number|null, designFlowLabel?: string }} [design] fan design from NfftDesignValues (SI: m3/s, W, Pa)
   */
  function curves(rows, design) {
    const last = rows[rows.length - 1];
    if (!last) return [];
    const dz = design || {};
    const designLabel = dz.designLabel || 'design';
    const fd = dz.fanDesign || null;
    /** @type {any[]} */
    const out = [];
    const flowName = 'supply airflow';

    // Fan: airflow vs electric power.
    {
      const b = [blocker(last.flow, flowName), blocker(last.power, 'supply fan electric power (fan, power, sensor)')].filter(Boolean);
      if (b.length) out.push(unsupported('fan_power', 'Fan airflow vs power', b, fd && fd.power && fd.power.length ? [`A ${designLabel} flow-power curve exists but is not drawn without an operating point.`] : []));
      else {
        const series = [{ name: 'operating samples', kind: 'operating', pts: pairs(rows, (r) => r.flow, (r) => r.power) }];
        if (fd && fd.power && fd.power.length) series.push({ name: `fan curve (${designLabel})`, kind: 'design', pts: fd.power.map((/** @type {number[]} */ p) => ({ x: p[0] * 1000, y: p[1] / 1000, q: 'design' })) });
        out.push({ id: 'fan_power', title: 'Fan airflow vs power', status: 'ok', x: { label: 'Supply airflow', q: 'flow' }, y: { label: 'Fan power', q: 'kw' }, missing: [], notes: [], series });
      }
    }
    // Fan: airflow vs speed. Feedback when it is real; a synthetic feedback falls back to the command, labelled.
    {
      const sp = last.speed && !last.speed.synthetic && last.speed.q !== 'missing' ? { key: 'speed', label: 'speed feedback' } : last.speedCmd && last.speedCmd.q !== 'missing' ? { key: 'speedCmd', label: 'speed command (not feedback)' } : null;
      const b = [blocker(last.flow, flowName), sp ? '' : blocker(last.speed, 'supply fan speed feedback or command')].filter(Boolean);
      if (b.length) out.push(unsupported('fan_speed', 'Fan airflow vs speed', b));
      else {
        const spk = /** @type {{ key: string, label: string }} */ (sp);
        const notes = last.speed && last.speed.synthetic ? ['Speed feedback is synthetic in this simulator, so the speed command is plotted instead.'] : [];
        const series = [{ name: 'operating samples', kind: 'operating', pts: pairs(rows, (r) => r[spk.key], (r) => r.flow) }];
        if (Number.isFinite(dz.designFlowLs)) series.push({ name: `fan law Q = Q_design x speed (${dz.designFlowLabel || 'design flow'})`, kind: 'reference', pts: [{ x: 0, y: 0, q: 'design' }, { x: 100, y: /** @type {number} */ (dz.designFlowLs), q: 'design' }] });
        out.push({ id: 'fan_speed', title: 'Fan airflow vs speed', status: 'ok', x: { label: `Fan ${spk.label}`, q: 'pct' }, y: { label: 'Supply airflow', q: 'flow' }, missing: [], notes, series });
      }
    }
    // Fan: airflow vs duct static. A synthetic static (computed from the design fan curve) is not plotted.
    {
      const b = [blocker(last.flow, flowName), blocker(last.static, 'duct static pressure')].filter(Boolean);
      if (b.length) out.push(unsupported('fan_static', 'Fan airflow vs duct static', b, ['The fan and system curve panel below draws the design curves.']));
      else {
        const series = [{ name: 'operating samples', kind: 'operating', pts: pairs(rows, (r) => r.flow, (r) => r.static) }];
        out.push({ id: 'fan_static', title: 'Fan airflow vs duct static', status: 'ok', x: { label: 'Supply airflow', q: 'flow' }, y: { label: 'Duct static', q: 'pa' }, missing: [], notes: [], series });
      }
    }
    // Coil: entering (MAT) and leaving (DAT) air vs airflow, and sensible load Q = rho V cp (MAT - DAT) (derived).
    {
      const b = [blocker(last.flow, flowName), blocker(last.mat, 'mixed air temperature'), blocker(last.dat, 'discharge air temperature')].filter(Boolean);
      if (b.length) out.push(unsupported('coil', 'Coil air temperatures and load vs airflow', b));
      else {
        const load = rows.map((r) => (r.flow.v !== null && r.mat.v !== null && r.dat.v !== null ? { v: (RHO_AIR * r.flow.v / 1000) * CP_AIR * (r.mat.v - r.dat.v) / 1000, q: 'derived' } : null));
        out.push({
          id: 'coil', title: 'Coil air temperatures and load vs airflow', status: 'ok', x: { label: 'Supply airflow', q: 'flow' }, y: { label: 'Air temperature', q: 'temp' }, y2: { label: 'Sensible load (derived)', q: 'kw' },
          missing: [], notes: ['Sensible load = 1.2 kg/m³ x V x 1006 J/kgK x (MAT - DAT); DAT includes fan heat, so this is coil plus fan. Latent load needs humidity (psychrometric chart).'],
          series: [
            { name: 'entering (MAT)', kind: 'operating', pts: pairs(rows, (r) => r.flow, (r) => r.mat) },
            { name: 'leaving (DAT)', kind: 'operating', pts: pairs(rows, (r) => r.flow, (r) => r.dat) },
            { name: 'sensible load', kind: 'operating', axis: 1, pts: rows.map((r, i) => (load[i] && r.flow.v !== null ? { x: r.flow.v, y: load[i].v, q: PS.worst(['derived', r.flow.q, r.mat.q, r.dat.q]) } : null)).filter(Boolean) },
          ],
        });
      }
    }
    // OA fraction (derived from temperatures) vs OA damper position.
    {
      const dmp = last.oaDamper && last.oaDamper.q !== 'missing' ? { key: 'oaDamper', label: 'OA damper position' } : last.oaDamperCmd && last.oaDamperCmd.q !== 'missing' ? { key: 'oaDamperCmd', label: 'OA damper command' } : null;
      const okRows = rows.filter((r) => r.oaf && r.oaf.v !== null);
      const b = [dmp ? '' : 'OA damper position or command: no point with a value', okRows.length ? '' : `OA fraction: ${(last.oaf && last.oaf.note) || 'not resolvable'}`].filter(Boolean);
      if (b.length) out.push(unsupported('oaf', 'OA fraction vs OA damper', b));
      else {
        const dk = /** @type {{ key: string, label: string }} */ (dmp);
        out.push({
          id: 'oaf', title: 'OA fraction vs OA damper', status: 'ok', x: { label: dk.label, q: 'pct' }, y: { label: 'OA fraction (derived)', q: 'pct' }, missing: [],
          notes: ['OAF = (MAT - RAT) / (OAT - RAT); samples with |OAT - RAT| under 2 K are left out. The diagonal is a linear-damper reference, not a design curve.'],
          series: [
            { name: 'operating samples', kind: 'operating', pts: okRows.map((r) => (r[dk.key] && r[dk.key].v !== null ? { x: r[dk.key].v, y: r.oaf.v * 100, q: PS.worst(['derived', r.oaf.basis || 'missing', r[dk.key].q]) } : null)).filter(Boolean) },
            { name: 'linear damper reference', kind: 'reference', pts: [{ x: 0, y: 0, q: 'design' }, { x: 100, y: 100, q: 'design' }] },
          ],
        });
      }
    }
    // VAV: airflow vs damper, per box; falls back to airflow vs design max when damper positions are missing.
    {
      const ids = Object.keys(last.boxes || {});
      if (!ids.length) out.push(unsupported('vav', 'VAV airflow per box', ['no VAV boxes served by this air handler in the model']));
      else {
        const withDamper = ids.filter((id) => last.boxes[id].damper.v !== null && last.boxes[id].flow.v !== null && last.boxes[id].max.v);
        const noDamper = ids.filter((id) => last.boxes[id].damper.v === null);
        const withMax = ids.filter((id) => last.boxes[id].flow.v !== null && last.boxes[id].max.v);
        const notes = noDamper.length ? [`${noDamper.length} of ${ids.length} boxes have no damper value; airflow vs damper uses the other ${withDamper.length}.`] : [];
        if (withDamper.length) {
          out.push({
            id: 'vav_damper', title: 'VAV airflow vs damper, per box', status: 'ok', x: { label: 'Damper position', q: 'pct' }, y: { label: 'Airflow, % of design max', q: 'pct' }, missing: [], notes,
            series: [{ name: 'boxes (latest)', kind: 'operating', pts: withDamper.map((id) => { const x = last.boxes[id]; return { x: x.damper.v, y: (100 * x.flow.v) / x.max.v, q: PS.worst([x.damper.q, x.flow.q]), label: id }; }) }],
          });
        } else out.push(unsupported('vav_damper', 'VAV airflow vs damper, per box', [`damper position: none of the ${ids.length} boxes has a damper value`]));
        if (withMax.length) {
          const top = Math.max(...withMax.map((id) => last.boxes[id].max.v));
          out.push({
            id: 'vav_max', title: 'VAV airflow vs design max, per box', status: 'ok', x: { label: 'Design max airflow', q: 'flow' }, y: { label: 'Airflow', q: 'flow' }, missing: [],
            notes: ['Points on the diagonal are at their design maximum.'],
            series: [
              { name: 'boxes (latest)', kind: 'operating', pts: withMax.map((id) => { const x = last.boxes[id]; return { x: x.max.v, y: x.flow.v, q: PS.worst([x.flow.q]), label: id }; }) },
              { name: 'at design max', kind: 'reference', pts: [{ x: 0, y: 0, q: 'design' }, { x: top, y: top, q: 'design' }] },
            ],
          });
        } else out.push(unsupported('vav_max', 'VAV airflow vs design max, per box', ['box airflow and design maximum']));
      }
    }
    for (const c of out) c.quality = c.status === 'ok' ? PS.worst(c.series.filter((/** @type {any} */ s) => s.kind === 'operating').flatMap((/** @type {any} */ s) => s.pts.map((/** @type {any} */ p) => p.q))) : 'missing';
    return out;
  }

  return { sample, curves, MAX_SAMPLES };
});
