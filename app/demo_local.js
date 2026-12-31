// The whole demonstration on this computer: the packaged page, the packaged edge service once a minute, and a twin server with EnergyPlus.
// The platform and its points are doubles. No device, no equipment, unused loopback ports, and a new temporary folder that is removed at the end.
//
//   python deploy_nf.py --package-only --out PACKAGE
//   node demo_local.js PACKAGE [--mode shadow|bench] [--python PATH] [--check]
//
// Then open the address that it prints and type one of the words below. --check does the same by itself in seven minutes and says PASS or FAIL.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..', '..');
const tests = path.join(root, 'tests', 'js');
const { createPage, BINDINGS } = require(path.join(tests, 'edge_page_mock.js'));
const { findPython } = require(path.join(tests, 'find_python.js'));

const arg = (name, other) => { const i = process.argv.indexOf('--' + name); return i < 0 ? other : process.argv[i + 1]; };
const packed = path.resolve(process.argv[2] || '');
const mode = arg('mode', 'shadow');
const check = process.argv.includes('--check');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-demo-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const WORDS = {
  'simulator off': 'the EnergyPlus computer is gone', 'simulator on': 'it is back',
  'network off': 'the platform does not answer', 'network on': 'it answers again',
  'sensor off': 'the zone sensor stops sending', 'sensor on': 'it sends again', cold: 'the zone falls to 60 °F', warm: 'the zone is at 72 °F',
  restart: 'the edge service is a new process', stop: 'ends everything',
};

async function main() {
  if (!fs.existsSync(path.join(packed, 'app.json'))) throw new Error('name a package folder: python deploy_nf.py --package-only --out PACKAGE');
  const port = await freePort();
  const twin = 'http://127.0.0.1:' + port;
  let server = null;
  const log = fs.openSync(path.join(home, 'twin.log'), 'a');
  const start = () => {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TWIN_'))), TWIN_DB: path.join(home, 'twin.db'), TWIN_MODEL_DB: path.join(home, 'models.db'), PYTHONUTF8: '1' };
    server = spawn(arg('python', '') || findPython(), ['-m', 'uvicorn', 'twin_server.api:app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log', '--timeout-graceful-shutdown', '3'], { cwd: path.join(root, 'energyplus-twin'), stdio: ['ignore', log, log], windowsHide: true, env });
  };
  start();
  const page = createPage(packed, { config: { twin } });
  await page.scenes.clean();
  const url = await page.listen(Number(arg('port', 0)));
  const file = path.join(packed, 'hooks', 'edge_twin.js');
  let hook = require(file);
  const run = (args) => hook({ sdk: { http: page.nf.http, logEvent: () => {} }, args });
  const at = (id) => { const b = BINDINGS.find((x) => x.id === id); return { name: b.real_point, pin: b.pin }; };
  await run({ action: 'configure', by: 'demonstration', config: { mode, tz: 'America/Chicago', twin_url: twin, zone: at('zone_temp'), heat: at('heat_call'), cool: at('cool_call'), schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }] } });
  if (mode === 'bench') await run({ action: 'enable', by: 'demonstration', stop: (await run({ action: 'status' })).stop.id });
  let sensor = true;
  let zone = 68;
  let over = false;
  const seen = [];
  const say = (text) => console.log(new Date().toLocaleTimeString() + '  ' + text);
  const minute = async () => {
    if (sensor) page.nf.see('u-zone', zone + (Math.random() - 0.5) * 0.2);
    page.nf.see('u-oat', 30);
    let got;
    try { got = await run({}); } catch (e) { got = { failed: e.message }; }
    const s = got.status;
    seen.push(s || { failed: got.failed, waits: got.skipped });
    if (got.skipped) return say('a new process waits until it is sure that the one before is gone (' + got.skipped + ')');
    if (!s) return say('the minute failed: ' + got.failed + '. The lease of an output would end by itself');
    const first = s.steps.heat.find((g) => g.state === 'block');
    say(`${s.mode}: zone ${s.zone.value_c === null || s.zone.value_c === undefined ? 'not known' : s.zone.value_c.toFixed(1) + ' °C'}, call ${s.call.heat ? 'heating' : s.call.cool ? 'cooling' : 'nothing'}, simulator ${s.twin && s.twin.ok ? 'answers' : s.twin && s.twin.ok === false ? 'silent (' + s.twin.error.slice(0, 80) + ')' : 'not asked yet'}${first ? ', first stop: ' + first.text : ''}`);
  };
  const obey = async (word) => {
    if (word === 'simulator off') server.kill();
    else if (word === 'simulator on') start();
    else if (word === 'network off') page.nf.faults['/api/'] = 503;
    else if (word === 'network on') page.nf.faults = {};
    else if (word === 'sensor off') sensor = false;
    else if (word === 'sensor on') sensor = true;
    else if (word === 'cold') zone = 60;
    else if (word === 'warm') zone = 72;
    else if (word === 'restart') { delete require.cache[require.resolve(file)]; hook = require(file); }
    else if (word === 'stop') over = true;
    else return say('one of: ' + Object.keys(WORDS).join(', '));
    say('> ' + word + ': ' + WORDS[word]);
  };
  const answers = async () => { for (let i = 0; i < 120; i++) { if (await fetch(twin + '/health').then((r) => r.ok, () => false)) return true; await sleep(500); } return false; };
  try {
    if (!await answers()) throw new Error('the twin server did not start: ' + fs.readFileSync(path.join(home, 'twin.log'), 'utf8').slice(-500));
    const live = await fetch(twin + '/api/live/start', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'demonstration' }, body: JSON.stringify({ by: 'demonstration' }) });
    if (!live.ok) throw new Error('the live service did not start: ' + (await live.text()).slice(0, 300));
    console.log(`\nPage:       ${url}\nSimulator:  ${twin}/viewer/\nMode:       ${mode}. Words: ${Object.keys(WORDS).join(', ')}\n`);
    if (!check) process.stdin.on('data', (d) => void obey(String(d).trim().toLowerCase()));
    process.on('SIGINT', () => { over = true; });
    const plan = check ? [[], ['cold', 'simulator off'], ['simulator on'], [], ['restart'], []] : null;
    for (let i = 0; !over && (!plan || i < plan.length + 1); i++) {
      if (plan) for (const word of plan[i] || []) await obey(word);
      if (plan && plan[i] && plan[i].includes('simulator on')) await answers();
      await minute();
      const next = (Math.floor(Date.now() / 60000) + 1) * 60000 + 2000;
      if (plan && i === plan.length) break;
      while (!over && Date.now() < next) await sleep(500);
    }
    if (check) {
      const results = {
        'no minute failed': seen.length === 7 && seen.every((s) => !s.failed), 'it decided to heat while the simulator was gone': seen[1].call.heat && !seen[1].twin.ok,
        'the simulator got the readings again': seen[3].twin.ok, 'a new process went on after its wait': !!seen[6].call && seen[6].instance !== seen[0].instance,
        'nothing was written to the platform': page.nf.writes().length === 0, 'real outputs are off in the code': seen.every((s) => s.waits || s.field_outputs === false),
      };
      for (const [what, ok] of Object.entries(results)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
      process.exitCode = Object.values(results).every(Boolean) ? 0 : 1;
    }
  } finally {
    page.close();
    const gone = new Promise((done) => (server.exitCode === null && server.signalCode === null ? server.once('exit', done) : done()));
    server.kill();
    await gone;
    fs.closeSync(log);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // the folder that this run made
    process.stdin.destroy();
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
