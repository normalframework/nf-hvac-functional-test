// Which twin server the demonstration may use, and what it does to it. The servers and Docker are made here; nothing is started on this computer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const targets = require(path.resolve(__dirname, '..', '..', 'demystifying-modelica-boptest-cdl', 'labs', 'tutorial10', 'demo_target.js'));

const PATHS = {};
for (const [method, p] of targets.NEEDS) (PATHS[p] = PATHS[p] || {})[method] = {};
const EMPTY = { '/health': { ok: true, engine: 'energyplus' }, '/openapi.json': { paths: PATHS }, '/api/whoami': { may: ['read', 'run'] }, '/api/runs': [], '/api/live': { on: false, segment: null, stored_bytes: 0 } };
const PAGE = 'http://127.0.0.1:1234';

/** A made twin server that remembers what was asked of it. */
async function made(t, answers = {}, { cors = PAGE, html = [] } = {}) {
  const asked = [];
  const all = { ...EMPTY, ...answers };
  const server = http.createServer((req, res) => {
    asked.push(req.method + ' ' + req.url);
    if (html.includes(req.url)) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html>'); }
    res.writeHead(req.url in all || req.method === 'POST' ? 200 : 404, { 'Content-Type': 'application/json', ...(cors ? { 'Access-Control-Allow-Origin': cors } : {}) });
    res.end(JSON.stringify(all[req.url] ?? {}));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: 'http://127.0.0.1:' + server.address().port, asked };
}

test('a server that people use is not even asked', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('it was asked'); });
  for (const [address, why] of [['http://127.0.0.1:5010', /5010/], ['http://localhost:5010/', /5010/], ['http://192.168.1.50:6000', /not on this computer/], ['https://127.0.0.1:6000', /not on this computer/], ['no address', /no address/]]) {
    const no = await targets.refusals(address, { disposable: true, origin: PAGE });
    assert.match(no.join('\n'), why, address);
    assert.ok(!/could not be asked/.test(no.join('\n')), address);
  }
  assert.match((await targets.refusals('http://127.0.0.1:6000', { origin: PAGE })).join(), /--disposable/);
});

test('an empty one is taken, one that was used or lacks something is not, and asking changes nothing', async (t) => {
  const good = await made(t);
  assert.deepEqual(await targets.refusals(good.url, { disposable: true, origin: PAGE }), []);
  assert.ok(good.asked.every((a) => a.startsWith('GET ')), String(good.asked));
  const { '/api/live/start': _, ...older } = PATHS;
  for (const [answers, why, more] of [
    [{ '/api/runs': [{ run_id: 'x' }] }, /1 runs of somebody/], [{ '/api/live': { on: true, segment: 's', stored_bytes: 9 } }, /used before/], [{ '/api/live': { on: false, segment: null, stored_bytes: 9 } }, /used before/],
    [{ '/openapi.json': { paths: older } }, /POST \/api\/live\/start/], [{ '/api/whoami': { may: ['read'] } }, /does not let this program/], [{ '/health': { ok: false, engine: 'energyplus' } }, /no EnergyPlus/],
    [{}, /TWIN_CORS=http:\/\/127\.0\.0\.1:1234/, { cors: '' }], [{}, /JSON is needed/, { html: ['/api/runs'] }], [{}, /JSON is needed/, { html: ['/health'] }],
  ]) {
    const bad = await made(t, answers, more);
    assert.match((await targets.refusals(bad.url, { disposable: true, origin: PAGE })).join('\n'), why);
    await assert.rejects(targets.attached({ address: bad.url, disposable: true, origin: PAGE }), /REFUSED, nothing was changed/);
    assert.ok(bad.asked.every((a) => a.startsWith('GET ')));
  }
});

test('an outage of a server of somebody else is a cut connection, and nothing is switched off there', async (t) => {
  const far = await made(t);
  const near = await targets.attached({ address: far.url, disposable: true, origin: PAGE });
  assert.equal(near.owned, false);
  await near.on();
  assert.equal((await fetch(near.url + '/api/runs')).status, 200);
  await near.off();
  await assert.rejects(fetch(near.url + '/api/runs'));
  assert.equal((await fetch(far.url + '/health')).status, 200); // it never noticed
  await near.on();
  assert.equal((await fetch(near.url + '/api/live/readings', { method: 'POST', body: '{}' })).status, 200);
  await near.end();
  assert.ok(!far.asked.includes('POST /api/live/stop'));
  const again = await targets.attached({ address: far.url, disposable: true, origin: PAGE });
  await again.on();
  await fetch(again.url + '/api/live/start', { method: 'POST', body: '{}' });
  assert.match(await again.end(), /were started on .* left as they are/);
  assert.ok(!far.asked.includes('POST /api/live/stop'));
});

test('a server that is only attached is never told to stop, whatever came of the start', async (t) => {
  const { createServer } = require('node:http');
  let state = { on: false, segment: null, stored_bytes: 0 };
  let begin = () => [200, {}];
  const stops = [];
  const far = createServer((req, res) => {
    if (req.url === '/api/live/stop') stops.push(state.segment);
    const [code, doc] = req.url === '/api/live/start' ? begin() : [200, req.url === '/api/live' ? state : EMPTY[req.url] ?? {}];
    if (!code) return undefined; // never an answer
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': PAGE });
    return res.end(JSON.stringify(doc));
  });
  await new Promise((done) => far.listen(0, '127.0.0.1', done));
  t.after(() => { far.closeAllConnections(); far.close(); });
  const url = 'http://127.0.0.1:' + far.address().port;
  const run = async (answer, more = {}) => {
    state = { on: false, segment: null, stored_bytes: 0 };
    begin = answer;
    const near = await targets.attached({ address: url, disposable: true, origin: PAGE });
    await near.on();
    const status = await fetch(near.url + '/api/live/start', { method: 'POST', body: '{}', signal: AbortSignal.timeout(400) }).then((r) => r.status, () => 'none');
    if (more.after) more.after();
    return [status, await near.end()];
  };
  const theirs = { on: true, segment: 'of somebody else', stored_bytes: 5 };
  const rejected = await run(() => { state = theirs; return [409, {}]; });
  assert.deepEqual(rejected, [409, '']);
  assert.deepEqual((await run(() => { state = theirs; return [200, theirs]; }))[0], 200); // it was on already, and the server says yes again
  const silent = await run(() => [0]);
  assert.equal(silent[0], 'none');
  assert.match(silent[1], /perhaps started/);
  const taken = await run(() => { state = { on: true, segment: 'ours', stored_bytes: 1 }; return [200, state]; }, { after: () => { state = theirs; } });
  assert.match(taken[1], /can not prove that they are still its own/);
  assert.deepEqual(stops, []);
  assert.equal(state.on, true);
});

test('a container is made, stopped and removed by its id and its mark, with nothing mounted and nothing downloaded', async () => {
  const said = [];
  let mark = '';
  const docker = async (...args) => {
    said.push(args);
    if (args[0] === 'create') { mark = args[args.indexOf('--name') + 1]; return 'the-id'; }
    return args[0] === 'inspect' ? mark : '';
  };
  const c = await targets.ownContainer({ image: 'a-twin:test', origin: PAGE, docker });
  await c.on(); await c.off(); await c.on(); await c.end(); await c.end();
  assert.deepEqual(said.map((a) => a[0]), ['image', 'create', 'start', 'inspect', 'stop', 'inspect', 'start', 'inspect', 'rm']);
  const create = said[1];
  assert.match(mark, /^edge-demo-\w{10,}$/);
  assert.match(create[create.indexOf('-p') + 1], /^127\.0\.0\.1:\d+:5010$/);
  assert.notEqual(create[create.indexOf('-p') + 1], '127.0.0.1:5010:5010');
  assert.equal(create[create.indexOf('--pull') + 1], 'never');
  for (const word of ['-v', '--volume', '--mount', '--network', '--privileged']) assert.ok(!create.includes(word), word);
  for (const a of said.filter((x) => ['stop', 'rm'].includes(x[0]))) assert.equal(a.at(-1), 'the-id');

  const other = await targets.ownContainer({ image: 'a-twin:test', origin: PAGE, docker: async (...args) => (args[0] === 'create' ? 'the-id' : args[0] === 'inspect' ? 'somebody' : '') });
  await other.on();
  await assert.rejects(other.end(), /not there any more/);
  await assert.rejects(targets.ownContainer({ image: 'missing', origin: PAGE, docker: async () => { throw new Error('No such image'); } }), /Nothing is downloaded/);
  await assert.rejects(targets.ownContainer({ image: '--privileged', origin: PAGE, docker }), /name of an image/);
});

test('a creation that answers too late is still cleaned up, by its name and its mark', async () => {
  const said = [];
  let mark = '';
  const docker = async (...args) => {
    said.push(args);
    if (args[0] === 'create') { mark = args[args.indexOf('--name') + 1]; throw new Error('docker create: timed out'); }
    return args[0] === 'inspect' ? mark : '';
  };
  const c = await targets.ownContainer({ image: 'a-twin:test', origin: PAGE, docker });
  await assert.rejects(c.on(), /timed out/);
  await c.end();
  assert.deepEqual(said.at(-1), ['rm', '-f', '-v', mark]);
  const none = await targets.ownContainer({ image: 'a-twin:test', origin: PAGE, docker: async (...a) => { if (a[0] === 'image') return ''; throw new Error('docker: No such container'); } });
  await none.end(); // never asked for one
  await assert.rejects(none.on());
  await none.end();
});

test('a packaged hook in the demonstration reaches only its server, however the address was typed', async () => {
  for (const packaged of ['http://made:5010', 'http://made:5010/', 'http://made:5010//', '', undefined]) {
    const asked = [];
    const go = targets.onlyTo(async (u) => { asked.push(u); }, 'http://127.0.0.1:7', packaged);
    await go('http://127.0.0.1:7/health');
    if (packaged) await go('http://made:5010/api/live/readings'); else await assert.rejects(go('http://made:5010/api/live/readings'), /only its own server/);
    for (const other of ['http://made:50101/api', 'http://other:5010/api', 'http://127.0.0.1:70/']) await assert.rejects(go(other), /only its own server/);
    assert.ok(asked.every((u) => u.startsWith('http://127.0.0.1:7/')), asked.join());
  }
});
