// Fault-injection harness for the boptest-twin hook: fake BOPTEST over fetch, fake NF point writer. No network.
'use strict';
const path = require('node:path');
const HOOK = process.env.TWIN_HOOK || path.resolve(__dirname, '../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/hooks/boptest_twin.js');

const deferred = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; };
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** A new hook process: module state starts from zero, like a restarted NF worker. */
function freshHook() {
  delete require.cache[require.resolve(HOOK)];
  return require(HOOK);
}

const NAMES = { zone: 'reaTZon_y', out: 'weaSta_reaWeaTDryBul_y', sup: 'reaTSup_y', hp: 'reaPHeaPum_y', floor: 'reaQFloHea_y',
  sched: 'reaTSetHea_y', value: 'oveTSet_u', activate: 'oveTSet_activate' };

/** Plant point names of a case profile. */
const namesOf = (p) => ({ zone: p.signals.zone_temp.point, out: p.signals.outdoor_temp.point, sup: p.signals.supply_water_temp.point,
  hp: p.signals.hp_power.point, floor: p.signals.floor_heat.point, sched: p.signals.schedule_setpoint.point,
  value: p.overwrite.value, activate: p.overwrite.activate });

class Plant {
  constructor({ zoneC = 20, nativeC = 21.2, names = NAMES } = {}) {
    this.names = names;
    this.inputs = { [names.value]: { Unit: 'K', Minimum: 278.15, Maximum: 308.15 }, [names.activate]: { Unit: null } };
    this.measurements = Object.fromEntries(['zone', 'out', 'sup', 'sched', 'hp', 'floor'].map((k, i) => [names[k], { Unit: i < 4 ? 'K' : 'W' }]));
    this.cases = [];
    Object.assign(this, { zoneC, nativeC, time: 0, advances: [], stops: [], selects: 0, live: new Set(), step: 0, zones: [], on: {} });
    this.sampleEdit = (s) => s;
  }

  install() { global.fetch = (url, init) => this.handle(url, init); return this; }

  sample(signals) {
    const n = this.names;
    const active = signals[n.activate] === 1;
    return this.sampleEdit({
      time: this.time, [n.zone]: 273.15 + this.zoneC, [n.out]: 271.15, [n.sup]: 305.15, [n.hp]: 2000, [n.floor]: 6000, [n.sched]: 294.15,
      [n.value]: active ? signals[n.value] : 273.15 + this.nativeC, [n.activate]: active ? 1 : 0,
    });
  }

  async handle(url, init = {}) {
    const [route, id] = new URL(url).pathname.slice(1).split('/');
    const reply = (code, body) => ({ ok: code < 300, status: code, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
    const ok = (payload) => reply(200, { status: 200, message: 'ok', payload });
    const fault = this.on[route] && (await this.on[route]({ id, init }));
    if (fault) return reply(fault.code, fault.body || '');
    if (route === 'version') return ok({ version: '0.9.0', test_double: true });
    if (route === 'testcases') { this.cases.push(id); const t = 'T' + (++this.selects); this.live.add(t); this.time = 1000; return reply(200, { testid: t }); }
    if (!this.live.has(id)) return reply(400, { errors: [{ msg: 'Invalid testid: ' + id }] });
    const body = init.body ? JSON.parse(init.body) : {};
    if (route === 'status') return reply(200, JSON.stringify('Running'));
    if (route === 'inputs') return ok(this.inputs);
    if (route === 'measurements') return ok(this.measurements);
    if (route === 'scenario') { this.scenario = body; return ok({}); }
    if (route === 'step') { if (init.method === 'PUT') this.step = body.step; return ok(this.step); }
    if (route === 'kpi') return ok({ ener_tot: 1, tdis_tot: 2 });
    if (route === 'stop') { this.stops.push(id); this.live.delete(id); return reply(200, 'stopped'); }
    if (route === 'advance') {
      this.advances.push(body);
      this.time += this.step;
      if (this.zones.length) this.zoneC = this.zones.shift();
      return ok(this.sample(body));
    }
    throw new Error('unexpected ' + url);
  }
}

/** NF point store. before(label) can delay or fail one write; unknown labels have no variable. */
class Points {
  constructor() { this.writes = []; this.values = new Map(); this.before = async () => {}; this.lookup = null; }

  get io() {
    return {
      globalVariables: { byLabel: (label) => (this.lookup ? this.lookup(label) : { uuid: 'u-' + label }) },
      sdk: { http: { post: async (p, { uuid, values }) => {
        const label = uuid.slice(2);
        if ((await this.before(label)) === 'drop') return { data: { success: false } };
        this.writes.push({ label, ...values[0] });
        this.values.set(label, values[0]);
        return { data: { success: true } };
      } } },
    };
  }
}

async function started(args = {}, plantOptions = {}) {
  const plant = new Plant(plantOptions).install();
  const points = new Points();
  const hook = freshHook();
  const run = (a) => hook({ ...points.io, args: a });
  await run({ action: 'start', boptest_url: 'http://plant', ...args });
  return { plant, points, hook, run };
}

module.exports = { namesOf, Plant, Points, started, freshHook, deferred, tick };
