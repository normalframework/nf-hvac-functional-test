// The twin server of the demonstration. There are three kinds, and each says what it can prove.
//
//   process   a new one with the Python and the EnergyPlus of this computer, in a new temporary folder
//   docker    a new container of an image that is already on this computer, with a name and a label of its own and nothing mounted
//   attached  one that somebody started for this and calls disposable. It is only used, never stopped, started again or reset
//
// The last one sees an outage through a small proxy of this program. That shows a lost connection. It does not show that the server itself
// comes back with its readings, so that check is left out by name.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const SHARED_PORT = 5010; // where a twin server that people use is
const NEEDS = [['get', '/api/runs'], ['get', '/api/live'], ['post', '/api/live/start'], ['post', '/api/live/readings']];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

async function jsonOf(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !type.includes('json')) throw new Error(`${url} answers ${r.status} ${type || 'without a type'}, and JSON is needed`);
  return r.json();
}

/** Everything that speaks against a server, by reading only. An empty list is the only yes. `origin`: the page that will use it. */
async function refusals(address, { disposable = false, origin = '' } = {}) {
  let url;
  try { url = new URL(address); } catch { return [`${address} is no address`]; }
  const no = [];
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) no.push('it is not on this computer');
  if (Number(url.port || 80) === SHARED_PORT) no.push(`port ${SHARED_PORT} is the one of a server that people use`);
  if (!disposable) no.push('nobody said that it is disposable: add --disposable when it was started only for this');
  if (no.length) return no; // it is not even asked
  const base = url.origin;
  try {
    const health = await jsonOf(base + '/health');
    if (health.ok !== true || health.engine !== 'energyplus') no.push('it has no EnergyPlus that works');
    const { paths = {} } = await jsonOf(base + '/openapi.json');
    const lost = NEEDS.filter(([method, p]) => !(paths[p] && paths[p][method])).map(([method, p]) => `${method.toUpperCase()} ${p}`);
    if (lost.length) return [...no, `it does not have ${lost.join(', ')}`];
    const me = await jsonOf(base + '/api/whoami');
    if (!Array.isArray(me.may) || !me.may.includes('run')) no.push('it does not let this program run a simulation');
    const runs = await jsonOf(base + '/api/runs');
    if (!Array.isArray(runs) || runs.length) no.push(`it holds ${Array.isArray(runs) ? runs.length : 'unknown'} runs of somebody`);
    const live = await jsonOf(base + '/api/live');
    if (live.on !== false || live.segment !== null || live.stored_bytes !== 0) no.push('its live predictions were used before');
    if (origin) {
      const seen = (await fetch(base + '/health', { headers: { Origin: origin }, signal: AbortSignal.timeout(8000) })).headers.get('access-control-allow-origin');
      if (seen !== origin && seen !== '*') no.push(`it does not let the page use it: start it with TWIN_CORS=${origin}`);
    }
  } catch (e) { no.push(`it could not be asked: ${e.message}`); }
  return no;
}

const waitFor = async (url, tries = 120) => { for (let i = 0; i < tries; i++) { if (await fetch(url + '/health', { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)) return true; await sleep(500); } return false; };

/** The fetch of a packaged hook whose address was fixed when it was built: what goes to that address goes to the server of this demonstration, and nothing goes anywhere else. */
function onlyTo(real, twin, packaged) {
  const was = String(packaged || '').trim().replace(/\/+$/, '');
  return async (to, o) => {
    const url = String(to);
    if (url.startsWith(twin + '/')) return real(url, o);
    if (was && url.startsWith(was + '/')) return real(twin + url.slice(was.length), o);
    throw new Error('the demonstration asks only its own server, not ' + url);
  };
}

async function ownProcess({ core, home, python, origin }) {
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const file = path.join(home, 'twin.log');
  const log = fs.openSync(file, 'a');
  let server = null;
  const gone = async () => { if (!server || server.exitCode !== null || server.signalCode !== null) return; const end = new Promise((done) => server.once('exit', done)); server.kill(); await end; };
  const on = async () => {
    await gone();
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TWIN_'))), TWIN_DB: path.join(home, 'twin.db'), TWIN_MODEL_DB: path.join(home, 'models.db'), TWIN_CORS: origin, PYTHONUTF8: '1' };
    server = spawn(python, ['-m', 'uvicorn', 'twin_server.api:app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log', '--timeout-graceful-shutdown', '3'], { cwd: core, stdio: ['ignore', log, log], windowsHide: true, env });
  };
  return { kind: 'process', url, owned: true, on, off: gone, ready: () => waitFor(url), log: async () => fs.readFileSync(file, 'utf8').slice(-800), end: async () => { await gone(); fs.closeSync(log); } };
}

const dockerCli = (...args) => new Promise((done, fail) => execFile('docker', args, { windowsHide: true, timeout: 90000, maxBuffer: 1 << 24 }, (e, out, err) => (e ? fail(new Error(`docker ${args[0]}: ${String(err || e.message).trim().slice(0, 300)}`)) : done(String(out).trim()))));

async function ownContainer({ image, origin, docker = dockerCli }) {
  if (!/^[\w][\w./:@-]*$/.test(image || '')) throw new Error('--docker needs the name of an image on this computer');
  await docker('image', 'inspect', '--format', '{{.Id}}', image).catch(() => { throw new Error(`the image ${image} is not on this computer. Nothing is downloaded: build it first`); });
  const mark = 'edge-demo-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  let id = '';
  let asked = null; // the creation, also while nobody knows yet what came of it
  /** Only the container that this run made: by its id, and only while it still has the mark. */
  const marked = (name) => docker('inspect', '--type', 'container', '--format', '{{index .Config.Labels "edge-demo"}}', name).then((label) => label === mark);
  const mine = async () => { if (!id || !await marked(id)) throw new Error('the container of this demonstration is not there any more'); return id; };
  return {
    kind: 'docker', url, owned: true, name: mark,
    on: async () => {
      if (id) return void await docker('start', await mine());
      asked = docker('create', '--pull', 'never', '--name', mark, '--label', 'edge-demo=' + mark, '-p', `127.0.0.1:${port}:5010`, '-e', 'TWIN_CORS=' + origin, image);
      id = await asked;
      await docker('start', id);
    },
    off: async () => void await docker('stop', '-t', '5', await mine()),
    ready: () => waitFor(url),
    log: async () => (id ? docker('logs', '--tail', '15', id) : ''),
    end: async () => {
      if (!asked) return;
      await asked.catch(() => undefined);
      const name = id || mark; // a creation that took too long can have made it and not said so
      if (await marked(name).catch((e) => { if (/no such/i.test(e.message)) return false; throw e; })) await docker('rm', '-f', '-v', name); // -v: the unnamed volumes of this container only
      else if (id) throw new Error('the container of this demonstration is not there any more');
      id = '';
      asked = null;
    },
  };
}

async function attached({ address, disposable, origin }) {
  const no = await refusals(address, { disposable, origin });
  if (no.length) throw new Error(`REFUSED, nothing was changed: ${address}\n- ${no.join('\n- ')}`);
  const to = new URL(address);
  const port = await freePort();
  let server = null;
  let started = ''; // what is known about a start that went through here
  return {
    kind: 'attached', url: 'http://127.0.0.1:' + port, owned: false,
    on: () => (server ? undefined : new Promise((done, fail) => {
      server = http.createServer((req, res) => {
        const start = req.method === 'POST' && req.url === '/api/live/start';
        if (start) started = 'were perhaps started, nobody knows,';
        const out = http.request({ hostname: to.hostname.replace(/[[\]]/g, ''), port: to.port || 80, method: req.method, path: req.url, headers: { ...req.headers, host: to.host } }, (r) => { if (start) started = r.statusCode < 300 ? 'were started' : ''; res.writeHead(r.statusCode, r.headers); r.pipe(res); });
        out.on('error', () => { res.destroy(); });
        res.on('close', () => out.destroy());
        req.pipe(out);
      }).on('error', fail).listen(port, '127.0.0.1', done);
    })),
    off: async () => { const was = server; server = null; if (was) await new Promise((done) => { was.close(done); was.closeAllConnections(); }); },
    ready: () => waitFor('http://127.0.0.1:' + port),
    log: async () => '',
    /** Nothing is stopped there. The server has no stop that holds for one session only, so between a look and a stop somebody else can have begun. */
    async end() { await this.off(); return started ? `live predictions ${started} on ${to.origin} and are left as they are: this program can not prove that they are still its own. Look at the server and stop them there` : ''; },
  };
}

module.exports = { NEEDS, SHARED_PORT, freePort, refusals, onlyTo, ownProcess, ownContainer, attached };
