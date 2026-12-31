import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StatusPanel } from '../components/ops/StatusPanel';
import { allPoints, type DevicePoint, pickPoint, type Pin, pinProblem } from './binding';
import { gateText, missing, NO_CONTRACT } from './contract';
import { type EdgeStatus, type Evidence, explain } from './ops';
import { readOnly, readPath } from './opsRead';
import { newestOf } from './useRealPoints';

const load = createRequire(import.meta.url);
const ports = load('../../../edge/nf_ports.js');
const { createOutputs } = load('../../../edge/nf_outputs.js');
const service = load('../../../edge/service.js');
const { createDouble } = load('../../../../tests/js/nf_edge_double.js');

const NOW = 1_800_000_000_000;
const point = (uuid: string, object: string, id = '11'): DevicePoint => ({ uuid, name: `MADE ${uuid}`, protocolId: object, attrs: { device_id: id }, hpldata: { deviceAddress: { mac: `0b${id}`, net: 0, adr: '' } } });
const free = () => ({ array: Array(16).fill(null) as (number | null)[], present: 0, slot: null, at: NOW - 3000 });
const relay = (uuid: string, object: string) => ({ wanted: `MADE ${uuid}`, pin: { uuid, object, device: { id: '11' } } as Pin, point: point(uuid, object), problem: '', code: '', read: free() });
const evidence = (page: Partial<Evidence['page']> = {}, more: Partial<Evidence> = {}): Evidence => ({
  now: NOW, host: 'edge', edge: null, edgeError: '', owner: { held: false }, feedback: {}, relays: { heat: relay('h', 'bo.401'), cool: relay('c', 'bo.402') },
  page: { runId: 'r', runText: 'running', active: true, clock: 'live', controls: true, house: true, controller: 'CDL', requested: { heat: 20, cool: 22 }, applied: true, band: true, simZone: { c: 19, at: NOW - 5000 }, stepSeconds: 60,
    decidedAt: NOW - 20000, call: { heating: true, cooling: false }, error: '', armed: true, relayMessage: '', relayError: false, leased: { heat: true, cool: false }, changedAt: { heat: NOW - 60000 }, ...page }, ...more,
});
const on = () => { const e = evidence(); e.relays.heat!.read = { ...free(), present: 1, slot: 12, array: Object.assign(Array(16).fill(null), { 11: 1 }) }; return e; };
/** A separate measurement that a person reviewed. */
const feedback = (more: Partial<NonNullable<Evidence['feedback']['heat']>> = {}) => ({ name: 'MADE CURRENT', value: 1, at: NOW - 4000, error: '', point: point('i', 'bi.501'), pin: { uuid: 'i', object: 'bi.501', device: { id: '11' } } as Pin, ...more });
const code = (e: Evidence, role: 'heat' | 'cool' = 'heat') => explain(role, e).first?.code;

describe('why is the heating off', () => {
  it('names the first gate, for each of them', () => {
    const off = (p: Partial<Evidence['page']>, m: Partial<Evidence> = {}) => code(evidence({ leased: { heat: false, cool: false }, ...p }, m));
    expect(off({ active: false, runId: null, runText: 'No run' })).toBe('no_run');
    expect(off({ decidedAt: NOW - 200000 })).toBe('decision_expired');
    expect(off({ clock: 'fast', armed: false })).toBe('fast_clock');
    expect(off({ armed: false })).toBe('not_armed');
    expect(off({ house: false })).toBe('other_building');
    expect(off({ call: { heating: false, cooling: false } })).toBe('deadband');
    expect(off({ simZone: { c: 19, at: NOW - 900000 } })).toBe('sensor_stale');
    expect(off({}, { owner: { held: true } })).toBe('other_owner');
    const with_ = (change: (e: Evidence) => void) => { const e = evidence({ leased: { heat: false, cool: false } }); change(e); return code(e); };
    expect(with_((e) => { e.relays.heat = { ...e.relays.heat!, point: null, code: 'point_ambiguous', problem: '2 points match' }; })).toBe('point_ambiguous');
    expect(with_((e) => { delete e.relays.heat; })).toBe('point_missing');
    expect(with_((e) => { e.relays.heat!.pin = undefined; })).toBe('not_approved');
    expect(with_((e) => { e.relays.heat!.pin!.device = { id: '12' }; })).toBe('wrong_device');
    expect(with_((e) => { e.relays.heat!.read!.array = []; })).toBe('no_priority_array');
    expect(with_((e) => { e.relays.heat!.read!.array![7] = 1; })).toBe('slot_occupied');
    expect(with_((e) => { e.relays.heat!.read = { problem: 'HTTP 503', code: 'communication' }; })).toBe('communication');
    const lost = on(); lost.relays.heat!.read!.array![4] = 0;
    expect(code(lost)).toBe('higher_priority');
    const dead = on(); dead.relays.heat!.read!.present = 0;
    expect(code(dead)).toBe('not_confirmed');
  });
  it('keeps request, call, lease, BACnet value and physical proof apart', () => {
    const x = explain('heat', on());
    expect(x.first).toBeNull();
    expect(x.chain).toEqual({ requested: true, called: true, leased: true, confirmed: true, physical: null });
    expect(x.answer).toMatch(/Whether the contact closed is not measured/);
    expect(x.steps.at(-1)).toMatchObject({ id: 'physical', state: 'unknown' });
    const proved = on(); proved.feedback.heat = feedback();
    expect(explain('heat', proved).chain.physical).toBe(true);
    expect(explain('heat', evidence({ call: null, decidedAt: null })).chain.called).toBeNull();
  });
  it('calls a measurement of off behind a commanded output a fault', () => {
    const e = on(); e.feedback.heat = feedback({ value: 0 });
    const x = explain('heat', e);
    expect([x.first?.code, x.chain.physical]).toEqual(['not_proved', false]);
    expect(x.answer).toMatch(/measurement at the terminal says off/);
    const idle = evidence({ leased: { heat: false, cool: false } }); idle.feedback.heat = feedback({ value: 0 });
    expect(explain('heat', idle).steps.at(-1)).toMatchObject({ state: 'ok', code: 'proved_off' });
  });
  it('does not say off about an output that was not read', () => {
    for (const p of [{ armed: false }, { armed: false, call: { heating: false, cooling: false } }, { active: false }]) {
      const e = evidence({ leased: { heat: false, cool: false }, ...p }); e.relays.heat!.read = null;
      const x = explain('heat', e);
      expect(x.answer).toMatch(/not known: it was not read/);
      expect(x.answer).not.toMatch(/stays off|is off/);
    }
  });
  it('says nothing of an output in the engineering workspace', () => {
    const x = explain('heat', evidence({ controls: false }, { host: 'engineering' }));
    expect([x.chain.leased, x.chain.confirmed]).toEqual([null, null]);
    expect(x.steps.some((s) => s.id === 'priority')).toBe(false);
  });
});

/** What a person sees, as text of one role. */
const shown = (e: Evidence, role: 'heat' | 'cool' = 'heat') => {
  const html = renderToStaticMarkup(createElement(StatusPanel, { e, unit: 'C', open: true }));
  const part = html.slice(html.indexOf(`data-testid="why-${role}"`), html.indexOf('</section>', html.indexOf(`data-testid="why-${role}"`)));
  const is = (label: string) => part.match(new RegExp(`data-is="(\\w+)"[^>]*>${label}: <b>(\\w+)</b>`))?.slice(1);
  return { html, title: part.match(/<summary>(.*?)<\/summary>/)![1].replace(/<!-- -->/g, ''), open: /<details open/.test(part), reads: is('BACnet reads on'), physical: is('Physically measured') };
};
const doubtful: [string, Partial<ReturnType<typeof feedback>>, string, RegExp][] = [
  ['stale', { at: NOW - 200000 }, 'feedback_not_current', /too old/],
  ['future', { at: NOW + 60000 }, 'feedback_not_current', /in the future/],
  ['without a time', { at: null }, 'feedback_not_current', /has no time/],
  ['without a value', { value: null, at: null }, 'feedback_missing', /gave no value/],
  ['a failed read', { error: 'history HTTP 503' }, 'feedback_missing', /HTTP 503/],
  ['from before the command', { at: NOW - 70000 }, 'feedback_not_current', /before the output was last switched/],
  ['from the moment of switching', { at: NOW - 58000 }, 'feedback_not_current', /moment of switching/],
  ['neither on nor off', { value: 2 }, 'feedback_not_binary', /neither on nor off/],
  ['half', { value: 0.5 }, 'feedback_not_binary', /neither on nor off/],
  ['not reviewed', { pin: undefined }, 'feedback_not_reviewed', /nobody has confirmed/],
  ['of another device', { point: point('i', 'bi.501', '12') }, 'feedback_not_reviewed', /reviewed was/],
  ['of an unknown source', { point: undefined }, 'feedback_not_reviewed', /not known/],
  ['the output itself', { point: point('h', 'bo.401'), pin: { uuid: 'h', object: 'bo.401', device: { id: '11' } } }, 'feedback_not_separate', /output itself/],
];

describe('what counts as proof', () => {
  it('shows on, off and unknown each as what it is, and opens the reasons when the output was not read', () => {
    expect(shown(on())).toMatchObject({ title: expect.stringMatching(/^Why is heating on\?/), open: false, reads: ['yes', 'yes'] });
    const off = evidence({ leased: { heat: false, cool: false }, armed: false });
    expect(shown(off)).toMatchObject({ title: expect.stringMatching(/^Why is heating off\?/), open: false, reads: ['no', 'no'] });
    for (const read of [null, { problem: 'HTTP 503', code: 'communication' }, { ...free(), present: null }, { ...free(), at: NOW - 200000 }, { ...free(), at: NOW + 60000 }, { ...free(), at: undefined }]) {
      const e = on(); e.relays.heat!.read = read;
      const s = shown(e);
      expect(s).toMatchObject({ title: expect.stringMatching(/^Why is heating not known to be on or off\?/), open: true, reads: ['unknown', 'unknown'] });
      expect(explain('heat', e).answer).toMatch(/Whether the output is on is not known: /);
      expect(explain('heat', e).answer).not.toMatch(/stays off|is off|reads it as on/);
    }
  });
  it('does not take a read from before the command for its confirmation', () => {
    const e = on(); e.relays.heat!.read!.at = NOW - 61000;
    expect(explain('heat', e).chain.confirmed).toBeNull();
    const unknown = on(); unknown.page.changedAt = {};
    expect(explain('heat', unknown)).toMatchObject({ chain: { confirmed: null }, doubt: { read: expect.stringMatching(/before or after the command/) } });
  });
  it.each(doubtful)('a measurement that is %s proves nothing, and is still shown with its age', (_, change, wanted, why) => {
    for (const value of change.value === undefined ? [1, 0] : [change.value]) {
      const e = on(); e.feedback.heat = feedback({ ...change, value });
      const x = explain('heat', e), s = shown(e);
      expect([x.chain.confirmed, x.chain.physical, x.steps.at(-1)!.state, x.steps.at(-1)!.code]).toEqual([true, null, 'unknown', wanted]);
      expect(x.first).toBeNull(); // and it accuses nobody of a fault
      expect(x.answer).toMatch(/not proved/);
      expect(s.physical).toEqual(['unknown', 'unknown']);
      const line = s.html.slice(s.html.indexOf('status-heat-measured')).replace(/<!-- -->/g, '');
      expect(line).toMatch(why);
      if (value !== null) expect(line).toContain(`last ${value === 1 ? 'on' : value === 0 ? 'off' : value}`);
    }
  });
  it('believes a fresh reviewed measurement from after the command, also when it contradicts', () => {
    const e = on(); e.feedback.heat = feedback();
    expect(shown(e).physical).toEqual(['yes', 'yes']);
    e.feedback.heat = feedback({ value: 0 });
    expect(shown(e).physical).toEqual(['no', 'no']);
    expect(explain('heat', e)).toMatchObject({ first: { code: 'not_proved' } });
    const stuck = evidence({ leased: { heat: false, cool: false }, changedAt: { heat: NOW - 60000 } }); stuck.feedback.heat = feedback();
    const x = explain('heat', stuck);
    expect([x.chain.confirmed, x.chain.physical, x.steps.at(-1)!.code]).toEqual([false, true, 'measures_on']);
    expect(x.answer).toMatch(/reads its heating output as off, but the measurement at the terminal says on/);
    stuck.feedback.heat = feedback({ at: NOW - 61000 }); // seen while it was still commanded
    expect(explain('heat', stuck).chain.physical).toBeNull();
  });
  it('judges by the clock of the device', () => {
    const e = on(); e.feedback.heat = feedback();
    e.now = NOW + 600000; e.page.decidedAt = e.now; e.page.simZone.at = e.now; e.deviceNow = NOW;
    expect(explain('heat', e).chain).toMatchObject({ confirmed: true, physical: true });
  });
  it('takes the newest sample whatever the order, and none from the future', () => {
    const at = (m: number, v: number) => ({ t: NOW + m * 60000, v });
    expect(newestOf([at(-1, 1), at(-3, 0)], NOW)).toMatchObject({ value: 1, last: 1, error: '' });
    expect(newestOf([at(-3, 1), at(9, 0)], NOW)).toMatchObject({ value: null, last: 0, error: expect.stringMatching(/future/) });
    expect(newestOf([at(-11, 1)], NOW)).toMatchObject({ value: null, last: 1, at: NOW - 660000 });
    expect(newestOf([], NOW)).toMatchObject({ value: null, last: null, at: null });
  });
});

/** The real service on the double, so that the page reads what the service really stores. */
async function stored(change: (nf: ReturnType<typeof createDouble>) => void = () => undefined, mode = 'field', zone = 60) {
  const nf = createDouble();
  const clock = { now: () => Date.now() };
  const points = ports.createPoints(nf.http, clock);
  const pin = (uuid: string, object: string) => ({ uuid, object, device: { id: '11', mac: '0b0b011' } });
  nf.see('u-zone', zone);
  const s = service.create({ clock, store: ports.createStore(nf.http), fakeOutputs: null, inputs: ports.createInputs(nf.http, points), outputs: (c: unknown) => createOutputs(nf.http, points, c, { allowed: true, pause: async () => undefined }) });
  await s.operate({ action: 'configure', by: 'made', config: { mode, schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }], limits: { min_off_s: 0, changeover_s: 0 },
    zone: { name: 'MADE ZONE TEMP', pin: pin('u-zone', 'ai.301') }, heat: { name: 'MADE HEAT', pin: pin('u-heat', 'bo.401') }, cool: { name: 'MADE COOL', pin: pin('u-cool', 'bo.402') }, approval: { by: 'made', valid_until: new Date(Date.now() + 1e8).toISOString() } } });
  if (mode !== 'shadow') await s.operate({ action: 'enable', by: 'made', stop: (await s.operate({ action: 'status' })).stop.id });
  change(nf);
  await s.tick();
  nf.log.length = 0;
  const served = await nf.serve();
  const bindings = [{ id: 'heat_call', real_point: 'MADE HEAT', pin: pin('u-heat', 'bo.401') }, { id: 'cool_call', real_point: 'MADE COOL', pin: pin('u-cool', 'bo.402') }];
  const found = await readPath(bindings, readOnly((u, i) => fetch(served.url + u, i)));
  served.close();
  const e = evidence({ active: false, leased: { heat: false, cool: false } }, { now: Date.now(), ...found });
  return { e, nf };
}

describe('the edge service as the page sees it', () => {
  it('shows the heating output of the service, and only reads', async () => {
    const { e, nf } = await stored();
    const x = explain('heat', e);
    expect(x).toMatchObject({ by: 'edge', first: null, chain: { requested: true, called: true, leased: true, confirmed: true, physical: null } });
    expect(e.owner).toMatchObject({ held: true });
    expect(nf.log.length).toBeGreaterThan(5);
    expect(nf.log.filter((l: string[]) => l[0] !== 'GET')).toEqual([]);
  });
  it('counts a measurement for the service only from after its write', async () => {
    const { e } = await stored();
    const wrote = e.edge!.changed_at!.heat!;
    expect(wrote).toBeGreaterThan(Date.now() - 30000);
    const judge = (at: number, now: number) => explain('heat', { ...e, now, feedback: { heat: feedback({ at }) }, relays: { ...e.relays, heat: { ...e.relays.heat!, read: { ...e.relays.heat!.read!, at: now } } } }).chain.physical;
    expect([judge(wrote - 1000, wrote + 40000), judge(wrote + 5000, wrote + 40000), judge(wrote + 20000, wrote + 40000)]).toEqual([null, null, true]);
  });
  it('keeps the made relay apart from a BACnet object, and shows a release that nobody saw', async () => {
    const { e } = await stored();
    e.edge = { ...e.edge!, mode: 'bench', relays: { kind: 'simulated relay', slot: 12, heat: { array: [], present: 1, at: Date.now(), holding: true } }, release: { state: 'unknown', at: Date.now(), text: 'The command could not be ended' } };
    e.feedback.heat = feedback({ at: Date.now() });
    const s = shown({ ...e, now: Date.now() });
    expect(s.html).toContain('Simulated relay reads on');
    expect([s.reads, s.physical]).toEqual([undefined, ['unknown', 'unknown']]);
    expect(s.html).toMatch(/data-testid="status-release" data-state="unknown" class="warn">Not known/);
  });
  it('gives the reason of the service when it is off', async () => {
    expect(code((await stored(undefined, 'shadow')).e)).toBe('shadow');
    expect(code((await stored((nf) => { nf.array('u-heat')[4] = 0; })).e)).toBe('priority_higher');
    expect(code((await stored(undefined, 'field', 72)).e)).toBe('deadband');
  });
  it('believes nothing of a service that went silent', async () => {
    const { e } = await stored();
    const x = explain('heat', { ...e, now: Date.now() + 3600000 });
    expect(x.first?.code).toBe('scheduler_silent');
    expect(x.chain).toMatchObject({ called: null, leased: false });
    expect(x.steps.find((s) => s.id === 'decision')?.state).toBe('unknown');
  });
  it('refuses another format, and reports it', async () => {
    const { nf } = await stored();
    const doc = nf.stored('energyplus-twin/edge/status');
    nf.keys.set('energyplus-twin/edge/status', Buffer.from(JSON.stringify({ ...doc, format: 'edge-status/v9' })).toString('base64'));
    const served = await nf.serve();
    const found = await readPath([], readOnly((u, i) => fetch(served.url + u, i)));
    served.close();
    expect(found.edge as EdgeStatus | null).toBeNull();
    expect(found.edgeError).toMatch(/edge-status\/v9/);
  });
  it('can not send anything else than a read', () => {
    const sent: string[] = [];
    const get = readOnly(async (u) => { sent.push(u); return new Response('{}'); });
    expect(() => get('/x', { method: 'POST' })).toThrow(/only read/);
    expect(() => get('/x', { body: 'x' })).toThrow(/only read/);
    expect(sent).toEqual([]);
  });
});

describe('points and devices', () => {
  it('reads every page and refuses a name that is on two devices', async () => {
    const nf = createDouble();
    const served = await nf.serve();
    const list = await allPoints('default', (u, i) => fetch(served.url + u, i));
    served.close();
    expect(list.length).toBe(nf.points.length);
    expect(list.length).toBeGreaterThan(200);
    expect(() => pickPoint(list, 'TWICE')).toThrow(/2 points match "TWICE" \(device 12, device 13\)/);
    expect(pickPoint(list, 'LATE POINT').uuid).toBe('u-late'); // on the second page
  });
  it('compares a point with its review as the edge service does', () => {
    const p = point('h', 'bo.401');
    const pins = [undefined, {}, { uuid: 'h', object: 'bo.401' }, { uuid: 'x', object: 'bo.401', device: { id: '11' } }, { uuid: 'h', object: 'bo.402', device: { id: '11' } }, { uuid: 'h', object: 'bo.401', device: {} },
      { uuid: 'h', object: 'bo.401', device: { net: 0 } }, { uuid: 'h', object: 'bo.401', device: { net: 5, id: '11' } }, { uuid: 'h', object: 'bo.401', device: { id: '12' } }, { uuid: 'h', object: 'bo.401', device: { mac: '0b11' } }, { uuid: 'h', object: 'bo.401', device: { id: '11', adr: 'x' } }];
    for (const pin of pins) expect(pinProblem(p, pin as Pin)).toBe(ports.pinProblem(p, pin));
    expect(pins.filter((pin) => pinProblem(p, pin as Pin) === '')).toHaveLength(1);
  });
});

describe('what the server can serve', () => {
  const old = { ...NO_CONTRACT, state: 'known' as const, version: '0.2.0', paths: new Set(['GET /api/runs', 'POST /api/runs', 'GET /api/runs/{}', 'GET /api/runs/{}/values', 'POST /api/runs/{}/inputs', 'POST /api/runs/{}/stop', 'GET /api/config', 'GET /api/calibration/guideline14']) };
  it('closes only what the server lacks, and says what', () => {
    for (const f of ['live', 'models', 'gl14'] as const) expect(gateText(old, f, 'the server')).toBe('');
    expect(missing(old, 'forecast')).toEqual(['GET /api/forecasts', 'POST /api/forecasts', 'GET /api/traces']);
    expect(missing({ ...old, paths: new Set([...old.paths].filter((c) => c !== 'POST /api/runs')) }, 'live')).toEqual(['POST /api/runs']); // the path alone is not enough
    expect(gateText(old, 'operator', 'the server')).toMatch(/version 0\.2\.0.*\/api\/diagnosis\/references/);
  });
  it('never takes silence for health', () => {
    expect(gateText({ ...NO_CONTRACT, state: 'silent', error: 'No answer' }, 'live', 'x')).toMatch(/does not answer/);
  });
});
