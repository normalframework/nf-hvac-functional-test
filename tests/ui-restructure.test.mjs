import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OV = require('../static/overview-model.js');

function loadBrowser(file) {
  const g = { NfftDom: {} };
  new Function('globalThis', fs.readFileSync(file, 'utf8'))(g);
  return g;
}

test('sequence view: the code viewer cuts out exactly the function behind a state', () => {
  const { NfftSequenceView: S } = loadBrowser('static/sequence-view.js');
  const runner = fs.readFileSync('hooks/lib/core/sequence/runner.js', 'utf8');
  const cut = S.extract(runner, 'precheck');
  assert.ok(cut);
  assert.match(cut.lines.join('\n'), /async precheck\(\)/);
  assert.match(cut.lines.join('\n'), /fan_not_stable/);
  assert.ok(!cut.lines.join('\n').includes('async writeStep('), 'stops at the end of the method');
  const plan = fs.readFileSync('hooks/lib/apps/functional-test/airside/plan_airside.js', 'utf8');
  assert.match(S.extract(plan, 'RECIRC_WRITES').lines.join('\n'), /outdoor_air_intake_damper_position_command/);
  // Every mapped symbol exists in its file.
  for (const byState of Object.values(S.CODE)) {
    for (const list of Object.values(byState)) {
      for (const [file, sym] of list) assert.ok(S.extract(fs.readFileSync(file, 'utf8'), sym), `${sym} in ${file}`);
    }
  }
});

test('overview model: the source switch keeps sim or live equipment, and boxes group by their air handler', () => {
  const rec = (id, markers, extra = {}) => ({ pointType: 'EQUIPMENT', name: id, attrs: { id, dis: id, markers, ...extra } });
  const records = [
    rec('nfft-sim-rtu-1', 'equip,ahu'), rec('nfft-sim-vav-1-01', 'equip,vav', { airRef: 'nfft-sim-rtu-1', floor: '1' }),
    rec('ahu-real', 'equip,ahu'), rec('vav-real', 'equip,vav', { airRef: 'ahu-real', floor: '3' }),
  ];
  const sim = OV.summarize(records, { source: 'sim' });
  assert.deepEqual(sim.ahus.map((c) => c.id), ['nfft-sim-rtu-1']);
  assert.deepEqual(Object.keys(sim.floors), ['1']);
  assert.deepEqual(sim.servedBy['nfft-sim-rtu-1'].map((c) => c.id), ['nfft-sim-vav-1-01']);
  const live = OV.summarize(records, { source: 'live' });
  assert.deepEqual(live.vavs.map((c) => c.id), ['vav-real']);
  assert.equal(OV.summarize(records).counts.ahus, 2);
});

test('page: Overview, Operating point and the weekly grid are gone; the new tabs are there', () => {
  const html = fs.readFileSync('static/index.html', 'utf8');
  for (const tab of ['sim', 'airside', 'waterside', 'machine', 'schedule', 'history']) assert.match(html, new RegExp(`data-tab="${tab}"`));
  for (const gone of ['data-tab="overview"', 'data-tab="opoint"', 'id="weekGrid"', 'data-tab="equipment"']) assert.ok(!html.includes(gone), gone);
  assert.ok(fs.existsSync('static/week-grid.js'), 'the weekly grid widget code is kept for reuse');
});

test('page: Airside and Waterside are separate windows, each with its own state machine; suites split the sequences', () => {
  const html = fs.readFileSync('static/index.html', 'utf8');
  for (const id of ['airView', 'airMachine', 'waterView', 'waterMachine', 'seqView', 'seqViewW', 'suiteSeg']) assert.match(html, new RegExp(`id="${id}"`));
  for (const f of ['flow-anim.js', 'airside-view.js', 'waterside-view.js']) {
    assert.match(html, new RegExp(`src="${f}"`));
    // nfft-manifest.json is the deploy file list kept outside git; check it only where it exists (not in CI).
    if (fs.existsSync('nfft-manifest.json')) assert.match(fs.readFileSync('nfft-manifest.json', 'utf8'), new RegExp(`static/${f}`));
  }
  assert.ok(html.indexOf('src="flow-anim.js"') < html.indexOf('src="airside-view.js"'));
  assert.ok(!html.includes('id="waterPlant"'));
  const { NfftSequenceView: S } = loadBrowser('static/sequence-view.js');
  assert.deepEqual(S.SUITES.airside.steps, ['ahu.recirc', 'vav.max_cool']);
  assert.deepEqual(S.SUITES.waterside.steps, ['hw.pump_dp', 'hw.reheat_max', 'hw.boiler_enable']);
  assert.ok(S.SUITES.waterside.match('hw.reheat_max') && !S.SUITES.waterside.match('vav.max_cool'));
  assert.ok(S.CODE['hw.reheat_max'].PRECHECK.some(([, sym]) => sym === 'airsideFirstGate'));
});

test('overview model: nameplate design values from equipment attributes, SI', () => {
  assert.deepEqual(OV.nameplate({ designFlow: '2.5 L/s', designHead: '140 kPa' }), { flowLs: 2.5, headKpa: 140, pressurePa: null });
  const imp = OV.nameplate({ designFlow: '40 gpm', designHead: '20 psi' });
  assert.ok(Math.abs(imp.flowLs - 2.5236) < 0.01 && Math.abs(imp.headKpa - 137.9) < 0.1);
  assert.ok(Math.abs(OV.nameplate({ designFlow: '1000 cfm' }).flowLs - 471.9) < 0.1);
  assert.equal(OV.nameplate({}), null);
});

test('page: every browser global the Airside and Waterside windows read is loaded before them', () => {
  const html = fs.readFileSync('static/index.html', 'utf8');
  const order = [...html.matchAll(/<script defer src="([^"]+)"/g)].map((m) => m[1]);
  const before = (a, b) => assert.ok(order.indexOf(a) >= 0 && order.indexOf(a) < order.indexOf(b), `${a} before ${b}`);
  for (const view of ['airside-view.js', 'waterside-view.js']) {
    for (const dep of ['dom.js', 'overview-model.js', 'evidence.js', 'schem-kit.js', 'flow-anim.js']) before(dep, view);
    // And the globals each view reads at mount are all defined by one of those files.
    const text = fs.readFileSync(`static/${view}`, 'utf8');
    for (const [, name] of text.matchAll(/g\.(Nfft[A-Za-z]+)/g)) {
      const owner = order.find((f) => fs.existsSync(`static/${f}`) && new RegExp(`(?:root|g)\\.${name}\\s*=|\\b${name}\\s*=`).test(fs.readFileSync(`static/${f}`, 'utf8')));
      assert.ok(owner, `${name} is defined by a script on the page`);
    }
  }
});
