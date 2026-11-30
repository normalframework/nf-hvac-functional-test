// Psychrometric model (static/psychro-model.js) on PsychroLib 2.5.0: mixing lever rule, coil enthalpy drop and
// condensate, fan sensible heat, room SHR, the illustrative example, and source-quality labelling on the office
// simulator's model. Also pins the vendored PsychroLib files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PS = require('../static/psychro-model.js');
const PL = require('../static/vendor/psychrolib/psychrolib.js');
const OV = require('../static/overview-model.js');
const sim = require('../hooks/lib/sim/sim.js');

const P = 101325;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);
const sha = (p) => createHash('sha256').update(fs.readFileSync(new URL('../' + p, import.meta.url))).digest('hex');

test('PsychroLib 2.5.0 is vendored unmodified with its MIT license', () => {
  assert.equal(sha('static/vendor/psychrolib/psychrolib.js'), 'c1622038dfd28fbbf5ad1a197fc30eac43f6bf94f4f85e946913a0ad239f7b59');
  assert.equal(sha('static/vendor/psychrolib/LICENSE.txt'), '3372ab6db04ab898605cd8a4c47eee35e668d14ca05481f00107239be0e3b46e');
  assert.match(fs.readFileSync(new URL('../static/vendor/psychrolib/psychrolib.js', import.meta.url), 'utf8'), /PsychroLib \(version 2\.5\.0\)/);
  assert.equal(PL.GetUnitSystem(), PL.SI, 'psychro-model sets SI');
});

test('mixing follows the lever rule: W and h linear in the dry-air fraction, M on the line O-R', () => {
  const O = PS.stateTW(40, PS.wFromRh(40, 50, P), P);
  const R = PS.stateTW(24, PS.wFromRh(24, 50, P), P);
  const M = PS.mix(O, R, 0.2, P);
  near(M.w, R.w + 0.2 * (O.w - R.w), 1e-12, 'W_M');
  near(M.h, R.h + 0.2 * (O.h - R.h), 1e-6, 'h_M');
  near(M.t, 27.2, 0.1, 'T_M');
  near(M.w * 1000, 12.1, 0.05, 'W_M g/kg');
  // On the O-R line of the T-W chart to within the small T(h, W) curvature (under 0.1 K).
  near(M.t, R.t + 0.2 * (O.t - R.t), 0.1, 'T_M on the straight line');
});

test('coil load is the enthalpy drop times dry-air mass flow; condensate is the humidity-ratio drop', () => {
  const M = PS.stateTW(27.2, 0.0121, P);
  const C = PS.stateTW(12.5, 0.0086, P);
  const md = 6;
  const c = PS.coil(M, C, md);
  near(c.totalW, md * (M.h - C.h), 1e-6, 'total');
  near(c.condensateLph, md * (0.0121 - 0.0086) * 3600, 1e-9, 'condensate');
  near(c.sensibleW + c.latentW, c.totalW, 1e-6, 'sensible + latent = total');
  assert.ok(c.latentW > 0 && c.sensibleW > 0);
  // A dry coil (no W change) has no condensate and no latent load.
  const dry = PS.coil(M, PS.stateTW(18, 0.0121, P), md);
  assert.equal(dry.condensateLph, 0);
  near(dry.latentW, 0, 1e-6, 'dry coil latent');
  assert.equal(PS.coil(M, C, null).totalW, null, 'no airflow, no load');
});

test('fan heat is sensible: W constant, dT = dP / (eta rho cp)', () => {
  near(PS.fanRiseK(600, 0.7), 600 / (0.7 * 1.2 * 1006), 1e-12, 'rise');
  const C = PS.stateTW(12.5, 0.0086, P);
  const S = PS.stateTW(12.5 + PS.fanRiseK(1270, 0.7), C.w, P);
  assert.equal(S.w, C.w);
  near(S.t, 14, 0.05, 'about +1.5 K for ~1270 Pa');
  const r = PS.coil(S, C, 6);
  near(r.latentW, 0, 1e-6, 'no latent change across the fan');
});

test('room process: SHR from the ASHRAE enthalpy split', () => {
  const S = PS.stateTW(14, 0.0086, P);
  const R = PS.stateTW(24, PS.wFromRh(24, 50, P), P);
  const r = PS.room(S, R, 6);
  near(r.totalW, 6 * (R.h - S.h), 1e-6, 'total');
  near(r.shr, (PL.GetMoistAirEnthalpy(24, S.w) - S.h) / (R.h - S.h), 1e-12, 'SHR');
  assert.ok(r.shr > 0.8 && r.shr < 0.9);
  const flat = PS.room(S, PS.stateTW(24, S.w, P), 6);
  near(flat.shr, 1, 1e-12, 'a flat room line is all sensible');
});

test('the illustrative explainer reproduces the example within rounding and is never live', () => {
  const e = PS.explainer();
  assert.equal(e.quality, 'illustrative');
  assert.equal(e.measuredLoop, false);
  for (const k of e.order) assert.equal(e.points[k].q, 'illustrative');
  near(e.loads.coil.totalW / 1000, 145, 3, 'coil kW');
  near(e.loads.coil.condensateLph, 77, 1.5, 'condensate L/h');
  near(e.loads.room.totalW / 1000, 72, 2, 'room kW');
  near(e.loads.room.shr, 0.85, 0.02, 'SHR (example quotes 0.83 with dry-air cp)');
  near(e.loads.oaShare, 0.44, 0.01, 'OA share of coil load');
});

test('pressure comes from the site elevation; sea level is stated when it is missing', () => {
  assert.equal(PS.pressure(null).pa, 101325);
  assert.match(PS.pressure(null).note, /sea level assumed/);
  near(PS.pressure(1600).pa, PL.GetStandardAtmPressure(1600), 1e-9, 'standard atmosphere');
  assert.ok(PS.pressure(1600).pa < 85000);
  // Same RH gives a higher W at altitude.
  assert.ok(PS.wFromRh(24, 50, PS.pressure(1600).pa) > PS.wFromRh(24, 50, P));
  assert.equal(OV.elevation('850 ft'), 850 * 0.3048);
  assert.equal(OV.elevation('260m'), 260);
  assert.equal(OV.elevation(''), null);
});

test('chart lines: saturation above every RH line, enthalpy lines inside the saturation curve', () => {
  const L = PS.chartLines(P, { tMin: 0, tMax: 40, wMax: 30 });
  const sat = new Map(L.sat.map(([t, w]) => [t, w]));
  for (const r of L.rh) for (const [t, w] of r.pts) assert.ok(!sat.has(t) || w <= sat.get(t) + 1e-9, `${r.rh}% at ${t}`);
  for (const r of L.rh) for (const [t, w] of r.pts) assert.ok(w <= PS.wSat(t, P) * 1000 + 1e-9, `${r.rh}% at ${t}`);
  assert.ok(L.enth.length > 5);
  for (const h of L.enth) for (const [t, w] of h.pts) assert.ok(w <= PS.wSat(t, P) * 1000 + 1e-9);
});

test('quality labels: real points are measured, sim points follow the engine and their own source', () => {
  const r = (simSource, value = 20) => ({ value, point: 'p', simSource });
  assert.equal(PS.qualityOf(r(''), { sim: false }).q, 'measured');
  assert.equal(PS.qualityOf(null, { sim: false }).q, 'missing');
  assert.equal(PS.qualityOf(r('', null), { sim: false }).q, 'missing');
  assert.equal(PS.qualityOf(r('energyplus'), { sim: true, engine: 1 }).q, 'eplus_live');
  assert.equal(PS.qualityOf(r('energyplus'), { sim: true, engine: 0 }).q, 'sim', 'teaching plant is never EnergyPlus');
  assert.equal(PS.qualityOf(r('energyplus'), { sim: true, engine: 3 }).q, 'sim', 'fake co-sim is never EnergyPlus');
  assert.equal(PS.qualityOf(r('energyplus'), { sim: true, engine: 2 }).q, 'sim');
  assert.equal(PS.qualityOf(r('synthetic'), { sim: true, engine: 1 }).q, 'sim');
  assert.match(PS.qualityOf(r('synthetic'), { sim: true, engine: 1 }).note, /synthetic/);
  assert.equal(PS.qualityOf(r('derived'), { sim: true, engine: 1 }).q, 'sim');
  assert.equal(PS.qualityOf(r('design'), { sim: true, engine: 1 }).q, 'design');
  assert.equal(PS.worst(['measured', 'derived', 'sim']), 'sim');
  assert.equal(PS.worst(['measured', 'missing']), 'missing');
});

/** Office simulator model, optionally with extra AHU readings. */
function officeModel(values, engine = 0) {
  const cat = sim.catalog(null, { layout: 'office' });
  const v = { ...sim.initialValues(cat), ...(values || {}) };
  const ts = new Date().toISOString();
  const rows = sim.tagPayload(cat, [], { patch: cat.points.map((p) => ({ name: p.name })), create: [] }, []);
  const byName = new Map(cat.points.map((p) => [p.name, p.sourceId]));
  const recs = rows.map((x) => (byName.has(x.name) ? { ...x, latestValue: { value: byName.get(x.name).endsWith('sim-engine') ? engine : v[byName.get(x.name)], ts } } : x));
  return OV.summarize(recs, { source: 'sim' });
}

test('on the teaching plant the loop is incomplete: no outdoor humidity, so M, C and S have no humidity ratio', () => {
  const m = officeModel();
  const a = m.ahus[0];
  const lp = PS.loop(a, { boxes: m.servedBy[a.id], other: m.other, engine: m.engine.value, elevationM: m.elevationM });
  assert.equal(lp.closed, false);
  assert.equal(lp.measuredLoop, false);
  assert.equal(lp.points.R.complete, true);
  assert.equal(lp.points.R.wq, 'sim');
  assert.match(lp.inputs.raRh.note, /not modelled/);
  for (const k of ['O', 'M', 'C', 'S']) assert.equal(lp.points[k].complete, false, k);
  assert.equal(lp.points.O.wnote, 'no outdoor humidity point');
  assert.equal(lp.inputs.oaRh.q, 'missing');
  assert.ok(Number.isFinite(lp.points.O.t), 'dry bulb still known');
  assert.equal(lp.loads.coil, null, 'no coil load from a half state');
  assert.equal(lp.flow.q, 'derived');
  assert.match(lp.flow.note, /sum of 36 box airflows/);
  assert.equal(lp.flow.basis, 'sim');
  assert.match(lp.pressure.note, /sea level assumed/);
});

test('a gap fill only fills missing inputs, keeps its own quality, and never makes the loop measured', () => {
  const m = officeModel();
  const a = m.ahus[0];
  const lp = PS.loop(a, { boxes: m.servedBy[a.id], engine: m.engine.value, fill: { O: { rh: 60, t: 99, q: 'eplus' }, R: { rh: 10, q: 'eplus' } } });
  assert.equal(lp.inputs.oaRh.q, 'eplus_fill');
  assert.equal(lp.inputs.oaRh.fill, true);
  assert.notEqual(lp.inputs.oat.v, 99, 'a present dry bulb is not overwritten');
  assert.equal(lp.inputs.raRh.v, 45, 'a present humidity is not overwritten');
  assert.equal(lp.points.O.complete, true);
  assert.equal(lp.points.M.complete, true);
  assert.equal(lp.points.M.wq, 'derived');
  assert.equal(lp.measuredLoop, false);
  assert.equal(PS.worst(lp.order.map((k) => lp.points[k].q)), lp.quality);
});

test('a real site with every sensor closes a measured loop and derives loads from measured values', () => {
  const R = (key, value, point) => ({ key, value, point: point || key, simSource: '' });
  const ahu = { id: 'ahu-1', sim: false, design: { pressurePa: 1270 }, readings: [
    R('oat', 40), R('oaRh', 50), R('rat', 24), R('raRh', 50), R('mat', 27.2), R('sat', 14), R('saRh', 87), R('saFlow', 5000),
  ] };
  const lp = PS.loop(ahu, {});
  assert.equal(lp.closed, true);
  assert.equal(lp.points.O.q, 'measured');
  assert.equal(lp.points.C.tq, 'derived', 'off-coil temperature is DAT minus the fan rise');
  assert.equal(lp.points.C.wq, 'measured', 'its humidity is the supply sensor');
  assert.equal(lp.points.C.q, 'derived');
  assert.equal(lp.oaf.q, 'derived');
  near(lp.oaf.v, 0.2, 1e-9, 'OAF from temperatures');
  assert.equal(lp.flow.q, 'measured');
  assert.ok(lp.loads.coil.totalW > 0 && lp.loads.room.totalW > 0);
  // The derived mixed state is on the O-R line at the derived OA fraction, so M carries the derived quality.
  assert.equal(lp.points.M.wq, 'derived');
  assert.equal(lp.measuredLoop, false, 'M and C are derived, so the loop is not called measured');
  // A mixed humidity sensor makes M measured.
  const lp2 = PS.loop({ ...ahu, readings: [...ahu.readings, R('maRh', 53.7)] }, {});
  assert.equal(lp2.points.M.wq, 'measured');
});

test('the OA fraction is not resolved when OAT and RAT are too close; the wet-coil assumption only removes moisture', () => {
  const R = (key, value) => ({ key, value, point: key, simSource: '' });
  const ahu = { id: 'a', sim: false, design: { pressurePa: 600 }, readings: [R('oat', 23), R('oaRh', 50), R('rat', 24), R('raRh', 50), R('mat', 23.8), R('sat', 13)] };
  const lp = PS.loop(ahu, {});
  assert.equal(lp.oaf.v, null);
  assert.match(lp.oaf.note, /under 2 K/);
  assert.equal(lp.points.M.complete, false);
  const warm = PS.loop({ ...ahu, readings: [R('oat', 35), R('oaRh', 20), R('rat', 24), R('raRh', 30), R('mat', 26), R('sat', 20)] }, {});
  assert.equal(warm.points.C.w, warm.points.M.w, 'a dry coil leaves W unchanged');
  assert.match(warm.points.C.wnote, /wet-coil assumption/);
});
