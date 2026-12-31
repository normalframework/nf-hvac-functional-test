// The whole demonstration on this computer: the packaged page, the packaged edge service once a minute, and a twin server with EnergyPlus.
// The platform and its points are doubles. No device, no equipment, unused loopback ports, and a new temporary folder that is removed at the end.
//
//   python deploy_nf.py --package-only --out PACKAGE
//   node demo_local.js PACKAGE [--mode shadow|bench] [--check]                 a twin server of its own, with the EnergyPlus of this computer
//   node demo_local.js PACKAGE --docker IMAGE                                  a new container that is removed at the end
//   node demo_local.js PACKAGE --twin http://127.0.0.1:PORT --disposable       one that was started only for this. Never port 5010
//
// It never stops, starts again or resets a server that it did not start: see demo_target.js. More: --python PATH, --port PORT of the page.
// Then open the address that it prints and type one of the words below. --check does the same by itself in seven minutes and says PASS or FAIL.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..', '..');
const tests = path.join(root, 'tests', 'js');
const { createPage, BINDINGS } = require(path.join(tests, 'edge_page_mock.js'));
const { findPython } = require(path.join(tests, 'find_python.js'));
const targets = require('./demo_target.js');

const arg = (name, other) => { const i = process.argv.indexOf('--' + name); return i < 0 ? other : process.argv[i + 1]; };
const packed = path.resolve(process.argv[2] || '');
const mode = arg('mode', 'shadow');
const check = process.argv.includes('--check');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WORDS = {
  'simulator off': 'the EnergyPlus computer is gone', 'simulator on': 'it is back',
  'network off': 'the platform does not answer', 'network on': 'it answers again',
  'sensor off': 'the zone sensor stops sending', 'sensor on': 'it sends again', cold: 'the zone falls to 60 °F', warm: 'the zone is at 72 °F',
  restart: 'the edge service is a new process', stop: 'ends everything',
};

async function main() {
  if (!fs.existsSync(path.join(packed, 'app.json'))) throw new Error('name a package folder: python deploy_nf.py --package-only --out PACKAGE');
  if (check && mode !== 'shadow') throw new Error('--check is for shadow mode: a simulated house has no zone temperature while its simulator is off');
  if (arg('twin') && process.argv.includes('--docker')) throw new Error('--twin and --docker are two different servers: name one');
  const page = createPage(packed);
  const url = await page.listen(Number(arg('port', 0)));
  const origin = new URL(url).origin;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-demo-'));
  let server;
  const run = { over: false };
  let broke;
  const stop = new Promise((_, no) => { broke = () => { run.over = true; no(new Error('stopped by hand')); }; });
  stop.catch(() => undefined);
  process.on('SIGINT', broke);
  try {
    server = arg('twin') ? await targets.attached({ address: arg('twin'), disposable: process.argv.includes('--disposable'), origin })
      : process.argv.includes('--docker') ? await targets.ownContainer({ image: arg('docker'), origin })
        : await targets.ownProcess({ core: path.join(root, 'energyplus-twin'), home, python: arg('python') || findPython(), origin });
  } catch (e) { page.close(); fs.rmSync(home, { recursive: true, force: true }); throw e; }
  try { await Promise.race([demonstrate(page, url, server, run), stop]); } finally {
    page.close();
    try { const left = await server.end(); if (left) console.log('NOTE ' + left); } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } // the folder that this run made
    process.stdin.destroy();
  }
}

async function demonstrate(page, url, server, life) {
  const twin = server.url;
  page.config.twin = twin;
  await server.on();
  await page.scenes.clean();
  const file = path.join(packed, 'hooks', 'edge_twin.js');
  let hook = require(file);
  const run = (args) => hook({ sdk: { http: page.nf.http, logEvent: () => {} }, args });
  const at = (id) => { const b = BINDINGS.find((x) => x.id === id); return { name: b.real_point, pin: b.pin }; };
  if (hook.SHADOW_ONLY) { // its points and the address of its twin server come with the package; here the address leads to the server of the demonstration
    if (mode !== 'shadow') throw new Error('this package only watches, so there is no mode ' + mode);
    const own = JSON.parse(fs.readFileSync(path.join(packed, 'static', 'twin_config.json'), 'utf8'));
    page.config.bindings = own.bindings;
    globalThis.fetch = targets.onlyTo(globalThis.fetch, twin, own.twin);
  } else await run({ action: 'configure', by: 'demonstration', config: { mode, tz: 'America/Chicago', twin_url: twin, zone: at('zone_temp'), heat: at('heat_call'), cool: at('cool_call'), schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], at: '00:00', heat_c: 20, cool_c: 24 }] } });
  if (mode === 'bench') await run({ action: 'enable', by: 'demonstration', stop: (await run({ action: 'status' })).stop.id });
  let sensor = true;
  let zone = 68;
  let resumed = false;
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
    if (word === 'simulator off') await server.off();
    else if (word === 'simulator on') await server.on();
    else if (word === 'network off') page.nf.faults['/api/'] = 503;
    else if (word === 'network on') page.nf.faults = {};
    else if (word === 'sensor off') sensor = false;
    else if (word === 'sensor on') sensor = true;
    else if (word === 'cold') zone = 60;
    else if (word === 'warm') zone = 72;
    else if (word === 'restart') { delete require.cache[require.resolve(file)]; hook = require(file); }
    else if (word === 'stop') life.over = true;
    else return say('one of: ' + Object.keys(WORDS).join(', '));
    say('> ' + word + ': ' + WORDS[word]);
  };
  if (!await server.ready()) {
    const said = await fetch(twin + '/health', { signal: AbortSignal.timeout(3000) }).then((r) => r.json(), () => null);
    throw new Error(said && said.ok === false ? `the twin server runs and can not simulate: ${said.detail}` : 'the twin server did not start: ' + await server.log());
  }
  const live = await fetch(twin + '/api/live/start', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'demonstration' }, body: JSON.stringify({ by: 'demonstration' }) });
  if (!live.ok) throw new Error('the live service did not start: ' + (await live.text()).slice(0, 300));
  console.log(`\nPage:       ${url}\nSimulator:  ${twin}/viewer/ (${server.kind})\nMode:       ${mode}. Words: ${Object.keys(WORDS).join(', ')}\n`);
  if (!check) process.stdin.on('data', (d) => void obey(String(d).trim().toLowerCase()));
  const plan = check ? [[], ['cold', 'simulator off'], ['simulator on'], [], ['restart'], []] : null;
  for (let i = 0; !life.over && (!plan || i < plan.length + 1); i++) {
    if (plan) for (const word of plan[i] || []) await obey(word);
    if (plan && plan[i] && plan[i].includes('simulator on') && await server.ready()) resumed = await fetch(twin + '/api/live').then((r) => r.json()).then((d) => d.on === true && d.readings !== undefined, () => false);
    await minute();
    const next = (Math.floor(Date.now() / 60000) + 1) * 60000 + 2000;
    if (plan && i === plan.length) break;
    while (!life.over && Date.now() < next) await sleep(500);
  }
  if (check) {
    const results = {
      'no minute failed': seen.length === 7 && seen.every((s) => !s.failed), 'it decided to heat while the simulator was gone': seen[1].call.heat && !seen[1].twin.ok,
      'the simulator got the readings again': seen[3].twin.ok, 'a new process went on after its wait': !!seen[6].call && seen[6].instance !== seen[0].instance,
      'nothing was written to the platform': page.nf.writes().length === 0, 'real outputs are off in the code': seen.every((s) => s.waits || s.field_outputs === false),
    };
    if (server.owned) results['the simulator itself was stopped, and came back with its live predictions on'] = resumed;
    else console.log('SKIP  that the simulator itself comes back after a stop: it belongs to somebody else, so only the connection to it was cut');
    for (const [what, ok] of Object.entries(results)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
    process.exitCode = Object.values(results).every(Boolean) ? 0 : 1;
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
