// Who may switch the outputs on: orders of several instances at the same time, each with its own view of the store. A made platform, no equipment.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { device, enable, REVIEWED } = require('./edge_device.js');
const edge = path.resolve(__dirname, '..', '..', 'energyplus-twin', 'edge');
const nfPorts = require(path.join(edge, 'nf_ports.js'));
const { createOutputs } = require(path.join(edge, 'nf_outputs.js'));
const { KEYS } = require(path.join(edge, 'service.js'));

/** A store that runs `then` once, just before the first write (of `key`, when given) lands. */
const slow = (d, then, key) => {
  const backend = nfPorts.createStore(d.nf.http, d.clock);
  let first = true;
  return { get: (k) => backend.get(k), set: async (k, v) => { if (first && (!key || k === key)) { first = false; d.clock.t += 100; await then(); } return backend.set(k, v); } };
};
const cold = async (d, n = 4) => { d.zone = 19.4; return d.minute(n); };

for (const action of ['hold', 'resume']) {
  test(action + ' that began before a stop does not switch the outputs on again', async () => {
    const d = await device().ready();
    let stop;
    const a = d.instance({ store: slow(d, async () => { stop = await d.edge.operate({ action: 'disable', by: 'stopper' }); }) });
    const answer = await a.operate({ action, heat_c: 20, cool_c: 24, by: 'user' });
    const tick = await cold(d);
    assert.equal(stop.release.state, 'confirmed');
    assert.deepEqual([answer.enable.on, tick.enable.on, tick.enable.by, d.on().heat], [false, false, 'stopper', false]);
  });
}

for (const action of ['disable', 'reset', 'configure']) {
  test('an enable that is overtaken by ' + action + ' stays without effect, and says so', async () => {
    const d = await device().ready();
    await d.edge.operate({ action: 'disable', by: 'test' });
    const a = d.instance({ store: slow(d, () => d.edge.operate({ action, by: 'stopper', config: REVIEWED })) });
    const got = await enable(a, 'late');
    assert.deepEqual([got.ok, got.enable.on], [false, false]);
    assert.match(got.text, /stop/);
    assert.deepEqual([(await cold(d)).enable.on, d.on().heat], [false, false]);
    assert.equal((await enable(d.edge, 'again')).ok, true); // a new one, over the new stop
    assert.equal((await cold(d, 14)).on.heat, true); // after a new configuration the longest wait applies
  });
}

test('an enable names the stop that it lifts, so one that was asked for earlier is refused', async () => {
  const d = await device().ready();
  const seen = (await d.edge.operate({ action: 'status' })).stop.id;
  await d.edge.operate({ action: 'disable', by: 'Ann' });
  await assert.rejects(d.edge.operate({ action: 'enable', by: 'late', stop: seen }), /another stop/);
  await assert.rejects(d.edge.operate({ action: 'enable', by: 'blind' }), /status/);
  assert.deepEqual([(await cold(d)).enable.on, d.on().heat], [false, false]);
});

test('two stops at once: whichever lands last, the outputs stay off', async () => {
  for (const [first, second] of [['disable', 'reset'], ['reset', 'disable'], ['configure', 'disable'], ['disable', 'configure']]) {
    const d = await device().ready();
    await cold(d);
    assert.equal(d.on().heat, true);
    const a = d.instance({ store: slow(d, () => d.edge.operate({ action: second, by: 'second', config: REVIEWED })) });
    await a.operate({ action: first, by: 'first', config: REVIEWED });
    assert.deepEqual([(await cold(d)).enable.on, d.on().heat], [false, false], first + ' over ' + second);
  }
});

test('an enable in the middle of a new configuration does not carry over to it', async () => {
  const d = await device().ready();
  await d.edge.operate({ action: 'disable', by: 'test' });
  const a = d.instance({ store: slow(d, async () => { await enable(d.edge, 'eager'); await cold(d, 12); }, KEYS.config) });
  const got = await a.operate({ action: 'configure', by: 'Ann', config: { ...REVIEWED, heat: REVIEWED.cool, cool: REVIEWED.heat } });
  assert.equal(got.enable.on, false);
  assert.deepEqual([(await cold(d)).enable.on, d.on()], [false, { heat: false, cool: false }]);
});

test('a permission without its stop is no permission: a store that lost a record fails to off', async () => {
  const d = await device().ready();
  d.nf.keys.delete(KEYS.stop);
  const s = await cold(d);
  assert.deepEqual([s.enable.on, d.on().heat], [false, false]);
});

test('a hold of one instance and a reset of another both stay', async () => {
  const d = await device().ready();
  const a = d.instance({ store: slow(d, () => d.edge.operate({ action: 'reset', by: 'Ann' })) });
  await a.operate({ action: 'hold', by: 'Ben', heat_c: 18, cool_c: 26 });
  const s = await d.minute();
  assert.deepEqual([s.setpoints.heat_c, s.enable.by, s.enable.on], [18, 'Ann', false]);
});

test('many orders of three instances in made disorder: nothing is on after a stop, until an enable over that stop', async () => {
  let seed = 11;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const d = await device().ready();
  const backend = nfPorts.createStore(d.nf.http, d.clock);
  let depth = 0;
  let stops = 0;
  const make = () => d.instance({ store: { get: (k) => backend.get(k), set: async (k, v) => { if (depth < 2 && next() < 0.3) { depth++; await order(next() < 0.5); depth--; } return backend.set(k, v); } } });
  const all = [make(), make(), make()];
  const order = async (stopping) => {
    const who = all[Math.floor(next() * 3)];
    if (stopping) { stops++; return who.operate({ action: next() < 0.5 ? 'disable' : 'reset', by: 'stop' }); }
    const hold = next() < 0.5;
    return hold ? who.operate({ action: next() < 0.5 ? 'hold' : 'resume', by: 'x', heat_c: 20, cool_c: 24 }) : enable(who, 'x').catch(() => {});
  };
  for (let i = 0; i < 150; i++) {
    await order(next() < 0.4);
    await d.edge.operate({ action: 'disable', by: 'last' });
    await all[1].operate({ action: 'resume', by: 'x' }); // may bring more orders in between
    const s = await d.edge.operate({ action: 'status' });
    const lifted = s.grant && s.grant.over === s.stop.id;
    const tick = await cold(d, 1);
    if (!lifted) assert.deepEqual([tick.enable && tick.enable.on, d.on().heat], [false, false], 'round ' + i);
  }
  assert.ok(stops > 20);
});

test('a slot that can not be read is not empty: the release is not confirmed', async () => {
  for (const [name, change] of [['no value', (a) => { a[11] = {}; }], ['a word', (a) => { a[11] = { enumerated: 'x' }; }], ['15 slots', (a) => a.pop()]]) {
    const d = await device().ready();
    await cold(d);
    const http = { ...d.nf.http, get: async (p, o) => { const r = await d.nf.http.get(p, o); if (r.data.value && r.data.value.array) change(r.data.value.array); return r; } };
    const points = nfPorts.createPoints(http, d.clock);
    const a = d.instance({ outputs: (c) => createOutputs(http, points, c, { allowed: true, pause: async () => {} }) });
    const got = await a.operate({ action: 'disable', by: 'Ann' });
    assert.deepEqual([got.ok, got.release.state], [false, 'unknown'], name);
  }
});

test('slot 12 under an override of somebody else is still looked at, and the override is left alone', async () => {
  const d = await device().ready();
  await cold(d);
  d.nf.zombie = true; // the platform ends the command, and the value stays in the device
  d.nf.array('u-heat')[4] = 0;
  const got = await d.edge.operate({ action: 'disable', by: 'Ann' });
  assert.deepEqual([got.ok, got.release.state], [false, 'pending']);
  assert.equal(d.nf.array('u-heat')[4], 0);
});
