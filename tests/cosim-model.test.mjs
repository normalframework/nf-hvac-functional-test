// Download IDF: the model-download capability, the IDF hash check, the admin relay and the page gate. CI uses the fake
// worker (sim-device/fake-cosim.js, modelDownload option) on localhost: its IDF is a fake, NOT an EnergyPlus model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const path = require('node:path');
const M = require('../hooks/lib/sim/cosim_model.js');
const { startFakeWorker } = require('../sim-device/fake-cosim.js');
const { CosimClient, BINDINGS } = require('../sim-device/cosim-client.js');
const Idf = require('../static/idf-download.js');
const office = require('../hooks/lib/sim/sim_office.js');
const W1 = path.join(BINDINGS, `${office.LAYOUT.eplus.model_id}.worker-cosim-http-1.0.json`);
const MODEL = office.LAYOUT.eplus.model_id;
const HEX = 'a'.repeat(64);

test('model download helpers: capability gate, bundle id, model description and hash check are strict', () => {
  assert.deepEqual(M.modelDownloadSupport({ capabilities: { model_download: true } }), { supported: true, reason: null });
  assert.equal(M.modelDownloadSupport({ capabilities: {} }).reason, 'worker_lacks_model_download');
  assert.equal(M.modelDownloadSupport(null).reason, 'no_capabilities');
  assert.equal(M.idfPath('office_v1.2'), '/v1/models/office_v1.2/idf');
  assert.throws(() => M.idfPath('../etc'));
  assert.throws(() => M.idfPath(''));
  const ok = M.parseModelInfo({ bundle: 'b1', energyplus_version: '24.2.0', idf_sha256: HEX.toUpperCase(), idf_bytes: 10 });
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.model.sha256, HEX);
  assert.equal(M.parseModelInfo({ bundle: 'b1' }).ok === false && M.parseModelInfo({ bundle: 'b1' }).code, 'model_sha256_invalid');
  assert.equal(M.verifyIdf(HEX, HEX).ok, true);
  assert.equal(M.verifyIdf(HEX, 'b'.repeat(64)).code, 'idf_sha256_mismatch');
  assert.equal(M.verifyIdf(HEX, '').code, 'idf_sha256_not_reported');
});

test('co-sim client: modelInfo and downloadIdf against the fake worker (fake IDF, not EnergyPlus); refuses a bad hash or no capability', async () => {
  const f = await startFakeWorker({ modelDownload: true });
  try {
    const c = new CosimClient({ baseUrl: f.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    const info = await c.modelInfo();
    assert.equal(info.bundle, MODEL);
    assert.match(info.sha256, /^[0-9a-f]{64}$/);
    const idf = await c.downloadIdf(info);
    assert.equal(idf.sha256, info.sha256);
    assert.match(idf.text, /Fake IDF/);
    assert.equal(idf.energyplus_version, '24.2.0-fake');
  } finally { await f.close(); }
  const bad = await startFakeWorker({ modelDownload: true, idfCorrupt: true });
  try {
    const c = new CosimClient({ baseUrl: bad.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    await assert.rejects(c.downloadIdf(), (e) => e.code === 'idf_sha256_mismatch');
  } finally { await bad.close(); }
  const none = await startFakeWorker();
  try {
    const c = new CosimClient({ baseUrl: none.url, bindingFile: W1, pollMs: 0 });
    await c.start();
    await assert.rejects(c.modelInfo(), (e) => e.code === 'model_download_unsupported');
  } finally { await none.close(); }
});

test('admin relay (cosim_model): gated on cosimUrl and the capability, checks the hash, writes no point', async () => {
  const { createSession, adminAction } = require('../hooks/lib/apps/functional-test/admin');
  const session = createSession();
  session.options = {};
  const off = await adminAction(session, 'cosim_model', { op: 'info', model: MODEL });
  assert.deepEqual([off.ok, off.code, off.writes], [false, 'no_cosim_url', 0]);
  const f = await startFakeWorker({ modelDownload: true });
  try {
    session.options = { cosimUrl: f.url };
    const info = await adminAction(session, 'cosim_model', { op: 'info', model: MODEL });
    assert.equal(info.ok, true);
    assert.equal(info.writes, 0);
    assert.equal(info.energyplus_version, '24.2.0-fake');
    assert.equal(info.text, undefined, 'info carries no IDF text');
    const idf = await adminAction(session, 'cosim_model', { op: 'idf', model: MODEL });
    assert.equal(idf.sha256, info.sha256);
    assert.match(idf.text, /Fake IDF/);
    assert.equal((await adminAction(session, 'cosim_model', { op: 'info', model: '../x' })).code, 'model_bundle_invalid');
  } finally { await f.close(); }
  const bad = await startFakeWorker({ modelDownload: true, idfCorrupt: true });
  try {
    session.options = { cosimUrl: bad.url };
    assert.equal((await adminAction(session, 'cosim_model', { op: 'idf', model: MODEL })).code, 'idf_sha256_mismatch');
  } finally { await bad.close(); }
  const none = await startFakeWorker();
  try {
    session.options = { cosimUrl: none.url };
    assert.equal((await adminAction(session, 'cosim_model', { op: 'info', model: MODEL })).code, 'worker_lacks_model_download');
  } finally { await none.close(); }
});

test('page gate: hidden for the JS teaching plant and fakes, disabled with a note until the worker offers the IDF, then version and hash', () => {
  for (const k of ['js', 'fake', 'external', 'unknown']) {
    const g = Idf.gate(k, null);
    assert.equal(g.show, false, k);
    assert.ok(g.note.length > 10);
  }
  assert.deepEqual([Idf.gate('energyplus', null).show, Idf.gate('energyplus', null).enabled], [true, false]);
  const lacks = Idf.gate('energyplus', { ok: false, code: 'worker_lacks_model_download' });
  assert.equal(lacks.enabled, false);
  assert.match(lacks.note, /model_download/);
  assert.match(Idf.gate('energyplus', { ok: false, code: 'demo_no_worker' }).note, /Demo mode/);
  const ok = Idf.gate('energyplus', { ok: true, energyplus_version: '24.2.0', sha256: HEX });
  assert.deepEqual([ok.enabled, ok.version, ok.sha256], [true, '24.2.0', HEX]);
});
