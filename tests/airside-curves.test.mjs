// Airside performance curves (static/airside-curves.js) and the psychrometric / curves panel (static/psychro-view.js)
// on the office simulator's model: a curve is drawn only from signals the model has, synthetic simulator values never
// carry a curve, design curves keep their source label, and the panel renders with no inline style.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim/sim.js');
const OV = require('../static/overview-model.js');
const PS = require('../static/psychro-model.js');
const AC = require('../static/airside-curves.js');
const DV = require('../static/design-values.js');
const U = require('../static/vendor/open-fdd/units.js');

function officeModel(values, engine = 0) {
  const cat = sim.catalog(null, { layout: 'office' });
  const v = { ...sim.initialValues(cat), ...(values || {}) };
  const ts = new Date().toISOString();
  const rows = sim.tagPayload(cat, [], { patch: cat.points.map((p) => ({ name: p.name })), create: [] }, []);
  const byName = new Map(cat.points.map((p) => [p.name, p.sourceId]));
  const recs = rows.map((x) => {
    if (!byName.has(x.name)) return x;
    const id = byName.get(x.name);
    return { ...x, latestValue: { value: id.endsWith('sim-engine') ? engine : (id in v ? v[id] : null), ts } };
  });
  return OV.summarize(recs, { source: 'sim' });
}
const byId = (list) => Object.fromEntries(list.map((c) => [c.id, c]));

test('teaching plant: synthetic static is unsupported, speed falls back to the command, nothing is EnergyPlus', () => {
  const m = officeModel();
  const a = m.ahus[0];
  const rows = [AC.sample(m, a, 1), AC.sample(m, a, 2)];
  const c = byId(AC.curves(rows));
  assert.equal(c.fan_power.status, 'unsupported');
  assert.match(c.fan_power.missing.join(), /fan electric power/);
  assert.equal(c.fan_static.status, 'unsupported');
  assert.match(c.fan_static.missing.join(), /synthetic/);
  assert.equal(c.fan_speed.status, 'ok');
  assert.match(c.fan_speed.x.label, /command \(not feedback\)/);
  assert.match(c.fan_speed.notes.join(), /synthetic/);
  for (const k of ['coil', 'oaf', 'vav_damper', 'vav_max']) assert.equal(c[k].status, 'ok', k);
  for (const cv of Object.values(c)) assert.notEqual(cv.quality, 'eplus_live', cv.id);
  for (const cv of Object.values(c)) if (cv.status === 'ok') assert.equal(cv.quality, 'sim', cv.id);
  const oaf = c.oaf.series[0].pts[0];
  near(oaf.y, 100 * (20.6 - 22.5) / (12 - 22.5), 1e-6, 'OAF from MAT, RAT, OAT');
  assert.equal(c.vav_max.series[0].pts.length, 36);
  // Coil sensible load = rho V cp (MAT - DAT).
  const load = c.coil.series.find((s) => s.axis === 1).pts[0];
  near(load.y, 1.2 * (rows[1].flow.v / 1000) * 1006 * (20.6 - 13.9) / 1000, 1e-6, 'sensible kW');
});

function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); }

test('live EnergyPlus with null damper outputs: airflow vs damper is unsupported, airflow vs max still draws', () => {
  const cat = sim.catalog(null, { layout: 'office' });
  const nulls = Object.fromEntries(cat.points.filter((p) => /\.dmp$/.test(p.sourceId) && /vav/.test(p.sourceId)).map((p) => [p.sourceId, null]));
  const m = officeModel(nulls, 1);
  assert.equal(m.engine.kind, 'energyplus');
  const a = m.ahus[0];
  const c = byId(AC.curves([AC.sample(m, a)]));
  assert.equal(c.vav_damper.status, 'unsupported');
  assert.match(c.vav_damper.missing[0], /none of the 36 boxes/);
  assert.equal(c.vav_max.status, 'ok');
  // MAT and DAT are EnergyPlus outputs and flow is the derived sum of EnergyPlus box flows: the curve is EnergyPlus live.
  assert.equal(c.coil.quality, 'eplus_live');
  assert.equal(c.coil.series[0].pts[0].q, 'eplus_live');
  assert.equal(c.fan_static.status, 'unsupported');
  assert.equal(c.fan_power.status, 'unsupported');
});

test('a real site with fan power draws flow vs power with the SAMPLE design curve as a separate design series', () => {
  const R = (key, value, q = 'flow') => ({ key, value, point: key, simSource: '', q });
  const ahu = { id: 'ahu-1', label: 'AHU 1', sim: false, design: null, readings: [R('saFlow', 6000), R('fanPower', 7.5, 'kw'), R('fan', 70, 'pct'), R('static', 300, 'pa'), R('mat', 18, 'temp'), R('sat', 13, 'temp'), R('oat', 5, 'temp'), R('rat', 22, 'temp'), R('oaDamper', 30, 'pct')] };
  const m = { ahus: [ahu], servedBy: {}, other: [], engine: null, elevationM: null };
  const bundle = DV.parseBundle(JSON.parse(fs.readFileSync(new URL('../static/design-values.json', import.meta.url), 'utf8')));
  assert.match(bundle.label, /sample/);
  const fan = DV.forEquipment(bundle, { id: 'ahu-1', kind: 'fan' }, 1);
  const c = byId(AC.curves([AC.sample(m, ahu)], { fanDesign: fan, designLabel: 'SAMPLE design file', designFlowLs: 8600 }));
  assert.equal(c.fan_power.status, 'ok');
  assert.equal(c.fan_power.quality, 'measured');
  const design = c.fan_power.series.find((s) => s.kind === 'design');
  assert.match(design.name, /SAMPLE/);
  assert.ok(design.pts.every((p) => p.q === 'design'));
  assert.equal(c.fan_static.status, 'ok');
  assert.equal(c.fan_speed.x.label, 'Fan speed feedback');
  assert.equal(c.fan_speed.series.find((s) => s.kind === 'reference').pts[1].y, 8600);
  assert.equal(c.vav.status, 'unsupported', 'no boxes in this model');
  assert.equal(AC.curves([]).length, 0);
});

/** Fake DOM (same shape as tests/flow-views.test.mjs). */
class FakeNode {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.text = ''; this.dataset = {}; this.listeners = {}; }
  setAttribute(k, v) { if (k === 'style') throw new Error('inline style'); this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren() { this.children = []; }
  addEventListener(t, f) { this.listeners[t] = f; }
  set textContent(v) { this.text = String(v); }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  get classList() { return { add: () => {} }; }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

function browser() {
  const timers = [];
  const g = {
    document: { createElement: (t) => new FakeNode(t), createElementNS: (_n, t) => new FakeNode(t), createTextNode: (t) => { const n = new FakeNode('#text'); n.text = String(t); return n; }, documentElement: new FakeNode('html') },
    addEventListener: () => {}, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    NfftOverviewModel: OV, NfftPsychro: PS, NfftAirsideCurves: AC, NfftDesignValues: DV, ofddUnits: U,
  };
  const options = [];
  g.echarts = { init: () => ({ setOption: (o) => options.push(o), dispose: () => {}, resize: () => {} }) };
  for (const f of ['static/dom.js', 'static/psychro-view.js']) new Function('globalThis', 'document', 'setTimeout', 'setInterval', 'clearInterval', 'getComputedStyle', fs.readFileSync(f, 'utf8'))(g, g.document, g.setTimeout, g.setInterval, g.clearInterval, g.getComputedStyle);
  return { g, timers, options };
}

test('the panel renders the live loop, the explainer and the curves, with no inline style and honest labels', async () => {
  const { g, timers, options } = browser();
  const m = officeModel();
  const host = new FakeNode('div');
  let units = 'si';
  const v = g.NfftPsychroView.mount({ host, feed: { ensure: async () => {}, model: () => m }, units: () => units });
  v.render();
  timers.splice(0).forEach((f) => f());
  const text = host.textContent;
  assert.match(text, /Psychrometric chart/);
  assert.match(text, /Loop incomplete/);
  assert.match(text, /no outdoor humidity point/);
  assert.match(text, /JS teaching plant \(not EnergyPlus\)/);
  assert.match(text, /sea level assumed/);
  assert.ok(options.length >= 1, 'chart drawn');
  const scatter = options[0].series.filter((s) => s.type === 'scatter' && s.name !== 'RH labels');
  assert.deepEqual(scatter.map((s) => s.name), ['R Return / room'], 'only the complete state is plotted as a point');
  const ml = options[0].series.find((s) => s.name === 'process').markLine.data;
  assert.ok(ml.some((x) => /dry bulb only/.test(x.name || '')), 'incomplete states are dry-bulb markers');
  v.set({ mode: 'explainer' });
  timers.splice(0).forEach((f) => f());
  assert.match(host.textContent, /ILLUSTRATIVE, NOT LIVE/);
  const last = options[options.length - 1];
  assert.equal(last.series.filter((s) => s.type === 'scatter' && s.name !== 'RH labels').length, 5, 'the illustrative loop has five states');
  units = 'imperial';
  v.render();
  timers.splice(0).forEach((f) => f());
  assert.match(options[options.length - 1].xAxis.name, /°F/);
  assert.match(options[options.length - 1].yAxis.name, /gr\/lb/);
  v.set({ view: 'curves' });
  await v.activate();
  await new Promise((r) => setImmediate(r));
  v.render();
  timers.splice(0).forEach((f) => f());
  assert.match(host.textContent, /Unsupported/);
  assert.match(host.textContent, /synthetic/);
  for (const n of host.all()) assert.ok(!('style' in n.attrs));
  v.deactivate();
});
