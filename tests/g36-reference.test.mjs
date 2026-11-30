// Guideline 36 trim and respond reference port: each case mirrors the behaviour of the original program block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TR = require('../hooks/lib/apps/airside-g36/reference/trim_respond.js');
const { pt } = TR;
const MIN = 60000;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('T&R variable table lists the eleven Guideline 36 Table 5.1.14.3 variables', () => {
  assert.deepEqual(TR.TR_VARIABLES.map((v) => v.name), ['Device', 'SP0', 'SPmin', 'SPmax', 'Td', 'T', 'I', 'R', 'SPtrim', 'SPres', 'SPres-max']);
});

test('zone requests: pressure ladder 3 / 2 / 1 with 60 s persistence and 95/85 % hysteresis', () => {
  const g = TR.createZoneRequestGenerator();
  const at = (damper, flow, sp) => g.step({ damper: pt(damper), flow: pt(flow), flowSp: pt(sp) }).pressureRequests;
  // ratio 0.4, damper 100: 1 request until 60 s of persistence, then 3
  const seq = [];
  for (let k = 0; k < 6; k += 1) seq.push(at(100, 40, 100));
  assert.deepEqual(seq, [1, 1, 1, 1, 1, 3]);
  // ratio 0.6 (between 0.5 and 0.7): high timer resets, med timer starts from zero
  const seq2 = [];
  for (let k = 0; k < 6; k += 1) seq2.push(at(100, 60, 100));
  assert.deepEqual(seq2, [1, 1, 1, 1, 1, 2]);
  // flow satisfied, damper 90: hysteresis holds 1 (last was 2, so no: hysteresis needs last == 1)
  assert.equal(at(90, 100, 100), 0);
  assert.equal(at(96, 100, 100), 1);
  assert.equal(at(90, 100, 100), 1);
  assert.equal(at(84, 100, 100), 0);
});

test('zone requests: bad or unwired pressure inputs give 0 and reset timers; setpoint 0 is invalid', () => {
  const g = TR.createZoneRequestGenerator();
  for (let k = 0; k < 5; k += 1) g.step({ damper: pt(100), flow: pt(10), flowSp: pt(100) });
  assert.equal(g.step({ damper: pt(100, 'fault'), flow: pt(10), flowSp: pt(100) }).pressureRequests, 0);
  assert.equal(g.state().pressHigh, 0);
  assert.equal(g.step({ damper: pt(120), flow: pt(10), flowSp: pt(100) }).pressureRequests, 0);
  assert.equal(g.step({ damper: pt(100), flow: pt(10), flowSp: pt(0) }).pressureRequests, 0);
  assert.equal(g.step({ flow: pt(10), flowSp: pt(100) }).pressureRequests, 0);
});

test('zone requests: cooling 3 / 2 after the 60 s suppression and 120 s persistence; 1 on loop > 95 % until < 85 %', () => {
  const g = TR.createZoneRequestGenerator();
  const z = (t, sp, loop) => g.step({ zoneTemp: pt(t), zoneCoolingSp: pt(sp), zoneDemand: pt(loop) }).coolingRequests;
  const seq = [];
  for (let k = 0; k < 20; k += 1) seq.push(z(27, 23.5, 50)); // +3.5 K
  // suppression ends on the 6th step (index 5); 120 s persistence counts from there: index 5 + 11 = 16
  assert.equal(seq.indexOf(3), 16);
  assert.ok(seq.slice(0, 16).every((r) => r === 0));
  const g2 = TR.createZoneRequestGenerator();
  const seq2 = [];
  for (let k = 0; k < 20; k += 1) seq2.push(g2.step({ zoneTemp: pt(25.6), zoneCoolingSp: pt(23.5), zoneDemand: pt(50) }).coolingRequests);
  assert.equal(seq2.indexOf(2), 16);
  const g3 = TR.createZoneRequestGenerator();
  const lp = (v) => g3.step({ zoneTemp: pt(23), zoneCoolingSp: pt(23), zoneDemand: pt(v) }).coolingRequests;
  assert.deepEqual([lp(96), lp(90), lp(86), lp(84), lp(90)], [1, 1, 1, 0, 0]);
});

test('zone requests: IP thresholds (5 / 3 F) and sanity range; missing loop output disables cooling requests', () => {
  const g = TR.createZoneRequestGenerator({ units: 'IP' });
  let r = 0;
  for (let k = 0; k < 20; k += 1) r = g.step({ zoneTemp: pt(80), zoneCoolingSp: pt(74), zoneDemand: pt(50) }).coolingRequests;
  assert.equal(r, 3);
  const g2 = TR.createZoneRequestGenerator();
  for (let k = 0; k < 20; k += 1) r = g2.step({ zoneTemp: pt(30), zoneCoolingSp: pt(23) }).coolingRequests;
  assert.equal(r, 0, 'the original block needs a valid loop output for any cooling request');
  assert.match(g2.step({ zoneTemp: pt(30), zoneCoolingSp: pt(23), zoneDemand: pt(10) }).tempTrace, /^Req=0 dT=7C/);
});

test('duct static T&R: fan off drives SP0; startup delay holds SP0; then trims each T and responds above I', () => {
  const tr = TR.createDuctStaticTR({ units: 'IP' });
  const cfg = { SP0: pt(1.0), SPmin: pt(0.4), SPmax: pt(1.5), StartUpDelayMinutes: pt(5), UpdateMinutes: pt(2), Ignore: pt(2), SPtrim: pt(-0.04), SPres: pt(0.06), SPResMax: pt(0.15) };
  let t = 0;
  const step = (fan, R, dt = 10000) => { t += dt; return tr.step({ nowMs: t, fanRunCmd: pt(fan), totalRequests: pt(R), config: cfg }); };
  assert.equal(step(false, 0).value, 1.0);
  let o = step(true, 0);
  assert.equal(o.action, 'startup');
  for (let k = 0; k < 29; k += 1) o = step(true, 0);
  assert.equal(o.action, 'startup');
  o = step(true, 0); // 300 s after fan on
  assert.equal(o.action, 'trim');
  near(o.value, 0.96);
  assert.equal(o.status, 'ok');
  o = step(true, 0);
  assert.equal(o.action, 'wait');
  o = step(true, 10, 110000);
  assert.equal(o.action, 'respond');
  near(o.value, 0.96 + 0.15); // min(0.06 * 8, 0.15)
  o = step(true, 3, 120000);
  near(o.value, 1.11 + 0.06);
  for (let k = 0; k < 30; k += 1) o = step(true, 0, 120000);
  near(o.value, 0.4);
});

test('duct static T&R: bad fan or request status soft-reboots to SP0 with fault, then restarts the delay', () => {
  const tr = TR.createDuctStaticTR();
  let t = 0;
  const run = (fan, R, dt = 10000) => { t += dt; return tr.step({ nowMs: t, fanRunCmd: fan, totalRequests: R, config: { StartUpDelayMinutes: pt(0) } }); };
  run(pt(true), pt(0));
  let o = run(pt(true), pt(0));
  assert.equal(o.action, 'trim');
  o = run(pt(true, 'fault'), pt(0));
  assert.equal(o.status, 'fault');
  near(o.value, TR.DSP_DEFAULTS_SI.SP0);
  assert.match(o.trace, /^RESTART: fanRunCmd not Ok/);
  o = run(pt(true), pt(0));
  assert.equal(o.action, 'startup');
  o = run(pt(true), null, 130000);
  assert.equal(o.status, 'fault');
  assert.match(o.trace, /totalRequests not Ok/);
});

test('SAT T&R: T-max trims up toward SPmax, responds down by at most SPres-max, and the OAT reset applies', () => {
  const cfg = { SP0: pt(65), SPmin: pt(55), SPmax: pt(65), OatMin: pt(60), OatMax: pt(70), StartUpDelayMinutes: pt(0), UpdateMinutes: pt(2), Ignore: pt(2), SPtrim: pt(0.2), SPres: pt(-0.3), SPResMax: pt(-1.0) };
  const tr = TR.createSatTR({ units: 'IP', config: cfg });
  let t = 0;
  const step = (R, oat = 55, dt = 120000) => { t += dt; return tr.step({ nowMs: t, fanRunCmd: pt(true), outsideAirTemp: pt(oat), totalRequests: pt(R), config: cfg }); };
  step(0);
  let o = step(10);
  assert.equal(o.action, 'respond');
  near(o.tMax, 64); // max(-0.3 * 8, -1.0) = -1.0
  o = step(3);
  near(o.tMax, 63.7);
  o = step(0);
  near(o.tMax, 63.9);
  near(o.value, 63.9); // OAT 55 <= OatMin: SP = T-max
  o = step(0, 65);
  near(o.value, (64.1 + 55) / 2, 1e-9); // halfway between T-max and SPmin at OAT 65
  o = step(0, 75);
  near(o.value, 55);
});

test('SAT T&R: bad OAT soft-reboots; fan off resets T-max and output to SP0', () => {
  const tr = TR.createSatTR();
  let t = 0;
  const run = (fan, oat, R) => { t += 120000; return tr.step({ nowMs: t, fanRunCmd: fan, outsideAirTemp: oat, totalRequests: R, config: { StartUpDelayMinutes: pt(0) } }); };
  run(pt(true), pt(10), pt(10));
  let o = run(pt(true), pt(10), pt(10));
  assert.ok(o.tMax < TR.SAT_DEFAULTS_SI.SPmax);
  o = run(pt(true), pt(10, 'stale'), pt(10));
  assert.equal(o.status, 'fault');
  near(o.tMax, TR.SAT_DEFAULTS_SI.SPmax);
  o = run(pt(false), pt(10), pt(0));
  near(o.value, TR.SAT_DEFAULTS_SI.SPmax);
});

test('plant request counter: parallel timers, valve latch, fan gate and per-side faults', () => {
  const c = TR.createPlantRequestCounter({ units: 'IP', startMs: 0 });
  let t = 0;
  const step = (sat, sp, cv, hv, fan = true, dt = 10000) => { t += dt; return c.step({ nowMs: t, fanStatus: pt(fan), supplyAirTemp: pt(sat), supplyAirTempSetpoint: pt(sp), coolValveCommand: cv === undefined ? undefined : pt(cv), heatValveCommand: hv === undefined ? undefined : pt(hv) }); };
  let o;
  for (let k = 0; k < 30; k += 1) o = step(67, 55, 50); // +12 F
  assert.equal(o.coolingRequests, 2, 'failing after 300 s');
  for (let k = 0; k < 30; k += 1) o = step(67, 55, 50);
  assert.equal(o.coolingRequests, 3, 'critical after 600 s');
  o = step(62, 55, 50); // +7 F keeps failing progress
  assert.equal(o.coolingRequests, 2);
  o = step(55, 55, 96);
  assert.equal(o.coolingRequests, 1);
  o = step(55, 55, 90);
  assert.equal(o.coolingRequests, 1, 'latched until below 85 %');
  o = step(55, 55, 84);
  assert.equal(o.coolingRequests, 0);
  assert.equal(o.heatingTrace, 'Config: No Heating Coil Wired');
  o = step(55, 55, 50, undefined, false);
  assert.equal(o.coolingTrace, 'System Status: Fan OFF - Monitoring Disabled');
  const c2 = TR.createPlantRequestCounter();
  o = c2.step({ nowMs: 1, fanStatus: pt(true), supplyAirTemp: pt(13, 'fault'), supplyAirTempSetpoint: pt(13), coolValveCommand: pt(50) });
  assert.equal(o.coolingTrace, 'Fault: Sensor or Valve Data Invalid');
  o = c2.step({ nowMs: 2, supplyAirTemp: pt(13), supplyAirTempSetpoint: pt(13), coolValveCommand: pt(50) });
  assert.equal(o.coolingRequests, 0, 'unwired fan status reads off');
});

test('plant request counter: the time step is clamped to 60 s', () => {
  const c = TR.createPlantRequestCounter({ startMs: 0 });
  c.step({ nowMs: 3600000, fanStatus: pt(true), supplyAirTemp: pt(20), supplyAirTempSetpoint: pt(13), coolValveCommand: pt(50) });
  assert.equal(c.state().cool.fail, 60);
});

test('chiller enable: N valves, request at threshold, clear at 10 %, min off and min on times', () => {
  const e = TR.createChillerPlantEnable();
  const step = (valves, cfg) => e.step({ valves: valves.map((v) => (v === null ? null : pt(v))), config: cfg });
  let o = step([96, 96, 50], { minOffTimeMinutes: pt(5) });
  assert.equal(o.writeBack.minOffTimeMinutes, 10);
  assert.equal(o.totalRequests, 2);
  assert.equal(o.chillerEnableCommand, false);
  for (let k = 0; k < 59; k += 1) o = step([96, 96, 50]);
  assert.equal(o.chillerEnableCommand, true, 'started once off time reached 600 s');
  o = step([50, 50, 50]);
  assert.equal(o.totalRequests, 2, 'held between thresholds');
  o = step([5, 5, 5]);
  assert.equal(o.totalRequests, 0);
  assert.equal(o.chillerEnableCommand, true, 'min on time not met');
  for (let k = 0; k < 60; k += 1) o = step([5, 5, 5]);
  assert.equal(o.chillerEnableCommand, false);
  o = step([null, null]);
  assert.equal(o.trace, 'No AHU inputs wired. Chiller forced OFF.');
  o = step([96], { requestThresholdPct: pt(20) });
  assert.equal(o.writeBack.requestThresholdPct, 30);
});

test('HW supply temperature T&R: SP0 on activation, trims, responds by min(effR * res, max), faults to SP0', () => {
  const h = TR.createHwSupplyTempTR({ units: 'IP', startMs: 0 });
  let t = 0;
  const cfg = { ignoredReq: pt(0), stepMinutes: pt(5) };
  const step = (R, dt = 300000, en = true, on = true) => { t += dt; return h.step({ nowMs: t, enable: pt(en), plantProvenOn: pt(on), totalHwResetReq: R === null ? null : pt(R), config: cfg }); };
  let o = step(0);
  assert.equal(o.action, 'init');
  assert.equal(o.value, 150);
  o = step(0);
  assert.equal(o.value, 148);
  o = step(1);
  assert.equal(o.value, 151);
  o = step(5);
  assert.equal(o.value, 158);
  o = step(0, 60000);
  assert.equal(o.action, 'wait');
  o = step(null);
  assert.equal(o.status, 'fault');
  assert.equal(o.value, 150);
  o = step(0, 300000, true, false);
  assert.equal(o.action, 'inactive');
  for (let k = 0; k < 40; k += 1) { o = step(0); }
  assert.equal(o.value, 90);
});

test('HW T&R SI defaults are the original IP values converted', () => {
  near(TR.HW_SI.SP0, (150 - 32) / 1.8);
  near(TR.HW_SI.TRIM, -2 / 1.8);
});

test('CHW plant reset: starts at 100 %, holds Td, trims through temperature then DP, responds with capped steps', () => {
  const r = TR.createChwPlantReset({ units: 'IP', startMs: 0 });
  let t = 0;
  const cfg = { ignoredReq: pt(0), startDelayMinutes: pt(15), stepMinutes: pt(5), spTrim: pt(-10), spRespond: pt(3), spRespondMax: pt(7) };
  const step = (R, dt) => { t += dt; return r.step({ nowMs: t, enable: pt(true), totalChwResetRequests: pt(R), config: cfg }); };
  let o = step(0, 10000);
  assert.equal(o.plantResetOut, 100);
  assert.equal(o.chwstSpOut, 42);
  assert.equal(o.chwDpSpOut, 25);
  o = step(0, 10 * MIN);
  assert.equal(o.action, 'startup');
  o = step(0, 5 * MIN);
  assert.equal(o.plantResetOut, 90);
  near(o.chwstSpOut, 55 - 0.8 * 13);
  for (let k = 0; k < 4; k += 1) o = step(0, 5 * MIN);
  assert.equal(o.plantResetOut, 50);
  assert.equal(o.chwstSpOut, 55);
  assert.equal(o.chwDpSpOut, 25);
  o = step(0, 5 * MIN);
  assert.equal(o.stage, 'Stg1 (DP Reset)');
  near(o.chwDpSpOut, 10 + 0.8 * 15);
  o = step(4, 5 * MIN);
  assert.equal(o.plantResetOut, 47);
  o = step(1, 5 * MIN);
  assert.equal(o.plantResetOut, 50);
  o = r.step({ nowMs: t + 1, enable: pt(true), totalChwResetRequests: pt(0, 'fault'), config: cfg });
  assert.equal(o.plantResetOut, 100);
  assert.equal(o.action, 'fault');
});

test('CHW loop mapping swaps an inverted DP range and clamps the loop', () => {
  const m = TR.chwMap(150, { dpMin: 25, dpMax: 10, stMin: 6, stMax: 12 });
  assert.equal(m.loop, 100);
  assert.equal(m.dp, 25);
  assert.equal(m.st, 6);
});
