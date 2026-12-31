// Lesson 10 in-page bridge: Unity's api/live and Build/*.gz requests are handled in the page, with no service worker.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const zlib = require('node:zlib');
const BRIDGE = path.resolve(__dirname, '../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/unity_bridge.js');
const PAGE = 'http://192.0.2.10:8090/api/v1/apps/static/boptest-twin/unity/index.html';
const T0 = new Date().toISOString();

function page({ encoding = '', stored = null, damaged = false, read } = {}) {
  delete require.cache[require.resolve(BRIDGE)];
  const bridge = require(BRIDGE);
  const calls = [];
  const wasm = zlib.gzipSync(Buffer.from('\0asm-test-bytes'));
  const points = ['bop_zone_temp_c', 'bop_outdoor_temp_c', 'bop_sim_time_h', 'bop_step_s', 'bop_floor_heat_w', 'bop_running', 'bop_seq']
    .map((name, i) => ({ uuid: 'u-' + name, name, latestValue: { real: [20.5, 1.6, 385, 900, 6000, 1, 1][i], ts: T0 } }));
  const win = {
    location: { href: PAGE },
    localStorage: { getItem: (k) => (k === 'twin_binding' ? stored : null) },
    fetch: async (input) => {
      const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
      calls.push(url);
      if (url.includes('/api/v1/point/points')) return new Response(JSON.stringify({ points }), { headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('.gz')) return new Response(damaged ? wasm.subarray(0, 14) : wasm, { headers: { 'Content-Type': 'application/octet-stream', ...(encoding ? { 'Content-Encoding': encoding } : {}) } });
      return new Response('plain ' + url);
    },
  };
  const getJson = async (url) => (await win.fetch(url, { cache: 'no-store' })).json();
  bridge.installFetch(win, getJson, read);
  return { win, calls, bridge };
}

test('api/live next to index.html is answered from the NF points, for string, URL and Request inputs', async () => {
  const { win, calls } = page();
  const base = 'http://192.0.2.10:8090/api/v1/apps/static/boptest-twin/';
  const post = { method: 'POST' };
  // Unity posts start and stop when its Live box is ticked and cleared
  for (const [input, init] of [[base + 'api/live'], [new URL(base + 'api/live')], [new Request(base + 'api/live/start?mode=x', post)],
    ['api/live/start?mode=boptest', post], ['api/live/stop', post]]) {
    const r = await win.fetch(input, init);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('Content-Type'), 'application/json');
    const body = await r.json();
    assert.deepEqual([body.source, body.msg.temps, body.msg.outdoor], ['boptest', [20.5], 1.6]);
  }
  assert.ok(calls.every((u) => u.includes('/api/v1/point/points')), 'api/live never reached the network: ' + calls);
});

test('other requests pass straight through', async () => {
  const { win } = page();
  assert.equal(await (await win.fetch('/api/v1/apps')).text(), 'plain /api/v1/apps');
  assert.equal(await (await win.fetch('StreamingAssets/results_meta.json')).text(), 'plain StreamingAssets/results_meta.json');
});

test('on a plain http LAN address Unity gets https names of this origin only, and fetch turns them back', async () => {
  const { win, bridge } = page();
  const { unityUrl, realUrl } = bridge;
  const alias = PAGE.replace('http:', 'https:');
  assert.equal(unityUrl(PAGE, PAGE), alias);
  assert.equal(realUrl(alias, PAGE), PAGE);
  for (const other of ['http://localhost:18090/x/index.html', 'http://127.0.0.1:18090/x', 'https://nf.example/x']) assert.equal(unityUrl(other, other), other);
  assert.equal(unityUrl('http://elsewhere.example/a', PAGE), 'http://elsewhere.example/a');
  assert.equal(realUrl('https://elsewhere.example/a', PAGE), null);
  const file = new URL('StreamingAssets/geometry.json', alias).href;
  assert.equal(await (await win.fetch(file)).text(), 'plain ' + file.replace('https:', 'http:'));
  assert.equal((await (await win.fetch(new URL('api/live', alias).href)).json()).source, 'boptest');
});

test('Build/*.gz without Content-Encoding is decompressed and typed', async () => {
  const { win } = page();
  const r = await win.fetch('Build/webgl.wasm.gz');
  assert.equal(r.headers.get('Content-Type'), 'application/wasm');
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), '\0asm-test-bytes');
});

test('a truncated Build/*.gz names the file instead of failing inside Unity', async () => {
  const { win } = page({ damaged: true });
  await assert.rejects(win.fetch('Build/webgl.wasm.gz'), /webgl\.wasm\.gz is damaged or incomplete \(14 bytes\)/);
});

test('polls within one second share one read of the points; a fresh read skips the cache', async () => {
  const points = require(path.resolve(path.dirname(BRIDGE), 'twin_points.js'));
  const { win, calls } = page({ read: points.readShared });
  for (let i = 0; i < 6; i++) assert.equal((await (await win.fetch('api/live')).json()).msg.temps[0], 20.5);
  assert.equal(calls.length, 1);
  await points.readShared(async () => { calls.push('bar'); return { points: [] }; }); // the bar asks in the same second
  assert.equal(calls.length, 1);
  await points.readShared(async () => { calls.push('bar'); return { points: [] }; }, true);
  assert.equal(calls.length, 2);
  await assert.rejects(points.readShared(async () => { throw new Error('502'); }, true));
  await points.readShared(async () => { calls.push('bar'); return { points: [] }; });
  assert.equal(calls.length, 3, 'a failed read is not cached');
});

test('only the service worker of the old Lesson 10 build is removed', async () => {
  const { bridge } = page();
  const gone = [];
  const reg = (scriptURL) => ({ active: { scriptURL }, unregister: () => gone.push(scriptURL) });
  bridge.dropOldWorker({ navigator: { serviceWorker: { getRegistrations: async () => [reg('http://h/x/unity_bridge_sw.js'), reg('http://h/console-sw.js')] } } });
  bridge.dropOldWorker({ navigator: {} }); // plain HTTP has no serviceWorker
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(gone, ['http://h/x/unity_bridge_sw.js']);
});

test('Build/*.gz that the browser already decompressed is left alone', async () => {
  const { win } = page({ encoding: 'gzip' });
  const r = await win.fetch('Build/webgl.framework.js.gz');
  assert.equal(r.headers.get('Content-Encoding'), 'gzip');
});

test('the binding comes from localStorage twin_binding, and window.TwinBinding wins', async () => {
  const stored = JSON.stringify({ points: { bop_zone_temp_c: 'someone-else' } });
  const { bridge } = page({ stored });
  global.localStorage = { getItem: (k) => (k === 'twin_binding' ? stored : null) };
  try {
    assert.deepEqual(bridge.binding(), { points: { bop_zone_temp_c: 'someone-else' } });
    global.window = { TwinBinding: { points: { bop_zone_temp_c: 'u-bop_zone_temp_c' } } };
    assert.deepEqual(bridge.binding(), { points: { bop_zone_temp_c: 'u-bop_zone_temp_c' } });
  } finally {
    delete global.localStorage;
    delete global.window;
  }
});
