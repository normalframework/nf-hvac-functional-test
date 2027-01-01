// A device for the tests of the edge service: the platform double, a clock that only the test moves, and any number of instances. No equipment.
'use strict';
const path = require('node:path');
const edge = path.resolve(__dirname, '..', '..', 'energyplus-twin', 'edge');
const service = require(path.join(edge, 'service.js'));
const nfPorts = require(path.join(edge, 'nf_ports.js'));
const { createOutputs } = require(path.join(edge, 'nf_outputs.js'));
const { createFakeOutputs } = require(path.join(edge, 'fake_outputs.js'));
const { createDouble } = require('./nf_edge_double.js');

const START = Date.UTC(2026, 0, 12, 12, 0, 5);
const MIN = 60000;
const toF = (c) => (c * 9) / 5 + 32;
const pin = (uuid, object) => ({ uuid, object, device: { id: '11', mac: '0b0b011' } });
const REVIEWED = {
  mode: 'field', tz: 'America/Chicago', schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }],
  zone: { name: 'MADE ZONE TEMP', pin: pin('u-zone', 'ai.301') }, heat: { name: 'MADE HEAT', pin: pin('u-heat', 'bo.401') }, cool: { name: 'MADE COOL', pin: pin('u-cool', 'bo.402') },
  approval: { by: 'a reviewer', valid_until: '2026-02-01T00:00:00Z' },
};

/** Switches on as a person does: look at the status, then lift the stop that it shows. */
const enable = async (edge, by = 'test') => edge.operate({ action: 'enable', by, stop: ((await edge.operate({ action: 'status' })).stop || {}).id });

/** A device: the platform double, a clock that only the test moves, and any number of instances of the service. */
function device({ config = REVIEWED, allowed = true } = {}) {
  const clock = { t: START, now() { return this.t; } };
  const nf = createDouble({ clock });
  const d = { clock, nf, zone: 21, logs: [], twin: null, made: 0, fake: createFakeOutputs({ clock }) };
  const points = nfPorts.createPoints(nf.http, clock);
  const store = nfPorts.createStore(nf.http);
  d.instance = (more = {}) => service.create({
    clock, store, instance: 'i' + (++d.made), fakeOutputs: d.fake, inputs: nfPorts.createInputs(nf.http, points), twin: d.twin, bench: d.bench,
    outputs: (c) => createOutputs(nf.http, points, c, { allowed, pause: async () => {} }), log: (e) => d.logs.push(e), ...more,
  });
  d.edge = d.instance();
  d.see = (at = clock.t) => nf.see('u-zone', toF(d.zone), at);
  d.minute = async (n = 1, { sensor = true, by = d.edge } = {}) => { let got; for (let i = 0; i < n; i++) { clock.t += MIN; if (sensor) d.see(); got = await by.tick(); } return got.status || got; };
  d.on = () => ({ heat: nf.array('u-heat')[11] === 1, cool: nf.array('u-cool')[11] === 1 });
  d.ready = async () => {
    await d.edge.operate({ action: 'configure', by: 'test', config });
    if (config.mode !== 'shadow') await enable(d.edge);
    clock.t += 700000; // longer than every waiting time
    d.see();
    await d.edge.tick();
    clock.t += 700000;
    return d;
  };
  return d;
}
/** What the twin server answers to readings that its live link takes, as in twin_server/api_live.py. `knows` says which points the link has. */
function taken(body, knows = () => true, session = 'made link') {
  const rows = JSON.parse(body || '{}').readings || [];
  const good = rows.filter((r) => knows(r.point));
  const names = (of) => [...new Set(of.map((r) => r.point))].sort();
  return { new: good.length, usable: good.length, duplicates: 0, refused: 0, marked: 0, unknown: rows.length - good.length, unknown_points: names(rows.filter((r) => !knows(r.point))), taken_points: names(good), session, live: null };
}

module.exports = { taken, START, MIN, toF, pin, REVIEWED, device, enable };
