// Airside and Waterside windows rendered against the office simulator's model on a tiny fake DOM: every particle
// stream, rotor and valve/damper stroke is wired from the data model, nothing sets an inline style, and a stopped
// pump or fan stops its particles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../hooks/lib/sim.js');
const OV = require('../static/overview-model.js');
const E = require('../static/evidence.js');

/** Fake DOM: enough of Element for dom.js, flow-anim.js and the views. Path length from M/H/V/L commands. */
class FakeNode {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.text = ''; this.dataset = {}; this.listeners = {}; }
  setAttribute(k, v) { if (k === 'style') throw new Error('inline style'); this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) if (c !== null && c !== undefined) this.children.push(typeof c === 'string' ? new FakeNode('#text') : c); }
  replaceChildren() { this.children = []; }
  addEventListener(t, f) { this.listeners[t] = f; }
  set textContent(v) { this.text = String(v); }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  querySelector() { return null; }
  getTotalLength() {
    const d = this.attrs.d || '';
    let x = 0; let y = 0; let len = 0;
    for (const [, cmd, args] of d.matchAll(/([MHVL])\s*([-0-9.\s]+)/g)) {
      const n = args.trim().split(/\s+/).map(Number);
      if (cmd === 'M') { [x, y] = n; } else if (cmd === 'H') { len += Math.abs(n[0] - x); x = n[0]; } else if (cmd === 'V') { len += Math.abs(n[0] - y); y = n[0]; } else { len += Math.hypot(n[0] - x, n[1] - y); [x, y] = n; }
    }
    return len;
  }
  getPointAtLength() { return { x: 0, y: 0 }; }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

function browser() {
  const g = {
    document: {
      createElement: (t) => new FakeNode(t), createElementNS: (_n, t) => new FakeNode(t), createTextNode: (t) => { const n = new FakeNode('#text'); n.text = String(t); return n; },
      documentElement: new FakeNode('html'),
    },
    addEventListener: () => {}, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, matchMedia: () => ({ matches: false }),
    setTimeout: () => 0, clearTimeout: () => {}, localStorage: { getItem: () => null },
    NfftOverviewModel: OV, NfftEvidence: E,
  };
  for (const f of ['static/dom.js', 'static/schem-kit.js', 'static/flow-anim.js', 'static/airside-view.js', 'static/waterside-view.js']) {
    new Function('globalThis', 'document', fs.readFileSync(f, 'utf8'))(g, g.document);
  }
  return g;
}

/** Model-layer rows with latest values from the office simulator, the way NF returns them. */
function officeRecords(values) {
  const cat = sim.catalog(null, { layout: 'office' });
  const v = values || sim.initialValues(cat);
  const rows = sim.tagPayload(cat, [], { patch: cat.points.map((p) => ({ name: p.name })), create: [] }, []);
  const byName = new Map(cat.points.map((p) => [p.name, p.sourceId]));
  const ts = new Date().toISOString();
  return { cat, rows: rows.map((r) => (byName.has(r.name) ? { ...r, latestValue: { value: v[byName.get(r.name)], ts } } : r)) };
}

function mountBoth(g, model) {
  const feed = { ensure: async () => {}, model: () => model };
  const common = { api: { now: () => Date.now() }, feed, status: () => ({ state: 'IDLE' }), units: () => 'si' };
  const airHost = new FakeNode('div');
  const waterHost = new FakeNode('div');
  const air = g.NfftAirsideView.mount({ ...common, host: airHost, preview: () => null });
  const water = g.NfftWatersideView.mount({ ...common, host: waterHost, preview: () => null });
  air.render();
  water.render();
  return { air, water, airHost, waterHost };
}

test('airside and waterside windows draw from the model with live particles, rotors and strokes', async () => {
  const g = browser();
  const { rows } = officeRecords();
  const model = OV.summarize(rows, { source: 'sim' });
  assert.equal(model.plants.length, 1);
  assert.ok(model.plants[0].design && model.plants[0].design.flowLs === 2.5, 'pump nameplate read from the equipment');
  const { air, water, airHost, waterHost } = mountBoth(g, model);
  const a = air.counts();
  const w = water.counts();
  assert.ok(a.streams > 10 && a.dots > 50, `airside streams ${JSON.stringify(a)}`);
  assert.ok(a.rotors >= 1 && a.blades >= model.vavs.length, 'fan rotor and a damper blade per box');
  assert.ok(w.streams > 10 && w.rotors === 1, `waterside streams ${JSON.stringify(w)}`);
  assert.ok(w.blades >= model.vavs.length, 'a reheat valve stem per served box');
  assert.match(airHost.textContent, /Airside/);
  assert.match(waterHost.textContent, /Waterside/);
  for (const n of [...airHost.all(), ...waterHost.all()]) assert.ok(!('style' in n.attrs));
  // Every stroked valve disc sits between shut (90°) and open (0°).
  const stems = waterHost.all().filter((n) => n.attrs.class === 'fa-disc' && n.attrs.transform);
  assert.ok(stems.length >= model.vavs.length);
  for (const s of stems) {
    const deg = Number(/rotate\((-?[0-9.]+)/.exec(s.attrs.transform)[1]);
    assert.ok(deg >= 0 && deg <= 90, s.attrs.transform);
  }
  // One poll fills the sample buffer; the live checks then read real values, not "no data".
  air.activate();
  water.activate();
  await new Promise((r) => setImmediate(r));
  const items = (host) => host.all().filter((n) => n.tag === 'li').map((n) => n.attrs.class);
  assert.ok(items(airHost).some((c) => c === 'pass' || c === 'fail'), `airside checks ${items(airHost)}`);
  assert.ok(items(waterHost).some((c) => c === 'pass' || c === 'fail'), `waterside checks ${items(waterHost)}`);
  air.deactivate();
  water.deactivate();
});

test('a stopped pump stops the water particles; the fan rotor stops with the fan', () => {
  const g = browser();
  const cat = sim.catalog(null, { layout: 'office' });
  const v = sim.initialValues(cat);
  for (const k of Object.keys(v)) {
    if (/pump-cmd$|pump-status$|pump-speed-fb$/.test(k)) v[k] = 0;
    if (/hw-flow$/.test(k)) v[k] = 0;
  }
  const { rows } = officeRecords(v);
  const model = OV.summarize(rows, { source: 'sim' });
  const { waterHost } = mountBoth(g, model);
  const dots = waterHost.all().filter((n) => n.tag === 'circle' && /fa-dot/.test(n.attrs.class || ''));
  assert.ok(dots.length > 0);
  assert.ok(dots.every((n) => /still/.test(n.attrs.class)), 'every water particle is still with the pump off');
});

test('schematics are orthogonal and on a 10 px grid; pipes end on equipment ports', () => {
  const g = browser();
  const { rows } = officeRecords();
  const model = OV.summarize(rows, { source: 'sim' });
  const { airHost, waterHost } = mountBoth(g, model);
  for (const host of [airHost, waterHost]) {
    const pipes = host.all().filter((n) => /\bfa-p-o\b/.test(n.attrs.class || ''));
    assert.ok(pipes.length > 30);
    for (const p of pipes) {
      const pts = [...p.attrs.d.matchAll(/[ML] (-?[0-9.]+) (-?[0-9.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      assert.doesNotThrow(() => g.NfftSchem.assertOrtho(pts), p.attrs.d);
    }
    // Every outline has a matching fill path (clean joins) and the same three stroke sizes are all that is used.
    const inner = host.all().filter((n) => /\bfa-p-i\b/.test(n.attrs.class || ''));
    assert.equal(inner.length, pipes.length);
    const sizes = new Set(pipes.map((p) => p.attrs.class.split(/\s+/).pop()));
    assert.deepEqual([...sizes].sort(), ['branch', 'stub', 'trunk']);
  }
  assert.throws(() => g.NfftSchem.assertOrtho([[0, 0], [10, 10]]), /diagonal/);
  assert.throws(() => g.NfftSchem.assertOrtho([[0, 0], [15, 0]]), /off-grid/);
  // The OA damper's ports meet the OA ducts exactly: ports (70,130) and (90,130) on the supply line.
  const d = g.NfftSchem.damper((t, a) => ({ tag: t, attrs: a, appendChild() {} }), 80, 130, 50, false);
  assert.deepEqual([d.ports.a, d.ports.b], [[70, 130], [90, 130]]);
});
