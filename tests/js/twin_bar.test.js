// Lesson 10 browser trigger: accept only the run that this click started.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runHookOnce, answerOf } = require(path.resolve(__dirname, '../../demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/static/twin_bar.js'));

function server(runs, { pid, fail } = {}) {
  const seen = { posts: 0, id: null, urls: [] };
  return { seen, io: {
    tries: 3, wait: async () => {},
    post: async (url, body) => { seen.posts += 1; seen.id = body.request_id; if (fail) throw fail; return pid ? { pid } : {}; },
    getJson: async (url) => {
      seen.urls.push(url);
      const q = new URL(url, 'http://x').searchParams;
      const from = Number(q.get('page_offset'));
      return { runs: (typeof runs === 'function' ? runs(seen) : runs).slice(from, from + Number(q.get('page_size'))) };
    },
  } };
}
const old = { pid: '1', state: 'STATE_SUCCESS', results: { status: 'running' } };

test('an older success is not accepted when the trigger returns no pid', async () => {
  const { io, seen } = server([old]);
  const out = await runHookOnce({ action: 'step' }, io);
  assert.deepEqual([out.ok, out.state, seen.posts], [false, 'outcome unknown', 1]);
});

test('without a pid the request id identifies the run', async () => {
  const { io } = server((s) => [old, { pid: '9', state: 'STATE_SUCCESS', results: { request_id: s.id, status: 'ok' } }]);
  assert.equal((await runHookOnce({ action: 'step' }, io)).ok, true);
});

test('the run is found on the second page', async () => {
  const newer = Array.from({ length: 30 }, (_, i) => ({ pid: 'n' + i, state: 'STATE_SUCCESS', results: {} }));
  const { io } = server([...newer, { pid: '42', state: 'STATE_FAILED', results: 'boom' }], { pid: '42' });
  const out = await runHookOnce({ action: 'step' }, io);
  assert.deepEqual([out.ok, out.state, out.result], [false, 'STATE_FAILED', 'boom']);
});

/** A finished run as Normal Framework reports it: returnValue is empty and the answer sits in the log events. */
const nfRun = (answer, { chunk = 40, state = 'STATE_SUCCESS', ...more } = {}) => {
  const text = JSON.stringify(answer);
  const parts = Math.ceil(text.length / chunk);
  const events = Array.from({ length: parts }, (_, i) => ({ message: JSON.stringify({ twin_answer: 'r', part: i + 1, parts, data: text.slice(i * chunk, (i + 1) * chunk) }) }));
  return { pid: '7', state, message: '', results: { '': { state, returnValue: '', events: [{ message: 'something else' }, ...events.reverse()], pid: '7' } }, ...more };
};

test('the answer is put together from the log events of the run', async () => {
  const answer = { status: 'running', points: { bop_zone_temp_c: 20.5 }, note: '\u00b0C and "quotes"' };
  const { io, seen } = server([nfRun(answer)], { pid: '7' });
  const out = await runHookOnce({ action: 'step', takeover: true }, io);
  assert.deepEqual([out.ok, out.result], [true, answer]);
  assert.match(seen.urls[0], /runs\?page_size=5&page_offset=0$/, 'waiting polls ask for no results');
  assert.match(seen.urls.at(-1), /include_results=true&include_logs=true/);
});

test('the request id is found in the args that Normal Framework echoes', async () => {
  const { io } = server((s) => [old, nfRun({ status: 'ok' }, { pid: '9', args: { request_id: s.id } })]);
  assert.equal((await runHookOnce({ action: 'step' }, io)).ok, true);
});

test('a success whose log never shows an answer is not reported as ok', async () => {
  const empty = { pid: '7', state: 'STATE_SUCCESS', results: { '': { returnValue: '', events: [] } } };
  const { io } = server([empty], { pid: '7' });
  io.tries = 20;
  assert.deepEqual((({ ok, state }) => [ok, state])(await runHookOnce({ action: 'step' }, io)), [false, 'no answer']);
});

test('the error text is found in every shape, so the takeover question can be asked', async () => {
  const text = 'session T1 belongs to another owner (web-x)';
  const failed = { pid: '7', state: 'STATE_ERROR' }; // what Normal Framework reports when a hook throws
  for (const run of [{ ...failed, results: text }, { ...failed, result: text }, { ...failed, error: text }, { ...failed, results: {}, message: text },
    { ...failed, results: { '': { returnValue: '', events: [], error: { message: text } } } },
    nfRun({ ok: false, error: text }, { state: 'STATE_ERROR' })]) {
    const { io } = server([run], { pid: '7' });
    const out = await runHookOnce({ action: 'start' }, io);
    assert.deepEqual([out.ok, out.result], [false, text], JSON.stringify(run));
  }
  assert.equal(answerOf({ results: {} }), null);
});

test('a trigger that fails with 5xx or a network error gives up after a few looks, not after 15 minutes', async () => {
  const { io, seen } = server([old], { fail: new Error('hook HTTP 502') });
  io.tries = 900;
  const out = await runHookOnce({ action: 'step' }, io);
  assert.deepEqual([out.ok, out.state, out.error, seen.posts], [false, 'trigger failed', 'hook HTTP 502', 1]);
  assert.ok(seen.urls.length <= 5, String(seen.urls.length));
});

test('a trigger that failed on the way back is still followed when its run exists', async () => {
  const { io } = server((s) => [nfRun({ status: 'running' }, { args: { request_id: s.id } })], { fail: new Error('hook HTTP 504') });
  assert.equal((await runHookOnce({ action: 'step' }, io)).ok, true);
});

test('a refused trigger is reported and not repeated', async () => {
  const { io, seen } = server([old], { fail: Object.assign(new Error('hook HTTP 403'), { refused: true }) });
  const out = await runHookOnce({ action: 'step' }, io);
  assert.deepEqual([out.ok, out.state, seen.posts], [false, 'trigger refused', 1]);
});
