// A bench with two relays, fan and heat, and a cooling that is only pretended. The platform is a double; nothing here reaches equipment.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { REVIEWED, pin, device } = require('./edge_device.js');
const { point } = require('./nf_edge_double.js');
const service = require('../../energyplus-twin/edge/service.js');

const { cool, schedule, ...rest } = REVIEWED;
const BENCH = { ...rest, pretend_cooling: true, fan: { name: 'MADE FAN', pin: pin('u-fan', 'bo.400') }, limits: { min_on_s: 0, min_off_s: 0, changeover_s: 0 } };
async function bench(config = BENCH) {
  const d = device({ config });
  d.nf.points.push(point('u-fan', 'MADE FAN', 'bo.400', 11));
  d.relays = () => [d.nf.array('u-fan')[11], d.nf.array('u-heat')[11]];
  d.zone = 22.2;
  await d.ready();
  d.nf.log.length = 0;
  return d;
}
const written = (d) => d.nf.log.filter((l) => /command\/(write|clear)$/.test(l[1])).map((l) => l[1].split('/').pop() + ' ' + (l[2].writes || l[2].clears)[0].point.uuid);
const set = (d, c) => d.edge.operate({ action: 'hold', setpoint_c: c, by: 'page' });
/** Lets the watch look around `looks` times; `at` says what happens before which look. */
const watch = async (d, looks, at = {}) => { let i = 0; await d.edge.watch(d.clock.t + looks * 1000, async (ms) => { if (at[i]) await at[i](); i++; d.clock.t += ms; }); };

test('72 °F without a schedule: heat brings the fan first, and the fan goes off last', async () => {
  const d = await bench();
  assert.deepEqual(d.relays(), [null, null]);
  d.zone = 20;
  let s = await d.minute();
  assert.deepEqual([d.relays(), s.on, s.setpoints.source], [[1, 1], { heat: true, cool: false, fan: true }, 'default']);
  d.zone = 22.3;
  s = await d.minute();
  assert.deepEqual([d.relays(), s.on], [[null, null], { heat: false, cool: false, fan: false }]);
  assert.deepEqual(written(d), ['write u-fan', 'write u-heat', 'clear u-heat', 'clear u-fan']);
});

test('a press switches the relays within a second, in the same minute and the same instance', async () => {
  const d = await bench();
  await d.minute();
  const ticks = d.nf.stored(service.KEYS.status).counts.ticks, seen = [];
  await watch(d, 20, { 3: () => set(d, 25), 4: () => seen.push(d.relays()), 9: () => set(d, 20), 10: () => seen.push(d.relays()) });
  assert.deepEqual(seen, [[1, 1], [1, null]]); // at 20 °C the room is too warm: the fan runs for the cooling that is pretended
  const s = d.nf.stored(service.KEYS.status);
  assert.deepEqual([s.counts.ticks, s.counts.missed, s.on], [ticks, d.nf.stored(service.KEYS.state).counts.missed, { heat: false, cool: true, fan: true }]);
});

test('an order that came while the minute was at work is not left for the next one, and one from before it is not done twice', async () => {
  const d = await bench();
  await set(d, 25);
  d.clock.t += 1000;
  await d.minute();
  const looks = () => d.nf.log.filter((l) => l[1] === '/api/v1/bacnet/readproperty').length, before = looks();
  await watch(d, 3);
  assert.equal(looks(), before);
  d.clock.t += 500;
  await set(d, 20);
  await watch(d, 1);
  assert.deepEqual(d.relays(), [1, null]);
});

test('pretended cooling writes nothing for itself and says what it is', async () => {
  const d = await bench();
  d.zone = 26;
  const s = await d.minute();
  assert.deepEqual([s.on.cool, s.relays.cool.pretend, s.relays.cool.object, written(d)], [true, true, null, ['write u-fan']]);
  assert.equal((await d.minute()).on.cool, true);
  const off = await d.edge.operate({ action: 'disable', by: 'page' });
  assert.deepEqual([off.ok, d.relays()], [true, [null, null]]);
});

test('no heat without the fan: taken by another program, or not answering', async () => {
  const d = await bench();
  d.nf.array('u-fan')[7] = 0;
  d.zone = 19;
  let s = await d.minute();
  assert.deepEqual([s.on.heat, s.block.heat.code, d.relays()], [false, 'fan', [null, null]]);
  d.nf.array('u-fan')[7] = null;
  s = await d.minute();
  assert.deepEqual(d.relays(), [1, 1]);
  d.nf.array('u-fan')[7] = 0; // somebody takes it while the heat is on
  s = await d.minute();
  assert.deepEqual([s.on.heat, d.nf.array('u-heat')[11]], [false, null]);
  d.nf.array('u-fan')[7] = null;
  d.nf.stuck.add('u-fan');
  await d.edge.operate({ action: 'disable', by: 'page' });
  const e = await bench();
  e.nf.stuck.add('u-fan');
  e.zone = 19;
  assert.deepEqual([(await e.minute()).on.heat, e.relays()], [false, [null, null]]);
});

test('EnergyPlus is told what the relays do; the fan stays with the page', async () => {
  const d = device({ config: BENCH });
  const sent = [];
  d.twin = { push: async (rows) => { sent.push(rows.map((r) => [r.point, r.value])); return { sent: rows.length }; } };
  d.edge = d.instance();
  d.nf.points.push(point('u-fan', 'MADE FAN', 'bo.400', 11));
  await d.ready();
  d.zone = 20;
  await d.minute();
  const last = Object.fromEntries(sent.at(-1));
  assert.deepEqual([last.heat_relay, last.unit_enable, 'fan_relay' in last, 'cool_relay' in last], [1, 1, false, false]);
  assert.equal(d.nf.stored(service.KEYS.values).values.fan_relay.value, 1);
});
